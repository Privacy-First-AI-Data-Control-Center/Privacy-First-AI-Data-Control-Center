import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { DataSource, EntityManager } from 'typeorm';

export const connectors = ['antigravity','claude-code','gemini-cli','cursor','codex'] as const;
const modes = ['normal','moderate','strict'] as const;
type Mode = typeof modes[number];
type Tool = typeof connectors[number];
type Override = {
  source:'desktop'|'admin';
  tool:Tool|null;
  deviceId:string|null;
  mode:Mode;
  expiresAt:string|null;
};
export type Protection = {revision:number;defaultMode:Mode;floor:Mode;overrides:Override[]};
const level=(m:Mode)=>modes.indexOf(m);
const isMode=(m:unknown):m is Mode=>modes.some(x=>x===m);
const isTool=(t:unknown):t is Tool=>connectors.some(x=>x===t);
const isId=(id:unknown):id is string=>typeof id==='string'&&/^[1-9]\d{0,9}$/.test(id)&&Number(id)<=2147483647;
function check(value:unknown):asserts value {
  if(!value) throw new BadRequestException('Invalid protection settings or minimum mode');
}
function exact(input:object,keys:string) {
  check(input&&typeof input==='object'&&!Array.isArray(input)&&
    Object.keys(input).length===keys.split(' ').length&&keys.split(' ').every(k=>Object.hasOwn(input,k)));
}
const scope=(o:Override)=>[o.source,o.deviceId,o.tool,o.expiresAt!==null].join('/');
export async function readProtection(db:Pick<EntityManager,'query'>,workspace:number,lock=false):Promise<Protection>{
  const [row]=await db.query('SELECT protection FROM workspaces WHERE id=$1 AND "deletedAt" IS NULL'+(lock?' FOR UPDATE':''),[workspace]);
  if(!row)throw new NotFoundException();
  const p:Protection=row.protection;
  exact(p,'revision defaultMode floor overrides');
  check(Number.isSafeInteger(p.revision)&&p.revision>=0&&isMode(p.defaultMode)&&isMode(p.floor)&&
    level(p.defaultMode)>=level(p.floor)&&Array.isArray(p.overrides)&&p.overrides.length<=512);
  const seen=new Set<string>();
  for(const o of p.overrides){
    exact(o,'source deviceId tool mode expiresAt');
    check(isMode(o.mode)&&(o.tool===null||isTool(o.tool))&&(o.deviceId===null||isId(o.deviceId))&&
      (o.deviceId||o.tool)&&(o.source==='admin'||(o.source==='desktop'&&o.deviceId))&&
      (o.expiresAt===null||(typeof o.expiresAt==='string'&&Number.isFinite(Date.parse(o.expiresAt))&&new Date(o.expiresAt).toISOString()===o.expiresAt))&&!seen.has(scope(o)));
    seen.add(scope(o));
  }
  return {...p,overrides:p.overrides.filter(o=>!o.expiresAt||Date.parse(o.expiresAt)>Date.now())};
}

function resolve(p:Protection,device:string,tool:Tool|null,at:number){
  const applicable=p.overrides.filter(o=>(!o.deviceId||o.deviceId===device)&&(!o.tool||o.tool===tool)&&
    (!o.expiresAt||Date.parse(o.expiresAt)>at));
  const strongest=(a:Mode,b:Mode)=>level(a)>=level(b)?a:b;
  const admin=applicable.filter(o=>o.source==='admin');
  const minimum=admin.map(o=>o.mode).reduce(strongest,p.floor);
  // A temporary preference takes priority at the same specificity. Admin limits always intersect.
  const rank=(o:Override)=>Number(!!o.tool)*2+Number(!!o.expiresAt);
  const preference=applicable.filter(o=>o.source==='desktop').sort((a,b)=>rank(b)-rank(a))[0];
  return {minimum,mode:strongest(minimum,preference?.mode??(admin.length?minimum:p.defaultMode))};
}

export function forDevice(p:Protection,id:string,now:number) {
  const state=(at:number)=>{
    const {mode,minimum}=resolve(p,id,null,at);
    const tools={} as Record<Tool,Mode>, floors={} as Record<Tool,Mode>;
    for(const tool of connectors) {
      const effective=resolve(p,id,tool,at);
      tools[tool]=effective.mode;
      floors[tool]=effective.minimum;
    }
    return {mode,minimum,tools,floors};
  };
  const dates=new Set(p.overrides.filter(o=>o.expiresAt&&(!o.deviceId||o.deviceId===id)).map(o=>o.expiresAt!));
  return {revision:p.revision,...state(now),transitions:[...dates].sort().map(at=>({at,...state(Date.parse(at))}))};
}

export async function updateProtection(db:DataSource,workspace:number,actor:{user:number}|{device:string},b:Record<string,unknown>){
  const desktop='device' in actor;
  return db.transaction(async m=>{
    const p=await readProtection(m,workspace,true);
    check(b&&Number.isSafeInteger(b.revision));
    if(b.revision!==p.revision)throw new ConflictException('Settings changed. Refresh before saving.');
    let change:Record<string,unknown>;
    if(!desktop&&Object.hasOwn(b,'defaultMode')){
      exact(b,'revision defaultMode floor');
      check(isMode(b.defaultMode)&&isMode(b.floor)&&level(b.defaultMode)>=level(b.floor));
      p.defaultMode=b.defaultMode;
      p.floor=b.floor;
      change={defaultMode:p.defaultMode,floor:p.floor};
    }else{
      exact(b,desktop?'revision mode tool minutes':'revision mode tool minutes deviceId');
      const deviceId=desktop?actor.device:b.deviceId;
      const {mode,tool,minutes}=b;
      check((deviceId===null||isId(deviceId))&&(tool===null||isTool(tool))&&(deviceId||tool)&&
        (mode===null||isMode(mode))&&(minutes===null||minutes===15||minutes===60||minutes===480));
      if(deviceId){
        const [device]=await m.query(`SELECT id FROM devices WHERE "workspaceId"=$1 AND id=$2 AND "deviceStatus"='ACTIVE' AND "deletedAt" IS NULL FOR SHARE`,[workspace,deviceId]);
        if(!device)throw new NotFoundException();
      }
      const source=desktop?'desktop':'admin';
      const minimum=desktop?resolve(p,actor.device,tool,Date.now()).minimum:p.floor;
      check(mode===null||level(mode)>=level(minimum));
      const expiresAt=minutes===null?null:new Date(Date.now()+minutes*60000).toISOString();
      // Clear affects only the authenticated source and selected scope.
      p.overrides=p.overrides.filter(o=>o.source!==source||o.deviceId!==deviceId||o.tool!==tool||
        (mode!==null&&!!o.expiresAt!==!!expiresAt));
      if(mode!==null)p.overrides.push({source,deviceId,mode,tool,expiresAt});
      check(p.overrides.length<=512);
      change={deviceId,tool,mode,expiresAt};
    }
    p.revision++;
    await m.query('UPDATE workspaces SET protection=$2 WHERE id=$1',[workspace,p]);
    await m.query(`INSERT INTO "audit-logs"("workspaceId","actorUserId","actorType",action,"targetType","targetId",metadata)
      VALUES($1,$2,$3,'protection.changed','protection',$4,$5)`,
      [workspace,desktop?null:actor.user,desktop?'AGENT':'USER',desktop?actor.device:String(workspace),{...change,revision:p.revision}]);
    return {revision:p.revision};
  });
}
