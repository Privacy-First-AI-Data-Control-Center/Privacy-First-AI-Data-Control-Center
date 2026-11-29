import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentAuthService } from '../../src/backend/agent-auth.service.js';
import { BackendClient } from '../../src/backend/backend-client.js';
import {
  EVENT_SCHEMA_VERSION,
  type NormalizedAgentEvent,
} from '../../src/events/event.schema.js';
import { QueueService } from '../../src/queue/queue.service.js';
import { SqliteQueueRepository } from '../../src/queue/sqlite.repository.js';
import {
  OsCredentialKeyProvider,
  type OsCredentialStoreAdapter,
} from '../../src/security/key-provider.js';

function createNormalizedEvent(
  index: number,
  options: { dedupeKey?: string; correlationId?: string; occurredAtMs?: number } = {},
): NormalizedAgentEvent {
  return {
    eventId: randomUUID(),
    dedupeKey:
      options.dedupeKey ??
      `reliability-dedupe-${String(index).padStart(6, '0')}-${randomUUID().slice(0, 8)}`,
    schemaVersion: EVENT_SCHEMA_VERSION,
    source: {
      integration: 'claude-code',
      connectorVersion: '1.0.0',
      deviceId: 'reliability-device-01',
      sourceKind: 'connector_hook',
    },
    eventType: 'tool.command.completed',
    category: 'command_execution',
    occurredAt: new Date(options.occurredAtMs ?? 1_795_900_000_000 + index * 1000).toISOString(),
    confidence: 'observed',
    severity: 'info',
    summary: `Claude Code completed Bash command #${index}`,
    correlationId: options.correlationId ?? `sess-rel-${index % 16}`,
    metadata: {
      tool: 'Bash',
      phase: 'completed',
      operation: 'execute',
      commandRiskLevel: 'normal',
      outcome: 'success',
      errorCode: 'NONE',
      hookEventName: 'PostToolUse',
      toolName: 'Bash',
      toolUseId: `toolu_rel_${index}`,
      redactionCount: 0,
    },
    redaction: {
      applied: false,
      rules: [],
      redactedCount: 0,
    },
  };
}

function createMockKeyProvider(): OsCredentialKeyProvider {
  const storeMap = new Map<string, string>();
  const store: OsCredentialStoreAdapter = {
    name: 'mock-reliability-keychain',
    getSecret: (svc, acct) => storeMap.get(`${svc}:${acct}`) ?? null,
    setSecret: (svc, acct, val) => {
      storeMap.set(`${svc}:${acct}`, val);
      return true;
    },
  };
  return new OsCredentialKeyProvider({ store });
}

describe('Phase 10 Gate: Encrypted SQLite Queue Reliability Suite', () => {
  const openHandles: Array<{ close(): void }> = [];
  const tempDirs: string[] = [];

  function makeTempDbPath(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return join(dir, 'reliability-queue.db');
  }

  afterEach(() => {
    while (openHandles.length > 0) {
      openHandles.pop()?.close();
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      if (existsSync(dir)) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('handles a 1,000-event high-volume burst with zero data loss and intact FIFO encrypted decryption', () => {
    let fakeNow = Date.parse('2026-11-29T00:00:00.000Z');
    const dbPath = makeTempDbPath('local-agent-rel-burst-');
    const queue = new QueueService({
      dbPath,
      maxCapacity: 2000,
      now: () => fakeNow,
    });
    openHandles.push(queue);

    const expectedOrder: string[] = [];
    for (let i = 0; i < 1000; i += 1) {
      fakeNow += 10;
      const ev = createNormalizedEvent(i, { occurredAtMs: fakeNow });
      const res = queue.enqueue(ev);
      expect(res.enqueued).toBe(true);
      expect(res.duplicate).toBe(false);
      expect(res.droppedOldest).toBe(false);
      expectedOrder.push(ev.eventId);
    }

    expect(queue.getStats()).toEqual({
      pendingCount: 1000,
      deliveredCount: 0,
      failedCount: 0,
      totalCount: 1000,
    });

    // Drain in batches of 50 and verify strict FIFO ordering + decryption integrity
    const drainedIds: string[] = [];
    while (true) {
      const batch = queue.getReadyEvents(50);
      if (batch.length === 0) break;
      for (const item of batch) {
        expect(item.event.eventId).toBe(item.row.eventId);
        drainedIds.push(item.event.eventId);
      }
      const acked = queue.acknowledgeDelivered(batch.map((b) => b.row.eventId));
      expect(acked).toBe(batch.length);
    }

    expect(drainedIds).toEqual(expectedOrder);
    expect(queue.getStats()).toEqual({
      pendingCount: 0,
      deliveredCount: 1000,
      failedCount: 0,
      totalCount: 1000,
    });
  });

  it('absorbs high-volume duplicate dedupe bursts while returning canonical original eventIds', () => {
    const queue = new QueueService({ dbPath: ':memory:', maxCapacity: 500 });
    openHandles.push(queue);

    const canonicalIds = new Map<string, string>();
    let insertedCount = 0;
    let duplicateCount = 0;

    // 10 distinct dedupeKeys x 25 rapid deliveries each = 250 enqueue attempts
    for (let wave = 0; wave < 25; wave += 1) {
      for (let keyIdx = 0; keyIdx < 10; keyIdx += 1) {
        const sharedDedupeKey = `burst-shared-dedupe-key-${String(keyIdx).padStart(4, '0')}`;
        const ev = createNormalizedEvent(wave * 10 + keyIdx, {
          dedupeKey: sharedDedupeKey,
        });
        const res = queue.enqueue(ev);

        if (wave === 0) {
          expect(res.enqueued).toBe(true);
          expect(res.duplicate).toBe(false);
          canonicalIds.set(sharedDedupeKey, ev.eventId);
          insertedCount += 1;
        } else {
          expect(res.enqueued).toBe(false);
          expect(res.duplicate).toBe(true);
          expect(res.eventId).toBe(canonicalIds.get(sharedDedupeKey));
          duplicateCount += 1;
        }
      }
    }

    expect(insertedCount).toBe(10);
    expect(duplicateCount).toBe(240);
    expect(queue.getStats().pendingCount).toBe(10);
    expect(queue.getStats().totalCount).toBe(10);
  });

  it('handles backward and forward system clock skew safely across retries, ingestion, and retention', () => {
    let fakeNow = Date.parse('2026-11-29T12:00:00.000Z');
    const queue = new QueueService({
      dbPath: ':memory:',
      maxRetries: 5,
      baseDelayMs: 5_000,
      now: () => fakeNow,
    });
    openHandles.push(queue);

    const first = createNormalizedEvent(1, { occurredAtMs: fakeNow });
    queue.enqueue(first);

    // Trigger retry backoff -> scheduled ~5-6.25s in future from 12:00:00Z
    const failure = queue.recordSubmissionFailure(first.eventId, 'Backend 503 unavailable');
    expect(failure.status).toBe('PENDING');
    expect(failure.retryCount).toBe(1);
    const scheduledMs = Date.parse(failure.nextAttemptAt);
    expect(scheduledMs).toBeGreaterThanOrEqual(fakeNow + 5_000);

    // Simulate 1-hour backward NTP clock skew (11:00:00Z)
    fakeNow -= 3_600_000;

    // Event scheduled for 12:00:05Z must NOT prematurely fire while clock is at 11:00:00Z
    expect(queue.getReadyEvents(10)).toHaveLength(0);

    // Newly ingested event during backward clock skew still stores, decrypts, and fetches cleanly
    const skewedEvent = createNormalizedEvent(2, { occurredAtMs: fakeNow });
    const skewedRes = queue.enqueue(skewedEvent);
    expect(skewedRes.enqueued).toBe(true);

    const readyDuringSkew = queue.getReadyEvents(10);
    expect(readyDuringSkew.map((r) => r.event.eventId)).toEqual([skewedEvent.eventId]);
    queue.acknowledgeDelivered([skewedEvent.eventId]);

    // Retention pruning under backward skew must NEVER delete newly delivered or pending records
    expect(queue.pruneExpiredEvents(60_000)).toBe(0);
    expect(queue.getStats().totalCount).toBe(2);

    // Jump clock forward past the scheduled retry timestamp (12:01:00Z)
    fakeNow = Date.parse('2026-11-29T12:01:00.000Z');
    const readyAfterJump = queue.getReadyEvents(10);
    expect(readyAfterJump.map((r) => r.event.eventId)).toEqual([first.eventId]);
    queue.acknowledgeDelivered([first.eventId]);
    expect(queue.getStats().pendingCount).toBe(0);
    expect(queue.getStats().deliveredCount).toBe(2);
  });

  it('enforces bounded pending capacity by evicting oldest pending records while ignoring delivered history', () => {
    let fakeNow = Date.parse('2026-11-29T00:00:00.000Z');
    const maxCapacity = 50;
    const queue = new QueueService({
      dbPath: ':memory:',
      maxCapacity,
      now: () => fakeNow,
    });
    openHandles.push(queue);

    // 1. Insert 50 events and deliver all 50 -> delivered rows must NOT consume pending cap
    const deliveredIds: string[] = [];
    for (let i = 0; i < 50; i += 1) {
      fakeNow += 1000;
      const ev = createNormalizedEvent(i, { occurredAtMs: fakeNow });
      const res = queue.enqueue(ev);
      expect(res.droppedOldest).toBe(false);
      deliveredIds.push(ev.eventId);
    }
    queue.acknowledgeDelivered(deliveredIds);
    expect(queue.getStats().deliveredCount).toBe(50);

    // 2. Overflow pending queue with 120 new events -> oldest 70 pending must be evicted
    const pendingEvents: NormalizedAgentEvent[] = [];
    for (let i = 0; i < 120; i += 1) {
      fakeNow += 1000;
      const ev = createNormalizedEvent(1000 + i, { occurredAtMs: fakeNow });
      const res = queue.enqueue(ev);
      expect(res.enqueued).toBe(true);
      expect(res.droppedOldest).toBe(i >= maxCapacity);
      pendingEvents.push(ev);
    }

    expect(queue.getStats().pendingCount).toBe(maxCapacity);
    expect(queue.getStats().deliveredCount).toBe(50);

    // Oldest 70 pending events were evicted
    for (let i = 0; i < 70; i += 1) {
      expect(queue.findById(pendingEvents[i]!.eventId)).toBeNull();
    }
    // Newest 50 pending events remain intact and decrypt cleanly
    const surviving = queue.getReadyEvents(100);
    expect(surviving).toHaveLength(maxCapacity);
    expect(surviving.map((s) => s.event.eventId)).toEqual(
      pendingEvents.slice(70).map((e) => e.eventId),
    );
  });

  it('survives a 24-hour simulated backend outage and recovers the entire encrypted backlog cleanly', async () => {
    let fakeNow = Date.parse('2026-11-29T00:00:00.000Z');
    const dbPath = makeTempDbPath('local-agent-rel-outage-');
    const keyProvider = createMockKeyProvider();
    const queue = new QueueService({
      dbPath,
      keyProvider,
      maxCapacity: 5000,
      maxRetries: 50, // high retry budget for extended 24h outage simulation
      baseDelayMs: 5_000,
      now: () => fakeNow,
    });
    openHandles.push(queue);

    const authService = new AgentAuthService({
      deviceId: 'rel-outage-device-01',
      credentialToken: 'rel-outage-cred-token-01',
    });

    let backendOnline = false;
    const deliveredEventIds: string[] = [];

    const mockFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (!backendOnline) {
        return new Response(JSON.stringify({ error: 'service unavailable' }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        });
      }
      const parsed = JSON.parse(String(init?.body ?? '{}')) as {
        events?: NormalizedAgentEvent[];
      };
      for (const ev of parsed.events ?? []) {
        deliveredEventIds.push(ev.eventId);
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const backendClient = new BackendClient({
      baseUrl: 'http://127.0.0.1:3001/api/v1',
      agentAuthService: authService,
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    // Simulate 24 hours of hourly bursts (24 hours x 10 events = 240 events) during complete outage
    const expectedIds: string[] = [];
    const CANARY_CORR = 'OUTAGE_CORRELATION_CANARY_9988';

    for (let hour = 0; hour < 24; hour += 1) {
      for (let j = 0; j < 10; j += 1) {
        fakeNow += 5_000;
        const ev = createNormalizedEvent(hour * 10 + j, {
          correlationId: `${CANARY_CORR}_${hour}`,
          occurredAtMs: fakeNow,
        });
        queue.enqueue(ev);
        expectedIds.push(ev.eventId);
      }

      // Attempt a sync flush every hour during outage (fails with 503, schedules capped backoff <= 300s)
      const attempt = await backendClient.flushPendingQueueBatch(queue, 50);
      expect(attempt.deliveredCount).toBe(0);
      expect(attempt.failedCount).toBeGreaterThan(0);

      // Advance remaining hour
      fakeNow += 3_600_000 - 50_000;
    }

    // Verify all 240 events are safely buffered as PENDING with safe error codes & encrypted at rest
    const statsBeforeRecovery = queue.getStats();
    expect(statsBeforeRecovery.pendingCount).toBe(240);
    expect(statsBeforeRecovery.failedCount).toBe(0);

    const sampleRow = queue.findById(expectedIds[0]!);
    expect(sampleRow?.lastError).toBe('BACKEND_HTTP_5XX');
    expect(sampleRow?.payloadJson).not.toContain(CANARY_CORR);

    for (const suffix of ['', '-wal', '-shm']) {
      const file = `${dbPath}${suffix}`;
      if (existsSync(file)) {
        expect(readFileSync(file).includes(Buffer.from(CANARY_CORR, 'utf8'))).toBe(false);
      }
    }

    // Restore backend at T+24h+10m (past max 300s backoff cap + jitter) and drain entire backlog
    fakeNow += 600_000;
    backendOnline = true;

    let totalFlushed = 0;
    for (let round = 0; round < 20; round += 1) {
      const flush = await backendClient.flushPendingQueueBatch(queue, 50);
      totalFlushed += flush.deliveredCount;
      if (flush.attemptedCount === 0) break;
    }

    expect(totalFlushed).toBe(240);
    expect(deliveredEventIds).toHaveLength(240);
    expect(new Set(deliveredEventIds)).toEqual(new Set(expectedIds));
    expect(queue.getStats()).toEqual({
      pendingCount: 0,
      deliveredCount: 240,
      failedCount: 0,
      totalCount: 240,
    });
  });

  it('isolates corrupt ciphertext, tampered tags, malformed envelopes, and AAD-swapped rows without breaking valid sibling records', () => {
    const dbPath = makeTempDbPath('local-agent-rel-corrupt-');
    const keyProvider = createMockKeyProvider();
    const repo = new SqliteQueueRepository({
      dbPath,
      keyProvider,
      installationId: 'rel-corrupt-inst-01',
    });
    openHandles.push(repo);

    const events = [
      createNormalizedEvent(1), // valid #1
      createNormalizedEvent(2), // will get flipped ciphertext bit
      createNormalizedEvent(3), // will get flipped auth tag bit
      createNormalizedEvent(4), // will get malformed JSON
      createNormalizedEvent(5), // will get payload swapped from event #1 (AAD mismatch!)
      createNormalizedEvent(6), // valid #2
    ];

    for (const ev of events) {
      expect(repo.insertEvent(ev).enqueued).toBe(true);
    }
    repo.close();

    // Corrupt rows 2..5 directly in SQLite on disk
    const rawDb = new DatabaseSync(dbPath);
    try {
      const getPayload = (id: string) =>
        (
          rawDb
            .prepare('SELECT payload_json FROM event_queue WHERE event_id = ?')
            .get(id) as { payload_json: string }
        ).payload_json;
      const setPayload = (id: string, payload: string) => {
        rawDb
          .prepare('UPDATE event_queue SET payload_json = ? WHERE event_id = ?')
          .run(payload, id);
      };

      // Row 2: flip ciphertext bit
      const env2 = JSON.parse(getPayload(events[1]!.eventId)) as { ciphertextB64: string };
      const ctBuf = Buffer.from(env2.ciphertextB64, 'base64');
      ctBuf[0] = (ctBuf[0] ?? 0) ^ 0x80;
      env2.ciphertextB64 = ctBuf.toString('base64');
      setPayload(events[1]!.eventId, JSON.stringify(env2));

      // Row 3: flip GCM auth tag bit
      const env3 = JSON.parse(getPayload(events[2]!.eventId)) as { tagB64: string };
      const tagBuf = Buffer.from(env3.tagB64, 'base64');
      tagBuf[0] = (tagBuf[0] ?? 0) ^ 0x01;
      env3.tagB64 = tagBuf.toString('base64');
      setPayload(events[2]!.eventId, JSON.stringify(env3));

      // Row 4: truncated / invalid JSON envelope
      setPayload(events[3]!.eventId, '{"version":1,"algorithm":"A256GCM","corrupt":');

      // Row 5: valid ciphertext copied from Row 1 -> AAD eventId mismatch must fail authentication!
      setPayload(events[4]!.eventId, getPayload(events[0]!.eventId));
    } finally {
      rawDb.close();
    }

    // Reopen repository with original key provider
    const reopened = new SqliteQueueRepository({
      dbPath,
      keyProvider,
      installationId: 'rel-corrupt-inst-01',
    });
    openHandles.push(reopened);

    expect(reopened.getLockState().state).toBe('UNLOCKED');
    const batch = reopened.fetchReadyBatch(10);
    expect(batch).toHaveLength(6);

    const decryptedValidIds: string[] = [];
    const failedCorruptIds: string[] = [];

    for (const row of batch) {
      try {
        const decrypted = reopened.decryptRowPayload(row);
        decryptedValidIds.push(decrypted.eventId);
      } catch {
        failedCorruptIds.push(row.eventId);
      }
    }

    // Corrupted rows 2..5 fail closed (never leak tampered/swapped data)
    expect(failedCorruptIds).toEqual([
      events[1]!.eventId,
      events[2]!.eventId,
      events[3]!.eventId,
      events[4]!.eventId,
    ]);

    // Valid sibling rows 1 and 6 continue decrypting and acknowledging cleanly!
    expect(decryptedValidIds).toEqual([events[0]!.eventId, events[5]!.eventId]);
    expect(reopened.markDelivered(decryptedValidIds)).toBe(2);
    expect(reopened.getStats().deliveredCount).toBe(2);
    expect(reopened.getStats().pendingCount).toBe(4);
  });
});
