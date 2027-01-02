// Discovery intentionally never runs a client (even --version can load plugins).
import { homedir } from 'node:os';
import { dirname, join, delimiter, isAbsolute, resolve } from 'node:path';
import { statSync, readFileSync, realpathSync } from 'node:fs';

const home = homedir(),
  env = process.env;
const profile = (key, fallback) =>
  isAbsolute(env[key] || '') ? resolve(env[key]) : join(home, fallback);
const programs = join(env.LOCALAPPDATA || home, 'Programs');
const dirs = [
  ...(env.PATH || '').split(delimiter),
  join(home, '.local/bin'),
  join(home, '.npm-global/bin'),
  join(home, '.bun/bin'),
  join(env.APPDATA || home, 'npm'),
  join(home, '.hermes/hermes-agent/venv/bin'),
].filter((p) => isAbsolute(p));
export const catalog = {
  'claude-code': {
    names: ['claude'],
    pkg: '@anthropic-ai/claude-code',
    file: join(profile('CLAUDE_CONFIG_DIR', '.claude'), 'settings.json'),
  },
  'gemini-cli': {
    names: ['gemini'],
    pkg: '@google/gemini-cli',
    file: join(home, '.gemini/settings.json'),
  },
  cursor: { names: ['cursor', 'cursor-agent'], app: 'Cursor', file: join(home, '.cursor/hooks.json') },
  antigravity: {
    names: ['antigravity', 'agy'],
    app: 'Antigravity',
    file: join(home, '.gemini/config/hooks.json'),
  },
  codex: {
    names: ['codex'],
    pkg: '@openai/codex',
    file: join(profile('CODEX_HOME', '.codex'), 'hooks.json'),
  },
  hermes: { names: ['hermes'] },
};
function metadata(path) {
  try {
    const s = statSync(path);
    if (s.isFile() && s.size < 512000) return readFileSync(path, 'utf8');
  } catch {}
  return '';
}
const version = (s) => (typeof s === 'string' && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(s) ? s : null);
function installedVersion(id, exe) {
  if (id === 'hermes') {
    const stamp = metadata(join(home, '.hermes/hermes-agent/install-stamp.json'));
    if (stamp) return version(JSON.parse(stamp).baseVersion);
    const text = metadata(join(home, '.hermes/hermes-agent/pyproject.toml'));
    return version(text.match(/^name\s*=\s*"hermes-agent"\s*\r?\nversion\s*=\s*"([\d.]+)"/m)?.[1]);
  }
  const dest = realpathSync(exe);
  if (id === 'codex' || id === 'claude-code') {
    const v = version(
      dest.replaceAll('\\', '/').match(/\/(?:releases|versions)\/(\d+\.\d+\.\d+)(?:[-/]|$)/)?.[1],
    );
    if (v) return v;
  }
  const { pkg, app } = catalog[id];
  for (const base of new Set([dirname(dest), dirname(exe)])) {
    const locations = app
      ? ['resources/app', '../resources/app']
      : ['..', '../..', 'node_modules/' + pkg, '../lib/node_modules/' + pkg];
    for (const dir of locations) {
      try {
        const json = JSON.parse(metadata(join(base, dir, 'package.json')));
        if ((app || json.name === pkg) && version(json.version)) return json.version;
      } catch {}
    }
  }
  return null;
}
export function detect(id) {
  const { names, app } = catalog[id];
  const candidates = dirs.flatMap((p) =>
    names.flatMap((n) =>
      (process.platform === 'win32' ? ['.exe', '.cmd', '.bat'] : ['']).map((ext) => join(p, n + ext)),
    ),
  );
  if (app)
    candidates.push(
      join(programs, app, app + '.exe'),
      join(env.ProgramFiles || programs, app, app + '.exe'),
      join('/usr/share', names[0], names[0]),
    );
  for (const path of candidates) {
    try {
      const info = statSync(path);
      if (!info.isFile() || (process.platform !== 'win32' && !(info.mode & 0o111))) continue;
      const version = installedVersion(id, path);
      const unsupported = id === 'hermes' || (id === 'codex' && version !== '0.180.0');
      return {
        id,
        version,
        state: unsupported ? 'unsupported' : 'detected',
        scope: 'none',
        lastEvent: null,
      };
    } catch {}
  }
  return { id, version: null, state: 'missing', scope: 'none', lastEvent: null };
}
