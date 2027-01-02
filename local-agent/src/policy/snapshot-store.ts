import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { QueueCryptoService, type KeyEntry } from '../security/queue-crypto.js';

/** Authenticated sidecar. Never publish a partially written or unscoped snapshot. */
export class SnapshotStore {
  private readonly crypto: QueueCryptoService;
  private readonly aad;

  constructor(private readonly path: string, scope: string, key: KeyEntry) {
    this.crypto = new QueueCryptoService(key, [], 'token-vault');
    this.aad = { installationId: scope, tableName: 'active_policy', eventId: 'snapshot', schemaVersion: '1' };
  }

  read(): unknown {
    if (!existsSync(this.path)) return null;
    return JSON.parse(this.crypto.decryptJson(readFileSync(this.path, 'utf8'), this.aad));
  }

  invalidate(): void {
    rmSync(this.path, { force: true });
  }

  save(data: unknown): void {
    const record = this.crypto.encryptJson(JSON.stringify(data), this.aad);
    const temp = `${this.path}.${randomUUID()}`;
    try {
      writeFileSync(temp, JSON.stringify(record), { mode: 0o600, flag: 'wx', flush: true });
      renameSync(temp, this.path);
    } finally {
      rmSync(temp, { force: true });
    }
  }
}