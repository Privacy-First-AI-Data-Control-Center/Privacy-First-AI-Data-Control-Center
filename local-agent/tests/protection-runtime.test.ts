import Fastify from 'fastify';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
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
  const approval=vi.fn();
  const engine=new PolicyEngineService({managed:true,workspaceId:7,deviceId:'42',now:()=>now,
    backendClient:{fetchActivePolicies:async()=>({ok:true,data}),approval} as never});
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
  return {lastCheck:()=>(app as unknown as {lastAgyCheck?:string}).lastAgyCheck,publish:(mode:string)=>{data={...data,version:'v'+(++revision)+'-1234567890abcdef',issuedAt:new Date(++now).toISOString(),protection:{revision,...state(mode),transitions:[]}}},home,root,sync,engine,hook,native,shell,scanner,queue,approval,advance:(ms:number)=>now+=ms};
}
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
