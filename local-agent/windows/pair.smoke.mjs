// Explicit standalone node:test harness; not a Vitest module.
import test from 'node:test';
import assert from 'node:assert/strict';
import {endpoint, pair, heartbeat, start} from './pair.mjs';
import {randomBytes} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const local='http://127.0.0.1:3000/api/v1';
test('only canonical HTTPS or loopback endpoints',()=>{
 for(const bad of ['http://example.org','https://u:p@x.test','https://x.test/?q=1','https://x.test/anything','file:///','https://x.test/#x']) assert.throws(()=>endpoint(bad));
 assert.equal(endpoint('https://demo.example.org/'),'https://demo.example.org/api/v1');
 assert.equal(endpoint(local),local);
});
test('reject malformed pairing input locally',async()=>{await assert.rejects(pair(local,'expired'),/code/)});
if(process.env.PFAI_LOCAL_SMOKE==='1') test('real disposable local API: one-use code, heartbeat, authenticated queue and revocation',async()=>{
 const tmp=mkdtempSync(join(tmpdir(),'pair-')); const id=randomBytes(6).toString('hex');
 let jwt; const post=async(path,body)=>{const res=await fetch(local+path,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json',...(jwt?{Authorization:'Bearer '+jwt}:{})},body:JSON.stringify(body)});if(!res.ok)throw Error(path+' '+res.status);return path.endsWith('/revoke')?res.text():res.json()};
 const username='demo'+id,password=randomBytes(20).toString('hex')+'!Ab9';
 await post('/auth/register',{email:username+'@example.test',username,password,displayName:'Installer Test'});
 jwt=(await post('/auth/login',{userId:username+'@example.test',password})).accessToken;
 const w=(await post('/workspace',{name:'Setup test '+id})).id;
 const base='/workspaces/'+w+'/devices';const d=(await post(base+'/enroll',{deviceName:'Test PC',platform:'windows',hostName:'demo',osVersion:'11'})).device.id;
 const code=(await post(`${base}/${d}/enrollment-code`,{})).enrollmentToken;
 const profile=await pair(local,code);assert.equal(profile.workspaceId,w);assert.equal(profile.deviceId,String(d));await assert.rejects(pair(local,code));await heartbeat(profile);
 const keys=new Map();const store={name:'test-only',getSecret:(_,k)=>keys.get(k)??null,setSecret:(_,k,v)=>{keys.set(k,v);return true}};
 try{for(let i=0;i<2;i++){const server=await start(profile,tmp,store,0);try{
 const url=`http://127.0.0.1:${server.server.address().port}`;
 assert.equal((await fetch(url+'/health')).status,200);assert.notEqual((await fetch(url+'/events')).status,200);
 const headers={'x-webhook-token':profile.webhook};assert.equal((await fetch(url+'/events',{headers})).status,200);
 assert.equal((await (await fetch(url+'/policies/sync',{headers,method:'POST'})).json()).ok,true);
 }finally{await server.close()}}
 await post(`${base}/${d}/revoke`,{});await assert.rejects(heartbeat(profile));
 }finally{rmSync(tmp,{recursive:true,force:true})}
});
