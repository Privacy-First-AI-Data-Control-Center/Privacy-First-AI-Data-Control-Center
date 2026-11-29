import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { describe, beforeEach, expect, it, vi } from 'vitest';
import { ConnectorsService } from './connectors.service.js';
import { ConnectorTypes } from './entities/connector.entity.js';

describe('ConnectorsService', () => {
  let service: ConnectorsService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ConnectorsService,
        {
          provide: getRepositoryToken(ConnectorTypes),
          useValue: {
            find: vi.fn(async () => []),
            findOne: vi.fn(async () => null),
            create: vi.fn((dto) => dto),
            save: vi.fn(async (entity) => entity),
          },
        },
      ],
    }).compile();

    service = module.get<ConnectorsService>(ConnectorsService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
