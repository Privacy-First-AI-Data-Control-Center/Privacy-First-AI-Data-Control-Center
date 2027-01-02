// Only run against the disposable local stack. No credentials logged.
import { randomBytes, createHash, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
const stack = process.argv.includes('--stack');
const api = stack
  ? 'http://127.0.0.1:8080/api/v1'
  : 'http://127.0.0.1:3309/api/v1';
const post = async (path, body, auth, status, method) => {
  const res = await fetch(api + path, {
    method: method ?? (body ? 'POST' : 'GET'),
    redirect: 'error',
    headers: {
      'content-type': 'application/json',
      ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (status ? ![status].flat().includes(res.status) : !res.ok)
    throw Error(
      path.split('/').slice(0, 3).join('/') +
        ' unexpected status ' +
        res.status,
    );
  return res.headers.get('content-type')?.includes('json')
    ? res.json()
    : res.text();
};
const hex = () => randomBytes(32).toString('hex');
async function account() {
  const username = 'user' + hex().slice(0, 10),
    password = 'Ab2!' + hex().slice(0, 16);
  await post('/auth/register', {
    email: username + '@example.test',
    username,
    password,
    displayName: 'Synthetic',
  });
  const jwt = (await post('/auth/login', { userId: username, password }))
    .accessToken;
  const ws = (await post('/workspace', { name: username }, jwt)).id;
  return { jwt, ws };
}
const { jwt, ws } = await account(),
  other = await account(),
  root = `/workspaces/${ws}`;
const start = async () => {
  const proof = hex();
  return {
    ...(await post('/pairing/start', {
      proofHash: createHash('sha256').update(proof).digest('hex'),
      installationId: randomUUID(),
      deviceName: 'Test workstation',
      platform: 'linux',
      agentVersion: '1.1.0',
    })),
    proof,
  };
};
const complete = ({ reference, proof }, status) =>
  post('/pairing/redeem', { reference, proof }, null, status);
if (!process.argv.includes('--manual')) {
  const denied = await start();
  assert.equal((await complete(denied)).status, 'pending');
  await post(
    `${root}/pairing/${denied.reference}/decision`,
    { phrase: denied.phrase, approve: false },
    jwt,
  );
  assert.equal((await complete(denied)).status, 'denied');
}
async function enroll() {
  if (process.argv.includes('--manual')) {
    const { device } = await post(
      root + '/devices/enroll',
      {
        deviceName: 'Test',
        platform: 'linux',
        osVersion: 'Ubuntu',
        hostName: 'demo',
      },
      jwt,
    );
    const { enrollmentToken } = await post(
      `${root}/devices/${device.id}/enrollment-code`,
      {},
      jwt,
    );
    return post('/agent/enrollments/complete', {
      enrollmentToken,
      installationId: randomUUID(),
      agentVersion: '1.1.0',
    });
  }
  const pair = await start(),
    path = `${root}/pairing/${pair.reference}/decision`;
  const choice = { phrase: pair.phrase, approve: true };
  await post(path, choice, other.jwt, [403, 404]);
  await post(path, choice, jwt);
  await complete({ ...pair, proof: hex() }, [400, 401, 403, 404, 409]);
  const attempts = await Promise.allSettled([complete(pair), complete(pair)]);
  const issued = attempts.filter((x) => x.value?.agentCredential);
  assert.equal(issued.length, 1);
  return issued[0].value;
}
const registration = await enroll();
const { agentCredential: key, deviceId } = registration;
assert.ok(key);
const version = (await post('/agent/policies/active', null, key)).version;
const payload = {
  agentVersion: '1.1.0',
  version,
  backlog: 0,
  detector: true,
  sync: 'applied',
  tools: [
    {
      id: 'claude-code',
      version: '1.0.0',
      state: 'configured',
      lastEvent: null,
      scope: 'user',
    },
  ],
};
await post('/agent/presence', payload, key);
await post('/agent/presence', { ...payload, raw: 'must-not-store' }, key, 400);
await post(root + '/presence', null, other.jwt, [403, 404]);
const seen = await post(root + '/presence', null, jwt);
assert.equal(seen.length, 1);
assert.equal(seen[0].desiredVersion, version);
const ticket = { version, binding: hex(), action: 'read', tool: 'claude-code' };
const create = () =>
  post('/agent/approvals', { ...ticket, binding: hex() }, key);
const { id } = await post('/agent/approvals', ticket, key);
const decision = `${root}/approvals/${id}/decision`;
await post(decision, { approve: true }, other.jwt, [403, 404]);
await post(decision, { approve: true }, jwt);
const list = await post(root + '/approvals', null, jwt);
assert.ok(!JSON.stringify(list).includes(ticket.binding));
const take = (binding) =>
  post(`/agent/approvals/${id}/consume`, { binding, version }, key);
await assert.rejects(take(hex()));
const outcomes = await Promise.allSettled([
  take(ticket.binding),
  take(ticket.binding),
]);
assert.equal(outcomes.filter((x) => x.value?.status === 'consumed').length, 1);
const denied = await create();
await post(`${root}/approvals/${denied.id}/decision`, { approve: false }, jwt);
assert.equal(
  (await post(`/agent/approvals/${denied.id}`, null, key)).status,
  'denied',
);
const policies = root + '/policy';
const rule = {
  ruleType: 'EVENT_TYPE',
  condition: {
    toolNames: ['Read'],
    deviceIds: [String(deviceId)],
    connectors: ['claude-code'],
  },
  effect: 'BLOCK',
  position: 0,
  enabled: true,
};
const policy = await post(
  policies,
  { name: 'Synthetic scope', status: 'ACTIVE', rules: [rule] },
  jwt,
);
const current = async () => post('/agent/policies/active', null, key);
const first = await current();
assert.notEqual(first.version, version);
await post('/agent/approvals', { ...ticket, binding: hex() }, key, 409);
const simulate = async (d) =>
  (
    await post(
      policies + '/simulate',
      { connector: 'claude-code', toolName: 'Read', deviceId: String(d) },
      jwt,
    )
  ).decision;
assert.equal(await simulate(deviceId), 'BLOCK');
assert.equal(await simulate('9999999'), 'ALLOW');
const endpoint = policies + '/' + policy.id;
await post(
  endpoint,
  { rules: [{ ...rule, effect: 'WARN' }] },
  jwt,
  undefined,
  'PATCH',
);
assert.equal(await simulate(deviceId), 'WARN');
await post(
  endpoint + '/versions/' + policy.currentVersion.id + '/active',
  {},
  jwt,
);
assert.equal(await simulate(deviceId), 'BLOCK');
assert.notEqual((await current()).version, first.version);
if (process.argv.includes('--agent')) {
  const { start } = await import('../../local-agent/windows/pair.mjs');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'connected-'));
  const webhook = hex(),
    secrets = new Map();
  const store = {
    name: 'synthetic-memory',
    getSecret: (s, k) => secrets.get(k) ?? null,
    setSecret: (s, k, v) => {
      secrets.set(k, v);
      return true;
    },
  };
  const { createServer, request } = await import('node:http');
  let disconnected = false;
  const proxy = createServer((req, res) => {
    if (disconnected) return res.destroy();
    const upstream = request(
      new URL(api).origin + req.url,
      { method: req.method, headers: req.headers },
      (r) => {
        res.writeHead(r.statusCode, r.headers);
        r.pipe(res);
      },
    );
    upstream.on('error', () => res.destroy());
    req.pipe(upstream);
  });
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  const launch = () =>
    start(
      {
        ...registration,
        base: `http://127.0.0.1:${proxy.address().port}/api/v1`,
        webhook,
      },
      dir,
      store,
      0,
    );
  let server = await launch();
  try {
    const local = async (path, body) => {
      const r = await fetch(
        `http://127.0.0.1:${server.server.address().port}` + path,
        {
          method: 'POST',
          headers: {
            'x-webhook-token': webhook,
            'content-type': 'application/json',
          },
          body: JSON.stringify(body),
        },
      );
      return r.json();
    };
    const taskMarker = 'Run the local verification suite';
    const marker = 'synthetic-fixture-' + hex().slice(0, 12);
    const attempt = async (task = false) =>
      local('/hooks/claude-code', {
        hook_event_name: 'PreToolUse',
        session_id: 'synthetic',
        tool_name: task ? 'TodoWrite' : 'Read',
        tool_input: task
          ? { todos: [{ content: taskMarker, activeForm: 'Testing', status: 'in_progress' }] }
          : { file_path: marker },
      });
    const sync = async () => {
      const r = await local('/policies/sync', {});
      assert.equal(r.ok, true);
      assert.equal(r.version, (await current()).version);
    };
    await sync();
    await server.close();
    // Simulate a transport outage on restart without touching the host network.
    disconnected = true;
    server = await launch();
    {
      const failed = await local('/policies/sync', {});
      assert.equal(failed.ok, false);
      const offline = await attempt();
      assert.equal(offline.status, 'blocked');
      assert.equal(offline.hookSpecificOutput.permissionDecision, 'deny');
      assert.ok(!JSON.stringify(offline).includes('POLICY_INVALID'));
      assert.equal((await post(root + '/events', null, jwt)).meta.total, 0);
      await server.close();
    }
    disconnected = false;
    server = await launch();
    await sync();
    console.log('PASS: offline restart, cached block, queue retained');
    await post(
      endpoint,
      { rules: [{ ...rule, condition: { ...rule.condition, toolNames: ['Read', 'TodoWrite'] }, effect: 'REQUIRE_APPROVAL' }] },
      jwt,
      undefined,
      'PATCH',
    );
    await sync();
    // Managed reads without a scanned rewrite stay hard-blocked. Only a
    // supported, clean task update can exercise the approval/retry path.
    const blocked = await attempt();
    assert.equal(blocked.status, 'blocked');
    assert.equal(blocked.reasonCode, 'STRICT_SCOPE_DENIED');
    assert.equal(blocked.hookSpecificOutput.permissionDecision, 'deny');
    assert.equal((await post(root + '/approvals', null, jwt)).some(a => a.status === 'pending'), false);
    {
      const reply = await attempt(true);
      assert.equal(reply.status, 'approval_required');
      assert.equal(reply.hookSpecificOutput.permissionDecision, 'deny');
    }
    const pending = (await post(root + '/approvals', null, jwt)).find(
      (a) => a.status === 'pending',
    );
    assert.ok(pending);
    await post(
      `${root}/approvals/${pending.id}/decision`,
      { approve: true },
      jwt,
    );
    assert.equal((await attempt(true)).status, 'accepted');
    {
      const reply = await attempt(true);
      assert.equal(reply.status, 'approval_required');
      assert.equal(reply.hookSpecificOutput.permissionDecision, 'deny');
    }
    await local('/sync', {});
    const events = await post(root + '/events', null, jwt);
    assert.ok(!JSON.stringify(events).includes(marker));
    assert.equal(events.meta.total, 5);
    const detailed = await Promise.all(
      events.data.map((e) => post(`${root}/events/${e.eventId}`, null, jwt)),
    );
    assert.ok(!JSON.stringify(detailed).includes(marker));
    assert.ok(!JSON.stringify(detailed).includes(taskMarker));
    const fields = detailed.map((e) =>
      Object.fromEntries(
        e.attributes.map((a) => [
          a.attributeKey,
          a.stringValue ?? a.numericValue,
        ]),
      ),
    );
    assert.equal(
      fields.filter(
        (a) =>
          a.policyDecision === 'BLOCK' && a.enforcement === 'deny_requested',
      ).length,
      2,
    );
    assert.equal(fields.filter((a) => a.reasonCode === 'STRICT_SCOPE_DENIED').length, 1);
    assert.equal(
      fields.filter((a) => a.reasonCode === 'APPROVAL_CONSUMED').length,
      1,
    );
    assert.ok(
      fields.every(
        (a) =>
          a.connector === 'claude-code' &&
          (a.reasonCode === 'STRICT_SCOPE_DENIED' || a.ruleId > 0) &&
          /^v[0-9]+-[0-9a-f]{16}$/.test(a.policyVersion),
      ),
    );
    await post(
      `${root}/events/${events.data[0].eventId}`,
      null,
      other.jwt,
      [403, 404],
    );
    await local('/sync', {});
    assert.equal((await post(root + '/events', null, jwt)).meta.total, 5);
    console.log(
      'PASS: Fastify authenticated HTTP hook, live policy snapshot, approval retry, replay prevention, sanitized event upload (synthetic client, memory key store)',
    );
  } finally {
    await server.close();
    proxy.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
await post(endpoint + '/disable', {}, jwt);
assert.equal(await simulate(deviceId), 'ALLOW');
console.log('PASS: scope, stale version refusal, update, rollback, disable');
await post(`${root}/devices/${deviceId}/revoke`, {}, jwt);
await post('/agent/presence', payload, key, [401, 403]);
console.log(
  'PASS: ' +
    (process.argv.includes('--manual') ? 'manual' : 'QR proof + replay') +
    ', presence, metadata validation, workspace isolation, approval, denial, concurrent consume, revocation',
);