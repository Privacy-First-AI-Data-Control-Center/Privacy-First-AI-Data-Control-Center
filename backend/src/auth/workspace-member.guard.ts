import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { WorkspaceMembers } from '../workspace-member/entity/workspace-members.js';
import { Workspaces } from '../workspace/entity/workspaces.js';

/**
 * Enforces server-side workspace membership isolation for authenticated user routes
 * carrying a `:workspaceId` parameter. Prevents cross-workspace IDOR.
 */
@Injectable()
export class WorkspaceMemberGuard implements CanActivate {
  constructor(
    @InjectRepository(WorkspaceMembers)
    private readonly memberRepo: Repository<WorkspaceMembers>,
    @InjectRepository(Workspaces)
    private readonly workspaceRepo: Repository<Workspaces>,
  ) {}

  public async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{
      user?: { id?: number };
      params?: { workspaceId?: string };
    }>();

    const userId = req.user?.id;
    const rawWorkspaceId = req.params?.workspaceId;
    const workspaceId = rawWorkspaceId ? Number(rawWorkspaceId) : NaN;

    if (!userId || !Number.isInteger(workspaceId) || workspaceId <= 0) {
      throw new ForbiddenException('Invalid workspace authorization context');
    }

    const membership = await this.memberRepo.findOne({
      where: {
        workspace: { id: workspaceId },
        user: { id: userId },
      },
    });
    if (membership) {
      return true;
    }

    const ownedWorkspace = await this.workspaceRepo.findOne({
      where: {
        id: workspaceId,
        ownerUser: { id: userId },
      },
    });
    if (ownedWorkspace) {
      return true;
    }

    throw new ForbiddenException('User is not a member of the requested workspace');
  }
}
