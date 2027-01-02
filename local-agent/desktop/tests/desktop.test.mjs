import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const core = await import('../core.mjs').catch((e) => {
  if (e.code === 'ERR_MODULE_NOT_FOUND' && e.url.endsWith('/core.mjs')) return {};
  throw e;
});
async function service(t) {
  const calls = [];
  const api = { status: 'pending', calls };
  const server = createServer(async (req, res) => {
    let input = '';
    for await (const chunk of req) input += chunk;
    const path = req.url.slice(7),
      body = JSON.parse(input || '{}');
    calls.push({ path, body, auth: req.headers.authorization });
    const send = (data) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(data));
    };
    if (path === '/pairing/start') {
      api.init = body;
      return send({
        reference: 'b'.repeat(64),
        phrase: 'Sky Field',
        expiresAt: new Date(Date.now() + 90000).toISOString(),
      });
    }
    if (path === '/pairing/redeem')
      return send(
        api.status === 'approved'
          ? {
              status: api.status,
              installationId: api.init.installationId,
              deviceId: '23',
              workspaceId: 7,
              agentCredential: 'pfai_dev_' + 'a'.repeat(64),
            }
          : { status: api.status },
      );
    if (api.offline) res.statusCode = 503;
    else if (api.revoked) res.statusCode = 401;
    send({ acknowledged: true, ok: true });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  api.origin = 'http://127.0.0.1:' + server.address().port;
  return api;
}
test('pairing shows opaque browser link and QR; only redeem sends proof', async (t) => {
  assert.equal(typeof core.Pairing, 'function');
  const api = await service(t);
  for (const bad of [
    'http://remote.example',
    'https://user@remote.example',
    'https://remote.example/path',
  ])
    assert.throws(() => new core.Pairing(bad));
  const pair = new core.Pairing(api.origin);
  const screen = await pair.begin();
  assert.equal(pair.link(), api.origin + '/pair#' + 'b'.repeat(64));
  assert.match(screen.qr, /^data:image\/png;base64,/);
  assert.equal(screen.phrase, 'Sky Field');
  assert.equal(await pair.poll(), null);
  const proof = api.calls[1].body.proof;
  assert.equal(createHash('sha256').update(proof).digest('hex'), api.init.proofHash);
  assert(!JSON.stringify([api.init, screen, pair.link()]).includes(proof));
  api.status = 'approved';
  const profile = await pair.poll();
  assert.equal(profile.workspaceId, 7);
  assert.match(profile.webhook, /^[a-f0-9]{64}$/);
  assert.throws(() => pair.link());
  await assert.rejects(() => pair.poll());
  await pair.begin();
  api.status = 'denied';
  await assert.rejects(() => pair.poll(), /denied/i);
  assert.throws(() => pair.link());
});

test('real loopback listener, scoped presence, consent, repair, revocation and cleanup', async (t) => {
  assert.equal(typeof core.Controller, 'function');
  const api = await service(t),
    dir = mkdtempSync(join(tmpdir(), 'pfa-test-'));
  const keys = new Map();
  let profile = null,
    changes = 0,
    removed = false;
  const store = {
    name: 'synthetic',
    read: () => profile,
    save: (p) => (profile = p),
    clear: () => (profile = null),
    getSecret: (s, k) => keys.get(s + k) || null,
    setSecret: (s, k, v) => {
      keys.set(s + k, v);
      return true;
    },
  };
  let active = null;
  const tools = {
    activate: async (params) => (active = params),
    deactivate: async () => (active = null),
    discover: async () => [
      {
        id: 'codex',
        version: '1.2.3',
        scope: 'user',
        state: 'detected',
        path: '/private',
        lastEvent: null,
      },
      {
        id: 'cursor',
        version: 'private',
        state: 'invalid',
        scope: 'private',
        lastEvent: 'private',
      },
    ],
    preview: async () => 'Merge hook',
    configure: async (ids, { port, webhook }) => {
      assert.deepEqual(ids, ['codex']);
      assert.equal(port, app.view.port);
      assert.equal(webhook, profile.webhook);
      changes++;
    },
    disconnect: async () => {
      removed = true;
    },
    test: async () => 'Adapter only',
  };
  const app = new core.Controller({ origin: api.origin, store, dir, tools, port: 0 });
  t.after(async () => {
    await app.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  await app.act('boot');
  await app.act('connect');
  api.status = 'approved';
  await app.act('tick');
  assert.equal(app.view.workspace, 7);
  assert.equal(app.view.connection, 'Online');
  assert.equal(active?.port, app.view.port);
  assert.ok(active?.webhook === profile.webhook);
  const local = 'http://127.0.0.1:' + app.view.port;
  assert.equal((await fetch(local + '/policies')).status, 401);
  assert.equal(
    (await fetch(local + '/policies', { headers: { 'x-webhook-token': profile.webhook } })).status,
    200,
  );
  const presence = api.calls.find((c) => c.path === '/agent/presence');
  assert.equal(presence.auth, 'Bearer ' + profile.agentCredential);
  assert.equal(presence.body.agentVersion, '1.5.0');
  assert.equal(presence.body.tools.find((t) => t.id === 'codex').version, '1.2.3');
  assert(!JSON.stringify(presence.body).includes('private'));
  assert(!JSON.stringify(app.view).includes(profile.webhook));
  await app.act('configure', ['codex']);
  assert.equal(changes, 0);
  await app.act('preview', ['codex']);
  assert.equal(app.view.preview, 'Merge hook');
  await app.act('configure', ['codex']);
  assert.equal(changes, 1);
  await app.act('test', ['codex']);
  assert.equal(app.view.message, 'Adapter only');
  api.offline = true;
  await app.act('repair');
  assert.equal(app.view.connection, 'Offline');
  assert.ok(app.view.port);
  api.offline = false;
  await app.act('tick');
  assert.equal(app.view.connection, 'Online');
  assert.equal(changes, 1);
  const remove = tools.disconnect;
  tools.disconnect = async () => {
    await tools.deactivate();
    throw Error('private');
  };
  await app.act('disconnect');
  assert.ok(profile);
  assert.match(app.view.error, /restore hooks/);
  assert.equal(active?.port, app.view.port);
  tools.disconnect = remove;
  api.revoked = true;
  await app.act('tick');
  assert.equal(app.view.connection, 'Revoked');
  assert.equal(app.view.port, null);
  assert.equal(active, null);
  const n = api.calls.length;
  await app.act('tick');
  assert.equal(api.calls.length, n);
  api.offline = true;
  const restart = new core.Controller({ origin: api.origin, store, dir, tools, port: 0 });
  t.after(() => restart.stop());
  await restart.act('boot');
  assert.equal(restart.view.connection, 'Revoked');
  assert.equal(restart.view.port, null);
  await app.act('disconnect');
  assert(removed);
  assert.equal(profile, null);
  assert.equal(app.view.workspace, null);
});

test('presence respects listener failed/stale state even with cached policy, rejects invalid version', async () => {
  const app = new core.Controller({
    origin: 'https://app.invalid',
    store: {},
    tools: { discover: async () => [] },
  });
  app.profile = {};
  app.heartbeat = async () => {
    throw Error('offline');
  };
  let version = 'v3-0123456789abcdef';
  for (const sync of ['failed', 'stale', 'applied']) {
    app.local = async (url) =>
      url === '/health'
        ? { queue: { pendingCount: 2, failedCount: 0 } }
        : { lastSyncedAt: new Date().toISOString(), version, sync, detector: sync === 'applied' };
    await assert.rejects(() => app.sync(), /Offline/);
    assert.equal(app.view.sync, sync);
    assert.equal(app.view.detector, sync === 'applied');
  }
  version = 'private-value';
  await assert.rejects(() => app.sync(), /Offline/);
  assert.equal(app.view.version, null);
  assert.notEqual(app.view.sync, 'applied');
});