import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync,
  renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

type Store = {
  getSecret(service: string, account: string): string | null;
  setSecret(service: string, account: string, value: string): boolean;
};
type Entry = { token: string; kind: string; expiresAt: number; uses: number; value: string };
const restorable = new Set(['EMAIL', 'PHONE', 'PERSON', 'LOCATION']);
const kinds = new Set([...restorable, 'SECRET_KEY', 'AUTH_TOKEN', 'PASSWORD', 'PRIVATE_KEY',
  'NETWORK_ID', 'GOV_ID', 'FINANCIAL_ID', 'OTHER']);
const service = 'privacy-first.local-vault.v1';
const maxFile = 8 * 1024 * 1024;

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Vault operation denied');
}

function guarded<T>(operation: () => T): T {
  try { return operation(); } catch { throw new Error('Vault operation denied'); }
}

export class LocalVault {
  readonly #file: string;
  readonly #account: string;
  readonly #store: Store;
  readonly #now: () => number;
  #closed = false;

  constructor(dir: string, scope: string, store: Store, now: () => number = Date.now) {
    this.#store = store;
    this.#now = now;
    this.#file = guarded(() => {
      check(typeof dir === 'string' && dir.length && dir.length <= 4096);
      check(typeof scope === 'string' && scope.length <= 4096 && scope.trim());
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const stat = lstatSync(dir);
      check(stat.isDirectory() && stat.uid === process.getuid?.() && !(stat.mode & 0o022));
      const id = createHash('sha256').update(JSON.stringify(scope)).digest('hex');
      return resolve(dir, `vault-${id}.bin`);
    });
    this.#account = createHash('sha256').update(this.#file).digest('hex');
    this.#transaction(() => undefined, 'init');
  }

  // Serialize read/modify/rename across handles; never fall back to stale state.
  #transaction<T>(action: (entries: Entry[], now: number) => T, mode: 'init' | 'read' | 'write' = 'write'): T {
    return guarded(() => {
      check(!this.#closed);
      const lock = this.#file + '.lock';
      mkdirSync(lock, { mode: 0o700 });
      try {
        const exists = lstatSync(this.#file, { throwIfNoEntry: false });
        let encoded = this.#store.getSecret(service, this.#account);
        if (!exists) {
          check(mode === 'init' && encoded === null);
          encoded = randomBytes(32).toString('base64');
          check(this.#store.setSecret(service, this.#account, encoded));
          check(this.#store.getSecret(service, this.#account) === encoded);
        }
        check(typeof encoded === 'string' && encoded.length === 44);
        const key = Buffer.from(encoded, 'base64');
        try {
          check(key.length === 32 && key.toString('base64') === encoded);
          const now = this.#now();
          check(Number.isSafeInteger(now) && now >= 0);
          const rows = exists ? this.#read(key) : [];
          const active = rows.filter(row => row.expiresAt > now);
          const result = action(active, now);
          if (!exists || mode === 'write' || rows.length !== active.length) this.#write(key, active);
          return result;
        } finally { key.fill(0); }
      } finally { rmdirSync(lock); }
    });
  }

  #read(key: Buffer): Entry[] {
    const fd = openSync(this.#file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      check(stat.isFile() && stat.nlink === 1 && stat.uid === process.getuid?.() && !(stat.mode & 0o077));
      check(stat.size >= 30 && stat.size <= maxFile);
      const data = readFileSync(fd);
      const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
      cipher.setAAD(Buffer.from(this.#account));
      cipher.setAuthTag(data.subarray(12, 28));
      const plain = Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]);
      try { return JSON.parse(plain.toString()); } finally { plain.fill(0); }
    } finally { closeSync(fd); }
  }

  #write(key: Buffer, entries: Entry[]): void {
    const plain = JSON.stringify(entries);
    check(Buffer.byteLength(plain) <= maxFile - 28);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(this.#account));
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tmp = this.#file + '.' + randomBytes(16).toString('hex');
    const fd = openSync(tmp, 'wx', 0o600);
    try {
      try { writeFileSync(fd, Buffer.concat([iv, cipher.getAuthTag(), body]), { flush: true }); }
      finally { closeSync(fd); }
      renameSync(tmp, this.#file);
    } catch (error) {
      unlinkSync(tmp);
      throw error;
    }
  }

  put(kind: string, value: string, ttlSeconds = 86400): string {
    return this.#transaction((rows, now) => {
      check(typeof kind === 'string' && kind.length <= 16 && kinds.has(kind));
      check(typeof value === 'string' && value.length > 0 && value.length <= 65536 && Buffer.byteLength(value) <= 65536);
      check(Number.isSafeInteger(ttlSeconds) && ttlSeconds > 0 && ttlSeconds <= 365 * 86400);
      check(Number.isSafeInteger(now + ttlSeconds * 1000));
      const existing = rows.find(row => row.kind === kind && row.value === value);
      if (existing) return existing.token;
      check(rows.length < 10000);
      const token = `[[PRIVATE_${kind}_${randomBytes(16).toString('hex')}]]`;
      rows.push({ token, kind, value, uses: 0, expiresAt: now + ttlSeconds * 1000 });
      return token;
    });
  }

  list() {
    return this.#transaction(rows => rows.map(({ token, kind, expiresAt, uses }) =>
      ({ token, kind, expiresAt, uses })), 'read');
  }

  revoke(token: string): void { this.remove(token); }

  remove(token: string): void {
    this.#transaction(rows => {
      check(typeof token === 'string' && token.length <= 64);
      const index = rows.findIndex(row => row.token === token);
      if (index >= 0) rows.splice(index, 1);
    });
  }

  restore(text: string): string {
    return this.#transaction(rows => {
      check(typeof text === 'string' && text.length <= 1048576 && Buffer.byteLength(text) <= 1048576);
      const index = new Map(rows.map(row => [row.token, row]));
      let size = Buffer.byteLength(text);
      return text.replace(/\[\[PRIVATE_(?:[A-Z_]{1,16}_[a-f0-9]{32}\]\])?/g, token => {
        const row = index.get(token);
        check(row && restorable.has(row.kind));
        size += Buffer.byteLength(row.value) - token.length;
        check(size <= maxFile);
        row.uses++;
        return row.value;
      });
    });
  }

  /** Trusted broker only. Never expose this method to untrusted callers. */
  use(token: string, kind: string): string {
    return this.#transaction(rows => {
      check(typeof token === 'string' && token.length <= 64 && typeof kind === 'string' && kind.length <= 16);
      const row = rows.find(item => item.token === token && item.kind === kind);
      check(row);
      row.uses++;
      return row.value;
    });
  }

  close(): void { this.#closed = true; }
}
