import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { Controller } from './core.mjs';
import platform from './platform.cjs';

process.umask(0o077);
const dir =
  process.platform === 'win32'
    ? join(process.env.LOCALAPPDATA, 'PrivacyFirstAgent', 'state')
    : join(homedir(), '.local', 'share', 'privacy-first-agent');
mkdirSync(dir, { recursive: true, mode: 0o700 });
process.env.PFAI_STATE_DIR = dir;
const http = globalThis.fetch;
globalThis.fetch = (url, options) => http(url, { ...options, redirect: 'error' });
const tools = await import('../connected/tools.mjs');
const store = platform.openStore(dir);
let app;
let projectControl;
if(process.platform==='linux' && process.env.PFAI_AGY_PROJECT && process.env.PFAI_AGY_SELECTIVE==='1'){
  try{
    const {serveProjects}=await import('./project-control.mjs');
    projectControl=await serveProjects(dir,()=>app?.server?.localReadScope);
  }catch{/* Owner CLI unavailable. Do not stop enforcement or authorize reads. */}
}
async function handle({ action, data }) {
  if (!app && action === 'disconnect') {
    await tools.disconnect();
    store.clear();
    return { error: '' };
  }
  if (!app) {
    const { origin } = JSON.parse(
      readFileSync(new URL('./release-config.json', import.meta.url), 'utf8'),
    );
    app = new Controller({ origin, store, dir, tools });
  }
  if (action === 'browser') return { link: app.pairing.link() };
  const {owned,plan,commit} = await import('../connected/config.mjs');
  const id = 'antigravity';
  const state = () => {
    try { return !owned(id) ? 'off' : plan(id).healthy ? 'on' : 'conflict'; }
    catch { return 'conflict'; }
  };
  const pilot = process.platform === 'linux' && !!process.env.PFAI_AGY_PROJECT && process.env.PFAI_AGY_SELECTIVE === '1';
  let result;
  if (['hookOn','hookOff','workMode','strictMode'].includes(action)) {
    try {
      if (action === 'hookOff' && state() === 'on') commit([plan(id,true)]);
      else if (action === 'hookOn' && state() === 'off' && app.server && app.view.port && app.profile)
        await tools.configure([id], {port:app.view.port,webhook:app.profile.webhook});
      else if (pilot && app.server && !app.view.protection && (action === 'workMode' || action === 'strictMode'))
        process.env.PFAI_WORK_DISCOVERY = action === 'workMode' ? '1' : '0';
      else throw Error();
      app.view.preview = null;
      app.selection = null;
      result = await app.act('refresh');
      result.message = action.startsWith('hook') ? 'Hook setting saved. Restart AGY to apply.' : 'Project mode updated for this session.';
    } catch { result = {...app.view, message:'', error:'Could not verify the hook change. Check configuration and refresh.'}; }
  } else result = await app.act(action, data);
  return {...result,lastAgyCheck:app.server?.lastAgyCheck,localControls:process.platform==='linux'&&!!app.server&&(!!result.protection||pilot),hookState:state(),workMode:pilot && !result.protection ? (process.env.PFAI_WORK_DISCOVERY === '1' ? 'work':'strict') : null};
}
let queue = Promise.resolve();
process.on('message', (request) => {
  queue = queue
    .then(async () => {
      if (request.action === 'rules') {
        try {
          if (process.platform !== 'linux' || !app?.server) throw Error();
          const {rulePanel} = await import('../dist/policy/local-controls.js');
          const {op,rules,folder} = request.data;
          const scope=app.server.localReadScope;
          const panel=() => ({
            project:scope?.computer?(scope.ready&&scope.moderate?'Computer reads · Moderate':'Computer reads · paused'):scope?.folder??null,
            computer:!!scope?.computer, canComputer:!!scope?.ready && !!scope.moderate,
            canSelect:!!scope?.ready,
          });
          if(op==='computer' && request.data.confirm===true && scope?.ready && scope.moderate){
            scope.allowComputer(false);
            return {rules:panel()};
          }
          if (op === 'project' && scope && (folder===null || (typeof folder==='string' && app.view.protection))) {
            scope.select(folder);
            return {rules:panel()};
          }
          if (op === 'list') return {rules:{...rulePanel(dir),...panel()}};
          if (op === 'save' && rules) return {rules:{...rulePanel(dir,rules),...panel()}};
        } catch { /* Never expose local paths or parser errors in status or logs. */ }
        return {rules:{failed:true}};
      }
      if (request.action !== 'vault') return handle(request);
      try {
        return { vault: app ? await app.vault(request.data) : { off: true } };
      } catch {
        return { vault: { failed: true } };
      }
    })
    .catch(() => ({
      connection: 'Stopped',
      tools: [],
      error: 'Check the release configuration, OS keyring and hook permissions. Retry Repair.',
    }))
    .then((reply) => {
      if (process.connected) process.send(reply);
    });
});
process.once('disconnect', async () => {
  projectControl?.close();
  setTimeout(() => process.exit(1), 5000).unref();
  await queue;
  await app?.stop();
  process.exit(0);
});
