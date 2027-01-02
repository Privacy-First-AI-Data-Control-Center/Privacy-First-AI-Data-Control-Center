import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer as createPipe } from 'node:net';
import { decision, output, pipe, random } from './protocol.mjs';

const id = 'antigravity';
const receipt = {
  connector: id, hookEventName: 'PreToolUse', status: 'rewrite_requested',
  decision: 'redact', enforcement: 'rewrite_requested', queued: true,
};
const call = (name, args) => ({ hookEventName: 'PreToolUse', toolCall: { name, args } });
const script = fileURLToPath(new URL('./bridge.mjs', import.meta.url));
async function bridge(state, input, ...phase) {
  const child = spawn(process.execPath, [script, state, id, ...phase], { env: { HOME: state } });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => stdout += chunk);
  child.stderr.on('data', chunk => stderr += chunk);
  child.stdin.end(input);
  const [code] = await once(child, 'close');
  assert.equal(code, 0);
  assert.ok(!stderr);
  return JSON.parse(stdout);
}

test('native pre-hook propagates only the authorized field through broker IPC', async t => {
  const state = mkdtempSync(join(tmpdir(), 'agy-rewrite-'));
  const previous = process.env.PFAI_STATE_DIR;
  process.env.PFAI_STATE_DIR = state;
  t.after(() => {
    if (previous === undefined) delete process.env.PFAI_STATE_DIR;
    else process.env.PFAI_STATE_DIR = previous;
    rmSync(state, { recursive: true, force: true });
  });
  const broker = await import('./broker.mjs');
  writeFileSync(join(state, id + '.owned.json'), '{}');
  let reply;
  const server = createServer((req, res) => {
    req.resume();
    res.end(JSON.stringify(reply));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { broker.deactivate(); server.close(); });
  await broker.activate({ port: server.address().port, webhook: 'synthetic-listener' });
  for (const [name, key] of Object.entries({
    read_file: 'Path', write_file: 'Content', edit_file: 'Replacement', run_command: 'CommandLine',
  })) {
    const overwrite = { [key]: name === 'write_file' ? '✓'.repeat(24000) : name === 'run_command' ? "printf '%s\n' 'visible'" : 'masked' };
    reply = { ...receipt, agyOverwrite: overwrite };
    const input = JSON.stringify(call(name, { Path: 'fixture', [key]: 'original' }));
    const result = await bridge(state, input);
    assert.equal(result.decision, 'allow');
    assert.deepEqual(Object.keys(result).sort(), ['decision', 'overwrite']);
    assert.ok(JSON.stringify(result.overwrite) === JSON.stringify(overwrite));
  }
  const denied = JSON.stringify(call('run_command', { CommandLine: 'fixture' }));
  reply = { ...receipt, status: 'blocked', decision: 'block', enforcement: 'deny_requested',
    hookSpecificOutput: { permissionDecision: 'deny' }, reason: 'PRIVATE_FIXTURE', agyDetail: 'command' };
  const refusal = await bridge(state, denied);
  assert.equal(refusal.decision, 'deny');
  assert.match(refusal.reason, /^Blocked: .*command/);
  assert.doesNotMatch(refusal.reason, /PRIVATE_FIXTURE|fixture/);
  assert.deepEqual(await bridge(state, denied, 'probe'), { result: 'block' });
  for (const agyDetail of ['constructor','PRIVATE_FIXTURE', ['command']]) {
    reply.agyDetail = agyDetail;
    assert.deepEqual(await bridge(state, denied), { decision: 'deny', reason: 'Denied by local privacy policy.' });
  }
  reply = { ...receipt, agyDetail:'command', agyOverwrite:{CommandLine:"printf ''"} };
  assert.equal((await bridge(state, denied)).decision, 'deny');
  const input = JSON.stringify(call('read_file', { Path: 'fixture' }));
  reply = { ...receipt, agyOverwrite: { Path: 'masked' } };
  assert.deepEqual(await bridge(state, input, 'probe'), { result: 'failed' });
  assert.deepEqual(await bridge(state, input, 'post'), {});
  reply.queued = false;
  assert.equal((await bridge(state, input)).decision, 'deny');
});

test('early IPC close and malformed stdin deny quietly with exit zero', async t => {
  const state = mkdtempSync(join(tmpdir(), 'agy-closed-'));
  const name = random();
  const server = createPipe(socket => socket.end());
  t.after(() => { server.close(); rmSync(state, { recursive: true, force: true }); });
  server.listen(pipe(name));
  await once(server, 'listening');
  writeFileSync(join(state, 'hook-session.json'), JSON.stringify({ name, key: random() }));
  for (const input of ['{', '{}']) assert.equal((await bridge(state, input)).decision, 'deny');
});

test('aliases, mismatched arguments, ambiguous and unauthorized receipts fail closed', () => {
  const input = call('read_file', { Path: 'fixture' });
  const valid = { ...receipt, agyOverwrite: { Path: 'masked' } };
  for (const data of [
    undefined, call('Read', input.toolCall.args), call('view_file', input.toolCall.args),
    call('read_file', { path: 'fixture' }), call('read_file', { Path: 1 }),
    call('write_file', { Path: 'fixture', Content: 'text' }),
    { ...input, hookEventName: 'PostToolUse' },
  ]) assert.throws(() => decision(id, 200, valid, data));
  for (const agyOverwrite of [null, [], {}, { Path: 'fixture' }, { Path: 1 },
    { Content: 'masked' }, { Path: 'masked', Content: 'masked' }])
    assert.throws(() => decision(id, 200, { ...receipt, agyOverwrite }, input));
  for (const bad of [
    { queued: false, duplicate: true }, { queued: undefined }, { queued: 1 },
    { hookEventName: 'PostToolUse' }, { connector: 'codex' }, { status: 'accepted' },
    { enforcement: 'not_attempted' }, { decision: 'allow' }, { hookSpecificOutput: {} },
    { policyDecision: 'BLOCK' }, { duplicate: true },
  ]) assert.throws(() => decision(id, 200, { ...valid, ...bad }, input));
  assert.throws(() => decision(id, 202, valid, input));
  assert.throws(() => decision('codex', 200, { ...valid, connector: 'codex' }, input));
});

test('generic REDACT remains unsupported; normal allow, monitor and deny stay unchanged', () => {
  const input = call('read_file', { Path: 'fixture' });
  assert.throws(() => decision(id, 200, { ...receipt, hookSpecificOutput: { updatedInput: {} } }, input));
  const normal = { ...receipt, status: 'accepted', enforcement: 'not_attempted', decision: 'allow' };
  assert.deepEqual(output(id, decision(id, 202, normal)), { decision: 'allow' });
  assert.equal(decision(id, 202, { ...normal, enforcement: 'monitor_only', policyDecision: 'REDACT' }), 'monitor');
  const blocked = { ...receipt, status: 'blocked', decision: 'block', enforcement: 'deny_requested',
    hookSpecificOutput: { permissionDecision: 'deny' } };
  assert.equal(output(id, decision(id, 200, blocked)).decision, 'deny');
  assert.deepEqual(output('codex', 'allow'), {});
});