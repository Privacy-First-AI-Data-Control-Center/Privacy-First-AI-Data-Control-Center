import {execFileSync,spawn} from 'node:child_process';
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {homedir} from 'node:os';
import {pair,heartbeat,start,endpoint} from '../windows/pair.mjs';

const helper=fileURLToPath(new URL('./keyring.py',import.meta.url));
const secret=(action,slot,input='')=>execFileSync('/usr/bin/python3',['-I',helper,action,slot],
 {encoding:'utf8',input,stdio:['pipe','pipe','ignore'],timeout:60000});
export const store={
 name:'Ubuntu Secret Service',
 read(){const data=secret('read','pairing');return data?JSON.parse(data):null},
 clear(){secret('clear','pairing')},
 getSecret(service,key){return secret('read',service+':'+key)||null},
 setSecret(service,key,value){secret('save',service+':'+key,value);return true}
};
const title='--title=Privacy First Agent';
function dialog(args){
 try{return execFileSync('/usr/bin/zenity',[title,'--width=470',...args],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim()}
 catch(e){if(e.status===1)return null;throw e}
}
let active;
const ui={
 async setup(){
  const result=dialog(['--forms','--text=Connect this Ubuntu PC to your trusted control center.\nUse HTTPS for remote servers. On this demo PC use http://127.0.0.1:3000/api/v1\n\nGet a code from Devices → Issue Code. Pairing enables heartbeats and policy sync.',
   '--add-entry=Backend URL','--add-password=One-time code','--separator=|','--ok-label=Continue']);
  if(!result)return null;
  const fields=result.split('|');if(fields.length!==2)throw Error('Invalid input');
  const base=endpoint(fields[0]);
  if(dialog(['--question','--no-markup','--text=Send the one-time code to '+base+'?\nOnly continue if this is your trusted server.','--ok-label=Connect'])===null)return null;
  return [base,fields[1].trim()];
 },
 status(p,port){return new Promise((resolve,reject)=>{
  active=spawn('/usr/bin/zenity',[title,'--info','--no-markup','--width=450','--ok-label=Stop agent',
   `--text=Connected   ·   ${p.base}\n\nWorkspace ${p.workspaceId}   /   Device ${p.deviceId}\nAgent: 127.0.0.1:${port}\nHeartbeat every 30 seconds.\n\nKeep this window open or minimize it. Closing stops the agent. AI tool hooks are not installed.`],{stdio:'ignore'});
  active.on('error',reject);active.on('exit',resolve);
 })}
};
export async function run(view,port=43127){
 process.umask(0o077);
 const dir=join(homedir(),'.local','share','privacy-first-agent');mkdirSync(dir,{recursive:true,mode:0o700});
 let p=store.read();
 if(!p){
  const answer=await view.setup();if(!answer)return;
  p=await pair(...answer,'linux');secret('save','pairing',JSON.stringify(p));
 }
 if(!/^linux-[a-f0-9-]{36}$/.test(p.installationId)||endpoint(p.base)!==p.base)throw Error('Invalid saved pairing');
 await heartbeat(p);
 const server=await start(p,dir,store,port);
 let failed=false;
 const timer=setInterval(async()=>{try{await heartbeat(p)}catch{failed=true;clearInterval(timer);active?.kill()}},30000);
 try{await view.status(p,server.server.address().port)}finally{clearInterval(timer);await server.close()}
 if(failed)throw Error('Authorization lost');
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
 const http=globalThis.fetch;globalThis.fetch=(url,opts)=>http(url,{...opts,redirect:'error'});
 try{
  if(process.argv[2]==='--forget'){
   if(store.read()&&dialog(['--question','--text=Forget this pairing? Revoke the device in the dashboard separately. Encrypted queue files and their keys will remain local.'])!==null)store.clear();
  }else{
   try{await run(ui)}catch(e){
    if(e.code!=='EADDRINUSE')throw e;
    if(dialog(['--question','--text=Port 43127 is already in use. Start this agent on 43128 instead?'])!==null)await run(ui,43128);
   }
  }
 }catch{dialog(['--error','--text=Agent stopped. Check the backend address, code or device authorization, desktop keyring and local port. To pair again, use Forget Privacy First Pairing.']);process.exitCode=1}
}