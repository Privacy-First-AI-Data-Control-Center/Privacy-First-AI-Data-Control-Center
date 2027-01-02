import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Controller } from '../core.mjs';

const token = `[[PRIVATE_SECRET_KEY_${'a'.repeat(32)}]]`;
const value = 'synthetic-only';
function fixture() {
  const app = new Controller({ origin: 'https://example.invalid' });
  const vault = {
    list: () => [{ token, kind: 'SECRET_KEY', expiresAt: 1234, uses: 2, value }],
  };
  app.server = { privateVault: vault };
  return { app, vault };
}

test('local inventory returns only opaque names and metadata, unavailable when off', async () => {
  const { app } = fixture();
  assert.equal(typeof app.vault, 'function');
  const { items } = await app.vault({ op: 'list' });
  assert.match(items[0].id, /^[0-9a-f]{12}$/);
  assert.deepEqual(items, [{ id: items[0].id, kind: 'SECRET_KEY', expiresAt: 1234, uses: 2 }]);
  assert.deepEqual(await app.vault({ op: 'copy', id: items[0].id }), { token });
  app.server = {};
  assert.deepEqual(await app.vault({ op: 'list' }), { off: true });
});

test('fixed secret registration, scoped request, local restore and lifecycle never touch view', async () => {
  const { app, vault } = fixture();
  const before = JSON.stringify(app.view);
  const calls = [];
  vault.put = (...args) => { calls.push(args); return token; };
  vault.request = async (...args) => { calls.push(args); return 204; };
  vault.restore = (text) => text.replace('personal', value);
  vault.revoke = (ref) => calls.push(['revoke', ref]);
  vault.remove = (ref) => calls.push(['remove', ref]);
  const { id } = await app.vault({ op: 'put', value, kind: 'personal' });
  assert.equal(id, (await app.vault({ op: 'list' })).items[0].id);
  const call = (op, service) => app.vault({ op, id, service, text: 'local personal' });
  assert.deepEqual(await call('request', 'custom'), { failed: true });
  assert.deepEqual(await call('request', 'github-profile'), { status: 204 });
  assert.deepEqual(await call('restore'), { text: 'local ' + value });
  for (const op of ['revoke', 'remove']) assert.deepEqual(await call(op), { ok: true });
  assert.deepEqual(calls, [['SECRET_KEY', value], [token, 'github-profile'], ['revoke', token], ['remove', token]]);
  vault.request = async () => { throw Error(value); };
  assert.deepEqual(await call('request', 'openai-models'), { failed: true });
  assert.equal(JSON.stringify(app.view), before);
});

test('offline boot never lists the vault; locked storage fails privately and can retry', async () => {
  const { app, vault } = fixture();
  const server = app.server;
  app.server = null;
  app.store = { read: () => ({}) };
  app.resume = async () => {
    app.server = server;
    app.view.connection = 'Offline';
  };
  const list = vault.list;
  let attempts = 0;
  vault.list = () => { attempts++; throw Error(value); };
  await app.act('boot');
  assert.equal(app.view.connection, 'Offline');
  assert.equal(attempts, 0);
  const before = JSON.stringify(app.view);
  assert.deepEqual(await app.vault({ op: 'list' }), { failed: true });
  assert.equal(attempts, 1);
  vault.list = list;
  assert.equal((await app.vault({ op: 'list' })).items.length, 1);
  assert.equal(JSON.stringify(app.view), before);
});
