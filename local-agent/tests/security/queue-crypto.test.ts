import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { ClaudeCodeEventMapper } from '../../src/connectors/claude-code/event-mapper.js';
import { EventNormalizer } from '../../src/events/event-normalizer.js';
import { EventProcessor } from '../../src/events/event-processor.js';
import { QueueService } from '../../src/queue/queue.service.js';
import { SqliteQueueRepository } from '../../src/queue/sqlite.repository.js';
import {
  InMemoryKeyProvider,
  OsCredentialKeyProvider,
  QueueKeyLockedError,
  type OsCredentialStoreAdapter,
} from '../../src/security/key-provider.js';
import {
  derivePurposeKey,
  EncryptedRecordV1Schema,
  QueueCryptoService,
} from '../../src/security/queue-crypto.js';

describe('Phase 3 Gate: Encrypted SQLite Queue & Key Management', () => {
  let tempDir: string | null = null;
  const openRepos: Array<{ close(): void }> = [];

  afterEach(() => {
    while (openRepos.length > 0) {
      openRepos.pop()?.close();
    }
    if (tempDir && existsSync(tempDir)) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  it('uses AES-256-GCM with unique 96-bit nonces, HKDF key separation, and rejects tampered ciphertext/tag/AAD or wrong key', () => {
    const masterSecret = randomBytes(32);
    const otherSecret = randomBytes(32);

    // HKDF purpose separation
    const queueKey = derivePurposeKey(masterSecret, 'queue-encryption', 'k-1');
    const vaultKey = derivePurposeKey(masterSecret, 'token-vault', 'k-1');
    const authKey = derivePurposeKey(masterSecret, 'local-auth', 'k-1');
    expect(queueKey.equals(vaultKey)).toBe(false);
    expect(queueKey.equals(authKey)).toBe(false);
    expect(vaultKey.equals(authKey)).toBe(false);

    const crypto = new QueueCryptoService({ keyId: 'k-1', masterSecret });
    const wrongCrypto = new QueueCryptoService({ keyId: 'k-1', masterSecret: otherSecret });
    const aad = {
      eventId: '00000000-0000-4000-8000-000000000001',
      schemaVersion: '1.0.0',
      tableName: 'event_queue',
      installationId: 'inst-1',
    };

    // Nonce uniqueness across 2,000 encryptions
    const seenNonces = new Set<string>();
    for (let i = 0; i < 2000; i += 1) {
      const env = crypto.encryptJson('{"ok":true}', aad);
      seenNonces.add(env.nonceB64);
    }
    expect(seenNonces.size).toBe(2000);

    const envelope = crypto.encryptJson('{"secret":"safe-payload"}', aad);
    expect(EncryptedRecordV1Schema.safeParse(envelope).success).toBe(true);
    expect(crypto.decryptJson(envelope, aad)).toBe('{"secret":"safe-payload"}');

    // Wrong key fails authentication
    expect(() => wrongCrypto.decryptJson(envelope, aad)).toThrow();

    // Tampered ciphertext bit fails authentication
    const ctBuf = Buffer.from(envelope.ciphertextB64, 'base64');
    ctBuf[0] = (ctBuf[0] ?? 0) ^ 0x01;
    expect(() =>
      crypto.decryptJson({ ...envelope, ciphertextB64: ctBuf.toString('base64') }, aad),
    ).toThrow();

    // Tampered auth tag fails authentication
    const tagBuf = Buffer.from(envelope.tagB64, 'base64');
    tagBuf[0] = (tagBuf[0] ?? 0) ^ 0x01;
    expect(() =>
      crypto.decryptJson({ ...envelope, tagB64: tagBuf.toString('base64') }, aad),
    ).toThrow();

    // Mismatched AAD (e.g. moved to different eventId or installationId) fails authentication
    expect(() =>
      crypto.decryptJson(envelope, { ...aad, eventId: '00000000-0000-4000-8000-000000000999' }),
    ).toThrow();
    expect(() =>
      crypto.decryptJson(envelope, { ...aad, installationId: 'inst-other' }),
    ).toThrow();
  });

  it('encrypts SQLite payload_json at rest so DB/WAL/SHM files contain zero plaintext payload fields and stores safe error codes only', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'local-agent-enc-queue-'));
    const dbPath = join(tempDir, 'encrypted-queue.db');

    const storeMap = new Map<string, string>();
    const fakeOsStore: OsCredentialStoreAdapter = {
      name: 'mock-os-keychain',
      getSecret: (svc, acct) => storeMap.get(`${svc}:${acct}`) ?? null,
      setSecret: (svc, acct, val) => {
        storeMap.set(`${svc}:${acct}`, val);
        return true;
      },
    };
    const keyProvider = new OsCredentialKeyProvider({ store: fakeOsStore });

    const queue = new QueueService({ dbPath, keyProvider });
    openRepos.push(queue);

    const mapper = new ClaudeCodeEventMapper('1.0.0');
    const processor = new EventProcessor({
      eventNormalizer: new EventNormalizer({ deviceId: 'enc-device-01' }),
      queueService: queue,
    });

    const CANARY_SESSION = 'SESSION_CANARY_XYZZY_778899';
    const mapped = mapper.mapHookToEvent({
      hook_event_name: 'PostToolUse',
      session_id: CANARY_SESSION,
      tool_name: 'Read',
      tool_use_id: 'toolu_enc_1',
      tool_input: { file_path: '/workspace/src/app.ts' },
    });

    const { normalizedEvent } = processor.processMappedEvent(mapped);

    // Record failure with raw secret in error message -> stored last_error must be a safe code only
    queue.recordSubmissionFailure(
      normalizedEvent.eventId,
      'Backend 503 with secret Bearer sk-ant-api03-leakedsecret123456',
    );

    const row = queue.findById(normalizedEvent.eventId);
    expect(row).not.toBeNull();
    expect(row?.lastError).toBe('BACKEND_HTTP_5XX');
    expect(row?.payloadJson).not.toContain(CANARY_SESSION);
    expect(row?.payloadJson).toContain('"algorithm":"A256GCM"');

    // Decrypted read returns original normalized event intact
    const recent = queue.listRecent(10);
    expect(recent).toHaveLength(1);
    expect(recent[0]?.event.correlationId).toBe(CANARY_SESSION);

    // Raw DB, WAL, and SHM files must NOT contain plaintext session canary or secret
    for (const suffix of ['', '-wal', '-shm']) {
      const file = `${dbPath}${suffix}`;
      if (existsSync(file)) {
        const raw = readFileSync(file);
        expect(raw.includes(Buffer.from(CANARY_SESSION, 'utf8'))).toBe(false);
        expect(raw.includes(Buffer.from('sk-ant-api03-leakedsecret123456', 'utf8'))).toBe(false);
      }
    }
  });

  it('supports live key rotation and enters LOCKED recovery-required state on key loss without wiping data', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'local-agent-key-lifecycle-'));
    const dbPath = join(tempDir, 'lifecycle.db');

    const storeMap = new Map<string, string>();
    const fakeOsStore: OsCredentialStoreAdapter = {
      name: 'mock-os-keychain',
      getSecret: (svc, acct) => storeMap.get(`${svc}:${acct}`) ?? null,
      setSecret: (svc, acct, val) => {
        storeMap.set(`${svc}:${acct}`, val);
        return true;
      },
    };

    const provider1 = new OsCredentialKeyProvider({ store: fakeOsStore });
    const repo1 = new SqliteQueueRepository({ dbPath, keyProvider: provider1 });
    openRepos.push(repo1);

    const initialKeyId = repo1.getActiveKeyId();
    expect(initialKeyId).toBeTruthy();

    const mapper = new ClaudeCodeEventMapper('1.0.0');
    const processor = new EventProcessor({
      eventNormalizer: new EventNormalizer({ deviceId: 'rot-device-01' }),
      queueService: new QueueService({ repository: repo1 }),
    });

    const { normalizedEvent } = processor.processMappedEvent(
      mapper.mapHookToEvent({
        hook_event_name: 'PostToolUse',
        session_id: 'sess-rotate-1',
        tool_name: 'Bash',
        tool_use_id: 'toolu_rot_1',
        tool_input: { command: 'echo ok' },
      }),
    );

    // Rotate key and verify existing row is re-encrypted under new keyId
    const rotation = repo1.rotateEncryptionKey();
    expect(rotation.previousKeyId).toBe(initialKeyId);
    expect(rotation.newKeyId).not.toBe(initialKeyId);
    expect(rotation.reencryptedCount).toBe(1);

    const rotatedRow = repo1.getEventById(normalizedEvent.eventId);
    expect(rotatedRow?.keyId).toBe(rotation.newKeyId);
    expect(repo1.decryptRowPayload(rotatedRow!).eventId).toBe(normalizedEvent.eventId);
    repo1.close();

    // Simulate OS keychain loss -> reopening existing DB must enter LOCKED state & preserve data
    const emptyStore: OsCredentialStoreAdapter = {
      name: 'mock-empty-keychain',
      getSecret: () => null,
      setSecret: () => true,
    };
    const lostProvider = new OsCredentialKeyProvider({ store: emptyStore });
    const lockedRepo = new SqliteQueueRepository({ dbPath, keyProvider: lostProvider });
    openRepos.push(lockedRepo);

    expect(lockedRepo.getLockState().state).toBe('LOCKED');
    expect(lockedRepo.getStats().totalCount).toBe(1); // encrypted record preserved!
    expect(() => lockedRepo.fetchReadyBatch(10)).toThrow(QueueKeyLockedError);
    expect(() => lockedRepo.resetLockedQueue(false)).toThrow(QueueKeyLockedError);

    // Tampered DB row fails GCM authentication when opened with correct key
    lockedRepo.close();
    const rawDb = new DatabaseSync(dbPath);
    const rowBefore = rawDb
      .prepare('SELECT payload_json FROM event_queue WHERE event_id = ?')
      .get(normalizedEvent.eventId) as { payload_json: string };
    const envObj = JSON.parse(rowBefore.payload_json) as { ciphertextB64: string };
    const tampered = Buffer.from(envObj.ciphertextB64, 'base64');
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    envObj.ciphertextB64 = tampered.toString('base64');
    rawDb
      .prepare('UPDATE event_queue SET payload_json = ? WHERE event_id = ?')
      .run(JSON.stringify(envObj), normalizedEvent.eventId);
    rawDb.close();

    const reopenedRepo = new SqliteQueueRepository({ dbPath, keyProvider: provider1 });
    openRepos.push(reopenedRepo);
    expect(reopenedRepo.getLockState().state).toBe('UNLOCKED');
    const tamperedRow = reopenedRepo.getEventById(normalizedEvent.eventId)!;
    expect(() => reopenedRepo.decryptRowPayload(tamperedRow)).toThrow();

    // Explicit confirmed reset clears unrecoverable rows and unlocks with fresh key
    const emptyKeyProvider = new InMemoryKeyProvider();
    reopenedRepo.close();
    const repoToReset = new SqliteQueueRepository({
      dbPath,
      keyProvider: emptyKeyProvider,
    });
    openRepos.push(repoToReset);
    expect(repoToReset.getLockState().state).toBe('LOCKED');
    repoToReset.resetLockedQueue(true);
    expect(repoToReset.getLockState().state).toBe('UNLOCKED');
    expect(repoToReset.getStats().totalCount).toBe(0);
  });

  it('prunes expired delivered/failed events according to retention policy', () => {
    let fakeNow = Date.parse('2026-11-28T00:00:00.000Z');
    const queue = new QueueService({
      dbPath: ':memory:',
      now: () => fakeNow,
    });
    openRepos.push(queue);

    const mapper = new ClaudeCodeEventMapper('1.0.0');
    const processor = new EventProcessor({
      eventNormalizer: new EventNormalizer({ deviceId: 'ret-device-01' }),
      queueService: queue,
    });

    const { normalizedEvent } = processor.processMappedEvent(
      mapper.mapHookToEvent({
        hook_event_name: 'PostToolUse',
        tool_name: 'Read',
        tool_use_id: 'toolu_ret_1',
        tool_input: { file_path: '/workspace/a.ts' },
      }),
    );

    queue.acknowledgeDelivered([normalizedEvent.eventId]);
    expect(queue.pruneExpiredEvents(60_000)).toBe(0);

    fakeNow += 120_000;
    expect(queue.pruneExpiredEvents(60_000)).toBe(1);
    expect(queue.getStats().totalCount).toBe(0);
  });

  it('migrates seamlessly when pre-encryption legacy rows exist alongside new encrypted events', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'local-agent-legacy-db-'));
    const dbPath = join(tempDir, 'legacy.db');

    // Create a DB containing pre-Phase-3 plaintext row with key_id = 'legacy'
    const seedDb = new DatabaseSync(dbPath);
    seedDb.exec(`
      CREATE TABLE event_queue (
        event_id TEXT PRIMARY KEY,
        dedupe_key TEXT NOT NULL UNIQUE,
        event_type TEXT NOT NULL,
        severity TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING',
        retry_count INTEGER NOT NULL DEFAULT 0,
        next_attempt_at TEXT NOT NULL,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        delivered_at TEXT,
        schema_version TEXT NOT NULL DEFAULT '1.0.0',
        key_id TEXT NOT NULL DEFAULT 'legacy'
      );
    `);
    const legacyEvent = {
      eventId: '00000000-0000-4000-8000-000000000123',
      dedupeKey: 'b'.repeat(64),
      schemaVersion: '1.0.0',
      source: {
        integration: 'claude-code',
        connectorVersion: '1.0.0',
        deviceId: 'legacy-device',
        sourceKind: 'connector_hook',
      },
      eventType: 'file.read',
      category: 'file_access',
      occurredAt: '2026-11-26T00:00:00.000Z',
      confidence: 'observed',
      severity: 'info',
      summary: 'Legacy event',
      correlationId: null,
      metadata: { pathClass: 'SOURCE_FILE' },
      redaction: { applied: false, rules: [], redactedCount: 0 },
    };
    seedDb
      .prepare(
        `INSERT INTO event_queue (event_id, dedupe_key, event_type, severity, payload_json, status, retry_count, next_attempt_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'DELIVERED', 0, ?, ?, ?)`,
      )
      .run(
        legacyEvent.eventId,
        legacyEvent.dedupeKey,
        legacyEvent.eventType,
        legacyEvent.severity,
        JSON.stringify(legacyEvent),
        legacyEvent.occurredAt,
        legacyEvent.occurredAt,
        legacyEvent.occurredAt,
      );
    seedDb.close();

    const storeMap = new Map<string, string>();
    const keyProvider = new OsCredentialKeyProvider({
      store: {
        name: 'mock-os-keychain',
        getSecret: (svc, acct) => storeMap.get(`${svc}:${acct}`) ?? null,
        setSecret: (svc, acct, val) => {
          storeMap.set(`${svc}:${acct}`, val);
          return true;
        },
      },
    });

    const queue = new QueueService({ dbPath, keyProvider });
    openRepos.push(queue);

    // Must unlock cleanly without falsely entering LOCKED state on legacy plaintext rows
    expect(queue.getLockState().state).toBe('UNLOCKED');
    expect(queue.listRecent(10)).toHaveLength(1);

    // New events encrypt cleanly alongside legacy row
    const mapper = new ClaudeCodeEventMapper('1.0.0');
    const processor = new EventProcessor({
      eventNormalizer: new EventNormalizer({ deviceId: 'legacy-device' }),
      queueService: queue,
    });
    const { normalizedEvent } = processor.processMappedEvent(
      mapper.mapHookToEvent({
        hook_event_name: 'PostToolUse',
        tool_name: 'Read',
        tool_use_id: 'toolu_legacy_next',
        tool_input: { file_path: '/workspace/new.ts' },
      }),
    );

    const newRow = queue.findById(normalizedEvent.eventId);
    expect(newRow?.payloadJson).toContain('"algorithm":"A256GCM"');
    expect(queue.listRecent(10)).toHaveLength(2);
  });
});
