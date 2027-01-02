import 'reflect-metadata';
import {expect,it,vi} from 'vitest';
import {AgentService} from './agent.service.js';
import {ControlController} from './control.controller.js';
import {WORKSPACE_ROLES_KEY} from '../alert/guard/workspace-roles.decorator.js';
import {Role} from '../user/enum/role.js';

it('distinguishes failed, stale and pending delivery from exact applied acknowledgements',async()=>{
  const f=fixture();
  const version=(await f.snapshot()).version;
  const status=async()=> (await f.controller.protection('7')).devices[0];
  expect(await status()).toMatchObject({sync:'pending',active:false});
  for(const sync of ['failed','stale','pending','applied']){
    await f.controller.presence(f.req,{version,backlog:0,detector:true,tools:[],sync,agentVersion:'1.0.0'});
    expect(await status()).toMatchObject({sync,active:sync==='applied'});
  }
  await f.admin({revision:0,defaultMode:'strict',floor:'strict'});
  expect(await status()).toMatchObject({sync:'pending',active:false});
  const old=fixture(120000);
  await old.controller.presence(old.req,{version,backlog:0,detector:true,tools:[],sync:'applied',agentVersion:'1.0.0'});
  expect((await old.controller.protection('7')).devices[0]).toMatchObject({sync:'stale',active:false});
});
function fixture(age=0){
  let protection = {revision:0,defaultMode:'moderate',floor:'normal',overrides:[]};
  const audit:unknown[]=[];
  let presence:unknown;
  const query=vi.fn(async (sql:string,args:unknown[])=>{
    if(sql.includes('SELECT protection'))return [{protection}];
    if(sql.includes('UPDATE workspaces')) {protection=args[1] as typeof protection;return [];}
    if(sql.includes('INSERT INTO "audit-logs"')){audit.push(args);return [];}
    if(sql.includes('FROM "audit-logs"'))return [];
    if(sql.includes('INSERT INTO agent_presence')){presence=args[2];return [];}
    if(sql.includes('LEFT JOIN agent_presence')) return [{deviceId:'42',report:presence,updatedAt:presence?new Date(Date.now()-age):null}];
    if(sql.includes('FROM devices'))return args[0]===7&&String(args[1])==='42'?[{id:42}]:[];
    throw Error('Unexpected query');
  });
  const manager={query};
  const db={query,transaction:async(fn: (m:typeof manager)=>Promise<unknown>)=>fn(manager)};
  const service=new AgentService(null!,null!,null!,null!,{manager,find:async()=>[]} as never,null!,null!,null!);
  const controller=new ControlController(db as never,service);
  const snapshot=()=>service.getActivePolicies(7,'42');
  const admin=(body:Record<string,unknown>)=>controller.changeProtection({user:{id:3}},'7',body);
  const req={agentAuth:{deviceId:42,workspaceId:7,installationId:'test',credentialId:1,deviceName:'synthetic'}};
  const desktop=(body:Record<string,unknown>)=>controller.deviceProtection(req,body);
  return {snapshot,admin,desktop,controller,req,audit,query};
}
it('versions scoped modes, enforces the admin floor, restores defaults on expiry and audits changes',async()=>{
  const f=fixture();
  const before=await f.snapshot();
  expect(before.schemaVersion).toBe(2);
  expect(before.protection?.mode).toBe('moderate');
  expect(Reflect.getMetadata(WORKSPACE_ROLES_KEY,ControlController.prototype.changeProtection)).toEqual([Role.OWNER,Role.ADMIN]);
  await f.admin({revision:0,defaultMode:'moderate',floor:'moderate'});
  const after=await f.snapshot();
  expect(after.version).not.toBe(before.version);
  const override={revision:1,tool:'antigravity',minutes:15,mode:'strict'};
  await expect(f.desktop({...override,mode:'normal'})).rejects.toThrow();
  await expect(f.desktop({...override,deviceId:'43'})).rejects.toThrow();
  await expect(f.admin({...override,deviceId:'43'})).rejects.toThrow();
  await f.desktop(override);
  const temp=await f.snapshot();
  expect(temp.protection?.tools.antigravity).toBe('strict');
  expect(temp.protection?.tools.cursor).toBe('moderate');
  expect(temp.protection?.transitions[0]?.tools.antigravity).toBe('moderate');
  expect(temp.version).not.toBe(after.version);
  expect(f.audit).toHaveLength(2);
  vi.useFakeTimers();
  try{vi.advanceTimersByTime(16*60000);
    const last=await f.snapshot();
    expect(last.protection?.tools.antigravity).toBe('moderate');
    expect(last.version).not.toBe(temp.version);
  }finally{vi.useRealTimers();}
});
it('rejects malformed, stale or weakening overrides and never lets desktop replace an admin rule',async()=>{
  const f=fixture();
  const change={revision:0,deviceId:'42',tool:null,mode:'strict',minutes:null};
  for(const bad of [{mode:'off'},{minutes:0},{minutes:-1},{tool:'unknown'},{revision:3},{extra:true},{deviceId:42}]){
    await expect(f.admin({...change,...bad})).rejects.toThrow();
  }
  await f.admin(change);
  await expect(f.desktop({revision:1,mode:'moderate',tool:null,minutes:null})).rejects.toThrow();
  expect((await f.snapshot()).protection?.mode).toBe('strict');
  expect(f.audit).toHaveLength(1);
});
it('reports active only for a fresh applied acknowledgement matching desired policy',async()=>{
  const f=fixture();
  const version=(await f.snapshot()).version;
  const report={version,backlog:0,detector:true,tools:[],sync:'applied',agentVersion:'1.0.0'};
  const state=async()=> (await f.controller.protection('7')).devices[0]!.active;
  expect(await state()).toBe(false);
  expect(await f.controller.presence(f.req,report)).toMatchObject({acknowledged:true});
  expect(await state()).toBe(true);
  await f.admin({revision:0,defaultMode:'strict',floor:'strict'});
  expect(await state()).toBe(false);
  expect(await f.controller.presence(f.req,report)).toMatchObject({acknowledged:false});
});

it('delivers the serialized Nest snapshot to the agent and requires a fresh acknowledgement after desktop changes',async()=>{
  const {PolicyEngineService}=await import(new URL('../../../local-agent/src/policy/policy-engine.service.ts',import.meta.url).href);
  const f=fixture();
  const engine=new PolicyEngineService({managed:true,workspaceId:7,deviceId:'42',backendClient:{
    fetchActivePolicies:async()=>({ok:true,data:JSON.parse(JSON.stringify(await f.snapshot()))})
  }});
  expect((await engine.syncFromBackend()).ok).toBe(true);
  expect(engine.status().protection.mode).toBe('moderate');
  const report=()=>({version:engine.status().version,backlog:0,detector:true,tools:[],sync:engine.status().sync,agentVersion:'1.0.0'});
  expect((await f.controller.presence(f.req,report())).acknowledged).toBe(true);
  await f.desktop({revision:0,tool:'antigravity',mode:'strict',minutes:15});
  expect((await f.controller.presence(f.req,report())).acknowledged).toBe(false);
  expect((await engine.syncFromBackend()).ok).toBe(true);
  expect(engine.status().protection.tools.antigravity).toBe('strict');
  expect((await f.controller.presence(f.req,report())).acknowledged).toBe(true);
});

it('preserves the stricter temporary desktop selection when changing a permanent preference',async()=>{
  const f=fixture();
  await f.desktop({revision:0,tool:null,mode:'strict',minutes:15});
  await f.desktop({revision:1,tool:null,mode:'normal',minutes:null});
  const snapshot=await f.snapshot();
  expect(snapshot.protection?.mode).toBe('strict');
  expect(snapshot.protection?.transitions[0]?.mode).toBe('normal');
});
