import { dirname, isAbsolute, join, resolve } from 'node:path';
import {
  mkdirSync,
  lstatSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
  renameSync,
  accessSync,
  constants,
} from 'node:fs';
import { isDeepStrictEqual as same } from 'node:util';
import { randomUUID, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { catalog } from './inventory.mjs';

export const state = process.env.PFAI_STATE_DIR;
export function requireState() {
  if (!state || !isAbsolute(state)) throw Error('Private state directory required');
}
const windows = process.platform === 'win32';
export const node = fileURLToPath(new URL(windows ? '../bin/node.exe' : '../bin/node', import.meta.url));
export const script = fileURLToPath(new URL('./bridge.mjs', import.meta.url));
const object = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const requireValid = (ok) => {
  if (!ok) throw Error('Configuration conflict');
};
const hash = (data) => createHash('sha256').update(data).digest('hex');
const manifest = (id) => join(state, id + '.owned.json');
const backup = (id) => join(state, id + '.before.json');
const stat = (path) => lstatSync(path, { throwIfNoEntry: false });
function check(path) {
  for (let p = dirname(path); p !== dirname(p); p = dirname(p)) {
    const d = stat(p);
    if (d) requireValid(d.isDirectory());
  }
  const s = stat(path);
  if (s) requireValid(s.isFile() && s.nlink === 1 && s.size <= 2 ** 20);
  return s;
}
export function read(path) {
  requireState();
  return check(path) ? readFileSync(path, 'utf8') : null;
}
export function atomic(file, data, expected = read(file)) {
  if (data === expected) return;
  requireValid(data === null || Buffer.byteLength(data) <= 2 ** 20);
  check(file);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.' + randomUUID() + '.new';
  try {
    if (data !== null) writeFileSync(temp, data, { flag: 'wx', mode: 0o600, flush: true });
    requireValid(read(file) === expected);
    if (data === null) unlinkSync(file);
    else renameSync(temp, file);
  } finally {
    if (stat(temp)) unlinkSync(temp);
  }
}
// Reject duplicate members (including escaped equivalents), not just malformed JSON.
function parse(text) {
  if (text === null) return {};
  const data = JSON.parse(text, (_, value, context) => {
    // A round-trip through JS must not silently change another tool's IDs or thresholds.
    if (typeof value === 'number')
      requireValid(
        Number.isFinite(value) && (Number.isSafeInteger(value) || String(value) === context.source),
      );
    return value;
  });
  requireValid(object(data) && !text.includes('\ufffd'));
  const stack = [];
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/g)) {
    if (token === '{') stack.push(new Set());
    else if (token === '}') stack.pop();
    else if (token.endsWith(':')) {
      const key = JSON.parse(token.slice(0, -1));
      requireValid(!stack.at(-1).has(key));
      stack.at(-1).add(key);
    }
  }
  return data;
}
function quote(value) {
  requireValid(!/[\r\n\0]/.test(value));
  if (!windows) return "'" + value.replaceAll("'", "'\\''") + "'";
  requireValid(!/["%!`$]/.test(value));
  return '"' + value.replaceAll('\\', '/') + '"';
}
function entry(id, post = false) {
  const args = [node, script, state].map(quote).join(' ') + ' ' + id + (post ? ' post' : '');
  const command = windows && id === 'cursor' ? '& ' + args : args;
  return id === 'cursor'
    ? { command, failClosed: true }
    : { matcher: '.*', hooks: [{ type: 'command', command }] };
}
function fields(id) {
  return [
    id === 'antigravity' ? 'privacy-first-agent' : 'hooks',
    id === 'cursor' ? 'preToolUse' : id === 'gemini-cli' ? 'BeforeTool' : 'PreToolUse',
  ];
}
function validate(id, data) {
  requireValid(
    data.disableAllHooks !== true &&
      data.hooksConfig?.enabled !== false &&
      data.tools?.enableHooks !== false,
  );
  if (id === 'cursor') requireValid(!('version' in data) || data.version === 1);
  const [key, event] = fields(id);
  requireValid(!(key in data) || object(data[key]));
  requireValid(data[key]?.enabled !== false);
  requireValid(!data[key] || !(event in data[key]) || Array.isArray(data[key][event]));
}
export function owned(id) {
  return read(manifest(id)) !== null;
}
export function plan(id, remove = false) {
  const file = catalog[id].file,
    text = read(file),
    data = parse(text);
  const prior = read(manifest(id)),
    old = prior && parse(prior);
  const [key, event] = fields(id);
  if (old) requireValid(old.target === hash(resolve(file)));
  if (!remove) {
    accessSync(node, constants.X_OK);
    accessSync(script, constants.R_OK);
    validate(id, data);
  }
  const events = [event];
  if (['claude-code', 'codex', 'gemini-cli'].includes(id))
    events.push(id === 'gemini-cli' ? 'AfterTool' : 'PostToolUse');
  const changes = events.map((event, index) => {
    const hooks = data[key]?.[event] ?? [];
    requireValid(Array.isArray(hooks) && data[key]?.[event] !== null);
    const item = entry(id, index > 0);
    const matches = hooks.filter((h) => old && same(h, old.entries[event]?.item));
    requireValid(matches.length <= 1);
    const other = hooks.filter((h) => !matches.includes(h));
    requireValid(
      !other.some((h) => {
        const raw = JSON.stringify(h);
        return (
          same(h, item) ||
          (raw.includes('bridge.mjs') && raw.includes('connected')) ||
          (raw.includes(JSON.stringify(quote(state)).slice(1, -1)) && raw.includes(id))
        );
      }),
    );
    const added = old?.entries[event]?.added ?? !(event in (data[key] || {}));
    return { event, item, other, added, found: matches.length === 1, current: same(matches[0], item) };
  });
  const before = read(backup(id));
  if (old) requireValid(old.original === hash(JSON.stringify(before)));
  if (remove) {
    requireValid(old);
    let next = text;
    if (changes.some((c) => c.found)) {
      if (hash(text) === old.installed) next = before;
      else {
        for (const { event, other, added, found } of changes) {
          if (!found) continue;
          data[key][event] = other;
          if (!other.length && added) delete data[key][event];
        }
        if (!Object.keys(data[key]).length && old.addedKey) delete data[key];
        if (old.addedVersion && data.version === 1 && !data.hooks) delete data.version;
        next = JSON.stringify(data, null, 2) + '\n';
      }
    }
    return {
      healthy: false,
      writes: [
        [file, next, text],
        [manifest(id), null, prior],
        [backup(id), null, before],
      ],
    };
  }
  if (old && changes.every((c) => c.current) && (id !== 'cursor' || data.version === 1))
    return { healthy: true, writes: [] };
  requireValid(old || before === null);
  const record = old || {
    target: hash(resolve(file)),
    original: hash(JSON.stringify(text)),
    addedKey: !(key in data),
    addedVersion: id === 'cursor' && !('version' in data),
  };
  if (id === 'cursor') data.version = 1;
  data[key] ??= {};
  record.entries = {};
  for (const { event, other, item, added } of changes) {
    data[key][event] = [...other, item];
    record.entries[event] = { item, added };
  }
  const next = JSON.stringify(data, null, 2) + '\n';
  requireValid(Buffer.byteLength(next) <= 2 ** 20);
  // Never restore a stale backup after user edits followed by Repair.
  if (!old || text === before || hash(text || '') === old.installed) record.installed = hash(next);

  const writes = old ? [] : [[backup(id), text, null]];
  writes.push([manifest(id), JSON.stringify(record), prior], [file, next, text]);
  return { healthy: false, writes };
}
export function commit(plans) {
  const undo = [];
  try {
    for (const [file, data, expected] of plans.flatMap((p) => p.writes)) {
      atomic(file, data, expected);
      undo.unshift([file, expected, data]);
    }
  } catch {
    for (const args of undo) {
      try {
        atomic(...args);
      } catch {
        throw Error('Conflict during rollback. Check private backups before repair.');
      }
    }
    throw Error('Could not safely write hooks. Close other editors and retry.');
  }
}
