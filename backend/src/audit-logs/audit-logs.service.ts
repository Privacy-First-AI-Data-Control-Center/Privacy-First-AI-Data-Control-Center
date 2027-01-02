import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { AuditLogs } from './entities/audit-logs.entity.js';
import { Between, LessThanOrEqual, MoreThanOrEqual, Repository } from 'typeorm';
import { CreateAuditLogDto } from './dto/create-audit-log.dto.js';
import { ActorType } from './enum/actor-type.js';
import { QueryAuditLogsDto } from './dto/query-audit-log.dto.js';

@Injectable()
export class AuditLogsService
{
   
    private readonly logger = new Logger(AuditLogsService.name);

    constructor(@InjectRepository(AuditLogs) private readonly auditRepo:Repository<AuditLogs>){}

    async log(createAuditLogDto:CreateAuditLogDto)
    {
        try{
            await this.auditRepo.save({
                workspaceId:createAuditLogDto.workspaceId,
                actorUser:createAuditLogDto.actorUserId ?{ id: createAuditLogDto.actorUserId } : null,
                actorType:createAuditLogDto.actorType ?? ActorType.USER,
                action:createAuditLogDto.action,
                targetType:createAuditLogDto.targetType,
                targetId:createAuditLogDto.targetId !=null ? String(createAuditLogDto.targetId):null,
                metadata:createAuditLogDto.metadata ?? null,
                requestId:createAuditLogDto.requestId ?? null,
                
            });
        }

        catch(err){
            // log() runs after the audited change is already committed, and also from cron jobs and
            // event ingestion. Throwing here turned successful requests into 400s and aborted
            // background jobs half-way, so record the failure loudly instead.
            this.logger.error(
                `Audit log write failed for action=${createAuditLogDto.action} workspace=${createAuditLogDto.workspaceId}`,
                err instanceof Error ? err.stack : undefined,
            );
        }
    }
 

    async getAllLogs(workspaceId: number, query: QueryAuditLogsDto)
    {
       if(query.from && query.to && query.from > query.to){
           throw new BadRequestException('"from" must be before "to"');
       }
       const page = query.page ?? 1;
       const limit = query.limit ?? 50;

       // Unbounded find() returned the whole append-only table on every request.
       const [items, total] = await this.auditRepo.findAndCount({
        where:{ workspaceId: workspaceId, ...(query.action ? { action: query.action } : {}),
            ...(query.actorUserId ? { actorUserId: query.actorUserId } : {}), ...(query.targetType ? { targetType: query.targetType } : {}),
           ...(query.from && query.to ? { occurredAt: Between(query.from, query.to) } : {}),
            ...(query.from && !query.to ? { occurredAt: MoreThanOrEqual(query.from) } : {}),
              ...(!query.from && query.to ? { occurredAt: LessThanOrEqual(query.to) } : {})
        },
        relations:{  actorUser: true },
        select:{  actorUser:{
                id: true,
                username: true,
                displayName: true
            }
        },
        order:{
            occurredAt: 'DESC'
        },
        skip: (page - 1) * limit,
        take: limit
       });

       return {
           items,
           meta: { total, page, limit, totalPages: Math.ceil(total / limit) }
       };
  }

   async getLogById(workspaceId: number, logId: number): Promise<AuditLogs>
   {
       const log = await this.auditRepo.findOne({
            where:{
                id: logId,
                workspaceId: workspaceId
            },
            relations:{
                actorUser: true
            },
            select:{
                actorUser:{
                    id: true,
                    username: true,
                    displayName: true
                }
            }
        });

        if(log == null){
            throw new NotFoundException(`Audit log with id ${logId} not found`);
        }
        return log;
    
   }

}
