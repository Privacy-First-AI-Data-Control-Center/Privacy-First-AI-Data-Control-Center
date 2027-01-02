// Run only with a private D-Bus and a disposable development backend.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {run,store} from './desktop.mjs';
import {heartbeat} from '../windows/pair.mjs';
if(process.env.PFAI_PRIVATE_TEST!=='yes')throw Error('Use the isolated test runner');
const api='http://127.0.0.1:3000/api/v1';
const name='desk'+randomBytes(6).toString('hex');
const password=randomBytes(20).toString('hex')+'!B7';
let token;
async function post(path,body){
 const res=await fetch(api+path,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});
 if(!res.ok)throw Error(path+' '+res.status);
 return path.endsWith('/revoke')?res.text():res.json();
}
assert.equal(store.read(),null);
await post('/auth/register',{email:name+'@example.test',username:name,password,displayName:'Ubuntu Preview'});
token=(await post('/auth/login',{userId:name+'@example.test',password})).accessToken;
const workspace=(await post('/workspace',{name})).id;
const base=`/workspaces/${workspace}/devices`;
const device=(await post(base+'/enroll',{deviceName:'Ubuntu Test',platform:'linux',hostName:'demo',osVersion:'Ubuntu'})).device.id;
const code=(await post(`${base}/${device}/enrollment-code`,{})).enrollmentToken;
let asks=0,connected=0;
const ui={async setup(){asks++;return [api,code]},async status(p,port){
 assert.equal(p.deviceId,String(device));assert.equal(p.workspaceId,workspace);assert.match(p.installationId,/^linux-/);
 const url=`http://127.0.0.1:${port}`;
 assert.equal((await fetch(url+'/health')).status,200);
 assert.notEqual((await fetch(url+'/events')).status,200);
 const headers={'x-webhook-token':p.webhook};
 assert.equal((await fetch(url+'/events',{headers})).status,200);
 assert.equal((await (await fetch(url+'/policies/sync',{headers,method:'POST'})).json()).ok,true);
 connected++;
}};
await run(ui,0);await run(ui,0);assert.equal(asks,1);assert.equal(connected,2);
const profile=store.read();await post(`${base}/${device}/revoke`,{});await assert.rejects(heartbeat(profile));
store.clear();assert.equal(store.read(),null);
console.log('PASS: Linux pairing, Secret Service persistence, restart, authenticated queue, policy sync, heartbeat, revocation, forget');
