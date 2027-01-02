import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Workspaces } from './entity/workspaces.js';
import { WorkspaceMembers } from '../workspace-member/entity/workspace-members.js';
import { CreateWorkspaceDto } from './dto/create-workspace.dto.js';
import { UpdateWorkspaceDto } from './dto/update-workspace.sto.js';
import { Users } from '../user/entity/users.js';
import { Role } from '../user/enum/role.js';

export type WorkspaceWithRole = Workspaces & { myRole: Role };

@Injectable()
export class WorkspaceService {
  constructor(
    @InjectRepository(Workspaces) private workspaceRepo: Repository<Workspaces>,
    @InjectRepository(WorkspaceMembers)
    private memberRepo: Repository<WorkspaceMembers>,
  ) {}

  async createWorkspace(
    createWorkspaceDto: CreateWorkspaceDto,
  ): Promise<WorkspaceWithRole> {
    if (!createWorkspaceDto.ownerUserId) {
      throw new BadRequestException('Workspace owner is required');
    }

    return this.workspaceRepo.manager.transaction(async (manager) => {
      const workspaceRepo = manager.getRepository(Workspaces);
      const memberRepo = manager.getRepository(WorkspaceMembers);
      const [owner] = await manager.query(
        'SELECT id FROM users WHERE id=$1 AND "deletedAt" IS NULL FOR UPDATE',
        [createWorkspaceDto.ownerUserId],
      );
      if (!owner) throw new NotFoundException('Owner not found');
      const entity = workspaceRepo.create({
        name: createWorkspaceDto.name,
        workspaceType: createWorkspaceDto.workspaceType,
        workspaceStatus: createWorkspaceDto.workspaceStatus,
        ownerUser: { id: createWorkspaceDto.ownerUserId } as Users,
      });
      const workspace = await workspaceRepo.save(entity);

      const ownerMembership = memberRepo.create({
        workspace: { id: workspace.id } as Workspaces,
        user: { id: createWorkspaceDto.ownerUserId } as Users,
        role: Role.OWNER,
      });
      await memberRepo.save(ownerMembership);

      return {
        ...workspace,
        myRole: Role.OWNER,
      };
    });
  }

  async getWorkspaceById(id: string | number): Promise<Workspaces | null> {
    const numericId = Number(id);
    if (!Number.isInteger(numericId) || numericId <= 0) {
      return null;
    }
    return await this.workspaceRepo.findOne({
      where: {
        id: numericId,
      },
    });
  }

  async getWorkspaceByIdForUser(
    id: number,
    myRole: Role,
  ): Promise<WorkspaceWithRole> {
    const workspace = await this.getWorkspaceById(id);
    if (!workspace) {
      throw new NotFoundException(`Workspace with id ${id} not found`);
    }
    return {
      ...workspace,
      myRole,
    };
  }

  async deleteWorkspace(id: string | number): Promise<string> {
    const numericId = Number(id);
    const res = (await this.workspaceRepo.softDelete(numericId)).affected;
    if (res != null && res > 0) {
      return `Workspace with id ${numericId} deleted successfully`;
    }
    throw new NotFoundException(`Workspace with id ${id} not found`);
  }

  async updateWorkspace(
    id: string | number,
    updateWorkspaceDto: UpdateWorkspaceDto,
  ): Promise<string> {
    const numericId = Number(id);
    const workspace = await this.getWorkspaceById(numericId);
    if (!workspace) {
      throw new NotFoundException(`Workspace with id ${id} not found`);
    }

    // Never allow ownership reassignment through generic PATCH
    const safeUpdate: Partial<
      Pick<Workspaces, 'name' | 'workspaceType' | 'workspaceStatus'>
    > = {};
    if (updateWorkspaceDto.name !== undefined) {
      safeUpdate.name = updateWorkspaceDto.name;
    }
    if (updateWorkspaceDto.workspaceType !== undefined) {
      safeUpdate.workspaceType = updateWorkspaceDto.workspaceType;
    }
    if (updateWorkspaceDto.workspaceStatus !== undefined) {
      safeUpdate.workspaceStatus = updateWorkspaceDto.workspaceStatus;
    }

    if (Object.keys(safeUpdate).length === 0) {
      throw new BadRequestException('No updatable workspace fields provided');
    }

    const res = (await this.workspaceRepo.update({ id: numericId }, safeUpdate))
      .affected;
    if (res != null && res > 0) {
      return 'updated successfully';
    }
    throw new NotFoundException('Workspace not found');
  }

  async getMyWorkpaces(userId: string | number): Promise<WorkspaceWithRole[]> {
    const numericUserId = Number(userId);
    if (!Number.isInteger(numericUserId) || numericUserId <= 0) {
      throw new BadRequestException('Invalid user id');
    }

    const ownedWorkspaces = await this.workspaceRepo
      .createQueryBuilder('workspace')
      .leftJoin('workspace.ownerUser', 'ownerUser')
      .addSelect([
        'ownerUser.id',
        'ownerUser.username',
        'ownerUser.displayName',
        'ownerUser.email',
      ])
      .where('ownerUser.id = :userId', { userId: numericUserId })
      .getMany();

    const memberships = await this.memberRepo
      .createQueryBuilder('member')
      .innerJoinAndSelect('member.workspace', 'workspace')
      .leftJoin('workspace.ownerUser', 'ownerUser')
      .addSelect([
        'ownerUser.id',
        'ownerUser.username',
        'ownerUser.displayName',
        'ownerUser.email',
      ])
      .innerJoin('member.user', 'memberUser')
      .where('memberUser.id = :userId', { userId: numericUserId })
      .getMany();

    const byId = new Map<number, WorkspaceWithRole>();

    for (const ws of ownedWorkspaces) {
      byId.set(ws.id, {
        ...ws,
        myRole: Role.OWNER,
      });
    }

    for (const membership of memberships) {
      const ws = membership.workspace;
      if (!ws) continue;
      if (byId.has(ws.id)) continue;

      const effectiveRole =
        ws.ownerUser?.id === numericUserId ? Role.OWNER : membership.role;
      byId.set(ws.id, {
        ...ws,
        myRole: effectiveRole,
      });
    }

    return Array.from(byId.values()).sort((a, b) => {
      const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      return timeB - timeA || a.id - b.id;
    });
  }
}
