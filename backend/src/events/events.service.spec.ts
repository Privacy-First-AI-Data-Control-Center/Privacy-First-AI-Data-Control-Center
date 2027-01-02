import { NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { EventsService } from './events.service.js';

describe('EventsService', () => {
  it('enforces workspaceId scoping in findOne, getEventAttributes, and getEventTimeline (blocks cross-workspace IDOR)', async () => {
    const eventRepo = {
      findOne: vi.fn(async ({ where }: { where: { eventId: string; workspace?: { id: number } } }) => {
        if (where.eventId === 'evt-ws-2' && where.workspace?.id === 2) {
          return {
            eventId: 'evt-ws-2',
            occurredAt: new Date('2026-11-28T00:00:00.000Z'),
            receivedAt: new Date('2026-11-28T00:00:01.000Z'),
            schemaVersion: '1.0.0',
            attributes: [],
          };
        }
        return null;
      }),
    };

    const service = new EventsService(
      eventRepo as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    // Workspace 1 requesting an event owned by Workspace 2 must fail with 404
    await expect(service.findOne(1, 'evt-ws-2')).rejects.toThrow(NotFoundException);
    await expect(service.getEventAttributes(1, 'evt-ws-2')).rejects.toThrow(NotFoundException);
    await expect(service.getEventTimeline(1, 'evt-ws-2')).rejects.toThrow(NotFoundException);

    // Workspace 2 requesting its own event succeeds
    const found = await service.findOne(2, 'evt-ws-2');
    expect(found.eventId).toBe('evt-ws-2');
  });
});
