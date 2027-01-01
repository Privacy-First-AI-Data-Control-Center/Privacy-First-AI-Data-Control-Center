import {randomUUID,randomBytes} from 'node:crypto';
import {join} from 'node:path';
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
export async function start(p,dir,store,port=43127){
 const dbPath=join(dir,'queue-'+p.installationId+'.db');
 const configService=new ConfigService({env:{NODE_ENV:'production',HOST:'127.0.0.1',PORT:String(port||43127),LOG_LEVEL:'silent',LOCAL_WEBHOOK_TOKEN:p.webhook,BACKEND_BASE_URL:endpoint(p.base),AGENT_DEVICE_ID:p.deviceId,AGENT_WORKSPACE_ID:String(p.workspaceId),AGENT_CREDENTIAL_TOKEN:p.agentCredential,SQLITE_DB_PATH:dbPath}});
 const queueService=new QueueService({dbPath,installationId:p.deviceId,keyProvider:new OsCredentialKeyProvider({store}),maxCapacity:5000});
 if(queueService.getLockState().state!=='UNLOCKED')throw Error('Queue locked');
 const server=await buildServer({configService,queueService});
 try{await server.listen({host:'127.0.0.1',port});return server}catch(e){await server.close();throw e}
}
