import {owned,plan,commit} from '/opt/privacy-first-agent/resources/app/connected/config.mjs';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
const id='antigravity';
export function toggle(on){
 if(typeof on!=='boolean')throw Error();
 if(on||owned(id)) commit([plan(id,!on)]);
 const active=owned(id);
 if(active&&!plan(id).healthy)throw Error();
 return active;
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
 const ask=(...args)=>spawnSync('/usr/bin/zenity',['--title=Privacy First · Antigravity','--no-markup',...args],{encoding:'utf8'});
 try{
  const on=owned(id);const ready=existsSync(join(process.env.PFAI_STATE_DIR,'hook-session.json'));
  const selection=ask('--list','--width=530','--height=340',`--text=AGY hook: ${on?'Configured':'Off'} · Agent session: ${ready?'Present':'Unavailable'}\nTurning the hook off stops AGY checks, masking and activity reporting. Other tools are unchanged.`, '--column=Action','Start or repair work mode','Start strict project mode','Turn AGY hook ON','Turn AGY hook OFF');
  if(selection.status!==0)process.exit(0);
  const action=selection.stdout.trim();
  if(action.startsWith('Start')){
   const work=action.includes('work mode');
   if(ask('--question','--default-cancel',`--text=Restart protection with the test project and encrypted 24-hour vault? ${work?'Includes filtered folder discovery and scanned GitHub search schemas.':'Only project operations are supported.'} Does not change your hook setting.`).status!==0)process.exit(0);
   if(spawnSync('/bin/bash',[join(process.env.HOME,'.local/opt/privacy-work-150/launch.sh'),work?'work':'strict'],{stdio:'ignore'}).status!==0)throw Error();
   ask('--info','--text=Agent session started. Check status in Privacy First. Restart AGY.');
  }else{
   const enable=action==='Turn AGY hook ON';
   if(!enable&&action!=='Turn AGY hook OFF')throw Error();
   if(enable&&!ready){ask('--warning','--text=Start work mode first.');process.exit(1)}
   if(ask('--question','--default-cancel','--text='+(enable?'Install the Privacy First user hook? Actions may be blocked when offline.':'Remove only the Privacy First AGY hook? AGY will no longer be protected. Restart AGY afterwards.')).status!==0)process.exit(0);
   if(toggle(enable)!==enable)throw Error();
   ask('--info',`--text=Privacy First AGY hook is ${enable?'ON':'OFF'}. Restart AGY to apply.`);
  }
 }catch{ask('--error','--text=Could not verify the change. Check the agent and hook configuration before continuing.');process.exitCode=1}
}
