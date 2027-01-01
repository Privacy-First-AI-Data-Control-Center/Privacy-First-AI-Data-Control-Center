import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  rmSync,
  symlinkSync,
  cpSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
const root = mkdtempSync(join(tmpdir(), 'synthetic hooks '));
after(() => rmSync(root, { recursive: true, force: true }));
const state = join(root, 'private');
const bin = join(root, 'bin');
Object.assign(process.env, {
  HOME: root,
  CLAUDE_CONFIG_DIR: join(root, '.claude'),
  USERPROFILE: root,
  PATH: bin,
  PFAI_STATE_DIR: state,
  CODEX_HOME: join(root, '.codex'),
  HERMES_HOME: join(root, '.hermes'),
  APPDATA: root,
  LOCALAPPDATA: root,
});
function fixture(path, text = '') {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, { mode: 0o700 });
  return file;
}
const ids = ['claude-code', 'gemini-cli', 'cursor', 'antigravity', 'codex', 'hermes'];
let tools;
test('metadata discovery: no CLI launched, no config changed, unknown versions withheld', async () => {
  for (const name of ['claude', 'gemini', 'cursor', 'agy', 'hermes'])
    fixture('bin/' + name, 'not executable code');
  fixture('.hermes/hermes-agent/pyproject.toml', '[project]\nname = "hermes-agent"\nversion = "1.0.6"');
  fixture('.hermes/hermes-agent/install-stamp.json', '{"baseVersion":"1.1.2"}');
  const exe = fixture('.codex/packages/standalone/releases/0.180.0-x86_64-unknown-linux-musl/bin/codex');
  symlinkSync(exe, join(bin, 'codex'));
  fixture(
    'node_modules/@google/gemini-cli/package.json',
    '{"name":"@google/gemini-cli","version":"user@private.invalid"}',
  );
  assert.ok(existsSync(new URL('./tools.mjs', import.meta.url)), 'missing connected discovery');
  cpSync(new URL('.', import.meta.url), join(root, 'connected'), {
    recursive: true,
    filter: (p) => !p.endsWith('checks.mjs'),
  });
  symlinkSync(process.execPath, join(bin, 'node'));
  tools = await import(pathToFileURL(join(root, 'connected/tools.mjs')));
  const inventory = await tools.discover();
  assert.deepEqual(
    inventory.map((t) => t.id),
    ids,
  );
  assert.deepEqual(
    inventory.map((t) => t.version),
    [null, null, null, null, '0.180.0', '1.1.2'],
  );
  assert.deepEqual(
    inventory.map((t) => t.state),
    [...Array(5).fill('detected'), 'unsupported'],
  );
  assert.equal(existsSync(state), false);
});

const active = ids.slice(0, -1),
  auth = { port: 54321, webhook: 'synthetic-loopback-token' };
const foreign = { matcher: 'Read', hooks: [{ type: 'command', command: 'unrelated' }] };
const original = JSON.stringify({ other: 'preserve', hooks: { PreToolUse: [foreign] } });
const config = fixture('.claude/settings.json', original);
const text = (file) => readFileSync(file, 'utf8');
const json = (file) => JSON.parse(text(file));
test('preview, reversible user merge, drift, repair, ownership', async () => {
  assert.equal(typeof tools.preview, 'function');
  const plan = await tools.preview(ids);
  assert.match(plan, /restart/i);
  assert.match(plan, /unsupported/i);
  assert.ok(!plan.includes(root));
  assert.equal(text(config), original);
  await assert.rejects(tools.configure(['hermes'], auth));
  await tools.configure(active, auth);
  const merged = text(config);
  assert.ok(!merged.includes(auth.webhook));
  assert.deepEqual(json(config).hooks.PreToolUse[0], foreign);
  assert.equal(json(config).hooks.PreToolUse.length, 2);
  assert.ok(json(config).hooks.PreToolUse[1].hooks[0].command.includes(join(bin, 'node')));
  assert.ok(json(join(root, '.gemini/config/hooks.json'))['privacy-first-agent'].PreToolUse);
  assert.ok(json(join(root, '.gemini/settings.json')).hooks.BeforeTool);
  assert.ok(json(join(root, '.cursor/hooks.json')).hooks.preToolUse);
  await tools.configure(active, auth);
  assert.equal(text(config), merged);
  assert.ok(
    (await tools.discover()).slice(0, 5).every((t) => t.state === 'configured' && t.scope === 'user'),
  );
  writeFileSync(config, original);
  assert.equal((await tools.discover())[0].state, 'broken');
  await tools.configure(['claude-code'], auth);
  assert.equal(text(config), merged);
  writeFileSync(config, JSON.stringify({ ...json(config), later: 1 }));
  await tools.disconnect();
  await tools.disconnect();
  assert.deepEqual(json(config), { ...JSON.parse(original), later: 1 });
  assert.ok(!existsSync(join(root, '.codex/hooks.json')));
});
test('invalid, duplicate, disabled and symlinked destinations stop batch before writes', async () => {
  const saved = text(config);
  for (const invalid of [
    '{',
    '{"hooks":[],"hooks":{}}',
    '{"hooks":null}',
    '{"hooksConfig":{"enabled":false}}',
  ]) {
    fixture('.gemini/settings.json', invalid);
    await assert.rejects(tools.configure(active, auth), /gemini-cli/);
    assert.equal(text(config), saved);
  }
  const path = join(root, '.gemini/settings.json');
  rmSync(path);
  symlinkSync(config, path);
  await assert.rejects(tools.configure(active, auth), /gemini-cli/);
  assert.equal(text(config), saved);
  rmSync(path);
});

import { exec } from 'node:child_process';
import { buildServer } from '../src/server/http-server.ts';
import { PolicyEngineService } from '../src/policy/policy-engine.service.ts';
import { ConfigService } from '../src/config/config.service.ts';
async function server(t, monitor = false) {
  const configService = new ConfigService({
    skipDotenv: true,
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      LOCAL_WEBHOOK_TOKEN: auth.webhook,
      SQLITE_DB_PATH: ':memory:',
    },
  });
  const policyEngine = new PolicyEngineService({
    connectorCapabilities: { cursor: { canDeny: !monitor } },
  });
  policyEngine.setPolicies([
    {
      id: 9,
      workspaceId: 10,
      name: 'synthetic',
      priority: 100,
      status: 'ACTIVE',
      policyVersionId: 11,
      versionNumber: 1,
      rules: ['BLOCK', 'REQUIRE_APPROVAL', 'REDACT', 'WARN'].map((effect, i) => ({
        id: 23 + i,
        ruleType: 'SENSITIVE_DATA',
        condition: { filePatterns: [effect + '-fixture'], commandPatterns: [effect + '-fixture'] },
        effect,
        enabled: true,
        position: i,
      })),
    },
  ]);
  const app = await buildServer({ configService, policyEngine });
  await app.listen({ host: '127.0.0.1', port: 0 });
  t.after(async () => {
    await app.close();
    await tools.disconnect();
  });
  const live = { ...auth, port: app.server.address().port };
  await tools.configure(active, live);
  return { app, live };
}
function invoke(command, body) {
  return new Promise((resolve, reject) => {
    const child = exec(command, { env: { HOME: root, PATH: bin }, timeout: 9000 }, (error, out, err) => {
      if (error || err || out.includes('fixture') || out.includes(auth.webhook))
        return reject(Error('unsafe or failed output'));
      try {
        resolve(JSON.parse(out));
      } catch {
        reject(Error('invalid output'));
      }
    });
    child.stdin.end(JSON.stringify(body));
  });
}
const sample = (id, name) =>
  id === 'antigravity'
    ? { toolCall: { name: 'read_file', args: { Path: name } } }
    : id === 'codex'
      ? { tool_name: 'Bash', tool_input: { command: 'echo ' + name } }
      : { tool_name: id === 'gemini-cli' ? 'read_file' : 'Read', tool_input: { file_path: name } };
const command = (id) =>
  ({
    'claude-code': () => json(config).hooks.PreToolUse.at(-1).hooks[0].command,
    'gemini-cli': () => json(join(root, '.gemini/settings.json')).hooks.BeforeTool[0].hooks[0].command,
    cursor: () => json(join(root, '.cursor/hooks.json')).hooks.preToolUse[0].command,
    antigravity: () =>
      json(join(root, '.gemini/config/hooks.json'))['privacy-first-agent'].PreToolUse[0].hooks[0]
        .command,
    codex: () => json(join(root, '.codex/hooks.json')).hooks.PreToolUse[0].hooks[0].command,
  })[id]();
const denied = (id, out) =>
  id === 'cursor'
    ? out.permission === 'deny'
    : ['codex', 'claude-code'].includes(id)
      ? out.hookSpecificOutput?.permissionDecision === 'deny'
      : out.decision === 'deny';
test('installed commands use real authenticated listener; only honest pre-tool decisions count', async (t) => {
  const { app, live } = await server(t);
  assert.equal(typeof tools.test, 'function');
  assert.equal(
    (
      await app.inject({
        method: 'POST',
        url: '/hooks/hermes',
        headers: { 'x-webhook-token': auth.webhook },
        payload: {},
      })
    ).statusCode,
    404,
  );
  assert.equal(
    (
      await app.inject({
        method: 'POST',
        url: '/hooks/codex',
        headers: { 'x-webhook-token': 'wrong-token-1234567' },
        payload: {},
      })
    ).statusCode,
    401,
  );
  assert.match(await tools.test(['codex'], { ...live, webhook: 'wrong-token-1234567' }), /failed/i);
  const report = await tools.test(ids, live);
  assert.match(report, /unsupported/);
  assert.equal(report.match(/accepted/g)?.length, 5);
  assert.ok((await tools.discover()).every((item) => !item.lastEvent));
  for (const id of active) {
    const cmd = command(id);
    for (const name of [
      'safe',
      'BLOCK-fixture',
      'REQUIRE_APPROVAL-fixture',
      'REDACT-fixture',
      'WARN-fixture',
    ]) {
      const out = await invoke(cmd, sample(id, name));
      assert.equal(!!denied(id, out), !['safe', 'WARN-fixture'].includes(name), id + ' ' + name);
    }
  }
  assert.ok(
    (await tools.discover()).slice(0, 5).every((item) => item.lastEvent && item.state === 'monitoring'),
  );
  tools.deactivate();
  assert.ok(denied('codex', await invoke(command('codex'), sample('codex', 'safe'))));
  await tools.activate(live);
  assert.ok(!denied('codex', await invoke(command('codex'), sample('codex', 'safe'))));
});
test('monitor-only policy is not reported or emitted as prevention; bad input and listener loss deny', async (t) => {
  const { app } = await server(t, true);
  const cmd = command('cursor');
  assert.equal((await invoke(cmd, sample('cursor', 'BLOCK-fixture'))).permission, 'allow');
  assert.equal((await invoke(cmd, {})).permission, 'deny');
  await app.close();
  assert.equal((await invoke(cmd, sample('cursor', 'safe'))).permission, 'deny');
  assert.equal((await tools.discover())[2].state, 'broken');
});

test('completion goes through independent installed command without a new policy decision', async (t) => {
  const { app } = await server(t);
  for (const [file, event] of [
    [config, 'PostToolUse'],
    [join(root, '.codex/hooks.json'), 'PostToolUse'],
    [join(root, '.gemini/settings.json'), 'AfterTool'],
  ]) {
    const hook = json(file).hooks[event]?.[0];
    assert.ok(hook);
    const out = await invoke(hook.hooks[0].command, {
      tool_name: 'Read',
      tool_input: { file_path: 'BLOCK-fixture' },
      tool_response: 'unforwarded-fixture',
    });
    assert.deepEqual(out, {});
  }
  const rows = (
    await app.inject({ url: '/events', headers: { 'x-webhook-token': auth.webhook } })
  ).json().events;
  assert.equal(
    rows.filter((r) => r.event.metadata.phase === 'completed' && !r.event.metadata.policyDecision)
      .length,
    3,
  );
});

test('release import requires no account and operations cannot write without state directory', async () => {
  const env = process.env.PFAI_STATE_DIR;
  delete process.env.PFAI_STATE_DIR;
  try {
    const release = await import('./tools.mjs');
    await assert.rejects(release.activate(auth));
    await assert.rejects(release.configure(['claude-code'], auth));
  } finally {
    process.env.PFAI_STATE_DIR = env;
  }
});
test('refuse synthetic successful-looking but incomplete or unpersisted receipts', async () => {
  const { decision } = await import('./protocol.mjs');
  const receipt = { connector: 'codex', hookEventName: 'PreToolUse', status: 'accepted' };
  assert.throws(() => decision('codex', 202, receipt));
  assert.throws(() =>
    decision('codex', 200, {
      ...receipt,
      status: 'rewrite_requested',
      decision: 'redact',
      enforcement: 'rewrite_requested',
    }),
  );
  assert.throws(() =>
    decision('codex', 200, {
      ...receipt,
      queued: false,
      status: 'blocked',
      decision: 'block',
      enforcement: 'deny_requested',
      hookSpecificOutput: { permissionDecision: 'deny' },
    }),
  );
});

test('Test exercises bundled runtime and broker, not just the listener', async (t) => {
  const { live } = await server(t);
  const script = join(root, 'connected/bridge.mjs'),
    source = text(script);
  try {
    writeFileSync(script, 'process.stdout.write("{}")');
    assert.match(await tools.test(['codex'], live), /failed/i);
  } finally {
    writeFileSync(script, source);
  }
  assert.match(await tools.test(['codex'], live), /accepted/);
  assert.equal((await tools.discover())[4].lastEvent, null);
});
test('Codex unsupported on upgrade, recoverable removal, no unowned mutation', async () => {
  await tools.configure(['codex'], auth);
  const link = join(bin, 'codex');
  rmSync(link);
  symlinkSync(fixture('.codex/packages/standalone/releases/0.181.0-x/bin/codex'), link);
  assert.equal((await tools.discover())[4].state, 'unsupported');
  await assert.rejects(tools.configure(['codex'], auth));
  await tools.disconnect();
  assert.ok(!existsSync(join(root, '.codex/hooks.json')));
});

test('reject lossy numeric rewriting and oversized output before persisting config', async () => {
  const saved = text(config);
  try {
    for (const input of [
      '{"unrelated":9007199254740993}',
      '{"unrelated":1e400}',
      JSON.stringify({ large: 'a'.repeat(1048500) }),
    ]) {
      writeFileSync(config, input);
      await assert.rejects(tools.configure(['claude-code'], auth));
      assert.ok(text(config) === input);
    }
  } finally {
    writeFileSync(config, saved);
    await tools.disconnect();
  }
});
test('manual edits to an owned command prompt a conflict, never duplicate or delete it', async () => {
  const saved = text(config);
  await tools.configure(['claude-code'], auth);
  const installed = text(config);
  const changed = installed.replace('bridge.mjs', 'custom.mjs');
  writeFileSync(config, changed);
  try {
    await assert.rejects(tools.configure(['claude-code'], auth));
    await assert.rejects(tools.disconnect());
    assert.ok(text(config) === changed);
  } finally {
    writeFileSync(config, installed);
    await tools.disconnect();
  }
  assert.equal(text(config), saved);
});
