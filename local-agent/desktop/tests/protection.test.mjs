import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
import {Controller} from '../core.mjs';

const tools=mode=>Object.fromEntries(['antigravity','claude-code','cursor','gemini-cli','codex'].map(t=>[t,mode]));
const protection={revision:1,mode:'moderate',minimum:'moderate',tools:tools('moderate'),floors:tools('moderate'),nextExpiry:null};
test('desktop posts only device preferences, syncs immediately and waits for matching acknowledgement', async t=>{
  const app=new Controller({origin:'https://fixture.invalid',tools:{discover:async()=>[]}});
  app.server={};
  app.profile={base:app.pairing.base,deviceId:'42',workspaceId:7};
  const version='v1-1234567890abcdef';
  const calls=[];
  let ack=false,revision=1;
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    const path=new URL(url).pathname;
    if(path==='/api/v1/agent/heartbeat')return Response.json({acknowledged:true});
    if(path==='/api/v1/agent/presence')return Response.json({ok:true,acknowledged:ack,desiredVersion:version});
    assert.equal(path,'/api/v1/agent/protection');
    calls.push(JSON.parse(init.body));
    return Response.json({revision:++revision});
  });
  const sync=[];
  app.local=async (url,method)=>{
    if(url==='/health')return {queue:{pendingCount:0,failedCount:0}};
    sync.push([url,method]);
    return {version,sync:'applied',lastSyncedAt:new Date().toISOString(),protection:{...protection,revision}};
  };
  await app.act('tick');
  assert.equal(app.view.acknowledged,false);
  for(const bad of [{mode:'off'},{mode:'normal'},{mode:'strict',deviceId:'43'},{mode:'strict',minutes:-1}]){
    await app.act('protection',{tool:null,minutes:null,...bad});
    assert.equal(calls.length,0);
  }
  await app.act('protection',{mode:'strict',tool:'antigravity',minutes:15});
  assert.deepEqual(calls,[{revision:1,mode:'strict',tool:'antigravity',minutes:15}]);
  assert.deepEqual(sync.at(-1),['/policies/sync','POST']);
  assert.equal(app.view.acknowledged,false);
  ack=true;
  await app.act('tick');
  assert.equal(app.view.acknowledged,true);
  assert.equal(app.view.protection.revision,2);
  app.heartbeat=async()=>{throw Error()};
  await app.act('tick');
  assert.equal(app.view.acknowledged,false);
});
test('settings show actual modes, enforce floors and send temporary tool changes via IPC', t=>{
  const source=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
  const {window}=new JSDOM(source('index.html'),{runScripts:'outside-only'});
  t.after(()=>window.close());
  let update;
  const actions=[];
  window.agent={send:(...args)=>actions.push(args),listen:fn=>update=fn};
  window.eval(source('ui.js'));
  const el=id=>window.document.getElementById(id);
  const live={connection:'Online',workspace:7,device:'42',port:1,tools:[],protection,acknowledged:false};
  update(live);
  assert.ok(el('mode-status'));
  assert.match(el('mode-status').textContent,/Pending/);
  update({...live,acknowledged:true});
  assert.match(el('mode-status').textContent,/Active · Moderate/);
  assert.equal(el('mode-choice').querySelector('[value="normal"]').disabled,true);
  el('mode-tool').value='antigravity';
  el('mode-tool').dispatchEvent(new window.Event('change'));
  el('mode-choice').value='strict';
  el('mode-duration').value='15';
  el('protection').click();
  assert.deepEqual(JSON.parse(JSON.stringify(actions)),[['protection',{tool:'antigravity',mode:'strict',minutes:15}]]);
  update({...live,protection:null});
  assert.equal(el('protection').disabled,true);
});
