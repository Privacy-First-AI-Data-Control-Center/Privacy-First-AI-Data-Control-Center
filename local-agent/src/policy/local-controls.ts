import {randomUUID} from 'node:crypto';
import {homedir} from 'node:os';
import {writeFileSync,renameSync,unlinkSync,closeSync,constants,fstatSync,lstatSync,openSync,readFileSync,realpathSync} from 'node:fs';
import {isAbsolute,join,resolve,sep} from 'node:path';
import {z} from 'zod';
import type {ClaudeCodeHookPayload} from '../connectors/claude-code/hook-handler.js';

const command=z.enum(['terminal','ls','find','pwd','read','write','edit']);
const folder=z.string().min(1).max(2048).refine(v=>isAbsolute(v)&&resolve(v)===v&&!/[\x00-\x1f\x7f]/.test(v));
const schema=z.strictObject({revision:z.number().int().nonnegative(),folders:z.array(folder).max(64),commands:z.array(command).max(7)});
type Rules=z.infer<typeof schema>;
const empty:Rules={revision:0,folders:[],commands:[]};
const file='agy-rules.json';
function privateDir(dir:string){
 const stat=lstatSync(dir);
 if(!stat.isDirectory()||stat.uid!==process.getuid?.()||(stat.mode&0o077)||realpathSync(dir)!==dir)throw Error('Unsafe rule directory');
}
export function readLocalRules(dir:string):Rules{
 privateDir(dir);
 const path=join(dir,file);
 if(!lstatSync(path,{throwIfNoEntry:false}))return empty;
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const s=fstatSync(fd);
  if(!s.isFile()||s.uid!==process.getuid?.()||s.nlink!==1||(s.mode&0o077)||s.size>65536)throw Error('Invalid local rules');
  return schema.parse(JSON.parse(readFileSync(fd,'utf8')));
 }finally{closeSync(fd);}
}
// Single desktop writer. Refuse symlink targets, stale editors and accidental
// rule corruption. Preserve a block if a previously selected path disappears.
export function saveLocalRules(dir:string,input:unknown):Rules{
 const previous=readLocalRules(dir);
 const parsed=schema.parse(input);
 if(previous.revision!==parsed.revision)throw Error('Reload the rules');
 for(const path of parsed.folders){
  if(previous.folders.includes(path))continue;
  if(!lstatSync(path).isDirectory()||realpathSync(path)!==path)throw Error('Choose a real folder');
 }
 const next=schema.parse({revision:parsed.revision+1,folders:[...new Set(parsed.folders)],commands:[...new Set(parsed.commands)]});
 const data=JSON.stringify(next);
 if(Buffer.byteLength(data)>65536)throw Error('Too many rules');
 const path=join(dir,file),temp=path+'.'+randomUUID();
 writeFileSync(temp,data,{mode:0o600,flag:'wx',flush:true});
 try{renameSync(temp,path);}catch{unlinkSync(temp);throw Error('Cannot apply local rules');}
 return next;
}
export function rulePanel(dir:string,input?:unknown){
 const rules=input===undefined?readLocalRules(dir):saveLocalRules(dir,input);
 const choices=['Desktop','Documents','Downloads','Pictures','Videos','STUDY','projects']
  .map(n=>join(homedir(),n)).filter(path=>{
   try{return lstatSync(path).isDirectory()&&realpathSync(path)===path;}catch{return false;}
  });
 return {...rules,choices};
}
// Only additional denials, never an exception to a managed rule. No user paths
// are included in the receipt, uploaded policy or activity metadata.
export function localCheck(payload:ClaudeCodeHookPayload){
 const dir=process.platform==='linux'?process.env.PFAI_STATE_DIR:undefined;
 let rules=empty;
 try{if(dir)rules=readLocalRules(dir);}catch{return {blocked:true,excluded:()=>true,current:()=>false};}
 const excluded=(path:string)=>{
  const value=resolve(path);
  return rules.folders.some(root=>value===root||value.startsWith(root===sep?sep:root+sep));
 };
 const input=payload.tool_input??{};
 const tool=payload.tool_name?.toLowerCase();
 const shell=tool==='bash';
 const line=String(input.CommandLine??input.command??'');
 const blocked=rules.commands.some(action=>shell ? action==='terminal'||
    (['ls','find','pwd'].includes(action)&&line.split(/&&|;/).some(part=>part.trim().split(/\s+/)[0]===action))
    : action===tool) || [input.file_path,payload.cwd,input.Cwd,input.cwd,input.WorkingDirectory,input.working_directory]
    .some(v=>typeof v==='string'&&isAbsolute(v)&&excluded(v));
 const current=()=>{
  try{return !dir||JSON.stringify(readLocalRules(dir))===JSON.stringify(rules);}catch{return false;}
 };
 return {blocked,excluded,current};
}
