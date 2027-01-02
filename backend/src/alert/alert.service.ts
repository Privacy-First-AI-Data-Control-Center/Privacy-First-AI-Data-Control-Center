import { Logger, BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, FindOperator, LessThanOrEqual, MoreThanOrEqual, Repository } from 'typeorm';
import { RiskFinding } from '../risk-finding/entities/risk-finding.entity.js';
import { QueryAlertDto } from './dto/query-alert.dto.js';
import { Alerts } from './entities/alerts.entity.js';
import { AlertHistories } from './entities/alert-histories.entity.js';
import { Workspaces } from '../workspace/entity/workspaces.js';
import { WorkspaceMembers } from '../workspace-member/entity/workspace-members.js';
import { Role } from '../user/enum/role.js';
import { AlertStatus } from './enum/alert-status.js';
import { AlertSeverity } from './enum/alert-severity.js';
import { AlertHistoryKind } from './enum/alert-history-kind.js';
import { CreateAlertDto } from './dto/create-alert.dto.js';
import { UpdateAlertDto } from './dto/update-alert.dto.js';
import { AssignAlertDto } from './dto/assign-alert.dto.js';
import { AlertNotificationService } from './alert-notification.service.js';
import { AuditLogsService } from '../audit-logs/audit-logs.service.js';
import { ActorType } from '../audit-logs/enum/actor-type.js';

@Injectable()
export class AlertService {
    constructor(
        @InjectRepository(Alerts) private alertRepo: Repository<Alerts>,
        @InjectRepository(AlertHistories) private historyRepo: Repository<AlertHistories>,
        @InjectRepository(Workspaces) private workspaceRepo: Repository<Workspaces>,
        @InjectRepository(WorkspaceMembers) private memberRepo: Repository<WorkspaceMembers>,
        @InjectRepository(RiskFinding) private riskFindingRepo: Repository<RiskFinding>,
        private notificationService: AlertNotificationService,
        private readonly auditService:AuditLogsService
    ){}

    private async addHistory(alertId: number, eventKind: AlertHistoryKind, actorUserId: number | null, note: string | null = null)
   {
    
      await this.historyRepo.save({ alertId, actorUserId, eventKind, note });

   }

    // Alerts created through the API may reference a risk finding; it must belong to the same workspace,
    // otherwise a user could link (and later read through) another tenant's finding.
    async createManualAlert(workspaceId: number, createAlertDto: CreateAlertDto, actorUserId: number): Promise<Alerts>{
        if(createAlertDto.riskFindingId != null){
            const finding = await this.riskFindingRepo.findOne({
                where: { id: createAlertDto.riskFindingId, event: { workspace: { id: workspaceId } } },
                select: { id: true }
            });
            if(!finding){
                throw new BadRequestException(`Risk finding ${createAlertDto.riskFindingId} does not belong to this workspace`);
            }
        }
        return await this.createAlert(workspaceId, createAlertDto, actorUserId);
    }

    async createAlert(workspaceId: number, createAlertDto: CreateAlertDto, actorUserId: number | null = null): Promise<Alerts>{

          const alert= this.alertRepo.create({...createAlertDto,riskFindingId:createAlertDto.riskFindingId ??null,
            workspaceId:workspaceId,status: AlertStatus.OPEN
          });

          const saved= await this.alertRepo.save(alert);
          await this.addHistory(saved.id,AlertHistoryKind.CREATED,actorUserId)

          void this.notificationService.notifyCreated(saved).catch(() => Logger.warn('Alert delivery unavailable'));
          await this.auditService.log({
          workspaceId: workspaceId,  actorUserId: actorUserId,
         actorType: actorUserId ? ActorType.USER : ActorType.SYSTEM,
           action: 'ALERT_CREATED',targetType: 'ALERT', targetId: saved.id,
          metadata: { severity: saved.severity, alertType: saved.alertType }
          });
          return saved;
    }

   async getAllAlerts(workspaceId: number, query: QueryAlertDto){
    if(query.from && query.to && query.from > query.to){
        throw new BadRequestException('"from" must be before "to"');
    }
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    let createdAt: FindOperator<Date> | undefined;
    if(query.from && query.to) createdAt = Between(query.from, query.to);
    else if(query.from) createdAt = MoreThanOrEqual(query.from);
    else if(query.to) createdAt = LessThanOrEqual(query.to);

    const [items, total] = await this.alertRepo.findAndCount({
        where:{
            workspaceId: workspaceId,
            ...(query.status ? { status: query.status } : {}),
            ...(query.severity ? { severity: query.severity } : {}),
            ...(query.alertType ? { alertType: query.alertType } : {}),
            ...(query.assignedUserId ? { assignedUserId: query.assignedUserId } : {}),
            ...(createdAt ? { createdAt } : {})
        },
        skip: (page - 1) * limit,
        take: limit,
        relations:{
            assignedUser: true
        },
        select:{
            id: true,
            alertType: true,
            title: true,
            severity: true,
            status: true,
            assignedUserId: true,
            resolvedAt: true,
            createdAt: true,
            assignedUser:{
                id: true,
                username: true,
                displayName: true
            }
        },
        order:{
            createdAt: 'DESC'
        }
    });

    return {
        items,
        meta: { total, page, limit, totalPages: Math.ceil(total / limit) }
    };
}
    async getAlertById(workspaceId: number, alertId: number): Promise<Alerts>{
       
        const alert = await this.alertRepo.findOne({
            where: { id: alertId, workspaceId: workspaceId },
            relations: { assignedUser: true },
            select: {
                assignedUser: { id: true, username: true, displayName: true, email: true }
            }
        });
        if(!alert){
            throw new NotFoundException(`Alert with id ${alertId} not found`);
        }
        return alert;
    }

   async updateAlert(workspaceId: number, alertId: number, updateAlertDto: UpdateAlertDto, actorUserId: number): Promise<string>
   {
      // An empty body made TypeORM throw UpdateValuesMissingError, which surfaced as a 500.
      if(updateAlertDto.title == null && updateAlertDto.severity == null){
        throw new BadRequestException('Nothing to update');
      }
      const alert = await this.getAlertById(workspaceId, alertId);
      if(alert != null){
        const changes: { title?: string; severity?: AlertSeverity } = {};
        if(updateAlertDto.title != null) changes.title = updateAlertDto.title;
        if(updateAlertDto.severity != null) changes.severity = updateAlertDto.severity;
        const res = (await this.alertRepo.update({ id: alert.id, workspaceId: workspaceId }, changes)).affected;
        if(res != null && res > 0){
            await this.addHistory(alert.id, AlertHistoryKind.UPDATED, actorUserId, 'Alert updated');

            await this.auditService.log({
            workspaceId: workspaceId,
             actorUserId: actorUserId,
                action: 'ALERT_UPDATED',
                targetType: 'ALERT',
              targetId: alert.id,
                   metadata: updateAlertDto
              });
            return 'Alert updated successfully';
        }
        else{
            return 'Failed to update alert';
        }
    }
    else{
        throw new NotFoundException(`Alert with id ${alertId} not found`);
    }
   }

  async acknowledgeAlert(workspaceId: number, alertId: number, actorUserId: number, note?: string): Promise<string>
  {
     const alert = await this.getAlertById(workspaceId, alertId);

   
     if(alert.status !== AlertStatus.OPEN)
     {
        throw new ConflictException(`Cannot acknowledge alert with status ${alert.status}`);
     }

    alert.status = AlertStatus.ACKNOWLEDGED;
    await this.alertRepo.save(alert);
    await this.addHistory(alert.id, AlertHistoryKind.ACKNOWLEDGED, actorUserId, note);

    await this.auditService.log({
    workspaceId: workspaceId,
    actorUserId: actorUserId,
    action: 'ALERT_ACKNOWLEDGED',
    targetType: 'ALERT',
    targetId: alert.id
    });

    return 'Alert acknowledged successfully';
 }

async resolveAlert(workspaceId: number, alertId: number, actorUserId: number, note?: string): Promise<string>{
    const alert = await this.getAlertById(workspaceId, alertId);

   
    if(alert.status === AlertStatus.RESOLVED){
        throw new ConflictException('Alert is already resolved');
    }

    alert.status = AlertStatus.RESOLVED;
    alert.resolvedAt = new Date();
    await this.alertRepo.save(alert);
    await this.addHistory(alert.id, AlertHistoryKind.RESOLVED, actorUserId, note);

    void this.notificationService.notifyStatusChanged(alert, actorUserId).catch(() => Logger.warn('Alert delivery unavailable'));

    await this.auditService.log({
    workspaceId: workspaceId,
    actorUserId: actorUserId,
    action: 'ALERT_RESOLVED',
    targetType: 'ALERT',
    targetId: alert.id
});
    return 'Alert resolved successfully';
}

async reopenAlert(workspaceId: number, alertId: number, actorUserId: number, note?: string): Promise<string>{
    const alert = await this.getAlertById(workspaceId, alertId);

 
    if(alert.status !== AlertStatus.RESOLVED){
        throw new ConflictException('Only resolved alerts can be reopened');
    }

    alert.status = AlertStatus.OPEN;
    alert.resolvedAt = null;
    await this.alertRepo.save(alert);
    await this.addHistory(alert.id, AlertHistoryKind.REOPENED, actorUserId, note);

    void this.notificationService.notifyStatusChanged(alert, actorUserId).catch(() => Logger.warn('Alert delivery unavailable'));
    await this.auditService.log({
    workspaceId: workspaceId,
    actorUserId: actorUserId,
    action: 'ALERT_REOPENED',
    targetType: 'ALERT',
    targetId: alert.id
});
    return 'Alert reopened successfully';
}

async assignAlert(workspaceId: number, alertId: number, assignAlertDto: AssignAlertDto, actorUserId: number): Promise<string>
{
   const alert=  await this.getAlertById(workspaceId,alertId)
   const assignId= assignAlertDto.assignedUserId

   if(assignId!=null)
   {
      const member= await this.memberRepo.findOne(
        {where:{workspace:{id:workspaceId},
             user:{id:assignId}}})

       if(member==null)
       {
        throw new BadRequestException(`User ${assignId} is not a member of this workspace`)
       }
       if(member.role == Role.VIEWER)  
       {
          throw new BadRequestException('Alert cannot be assigned to a VIEWER');
       }

   }

    alert.assignedUserId = assignId;
    await this.alertRepo.save(alert);

    let note='Unassigned'
    if(assignId!=null)
    {
        note=`Assigned to user ${assignId}`
    }
    
    await this.addHistory(alert.id, AlertHistoryKind.ASSIGNED, actorUserId, note);
    await this.auditService.log({
    workspaceId: workspaceId,
    actorUserId: actorUserId,
    action: 'ALERT_ASSIGNED',
    targetType: 'ALERT',
    targetId: alert.id,
    metadata: { assignedUserId: assignId }
    });

     void this.notificationService.notifyAssigned(alert,actorUserId).catch(() => Logger.warn('Alert delivery unavailable'));

     if(assignId!=null)
     {
        return `Alert assigned to user ${assignId} successfully`;
     }

     else{
        return 'Alert unassigned successfully';
    }
}
     


async getAlertHistory(workspaceId: number, alertId: number): Promise<AlertHistories[]>{
        await this.getAlertById(workspaceId, alertId);
        return await this.historyRepo.find({
            where: { alertId: alertId },
            relations: { actorUser: true },
            select: {
                actorUser: { id: true, username: true, displayName: true }
            },
            order: { createdAt: 'ASC' }
        });
    }

 async getStatistics(workspaceId: number, from?: Date, to?: Date)
 {
        if(from && to && from > to){
            throw new BadRequestException('"from" must be before "to"');
        }
        const base = () => {
         const qb = this.alertRepo.createQueryBuilder('alert')
                .where('alert.workspaceId = :workspaceId', { workspaceId });
            if(from) qb.andWhere('alert.createdAt >= :from', { from });
            if(to) qb.andWhere('alert.createdAt <= :to', { to });
            return qb;
        };

        const byStatus = await base()
            .select('alert.status', 'status')
            .addSelect('COUNT(*)::int', 'count')
            .groupBy('alert.status')
            .getRawMany();

        const bySeverity = await base()
            .select('alert.severity', 'severity')
            .addSelect('COUNT(*)::int', 'count')
            .groupBy('alert.severity')
            .getRawMany();

        const byType = await base()
            .select('alert.alertType', 'alertType')
            .addSelect('COUNT(*)::int', 'count')
            .groupBy('alert.alertType')
            .getRawMany();

        const daily = await base()
            .select(`TO_CHAR(DATE_TRUNC('day', alert.createdAt), 'YYYY-MM-DD')`, 'date')
            .addSelect('COUNT(*)::int', 'count')
            .groupBy('date')
            .orderBy('date', 'ASC')
            .getRawMany();

    
        const mttr = await base()
            .select('AVG(EXTRACT(EPOCH FROM (alert.resolvedAt - alert.createdAt)) / 60)', 'minutes')
            .andWhere('alert.resolvedAt IS NOT NULL')
            .getRawOne();

        const total = byStatus.reduce((sum, row) => sum + row.count, 0);
        const openCount = byStatus.find((row) => row.status === AlertStatus.OPEN)?.count ?? 0;

        return {
            total,
            open: openCount,
            byStatus,
            bySeverity,
            byType,
            daily,
            meanTimeToResolveMinutes: mttr?.minutes != null ? Math.round(Number(mttr.minutes)) : null
        };
    }

   

 
   
   
   

}