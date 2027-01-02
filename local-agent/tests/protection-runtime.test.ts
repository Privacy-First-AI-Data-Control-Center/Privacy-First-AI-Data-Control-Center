import Fastify from 'fastify';
import { chmodSync, linkSync, unlinkSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { ConfigService } from '../src/config/config.service.js';
import { ClaudeCodeHookHandler } from '../src/connectors/claude-code/hook-handler.js';
import { EventProcessor } from '../src/events/event-processor.js';
import { PolicyEngineService } from '../src/policy/policy-engine.service.js';
import { ProtectedProject } from '../src/policy/protected-project.js';
import { registerClaudeCodeRoute } from '../src/server/routes/claude-code.route.js';

const protocol=await import(new URL('../connected/protocol.mjs',import.meta.url).href);
const tools=(mode:string)=>({antigravity:mode,'claude-code':mode,'gemini-cli':mode,cursor:mode,codex:mode});
const state=(mode:string)=>({mode,minimum:'normal',tools:tools(mode),floors:tools('normal')});
const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{while(cleanup.length)await cleanup.pop()!();vi.unstubAllEnvs();});
async function runtime(scoped=true){
  const home=mkdtempSync(join(tmpdir(),'fixture.'));
  vi.stubEnv('HOME',home);
  const root=join(home,'approved');
  mkdirSync(root,{mode:0o700});
  mkdirSync(join(home,'Studies','Course Work','Privacy Project'),{recursive:true});
  for(const n of ['secret folder','keys','payroll','Restricted','Sample Person','.aws'])mkdirSync(join(home,n));
  writeFileSync(join(home,'overview.txt'),'hidden');
  symlinkSync(root,join(home,'alias'));
  const project=scoped?new ProtectedProject(root,true):undefined;
  const app=Fastify();
  cleanup.push(async()=>{await app.close();project?.close();rmSync(home,{recursive:true,force:true});});
  let now=Date.now(), data:Record<string,unknown>={};
  let offline=false;
  const approval=vi.fn();
  const engine=new PolicyEngineService({managed:true,workspaceId:7,deviceId:'42',now:()=>now,
    backendClient:{fetchActivePolicies:async()=>offline?{ok:false}:{ok:true,data},approval} as never});
  const scanner={ready:true,close(){},mask:async(text:string)=>text.replace('qa@example.com','[PRIVATE]'),
    scan:vi.fn(async(values:string[])=>{
      const text=values.join('\n');
      const modelCategories=text.includes('qa@example.com')?['EMAIL']:text.includes('Sample Person')?['PERSON']:text.includes('password=')?['PASSWORD']:[];
      return {modelStatus:'onnx',modelCategories,modelCount:modelCategories.length,auditMaskCount:0,modelLatencyMs:1};
    })};
  const queue=vi.fn(()=>({eventId:'event',dedupeKey:'key',enqueued:true,duplicate:false}));
  const hookHandler=new ClaudeCodeHookHandler({managed:true,eventProcessor:new EventProcessor({queueService:{enqueue:queue} as never})});
  const token='synthetic-only-webhook';
  await registerClaudeCodeRoute(app,{configService:new ConfigService({env:{NODE_ENV:'test',LOCAL_WEBHOOK_TOKEN:token}}),
    project,activityScanner:scanner,hookHandler,policyEngine:engine});
  let revision=0;
  const sync=async(mode:string,changes:object={},patch:object={})=>{
    revision++;
    data={schemaVersion:2,version:'v'+revision+'-1234567890abcdef',issuedAt:new Date(++now).toISOString(),
      expiresAt:new Date(now+3600000).toISOString(),workspaceId:7,deviceId:'42',total:1,
      protection:{revision,...state(mode),transitions:[],...changes},
      policies:[{id:1,name:'test',priority:1,status:'ACTIVE',rules:[
        {id:1,ruleType:'file',condition:{filePatterns:['Restricted','banned']},effect:'BLOCK'},
        {id:3,ruleType:'content',condition:{keywords:['internalcourse']},effect:'BLOCK'},
        {id:4,ruleType:'file',condition:{tools:['Bash'],filePatterns:['Drafts']},effect:'BLOCK'},
        {id:2,ruleType:'tool',condition:{tools:['Bash','Read','Write','Upload','Delete']},effect:'ALLOW'},
      ]}],...patch};
    return (await engine.syncFromBackend()).ok;
  };
  const hook=async(payload:object,connector='antigravity')=>(await app.inject({method:'POST',url:'/hooks/'+connector,headers:{'x-webhook-token':token},payload})).json();
  const native=async(name:string,args:object,cwd=home)=>{
    const raw={hookEventName:'PreToolUse',toolCall:{name,args},cwd};
    const body=await hook(protocol.normalize('antigravity',raw,false));
    const result=protocol.decision('antigravity',body.status==='accepted'?202:200,body,raw);
    return protocol.output('antigravity',result,raw);
  };
  const shell=(CommandLine:string,cwd=home)=>native('run_command',{CommandLine,Cwd:cwd},cwd);
  return {scope:(app as unknown as {localReadScope:unknown}).localReadScope,project,lastCheck:()=>(app as unknown as {lastAgyCheck?:string}).lastAgyCheck,publish:(mode:string)=>{data={...data,version:'v'+(++revision)+'-1234567890abcdef',issuedAt:new Date(++now).toISOString(),protection:{revision,...state(mode),transitions:[]}}},home,root,sync,engine,hook,native,shell,scanner,queue,approval,setOffline:(v:boolean)=>offline=v,advance:(ms:number)=>now+=ms};
}
it('refuses cross-folder snapshots when the preview destination is blocked',async()=>{
 const r=await runtime();await r.sync('moderate');r.project!.allowComputer();
 const dir=join(r.home,'.state');mkdirSync(dir,{mode:0o700});vi.stubEnv('PFAI_STATE_DIR',dir);
 const Path=join(r.home,'guide.md');writeFileSync(Path,'Hello',{mode:0o644});
 expect((await r.native('read_file',{Path})).decision).toBe('allow');
 writeFileSync(join(dir,'agy-rules.json'),JSON.stringify({revision:1,folders:[r.root],commands:[]}),{mode:0o600});
 const blocked=await r.native('read_file',{Path});expect(blocked.decision).toBe('deny');expect(blocked.overwrite).toBeUndefined();
});
it('pauses computer reads and extended searches on failed sync, then resumes on fresh policy',async()=>{
 const r=await runtime();await r.sync('moderate');r.project!.allowComputer();
 const Path=join(r.home,'guide.md');writeFileSync(Path,'Hello',{mode:0o644});
 const read=()=>r.native('read_file',{Path});const find=()=>r.shell('find / -type f -name guide.md');
 expect((await read()).decision).toBe('allow');expect((await find()).decision).toBe('allow');
 r.setOffline(true);const reply=await read();expect(r.engine.status().sync).toBe('failed');
 expect(reply.decision).toBe('deny');expect((await find()).decision).toBe('deny');
 r.setOffline(false);expect((await read()).decision).toBe('allow');
});
it('removes persisted computer access even after the preview directory becomes unsafe',async()=>{
 const r=await runtime();const dir=join(r.home,'.state');mkdirSync(dir,{mode:0o700});
 const open=()=>new ProtectedProject(r.root,true,undefined,{dir,scope:'a'.repeat(64)});
 const p=open();try{p.allowComputer();chmodSync(r.root,0o755);expect(p.active()).toBe(false);
  expect(()=>p.selectReadFolder(null)).not.toThrow();
 }finally{p.close();chmodSync(r.root,0o700);}
 const other=open();try{expect(other.computerEnabled).toBe(false);}finally{other.close();}
});
it('Moderate computer access scans across folders without project selection and switches instantly to Strict',async()=>{
 const r=await runtime();await r.sync('moderate');
 const stateDir=join(r.home,'.state');mkdirSync(stateDir,{mode:0o700});vi.stubEnv('PFAI_STATE_DIR',stateDir);
 const course=join(r.home,'Studies','Course Work','Privacy Project');
 for(const p of [join(r.home,'Studies'),join(r.home,'Studies','Course Work'),course])chmodSync(p,0o755);
 const another=join(r.home,'Work');mkdirSync(another,{mode:0o755});
 const doc=join(course,'guide.md'),mixed=join(another,'notes.txt');
 writeFileSync(doc,'Course status: Active',{mode:0o644});writeFileSync(mixed,'Contact qa@example.com',{mode:0o644});
 const read=(Path:string)=>r.native('read_file',{Path},r.home);
 const initial=await read(doc);expect(initial.decision).toBe('deny');
 expect(initial.reason).toContain('privacy-project computer');expect(initial.reason).not.toContain('privacy-project .');
 expect((await r.native('read_file',{Path:doc,extra:'bad'})).reason).toMatch(/format/);
 const {serveProjects,requestProject}=await import(new URL('../desktop/project-control.mjs',import.meta.url).href);
 const channel=await serveProjects(stateDir,()=>r.scope);
 try{
  const ask=(op:string,fields={})=>requestProject(stateDir,{op,...fields});
  expect((await ask('computer')).ok).toBe(false);
  expect((await ask('computer',{confirm:true,folder:r.home})).ok).toBe(false);
  expect((await ask('computer',{confirm:true})).ok).toBe(true);
  expect((await ask('status')).computer).toBe(true);
  expect(r.project!.readFolder).toBe(null);
  const a=await read(doc);expect(a.decision).toBe('allow');expect(a.overwrite.Path).not.toBe(doc);
  expect(readFileSync(a.overwrite.Path,'utf8')).toBe('Course status: Active');
  expect(readFileSync((await read(mixed)).overwrite.Path,'utf8')).toBe('Contact [PRIVATE]');
  expect(readFileSync(mixed,'utf8')).toBe('Contact qa@example.com');
  for(const [name,body] of [['.env','fake'],['access.txt','password=synthetic'],['banned.md','plain'],['private.md','plain'],['blocked.md','internalcourse']]){
   const path=join(another,name);writeFileSync(path,body,{mode:0o644});expect((await read(path)).decision).toBe('deny');
  }
  expect((await read('/etc/hosts')).decision).toBe('deny');
  expect((await read(join(r.home,'alias','guide.md'))).decision).toBe('deny');
  expect((await r.native('write_file',{Path:join(another,'more.txt'),Content:'new'})).decision).toBe('deny');
  writeFileSync(join(stateDir,'agy-rules.json'),JSON.stringify({revision:1,folders:[another],commands:[]}),{mode:0o600});
  expect((await read(mixed)).decision).toBe('deny');expect((await read(doc)).decision).toBe('allow');
  r.publish('strict');expect((await read(doc)).decision).toBe('deny');
  r.publish('moderate');expect((await read(doc)).decision).toBe('allow');
  const original=r.scanner.scan.getMockImplementation()!;
  r.scanner.scan.mockImplementationOnce(async v=>{await ask('off');return original(v);});
  expect((await read(doc)).decision).toBe('deny');expect((await ask('status')).computer).toBe(false);
  expect(()=>readFileSync(a.overwrite.Path)).toThrow();
 }finally{channel.close();}
});
it('computer access supports filtered find / and file searches, including names outside standard project trees',async()=>{
 const r=await runtime();await r.sync('moderate');
 const dir=join(r.home,'Examples');mkdirSync(dir,{mode:0o755});
 for(const file of ['guide.md','banned.md','password.md','.hidden.md','Sample Person.md'])writeFileSync(join(dir,file),'Hello',{mode:0o644});
 symlinkSync(join(dir,'guide.md'),join(dir,'alias.md'));
 const command='find / -type f -iname "*.md" 2>/dev/null | head -n 50';
 expect((await r.shell(command)).decision).toBe('deny');
 r.project!.allowComputer();
 for(const c of [command,'find ~ -maxdepth 4 -type f -name "*.md"','find / -name "guide.md"']){
  const text=(await r.shell(c)).overwrite?.CommandLine;
  expect(text,c).toContain('Examples/guide.md');
  expect(text).not.toMatch(/banned|password|hidden|Sample Person|alias/);
 }
 expect((await r.shell('find ~ -maxdepth 4 -type d')).overwrite?.CommandLine).not.toContain('guide.md');
 const course=join(r.home,'STUDY','10th Semester','Advance web technologies','Project','Course Code');
 mkdirSync(course,{recursive:true,mode:0o755});writeFileSync(join(course,'README.md'),'Course notes',{mode:0o644});
 for(const c of ['find / -type f -iname "README.md"','find ~ -maxdepth 8 -name "README.md"']){
   expect((await r.shell(c)).overwrite?.CommandLine,c).toContain('Course Code/README.md');
 }
 for(const c of ['find /etc -type f','find / -type f -exec id','find / -type f -delete','cat ~/Examples/guide.md'])expect((await r.shell(c)).decision).toBe('deny');
 r.publish('strict');expect((await r.shell(command)).decision).toBe('deny');
});
it('computer access persists only for the consenting owner device and expires on revocation',async()=>{
 const r=await runtime();
 const dir=join(r.home,'.state');mkdirSync(dir,{mode:0o700});
 const owner={dir,scope:'1'.repeat(64)};
 const open=(state=owner)=>new ProtectedProject(r.root,true,undefined,state);
 const a=open();a.allowComputer(true);expect(a.computerEnabled).toBe(true);a.close();
 const b=open(),c=open({...owner,scope:'2'.repeat(64)});
 expect(b.computerEnabled).toBe(true);expect(c.computerEnabled).toBe(false);
 const file=join(dir,'computer-reads-'+owner.scope+'.json');
 expect(readFileSync(file,'utf8')).not.toContain(r.home);
 chmodSync(file,0o644);expect(b.computerEnabled).toBe(false);chmodSync(file,0o600);
 b.selectReadFolder(null);const fresh=open();expect(fresh.computerEnabled).toBe(false);
 b.close();c.close();fresh.close();
});
it('grants a CLI project through the owner channel, not cwd or the native tool',async()=>{
 const r=await runtime();await r.sync('moderate');
 const dir=join(r.home,'Studies','Course Work','Privacy Project');chmodSync(dir,0o755);
 const Path=join(dir,'guide.md');writeFileSync(Path,'Normal work',{mode:0o644});
 const read=()=>r.native('read_file',{Path},dir);
 expect((await read()).reason).toMatch(/privacy-project/);
 const {serveProjects,requestProject}=await import(new URL('../desktop/project-control.mjs',import.meta.url).href);
 const channel=await serveProjects(r.home,()=>r.scope);
 try{
  const ask=(op:string,fields={})=>requestProject(r.home,{op,...fields});
  expect((await ask('select',{folder:dir})).ok).toBe(false);
  expect((await ask('select',{folder:r.home,confirm:true})).ok).toBe(false);
  expect((await ask('select',{folder:dir,confirm:true})).ok).toBe(true);
  const doc=await read();expect(doc.decision).toBe('allow');expect(doc.overwrite.Path).not.toBe(Path);
  expect(readFileSync(doc.overwrite.Path,'utf8')).toBe('Normal work');
  expect((await ask('status')).active).toBe(true);
  expect((await r.native('write_file',{Path,Content:'no'})).decision).toBe('deny');
  r.publish('strict');expect((await read()).decision).toBe('deny');
  expect((await ask('select',{folder:dir,confirm:true})).ok).toBe(false);
  expect((await ask('off')).ok).toBe(true);r.publish('moderate');expect((await read()).decision).toBe('deny');
  expect(()=>readFileSync(doc.overwrite.Path)).toThrow();
 }finally{channel.close();}
});
it('CLI project: optional local restore is bound to this file version and owner code, never a tool result',async()=>{
 const r=await runtime();await r.sync('moderate');
 const folder=join(r.home,'Studies','Course Work','Privacy Project');chmodSync(folder,0o755);
 const Path=join(folder,'notes.md');writeFileSync(Path,'Mail qa@example.com',{mode:0o644});
 const read=()=>r.native('read_file',{Path});
 Object.assign(r.scanner,{spans:async()=>[{kind:'EMAIL',start:5,end:19}]});
 const {serveProjects,requestProject}=await import(new URL('../desktop/project-control.mjs',import.meta.url).href);
 const channel=await serveProjects(r.home,()=>r.scope);
 try{
  const ask=(op:string,fields={})=>requestProject(r.home,{op,...fields});
  const selection=await ask('select',{folder,confirm:true,restore:true});expect(selection.ok).toBe(true);
  const doc=await read();expect(doc.decision).toBe('allow');
  const masked=readFileSync(doc.overwrite.Path,'utf8');expect(masked).toMatch(/^Mail \[\[PRIVATE_EMAIL_[0-9a-f]{32}\]\]$/);
  const token=masked.slice(5),code=selection.code;
  const reveal=()=>ask('locate',{token,code});
  expect((await ask('locate',{token,code:'invalid'})).ok).toBe(false);
  expect((await ask('locate',{token:token.replace('EMAIL','PASSWORD'),code})).ok).toBe(false);
  const location=await reveal();expect(location).toMatchObject({ok:true,folder,target:Path,start:5,end:19});
  expect(JSON.stringify(location)).not.toContain('@');
  const publicData=JSON.stringify([doc,r.queue.mock.calls,await ask('status')]);
  for(const s of [token,code,'qa@example.com'])expect(publicData).not.toContain(s);
  const now=Date.now();const clock=vi.spyOn(Date,'now').mockReturnValue(now+900001);
  try{expect((await reveal()).ok).toBe(false);}finally{clock.mockRestore();}
  expect((await reveal()).ok).toBe(true);
  writeFileSync(Path,'Mail replacement');expect((await reveal()).ok).toBe(false);
  await ask('off');expect((await reveal()).ok).toBe(false);
 }finally{channel.close();}
});
it('reports managed content denials without blaming the scanner; skips expensive credential passes',async()=>{
 const r=await runtime();await r.sync('moderate');
 const dir=join(r.home,'Studies','Course Work','Privacy Project');chmodSync(dir,0o755);
 const Path=join(dir,'guide.md');r.project!.selectReadFolder(dir);
 writeFileSync(Path,'internalcourse',{mode:0o644});
 expect((await r.native('read_file',{Path})).reason).toMatch(/policy|restricted|sensitive content/);
 writeFileSync(Path,'password=synthetic');
 expect((await r.native('read_file',{Path})).decision).toBe('deny');
 expect(r.scanner.scan.mock.calls.flat(2)).not.toContain('password=synthetic');
});
it('a desktop-selected folder grants additional read-only snapshots; scope is revocable',async()=>{
 const r=await runtime();await r.sync('moderate');
 const folder=join(r.home,'Studies','Course Work','Privacy Project');
 const nested=join(folder,'frontend','src');mkdirSync(nested,{recursive:true,mode:0o755});
 chmodSync(folder,0o775);expect(()=>r.project!.selectReadFolder(folder)).toThrow();chmodSync(folder,0o755);
 const file=join(nested,'app.tsx');writeFileSync(file,'Mail qa@example.com',{mode:0o644});
 const rootDoc=join(folder,'README.md');writeFileSync(rootDoc,'Ordinary project guide',{mode:0o644});
 const read=(Path:string)=>r.native('read_file',{Path},folder);
 expect((await read(rootDoc)).decision).toBe('deny');
 expect(()=>r.project!.selectReadFolder(r.home)).toThrow();
 expect(()=>r.project!.selectReadFolder(join(r.home,'alias'))).toThrow();
 r.project!.selectReadFolder(folder);
 const doc=await read(rootDoc);expect(doc.decision).toBe('allow');expect(doc.overwrite.Path).not.toBe(rootDoc);
 expect(readFileSync(doc.overwrite.Path,'utf8')).toBe('Ordinary project guide');
 const mixed=await read(file);expect(readFileSync(mixed.overwrite.Path,'utf8')).toBe('Mail [PRIVATE]');
 expect(readFileSync(file,'utf8')).toBe('Mail qa@example.com');
 expect((await r.native('write_file',{Path:join(folder,'new.txt'),Content:'new'},folder)).decision).toBe('deny');
 expect((await r.native('edit_file',{Path:rootDoc,Target:'guide',Replacement:'update'},folder)).decision).toBe('deny');
 expect((await read(join(r.home,'overview.txt'))).decision).toBe('deny');
 for(const [name,value] of [['.env','fake'],['public.md','password=synthetic'],['big.md','x'.repeat(33000)],['bad.md','x\0y'],['banned.md','no'],['note.md','internalcourse']]){
  writeFileSync(join(nested,name),value,{mode:0o644});expect((await read(join(nested,name))).decision,name).toBe('deny');
 }
 symlinkSync(nested,join(folder,'linked'));symlinkSync(rootDoc,join(nested,'other.md'));
 for(const name of [join(folder,'linked','app.tsx'),join(nested,'other.md'),nested+'/../../README.md'])expect((await read(name)).decision).toBe('deny');
 r.publish('strict');expect((await read(rootDoc)).decision).toBe('deny');
 r.publish('moderate');vi.stubEnv('PFAI_STATE_DIR',r.home);
 writeFileSync(join(r.home,'agy-rules.json'),JSON.stringify({revision:1,folders:[nested],commands:[]}),{mode:0o600});
 expect((await read(file)).decision).toBe('deny');
 expect((await read(rootDoc)).decision).toBe('allow');
 const original=r.scanner.scan.getMockImplementation()!;
 r.scanner.scan.mockImplementationOnce(async values=>{
   r.project!.selectReadFolder(null);return original(values);
 });
 expect((await read(rootDoc)).decision).toBe('deny');
 r.project!.selectReadFolder(folder);
 const ref=join(nested,'hard.md');linkSync(rootDoc,ref);
 expect((await read(rootDoc)).decision).toBe('deny');unlinkSync(ref);
 r.project!.selectReadFolder(null);expect((await read(rootDoc)).decision).toBe('deny');
 expect(()=>readFileSync(doc.overwrite.Path)).toThrow();
 expect(JSON.stringify(r.queue.mock.calls)).not.toContain(folder);
});
it('reports a failed metadata scan as unavailable, not as personal data', async()=>{
 const r=await runtime();await r.sync('moderate');
 r.scanner.scan.mockRejectedValueOnce(new Error('offline'));
 const deny=await r.shell('ls');expect(deny.decision).toBe('deny');expect(deny.reason).toMatch(/detector/);
 expect((await r.shell('ls')).overwrite.CommandLine).toContain('Studies');
});
it('refreshes managed mode on the next hook and handles directory globs without a shell',async()=>{
 const r=await runtime();await r.sync('strict');
 const cmd='ls -d '+r.home+'/*/';
 expect((await r.shell(cmd)).decision).toBe('deny');
 r.publish('moderate');
 for(const c of [cmd,'ls -d ~/*/','ls -d */','ls -d "$HOME"/*/',`ls -d ${r.home}/Studies/*/`]){
 const output=(await r.shell(c)).overwrite?.CommandLine;
 expect(output).toMatch(/^printf /);expect(output).toMatch(/Studies/);
 expect(output).not.toMatch(/secret|payroll|alias|Sample Person|overview|Restricted|\.aws/);
 }
 for(const suffix of ['; pwd',' | cat','$(id)','../'])expect((await r.shell(cmd+suffix)).decision).toBe('deny');
 r.publish('strict');expect((await r.shell(cmd)).decision).toBe('deny');
});
it('accepts explicit home discovery without cwd or with AGY metadata, never implicit scope',async()=>{
 const r=await runtime();await r.sync('moderate');
 const send=async(CommandLine:string,extra:object={},cwd?:string)=>{
   const raw={toolCall:{name:'run_command',args:{CommandLine,...extra}},cwd};
   return r.hook(protocol.normalize('antigravity',raw,false));
 };
 const line=`ls -d ${r.home}/*/`;
 for(const c of [line,`ls -la ${r.home} && find ${r.home} -maxdepth 4 -iname "*work*" -o -iname "*advance*" -o -iname "*awt*" 2>/dev/null | head -n 50`]){
   expect((await send(c)).agyOverwrite?.CommandLine).toContain('Studies');
   expect((await send(c,{Cwd:r.home+'/',explanation:'Find the project.',Blocking:true,WaitMsBeforeAsync:0},r.home)).agyOverwrite?.CommandLine).toContain('Studies');
 }
 for(const c of ['ls','ls -d */','find . -maxdepth 2 -type d',line+'; id','ls -d /etc/*/'])expect((await send(c)).status).toBe('blocked');
 for(const extra of [{Cwd:'/etc'},{explanation:'password=synthetic'},{explanation:{}},{cmd:'other'}])expect((await send(line,extra,r.home)).status).toBe('blocked');
});
it('supports bounded AGY home searches across option order, quotes, hidden filters and result limits',async()=>{
 const r=await runtime();await r.sync('moderate');
 const path='Studies/Course Work/Advance web technologies';
 mkdirSync(join(r.home,path));
 const prefix=`ls -la ${r.home} && `;
 const byName=`find ${r.home} -maxdepth 4 -iname "*web*" -o -iname "*awt*" -o -iname "*advance*" 2>/dev/null | head -n 100`;
 const all=`find ${r.home} -maxdepth 3 -not -path '*/.*' -type d 2>/dev/null | head -n 100`;
 for (const c of [prefix+byName,all,`find "${r.home}" -type d -maxdepth 4 -iname '*advance*web*' | head -20`,
  `find ~ -maxdepth 4 -type d ! -path '*/.*' -iname '*WEB*'`, `find $HOME -maxdepth 3 -type d 2>/dev/null`]){
   const result=(await r.shell(c)).overwrite?.CommandLine;
   expect(result,c).toContain(path); expect(result).toMatch(/^printf /);
   expect(result).not.toMatch(/Restricted|alias|Sample Person|\.aws|payroll|secret|overview|&&|>|\||;/);
 }
 for(const c of [all+'; id',byName+' && cat file',all.replace('*/.*','*'),all.replace(' -type d',' -type f'),
  all.replace(' -not',' -exec'),byName.replace('2>/dev/null','2>output'),all.replace('100','0'),all.replace('100','1000000'),all.replace('3','8')]){
   expect((await r.shell(c)).decision,c).toBe('deny');
 }
 r.publish('strict');expect((await r.shell(all)).decision).toBe('deny');
});
it('keeps unrelated work visible when many entries are flagged and one large tree fills the search budget',async()=>{
 const r=await runtime(); await r.sync('moderate');
 for(let i=0;i<120;i++)mkdirSync(join(r.home,'Documents','Folder '+i),{recursive:true});
 for(let i=0;i<22;i++)mkdirSync(join(r.home,'Sample Person '+i));
 const cmd=`find ${r.home} -maxdepth 3 -not -path '*/.*' -type d 2>/dev/null | head -n 100`;
 const start=r.scanner.scan.mock.calls.length;
 const reply=(await r.shell(cmd)).overwrite?.CommandLine;
 expect(reply).toContain('Studies/Course Work/Privacy Project');
 expect(reply).not.toContain('Sample Person');
 expect(r.scanner.scan.mock.calls.slice(start).flatMap(row=>row[0]).filter(n=>n==='Studies')).toHaveLength(1);
});
it('applies local folder and command blocks on the next request, including children and composed searches',async()=>{
 const r=await runtime();await r.sync('moderate');
 const state=join(r.home,'.settings');mkdirSync(state,{mode:0o700});vi.stubEnv('PFAI_STATE_DIR',state);
 const file=join(state,'agy-rules.json');
 const rules=(folders:string[],commands:string[])=>writeFileSync(file,JSON.stringify({revision:Date.now(),folders,commands}),{mode:0o600});
 const study=join(r.home,'Studies');mkdirSync(study+'Other');
 const plain=join(r.root,'note.txt');writeFileSync(plain,'Safe data');
 const search=`find ${r.home} -maxdepth 3 -type d`;
 const combined=`ls -la ${r.home} && ${search}`;
 rules([study,r.root],[]);
 const view=(await r.shell('ls')).overwrite?.CommandLine;
 expect(view).toContain('StudiesOther');expect(view).not.toContain("'Studies'");expect(view).not.toContain('approved');
 expect((await r.shell(search)).overwrite?.CommandLine).not.toContain('Course Work');
 expect((await r.shell('ls "Studies/Course Work"')).decision).toBe('deny');
 expect((await r.native('read_file',{Path:plain})).decision).toBe('deny');
 expect((await r.native('write_file',{Path:join(r.root,'safe.txt'),Content:'new'})).decision).toBe('deny');
 rules([],['find']);expect((await r.shell(combined)).decision).toBe('deny');
 expect((await r.shell('ls')).overwrite?.CommandLine).toContain("'Studies'");
 rules([],['ls','read']);expect((await r.shell(combined)).decision).toBe('deny');
 expect((await r.shell('ls -d */')).decision).toBe('deny');
 expect((await r.shell(search)).overwrite?.CommandLine).toContain('Studies/Course Work');
 expect((await r.native('read_file',{Path:plain})).decision).toBe('deny');
 rules([],['terminal']);expect((await r.shell(search)).decision).toBe('deny');
 expect((await r.native('read_file',{Path:plain})).decision).toBe('allow');
 rules([],[]);expect((await r.shell(combined)).decision).toBe('allow');
 rules([r.root],[]);r.publish('strict');expect((await r.shell('ls',r.root)).decision).toBe('deny');
 writeFileSync(file,'{');r.publish('moderate');expect((await r.shell('ls')).decision).toBe('deny');
 expect(JSON.stringify(r.queue.mock.calls)).not.toContain(r.home);
});
it('accepts native tool summaries for scanned discovery and plain reads, rejecting unknown or sensitive metadata',async()=>{
 const r=await runtime();await r.sync('moderate');
 const CommandLine=`ls -d ${r.home}/*/`;
 const extra={Cwd:r.home,toolSummary:'List project folders',WaitMsBeforeAsync:1000};
 expect((await r.native('run_command',{CommandLine,...extra})).overwrite?.CommandLine).toContain('Studies');
 for(const toolSummary of ['password=synthetic',{},'x'.repeat(1200)])expect((await r.native('run_command',{CommandLine,...extra,toolSummary})).decision).toBe('deny');
 const Path=join(r.root,'readme.md');writeFileSync(Path,'ok');
 expect((await r.native('read_file',{Path,toolSummary:'Open the notes',explanation:'Read project notes.'})).overwrite?.Path).toBeDefined();
 expect((await r.native('read_file',{Path,toolSummary:'password=synthetic'})).decision).toBe('deny');
 expect((await r.shell('pwd')).overwrite?.CommandLine).toContain(r.home);
 expect((await r.shell('pwd; id')).decision).toBe('deny');
});
it('persists private, validated local blocks, rejects stale updates and rechecks in-flight requests',async()=>{
 const r=await runtime(); await r.sync('moderate');
 const dir=join(r.home,'.controls');mkdirSync(dir,{mode:0o700});vi.stubEnv('PFAI_STATE_DIR',dir);
 const api=await import('../src/policy/local-controls.js');
 expect(typeof api.saveLocalRules).toBe('function');
 const zero=api.readLocalRules(dir);
 for(const invalid of [{commands:['unknown']},{folders:['relative']},{folders:[join(r.home,'alias')]},{folders:[r.home+'/Studies/../approved']},{allow:true}])
   expect(()=>api.saveLocalRules(dir,{...zero,...invalid})).toThrow();
 const first=api.saveLocalRules(dir,{...zero,folders:[r.root],commands:['write','edit']});
 expect(first.revision).toBe(1);expect(api.readLocalRules(dir)).toEqual(first);
 expect(()=>api.saveLocalRules(dir,zero)).toThrow();
 expect((await r.shell('ls')).overwrite.CommandLine).not.toContain('approved');
 const original=r.scanner.scan.getMockImplementation()!;
 r.scanner.scan.mockImplementationOnce(async v=>{
   api.saveLocalRules(dir,{...first,commands:['ls']});return original(v);
 });
 expect((await r.shell('ls')).decision).toBe('deny');
 const current=api.readLocalRules(dir);
 api.saveLocalRules(dir,{...current,folders:[],commands:[]});
 expect((await r.shell('ls')).overwrite.CommandLine).toContain('approved');
});
it('explains the last AGY check locally without returning a command, path or value',async()=>{
 const r=await runtime();await r.sync('moderate');
 await r.shell('ls');expect(r.lastCheck()).toBe('filtered');
 await r.shell('other');expect(r.lastCheck()).toBe('scope');
 await r.native('run_command',{CommandLine:'ls',toolSummary:'password=synthetic'});
 expect(r.lastCheck()).toBe('metadata');
 await r.native('run_command',{CommandLine:'ls',anotherFlag:true});expect(r.lastCheck()).toBe('format');
 const file=join(r.home,'agy-rules.json');vi.stubEnv('PFAI_STATE_DIR',r.home);
 writeFileSync(file,JSON.stringify({revision:1,folders:[],commands:['find']}),{mode:0o600});
 await r.shell('find . -maxdepth 3 -type d');expect(r.lastCheck()).toBe('local');
});
it('supports explicit searches with omitted native cwd encoded as empty or home alias',async()=>{
 const r=await runtime();await r.sync('moderate');
 for(const Cwd of ['','~','~/']){
  const cmd={CommandLine:`ls -d ${r.home}/*/`,Cwd};
  expect((await r.native('run_command',cmd)).overwrite?.CommandLine).toContain('Studies');
  expect((await r.native('run_command',cmd,'')).overwrite?.CommandLine).toContain('Studies');
 }
 expect((await r.native('run_command',{CommandLine:'ls',Cwd:''},'')).decision).toBe('deny');
 expect((await r.native('run_command',{CommandLine:'ls',Cwd:null})).decision).toBe('deny');
});
it('separates managed command blocks from unsupported syntax and hides policy details',async()=>{
 const r=await runtime();
 await r.sync('moderate',{}, {policies:[{id:1,name:'managed-example',priority:1,status:'ACTIVE',rules:[
  {id:1,ruleType:'command',condition:{commandPatterns:['fixtureDenied']},effect:'BLOCK'},
 ]}]});
 const reply=await r.shell('ls fixtureDenied');
 expect(reply.decision).toBe('deny');expect(reply.reason).toMatch(/command rule/);
 expect(reply.reason).not.toMatch(/fixtureDenied|managed-example/);
});
it('handles discovery variations but does not permit wrappers or quoted command aliases',async()=>{
 const r=await runtime();await r.sync('moderate');
 const find=String.raw`find ~/Studies/Course\ Work -mindepth 1 -maxdepth 2 -type d -and \( -name 'Privacy*' -or -iname '*web*' \) -print 2> /dev/null|head -n10`;
 expect((await r.shell(find)).overwrite?.CommandLine).toContain('Privacy Project');
 for(const c of ["'find' ~ -maxdepth 2 -type d",'ls ~;echo unsafe;find ~ -maxdepth 1 -type d',find+' | id','find ~/Studies -maxdepth 1 -type d | head -10; sh','ls `pwd`', 'ls ${HOME}', 'ls /', 'ls ~ && find ~ -maxdepth 2 -type d >log']){
  expect((await r.shell(c)).decision,c).toBe('deny');
 }
});
it('gives AGY actionable fixed explanations without echoing input or policy values',async()=>{
 const r=await runtime();await r.sync('moderate');
 for(const [cmd,why] of [['find ~ -type d',/maxdepth/],['find ~ -maxdepth 3 -exec whoami',/command/],['ls ~/Restricted',/folder/],['ls ~/alias',/folder/],['ls ~/../outside',/folder/]] as const){
   const res=await r.shell(cmd);expect(res.decision).toBe('deny');expect(res.reason).toMatch(why);
   expect(res.reason).not.toMatch(/whoami|Restricted|alias|outside/);
 }
 expect((await r.native('run_command',{CommandLine:'ls',anotherFlag:true})).reason).toMatch(/format/);
 expect((await r.native('run_command',{CommandLine:'ls',toolSummary:'password=synthetic'})).reason).toMatch(/metadata/);
 r.publish('strict');expect((await r.shell('ls ~')).reason).toMatch(/Strict/);
 vi.stubEnv('PFAI_STATE_DIR',r.home);
 writeFileSync(join(r.home,'agy-rules.json'),JSON.stringify({revision:1,folders:[],commands:['find']}),{mode:0o600});
 expect((await r.shell('find ~ -type d -maxdepth 2')).reason).toMatch(/local rule/);
});
it('compiles grouped alternatives, repeated exclusions and multiple roots without widening scope',async()=>{
 const r=await runtime();await r.sync('moderate');
 for(const dir of ['Studies/Advance Web Technologies','Documents/uni/Advance web','Documents/skip/Advance web','Projects/AWT','Other/AWT','Desktop/web Tech','Documents/node_modules/AWT'])mkdirSync(join(r.home,dir),{recursive:true});
 const group=String.raw`\( -iname "*advance*web*" -o -iname "*web*tech*" -o -iname "*awt*" \)`;
 const first=`ls -la ${r.home} && find ${r.home} -maxdepth 4 ${group} -not -path "*/.*" -not -path "*/node_modules/*" 2>/dev/null`;
 const second=`find ~/Documents ~/Projects ~/Desktop ~/code ~/workspace -maxdepth 3 ${group} 2>/dev/null`;
 for(const c of [first,second,`find  "$HOME/Documents"  ~/Projects -type d -maxdepth 3 ${group} ! -path '*/skip/*' -print | head -n 90`,
   `find ~/Projects ~/Documents -maxdepth 4 -not -path '*/skip/*' ${group} -type d 2> /dev/null | head -50`]){
   const result=(await r.shell(c)).overwrite?.CommandLine;
   expect(result,c).toContain('Documents/uni/Advance web');expect(result).toContain('Projects/AWT');
   expect(result).not.toMatch(/node_modules|Other\/AWT|\.aws|;|\||&&/);
   if(c===first)expect(result).toContain('Studies/Advance Web Technologies');else expect(result).not.toContain('Studies');
   if(c.includes('skip'))expect(result).not.toContain('Documents/skip');
 }
 const quoted=String.raw`find "$HOME/Studies/Course Work" -maxdepth 2 -type d -iname '*project*'`;
 expect((await r.shell(quoted)).overwrite?.CommandLine).toContain('Privacy Project');
 expect((await r.shell('ls -lah -- ~/Projects ~/Desktop')).overwrite?.CommandLine).toContain('Projects/AWT');
 for(const c of [second+'; whoami',second+' | sh',first+' -exec id',first+' -delete',second.replace('~/code','/etc'),second.replace('~/code','~/alias'),second.replace('~/code','~/Restricted'),second.replace('~/code','~/../outside'),first.replace('*/.*','$(pwd)'),first.replace('2>/dev/null','2>file'),first.replace('\\)',''),second.replace('-o','-exec'),second.replace('-maxdepth 3','-maxdepth 3 -maxdepth 5')])expect((await r.shell(c)).decision,c).toBe('deny');
 r.publish('strict');expect((await r.shell(second)).decision).toBe('deny');
});
it('hot swaps schema 2 per tool and expires locally, refusing malformed policy or downgrade',async()=>{
  const r=await runtime();
  expect(await r.sync('moderate',{tools:{...tools('moderate'),antigravity:'strict'},transitions:[
    {at:new Date(Date.now()+30000).toISOString(),...state('moderate')}]})).toBe(true);
  expect(r.engine.status().protection?.tools.antigravity).toBe('strict');
  expect((await r.shell('ls')).decision).toBe('deny');
  r.advance(60000);
  expect(r.engine.status().protection?.tools.antigravity).toBe('moderate');
  expect((await r.shell('ls')).overwrite).toBeDefined();
  for(const changes of [{mode:'off'},{tools:{}},{minimum:'strict'},{floors:tools('strict')},{transitions:[{at:'bad'}]}]){
    expect(await r.sync('normal',changes)).toBe(false);
    expect((await r.shell('ls')).decision).toBe('deny');
  }
  expect(await r.sync('normal')).toBe(true);
  expect(await r.sync('normal',{},{schemaVersion:1,protection:undefined})).toBe(false);
  expect((await r.shell('ls')).decision).toBe('deny');
});
it('rewrites real native discovery without a pilot, filters PII and rule matches and refuses forged commands',async()=>{
  const r=await runtime(false);
  await r.sync('moderate');
  const command='find . -maxdepth 3 -type d';
  expect((await r.shell(command)).overwrite?.CommandLine).toBe("printf '%s\n' 'Studies' 'Studies/Course Work' 'Studies/Course Work/Privacy Project' 'approved'");
  expect((await r.shell('find ~ -maxdepth 4 -type d -iname "*course*"')).overwrite?.CommandLine).toBe("printf '%s\n' 'Studies/Course Work'");
  expect((await r.shell('ls')).overwrite?.CommandLine).not.toContain('overview.txt');
  await r.sync('normal');
  expect((await r.shell('ls')).overwrite?.CommandLine).toContain('overview.txt');
  expect((await r.hook({hook_event_name:'PreToolUse',tool_name:'Bash',cwd:r.home,tool_input:{command,CommandLine:command}})).status).toBe('blocked');
  for(const bad of ['find . -type d','ls | head','ls; echo','ls alias','rm -r .','curl -F file=@a','ls ../','pwd && ls'])
    expect((await r.shell(bad)).decision).toBe('deny');
  expect((await r.native('read_file',{Path:join(r.home,'overview.txt')})).decision).toBe('deny');
  expect(JSON.stringify(r.queue.mock.calls)).not.toContain('Privacy Project');
  expect(r.approval).not.toHaveBeenCalled();
});
it('masks only verified PII reads and writes in approved scope, never credentials or Strict PII',async()=>{
  const r=await runtime();
  const path=(n:string)=>join(r.root,n);
  writeFileSync(path('contact.txt'),'Mail qa@example.com');
  writeFileSync(path('plain.txt'),'ordinary text');
  writeFileSync(path('note.txt'),'password=synthetic');
  const read=(name:string)=>r.native('read_file',{Path:path(name)},r.root);
  const write=(Content:string)=>r.native('write_file',{Path:path('new.txt'),Content},r.root);
  for(const mode of ['normal','moderate','strict']){
    await r.sync(mode);
    expect((await read('plain.txt')).decision).toBe('allow');
    const contact=await read('contact.txt'),out=await write('Mail qa@example.com');
    if(mode==='strict'){
      expect(contact.decision).toBe('deny');
      expect(out.decision).toBe('deny');
    }else{
      expect(readFileSync(contact.overwrite.Path,'utf8')).toBe('Mail [PRIVATE]');
      expect(out.overwrite).toEqual({Content:'Mail [PRIVATE]'});
    }
    for(const name of ['banned.txt','.env','credentials.json','note.txt'])expect((await read(name)).decision).toBe('deny');
    expect((await write('password=synthetic')).decision).toBe('deny');
    expect((await r.native('upload',{Path:path('note.txt')})).decision).toBe('deny');
    expect((await r.native('Delete',{Path:path('plain.txt')})).decision).toBe('deny');
    expect((await r.hook({hook_event_name:'PreToolUse',tool_name:'Write',tool_input:{content:'qa@example.com',file_path:path('new.txt')}},'cursor')).status).toBe('blocked');
  }
  expect(JSON.stringify(r.queue.mock.calls)).not.toContain('qa@example.com');
});
it('denies unsafe command overwrites at the native output boundary',()=>{
  const raw={toolCall:{name:'run_command',args:{CommandLine:'ls'}}};
  expect(protocol.output('antigravity',{overwrite:{CommandLine:'ls; other'}},raw).decision).toBe('deny');
});
it('checks request metadata and releases only scanned file snapshots under concurrent replacement',async()=>{
  const r=await runtime();
  await r.sync('moderate');
  expect((await r.native('run_command',{CommandLine:'ls',Cwd:r.home,Description:'password=synthetic'})).decision).toBe('deny');
  expect((await r.shell('ls "Sample Person"')).decision).toBe('deny');
  const path=join(r.root,'plain.txt');
  writeFileSync(path,'ordinary');
  const response=await r.native('read_file',{Path:path});
  expect(response.overwrite?.Path).toBeDefined();
  writeFileSync(path,'password=synthetic');
  expect(readFileSync(response.overwrite.Path,'utf8')).toBe('ordinary');
});
it('allows scanned native task updates in Normal and Moderate and denies unknown fields, PII and Strict',async()=>{
  const r=await runtime(false);
  const todo=(content:string,extra={})=>r.hook({hook_event_name:'PreToolUse',tool_name:'TodoWrite',
    tool_input:{todos:[{content,activeForm:'Testing',status:'in_progress'}],...extra}},'claude-code');
  for(const mode of ['normal','moderate']){
    await r.sync(mode);
    expect((await todo('Run tests')).status).toBe('accepted');
    expect((await todo('Sample Person')).status).toBe('blocked');
    expect((await todo('Run tests',{script:'other'})).status).toBe('blocked');
  }
  await r.sync('strict');
  expect((await todo('Run tests')).status).toBe('blocked');
});
it('applies explicit custom blocks to scanned content and to names in a shell listing',async()=>{
  const r=await runtime();
  mkdirSync(join(r.home,'Drafts'));
  const file=join(r.root,'agenda.txt');
  writeFileSync(file,'internalcourse');
  await r.sync('moderate');
  expect((await r.native('read_file',{Path:file})).decision).toBe('deny');
  expect((await r.shell('ls')).overwrite?.CommandLine).not.toContain('Drafts');
});
