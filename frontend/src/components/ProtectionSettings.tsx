import { useCallback, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { ApiError, apiClient } from '../lib/api';
import { useRefresh } from '../lib/live';
import { toolNames } from '../lib/tools';
import { Card, CardHeader, CardContent } from './ui';

const mode=z.enum(['normal','moderate','strict']);
type Mode=z.infer<typeof mode>;
const titles={normal:'Normal',moderate:'Moderate',strict:'Strict'};
const tool=z.enum(['antigravity','claude-code','gemini-cli','cursor','codex']);
const device=z.string().regex(/^[1-9]\d*$/);
const revision=z.number().int().nonnegative();
const scope=z.object({deviceId:device.nullable(),tool:tool.nullable(),mode:mode.nullable(),expiresAt:z.iso.datetime().nullable()});
const defaults=z.object({defaultMode:mode,floor:mode});
const version=z.string().regex(/^v\d{1,10}-[a-f0-9]{16}$/);
const schema=z.object({
  version,
  settings:defaults.extend({revision,overrides:z.array(scope.extend({source:z.enum(['admin','desktop'])}))}),
  devices:z.array(z.object({deviceId:device,active:z.boolean(),reportedVersion:version.nullable(),
    sync:z.enum(['applied','failed','stale','pending']).optional(),updatedAt:z.iso.datetime().nullish(),
    desired:z.object({mode,minimum:mode,floors:z.partialRecord(tool,mode),tools:z.partialRecord(tool,mode),transitions:z.array(z.object({at:z.iso.datetime()}))})})),
  history:z.array(z.object({occurredAt:z.iso.datetime(),actorType:z.enum(['USER','AGENT']),
    metadata:z.union([scope.extend({revision}),defaults.extend({revision})])})),
});
type Snapshot=z.infer<typeof schema>;
const control='mt-1 block w-full rounded-lg border border-slate-300 bg-white p-2 text-sm text-slate-900';
const button='rounded-lg bg-teal-800 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50';
const choices=mode.options.map(id=><option key={id} value={id}>{titles[id]}</option>);
const describe=(o:z.infer<typeof scope>)=>[
  o.deviceId?'Device #'+o.deviceId:'All devices',o.tool?toolNames[o.tool]:'All tools',
  o.mode?titles[o.mode]:'Cleared',o.expiresAt?'until '+new Date(o.expiresAt).toLocaleString():''
].filter(Boolean).join(' · ');

export function ProtectionSettings({workspaceId,canManage}:{workspaceId:number;canManage:boolean}){
  const [data,setData]=useState<Snapshot>();
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);
  const [stale,setStale]=useState(false);
  const sequence=useRef(0);
  const locked=useRef(false);
  const path=`/workspaces/${workspaceId}/protection`;
  const load=useCallback(async()=>{
    const id=++sequence.current;
    try{
      const result=schema.parse(await apiClient.request(path));
      if(id!==sequence.current)return;
      setData(result);
      setStale(false);
    }catch{
      if(id===sequence.current)setStale(true);
    }
  },[path]);
  useEffect(()=>{
    void load();
    const offline=()=>{++sequence.current;setStale(true);};
    window.addEventListener('offline',offline);
    return ()=>{++sequence.current;window.removeEventListener('offline',offline);};
  },[load]);
  useRefresh(()=>{if(!locked.current)void load();},10000);
  async function save(fields:object,summary:string){
    if(!canManage||!data||locked.current||stale||!window.confirm(summary))return;
    locked.current=true;
    ++sequence.current;
    setBusy(true);setNotice('');setError('');
    try{
      const current=data.settings.revision;
      const result=await apiClient.request<{revision:number}>(path,{method:'POST',body:{revision:current,...fields}});
      if(result?.revision!==current+1)throw Error();
      setNotice('Saved. Check each device for acknowledgement.');
      setStale(true);
      await load();
    }catch(e){
      setError(e instanceof ApiError&&e.statusCode===409?'Settings changed elsewhere. Refresh and review before saving.':'Could not confirm this change. Refresh and try again.');
      setStale(true);
    }finally{locked.current=false;setBusy(false);}
  }
  return <Card>
    <CardHeader title="Protection modes" subtitle="Custom rules and sensitive data blocks still apply."
      action={<button type="button" disabled={busy} onClick={()=>{setError('');void load();}}>Refresh modes</button>}/>
    <CardContent className="space-y-4 text-sm text-slate-700">
      {error&&<p role="alert" className="text-red-800">{error}</p>}
      {stale&&<p role="status">Status unavailable. Refresh before making changes.</p>}
      {notice&&<p role="status">{notice}</p>}
      {!data&&!stale&&<p role="status">Checking protection…</p>}
      {data&&<>
        <div className="grid gap-2 md:grid-cols-3">
          {mode.options.map((m,i)=><div key={m} className={m===data.settings.defaultMode?'rounded-lg border border-teal-600 bg-teal-50 p-3':'rounded-lg border border-slate-200 p-3'}>
            <strong>{titles[m]}{m===data.settings.defaultMode?' · Default':''}</strong>
            <p className="mt-1 text-xs leading-relaxed">{['Filtered discovery includes ordinary filenames.','Scanned discovery hides files at the home level.','Approved project only. Blocks detected personal data.'][i]}</p>
          </div>)}
        </div>
        <p>Minimum · {titles[data.settings.floor]}. Normal and Moderate mask personal data on supported rewrites and deny it otherwise. Discovery never grants file access.</p>
        {canManage?<Editor key={data.settings.revision} data={data} save={save} disabled={busy||stale}/>:<p>Only owners and admins can change protection here. You can review settings and history.</p>}
        {data.settings.overrides.map((o,i)=><p key={i}>{o.source==='admin'?'Admin':'Desktop'} · {describe(o)}</p>)}
        <section className="space-y-2">
          <h3 className="font-semibold">Device policy · {data.version}</h3>
          {!data.devices.length&&<p>No active devices enrolled.</p>}
          {data.devices.map(d=>{
            const status=busy||stale||!d.sync?'Unverified':d.sync==='failed'?'Failed':d.sync==='stale'?'Stale':
              d.sync==='applied'&&d.active&&d.reportedVersion===data.version?'Active':'Pending';
            return <article key={d.deviceId} className="rounded-lg bg-slate-50 p-3">
              <div className="flex flex-wrap justify-between gap-2"><b>Device #{d.deviceId}</b>
                <strong className={status==='Active'?'text-teal-800':status==='Failed'?'text-red-800':'text-amber-800'}>{status} · {titles[d.desired.mode]}</strong>
              </div>
              <p className="mt-1 text-xs">Last report · {d.updatedAt?new Date(d.updatedAt).toLocaleString():'Unavailable'}</p>
              {status==='Failed'&&<p>Sync failed. Check the agent’s connection and retry sync on the device.</p>}
              {status==='Stale'&&<p>Policy or heartbeat is stale. Reconnect the agent, then refresh modes.</p>}
              <p className="mt-1 text-xs">Device minimum · {titles[d.desired.minimum]}</p>
              <div className="mt-2 grid gap-2 text-xs lg:grid-cols-2">
                {tool.options.map(t=>d.desired.tools[t]&&<span key={t}>{toolNames[t]} · {titles[d.desired.tools[t]]} (minimum {d.desired.floors[t]?titles[d.desired.floors[t]]:'unknown'})</span>)}
              </div>
              <p className="mt-1 text-xs">Reported version · {d.reportedVersion??'None'}</p>
              {d.desired.transitions[0]&&<p>Next expiry · {new Date(d.desired.transitions[0].at).toLocaleString()}</p>}
            </article>;
          })}
          <p className="text-xs">Modes shown are targets. Active means the agent reported this exact version applied within the last two minutes at refresh. Check tool configuration separately.</p>
        </section>
        <details><summary className="cursor-pointer font-semibold">Protection history</summary>
          {!data.history.length&&<p>No changes recorded.</p>}
          {data.history.map(({metadata:m,actorType,occurredAt})=><p className="mt-2 text-xs" key={m.revision}>
            {new Date(occurredAt).toLocaleString()} · {actorType==='AGENT'?'Desktop':'Admin'} · {'mode' in m?describe(m):`Default ${titles[m.defaultMode]} · Minimum ${titles[m.floor]}`}
          </p>)}
        </details>
      </>}
    </CardContent>
  </Card>;
}
// Mirror Nest protection.resolve for estimates only. Acknowledgements always come from the server.
function previewMode(settings:Snapshot['settings'],id:string,slug:string,at:number){
  let minimum=settings.floor;
  let admin=false;
  let preference:Mode|undefined;
  let rank=-1;
  const stronger=(a:Mode,b:Mode)=>mode.options.indexOf(a)>mode.options.indexOf(b)?a:b;
  for(const o of settings.overrides){
    if(!o.mode||(o.deviceId&&o.deviceId!==id)||(o.tool&&o.tool!==slug)||
      (o.expiresAt&&Date.parse(o.expiresAt)<=at))continue;
    if(o.source==='admin'){
      admin=true;
      minimum=stronger(minimum,o.mode);
    }else{
      const weight=(o.tool?2:0)+(o.expiresAt?1:0);
      if(weight>rank){rank=weight;preference=o.mode;}
    }
  }
  return {minimum,effective:stronger(minimum,preference??(admin?minimum:settings.defaultMode))};
}

function Editor({data,save,disabled}:{data:Snapshot;save:(fields:object,summary:string)=>Promise<void>;disabled:boolean}){
  const [defaultMode,setDefault]=useState(data.settings.defaultMode);
  const [floor,setFloor]=useState(data.settings.floor);
  const [deviceId,setDevice]=useState('');
  const [toolId,setTool]=useState('');
  const [override,setOverride]=useState<Mode>('strict');
  const [duration,setDuration]=useState('');
  const below=(m:Mode,min:Mode)=>mode.options.indexOf(m)<mode.options.indexOf(min);
  const selection={deviceId:deviceId||null,tool:toolId||null};
  const target=[deviceId?'Device #'+deviceId:'All devices',toolId?toolNames[toolId]:'All tools'].join(' · ');
  const scopeMissing=!deviceId&&!toolId;
  const changed=defaultMode!==data.settings.defaultMode||floor!==data.settings.floor;
  const now=Date.now();
  const end=now+Number(duration)*60000;
  const proposed={...data.settings,overrides:[
    ...data.settings.overrides.filter(o=>o.source!=='admin'||o.deviceId!==selection.deviceId||
      o.tool!==selection.tool||Boolean(o.expiresAt)!==Boolean(duration)),
    {source:'admin' as const,deviceId:selection.deviceId,tool:toolId?tool.parse(toolId):null,
      mode:override,expiresAt:duration?new Date(end).toISOString():null},
  ]};
  return <fieldset disabled={disabled} className="space-y-3">
    <legend className="font-semibold">Workspace settings</legend>
    <div className="grid items-end gap-3 sm:grid-cols-3">
      <label>Workspace default<select className={control} value={defaultMode} onChange={e=>setDefault(mode.parse(e.target.value))}>{choices}</select></label>
      <label>Minimum mode<select className={control} value={floor} onChange={e=>setFloor(mode.parse(e.target.value))}>{choices}</select></label>
      <button type="button" className={button} disabled={disabled||!changed||below(defaultMode,floor)}
        onClick={()=>void save({defaultMode,floor},`Set workspace default to ${titles[defaultMode]} and minimum to ${titles[floor]}?`)}>Save defaults</button>
    </div>
    {below(defaultMode,floor)&&<p role="alert">Choose a default at or above the minimum.</p>}
    <h3 className="font-semibold">Device and tool overrides</h3>
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <label>Device<select className={control} value={deviceId} onChange={e=>setDevice(e.target.value)}>
        <option value="">All devices</option>{data.devices.map(d=><option key={d.deviceId} value={d.deviceId}>Device #{d.deviceId}</option>)}</select></label>
      <label>Tool<select className={control} value={toolId} onChange={e=>setTool(e.target.value)}>
        <option value="">All tools</option>{tool.options.map(t=><option key={t} value={t}>{toolNames[t]}</option>)}</select></label>
      <label>Override mode<select className={control} value={override} onChange={e=>setOverride(mode.parse(e.target.value))}>{choices}</select></label>
      <label>Duration<select className={control} value={duration} onChange={e=>setDuration(e.target.value)}>
        <option value="">Until cleared</option><option value="15">15 minutes</option><option value="60">1 hour</option><option value="480">8 hours</option></select></label>
    </div>
    <p className="text-xs">Select a device, a tool or both. The strongest applicable admin minimum wins.</p>
    {!scopeMissing&&(below(override,data.settings.floor)?<p role="alert">Choose an override at or above the saved minimum ({titles[data.settings.floor]}).</p>:
      <section aria-label="Override preview" className="space-y-2 rounded-lg bg-teal-50 p-3 text-sm">
        <h4 className="font-semibold">Override preview · {target}</h4>
        <p>Estimate using saved defaults. An admin override replaces the default, not the minimum. Desktop preferences can be stricter. Hard blocks still apply.</p>
        {!data.devices.length&&<p>No enrolled devices to preview.</p>}
        <ul className="max-h-56 space-y-2 overflow-auto text-xs" tabIndex={0}>
          {data.devices.filter(d=>!deviceId||d.deviceId===deviceId).map(d=>tool.options.filter(t=>!toolId||toolId===t).map(t=>{
            const result=previewMode(proposed,d.deviceId,t,now);
            return <li key={`${d.deviceId}-${t}`}>Device #{d.deviceId} · {toolNames[t]} · <b>{titles[result.effective]}</b> (minimum {titles[result.minimum]})
              {duration&&<span className="block">After {duration} minutes: {titles[previewMode(proposed,d.deviceId,t,end).effective]}</span>}
            </li>;
          }))}
        </ul>
      </section>)}
    <div className="flex flex-wrap gap-3">
      <button type="button" className={button} disabled={disabled||scopeMissing||below(override,data.settings.floor)}
        onClick={()=>void save({...selection,mode:override,minutes:duration?Number(duration):null},`Set ${target} to ${titles[override]} ${duration?'for '+duration+' minutes':'until cleared'}?`)}>Save override</button>
      <button type="button" disabled={disabled||scopeMissing||!data.settings.overrides.some(o=>o.source==='admin'&&o.deviceId===selection.deviceId&&o.tool===selection.tool)}
        onClick={()=>void save({...selection,mode:null,minutes:null},`Clear all admin overrides for ${target}?`)}>Clear override</button>
    </div>
  </fieldset>;
}
