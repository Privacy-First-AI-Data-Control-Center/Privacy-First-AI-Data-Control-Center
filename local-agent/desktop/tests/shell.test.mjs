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
async function shell() {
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
    isVisible() { return this.visible; }
    isMinimized() { return false; }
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
    ipcMain: Object.assign(new EventEmitter(), { handle(name, handler) { this[name] = handler; } }),
    dialog: {},
    clipboard: { writeText(text) { this.text = text; } },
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
  return { exe, child, win, app, tray, electron };
}
test('tray hides on close, activates on second launch, quits worker; context isolated', async () => {
  const { exe, child, win, app, tray } = await shell();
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

test('vault IPC requires the visible local main frame and a fresh native decision per sensitive call', async () => {
  const { win, electron, child } = await shell();
  const invoke = electron.ipcMain.vault;
  assert.equal(typeof invoke, 'function');
  const sender = win.webContents;
  sender.mainFrame = { url: new URL('../index.html', import.meta.url).href };
  const event = { sender, senderFrame: sender.mainFrame };
  const calls = [], prompts = [], views = [];
  let response = 0;
  electron.dialog.showMessageBox = async (_, options) => { prompts.push(options); return { response }; };
  sender.send = (_, view) => views.push(view);
  child.send = ({ action, data }) => {
    if (action !== 'vault') return setImmediate(() => child.emit('message', { tools: [] }));
    calls.push(data.op);
    const vault = data.op === 'copy' ? { token: 'reference' } : data.op === 'restore' ? { text: 'synthetic' } : { ok: true };
    setImmediate(() => child.emit('message', { vault }));
  };
  const id = '123456abcdef';
  const call = (op, service) => invoke(event, { op, id, service, text: 'private-input' });
  await invoke({ ...event, sender: {} }, { op: 'list' });
  await invoke({ ...event, senderFrame: {} }, { op: 'list' });
  win.hide();
  await call('list');
  win.show();
  await call('request', 'other');
  assert.deepEqual(calls, []);
  assert.equal(prompts.length, 0);
  await call('remove');
  assert.deepEqual(calls, []);
  response = 1;
  for (const op of ['remove', 'revoke', 'request', 'request']) await call(op, 'github-profile');
  await call('request', 'openai-models');
  const restoring = call('restore');
  electron.ipcMain.emit('action', event, 'refresh');
  assert.equal((await restoring).text, 'synthetic');
  await settle();
  assert.equal(prompts.length, 7);
  assert.ok(prompts.every(p => p.cancelId === 0 && p.defaultId === 0));
  assert.doesNotMatch(JSON.stringify([prompts, views]), /private-input|synthetic/);
  assert.match(JSON.stringify(prompts), /api.github.com\/user/);
  assert.match(JSON.stringify(prompts), /api.openai.com\/v1\/models/);
  assert.equal((await call('copy')).token, undefined);
  assert.equal(electron.clipboard.text, 'reference');
  assert.deepEqual(calls, ['remove', 'revoke', 'request', 'request', 'request', 'restore', 'copy']);
});

test('vault page uses memory-only storage; hide invalidates pending approval', async () => {
  const { win, electron, child } = await shell();
  const { partition, spellcheck } = win.options.webPreferences;
  assert.ok(partition && !partition.startsWith('persist:'));
  assert.equal(spellcheck, false);
  const sender = win.webContents;
  sender.mainFrame = { url: new URL('../index.html', import.meta.url).href };
  let prompted = false;
  electron.dialog.showMessageBox = async () => {
    prompted = true;
    win.emit('hide');
    return { response: 1 };
  };
  const result = await electron.ipcMain.vault({ sender, senderFrame: sender.mainFrame }, {
    op: 'restore', text: 'masked',
  });
  assert.ok(prompted && result.cancelled);
  assert.equal(child.action, 'boot');
});

test('rule changes require a visible local frame and native confirmation before reaching the worker',async()=>{
 const {win,electron,child}=await shell();
 const sender=win.webContents;sender.mainFrame={url:new URL('../index.html',import.meta.url).href};
 const event={sender,senderFrame:sender.mainFrame};const calls=[];
 const invoke=electron.ipcMain.rules;assert.equal(typeof invoke,'function');
 child.send=({action,data})=>{calls.push(action);setImmediate(()=>child.emit('message',{rules:{revision:1,folders:[],commands:[]}}));};
 const save={op:'save',rules:{revision:0,folders:[],commands:['find']}};
 let response=0;
 electron.dialog.showMessageBox=async(_,opts)=>{assert.equal(opts.defaultId,0);return {response};};
 await invoke(event,save);response=1;await invoke({...event,senderFrame:{}},save);
 win.hide();await invoke(event,save);win.show();assert.deepEqual(calls,[]);
 const result=await invoke(event,save);assert.equal(result.revision,1);assert.deepEqual(calls,['rules']);
 electron.dialog.showOpenDialog=async(_,opts)=>{assert.ok(opts.properties.includes('openDirectory'));return {filePaths:['/qa/Example']};};
 assert.equal((await invoke(event,{op:'choose'})).folders[0],'/qa/Example');
 let sent;child.send=({data})=>{sent=data;setImmediate(()=>child.emit('message',{rules:{project:'/qa/Example'}}));};
 response=0;await invoke(event,{op:'project',folder:'/forged'});assert.equal(sent,undefined);
 response=1;await invoke(event,{op:'project',folder:'/forged'});assert.equal(sent.folder,'/qa/Example');
 await invoke(event,{op:'clearProject',folder:'/forged'});assert.equal(sent.folder,null);
 sent=undefined;response=0;await invoke(event,{op:'computer'});assert.equal(sent,undefined);
 response=1;await invoke({...event,senderFrame:{}},{op:'computer'});assert.equal(sent,undefined);
 await invoke(event,{op:'computer',folder:'/forged',restore:true});
 assert.deepEqual(JSON.parse(JSON.stringify(sent??null)),{op:'computer',confirm:true});

});

test('tray shows pending policy and sends a floor constrained device selection to worker',async()=>{
  const {tray,child,win,electron}=await shell();
  const actions=[];
  child.send=({action,data})=>{
    actions.push([action,data]);
    setImmediate(()=>child.emit('message',{connection:'Online',tools:[],port:1,acknowledged:false,
      protection:{mode:'moderate',minimum:'moderate'}}));
  };
  const sender=win.webContents;
  sender.mainFrame={url:new URL('../index.html',import.meta.url).href};
  electron.ipcMain.emit('action',{sender,senderFrame:sender.mainFrame},'refresh');
  await settle();await settle();
  const entry=tray.menu.find(item=>item.submenu);
  assert.match(entry?.label??'',/Pending · Moderate/);
  assert.equal(entry.submenu.find(item=>item.label==='Normal').enabled,false);
  entry.submenu.find(item=>item.label==='Strict').click();
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(actions.at(-1))),['protection',{mode:'strict',minutes:null,tool:null}]);
});
