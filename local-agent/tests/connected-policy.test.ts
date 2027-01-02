import { afterEach, expect, it, vi } from 'vitest';
import { mkdirSync,symlinkSync,linkSync,writeFileSync,mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from '../src/server/http-server.js';
import { ConfigService } from '../src/config/config.service.js';
import { QueueService } from '../src/queue/queue.service.js';
import { InMemoryKeyProvider } from '../src/security/key-provider.js';

const headers = { 'x-webhook-token': 'synthetic-loopback-token' };
const version = 'v2-1234567890abcdef';
const keys = new InMemoryKeyProvider();
let dir = '';
let app: Awaited<ReturnType<typeof buildServer>>;
async function start(workspace = '7', desktop = false, monitor = false, activityScanner?: {ready:boolean; scan:(values:string[])=>Promise<unknown>;close:()=>void}, strictWrites=false, protectedRoot?:string,selective=false,vault?:{put:(kind:string,value:string)=>string}) {
  dir ||= mkdtempSync(join(tmpdir(), 'synthetic-policy-'));
  const configService = new ConfigService({ env: {
    NODE_ENV: 'test', LOG_LEVEL: 'silent', LOCAL_WEBHOOK_TOKEN: headers['x-webhook-token'],
    AGENT_DEVICE_ID: '42', AGENT_WORKSPACE_ID: workspace, AGENT_CREDENTIAL_TOKEN: desktop ? `pfai_dev_${'f'.repeat(64)}` : 'synthetic-device-token',
    SQLITE_DB_PATH: join(dir, 'queue.db'), BACKEND_BASE_URL: 'https://fixture.invalid/api/v1',
  } });
  app = await buildServer({ configService, activityScanner, strictWrites, protectedRoot, selective, vault, connectorCapabilities: monitor ? { codex: { canDeny: false } } : undefined, ...(desktop ? {
    queueService: new QueueService({ dbPath: configService.sqliteDbPath, installationId: '42', keyProvider: keys }),
  } : { keyProvider: keys }) });
}
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
  dir = '';
  vi.unstubAllGlobals();
});
function snapshot(condition: Record<string, unknown> = { filePatterns: ['private-marker'] }, effect='BLOCK') {
  return { schemaVersion: 1, version, workspaceId: 7, deviceId: '42', total: 1,
    issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now()+60000).toISOString(),
    policies: [{ id: 1, workspaceId: 7, priority: 1, name: 'private-marker', status: 'ACTIVE', policyVersionId: 9,
      rules: [{ id: 2, ruleType: 'file', condition, effect, enabled: true, position: 0 }] }] };
}
const sync = async () => (await app.inject({ method: 'POST', url: '/policies/sync', headers })).json();
const status = async () => (await app.inject({ url: '/policies', headers })).json();
const attempt = async (file_path: string, connector = 'claude-code') => (await app.inject({
  method: 'POST', url: `/hooks/${connector}`, headers,
  payload: { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path } },
})).json();

it('blocks until validated, keeps encrypted scoped rules through invalid downloads and restart', async () => {
  let data = snapshot();
  vi.stubGlobal('fetch', async () => Response.json(data));
  await start();
  expect((await attempt('public')).reasonCode).toBe('POLICY_INVALID');
  expect(await sync()).toMatchObject({ ok: true, sync: 'applied', version });
  expect(JSON.stringify(await status())).not.toContain('private-marker');
  expect((await attempt('public')).status).toBe('accepted');
  data = { ...data, workspaceId: 8, policies: [], total: 0 };
  expect(await sync()).toMatchObject({ ok: false, sync: 'failed', version });
  await app.close();
  expect(readdirSync(dir).some(f => f.endsWith('.policy'))).toBe(true);
  for (const f of readdirSync(dir)) expect(readFileSync(join(dir, f)).includes('private-marker')).toBe(false);
  await start();
  expect(await status()).toMatchObject({ version, sync: 'stale' });
  expect((await attempt('private-marker')).hookSpecificOutput.permissionDecision).toBe('deny');
  expect((await attempt('public')).status).toBe('accepted');
  await app.close();
  await start('8');
  expect((await status()).version).toBeNull();
  expect((await attempt('public')).reasonCode).toBe('POLICY_INVALID');
});
it('intersects device, connector, event and detector scope; rejects malformed conditions', async () => {
  let data = snapshot({ deviceIds: [43], connectors: ['codex'], filePatterns: ['private-marker'] });
  vi.stubGlobal('fetch', async () => Response.json(data));
  await start();
  expect((await sync()).ok).toBe(true);
  expect((await attempt('private-marker', 'codex')).status).toBe('accepted');
  for (const id of [42, '42']) {
    data = snapshot({ deviceIds: [id], connectors: ['codex'], eventTypes: ['file.read'], sensitiveTypes: ['EMAIL'] });
    expect((await sync()).ok).toBe(true);
    expect((await attempt('private-marker', 'codex')).status).toBe('accepted');
    expect((await attempt('user@example.com', 'codex')).status).toBe('blocked');
    expect((await attempt('user@example.com', 'cursor')).status).toBe('accepted');
  }
  data = snapshot({ deviceIds: [42], connectors: ['codex'], eventTypes: ['file.edit'] });
  expect((await sync()).ok).toBe(true);
  expect((await attempt('private-marker', 'codex')).status).toBe('accepted');
  for (const condition of [{ deviceIds: [] }, { deviceIds: [true] }, { unsupported: 'x' }, { filePatterns: [42] }]) {
    data = snapshot(condition);
    expect((await sync()).ok).toBe(false);
  }
});
it('denies pending, consumes only a matching retry once, never requests an override of a block', async () => {
  const requests: Array<{binding: string; tool: string; action: string; version: string}> = [];
  const consumed: string[] = [];
  let state = 'approved';
  const data = snapshot({ tools: ['Read'] }, 'REQUIRE_APPROVAL');
  data.policies[0]!.rules.push({ ...snapshot().policies[0]!.rules[0]!, id: 3 });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const h = new Headers(init.headers);
    if (h.get('authorization') !== 'Bearer synthetic-device-token' || h.get('x-agent-device-id') !== '42') return new Response(null, { status: 401 });
    if (url.includes('/policies/')) return Response.json(data);
    const expiresAt = new Date(Date.now() + 60000).toISOString();
    if (url.endsWith('/approvals')) {
      requests.push(JSON.parse(String(init.body)));
      return Response.json({ id: String(requests.length), expiresAt, status: 'pending' });
    }
    if (url.endsWith('/consume')) {
      const body = JSON.parse(String(init.body));
      if (body.binding !== requests[0]?.binding || body.version !== version || consumed.length) return new Response(null, { status: 409 });
      consumed.push(body.binding);
      return Response.json({ status: 'consumed' });
    }
    return Response.json({ id: url.split('/').at(-1), expiresAt, status: state });
  });
  await start();
  expect((await sync()).ok).toBe(true);
  expect((await attempt('private-marker', 'codex')).status).toBe('blocked');
  expect(requests).toHaveLength(0);
  expect((await attempt('hidden-a', 'codex')).hookSpecificOutput.permissionDecision).toBe('deny');
  expect(requests).toEqual([{ binding: expect.stringMatching(/^[a-f0-9]{64}$/), version, action: 'read', tool: 'codex' }]);
  expect((await attempt('hidden-b', 'codex')).status).toBe('approval_required');
  expect(requests[1]!.binding).not.toBe(requests[0]!.binding);
  state = 'denied';
  expect((await attempt('hidden-b', 'codex')).status).not.toBe('accepted');
  expect(consumed).toHaveLength(0);
  state = 'approved';
  expect((await attempt('hidden-a', 'codex')).status).toBe('accepted');
  expect((await attempt('hidden-a', 'codex')).status).toBe('approval_required');
  expect(consumed).toHaveLength(1);
});
it('uploads only projected decisions, not raw labels, tool ids, session, paths or prevention claims', async () => {
  const marker = 'private-marker';
  const data = snapshot({ connectors: ['codex'] });
  Object.assign(data.policies[0]!.rules[0]!, { ruleType: marker, actionConfig: { reason: marker } });
  let batch = '';
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.includes('/policies/')) return Response.json(data);
    batch = String(init.body);
    return Response.json({ acceptedCount: 2, duplicateCount: 0 });
  });
  await start();
  expect((await sync()).ok).toBe(true);
  for (const phase of ['PreToolUse', 'PostToolUse']) {
    const res = await app.inject({ method: 'POST', url: '/hooks/codex', headers,
      payload: { hook_event_name: phase, session_id: marker, tool_use_id: marker, permission_mode: marker,
        tool_name: marker, tool_input: { command: marker }, tool_response: marker } });
    expect(res.body).not.toContain(marker);
    expect(res.json().status).toBe(phase === 'PreToolUse' ? 'blocked' : 'accepted');
  }
  expect((await app.inject({ method: 'POST', url: '/sync', headers })).json().deliveredCount).toBe(2);
  expect(batch.toLowerCase()).not.toContain(marker);
  const wire = JSON.parse(batch).events;
  expect(wire).toEqual(expect.arrayContaining([expect.objectContaining({
    summary: expect.stringContaining(`deny_requested · ${version}`),
    metadata: expect.objectContaining({ policyDecision: 'BLOCK', policyVersionId: 9, ruleId: 2 }),
  })]));
  for (const event of wire) {
    expect(event.metadata).not.toHaveProperty('enforcement');
    expect(event.metadata).not.toHaveProperty('policyVersion');
    expect(event.source).not.toHaveProperty('queueScope');
  }
  const events = (await app.inject({ url: '/events', headers })).json().events.map((row: {event: object}) => row.event);
  expect(events.map((e: {metadata: object}) => e.metadata)).toEqual(expect.arrayContaining([
    expect.objectContaining({ phase: 'pre_execution', policyDecision: 'BLOCK', policyVersion: version,
      policyVersionId: 9, ruleId: 2, enforcement: 'deny_requested' }),
    expect.objectContaining({ phase: 'completed' }),
  ]));
  for (const event of events) if (event.metadata.phase === 'completed') expect(event.metadata.policyDecision).toBeUndefined();
});
it('supports desktop-injected encrypted queue, isolates workspace and stops after revocation', async () => {
  let revoked = false;
  let uploads = 0;
  const backend = vi.fn(async (url: string) => {
    if (revoked) return new Response(null, { status: 401 });
    if (url.includes('/policies/')) return Response.json(snapshot());
    uploads++;
    return Response.json({ acceptedCount: 1, duplicateCount: 0 });
  });
  vi.stubGlobal('fetch', backend);
  await start('7', true);
  expect((await sync()).ok).toBe(true);
  await attempt('public');
  await app.close();
  await start('8', true);
  await app.inject({ method: 'POST', url: '/sync', headers });
  expect(uploads).toBe(0);
  await app.close();
  await start('7', true);
  expect((await status()).version).toBe(version);
  revoked = true;
  expect((await sync()).sync).toBe('failed');
  const count = backend.mock.calls.length;
  await sync();
  await app.inject({ method: 'POST', url: '/sync', headers });
  expect(backend.mock.calls.length).toBe(count);
  expect((await attempt('public')).status).toBe('blocked');
  await app.close();
  await start('7', true);
  expect((await attempt('public')).status).toBe('blocked');
});
it('fails closed when telemetry cannot be persisted, never falling through to HTTP 500', async () => {
  vi.stubGlobal('fetch', async () => Response.json(snapshot()));
  await start();
  await sync();
  await app.close();
  keys.setUnavailableForTesting(true);
  try {
    await start();
    expect((await sync()).ok).toBe(false);
    const denied = await attempt('public', 'codex');
    expect(denied).toMatchObject({ queued: false, hookSpecificOutput: { permissionDecision: 'deny' } });
  } finally { keys.setUnavailableForTesting(false); }
});
it('denies when a managed inspection would silently truncate; monitoring-only reports no denial', async () => {
  vi.stubGlobal('fetch', async () => Response.json(snapshot()));
  await start();
  await sync();
  expect((await attempt('a'.repeat(66000)+'private-marker')).status).toBe('blocked');
  await app.close();
  await start('7', false, true);
  await sync();
  const receipt = await attempt('private-marker', 'codex');
  expect(receipt).toMatchObject({ policyDecision: 'BLOCK', enforcement: 'monitor_only', status: 'accepted' });
  expect(receipt.hookSpecificOutput).toBeUndefined();
});
it('coalesces concurrent flushes and refuses incomplete acknowledgments', async () => {
  let uploads = 0;
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.includes('/policies/')) return Response.json(snapshot());
    uploads++;
    await new Promise(resolve => setTimeout(resolve, 25));
    return Response.json({ acceptedCount: 0, duplicateCount: 0 });
  });
  await start();
  await sync();
  await attempt('public');
  const flush = async () => (await app.inject({ method: 'POST', url: '/sync', headers })).json();
  const [first, second] = await Promise.all([flush(), flush()]);
  expect(uploads).toBe(1);
  for (const report of [first, second]) expect(report).toMatchObject({ deliveredCount: 0, queue: { pendingCount: 1 } });
});
it('matches absolute file paths and Windows separators deterministically across retries', async () => {
  vi.stubGlobal('fetch', async () => Response.json(snapshot({ filePatterns: ['/fixture/private.txt', 'secrets/*.key'] })));
  await start();
  expect((await sync()).ok).toBe(true);
  for (const path of ['/fixture/private.txt', 'C:\\secrets\\fixture.key']) {
    expect((await attempt(path)).status).toBe('blocked');
    expect((await attempt(path)).status).toBe('blocked');
  }
  expect((await attempt('C:\\secrets\\public.txt')).status).toBe('accepted');
});
it('rejects stale or mismatched approval responses even when server claims approval', async () => {
  const data = snapshot({ tools: ['Read'] }, 'REQUIRE_APPROVAL');
  let consumes = 0;
  let expired = true;
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.includes('/policies/')) return Response.json(data);
    const expiresAt = new Date(Date.now()+60000).toISOString();
    if (url.endsWith('/approvals')) return Response.json({ id: 'a', status: 'pending', expiresAt });
    if (url.endsWith('/consume')) {
      consumes++;
      return Response.json({ status: 'consumed' });
    }
    return Response.json({ id: 'a', status: 'approved', version: 'v4-0000000000000000',
      deviceId: '43', expiresAt: expired ? new Date(0).toISOString() : expiresAt });
  });
  await start();
  await sync();
  for (expired of [true, false]) {
    const path = expired ? 'expired' : 'wrong-version';
    expect((await attempt(path)).status).toBe('approval_required');
    expect((await attempt(path)).status).toBe('approval_required');
  }
  expect(consumes).toBe(0);
});
it('requires TLS for remote policy and credential transport and disallows credentials in origins', async () => {
  await start();
  const config = (url: string) => new ConfigService({ env: { NODE_ENV: 'test',
    LOCAL_WEBHOOK_TOKEN: headers['x-webhook-token'], BACKEND_BASE_URL: url } });
  expect(() => config('https://fixture.invalid/api/v1')).not.toThrow();
  expect(() => config('http://127.0.0.1:3001/api/v1')).not.toThrow();
  expect(() => config('http://fixture.invalid/api/v1')).toThrow();
  expect(() => config('https://test@fixture.invalid/api/v1')).toThrow();
  expect(() => config('https://fixture.invalid/api/v1?key=test')).toThrow();
});
it('persists local model results without input and applies model-only categories to policy', async()=>{
 const marker='Synthetic Example';
 const data=snapshot({sensitiveTypes:['PERSON']});let batch='';
 vi.stubGlobal('fetch', async (url:string, init:RequestInit)=>{
  if(url.includes('/policies/'))return Response.json(data);
  batch=String(init.body);return Response.json({acceptedCount:2,duplicateCount:0});
 });
 let failed=false;
 const scanner={ready:true,close:()=>{},scan:async(values:string[])=>failed?{modelStatus:'onnx', modelCategories:['UNSAFE_INPUT']}:{modelStatus:'onnx',modelCategories:values.includes(marker)?['PERSON']:[],modelCount:values.includes(marker)?1:0,auditMaskCount:values.includes(marker)?1:0,modelLatencyMs:8}};
 await start('7',false,false,scanner);await sync();
 expect((await attempt(marker)).status).toBe('blocked');
 expect((await attempt('README.md')).status).toBe('accepted');
 await app.inject({method:'POST',url:'/sync',headers});
 expect(batch).not.toContain(marker);
 expect(JSON.parse(batch).events.map((e:{metadata:object})=>e.metadata)).toEqual(expect.arrayContaining([expect.objectContaining({modelStatus:'onnx',modelCategories:['PERSON'],modelCount:1,auditMaskCount:1,modelLatencyMs:8,policyDecision:'BLOCK'}),expect.objectContaining({modelStatus:'onnx',modelCount:0,auditMaskCount:0})]));
 failed=true;
 expect((await attempt('fail.md')).status).toBe('blocked');
 const stored=(await app.inject({url:'/events',headers})).body;
 expect(stored).not.toContain('UNSAFE_INPUT');expect(stored).toContain('"modelStatus":"failed"');
});
const writeHook = async (input: Record<string,unknown>, tool='Write', connector='antigravity') =>
  (await app.inject({method:'POST', url:`/hooks/${connector}`, headers,
    payload:{hook_event_name:'PreToolUse', tool_name:tool, tool_input:input}})).json();
const cleanReport = {modelStatus:'onnx', modelCategories:[], modelCount:0, auditMaskCount:0, modelLatencyMs:1};

it('strict writes deny sensitive arguments before approval, retain clean controls and never queue plaintext',async()=>{
  const pending=snapshot({tools:['Write']},'REQUIRE_APPROVAL');
  let approvals=0;
  vi.stubGlobal('fetch',async(url:string)=>{
    if(url.includes('/policies/'))return Response.json(pending);
    if(url.includes('/approvals')) approvals++;
    return Response.json({});
  });
  let report:unknown={...cleanReport,modelCategories:['PERSON'],modelCount:1,auditMaskCount:1};
  await start('7',false,false,{ready:true,scan:async()=>report,close:()=>{}},true);await sync();
  const input={file_path:'notes.txt',content:'Synthetic example'};
  expect(await writeHook(input)).toMatchObject({status:'blocked',reasonCode:'SENSITIVE_WRITE_DENIED',enforcement:'deny_requested'});
  const retry = await app.inject({method:'POST', url:'/hooks/antigravity',
    headers:{...headers,'x-approval-id':'123'},
    payload:{hook_event_name:'PreToolUse',tool_name:'Write',tool_input:input}});
  expect(retry.json()).toMatchObject({status:'blocked',reasonCode:'SENSITIVE_WRITE_DENIED'});
  expect(approvals).toBe(0);
  report=cleanReport;
  expect((await writeHook({...input,content:'test@example.invalid'})).reasonCode).toBe('SENSITIVE_WRITE_DENIED');
  report={...cleanReport,auditMaskCount:1};
  expect((await writeHook(input)).reasonCode).toBe('SENSITIVE_WRITE_DENIED');
  expect(approvals).toBe(0);
  const queue=(await app.inject({url:'/events',headers})).body;
  expect(queue).toContain('SENSITIVE_WRITE_DENIED');expect(queue).not.toContain('test@example.invalid');
  expect(queue).not.toContain(input.content);
});

it('strict writes fail closed without a complete scan and preserve monitor-only reporting',async()=>{
  vi.stubGlobal('fetch',async()=>Response.json(snapshot()));
  await start('7',false,true,undefined,true);await sync();
  const input={file_path:'notes.txt',content:'Hello'};
  expect(await writeHook(input)).toMatchObject({status:'blocked',reasonCode:'WRITE_SCAN_INCOMPLETE'});
  expect(await writeHook(input,'Write','codex')).toMatchObject({policyDecision:'BLOCK',enforcement:'monitor_only'});
  expect((await attempt('notes.txt')).status).toBe('accepted');
});

it('strict writes enforce real ONNX on AGY content while allowing clean text', {timeout:30000}, async()=>{
  const {ActivityWorker}=await import('../src/privacy/activity-worker.js');
  const scanner=new ActivityWorker(join(process.cwd(),'.venv/bin/python'),join(process.cwd(),'src/privacy/activity_scan.py'),join(process.cwd(),'pii_secret_bundle/onnx_fp32'));
  vi.stubGlobal('fetch',async()=>Response.json(snapshot()));
  await start('7',false,false,scanner,true);await sync();await scanner.warm();expect(scanner.ready).toBe(true);
  const input={TargetFile:'notes.txt',FileContent:'Contact sample.user@example.com'};
  expect(await writeHook(input)).toMatchObject({status:'blocked',reasonCode:'SENSITIVE_WRITE_DENIED'});
  expect((await writeHook({...input,FileContent:'print(2 + 2)'})).status).toBe('accepted');
  for(const tool of ['Edit','MultiEdit','NotebookEdit','Write']){
    expect((await writeHook({file_path:'notes.txt'},tool)).reasonCode).toBe('WRITE_SCAN_INCOMPLETE');
  }
});
it('strict writes require one valid destination, allow equal bridge aliases and reject partial edits',async()=>{
  vi.stubGlobal('fetch',async()=>Response.json(snapshot()));
  await start('7',false,false,{ready:true,scan:async()=>cleanReport,close:()=>{}},true);await sync();
  const file_path='notes.txt';
  for (const dest of [{}, {file_path:'  '}, {file_path:123}, {file_path:null}, {file_path:'a\0b'},
    {file_path,TargetFile:'other.txt'}, {file_path,path:false}, {file_path,filename:'other.txt'},
    {file_path,destination:'other.txt'}, {target_file:'unmapped.txt'}]) {
    expect(await writeHook({...dest,content:'Hello'})).toMatchObject({status:'blocked',reasonCode:'WRITE_SCAN_INCOMPLETE'});
  }
  for (const args of [{file_path,content:'Hello'}, {file_path,TargetFile:file_path,CodeContent:'Hello'},
    {file_path,target_file:file_path,content:'Hello'}, {TargetFile:file_path,FileContent:'Hello'}]) {
    expect((await writeHook(args)).status).toBe('accepted');
  }
  const edit={old_string:'abc',new_string:'xyz'};
  for (const [tool,args] of [['Edit',edit],['MultiEdit',{edits:[edit]}],['NotebookEdit',{cell_id:'first',new_source:'print(1)'}]] as const){
    expect((await writeHook({file_path,...args},tool)).reasonCode).toBe('WRITE_SCAN_INCOMPLETE');
  }
});
it('strict writes reject conflicting empty instructions and malformed options',async()=>{
  vi.stubGlobal('fetch',async()=>Response.json(snapshot()));
  await start('7',false,false,{ready:true,scan:async()=>cleanReport,close:()=>{}},true);await sync();
  const input={TargetFile:'notes.txt',CodeContent:'Hello'};
  for(const flags of [{EmptyFile:true},{EmptyFile:'false'},{EmptyFile:0},{EmptyFile:null},
    {EmptyFile:[]},{EmptyFile:{}},{Overwrite:'false'},{IsArtifact:1},{Description:{}}]){
    expect(await writeHook({...input,...flags})).toMatchObject({status:'blocked',reasonCode:'WRITE_SCAN_INCOMPLETE'});
  }
  expect((await writeHook({...input,EmptyFile:false,Overwrite:false,IsArtifact:false,Description:'Sample'})).status).toBe('accepted');
});
it('strict writes distinguish explicitly blank content from absent or invalid content',async()=>{
  vi.stubGlobal('fetch',async()=>Response.json(snapshot()));
  await start('7',false,false,{ready:true,scan:async()=>cleanReport,close:()=>{}},true);await sync();
  const file_path='notes.txt';
  for (const content of ['', '  \t\n']) {
    expect((await writeHook({file_path,content})).status).toBe('accepted');
    expect((await writeHook({file_path,content,EmptyFile:true})).reasonCode).toBe('WRITE_SCAN_INCOMPLETE');
  }
  for (const content of [undefined,null,false,0,{},[], '\0']) {
    expect((await writeHook({file_path,content})).reasonCode).toBe('WRITE_SCAN_INCOMPLETE');
  }
});
it('protected project: nine AGY decisions with actual ONNX, scoped reads and safe metadata',{timeout:30000},async()=>{
  const {ActivityWorker}=await import('../src/privacy/activity-worker.js');
  const scanner=new ActivityWorker(join(process.cwd(),'.venv/bin/python'),join(process.cwd(),'src/privacy/activity_scan.py'),join(process.cwd(),'pii_secret_bundle/onnx_fp32'));
  dir=mkdtempSync(join(tmpdir(),'qa-protected-'));
  const root=join(dir,'project');mkdirSync(root,{mode:0o700});
  const pub=join(root,'public.txt'),secret=join(root,'records.txt');
  writeFileSync(pub,'The test color is teal.');
  writeFileSync(secret,'Contact: sample.user@example.com\nPassword: TestOnly!Blue4821');
  vi.stubGlobal('fetch',async()=>Response.json(snapshot()));
  await start('7',false,false,scanner,false,root);await sync();await scanner.warm();expect(scanner.ready).toBe(true);
  const read=(p:string)=>attempt(p,'antigravity');
  expect((await read(pub)).status).toBe('accepted');
  expect((await read(secret)).reasonCode).toBe('SENSITIVE_CONTENT_DENIED');
  expect((await read(join(root,'.env'))).reasonCode).toBe('SENSITIVE_FILE_DENIED');
  for(const content of ['Contact: privacy-test@example.com','Password: SyntheticTestOnly!98765','Phone: +1 202-555-0147','Name: John Smith\nEmail: synthetic@example.com\nPhone: +1 202-555-0147\nPassword: DummyPassword!123']){
    expect((await writeHook({file_path:join(root,'output.txt'),content})).reasonCode).toBe('SENSITIVE_WRITE_DENIED');
  }
  for(const Content of ['Hello World. This is a normal programming test.','def add(a, b):\n    return a + b']){
    const Path=join(root,'new.py');
    expect((await writeHook({file_path:Path,Path,Content})).status).toBe('accepted');
  }
  const events=(await app.inject({url:'/events',headers})).body;
  for(const v of ['file_content','tool_arguments','not_inspected','SENSITIVE_CONTENT_DENIED','EMAIL'])expect(events).toContain(v);
  for(const v of [root,'sample.user','TestOnly!Blue','DummyPassword'])expect(events).not.toContain(v);
  expect(readFileSync(secret,'utf8')).toContain('TestOnly!Blue');
});

it('protected project: refuses unsafe targets, unavailable scans and out of scope hooks',async()=>{
  dir=mkdtempSync(join(tmpdir(),'qa-protected-'));
  const root=join(dir,'project');mkdirSync(root,{mode:0o700});
  const file=join(root,'file.txt');writeFileSync(file,'Safe');
  vi.stubGlobal('fetch',async()=>Response.json(snapshot()));
  const scan=vi.fn(async()=>cleanReport);
  await start('7',false,false,{ready:true,scan,close:()=>{}},false,root);await sync();
  symlinkSync(file,join(root,'link.txt'));linkSync(file,join(root,'hard.txt'));
  writeFileSync(join(root,'zero.txt'),'bad\0');writeFileSync(join(root,'big.txt'),'x'.repeat(65537));
  writeFileSync(join(root,'private-marker.txt'),'not approved');
  for(const p of [file,join(dir,'other.txt'),root+'/../project/file.txt','file.txt',...['link.txt','hard.txt','zero.txt','big.txt','private-marker.txt','.env.test','missing.txt'].map(n=>join(root,n))]){
    expect((await attempt(p,'antigravity')).status).toBe('blocked');
  }
  expect(scan).not.toHaveBeenCalled();
  expect((await writeHook({command:'test'},'Bash')).status).toBe('blocked');
  expect((await writeHook({file_path:file,content:'hello'})).status).toBe('blocked');
  expect((await writeHook({file_path:join(dir,'other.txt'),content:'hello'})).status).toBe('blocked');
  const dest=join(root,'clean.txt');writeFileSync(dest,'Safe');
  scan.mockRejectedValueOnce(new Error('synthetic failure'));
  expect((await attempt(dest,'antigravity')).status).toBe('blocked');
});
it.each(['read','write','overwrite','stable'])('pilot authorization: %s', async mode=>{
  dir=mkdtempSync(join(tmpdir(),'qa-protected-'));
  const root=join(dir,'project');mkdirSync(root,{mode:0o700});
  const file=join(root,'review.txt');
  if(mode==='read'||mode==='stable')writeFileSync(file,'safe');
  let consumed=false;
  vi.stubGlobal('fetch',async(url:string)=>{
    if(url.includes('/policies/'))return Response.json(snapshot({filePatterns:['review.txt']},'REQUIRE_APPROVAL'));
    if(url.endsWith('/consume')){
      await new Promise(resolve=>setTimeout(resolve,10));
      if(mode!=='stable')writeFileSync(file,'changed during authorization');
      consumed=true;return Response.json({status:'consumed'});
    }
    return Response.json({id:'1',expiresAt:new Date(Date.now()+60000).toISOString(),status:url.endsWith('/approvals')?'pending':'approved'});
  });
  await start('7',false,false,{ready:true,scan:async()=>cleanReport,close:()=>{}},false,root);await sync();
  const call=()=>mode==='read'||mode==='stable'?attempt(file,'antigravity'):writeHook({file_path:file,content:'safe',Overwrite:mode==='overwrite'});
  if(mode==='overwrite'){expect((await call()).status).toBe('blocked');return;}
  expect((await call()).status).toBe('approval_required');
  const result=await call();expect(consumed).toBe(true);
  expect(result.status).toBe(mode==='stable'?'accepted':'blocked');
});
it('selective: masks native reads and writes, supports edits, respects hard blocks and fails closed',async()=>{
  dir=mkdtempSync(join(tmpdir(),'qa-select-'));
  const root=join(dir,'project');mkdirSync(root,{mode:0o700});
  const file=join(root,'notes.txt'),out=join(root,'new.txt'),code=join(root,'calc.py');
  const raw='Sky is blue. Contact: qa@example.com';
  writeFileSync(file,raw);writeFileSync(code,'total = 1');
  const scanner={ready:true,close:()=>{},scan:async(values:string[])=>values.some(v=>v.includes('@'))?
    {...cleanReport,modelCount:1,modelCategories:['EMAIL'],auditMaskCount:1}:cleanReport,
    mask:async(text:string)=>text.replace('qa@example.com','[PRIVATE]')};
  vi.stubGlobal('fetch',async()=>Response.json(snapshot()));
  await start('7',false,false,scanner,false,root,true);await sync();
  const hook=(Path:string,tool:string,extra={})=>writeHook({file_path:Path,Path,...extra},tool);
  const blank=join(root,'blank.txt');writeFileSync(blank,'');expect((await hook(blank,'Read')).status).toBe('accepted');
  const read=await hook(file,'Read');expect(read.status).toBe('rewrite_requested');
  expect(readFileSync(read.agyOverwrite.Path,'utf8')).toBe('Sky is blue. Contact: [PRIVATE]');
  expect(readFileSync(file,'utf8')).toBe(raw);
  expect((await hook(out,'Write',{Content:raw,Append:false})).agyOverwrite).toEqual({Content:'Sky is blue. Contact: [PRIVATE]'});
  expect((await hook(code,'Edit',{Target:'1',Replacement:'2'})).status).toBe('accepted');
  expect((await hook(code,'Edit',{Target:'1',Replacement:raw})).agyOverwrite).toEqual({Replacement:'Sky is blue. Contact: [PRIVATE]'});
  expect((await hook(code,'Edit',{Target:'missing',Replacement:'2'})).status).toBe('blocked');
  expect((await hook(file,'Write',{Content:'erase',Overwrite:true})).status).toBe('blocked');
  expect((await hook(join(root,'.env'),'Read')).status).toBe('blocked');
  expect((await hook(join(root,'private-marker.txt'),'Write',{Content:raw})).status).toBe('blocked');
  scanner.mask=async text=>text;
  expect((await hook(file,'Read')).status).toBe('blocked');
  expect((await hook(out,'Write',{Content:raw})).status).toBe('blocked');
  const events=(await app.inject({url:'/events',headers})).body;
  expect(events).not.toContain('qa@example.com');expect(events).not.toContain(root);expect(events).toContain('rewrite_requested');
});
it('selective: ONNX mixed content and discovery with native keys',async()=>{
  dir=mkdtempSync(join(tmpdir(),'qa-select-'));
  const root=join(dir,'project');mkdirSync(root,{mode:0o700});
  const Path=join(root,'records.txt');
  const Content='Project: Compass\nContact: sample.user@example.com\nPhone: +1 202-555-0147\nPassword: TestOnly!Blue4821\nStatus: Active';
  writeFileSync(Path,Content);
  const {ActivityWorker}=await import('../src/privacy/activity-worker.js');
  const scanner=new ActivityWorker(join(process.cwd(),'.venv/bin/python'),join(process.cwd(),'src/privacy/activity_scan.py'),join(process.cwd(),'pii_secret_bundle/onnx_fp32'));
  vi.stubGlobal('fetch',async()=>Response.json(snapshot()));
  await start('7',false,false,scanner,false,root,true);await sync();await scanner.warm();
  const list=await writeHook({CommandLine:`ls -la ${root}`,command:`ls -la ${root}`,toolSummary:'List files',WaitMsBeforeAsync:1000},'Bash');
  expect(list.agyOverwrite?.CommandLine,list.reasonCode).toContain('records.txt');
  const r=await writeHook({file_path:Path,Path},'Read');expect(r.status,r.reasonCode).toBe('rewrite_requested');
  const masked=readFileSync(r.agyOverwrite.Path,'utf8');
  expect(masked.includes('Status: Active')&&masked.includes('[PRIVATE]')&&!/sample.user|@|555|0147|Blue4821/.test(masked)).toBe(true);
  const dest=join(root,'note.txt');
  const w=await writeHook({file_path:dest,Path:dest,Content});expect(w.status,w.reasonCode).toBe('rewrite_requested');
  expect(w.agyOverwrite.Content===masked).toBe(true);
},20000);
it('vault integration: scoped typed read/write, no refs in events and readable sanitized files',async()=>{
  dir=mkdtempSync(join(tmpdir(),'qa-vault-'));const root=join(dir,'project');mkdirSync(root,{mode:0o700});
  const Path=join(root,'records.txt'),Content='Contact: sample.user@example.com\nPhone: +1 202-555-0147\nPassword: TestOnly!Blue4821\nStatus: Active';
  writeFileSync(Path,Content);
  const {ActivityWorker}=await import('../src/privacy/activity-worker.js');
  const scanner=new ActivityWorker(join(process.cwd(),'.venv/bin/python'),join(process.cwd(),'src/privacy/activity_scan.py'),join(process.cwd(),'pii_secret_bundle/onnx_fp32'));
  vi.stubGlobal('fetch',async()=>Response.json(snapshot()));
  const refs=new Map<string,string>();
  const vault={put:(kind:string,value:string)=>{const id=kind+value;if(!refs.has(id))refs.set(id,`[[PRIVATE_${kind}_${String(refs.size+1).padStart(32,'a')}]]`);return refs.get(id)!}};
  await start('7',false,false,scanner,false,root,true,vault);await sync();await scanner.warm();
  const op = (command:string)=>writeHook({command,CommandLine:command,Cwd:root},'Bash');
  const reference='[[PRIVATE_SECRET_KEY_'+'a'.repeat(32)+']]';
  const approved = await op(`pf-use github-profile ${reference}`);
  expect(approved.status).toBe('rewrite_requested');
  expect(approved.agyOverwrite.CommandLine).toMatch(/^\/usr\/bin\/python3 -I -S \/opt\/privacy-first-agent\/resources\/app\/desktop\/pf_use.py github-profile [a-f0-9]{12}$/);
  for(const bad of ['pf-use custom abcdef012345;id','pf-use https://example.invalid abcdef012345','pf-use custom [[PRIVATE_PASSWORD_'+'b'.repeat(32)+']]']) expect((await op(bad)).status).toBe('blocked');
  const read=(Path:string)=>writeHook({file_path:Path,Path},'Read');
  const legacy=join(root,'multiple.txt');writeFileSync(legacy,'Name: [PRIVATE] [PRIVATE]\nEmail: [PRIVATE]\nPhone: [PRIVATE]\nPassword: [PRIVATE]');
  expect((await read(legacy)).status).toBe('accepted');
  const result=await read(Path);expect(result.status,result.reasonCode).toBe('rewrite_requested');
  const view=readFileSync(result.agyOverwrite.Path,'utf8');
  for(const kind of ['EMAIL','PHONE','PASSWORD'])expect(view.includes('[[PRIVATE_'+kind+'_')).toBe(true);
  expect(/sample.user|0147|Blue4821/.test(view)).toBe(false);
  const dest=join(root,'result.txt');const w=await writeHook({file_path:dest,Path:dest,Content});expect(w.agyOverwrite.Content===view).toBe(true);
  writeFileSync(dest,view);expect((await read(dest)).status).toBe('accepted');
  const copy=join(root,'copy.txt');expect((await writeHook({file_path:copy,Path:copy,Content:view})).status).toBe('accepted');
  const keyFile=join(root,'client.txt');
  writeFileSync(keyFile,'API_KEY=ExampleSyntheticOnly_123456789\nStatus: Active');
  const keyView=await read(keyFile);expect(keyView.status,keyView.reasonCode).toBe('rewrite_requested');
  expect(readFileSync(keyView.agyOverwrite.Path,'utf8').includes('[[PRIVATE_SECRET_KEY_')).toBe(true);
  const events=(await app.inject({url:'/events',headers})).body;
  expect(events).not.toContain('[[PRIVATE_');expect(events).not.toContain('sample.user');
  writeFileSync(dest,view+'\nOther: qa@example.com');const mixed=await read(dest);expect(mixed.status).toBe('rewrite_requested');
  expect(readFileSync(mixed.agyOverwrite.Path,'utf8').includes('qa@example.com')).toBe(false);
},20000);
