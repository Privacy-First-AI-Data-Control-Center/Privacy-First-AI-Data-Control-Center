import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  cpSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
test(
  'bundled node child loads release config, boots, disconnects and exits over IPC',
  { skip: process.platform !== 'linux' || !existsSync('/usr/bin/gnome-keyring-daemon') },
  (t) => {
    const desktop = new URL('../', import.meta.url);
    assert.ok(existsSync(new URL('worker.mjs', desktop)), 'worker entry');
    const dir = mkdtempSync(join(tmpdir(), 'desk-worker-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    for (const name of ['desktop', 'connected', 'bin']) mkdirSync(join(dir, name));
    for (const f of ['worker.mjs', 'project-control.mjs', 'platform.cjs', 'core.mjs', 'package.json'])
      cpSync(new URL(f, desktop), join(dir, 'desktop', f));
    for (const f of ['desktop/node_modules', 'dist', 'windows', 'ubuntu', 'node_modules'])
      symlinkSync(new URL('../' + f, desktop), join(dir, f));
    symlinkSync(process.execPath, join(dir, 'bin/node'));

    cpSync(new URL('../../connected', import.meta.url), join(dir, 'connected'), {
      recursive: true,
    });
    mkdirSync(join(dir, '.codex'));
    writeFileSync(join(dir, '.codex/hooks.json'), '{"existing":true}');
    writeFileSync(join(dir, 'bin/codex'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: '@openai/codex', version: '0.180.0' }),
    );
    writeFileSync(
      join(dir, 'verify.cjs'),
      `
 const {fork}=require('node:child_process');const assert=require('node:assert/strict');
 const fs=require('node:fs');let init;
 const api=require('node:http').createServer(async(req,res)=>{
  let body='';for await(const chunk of req)body+=chunk;
  const send=v=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(v))};
  if(req.url.endsWith('/pairing/start')){
   init=JSON.parse(body);return send({reference:'b'.repeat(64),phrase:'ABCD-1234',expiresAt:new Date(Date.now()+60000).toISOString()});
  }
  if(req.url.endsWith('/pairing/redeem'))return send({status:'approved',installationId:init.installationId,workspaceId:7,deviceId:'23',agentCredential:'pfai_dev_'+'a'.repeat(64)});
  return send({acknowledged:true,ok:true});
 });
 let child;
 const invoke=(action,data)=>new Promise(resolve=>{child.once('message',resolve);child.send({action,data})});
 (async()=>{
 await new Promise(r=>api.listen(0,'127.0.0.1',r));
 const origin='http://127.0.0.1:'+api.address().port;
 fs.writeFileSync('desktop/release-config.json',JSON.stringify({origin}));
 child=fork('desktop/worker.mjs',[],{execPath:'./bin/node',silent:true});
 const view=await invoke('boot');assert.equal(view.origin,origin);assert.equal(view.connection,'Not connected');
 assert.equal((await invoke('connect')).pairing.phrase,'ABCD-1234');
 const live=await invoke('tick');assert.equal(live.connection,'Online');
 assert.equal(live.tools.find(t=>t.id==='codex').state,'detected');
 const initial=(await invoke('rules',{op:'list'})).rules;
 assert.equal(initial.revision,0);
 const dir=require('node:path').join(process.env.HOME,'Example');fs.mkdirSync(dir);
 const saved=(await invoke('rules',{op:'save',rules:{revision:0,folders:[dir],commands:['ls']}})).rules;
 assert.equal(saved.revision,1);assert.equal(saved.folders[0],dir);
 assert.deepEqual((await invoke('rules',{op:'list'})).rules.commands,['ls']);
 assert.equal(JSON.stringify(await invoke('refresh')).includes(dir),false);
 assert.match((await invoke('preview',['codex'])).preview,/codex/);
 const configured=await invoke('configure',['codex']);assert.equal(configured.tools.find(t=>t.id==='codex').state,'configured');
 assert.match(fs.readFileSync('.codex/hooks.json','utf8'),/bridge.mjs/);
 assert.equal((await invoke('repair')).connection,'Online');
 const end=await invoke('disconnect');assert.equal(end.error,'');assert.match(end.message,/Disconnected/);
 assert.equal(fs.readFileSync('.codex/hooks.json','utf8'),'{"existing":true}');
 assert.equal(fs.existsSync('.local/share/privacy-first-agent/hook-session.json'),false);
 api.close();child.disconnect();
 })().catch(e=>{console.error(e.stack.split('at ')[1]);process.exit(1)});`,
    );
    execFileSync(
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
  ./bin/node verify.cjs
 `,
      ],
      {
        cwd: dir,
        timeout: 30000,
        env: {
          HOME: dir,
          XDG_RUNTIME_DIR: dir,
          TMPDIR: dir,
          PATH: join(dir, 'bin') + ':/usr/bin:/bin',
        },
        stdio: 'pipe',
      },
    );
  },
);
