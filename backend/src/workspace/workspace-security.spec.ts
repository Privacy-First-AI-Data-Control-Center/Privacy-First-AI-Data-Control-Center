import {
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
  ValidationPipe,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import { WorkspaceService } from './workspace.service.js';
import { WorkspaceRoleGuard } from '../alert/guard/workspace-role.guard.js';
import { WORKSPACE_ROLES_KEY } from '../alert/guard/workspace-roles.decorator.js';
import { DeviceService } from '../device/device.service.js';
import { QueryRiskRuleDto } from '../risk-rule/dto/query-risk-rule.dto.js';
import { Role } from '../user/enum/role.js';
import { WorkspaceType } from './enum/workspace-type.js';
import { WorkspaceStatus } from './enum/workspace-status.js';

function makeContext(
  req: Record<string, unknown>,
  roles?: Role[],
): {
  context: ExecutionContext;
  reflector: Reflector;
} {
  const reflector = {
    getAllAndOverride: vi.fn((key: string) =>
      key === WORKSPACE_ROLES_KEY ? roles : undefined,
    ),
  } as unknown as Reflector;

  const context = {
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => ({}),
    getClass: () => ({}),
  } as unknown as ExecutionContext;

  return { context, reflector };
}

describe('Workspace Isolation, Per-Workspace Roles & Device/Query Fixes', () => {
  it('createWorkspace persists OWNER membership and returns workspace with myRole=OWNER', async () => {
    const workspaceRepo = {
      create: vi.fn((dto) => dto),
      save: vi.fn(async (ws) => ({
        id: 12,
        name: ws.name,
        workspaceType: WorkspaceType.TEAM,
        workspaceStatus: WorkspaceStatus.ACTIVE,
        ownerUser: ws.ownerUser,
        createdAt: new Date(),
      })),
    };
    const memberRepo = {
      create: vi.fn((dto) => dto),
      save: vi.fn(async (m) => ({ id: 88, ...m })),
    };

    Object.assign(workspaceRepo, {
      manager: {
        transaction: (run: Function) =>
          run({
            query: async () => [{ id: 3 }],
            getRepository: (model: Function) =>
              model.name === 'Workspaces' ? workspaceRepo : memberRepo,
          }),
      },
    });
    const service = new WorkspaceService(
      workspaceRepo as never,
      memberRepo as never,
    );
    const created = await service.createWorkspace({
      name: 'Security Ops',
      workspaceType: WorkspaceType.TEAM,
      workspaceStatus: WorkspaceStatus.ACTIVE,
      ownerUserId: 3,
    });

    expect(created.id).toBe(12);
    expect(created.myRole).toBe(Role.OWNER);
    expect(memberRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        workspace: { id: 12 },
        user: { id: 3 },
        role: Role.OWNER,
      }),
    );
  });

  it('getMyWorkpaces uses parameterized :userId queries and combines owned + member workspaces with myRole', async () => {
    const ownedQb = {
      leftJoin: vi.fn().mockReturnThis(),
      addSelect: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      getMany: vi.fn(async () => [
        {
          id: 1,
          name: 'Owned WS',
          ownerUser: { id: 5 },
          createdAt: new Date('2026-11-29T00:00:00Z'),
        },
      ]),
    };
    const memberQb = {
      innerJoinAndSelect: vi.fn().mockReturnThis(),
      leftJoin: vi.fn().mockReturnThis(),
      addSelect: vi.fn().mockReturnThis(),
      innerJoin: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      getMany: vi.fn(async () => [
        {
          id: 10,
          role: Role.OWNER,
          workspace: {
            id: 1,
            name: 'Owned WS',
            ownerUser: { id: 5 },
            createdAt: new Date('2026-11-29T00:00:00Z'),
          },
        },
        {
          id: 11,
          role: Role.VIEWER,
          workspace: {
            id: 2,
            name: 'Shared WS',
            ownerUser: { id: 9 },
            createdAt: new Date('2026-11-28T00:00:00Z'),
          },
        },
      ]),
    };

    const workspaceRepo = { createQueryBuilder: vi.fn(() => ownedQb) };
    const memberRepo = { createQueryBuilder: vi.fn(() => memberQb) };

    const service = new WorkspaceService(
      workspaceRepo as never,
      memberRepo as never,
    );
    const list = await service.getMyWorkpaces(5);

    expect(ownedQb.where).toHaveBeenCalledWith('ownerUser.id = :userId', {
      userId: 5,
    });
    expect(memberQb.where).toHaveBeenCalledWith('memberUser.id = :userId', {
      userId: 5,
    });
    expect(list).toHaveLength(2);
    expect(list.find((w) => w.id === 1)?.myRole).toBe(Role.OWNER);
    expect(list.find((w) => w.id === 2)?.myRole).toBe(Role.VIEWER);
  });

  it('WorkspaceRoleGuard enforces per-workspace role rather than global user.role', async () => {
    const workspaceRepo = {
      findOne: vi.fn(async ({ where }: { where: { id: number } }) =>
        where.id === 10 ? { id: 10, ownerUser: { id: 1 } } : null,
      ),
    };
    const memberRepo = {
      findOne: vi.fn(async ({ where }: { where: { user: { id: number } } }) =>
        where.user.id === 2 ? { id: 50, role: Role.VIEWER } : null,
      ),
    };

    // Unauthenticated request -> 401
    {
      const { context, reflector } = makeContext(
        { params: { workspaceId: '10' } },
        [Role.VIEWER],
      );
      const guard = new WorkspaceRoleGuard(
        reflector,
        workspaceRepo as never,
        memberRepo as never,
      );
      await expect(guard.canActivate(context)).rejects.toThrow(
        UnauthorizedException,
      );
    }

    // Global MEMBER who owns Workspace #10 -> allowed on OWNER-only route
    {
      const req: Record<string, unknown> = {
        user: { id: 1, role: Role.MEMBER },
        params: { id: '10' },
      };
      const { context, reflector } = makeContext(req, [Role.OWNER]);
      const guard = new WorkspaceRoleGuard(
        reflector,
        workspaceRepo as never,
        memberRepo as never,
      );
      await expect(guard.canActivate(context)).resolves.toBe(true);
      expect(req.workspaceRole).toBe(Role.OWNER);
    }

    // Workspace VIEWER -> allowed on read-only route, blocked on OWNER/ADMIN mutation route
    {
      const req: Record<string, unknown> = {
        user: { id: 2, role: Role.OWNER }, // global OWNER must NOT bypass workspace VIEWER role!
        params: { workspaceId: '10' },
      };
      const { context, reflector } = makeContext(req, [Role.OWNER, Role.ADMIN]);
      const guard = new WorkspaceRoleGuard(
        reflector,
        workspaceRepo as never,
        memberRepo as never,
      );
      await expect(guard.canActivate(context)).rejects.toThrow(
        ForbiddenException,
      );
    }

    // Non-member -> 404 anti-enumeration
    {
      const req: Record<string, unknown> = {
        user: { id: 99, role: Role.OWNER },
        params: { workspaceId: '10' },
      };
      const { context, reflector } = makeContext(req, [
        Role.OWNER,
        Role.ADMIN,
        Role.MEMBER,
        Role.VIEWER,
      ]);
      const guard = new WorkspaceRoleGuard(
        reflector,
        workspaceRepo as never,
        memberRepo as never,
      );
      await expect(guard.canActivate(context)).rejects.toThrow(
        NotFoundException,
      );
    }
  });

  it('DeviceService returns created device on enroll and blocks cross-workspace installation reads', async () => {
    const deviceRepo = {
      create: vi.fn((dto) => dto),
      save: vi.fn(async (d) => ({ id: 77, ...d })),
      findOne: vi.fn(async () => null),
    };
    const agentService = { getAgentList: vi.fn(async () => []) };
    const workspaceService = {
      getWorkspaceById: vi.fn(async () => ({ id: 1 })),
    };

    const service = new DeviceService(
      deviceRepo as never,
      agentService as never,
      workspaceService as never,
    );

    const enrolled = await service.enrollDevice({
      workspaceId: 1,
      deviceName: 'workstation-1',
      platform: 'linux',
      osVersion: '6.8',
      hostName: 'ws-1',
    } as never);
    expect(enrolled.message).toBe('Device enrolled successfully');
    expect(enrolled.device.id).toBe(77);

    // Device 999 does not belong to Workspace 1 -> must throw NotFoundException and never call agentService
    await expect(service.getAgentList('1', '999')).rejects.toThrow(
      NotFoundException,
    );
    expect(agentService.getAgentList).not.toHaveBeenCalled();
  });

  it('QueryRiskRuleDto transforms enabled string query params into booleans', async () => {
    const pipe = new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    });

    const enabledTrue = await pipe.transform(
      { enabled: 'true' },
      { type: 'query', metatype: QueryRiskRuleDto },
    );
    expect(enabledTrue.enabled).toBe(true);

    const enabledFalse = await pipe.transform(
      { enabled: 'false' },
      { type: 'query', metatype: QueryRiskRuleDto },
    );
    expect(enabledFalse.enabled).toBe(false);
  });
});
