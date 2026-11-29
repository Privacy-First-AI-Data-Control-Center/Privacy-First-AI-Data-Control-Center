import { describe, expect, it, vi } from 'vitest';
import { EventsController } from './events.controller.js';
import type { EventsService } from './events.service.js';

describe('EventsController', () => {
  it('passes workspaceId to single-event reads and authenticated agentAuth to batch ingestion', async () => {
    const eventsService = {
      processBatch: vi.fn(async () => ({ success: true })),
      findOne: vi.fn(async () => ({ eventId: 'evt-1' })),
      getEventAttributes: vi.fn(async () => []),
      getEventTimeline: vi.fn(async () => ({ eventId: 'evt-1' })),
    } as unknown as EventsService;

    const controller = new EventsController(eventsService);
    expect(controller).toBeDefined();

    await controller.getEventDetail(10, 'evt-1');
    expect(eventsService.findOne).toHaveBeenCalledWith(10, 'evt-1');

    await controller.getEventAttributes(10, 'evt-1');
    expect(eventsService.getEventAttributes).toHaveBeenCalledWith(10, 'evt-1');

    await controller.getEventTimeline(10, 'evt-1');
    expect(eventsService.getEventTimeline).toHaveBeenCalledWith(10, 'evt-1');

    const agentAuth = {
      credentialId: 1,
      deviceId: 5,
      deviceName: 'dev-1',
      workspaceId: 10,
      installationId: 'inst-1',
    };
    await controller.ingestBatch(
      { deviceId: 'dev-1', sentAt: '2026-11-28T00:00:00.000Z', events: [] },
      { headers: {}, agentAuth },
      'idem-123',
    );
    expect(eventsService.processBatch).toHaveBeenCalledWith(
      expect.any(Object),
      agentAuth,
      'idem-123',
    );
  });
});
