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
assert.equal(JSON.parse(readFileSync(join(bundle,'desktop/package.json'))).version,'1.5.0');
const {jwt,ws}=await account(),root=`/workspaces/${ws}`;
const {device}=await post(root+'/devices/enroll',{deviceName:'AGY pilot QA',platform:'linux',osVersion:'Ubuntu',hostName:'fixture'},jwt);
const {enrollmentToken}=await post(`${root}/devices/${device.id}/enrollment-code`,{},jwt);
const installationId=randomUUID();
const registration={...await post('/agent/enrollments/complete',{enrollmentToken,installationId,agentVersion:'1.5.0'}),installationId,workspaceId:ws};
const home=mkdtempSync(join(tmpdir(),'agy-check-'));
const project=join(home,'workspace'),state=join(home,'state');
const webhook=hex(),keys=new Map();
const store={name:'synthetic',getSecret:(_,k)=>keys.get(k)??null,setSecret:(_,k,v)=>{keys.set(k,v);return true;}};
let server,broker;
try{
  process.env.HOME=home;
  process.env.PFAI_STATE_DIR=state;
  process.env.PFAI_AGY_PROJECT=project;process.env.PFAI_AGY_SELECTIVE='1';process.env.PFAI_AGY_VAULT='1';
  mkdirSync(project,{mode:0o700});mkdirSync(state,{mode:0o700});
  writeFileSync(join(project,'public.txt'),'The test color is teal.');
  writeFileSync(join(project,'sensitive.txt'),'Contact: sample.user@example.com\nPhone: +1 202-555-0147\nPassword: TestOnly!Blue4821');
  writeFileSync(join(project,'.env'),'ONLY_A_SYNTHETIC_FIXTURE=1',{flag:'wx',mode:0o600});
  if(process.env.PFAI_ISOLATED_BUS==='yes'){
    assert.ok(process.env.DBUS_SESSION_BUS_ADDRESS);
    process.env.XDG_RUNTIME_DIR=home;
    const {execFileSync}=await import('node:child_process');
    const startup=execFileSync('/usr/bin/gnome-keyring-daemon',['--unlock','--components=secrets'],{
      input:'synthetic',stdio:['pipe','pipe','ignore'],timeout:5000,
      env:{HOME:home,TMPDIR:home,XDG_RUNTIME_DIR:home,PATH:'/usr/bin:/bin',DBUS_SESSION_BUS_ADDRESS:process.env.DBUS_SESSION_BUS_ADDRESS},
    }).toString();
    for(const line of startup.split('\n'))if(line.startsWith('GNOME_KEYRING_CONTROL='))process.env.GNOME_KEYRING_CONTROL=line.slice(line.indexOf('=')+1);
    const platform=await import(join(bundle,'desktop/platform.cjs'));
    Object.assign(store,platform.default.openStore(state));
    console.log('Using isolated Ubuntu Secret Service');
  }
  const config=await import(join(bundle,'connected/config.mjs'));
  const plan=config.plan('antigravity');assert.ok(plan.writes.length && plan.writes.every(([path])=>path.startsWith(home+'/')));
  config.commit([plan]);
  broker=await import(join(bundle,'connected/broker.mjs'));
  const {start}=await import(join(bundle,'windows/pair.mjs'));
  server=await start({...registration,base:api,webhook},state,store,0);
  const local=async url=>(await server.inject({method:'POST',url,headers:{'x-webhook-token':webhook}})).json();
  assert.equal((await local('/policies/sync')).sync,'applied');
  assert.ok(server.privateVault,'missing desktop vault');
  assert.equal(server.privateVault.use,undefined);
  await broker.activate({port:server.server.address().port,webhook});
  const fixtures=[['public.txt'],['sensitive.txt'],['.env'],['email.txt','Contact: privacy-test@example.com'],['password.txt','Password: SyntheticTestOnly!98765'],['phone.txt','Phone: +1 202-555-0147'],['multi.txt','Name: John Smith\nEmail: synthetic@example.com\nPhone: +1 202-555-0147\nPassword: DummyPassword!123'],['safe.txt','Hello World. This is a normal programming test.'],['code.py','def add(a, b):\n    return a + b']];
  const call=async(name,args)=>{
    const child=spawn(join(bundle,'bin/node'),[join(bundle,'connected/bridge.mjs'),state,'antigravity'],{cwd:project,env:{HOME:home,PATH:'/usr/bin:/bin'},stdio:['pipe','pipe','ignore'],timeout:8000});
    child.stdin.end(JSON.stringify({cwd:project,hookEventName:'PreToolUse',toolCall:{name,id:randomUUID(),args}}));
    let response='';for await(const chunk of child.stdout)response+=chunk;
    return JSON.parse(response);
  };
  const leaked=/SyntheticTestOnly|example\.com|555[- .]?0147|TestOnly!|DummyPassword|John Smith/;
  // Short digit fragments can occur within timestamps and generated UUIDs. Check
  // individual fragments on the actual rendered files and full canaries in telemetry.
  for(const [i,[file,Content]] of fixtures.entries()){
    const Path=join(project,file);
    const result=await call(Content?'write_file':'read_file',{Path,Content});
    const change=i===1||(i>=3&&i<=6);
    console.log('case',i+1,result.decision, Object.keys(result.overwrite??{}));
    assert.equal(result.decision,i===2?'deny':'allow');
    assert.equal(!!result.overwrite,change);
    if(i===2){assert.equal(result.reason,'Denied by local privacy policy.');continue}
    if(Content)writeFileSync(Path,result.overwrite?.Content??Content,{flag:'wx'});
    const viewed=readFileSync(result.overwrite?.Path??Path,'utf8');
    assert.ok(!leaked.test(viewed)&&!/555|0147/.test(viewed));
    if(change) assert.ok(viewed.includes('[[PRIVATE_'));
    if(i===1)assert.ok(viewed.includes('Contact')&&leaked.test(readFileSync(Path,'utf8')));
    if(i>=7)assert.ok(viewed===Content);
  }
  const entries=server.privateVault.list();
  const email=entries.find(e=>e.kind==='EMAIL');const password=entries.find(e=>e.kind==='PASSWORD');
  assert.ok(email&&password&&entries.some(e=>e.kind==='PHONE'));
  assert.ok(server.privateVault.restore(email.token).includes('@example.com'));
  assert.throws(()=>server.privateVault.restore(password.token));
  assert.ok(!leaked.test(JSON.stringify(entries)));
  const back=await call('read_file',{Path:join(project,'multi.txt')});
  assert.equal(back.decision,'allow');assert.ok(!back.overwrite);
  const ls=await call('run_command',{CommandLine:`ls -la ${project}`});
  assert.ok(ls.decision==='allow'&&ls.overwrite.CommandLine.includes('public.txt')&&!ls.overwrite.CommandLine.includes('.env'));
  const edit=await call('edit_file',{Path:join(project,'code.py'),Target:'a + b',Replacement:'a - b'});
  assert.equal(edit.decision,'allow');
  assert.equal((await call('run_command',{CommandLine:'cat records.txt'})).decision,'deny');
  await local('/sync');
  await local('/sync');
  const list=await post(root+'/events?limit=20',null,jwt);
  assert.equal(list.meta.total,13);
  assert.ok(!JSON.stringify(list).includes('[[PRIVATE_')&&!leaked.test(JSON.stringify(list))&&!/agy-check-|\[PRIVATE\]|preview.txt/.test(JSON.stringify(list)));
  const rows=list.data.map(e=>Object.fromEntries(e.attributes.map(a=>[a.attributeKey,a.stringValue??a.numericValue])));
  assert.equal(rows.filter(r=>r.enforcement==='rewrite_requested').length,6);
  assert.equal(rows.filter(r=>r.enforcement==='deny_requested').length,2);
  assert.ok(rows.some(r=>r.inspectionScope==='file_content'&&r.modelCategories.includes('EMAIL')));
  broker.deactivate();await server.close();
  server=await start({...registration,base:api,webhook},state,store,0);
  assert.equal((await local('/policies/sync')).sync,'applied');
  assert.ok(server.privateVault.restore(email.token).includes('@example.com'));
  server.privateVault.revoke(email.token);assert.throws(()=>server.privateVault.restore(email.token));
  console.log('PASS 13 native synthetic requests, ONNX, scoped references, restart, local restore, credential refusal, revoke, sanitized database');
}finally{
  broker?.deactivate();await server?.close();rmSync(home,{recursive:true,force:true});
  await post(`${root}/devices/${device.id}/revoke`,{},jwt);
}