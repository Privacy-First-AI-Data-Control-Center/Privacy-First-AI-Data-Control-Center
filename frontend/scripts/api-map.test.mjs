import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
const script = new URL('./api-map.mjs', import.meta.url);
const map = existsSync(script) ? await import(script) : {};

test('registered Nest paths include both device prefixes and inherited roles', () => {
  const routes = map.routes?.() ?? [];
  assert.deepEqual(routes.filter(r => r.key.endsWith('/:deviceId/status')).map(r => r.key).sort(), [
    'GET /workspaces/:workspaceId/device/:deviceId/status',
    'GET /workspaces/:workspaceId/devices/:deviceId/status',
  ]);
  assert.equal(routes.find(r => r.key === 'GET /workspace/:workspaceId/audit-logs').access, 'OWNER ADMIN');
  assert.equal(new Set(routes.map(r => r.key)).size, routes.length);
});

test('links real invocations, not wrappers, literals, tests or similarly named routes', () => {
  const rows = map.inventory?.() ?? [];
  assert.equal(rows.length, 190);
  const row = key => rows.find(r => r.key === key);
  const screens = key => [...new Set(row(key).calls.map(c => c.screen))].sort();
  assert.deepEqual(screens('GET /workspaces/:workspaceId/devices'), ['Devices','Integrations','Policies','Simulator']);
  assert.deepEqual(screens('GET /workspaces/:workspaceId/device'), []);
  assert.deepEqual(screens('POST /workspaces/:workspaceId/approvals/:id/decision'), ['Approvals']);
  assert.deepEqual(screens('GET /workspaces/:workspaceId/events/:eventId'), ['Events']);
  assert.deepEqual(screens('POST /workspace'), ['AppShell']);
  assert.deepEqual(screens('POST /auth/refresh'), ['Session']);
  assert.deepEqual(screens('GET /workspace/:id'), ['Review']);
  assert.equal(row('GET /workspace/:id').clients[0].name, 'workspaces.get');
  assert.deepEqual(screens('PATCH /workspace/:id'), ['Settings']);
  assert.deepEqual(screens('POST /pairing/start'), []);
});

test('separates agent workflows, aliases, missing calls, fallback and unused wrappers', () => {
  const rows = map.classify?.(map.inventory()) ?? [];
  const status = key => rows.find(r => r.key === key)?.status;
  assert.equal(status('GET /agent/approvals/:id'), 'machine-only');
  assert.equal(status('GET /user/me'), 'partial');
  assert.deepEqual(rows.filter(r=>r.key.startsWith('GET ') && ['partial','missing'].includes(r.status)).map(r=>r.key).sort(),['GET /user/me']);
  for (const [key, screen] of [['POST /auth/logout-all','AppShell'], ['DELETE /user/me','AppShell'], ['POST /auth/reset-password','Login']]) {
    assert.deepEqual(rows.find(r => r.key === key).calls.map(c => c.screen), [screen], key);
  }
  assert.equal(status('POST /agent/protection'), 'machine-only');
  for (const verb of ['GET','POST']) {
    const route = rows.find(r => r.key === `${verb} /workspaces/:workspaceId/protection`);
    assert.equal(route.status, 'mapped');
    assert.deepEqual(route.calls.map(c=>c.screen), ['Policies']);
  }
  assert.equal(status('POST /workspaces/:workspaceId/integrations/:integrationId/capabilities/refresh'), 'mapped');
  for (const key of ['POST /workspaces/:workspaceId/risk-rules','PATCH /workspaces/:workspaceId/risk-rules/:ruleId','DELETE /workspaces/:workspaceId/risk-rules/:ruleId']) {
    const route=rows.find(r=>r.key===key);
    assert.equal(route.access,'OWNER ADMIN');
    assert.deepEqual(route.calls.map(c=>c.screen),['Review']);
  }
  assert.equal(status('GET /workspaces/:workspaceId/reports'), 'mapped');
  assert.equal(status('GET /workspaces/:workspaceId/search'), 'mapped');
  assert.equal(status('GET /workspaces/:workspaceId/presence'), 'mapped');
  assert.equal(status('GET /workspaces/:workspaceId/device'), 'alias');
  assert.equal(rows.filter(r => r.status === 'alias').length, 22);
  assert.equal(rows.find(r => r.key.endsWith('/pairing/:reference/decision')).access, 'OWNER ADMIN (service)');
  assert.deepEqual(rows.find(r => r.key.endsWith('/devices')).calls.filter(c => c.file === 'Presence').map(c => c.screen).sort(), ['Integrations','Policies']);
});

test('reproducible linked course report lists every path exactly once and identifies gaps', () => {
  const report = map.render?.() ?? '';
  assert.match(report, /0 unmatched business routes/);
  assert.match(report, /149 mapped/);
  assert.match(report, /1 partial/);
  assert.match(report, /0 missing/);
  assert.match(report, /17 machine-only/);
  assert.match(report, /\[Simulator\]\(\.\.\/frontend\/src\/(pages|screens)\/SimulatorPage.tsx#L\d+\).*Test policy version/);
  assert.match(report, /remote-approval.ts#L\d+/);
  const rows = report.split('\n').filter(s => s.startsWith('| `'));
  assert.equal(rows.length, 190);
  for (const {key} of map.routes()) assert.equal(rows.filter(s => s.startsWith('| `'+key+'`')).length, 1, key);
  const cache = new Map();
  for (const [,file,line] of report.matchAll(/\(\.\.\/([\w./-]+)#L(\d+)\)/g)) {
    if (!cache.has(file)) cache.set(file, readFileSync(new URL('../../'+file, import.meta.url), 'utf8').split('\n'));
    assert.ok(cache.get(file)[Number(line)-1]?.trim(), file+':'+line);
  }
});

test('status server component expands both concrete probe calls, not a wildcard', () => {
  const rows = map.classify(map.inventory());
  for (const key of ['GET /health/live', 'GET /health/ready']) {
    const row = rows.find(r => r.key === key);
    assert.equal(row.status, 'mapped');
    assert.deepEqual(row.calls.map(c => c.screen), ['Status']);
  }
});

test('links actual screen mounts and indirect auth actions', () => {
  const report = map.render();
  assert.ok(report.includes('[AuditLogs /audit-logs](../frontend/src/App.tsx#L'));
  assert.ok(/\[Login submit\]\(\.\.\/frontend\/src\/(pages|screens)\/LoginPage.tsx#L/.test(report));
  assert.ok(report.includes('PhoneSession.tsx#L'));
});