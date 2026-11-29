import { randomInt, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { NormalizedAgentEvent } from '../events/event.schema.js';
import {
  InMemoryKeyProvider,
  type KeyProvider,
  type KeyProviderState,
  QueueKeyLockedError,
} from '../security/key-provider.js';
import {
  QueueCryptoService,
  type RecordAadContext,
} from '../security/queue-crypto.js';

export type QueueItemStatus = 'PENDING' | 'DELIVERED' | 'FAILED';

export type QueueSafeErrorCode =
  | 'BACKEND_UNAVAILABLE'
  | 'BACKEND_HTTP_4XX'
  | 'BACKEND_HTTP_5XX'
  | 'AUTH_REVOKED'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'DELIVERY_FAILED';

export interface QueuedEventRow {
  eventId: string;
  dedupeKey: string;
  eventType: string;
  severity: string;
  payloadJson: string;
  schemaVersion: string;
  keyId: string;
  status: QueueItemStatus;
  retryCount: number;
  nextAttemptAt: string;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  deliveredAt: string | null;
}

export interface EnqueueResult {
  enqueued: boolean;
  duplicate: boolean;
  droppedOldest: boolean;
  eventId: string;
  dedupeKey: string;
}

export interface QueueStats {
  pendingCount: number;
  deliveredCount: number;
  failedCount: number;
  totalCount: number;
}

export interface SqliteQueueRepositoryOptions {
  dbPath?: string;
  keyProvider?: KeyProvider;
  installationId?: string;
  now?: () => number;
}

const QUEUE_TABLE_NAME = 'event_queue';

export function sanitizeQueueErrorCode(rawError: string): QueueSafeErrorCode {
  const lower = rawError.toLowerCase();
  if (lower.includes('401') || lower.includes('403') || lower.includes('revoked')) {
    return 'AUTH_REVOKED';
  }
  if (lower.includes('timeout') || lower.includes('abort')) {
    return 'TIMEOUT';
  }
  if (lower.includes('500') || lower.includes('502') || lower.includes('503') || lower.includes('504')) {
    return 'BACKEND_HTTP_5XX';
  }
  if (lower.includes('400') || lower.includes('404') || lower.includes('409') || lower.includes('422') || lower.includes('429')) {
    return 'BACKEND_HTTP_4XX';
  }
  if (lower.includes('econn') || lower.includes('enotfound') || lower.includes('network') || lower.includes('fetch')) {
    return 'NETWORK_ERROR';
  }
  if (lower.includes('unavailable')) {
    return 'BACKEND_UNAVAILABLE';
  }
  return 'DELIVERY_FAILED';
}

export class SqliteQueueRepository {
  private readonly db: DatabaseSync;
  private readonly keyProvider: KeyProvider;
  private readonly now: () => number;
  private cryptoService: QueueCryptoService | null = null;
  private installationId: string;
  private lockState: KeyProviderState = 'LOCKED';
  private lockReason: string | null = null;
  private isClosed = false;

  constructor(pathOrOptions: string | SqliteQueueRepositoryOptions = ':memory:') {
    const opts: SqliteQueueRepositoryOptions =
      typeof pathOrOptions === 'string' ? { dbPath: pathOrOptions } : pathOrOptions;

    const dbPath = opts.dbPath ?? ':memory:';
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }

    this.keyProvider = opts.keyProvider ?? new InMemoryKeyProvider();
    this.now = opts.now ?? (() => Date.now());
    this.db = new DatabaseSync(dbPath);
    this.initializeSchema();
    this.installationId = this.loadOrCreateInstallationId(opts.installationId);
    this.initializeCrypto();
  }

  public getLockState(): { state: KeyProviderState; reason: string | null } {
    return { state: this.lockState, reason: this.lockReason };
  }

  public getInstallationId(): string {
    return this.installationId;
  }

  public getActiveKeyId(): string | null {
    return this.cryptoService?.getActiveKeyId() ?? null;
  }

  private initializeSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;

      CREATE TABLE IF NOT EXISTS queue_meta (
        meta_key TEXT PRIMARY KEY,
        meta_value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS event_queue (
        event_id TEXT PRIMARY KEY,
        dedupe_key TEXT NOT NULL UNIQUE,
        event_type TEXT NOT NULL,
        severity TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        schema_version TEXT NOT NULL DEFAULT '1.0.0',
        key_id TEXT NOT NULL DEFAULT 'legacy',
        status TEXT NOT NULL DEFAULT 'PENDING',
        retry_count INTEGER NOT NULL DEFAULT 0,
        next_attempt_at TEXT NOT NULL,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        delivered_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_event_queue_status_next_attempt
        ON event_queue (status, next_attempt_at);
    `);

    // Forward-compatible column check for pre-Phase-3 SQLite files
    const columns = this.db
      .prepare(`PRAGMA table_info(${QUEUE_TABLE_NAME})`)
      .all() as Array<{ name: string }>;
    const colNames = new Set(columns.map((c) => c.name));
    if (!colNames.has('schema_version')) {
      this.db.exec(
        `ALTER TABLE ${QUEUE_TABLE_NAME} ADD COLUMN schema_version TEXT NOT NULL DEFAULT '1.0.0'`,
      );
    }
    if (!colNames.has('key_id')) {
      this.db.exec(
        `ALTER TABLE ${QUEUE_TABLE_NAME} ADD COLUMN key_id TEXT NOT NULL DEFAULT 'legacy'`,
      );
    }
  }

  private getMeta(key: string): string | null {
    const row = this.db
      .prepare('SELECT meta_value FROM queue_meta WHERE meta_key = ?')
      .get(key) as { meta_value: string } | undefined;
    return row?.meta_value ?? null;
  }

  private setMeta(key: string, value: string): void {
    const nowIso = new Date(this.now()).toISOString();
    this.db
      .prepare(
        `INSERT INTO queue_meta (meta_key, meta_value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(meta_key) DO UPDATE SET meta_value = excluded.meta_value, updated_at = excluded.updated_at`,
      )
      .run(key, value, nowIso);
  }

  private loadOrCreateInstallationId(preferred?: string): string {
    const existing = this.getMeta('installation_id');
    if (existing) {
      return existing;
    }
    const created = preferred?.trim() || `inst-${randomUUID()}`;
    this.setMeta('installation_id', created);
    return created;
  }

  private initializeCrypto(): void {
    const expectedKeyId = this.getMeta('active_key_id');
    const encryptedRowCount = (
      this.db
        .prepare(
          `SELECT COUNT(*) as count FROM ${QUEUE_TABLE_NAME} WHERE key_id != 'legacy'`,
        )
        .get() as { count: number }
    ).count;

    try {
      const activeEntry = this.keyProvider.loadOrInitializeMasterKey({
        expectedKeyId,
        hasExistingEncryptedData: encryptedRowCount > 0 || expectedKeyId !== null,
      });

      // Load any historical key IDs referenced by existing queued encrypted rows
      const distinctKeyRows = this.db
        .prepare(
          `SELECT DISTINCT key_id FROM ${QUEUE_TABLE_NAME} WHERE key_id != 'legacy'`,
        )
        .all() as Array<{ key_id: string }>;

      const previousEntries = [];
      for (const row of distinctKeyRows) {
        if (row.key_id && row.key_id !== activeEntry.keyId) {
          const hist = this.keyProvider.loadKeyById(row.key_id);
          if (hist) {
            previousEntries.push(hist);
          }
        }
      }

      this.cryptoService = new QueueCryptoService(activeEntry, previousEntries);
      this.setMeta('active_key_id', activeEntry.keyId);
      this.lockState = 'UNLOCKED';
      this.lockReason = null;
    } catch (error) {
      if (error instanceof QueueKeyLockedError) {
        this.cryptoService = null;
        this.lockState = 'LOCKED';
        this.lockReason = error.message;
        return;
      }
      throw error;
    }
  }

  private requireUnlockedCrypto(): QueueCryptoService {
    if (this.lockState !== 'UNLOCKED' || !this.cryptoService) {
      throw new QueueKeyLockedError(
        this.lockReason ??
          'Encrypted queue is LOCKED because its master encryption key is unavailable.',
      );
    }
    return this.cryptoService;
  }

  private aadFor(eventId: string, schemaVersion: string): RecordAadContext {
    return {
      eventId,
      schemaVersion,
      tableName: QUEUE_TABLE_NAME,
      installationId: this.installationId,
    };
  }

  private runTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  /**
   * Explicit confirmed reset for key-loss recovery (Section 8.4).
   * Deletes unrecoverable encrypted rows ONLY when user explicitly passes `confirmed: true`,
   * then initializes a fresh master key.
   */
  public resetLockedQueue(confirmed: boolean): void {
    if (!confirmed) {
      throw new QueueKeyLockedError(
        'Resetting a locked queue requires explicit user confirmation (confirmed: true).',
      );
    }
    this.runTransaction(() => {
      this.db.exec(`DELETE FROM ${QUEUE_TABLE_NAME}`);
      this.db.prepare("DELETE FROM queue_meta WHERE meta_key = 'active_key_id'").run();
    });
    this.checkpointWal();
    this.initializeCrypto();
  }

  /**
   * Rotates to a fresh DEK and atomically re-encrypts all queued rows under the new keyId.
   */
  public rotateEncryptionKey(): { previousKeyId: string; newKeyId: string; reencryptedCount: number } {
    const crypto = this.requireUnlockedCrypto();
    const previousKeyId = crypto.getActiveKeyId();
    const nextKey = this.keyProvider.rotateMasterKey();
    crypto.rotateActiveKey(nextKey);

    let reencryptedCount = 0;
    this.runTransaction(() => {
      const rows = this.db
        .prepare(
          `SELECT event_id as eventId, schema_version as schemaVersion, payload_json as payloadJson
           FROM ${QUEUE_TABLE_NAME}`,
        )
        .all() as Array<{ eventId: string; schemaVersion: string; payloadJson: string }>;

      const updateStmt = this.db.prepare(
        `UPDATE ${QUEUE_TABLE_NAME}
         SET payload_json = ?, key_id = ?, updated_at = ?
         WHERE event_id = ?`,
      );
      const nowIso = new Date(this.now()).toISOString();

      for (const row of rows) {
        const aad = this.aadFor(row.eventId, row.schemaVersion);
        const plaintext = crypto.decryptJson(row.payloadJson, aad);
        const reencrypted = crypto.encryptJson(plaintext, aad);
        updateStmt.run(JSON.stringify(reencrypted), nextKey.keyId, nowIso, row.eventId);
        reencryptedCount += 1;
      }

      this.setMeta('active_key_id', nextKey.keyId);
    });

    crypto.dropKey(previousKeyId);
    return {
      previousKeyId,
      newKeyId: nextKey.keyId,
      reencryptedCount,
    };
  }

  public decryptRowPayload(
    row: Pick<QueuedEventRow, 'eventId' | 'schemaVersion' | 'keyId' | 'payloadJson'>,
  ): NormalizedAgentEvent {
    const crypto = this.requireUnlockedCrypto();
    if (row.keyId === 'legacy') {
      return JSON.parse(row.payloadJson) as NormalizedAgentEvent;
    }
    const plaintext = crypto.decryptJson(
      row.payloadJson,
      this.aadFor(row.eventId, row.schemaVersion),
    );
    return JSON.parse(plaintext) as NormalizedAgentEvent;
  }

  public insertEvent(
    event: NormalizedAgentEvent,
    maxCapacity = 5000,
  ): EnqueueResult {
    const crypto = this.requireUnlockedCrypto();
    const schemaVersion = event.schemaVersion ?? '1.0.0';

    return this.runTransaction(() => {
      const existing = this.db
        .prepare('SELECT event_id FROM event_queue WHERE dedupe_key = ?')
        .get(event.dedupeKey) as { event_id: string } | undefined;

      if (existing) {
        return {
          enqueued: false,
          duplicate: true,
          droppedOldest: false,
          eventId: existing.event_id,
          dedupeKey: event.dedupeKey,
        };
      }

      let droppedOldest = false;
      const pendingCountRow = this.db
        .prepare("SELECT COUNT(*) as count FROM event_queue WHERE status = 'PENDING'")
        .get() as { count: number };

      if (pendingCountRow.count >= maxCapacity) {
        this.db
          .prepare(
            `DELETE FROM event_queue
             WHERE event_id IN (
               SELECT event_id FROM event_queue
               WHERE status = 'PENDING'
               ORDER BY created_at ASC
               LIMIT 1
             )`,
          )
          .run();
        droppedOldest = true;
      }

      const nowIso = new Date(this.now()).toISOString();
      const encryptedEnvelope = crypto.encryptJson(
        JSON.stringify(event),
        this.aadFor(event.eventId, schemaVersion),
      );
      const encryptedPayloadJson = JSON.stringify(encryptedEnvelope);

      this.db
        .prepare(
          `INSERT INTO event_queue (
            event_id,
            dedupe_key,
            event_type,
            severity,
            payload_json,
            schema_version,
            key_id,
            status,
            retry_count,
            next_attempt_at,
            last_error,
            created_at,
            updated_at,
            delivered_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', 0, ?, NULL, ?, ?, NULL)`,
        )
        .run(
          event.eventId,
          event.dedupeKey,
          event.eventType,
          event.severity,
          encryptedPayloadJson,
          schemaVersion,
          encryptedEnvelope.keyId,
          nowIso,
          nowIso,
          nowIso,
        );

      return {
        enqueued: true,
        duplicate: false,
        droppedOldest,
        eventId: event.eventId,
        dedupeKey: event.dedupeKey,
      };
    });
  }

  public fetchReadyBatch(limit = 50, nowIso = new Date(this.now()).toISOString()): QueuedEventRow[] {
    this.requireUnlockedCrypto();
    const rows = this.db
      .prepare(
        `SELECT
          event_id as eventId,
          dedupe_key as dedupeKey,
          event_type as eventType,
          severity,
          payload_json as payloadJson,
          schema_version as schemaVersion,
          key_id as keyId,
          status,
          retry_count as retryCount,
          next_attempt_at as nextAttemptAt,
          last_error as lastError,
          created_at as createdAt,
          updated_at as updatedAt,
          delivered_at as deliveredAt
        FROM event_queue
        WHERE status = 'PENDING' AND next_attempt_at <= ?
        ORDER BY created_at ASC
        LIMIT ?`,
      )
      .all(nowIso, limit) as unknown as QueuedEventRow[];

    return rows;
  }

  public markDelivered(eventIds: readonly string[]): number {
    if (eventIds.length === 0) {
      return 0;
    }

    return this.runTransaction(() => {
      const nowIso = new Date(this.now()).toISOString();
      const placeholders = eventIds.map(() => '?').join(', ');
      const stmt = this.db.prepare(
        `UPDATE event_queue
         SET status = 'DELIVERED',
             delivered_at = ?,
             updated_at = ?,
             last_error = NULL
         WHERE event_id IN (${placeholders})`,
      );

      const result = stmt.run(nowIso, nowIso, ...eventIds);
      return Number(result.changes);
    });
  }

  public markRetryOrFailed(params: {
    eventId: string;
    errorMessage: string;
    maxRetries?: number;
    baseDelayMs?: number;
  }): { status: QueueItemStatus; retryCount: number; nextAttemptAt: string } {
    const maxRetries = params.maxRetries ?? 5;
    const baseDelayMs = params.baseDelayMs ?? 2000;
    const safeErrorCode = sanitizeQueueErrorCode(params.errorMessage);

    return this.runTransaction(() => {
      const row = this.db
        .prepare('SELECT retry_count FROM event_queue WHERE event_id = ?')
        .get(params.eventId) as { retry_count: number } | undefined;

      const nextRetryCount = (row?.retry_count ?? 0) + 1;
      const nowMs = this.now();
      const nowIso = new Date(nowMs).toISOString();

      if (nextRetryCount > maxRetries) {
        this.db
          .prepare(
            `UPDATE event_queue
             SET status = 'FAILED',
                 retry_count = ?,
                 last_error = ?,
                 updated_at = ?
             WHERE event_id = ?`,
          )
          .run(nextRetryCount, safeErrorCode, nowIso, params.eventId);

        return {
          status: 'FAILED',
          retryCount: nextRetryCount,
          nextAttemptAt: nowIso,
        };
      }

      const rawBackoff = Math.min(baseDelayMs * 2 ** (nextRetryCount - 1), 300_000);
      const jitterMs = randomInt(0, Math.max(1, Math.floor(rawBackoff * 0.25)));
      const nextAttemptIso = new Date(nowMs + rawBackoff + jitterMs).toISOString();

      this.db
        .prepare(
          `UPDATE event_queue
           SET status = 'PENDING',
               retry_count = ?,
               next_attempt_at = ?,
               last_error = ?,
               updated_at = ?
           WHERE event_id = ?`,
        )
        .run(
          nextRetryCount,
          nextAttemptIso,
          safeErrorCode,
          nowIso,
          params.eventId,
        );

      return {
        status: 'PENDING',
        retryCount: nextRetryCount,
        nextAttemptAt: nextAttemptIso,
      };
    });
  }

  public getEventById(eventId: string): QueuedEventRow | null {
    const row = this.db
      .prepare(
        `SELECT
          event_id as eventId,
          dedupe_key as dedupeKey,
          event_type as eventType,
          severity,
          payload_json as payloadJson,
          schema_version as schemaVersion,
          key_id as keyId,
          status,
          retry_count as retryCount,
          next_attempt_at as nextAttemptAt,
          last_error as lastError,
          created_at as createdAt,
          updated_at as updatedAt,
          delivered_at as deliveredAt
        FROM event_queue
        WHERE event_id = ?`,
      )
      .get(eventId) as unknown as QueuedEventRow | undefined;

    return row ?? null;
  }

  public getStats(): QueueStats {
    const rows = this.db
      .prepare(
        `SELECT status, COUNT(*) as count
         FROM event_queue
         GROUP BY status`,
      )
      .all() as Array<{ status: QueueItemStatus; count: number }>;

    let pendingCount = 0;
    let deliveredCount = 0;
    let failedCount = 0;

    for (const row of rows) {
      if (row.status === 'PENDING') pendingCount = Number(row.count);
      if (row.status === 'DELIVERED') deliveredCount = Number(row.count);
      if (row.status === 'FAILED') failedCount = Number(row.count);
    }

    return {
      pendingCount,
      deliveredCount,
      failedCount,
      totalCount: pendingCount + deliveredCount + failedCount,
    };
  }

  public listRecentEvents(limit = 50): QueuedEventRow[] {
    this.requireUnlockedCrypto();
    const rows = this.db
      .prepare(
        `SELECT
          event_id as eventId,
          dedupe_key as dedupeKey,
          event_type as eventType,
          severity,
          payload_json as payloadJson,
          schema_version as schemaVersion,
          key_id as keyId,
          status,
          retry_count as retryCount,
          next_attempt_at as nextAttemptAt,
          last_error as lastError,
          created_at as createdAt,
          updated_at as updatedAt,
          delivered_at as deliveredAt
        FROM event_queue
        ORDER BY created_at DESC
        LIMIT ?`,
      )
      .all(limit) as unknown as QueuedEventRow[];

    return rows;
  }

  /**
   * Prunes delivered and permanently failed events older than retentionMs and checkpoints WAL.
   */
  public pruneExpiredEvents(retentionMs: number): number {
    const cutoffIso = new Date(this.now() - retentionMs).toISOString();
    const deleted = this.runTransaction(() => {
      const res = this.db
        .prepare(
          `DELETE FROM event_queue
           WHERE (status = 'DELIVERED' AND delivered_at <= ?)
              OR (status = 'FAILED' AND updated_at <= ?)`,
        )
        .run(cutoffIso, cutoffIso);
      return Number(res.changes);
    });
    if (deleted > 0) {
      this.checkpointWal();
    }
    return deleted;
  }

  public checkpointWal(): void {
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch {
      // No-op for :memory: databases
    }
  }

  public close(): void {
    if (!this.isClosed) {
      this.checkpointWal();
      this.db.close();
      this.isClosed = true;
    }
  }
}
