import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const main = new URL('../main.cjs', import.meta.url);
const load = createRequire(main);
const settle = () => new Promise((r) => setImmediate(r));
test('tray hides on close, activates on second launch, quits worker; context isolated', async () => {
  assert.ok(existsSync(main), 'Electron main');
  const app = Object.assign(new EventEmitter(), {
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    getPath: () => '/synthetic',
    exit: (code) => (app.result = code),
    setName() {},
  });
  const child = Object.assign(new EventEmitter(), {
    connected: true,
    disconnect() {
      this.connected = false;
      setImmediate(() => this.emit('exit', 0));
    },
    send({ action }) {
      this.action = action;
      setImmediate(() => this.emit('message', { connection: 'Not connected', tools: [] }));
    },
  });
  let win, tray, exe;
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      win = this;
      this.options = options;
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler() {},
        send() {},
      });
    }
    show() {
      this.visible = true;
    }
    hide() {
      this.visible = false;
    }
    focus() {}
    isDestroyed() {
      return false;
    }
    setMenu() {}
    loadFile() {
      this.webContents.emit('did-finish-load');
      return Promise.resolve();
    }
  }
  class Tray extends EventEmitter {
    constructor() {
      super();
      tray = this;
    }
    setContextMenu(v) {
      this.menu = v;
    }
    setToolTip(v) {
      this.title = v;
    }
  }
  const electron = {
    app,
    BrowserWindow,
    Tray,
    ipcMain: new EventEmitter(),
    Menu: { buildFromTemplate: (v) => v },
    nativeImage: { createFromBitmap: () => ({}) },
  };
  runInNewContext(readFileSync(main, 'utf8'), {
    __dirname: fileURLToPath(new URL('.', main)),
    Buffer,
    URL,
    process: { argv: [], execPath: '/app/Privacy', platform: 'linux', env: {} },
    setTimeout: (...args) => setTimeout(...args).unref(),
    clearTimeout,
    require: (id) =>
      id === 'electron'
        ? electron
        : id === 'node:child_process'
          ? {
              fork: (file, args, opts) => {
                exe = opts.execPath;
                return child;
              },
            }
          : load(id),
  });
  await settle();
  await settle();
  assert.match(exe, /bin\/node$/);
  assert.equal(child.action, 'boot');
  assert.ok(win.options.webPreferences.sandbox);
  assert.ok(win.options.webPreferences.contextIsolation);
  assert.equal(win.options.webPreferences.nodeIntegration, false);
  win.emit('close', { preventDefault() {} });
  assert.equal(win.visible, false);
  assert.ok(child.connected);
  assert.match(tray.title, /Not connected/);
  app.emit('second-instance', {}, [], null, {});
  assert.equal(win.visible, true);
  app.emit('before-quit', { preventDefault() {} });
  await settle();
  await settle();
  assert.equal(child.connected, false);
  assert.equal(app.result, 0);
});
