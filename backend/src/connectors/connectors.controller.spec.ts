import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { describe, beforeEach, expect, it, vi } from 'vitest';
import { ConnectorsController } from './connectors.controller.js';
import { ConnectorsService } from './connectors.service.js';
import { ConnectorTypes } from './entities/connector.entity.js';

describe('ConnectorsController', () => {
  let controller: ConnectorsController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [ConnectorsController],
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

    controller = module.get<ConnectorsController>(ConnectorsController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });
});
