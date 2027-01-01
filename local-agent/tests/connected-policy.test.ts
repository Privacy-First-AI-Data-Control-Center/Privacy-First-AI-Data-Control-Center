import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from '../src/server/http-server.js';
import { ConfigService } from '../src/config/config.service.js';
import { QueueService } from '../src/queue/queue.service.js';
import { InMemoryKeyProvider } from '../src/security/key-provider.js';

const headers = { 'x-webhook-token': 'synthetic-loopback-token' };
const version = 'v2-1234567890abcdef';
const keys = new InMemoryKeyProvider();
let dir = '';
let app: Awaited<ReturnType<typeof buildServer>>;
async function start(workspace = '7', desktop = false, monitor = false) {
  dir ||= mkdtempSync(join(tmpdir(), 'synthetic-policy-'));
  const configService = new ConfigService({ env: {
    NODE_ENV: 'test', LOG_LEVEL: 'silent', LOCAL_WEBHOOK_TOKEN: headers['x-webhook-token'],
    AGENT_DEVICE_ID: '42', AGENT_WORKSPACE_ID: workspace, AGENT_CREDENTIAL_TOKEN: desktop ? `pfai_dev_${'f'.repeat(64)}` : 'synthetic-device-token',
    SQLITE_DB_PATH: join(dir, 'queue.db'), BACKEND_BASE_URL: 'https://fixture.invalid/api/v1',
  } });
  app = await buildServer({ configService, connectorCapabilities: monitor ? { codex: { canDeny: false } } : undefined, ...(desktop ? {
    queueService: new QueueService({ dbPath: configService.sqliteDbPath, installationId: '42', keyProvider: keys }),
  } : { keyProvider: keys }) });
}
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
  dir = '';
  vi.unstubAllGlobals();
});
function snapshot(condition: Record<string, unknown> = { filePatterns: ['private-marker'] }, effect='BLOCK') {
  return { schemaVersion: 1, version, workspaceId: 7, deviceId: '42', total: 1,
    issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now()+60000).toISOString(),
    policies: [{ id: 1, workspaceId: 7, priority: 1, name: 'private-marker', status: 'ACTIVE', policyVersionId: 9,
      rules: [{ id: 2, ruleType: 'file', condition, effect, enabled: true, position: 0 }] }] };
}
const sync = async () => (await app.inject({ method: 'POST', url: '/policies/sync', headers })).json();
const status = async () => (await app.inject({ url: '/policies', headers })).json();
const attempt = async (file_path: string, connector = 'claude-code') => (await app.inject({
  method: 'POST', url: `/hooks/${connector}`, headers,
  payload: { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path } },
})).json();

it('blocks until validated, keeps encrypted scoped rules through invalid downloads and restart', async () => {
  let data = snapshot();
  vi.stubGlobal('fetch', async () => Response.json(data));
  await start();
  expect((await attempt('public')).reasonCode).toBe('POLICY_INVALID');
  expect(await sync()).toMatchObject({ ok: true, sync: 'applied', version });
  expect(JSON.stringify(await status())).not.toContain('private-marker');
  expect((await attempt('public')).status).toBe('accepted');
  data = { ...data, workspaceId: 8, policies: [], total: 0 };
  expect(await sync()).toMatchObject({ ok: false, sync: 'failed', version });
  await app.close();
  expect(readdirSync(dir).some(f => f.endsWith('.policy'))).toBe(true);
  for (const f of readdirSync(dir)) expect(readFileSync(join(dir, f)).includes('private-marker')).toBe(false);
  await start();
  expect(await status()).toMatchObject({ version, sync: 'stale' });
  expect((await attempt('private-marker')).hookSpecificOutput.permissionDecision).toBe('deny');
  expect((await attempt('public')).status).toBe('accepted');
  await app.close();
  await start('8');
  expect((await status()).version).toBeNull();
  expect((await attempt('public')).reasonCode).toBe('POLICY_INVALID');
});
it('intersects device, connector, event and detector scope; rejects malformed conditions', async () => {
  let data = snapshot({ deviceIds: [43], connectors: ['codex'], filePatterns: ['private-marker'] });
  vi.stubGlobal('fetch', async () => Response.json(data));
  await start();
  expect((await sync()).ok).toBe(true);
  expect((await attempt('private-marker', 'codex')).status).toBe('accepted');
  for (const id of [42, '42']) {
    data = snapshot({ deviceIds: [id], connectors: ['codex'], eventTypes: ['file.read'], sensitiveTypes: ['EMAIL'] });
    expect((await sync()).ok).toBe(true);
    expect((await attempt('private-marker', 'codex')).status).toBe('accepted');
    expect((await attempt('user@example.com', 'codex')).status).toBe('blocked');
    expect((await attempt('user@example.com', 'cursor')).status).toBe('accepted');
  }
  data = snapshot({ deviceIds: [42], connectors: ['codex'], eventTypes: ['file.edit'] });
  expect((await sync()).ok).toBe(true);
  expect((await attempt('private-marker', 'codex')).status).toBe('accepted');
  for (const condition of [{ deviceIds: [] }, { deviceIds: [true] }, { unsupported: 'x' }, { filePatterns: [42] }]) {
    data = snapshot(condition);
    expect((await sync()).ok).toBe(false);
  }
});
it('denies pending, consumes only a matching retry once, never requests an override of a block', async () => {
  const requests: Array<{binding: string; tool: string; action: string; version: string}> = [];
  const consumed: string[] = [];
  let state = 'approved';
  const data = snapshot({ tools: ['Read'] }, 'REQUIRE_APPROVAL');
  data.policies[0]!.rules.push({ ...snapshot().policies[0]!.rules[0]!, id: 3 });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const h = new Headers(init.headers);
    if (h.get('authorization') !== 'Bearer synthetic-device-token' || h.get('x-agent-device-id') !== '42') return new Response(null, { status: 401 });
    if (url.includes('/policies/')) return Response.json(data);
    const expiresAt = new Date(Date.now() + 60000).toISOString();
    if (url.endsWith('/approvals')) {
      requests.push(JSON.parse(String(init.body)));
      return Response.json({ id: String(requests.length), expiresAt, status: 'pending' });
    }
    if (url.endsWith('/consume')) {
      const body = JSON.parse(String(init.body));
      if (body.binding !== requests[0]?.binding || body.version !== version || consumed.length) return new Response(null, { status: 409 });
      consumed.push(body.binding);
      return Response.json({ status: 'consumed' });
    }
    return Response.json({ id: url.split('/').at(-1), expiresAt, status: state });
  });
  await start();
  expect((await sync()).ok).toBe(true);
  expect((await attempt('private-marker', 'codex')).status).toBe('blocked');
  expect(requests).toHaveLength(0);
  expect((await attempt('hidden-a', 'codex')).hookSpecificOutput.permissionDecision).toBe('deny');
  expect(requests).toEqual([{ binding: expect.stringMatching(/^[a-f0-9]{64}$/), version, action: 'read', tool: 'codex' }]);
  expect((await attempt('hidden-b', 'codex')).status).toBe('approval_required');
  expect(requests[1]!.binding).not.toBe(requests[0]!.binding);
  state = 'denied';
  expect((await attempt('hidden-b', 'codex')).status).not.toBe('accepted');
  expect(consumed).toHaveLength(0);
  state = 'approved';
  expect((await attempt('hidden-a', 'codex')).status).toBe('accepted');
  expect((await attempt('hidden-a', 'codex')).status).toBe('approval_required');
  expect(consumed).toHaveLength(1);
});
it('uploads only projected decisions, not raw labels, tool ids, session, paths or prevention claims', async () => {
  const marker = 'private-marker';
  const data = snapshot({ connectors: ['codex'] });
  Object.assign(data.policies[0]!.rules[0]!, { ruleType: marker, actionConfig: { reason: marker } });
  let batch = '';
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.includes('/policies/')) return Response.json(data);
    batch = String(init.body);
    return Response.json({ acceptedCount: 2, duplicateCount: 0 });
  });
  await start();
  expect((await sync()).ok).toBe(true);
  for (const phase of ['PreToolUse', 'PostToolUse']) {
    const res = await app.inject({ method: 'POST', url: '/hooks/codex', headers,
      payload: { hook_event_name: phase, session_id: marker, tool_use_id: marker, permission_mode: marker,
        tool_name: marker, tool_input: { command: marker }, tool_response: marker } });
    expect(res.body).not.toContain(marker);
    expect(res.json().status).toBe(phase === 'PreToolUse' ? 'blocked' : 'accepted');
  }
  expect((await app.inject({ method: 'POST', url: '/sync', headers })).json().deliveredCount).toBe(2);
  expect(batch.toLowerCase()).not.toContain(marker);
  const wire = JSON.parse(batch).events;
  expect(wire).toEqual(expect.arrayContaining([expect.objectContaining({
    summary: expect.stringContaining(`deny_requested · ${version}`),
    metadata: expect.objectContaining({ policyDecision: 'BLOCK', policyVersionId: 9, ruleId: 2 }),
  })]));
  for (const event of wire) {
    expect(event.metadata).not.toHaveProperty('enforcement');
    expect(event.metadata).not.toHaveProperty('policyVersion');
    expect(event.source).not.toHaveProperty('queueScope');
  }
  const events = (await app.inject({ url: '/events', headers })).json().events.map((row: {event: object}) => row.event);
  expect(events.map((e: {metadata: object}) => e.metadata)).toEqual(expect.arrayContaining([
    expect.objectContaining({ phase: 'pre_execution', policyDecision: 'BLOCK', policyVersion: version,
      policyVersionId: 9, ruleId: 2, enforcement: 'deny_requested' }),
    expect.objectContaining({ phase: 'completed' }),
  ]));
  for (const event of events) if (event.metadata.phase === 'completed') expect(event.metadata.policyDecision).toBeUndefined();
});
it('supports desktop-injected encrypted queue, isolates workspace and stops after revocation', async () => {
  let revoked = false;
  let uploads = 0;
  const backend = vi.fn(async (url: string) => {
    if (revoked) return new Response(null, { status: 401 });
    if (url.includes('/policies/')) return Response.json(snapshot());
    uploads++;
    return Response.json({ acceptedCount: 1, duplicateCount: 0 });
  });
  vi.stubGlobal('fetch', backend);
  await start('7', true);
  expect((await sync()).ok).toBe(true);
  await attempt('public');
  await app.close();
  await start('8', true);
  await app.inject({ method: 'POST', url: '/sync', headers });
  expect(uploads).toBe(0);
  await app.close();
  await start('7', true);
  expect((await status()).version).toBe(version);
  revoked = true;
  expect((await sync()).sync).toBe('failed');
  const count = backend.mock.calls.length;
  await sync();
  await app.inject({ method: 'POST', url: '/sync', headers });
  expect(backend.mock.calls.length).toBe(count);
  expect((await attempt('public')).status).toBe('blocked');
  await app.close();
  await start('7', true);
  expect((await attempt('public')).status).toBe('blocked');
});
it('fails closed when telemetry cannot be persisted, never falling through to HTTP 500', async () => {
  vi.stubGlobal('fetch', async () => Response.json(snapshot()));
  await start();
  await sync();
  await app.close();
  keys.setUnavailableForTesting(true);
  try {
    await start();
    expect((await sync()).ok).toBe(false);
    const denied = await attempt('public', 'codex');
    expect(denied).toMatchObject({ queued: false, hookSpecificOutput: { permissionDecision: 'deny' } });
  } finally { keys.setUnavailableForTesting(false); }
});
it('denies when a managed inspection would silently truncate; monitoring-only reports no denial', async () => {
  vi.stubGlobal('fetch', async () => Response.json(snapshot()));
  await start();
  await sync();
  expect((await attempt('a'.repeat(66000)+'private-marker')).status).toBe('blocked');
  await app.close();
  await start('7', false, true);
  await sync();
  const receipt = await attempt('private-marker', 'codex');
  expect(receipt).toMatchObject({ policyDecision: 'BLOCK', enforcement: 'monitor_only', status: 'accepted' });
  expect(receipt.hookSpecificOutput).toBeUndefined();
});
it('coalesces concurrent flushes and refuses incomplete acknowledgments', async () => {
  let uploads = 0;
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.includes('/policies/')) return Response.json(snapshot());
    uploads++;
    await new Promise(resolve => setTimeout(resolve, 25));
    return Response.json({ acceptedCount: 0, duplicateCount: 0 });
  });
  await start();
  await sync();
  await attempt('public');
  const flush = async () => (await app.inject({ method: 'POST', url: '/sync', headers })).json();
  const [first, second] = await Promise.all([flush(), flush()]);
  expect(uploads).toBe(1);
  for (const report of [first, second]) expect(report).toMatchObject({ deliveredCount: 0, queue: { pendingCount: 1 } });
});
it('matches absolute file paths and Windows separators deterministically across retries', async () => {
  vi.stubGlobal('fetch', async () => Response.json(snapshot({ filePatterns: ['/fixture/private.txt', 'secrets/*.key'] })));
  await start();
  expect((await sync()).ok).toBe(true);
  for (const path of ['/fixture/private.txt', 'C:\\secrets\\fixture.key']) {
    expect((await attempt(path)).status).toBe('blocked');
    expect((await attempt(path)).status).toBe('blocked');
  }
  expect((await attempt('C:\\secrets\\public.txt')).status).toBe('accepted');
});
it('rejects stale or mismatched approval responses even when server claims approval', async () => {
  const data = snapshot({ tools: ['Read'] }, 'REQUIRE_APPROVAL');
  let consumes = 0;
  let expired = true;
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.includes('/policies/')) return Response.json(data);
    const expiresAt = new Date(Date.now()+60000).toISOString();
    if (url.endsWith('/approvals')) return Response.json({ id: 'a', status: 'pending', expiresAt });
    if (url.endsWith('/consume')) {
      consumes++;
      return Response.json({ status: 'consumed' });
    }
    return Response.json({ id: 'a', status: 'approved', version: 'v4-0000000000000000',
      deviceId: '43', expiresAt: expired ? new Date(0).toISOString() : expiresAt });
  });
  await start();
  await sync();
  for (expired of [true, false]) {
    const path = expired ? 'expired' : 'wrong-version';
    expect((await attempt(path)).status).toBe('approval_required');
    expect((await attempt(path)).status).toBe('approval_required');
  }
  expect(consumes).toBe(0);
});
it('requires TLS for remote policy and credential transport and disallows credentials in origins', async () => {
  await start();
  const config = (url: string) => new ConfigService({ env: { NODE_ENV: 'test',
    LOCAL_WEBHOOK_TOKEN: headers['x-webhook-token'], BACKEND_BASE_URL: url } });
  expect(() => config('https://fixture.invalid/api/v1')).not.toThrow();
  expect(() => config('http://127.0.0.1:3001/api/v1')).not.toThrow();
  expect(() => config('http://fixture.invalid/api/v1')).toThrow();
  expect(() => config('https://test@fixture.invalid/api/v1')).toThrow();
  expect(() => config('https://fixture.invalid/api/v1?key=test')).toThrow();
});
