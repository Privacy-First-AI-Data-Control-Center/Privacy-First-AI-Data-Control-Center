import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const path = new URL('../platform.cjs', import.meta.url);
const platform = existsSync(path) ? require('../platform.cjs') : {};
test('autostart is opt-in, reversible, retains exact exe location', (t) => {
  assert.equal(typeof platform.login, 'function');
  const dir = mkdtempSync(join(tmpdir(), 'desk-login-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const entry = join(dir, 'autostart', 'privacy-first-agent.desktop');
  const login = platform.login('linux', {}, '/opt/Privacy 100%/Agent', dir);
  assert.equal(login.get(), false);
  login.set(true);
  assert(login.get());
  assert.match(readFileSync(entry, 'utf8'), /Exec="\/opt\/Privacy 100%%\/Agent" --background/);
  login.set(false);
  assert(!existsSync(entry));
  let w;
  const windows = platform.login(
    'win32',
    { setLoginItemSettings: (s) => (w = s), getLoginItemSettings: () => w },
    'C:\\Program Files\\Agent.exe',
    dir,
  );
  windows.set(true);
  assert.equal(windows.get(), true);
  assert.deepEqual(w.args, ['--background']);
  windows.set(false);
  assert.equal(windows.get(), false);
});
test(
  'Secret Service legacy pairing and queue slot in disposable D-Bus',
  { skip: process.platform !== 'linux' || !existsSync('/usr/bin/gnome-keyring-daemon') },
  (t) => {
    assert.equal(typeof platform.openStore, 'function');
    const dir = mkdtempSync(join(tmpdir(), 'desk-key-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const result = execFileSync(
      'dbus-run-session',
      [
        '--',
        'sh',
        '-ec',
        `
  # Short, distinct Unix socket paths even inside deeply nested scratch homes.
  exec 9<"$HOME"
  export XDG_RUNTIME_DIR=/proc/$$/fd/9
  eval "$(printf 'synthetic' | /usr/bin/gnome-keyring-daemon --unlock --components=secrets)"
  node -e '
   const store=require("./platform.cjs").openStore(process.env.HOME);
   const assert=require("node:assert/strict");
   assert.equal(store.read(),null);store.save({deviceId:"23"});assert.equal(store.read().deviceId,"23");
   store.setSecret("test","queue","synthetic");assert.equal(store.getSecret("test","queue"),"synthetic");
   store.clear();store.clear();assert.equal(store.read(),null);
  '
 `,
      ],
      {
        cwd: new URL('../', import.meta.url),
        timeout: 15000,
        env: { HOME: dir, XDG_RUNTIME_DIR: dir, TMPDIR: dir, PATH: '/usr/bin:/bin' },
        stdio: 'ignore',
      },
    );
    assert.equal(result, null);
  },
);
