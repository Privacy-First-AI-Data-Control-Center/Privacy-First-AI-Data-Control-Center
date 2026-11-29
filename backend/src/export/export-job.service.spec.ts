import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { describe, beforeEach, expect, it, vi } from 'vitest';
import { ExportJobService } from './export-job.service.js';
import { ExportJobs } from './entities/export.entity.js';
import { Events } from '../events/entities/event.entity.js';
import { AuditLogsService } from '../audit-logs/audit-logs.service.js';

describe('ExportJobService', () => {
  let service: ExportJobService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ExportJobService,
        {
          provide: getRepositoryToken(ExportJobs),
          useValue: { find: vi.fn(), save: vi.fn() },
        },
        {
          provide: getRepositoryToken(Events),
          useValue: { find: vi.fn() },
        },
        {
          provide: AuditLogsService,
          useValue: { log: vi.fn() },
        },
      ],
    }).compile();

    service = module.get<ExportJobService>(ExportJobService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
