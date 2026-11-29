import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { describe, beforeEach, expect, it, vi } from 'vitest';
import { IntegrationsService } from './integrations.service.js';
import { Integrations } from './entities/integration.entity.js';
import { IntegrationCapabilities } from './entities/integration-capability.entity.js';
import { Workspaces } from '../workspace/entity/workspaces.js';
import { ConnectorTypes } from '../connectors/entities/connector.entity.js';
import { ConnectorsService } from '../connectors/connectors.service.js';
import { AuditLogsService } from '../audit-logs/audit-logs.service.js';

describe('IntegrationsService', () => {
  let service: IntegrationsService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        IntegrationsService,
        { provide: getRepositoryToken(Integrations), useValue: { find: vi.fn(), findOne: vi.fn(), save: vi.fn() } },
        { provide: getRepositoryToken(IntegrationCapabilities), useValue: { find: vi.fn(), save: vi.fn() } },
        { provide: getRepositoryToken(Workspaces), useValue: { findOne: vi.fn() } },
        { provide: getRepositoryToken(ConnectorTypes), useValue: { findOne: vi.fn() } },
        { provide: ConnectorsService, useValue: { getCapabilities: vi.fn() } },
        { provide: AuditLogsService, useValue: { log: vi.fn() } },
        { provide: DataSource, useValue: { createQueryRunner: vi.fn() } },
      ],
    }).compile();

    service = module.get<IntegrationsService>(IntegrationsService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
