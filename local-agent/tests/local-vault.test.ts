import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, afterEach, expect, it } from 'vitest';
import { LocalVault } from '../src/security/local-vault.js';

let dir: string;
let time: number;
const keys = new Map<string, string>();
const store = {
  getSecret: (s: string, k: string) => keys.get(s + k) ?? null,
  setSecret: (s: string, k: string, v: string) => !!keys.set(s + k, v),
};
const open = (scope = 'synthetic') => new LocalVault(dir, scope, store, () => time);
beforeEach(() => {
  keys.clear();
  time = 1000;
  dir = mkdtempSync(join(tmpdir(), 'local-vault-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('persists scoped tokens and metadata without plaintext or key material', () => {
  expect(LocalVault).toBeTypeOf('function');
  const vault = open();
  const value = 'synthetic@example.invalid';
  const token = vault.put('EMAIL', value);
  expect(token).toMatch(/^\[\[PRIVATE_EMAIL_[a-f0-9]{32}\]\]$/);
  vault.close();
  expect(() => vault.list()).toThrow();
  expect(keys.size).toBe(1);
  const key = [...keys.values()][0];
  expect(readdirSync(dir).length).toBeGreaterThan(0);
  for (const file of readdirSync(dir)) {
    const path = join(dir, file);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const bytes = readFileSync(path);
    for (const item of [value, key, token, Buffer.from(key, 'base64')]) expect(bytes.includes(item)).toBe(false);
  }
  time++;
  const next = open();
  expect(next.put('EMAIL', value)).toBe(token);
  expect(next.list()).toEqual([{ token, kind: 'EMAIL', expiresAt: 86401000, uses: 0 }]);
  expect(open('other').put('EMAIL', value)).not.toBe(token);
});

it('restores only permitted kinds atomically and counts successful uses', () => {
  const vault = open();
  const allowed = ['EMAIL', 'PHONE', 'PERSON', 'LOCATION'];
  const tokens = allowed.map(kind => vault.put(kind, `sample-${kind}`));
  const other = open('other').put('EMAIL', 'other');
  expect(vault.restore(tokens.join(' '))).toBe(allowed.map(k => `sample-${k}`).join(' '));
  for (const invalid of [other, '[[PRIVATE_EMAIL_bad]]', '[[PRIVATE_']) {
    expect(() => vault.restore(tokens[0] + invalid)).toThrow('Vault operation denied');
  }
  for (const kind of ['SECRET_KEY', 'AUTH_TOKEN', 'PASSWORD', 'PRIVATE_KEY', 'NETWORK_ID',
    'GOV_ID', 'FINANCIAL_ID', 'OTHER']) {
    const token = vault.put(kind, 'fixture');
    expect(() => vault.restore(tokens[0] + token)).toThrow('Vault operation denied');
    expect(() => vault.use(token, 'EMAIL')).toThrow('Vault operation denied');
    expect(vault.use(token, kind)).toBe('fixture');
  }
  expect(open().list().map(row => row.uses)).toEqual(Array(12).fill(1));
});

it('enforces expiration, revocation and removal across existing handles and restart', () => {
  const vault = open();
  const peer = open();
  for (const action of ['expire', 'revoke', 'remove'] as const) {
    const token = vault.put('PERSON', 'example', 1);
    time += 999;
    expect(peer.restore(token)).toBe('example');
    if (action === 'expire') time++;
    else peer[action](token);
    expect(() => vault.use(token, 'PERSON')).toThrow('Vault operation denied');
    expect(() => open().restore(token)).toThrow('Vault operation denied');
    expect(vault.list()).toEqual([]);
    const next = vault.put('PERSON', 'example', 1);
    expect(next).not.toBe(token);
  }
});

it('rejects invalid kinds, excessive values, TTLs and expansion', () => {
  const vault = open();
  for (const kind of ['email', 'INVALID', 'EMAIL_', '']) {
    expect(() => vault.put(kind, 'test')).toThrow('Vault operation denied');
  }
  for (const ttl of [0, -1, 0.1, Infinity, NaN, Number.MAX_SAFE_INTEGER]) {
    expect(() => vault.put('EMAIL', 'test', ttl)).toThrow('Vault operation denied');
  }
  expect(() => vault.put('EMAIL', '')).toThrow();
  expect(() => vault.put('EMAIL', 'x'.repeat(65537))).toThrow();
  expect(() => vault.restore('x'.repeat(1048577))).toThrow();
  const token = vault.put('PERSON', 'x'.repeat(65536));
  expect(() => vault.restore(token.repeat(129))).toThrow();
  expect(vault.list()[0].uses).toBe(0);
});

it('never replaces a missing or incorrect key or discloses store diagnostics', () => {
  const vault = open();
  const token = vault.put('PASSWORD', 'fixture');
  const [id, key] = [...keys.entries()][0];
  keys.clear();
  expect(() => open()).toThrow('Vault operation denied');
  expect(() => vault.use(token, 'PASSWORD')).toThrow('Vault operation denied');
  expect(keys.size).toBe(0);
  keys.set(id, Buffer.alloc(32).toString('base64'));
  expect(() => open()).toThrow('Vault operation denied');
  keys.set(id, key);
  expect(open().use(token, 'PASSWORD')).toBe('fixture');
  expect(() => new LocalVault(dir, 'denied', { ...store, setSecret: () => false })).toThrow('Vault operation denied');
  expect(() => new LocalVault(dir, 'error', { ...store, getSecret() { throw Error('fixture'); } }))
    .toThrow(/^Vault operation denied$/);
});

it('rejects corrupt ciphertext and symlinks without overwriting data', () => {
  const vault = open();
  vault.put('EMAIL', 'fixture');
  const file = join(dir, readdirSync(dir)[0]);
  const bytes = readFileSync(file);
  bytes[bytes.length - 1] ^= 1;
  writeFileSync(file, bytes);
  expect(() => vault.list()).toThrow('Vault operation denied');
  expect(() => open()).toThrow('Vault operation denied');
  expect(readFileSync(file)).toEqual(bytes);
  rmSync(file);
  expect(() => open()).toThrow('Vault operation denied');
  symlinkSync(join(dir, 'missing'), file);
  expect(() => open()).toThrow('Vault operation denied');
});
