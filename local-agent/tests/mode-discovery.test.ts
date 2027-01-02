import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { ProtectedProject } from '../src/policy/protected-project.js';

const fixture = () => {
  const home = mkdtempSync(join(tmpdir(), 'fixture-'));
  vi.stubEnv('HOME', home);
  const scope = join(home, 'approved');
  mkdirSync(scope, { mode: 0o700 });
  const nested = join(home, 'Studies', 'Course Work', 'Privacy Project');
  mkdirSync(nested, { recursive: true });
  for (const name of ['.ssh','secret project','token-store','credentials','alice@example.invalid','private','bad;cmd','api key','client.pem','123456789']) {
    mkdirSync(join(home, name));
  }
  writeFileSync(join(nested, 'notes.txt'), 'hidden-contents');
  symlinkSync(scope, join(home, 'alias'));
  const project = new ProtectedProject(scope, true);
  const scanner={ready:true,close(){},scan:async()=>({modelStatus:'onnx',modelCount:0,modelCategories:[],auditMaskCount:0,modelLatencyMs:1})};
  const check = (command:string, mode:'moderate'|'normal'|'strict'='moderate', extra={}) =>
    project.check({ hook_event_name:'PreToolUse', tool_name:'Bash', cwd:home,
      tool_input:{command, CommandLine:command, Cwd:home,...extra} }, scanner, [], false, () => false, mode);
  return {home, nested, check, projectRead:()=>project.check({hook_event_name:'PreToolUse',tool_name:'Read',tool_input:{file_path:join(nested,'notes.txt')}},undefined,[],false,()=>false,'moderate'), close(){ project.close(); rmSync(home,{recursive:true,force:true}); }};
};
afterEach(() => { vi.unstubAllEnvs(); });
it('Moderate discovers an ordinary nested course project from home while Strict stays confined', async () => {
  const f = fixture();
  try {
    const find = 'find . -maxdepth 3 -type d';
    const result = await f.check(find);
    expect(result.denial).toBeUndefined();
    expect(result.replacement?.CommandLine).toBe("printf '%s\n' 'Studies' 'Studies/Course Work' 'Studies/Course Work/Privacy Project' 'approved'");
    expect((await f.check('ls "Studies/Course Work"', 'normal')).replacement?.CommandLine).toBe("printf '%s\n' 'Privacy Project'");
    expect((await f.check(find, 'strict')).denial).toBe('STRICT_SCOPE_DENIED');
    expect((await f.projectRead?.())?.denial).toBe('STRICT_SCOPE_DENIED');
  } finally { f.close(); }
});
it('refuses unsupported find, traversal, links, shell syntax and excess work',async()=>{
  const f=fixture();
  try{
    for(const cmd of ['find .','find . -maxdepth 9 -type d','find / -maxdepth 2 -type d','find . -type d -exec ls','ls ../','ls alias','ls secret','ls | head','ls; pwd','ls $(pwd)','ls\n','cat notes.txt'])
      expect((await f.check(cmd)).denial).toBe('STRICT_SCOPE_DENIED');
    expect((await f.check('ls','normal',{cmd:'other'})).denial).toBe('STRICT_SCOPE_DENIED');
    for(let i=0;i<1025;i++) writeFileSync(join(f.home,'item'+i),'');
    expect((await f.check('ls')).denial).toBe('STRICT_SCOPE_DENIED');
  }finally{f.close();}
});
it('work profile permits filtered home and two scanned GitHub schemas, not other hidden paths',async()=>{
 const f=fixture();vi.stubEnv('PFAI_WORK_DISCOVERY','1');
 const dir=join(f.home,'.gemini/antigravity-cli/mcp/github');mkdirSync(dir,{recursive:true});
 const scanner={ready:true,close(){},scan:async()=>({modelStatus:'onnx',modelCount:0,modelCategories:[],auditMaskCount:0,modelLatencyMs:1})};
 const p=new ProtectedProject(join(f.home,'approved'),true);
 const read=(Path:string)=>p.check({hook_event_name:'PreToolUse',tool_name:'Read',tool_input:{file_path:Path,Path}},scanner,[],false,()=>false);
 try{
  const command='ls '+f.home;
  expect((await p.check({hook_event_name:'PreToolUse',tool_name:'Bash',cwd:f.home,tool_input:{CommandLine:command,command}},scanner,[],false,()=>false)).replacement?.CommandLine).toContain('Studies');
  for(const name of ['search_code','search_repositories','other']){
   const file=join(dir,name+'.json');writeFileSync(file,JSON.stringify({name,description:'Search',parameters:{type:'object'}}),{mode:0o600});
   const result=await read(file);
   if(name==='other')expect(result.denial).toBeTruthy();else expect(result.commit?.().Path).toContain('.privacy-');
  }
  expect((await read(join(dir,'../github/search_code.json')+'/..')).denial).toBeTruthy();
 }finally{p.close();f.close()}
});
it('recognizes chained AGY discovery as a filtered snapshot, never a shell',async()=>{
 const f=fixture();try{
 const ls=`ls -la ${f.home}`;
 const find=`find ${f.home} -maxdepth 4 -iname "*work*" -o -iname "*advance*" 2>/dev/null | head -n 50`;
 const group=find.replace('-iname',String.raw`\( -iname`).replace(' 2>',String.raw` \) 2>`);
 for(const line of [ls+' && '+find,find+'; '+ls,group+'; echo "---"; '+ls]){
 const reply=(await f.check(line)).replacement?.CommandLine;
 expect(reply).toContain('Studies/Course Work');expect(reply).toMatch(/^printf /);
 expect(reply).not.toMatch(/hidden-contents|\.ssh|secret|alias|;|\||&&|>/);
 expect((await f.check(line,'strict')).denial).toBeTruthy();
 for(const bad of [line+'; id',line.replace('2>/dev/null','2>bad'),line.replace('-iname','-exec'),line.replace(f.home,'/etc')])expect((await f.check(bad)).denial).toBeTruthy();
 }
 }finally{f.close()}
});
