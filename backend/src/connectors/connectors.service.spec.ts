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

  it('seeds default connectors including codex on module init and exposes codex capabilities', async () => {
    const repo = (service as unknown as { connectorRepo: { findOne: ReturnType<typeof vi.fn>; save: ReturnType<typeof vi.fn> } }).connectorRepo;
    await service.onModuleInit();
    expect(repo.save).toHaveBeenCalledWith(
      expect.objectContaining({ slug: 'codex', displayName: 'OpenAI Codex CLI', vendor: 'OpenAI' }),
    );

    repo.findOne.mockResolvedValueOnce({
      id: 4,
      slug: 'codex',
      displayName: 'OpenAI Codex CLI',
    });
    const caps = await service.getCapabilities(4);
    expect(caps.slug).toBe('codex');
    expect(caps.capabilities.map((c) => c.code)).toEqual(
      expect.arrayContaining(['hook.pre_tool_use', 'hook.post_tool_use', 'hook.session_lifecycle']),
    );
  });
});
