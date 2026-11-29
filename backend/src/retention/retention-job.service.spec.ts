import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { describe, beforeEach, expect, it, vi } from 'vitest';
import { RetentionJobService } from './retention-job.service.js';
import { RetentionSettings } from './entities/retention-settings.entity.js';
import { Alerts } from '../alert/entities/alerts.entity.js';
import { Events } from '../events/entities/event.entity.js';
import { AuditLogsService } from '../audit-logs/audit-logs.service.js';

describe('RetentionJobService', () => {
  let service: RetentionJobService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RetentionJobService,
        { provide: getRepositoryToken(RetentionSettings), useValue: { find: vi.fn() } },
        { provide: getRepositoryToken(Alerts), useValue: { find: vi.fn(), delete: vi.fn() } },
        { provide: getRepositoryToken(Events), useValue: { find: vi.fn(), delete: vi.fn() } },
        { provide: AuditLogsService, useValue: { log: vi.fn() } },
      ],
    }).compile();

    service = module.get<RetentionJobService>(RetentionJobService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
