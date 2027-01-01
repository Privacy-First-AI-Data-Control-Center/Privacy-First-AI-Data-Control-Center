const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, shell, dialog, clipboard } = require('electron');
const { fork } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { join } = require('node:path');
const { login } = require('./platform.cjs');
const title = 'Privacy First Agent';
app.setName(title);
const background = process.argv.includes('--background');
const cleanup = process.argv.includes('--disconnect');
const maintenance = cleanup || process.argv.includes('--quit');
let win,
  tray,
  worker,
  startup,
  timer,
  quitting = false,
  busy = false;
let view = { connection: 'Starting', tools: [] };
function show() {
  win?.show();
  win?.focus();
}
function render() {
  if (!win || win.isDestroyed()) return;
  let login = false;
  try {
    login = startup.get();
  } catch {
    view.error = 'Check launch-at-login permissions.';
  }
  win.webContents.send('view', { ...view, busy, login });
  const status = `${title} · ${view.connection}`;
  tray.setToolTip(status);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: status, enabled: false },
      { label: 'Open agent', click: show },
      { label: 'Sync now', enabled: !!view.port && !busy, click: () => run('refresh') },
      { type: 'separator' },
      { label: 'Quit and stop listener…', click: () => run('quit') },
    ]),
  );
}
function launch() {
  const execPath = join(__dirname, '..', 'bin', process.platform === 'win32' ? 'node.exe' : 'node');
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;
  const child = fork(join(__dirname, 'worker.mjs'), [], {
    execPath,
    execArgv: [],
    env,
    cwd: __dirname,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  worker = child;
  const failed = () => {
    if (worker !== child) return;
    worker = null;
    if (!quitting) {
      view = {
        connection: 'Stopped',
        tools: [],
        error: 'Agent stopped. Click Repair or reinstall the full package.',
      };
      render();
    }
  };
  child.once('error', failed);
  child.once('exit', failed);
}
function call(action, data) {
  const child = worker;
  return new Promise((resolve, reject) => {
    const fail = () => {
      clear();
      reject(Error('Worker unavailable'));
    };
    const done = (result) => {
      // A tick and a vault operation can overlap. Never deliver a vault result to render().
      if (Object.hasOwn(result, 'vault') !== (action === 'vault')) return;
      clear();
      resolve(action === 'vault' ? result.vault : result);
    };
    function clear() {
      child.off('exit', fail);
      child.off('error', fail);
      child.off('message', done);
    }
    child.once('exit', fail);
    child.once('error', fail);
    child.on('message', done);
    child.send({ action, data }, (err) => {
      if (err) fail();
    });
  });
}
const localPage = pathToFileURL(join(__dirname, 'index.html')).href;
let vaultBusy = false;
let visibilityEpoch = 0;
async function manageVault(event, input) {
  const failed = { failed: true };
  const epoch = visibilityEpoch;
  const child = worker;
  const trusted = () => !quitting && child?.connected && worker === child && !win.isDestroyed() &&
    win.isVisible() && !win.isMinimized() && epoch === visibilityEpoch &&
    event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame &&
    event.senderFrame?.url === localPage;
  if (vaultBusy) return failed;
  vaultBusy = true;
  try {
    if (!trusted()) return failed;
    const { op, id, service, value, text } = input;
    const command = { op };
    if (['copy', 'request', 'revoke', 'remove'].includes(op)) {
      if (typeof id !== 'string' || !/^[a-f0-9]{12}$/.test(id)) return failed;
      command.id = id;
    }
    let message, detail;
    switch (op) {
      case 'list':
      case 'copy':
        break;
      case 'put':
        if (typeof value !== 'string' || !value.trim() || value.length > 8192) return failed;
        command.value = value;
        break;
      case 'restore':
        if (typeof text !== 'string' || !text || text.length > 100000) return failed;
        command.text = text;
        message = 'Reveal personal document values on this computer?';
        detail = 'The local viewer will display restored text for up to 30 seconds.';
        break;
      case 'request': {
        if (!['github-profile', 'openai-models'].includes(service)) return failed;
        command.service = service;
        const url = service === 'github-profile'
          ? 'https://api.github.com/user' : 'https://api.openai.com/v1/models';
        message = `Use secret ${id} once?`;
        detail = `Send the secret as a credential for GET ${url}. Only the HTTP status is shown.`;
        break;
      }
      case 'revoke':
      case 'remove':
        message = `${op === 'remove' ? 'Permanently delete' : 'Revoke'} local reference ${id}?`;
        detail = 'This does not revoke a credential at its provider.';
        break;
      default:
        return failed;
    }
    if (message) {
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning', buttons: ['Cancel', 'Confirm'], cancelId: 0, defaultId: 0, message, detail,
      });
      if (response !== 1 || !trusted()) return { cancelled: true };
    }
    const result = await call('vault', command);
    if (!trusted()) return failed;
    if (op === 'copy' && typeof result.token === 'string') {
      clipboard.writeText(result.token);
      return { ok: true };
    }
    return result;
  } catch {
    return failed;
  } finally {
    vaultBusy = false;
  }
}
function exit(code = 0) {
  if (quitting) return;
  quitting = true;
  clearTimeout(timer);
  if (!worker?.connected) return app.exit(code);
  const child = worker;
  child.once('exit', (status) => app.exit(status === 0 ? code : 1));
  child.disconnect();
  setTimeout(() => {
    child.kill();
    app.exit(1);
  }, 8000).unref();
}
async function confirm(disconnect) {
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['Cancel', disconnect ? 'Disconnect' : 'Quit'],
    cancelId: 0,
    defaultId: 0,
    message: disconnect ? 'Disconnect this computer?' : 'Stop the agent?',
    detail: disconnect
      ? 'Remove app-owned hooks, launch at login and local credentials. Unsent events will not transfer. Encrypted queue files stay local. Revoke the device on the dashboard separately.'
      : 'The listener and sync will stop. Configured tools may refuse actions. To keep running, close the window instead.',
  });
  return response === 1;
}
async function run(action, data) {
  if (quitting) return;
  if (action === 'quit') {
    if (await confirm(false)) exit();
    return;
  }
  if (busy) return;
  busy = true;
  clearTimeout(timer);
  if (action !== 'tick') render();
  try {
    if (action === 'login') {
      startup.set(data === true);
      return;
    }
    if (action === 'disconnect' && !(await confirm(true))) return;
    if (!worker) launch();
    const result = await call(action, data);
    if (action === 'browser') {
      if (
        !result.link?.startsWith(view.origin + '/pair#') ||
        !/^([a-f0-9]{64})$/.test(result.link.split('#')[1])
      )
        throw Error();
      await shell.openExternal(result.link);
      return;
    }
    view = result;
    if (action === 'disconnect' && !view.error) startup.set(false);
  } catch {
    view.error = 'Operation failed. Check permissions and try Repair.';
  } finally {
    busy = false;
    if (!quitting) {
      render();
      if (view.pairing || view.port)
        timer = setTimeout(() => run('tick'), view.pairing ? 3000 : 30000);
    }
  }
}
function icon() {
  const pixels = Buffer.alloc(32 * 32 * 4);
  for (let y = 0; y < 32; y++)
    for (let x = 0; x < 32; x++) {
      const edge = Math.abs(x - 15.5);
      if (edge < 13 && y >= 3 + edge / 4 && y < 30 - (edge * edge) / 16) {
        const tick = Math.abs(y - (x < 14 ? x + 4 : 32 - x)) < 2 && x > 7 && x < 24;
        pixels.writeUInt32LE(tick ? 0xffffffff : 0xff00796b, (32 * y + x) * 4);
      }
    }
  return nativeImage.createFromBitmap(pixels, { width: 32, height: 32 });
}
async function ready() {
  startup = login(
    process.platform,
    app,
    process.execPath,
    process.env.XDG_CONFIG_HOME || app.getPath('appData'),
  );
  if (maintenance) {
    try {
      if (cleanup) {
        launch();
        const result = await call('disconnect');
        if (result.error) return exit(1);
        startup.set(false);
      }
      return exit();
    } catch {
      return exit(1);
    }
  }
  win = new BrowserWindow({
    title,
    width: 800,
    height: 820,
    minWidth: 520,
    minHeight: 520,
    show: false,
    backgroundColor: '#f3f7f6',
    webPreferences: {
      partition: 'local-agent',
      spellcheck: false,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      devTools: false,
      preload: join(__dirname, 'preload.cjs'),
    },
  });
  win.setMenu(null);
  ipcMain.handle('vault', manageVault);
  for (const name of ['hide', 'minimize']) win.on(name, () => {
    visibilityEpoch++;
    win.webContents.send('vault-clear');
  });
  win.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      win.hide();
    }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  tray = new Tray(icon());
  tray.on('click', show);
  ipcMain.on('action', (event, action, data) => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return;
    if (
      [
        'connect',
        'manual',
        'browser',
        'cancel',
        'repair',
        'disconnect',
        'refresh',
        'preview',
        'configure',
        'test',
        'login',
        'quit',
      ].includes(action)
    )
      run(action, data);
  });
  win.webContents.on('did-finish-load', render);
  await win.loadFile(join(__dirname, 'index.html'));
  if (!background) show();
  await run('boot');
}
app.on('before-quit', (e) => {
  e.preventDefault();
  exit();
});
app.on('second-instance', (_event, _argv, _cwd, flags) => {
  if (flags?.maintenance) exit();
  else if (!flags?.background) show();
});
// Maintenance waits for the running agent to finish closing before cleanup.
async function acquire() {
  for (let i = 0; i < 60; i++) {
    if (app.requestSingleInstanceLock({ maintenance, background })) {
      await app.whenReady();
      return ready();
    }
    if (!maintenance) return app.exit(0);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  app.exit(1);
}
acquire().catch(() => exit(1));
