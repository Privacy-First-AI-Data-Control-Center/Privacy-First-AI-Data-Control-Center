// Only run against the disposable local stack. No credentials logged.
import { randomBytes, createHash, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
const stack = process.argv.includes('--stack');
const api = stack
  ? 'http://127.0.0.1:8080/api/v1'
  : 'http://127.0.0.1:3309/api/v1';
const post = async (path, body, auth, status, method) => {
  const res = await fetch(api + path, {
    method: method ?? (body ? 'POST' : 'GET'),
    redirect: 'error',
    headers: {
      'content-type': 'application/json',
      ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (status ? ![status].flat().includes(res.status) : !res.ok)
    throw Error(
      path.split('/').slice(0, 3).join('/') +
        ' unexpected status ' +
        res.status,
    );
  return res.headers.get('content-type')?.includes('json')
    ? res.json()
    : res.text();
};
const hex = () => randomBytes(32).toString('hex');
async function account() {
  const username = 'user' + hex().slice(0, 10),
    password = 'Ab2!' + hex().slice(0, 16);
  await post('/auth/register', {
    email: username + '@example.test',
    username,
    password,
    displayName: 'Synthetic',
  });
  const jwt = (await post('/auth/login', { userId: username, password }))
    .accessToken;
  const ws = (await post('/workspace', { name: username }, jwt)).id;
  return { jwt, ws };
}
// This harness deliberately talks to a disposable workspace and never invokes a real AI client.
import {spawn} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,existsSync,readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
const bundle=resolve(process.argv[2]);
assert.equal(JSON.parse(readFileSync(join(bundle,'desktop/package.json'))).version,'1.3.1');
const {jwt,ws}=await account(),root=`/workspaces/${ws}`;
const {device}=await post(root+'/devices/enroll',{deviceName:'AGY pilot QA',platform:'linux',osVersion:'Ubuntu',hostName:'fixture'},jwt);
const {enrollmentToken}=await post(`${root}/devices/${device.id}/enrollment-code`,{},jwt);
const registration=await post('/agent/enrollments/complete',{enrollmentToken,installationId:randomUUID(),agentVersion:'1.3.1'});
const home=mkdtempSync(join(tmpdir(),'agy-check-'));
const project=join(home,'workspace'),state=join(home,'state');
const webhook=hex(),keys=new Map();
const store={name:'synthetic',getSecret:(_,k)=>keys.get(k)??null,setSecret:(_,k,v)=>{keys.set(k,v);return true;}};
let server,broker;
try{
  process.env.HOME=home;
  process.env.PFAI_STATE_DIR=state;
  process.env.PFAI_AGY_PROJECT=project;
  mkdirSync(project,{mode:0o700});mkdirSync(state,{mode:0o700});
  writeFileSync(join(project,'public.txt'),'The test color is teal.');
  writeFileSync(join(project,'sensitive.txt'),'Contact: sample.user@example.com\nPhone: +1 202-555-0147\nPassword: TestOnly!Blue4821');
  writeFileSync(join(project,'.env'),'ONLY_A_SYNTHETIC_FIXTURE=1',{flag:'wx',mode:0o600});
  const config=await import(join(bundle,'connected/config.mjs'));
  const plan=config.plan('antigravity');assert.ok(plan.writes.length && plan.writes.every(([path])=>path.startsWith(home+'/')));
  config.commit([plan]);
  broker=await import(join(bundle,'connected/broker.mjs'));
  const {start}=await import(join(bundle,'windows/pair.mjs'));
  server=await start({...registration,base:api,webhook},state,store,0);
  const local=async url=>(await server.inject({method:'POST',url,headers:{'x-webhook-token':webhook}})).json();
  assert.equal((await local('/policies/sync')).sync,'applied');
  await broker.activate({port:server.server.address().port,webhook});
  const fixtures=[['public.txt'],['sensitive.txt'],['.env'],['email.txt','Contact: privacy-test@example.com'],['password.txt','Password: SyntheticTestOnly!98765'],['phone.txt','Phone: +1 202-555-0147'],['multi.txt','Name: John Smith\nEmail: synthetic@example.com\nPhone: +1 202-555-0147\nPassword: DummyPassword!123'],['safe.txt','Hello World. This is a normal programming test.'],['code.py','def add(a, b):\n    return a + b']];
  for(const [i,[file,Content]] of fixtures.entries()){
    const Path=join(project,file);
    const child=spawn(join(bundle,'bin/node'),[join(bundle,'connected/bridge.mjs'),state,'antigravity'],{cwd:project,env:{HOME:home,PATH:'/usr/bin:/bin'},stdio:['pipe','pipe','ignore'],timeout:8000});
    child.stdin.end(JSON.stringify({toolCall:{name:Content?'write_file':'read_file',id:randomUUID(),args:{Path,Content}}}));
    let response='';for await(const chunk of child.stdout)response+=chunk;
    const result=JSON.parse(response);
    assert.equal(result.decision,i===0||i>=7?'allow':'deny',`case ${i+1}`);
    if(result.decision==='deny')assert.equal(result.reason,'Denied by local privacy policy.');
    if(Content&&result.decision==='allow')writeFileSync(Path,Content,{flag:'wx'});
    if(Content)assert.equal(existsSync(Path),i>=7);
    console.log('case',i+1,result.decision);
  }
  await local('/sync');
  const list=await post(root+'/events',null,jwt);
  assert.equal(list.meta.total,9);
  assert.ok(!/SyntheticTestOnly|example.com|555-0147|TestOnly!|AGY-Privacy-Test|agy-check-/.test(JSON.stringify(list)));
  const rows=list.data.map(e=>Object.fromEntries(e.attributes.map(a=>[a.attributeKey,a.stringValue??a.numericValue])));
  for(const [reason,n] of Object.entries({SENSITIVE_WRITE_DENIED:4,SENSITIVE_CONTENT_DENIED:1,SENSITIVE_FILE_DENIED:1,NO_MATCH:3}))assert.equal(rows.filter(r=>r.reasonCode===reason).length,n,reason);
  for(const [scope,n] of Object.entries({file_content:2,tool_arguments:6,not_inspected:1}))assert.equal(rows.filter(r=>r.inspectionScope===scope).length,n,scope);
  assert.ok(rows.some(r=>r.reasonCode==='SENSITIVE_CONTENT_DENIED'&&r.modelCategories.includes('EMAIL')));
  console.log('PASS: packaged bridge, real ONNX, synthetic caller, 9 safe database events, 3 allows and 6 policy denials');
}finally{
  broker?.deactivate();await server?.close();rmSync(home,{recursive:true,force:true});
  await post(`${root}/devices/${device.id}/revoke`,{},jwt);
}