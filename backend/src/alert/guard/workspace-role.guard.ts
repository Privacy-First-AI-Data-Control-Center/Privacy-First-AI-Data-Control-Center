import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Workspaces } from '../../workspace/entity/workspaces.js';
import { WorkspaceMembers } from '../../workspace-member/entity/workspace-members.js';
import { Role } from '../../user/enum/role.js';
import { WORKSPACE_ROLES_KEY } from './workspace-roles.decorator.js';

@Injectable()
export class WorkspaceRoleGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @InjectRepository(Workspaces) private workspaceRepo: Repository<Workspaces>,
    @InjectRepository(WorkspaceMembers)
    private memberRepo: Repository<WorkspaceMembers>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredRoles =
      this.reflector.getAllAndOverride<Role[]>(WORKSPACE_ROLES_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ??
      this.reflector.getAllAndOverride<Role[]>('roles', [
        context.getHandler(),
        context.getClass(),
      ]);

    const req = context.switchToHttp().getRequest();
    const user = req.user;
    if (!user?.id) {
      throw new UnauthorizedException('Authentication required');
    }

    const rawWorkspaceId = req.params?.workspaceId ?? req.params?.id;
    const workspaceId = Number(rawWorkspaceId);

    if (
      !/^[1-9]\d*$/.test(String(rawWorkspaceId)) ||
      workspaceId > 2147483647
    ) {
      throw new BadRequestException('Invalid workspace id');
    }

    const workspace = await this.workspaceRepo.findOne({
      where: { id: workspaceId },
      relations: { ownerUser: true },
    });

    if (!workspace) {
      throw new NotFoundException(`Workspace with id ${workspaceId} not found`);
    }

    let role: Role | null = null;
    if (workspace.ownerUser?.id === user.id) {
      role = Role.OWNER;
    } else {
      const member = await this.memberRepo.findOne({
        where: {
          workspace: { id: workspaceId },
          user: { id: user.id },
        },
      });
      role = member?.role === Role.OWNER ? null : (member?.role ?? null);
    }

    if (role === null) {
      throw new NotFoundException(`Workspace with id ${workspaceId} not found`);
    }

    req.workspaceRole = role;

    if (requiredRoles && !requiredRoles.includes(role)) {
      throw new ForbiddenException(
        'You do not have permission for this action',
      );
    }
    return true;
  }
}
