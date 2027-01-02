const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const {
  existsSync,
  readFileSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} = require('node:fs');
function atomic(path, text) {
  const tmp = path + '.' + randomUUID();
  try {
    writeFileSync(tmp, text, { flag: 'wx', mode: 0o600 });
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}
exports.login = (platform, app, exe, config) => {
  if (platform === 'win32') {
    const options = { path: exe, args: ['--background'] };
    return {
      get: () => app.getLoginItemSettings(options).openAtLogin,
      set: (openAtLogin) => app.setLoginItemSettings({ ...options, openAtLogin }),
    };
  }
  if (/[\r\n]/.test(exe)) throw Error('Invalid executable name');
  const dir = join(config, 'autostart'),
    file = join(dir, 'privacy-first-agent.desktop');
  const quoted = exe
    .replace(/["`$\\]/g, (c) => '\\' + c)
    .replaceAll('\\', '\\\\')
    .replaceAll('%', '%%');
  const entry = `[Desktop Entry]\nType=Application\nName=Privacy First Agent\nExec="${quoted}" --background\nX-PrivacyFirst-Owned=true\n`;
  return {
    get: () => existsSync(file) && readFileSync(file, 'utf8') === entry,
    set: (enabled) => {
      if (
        existsSync(file) &&
        !readFileSync(file, 'utf8').includes('\nX-PrivacyFirst-Owned=true\n')
      ) {
        if (enabled) throw Error('Autostart conflict');
        return;
      }
      if (!enabled) {
        rmSync(file, { force: true });
        return;
      }
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      atomic(file, entry);
    },
  };
};
const options = (input) => ({
  encoding: 'utf8',
  input,
  windowsHide: true,
  stdio: ['pipe', 'pipe', 'ignore'],
  timeout: 60000,
});
exports.openStore = (dir) => {
  if (process.platform === 'linux') {
    const helper = join(__dirname, '..', 'ubuntu', 'keyring.py');
    const secret = (action, slot, input = '') =>
      execFileSync('/usr/bin/python3', ['-I', helper, action, slot], options(input));
    return {
      name: 'Ubuntu Secret Service',
      read: () => JSON.parse(secret('read', 'pairing') || 'null'),
      save: (p) => secret('save', 'pairing', JSON.stringify(p)),
      clear() {
        if (secret('read', 'pairing')) secret('clear', 'pairing');
      },
      getSecret: (s, k) => secret('read', s + ':' + k) || null,
      setSecret(s, k, v) {
        secret('save', s + ':' + k, v);
        return true;
      },
    };
  }
  if (process.platform !== 'win32') throw Error('Unsupported platform');
  const shell = join(
    process.env.SystemRoot,
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
  function dpapi(operation, value) {
    const script = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security;
   $b=[Convert]::FromBase64String([Console]::In.ReadToEnd());
   [Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${operation}($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))`;
    const result = execFileSync(
      shell,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
      options(value),
    ).trim();
    if (!result) throw Error('DPAPI unavailable');
    return result;
  }
  const file = join(dir, 'device.dpapi');
  const key = (s, k) =>
    join(
      dir,
      createHash('sha256')
        .update(s + '\0' + k)
        .digest('hex') + '.key',
    );
  const load = (path) =>
    existsSync(path)
      ? Buffer.from(dpapi('Unprotect', readFileSync(path, 'utf8')), 'base64').toString()
      : null;
  const save = (path, data) => atomic(path, dpapi('Protect', Buffer.from(data).toString('base64')));
  return {
    name: 'Windows DPAPI',
    read: () => JSON.parse(load(file) || 'null'),
    save: (p) => save(file, JSON.stringify(p)),
    clear: () => rmSync(file, { force: true }),
    getSecret: (s, k) => load(key(s, k)),
    setSecret(s, k, v) {
      save(key(s, k), v);
      return true;
    },
  };
};
