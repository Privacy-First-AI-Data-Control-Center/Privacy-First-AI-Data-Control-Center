import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { describe, beforeEach, expect, it, vi } from 'vitest';
import { DeletionJobService } from './deletion-job.service.service.js';
import { DeletionRequests } from './entities/deletion-requests.entity.js';
import { Events } from '../events/entities/event.entity.js';
import { AuditLogsService } from '../audit-logs/audit-logs.service.js';

describe('DeletionJobService', () => {
  let service: DeletionJobService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DeletionJobService,
        {
          provide: getRepositoryToken(DeletionRequests),
          useValue: { find: vi.fn(), save: vi.fn() },
        },
        {
          provide: getRepositoryToken(Events),
          useValue: { find: vi.fn(), delete: vi.fn(), count: vi.fn() },
        },
        {
          provide: AuditLogsService,
          useValue: { log: vi.fn() },
        },
      ],
    }).compile();

    service = module.get<DeletionJobService>(DeletionJobService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
