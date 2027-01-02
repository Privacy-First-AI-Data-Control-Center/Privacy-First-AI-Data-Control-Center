import 'reflect-metadata';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { AlertService } from './alert.service.js';
import { AlertController } from './alert.controller.js';
import { WORKSPACE_ROLES_KEY } from './guard/workspace-roles.decorator.js';
import { Role } from '../user/enum/role.js';
import { ExportJobService } from '../export/export-job.service.js';
import { ExportService } from '../export/export.service.js';
import { ExportStatus } from '../export/enum/export-status.js';
import { DeletionJobService } from '../deletion-requests/deletion-job.service.service.js';
import { DeletionStatus } from '../deletion-requests/enum/deletion-status.js';
import { AuditLogsService } from '../audit-logs/audit-logs.service.js';
import { DashboardController } from '../dashboard/dashboard.controller.js';
import { RetentionController } from '../retention/retention.controller.js';
import { MonitoringSearchController } from '../monitoring-search/monitoring-search.controller.js';
import { HealthService } from '../health/health.service.js';

const audit = () => ({ log: vi.fn().mockResolvedValue(undefined) });
const rolesOf = (cls: any, method: string): Role[] =>
  Reflect.getMetadata(WORKSPACE_ROLES_KEY, cls.prototype[method]) ?? Reflect.getMetadata(WORKSPACE_ROLES_KEY, cls);

function alertService(overrides: Record<string, any> = {}) {
  const alertRepo = {
    findOne: vi.fn(),
    findAndCount: vi.fn().mockResolvedValue([[], 0]),
    update: vi.fn(),
    create: vi.fn((x) => x),
    save: vi.fn(async (x) => ({ ...x, id: 9 })),
    ...overrides.alertRepo,
  };
  const riskFindingRepo = { findOne: vi.fn(), ...overrides.riskFindingRepo };
  const service = new AlertService(
    alertRepo as any,
    { save: vi.fn(), find: vi.fn() } as any,
    {} as any,
    {} as any,
    riskFindingRepo as any,
    { notifyCreated: vi.fn().mockResolvedValue(undefined) } as any,
    audit() as any,
  );
  return { service, alertRepo, riskFindingRepo };
}

describe('Member 4 RBAC matches the project guide route table', () => {
  it('keeps VIEWER out of alert routes (guide: O/A/M)', () => {
    for (const m of ['getAllAlerts', 'getAlertById', 'getAlertHistory', 'getStatistics']) {
      expect(rolesOf(AlertController, m)).toEqual([Role.OWNER, Role.ADMIN, Role.MEMBER]);
    }
    for (const m of ['updateAlert', 'reopenAlert', 'assignAlert']) {
      expect(rolesOf(AlertController, m)).toEqual([Role.OWNER, Role.ADMIN]);
    }
  });

  it('limits dashboard alerts/policy-performance to O/A/M and keeps the rest open to VIEWER', () => {
    expect(rolesOf(DashboardController, 'getAlerts')).not.toContain(Role.VIEWER);
    expect(rolesOf(DashboardController, 'getPolicyPerformance')).not.toContain(Role.VIEWER);
    for (const m of ['getOverview', 'getActivity', 'getRisk', 'getSensitiveData']) {
      expect(rolesOf(DashboardController, m)).toContain(Role.VIEWER);
    }
  });

  it('limits retention reads to O/A and coverage to O/A/M', () => {
    expect(rolesOf(RetentionController, 'getAllSettings')).toEqual([Role.OWNER, Role.ADMIN]);
    expect(rolesOf(RetentionController, 'getSettingById')).toEqual([Role.OWNER, Role.ADMIN]);
    expect(rolesOf(MonitoringSearchController, 'getWorkspaceCoverage')).toEqual([Role.OWNER, Role.ADMIN, Role.MEMBER]);
    expect(rolesOf(MonitoringSearchController, 'getDeviceCoverage')).toEqual([Role.OWNER, Role.ADMIN, Role.MEMBER]);
  });

  it('serves the guide paths (/workspaces/...) and keeps the old singular alias', () => {
    expect(Reflect.getMetadata('path', AlertController)).toEqual([
      'workspaces/:workspaceId/alerts',
      'workspace/:workspaceId/alerts',
    ]);
  });
});

describe('AlertService', () => {
  it('rejects an empty update instead of letting TypeORM throw a 500', async () => {
    const { service, alertRepo } = alertService();
    await expect(service.updateAlert(1, 2, {}, 3)).rejects.toBeInstanceOf(BadRequestException);
    expect(alertRepo.update).not.toHaveBeenCalled();
  });

  it('refuses to link a risk finding from another workspace', async () => {
    const { service, alertRepo } = alertService({ riskFindingRepo: { findOne: vi.fn().mockResolvedValue(null) } });
    await expect(
      service.createManualAlert(1, { riskFindingId: 77, alertType: 'POLICY_VIOLATION', title: 't', severity: 'LOW' } as any, 3),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(alertRepo.save).not.toHaveBeenCalled();
  });

  it('filters and paginates the alert list', async () => {
    const { service, alertRepo } = alertService({ alertRepo: { findAndCount: vi.fn().mockResolvedValue([[{ id: 1 }], 41]) } });
    const result = await service.getAllAlerts(5, { status: 'OPEN', alertType: 'POLICY_VIOLATION', page: 3, limit: 20 } as any);
    const options = alertRepo.findAndCount.mock.calls[0][0];
    expect(options.where).toMatchObject({ workspaceId: 5, status: 'OPEN', alertType: 'POLICY_VIOLATION' });
    expect(options.skip).toBe(40);
    expect(result.meta).toEqual({ total: 41, page: 3, limit: 20, totalPages: 3 });
  });

  it('rejects a reversed date range', async () => {
    const { service } = alertService();
    await expect(
      service.getAllAlerts(5, { from: new Date('2026-02-01'), to: new Date('2026-01-01') } as any),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('Export and deletion workers claim jobs atomically', () => {
  it('skips an export the user cancelled after the worker read it', async () => {
    const exportRepo = {
      find: vi.fn().mockResolvedValue([{ id: 4, workspaceId: 1, status: ExportStatus.PENDING, filters: {} }]),
      update: vi.fn().mockResolvedValue({ affected: 0 }),
      save: vi.fn(),
    };
    const eventRepo = { find: vi.fn() };
    const worker = new ExportJobService(exportRepo as any, eventRepo as any, audit() as any);
    await worker.processPendingExports();
    expect(exportRepo.update).toHaveBeenCalledWith(
      { id: 4, status: ExportStatus.PENDING },
      { status: ExportStatus.RUNNING },
    );
    expect(eventRepo.find).not.toHaveBeenCalled();
    expect(exportRepo.save).not.toHaveBeenCalled();
  });

  it('skips a deletion request the user cancelled after the worker read it', async () => {
    const deletionRepo = {
      find: vi.fn().mockResolvedValue([{ id: 8, workspaceId: 1, status: DeletionStatus.PENDING, scope: {} }]),
      update: vi.fn().mockResolvedValue({ affected: 0 }),
      save: vi.fn(),
    };
    const eventRepo = { find: vi.fn(), delete: vi.fn(), count: vi.fn() };
    const worker = new DeletionJobService(deletionRepo as any, eventRepo as any, audit() as any);
    await worker.processPendingRequests();
    expect(eventRepo.delete).not.toHaveBeenCalled();
    expect(deletionRepo.save).not.toHaveBeenCalled();
  });

  it('cancels an export with a conditional update and never leaks the server file path', async () => {
    const job = { id: 4, workspaceId: 1, status: ExportStatus.PENDING, fileReference: '/srv/api/exports/export-4.json' };
    const exportRepo = {
      findOne: vi.fn().mockResolvedValue(job),
      find: vi.fn().mockResolvedValue([job]),
      update: vi.fn().mockResolvedValue({ affected: 0 }),
    };
    const service = new ExportService(exportRepo as any, {} as any, audit() as any);
    await expect(service.cancelExports(1, 4, 2)).rejects.toBeInstanceOf(ConflictException);
    expect(JSON.stringify(await service.getAllExports(1))).not.toContain('/srv/api');
    expect(JSON.stringify(await service.getExportsById(1, 4))).not.toContain('/srv/api');
  });
});

describe('AuditLogsService', () => {
  it('does not turn a failed audit write into a client error', async () => {
    const service = new AuditLogsService({ save: vi.fn().mockRejectedValue(new Error('db down')) } as any);
    await expect(
      service.log({ workspaceId: 1, action: 'X', targetType: 'Y' }),
    ).resolves.toBeUndefined();
  });

  it('paginates audit log search', async () => {
    const auditRepo = { findAndCount: vi.fn().mockResolvedValue([[], 0]) };
    const service = new AuditLogsService(auditRepo as any);
    const result = await service.getAllLogs(1, { page: 2, limit: 10 } as any);
    expect(auditRepo.findAndCount.mock.calls[0][0]).toMatchObject({ skip: 10, take: 10 });
    expect(result.meta.totalPages).toBe(0);
  });
});

describe('HealthService', () => {
  it('reports the database as down when the check hangs', async () => {
    vi.useFakeTimers();
    const service = new HealthService({ query: () => new Promise(() => {}) } as any);
    const pending = service.health();
    await vi.advanceTimersByTimeAsync(3000);
    await expect(pending).resolves.toMatchObject({ status: 'error', database: 'down' });
    vi.useRealTimers();
  });
});
