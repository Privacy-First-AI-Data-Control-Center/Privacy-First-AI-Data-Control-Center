import {randomUUID,randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {statSync,realpathSync} from 'node:fs';
import {LocalVault} from '../dist/security/local-vault.js';
import {approvedRequest} from '../dist/security/secret-broker.js';
import {ConfigService} from '../dist/config/config.service.js';
import {buildServer} from '../dist/server/http-server.js';
import {OsCredentialKeyProvider} from '../dist/security/key-provider.js';
import {QueueService} from '../dist/queue/queue.service.js';
export function endpoint(input){
 const url=new URL(input.trim());
 const local=['127.0.0.1','localhost','[::1]'].includes(url.hostname);
 if((url.protocol!=='https:'&&!(local&&url.protocol==='http:'))||url.username||url.password||url.search||url.hash||!['/','/api/v1','/api/v1/'].includes(url.pathname))throw Error('Invalid server address');
 return url.origin+'/api/v1';
}
async function post(base,path,body,headers={}){
 const response=await fetch(endpoint(base)+'/agent/'+path,{method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
 if(!response.ok)throw Error('Request refused');
 return response.json();
}
export async function pair(address,code,platform='windows'){
 if(!['windows','linux'].includes(platform))throw Error('Unsupported platform');
 const base=endpoint(address);const installationId=(platform==='linux'?'linux-':'win-')+randomUUID();
 if(!/^pfai_enroll_[a-f0-9]{64}$/.test(code))throw Error('Invalid enrollment code');
 const result=await post(base,'enrollments/complete',{installationId,enrollmentToken:code,agentVersion:'1.0.0',platform});
 const {deviceId,workspaceId,agentCredential}=result;
 if(result.success!==true||result.installationId!==installationId||!Number.isSafeInteger(workspaceId)||workspaceId<1||typeof deviceId!=='string'||!/^\d+$/.test(deviceId)||!/^pfai_dev_[a-f0-9]{64}$/.test(agentCredential))throw Error('Invalid enrollment response');
 return {base,deviceId,workspaceId,agentCredential,installationId,webhook:randomBytes(32).toString('hex')};
}
export async function heartbeat(p){
 const data=await post(p.base,'heartbeat',{installationId:p.installationId,agentVersion:'1.0.0'},{Authorization:'Bearer '+p.agentCredential,'x-agent-device-id':p.deviceId});
 if(data.acknowledged!==true||data.command==='SHUTDOWN')throw Error('Heartbeat refused');
}
import {fileURLToPath} from 'node:url';
import {existsSync} from 'node:fs';
import {ActivityWorker} from '../dist/privacy/activity-worker.js';
function localDetector(){
 if(process.platform!=='linux')return undefined;
 const root=fileURLToPath(new URL('../',import.meta.url));
 if(existsSync(join(root,'desktop/release-config.json'))||existsSync(join(root,'detector'))){
  return new ActivityWorker(join(root,'detector/python/bin/python3'),join(root,'detector/activity_scan.py'),join(root,'detector/model'));
 }
 if(existsSync(join(root,'src/privacy/activity_scan.py')))return new ActivityWorker(join(root,'.venv/bin/python'),join(root,'src/privacy/activity_scan.py'),join(root,'pii_secret_bundle/onnx_fp32'));
}
export async function start(p,dir,store,port=43127){
 const dbPath=join(dir,'queue-'+p.installationId+'.db');
 const configService=new ConfigService({env:{NODE_ENV:'production',HOST:'127.0.0.1',PORT:String(port||43127),LOG_LEVEL:'silent',LOCAL_WEBHOOK_TOKEN:p.webhook,BACKEND_BASE_URL:endpoint(p.base),AGENT_DEVICE_ID:p.deviceId,AGENT_WORKSPACE_ID:String(p.workspaceId),AGENT_CREDENTIAL_TOKEN:p.agentCredential,SQLITE_DB_PATH:dbPath}});
 const queueService=new QueueService({dbPath,installationId:p.deviceId,keyProvider:new OsCredentialKeyProvider({store}),maxCapacity:5000});
 if(queueService.getLockState().state!=='UNLOCKED')throw Error('Queue locked');
 const activityScanner=localDetector();
 const strictWrites=process.env.PFAI_STRICT_WRITES==='1';
 const protectedRoot=process.env.PFAI_AGY_PROJECT;
 let server,vault;
 const selective=process.env.PFAI_AGY_SELECTIVE==='1';
 try{
   if(process.env.PFAI_AGY_VAULT==='1'){
     if(!selective||!protectedRoot||realpathSync(protectedRoot)!==protectedRoot||!p.installationId||!p.workspaceId||!p.deviceId)throw Error('Missing scope');
     const {dev,ino}=statSync(protectedRoot,{bigint:true});
     const scope=JSON.stringify([endpoint(p.base),String(p.workspaceId),String(p.deviceId),p.installationId,protectedRoot,String(dev),String(ino)]);
     vault=new LocalVault(join(dir,'vault'),scope,store);
   }
   server=await buildServer({configService,queueService,activityScanner,strictWrites,protectedRoot,selective,vault});
 }
 catch(e){vault?.close();activityScanner?.close();queueService.close();throw e;}
 if(vault){
   const active=()=>server.vaultActive()&&server.server.listening;
   const check=()=>{if(!active())throw Error('Vault locked')};
   Object.defineProperty(server,'privateVault',{value:Object.freeze({
     list:()=>{check();return vault.list()},
     put:(kind,value,ttl)=>{check();return vault.put(kind,value,ttl)},
     restore:text=>{check();return vault.restore(text)},
     revoke:token=>vault.revoke(token),remove:token=>vault.remove(token),
     request:(token,service)=>approvedRequest(vault,token,service,active),
   })});
   server.addHook('onClose',async()=>vault.close());
 }
 try{await activityScanner?.warm();await server.listen({host:'127.0.0.1',port});return server}catch(e){await server.close();throw e}
}