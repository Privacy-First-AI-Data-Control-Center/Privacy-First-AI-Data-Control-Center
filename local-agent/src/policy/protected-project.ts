import {DiscoveryError} from './discovery-query.js';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import {writeFileSync,unlinkSync} from 'node:fs';
import {homedir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {inspectable,prepare,type TokenSink} from './private-view.js';
import {safeCommand,homeSnapshot,filteredCommand,sensitiveName,type ProtectionMode} from './selective-list.js';
import { basename, isAbsolute, join } from 'node:path';
import type { ClaudeCodeHookPayload } from '../connectors/claude-code/hook-handler.js';
import { inspectActivity, type ActivityScanner, type Report } from '../events/model-audit.js';
import { writeDenial, type WriteDenial } from './strict-write.js';

export type LocalBlock = WriteDenial | 'SENSITIVE_FILE_DENIED' | 'SENSITIVE_CONTENT_DENIED'
  | 'READ_SCAN_INCOMPLETE' | 'STRICT_SCOPE_DENIED';
export type Check = {detail?:DiscoveryError['detail']; commit?:()=>Record<string,string>; audit:Report; replacement?:Record<string,string>; denial?:LocalBlock; valid?:()=>boolean};
const deny=(denial:LocalBlock):Check=>({denial,audit:{modelStatus:'skipped',inspectionScope:'not_inspected'}});
const max=32768;
const flags=constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK;
const fields=['file_path','path','Path','TargetFile','target_file','AbsolutePath','filePath','target','filename'];

const pii=new Set(['PERSON','EMAIL','EMAIL_ADDRESS','PHONE','PHONE_NUMBER','LOCATION','NETWORK_ID','GOV_ID','FINANCIAL_ID']);
function credential(text:string,labels:string[],audit:Report){
  return /(?:password|passwd|pwd|api[_-]?key|token|secret|authorization)\s*[:=]|-----BEGIN .*PRIVATE KEY/i.test(text) ||
    labels.some(c=>!pii.has(c)) || audit.modelStatus!=='onnx' || audit.modelCategories.some(c=>!pii.has(c)) ||
    ((audit.modelCount>0||audit.auditMaskCount>0)&&!audit.modelCategories.length);
}

export async function discover(payload:ClaudeCodeHookPayload,scanner:ActivityScanner|undefined,mode:ProtectionMode,
  exclude:(path:string)=>boolean):Promise<Check>{
  try {
    const names=homeSnapshot(payload.tool_input??{},payload.cwd,exclude,mode);
    if(!names)return deny('STRICT_SCOPE_DENIED');
    if(!scanner?.ready)throw new DiscoveryError('scanner');
    const CommandLine=await filteredCommand(names,scanner).catch(()=>{throw new DiscoveryError('scanner');});
    return {audit:{modelStatus:'skipped',inspectionScope:'not_inspected'},replacement:{CommandLine},valid:()=>true};
  }catch(error){return {...deny('STRICT_SCOPE_DENIED'),detail:error instanceof DiscoveryError?error.detail:'folder'};}
}

// Session-only Linux pilot. The root comes from the operator, never from hook cwd.
// Only direct child text files, and new writes. This does not sandbox the client.
export class ProtectedProject {
  private fd:number;
  private views=new Set<()=>void>();
  private view(text:string){
    if(this.views.size>=64||!this.current())throw Error('Preview limit');
    const name=`.privacy-${randomUUID()}.txt`;
    const pinned=`/proc/self/fd/${this.fd}/${name}`;
    writeFileSync(pinned,text,{flag:'wx',mode:0o400});
    const created=lstatSync(pinned,{bigint:true});
    const expire=()=>{
      if(!this.views.delete(expire))return;
      try{
        const now=lstatSync(pinned,{bigint:true});
        if(now.dev===created.dev&&now.ino===created.ino)unlinkSync(pinned);
      }catch{/* already removed */}
    };
    this.views.add(expire);
    setTimeout(expire,60000).unref();
    return join(this.root,name);
  }
  constructor(private root:string,private selective=false,private vault?:TokenSink){
    if(process.platform!=='linux'||!isAbsolute(root)||root==='/'||realpathSync(root)!==root)throw Error('Invalid project');
    this.fd=openSync(root,flags|constants.O_DIRECTORY);
    const stat=fstatSync(this.fd);
    if(stat.uid!==process.getuid?.()||(stat.mode&0o077)!==0){this.close();throw Error('Use an owned, private project');}
  }
  close(){for(const expire of this.views)expire();if(this.fd>=0)closeSync(this.fd);this.fd=-1;}
  active(){try{return this.current()}catch{return false}}
  private current(){
    return this.fd>=0 && (fstatSync(this.fd).mode&0o077)===0 && realpathSync(this.root)===this.root && realpathSync(`/proc/self/fd/${this.fd}`)===this.root;
  }
  async check(payload:ClaudeCodeHookPayload,scanner:ActivityScanner|undefined,labels:string[], incomplete:boolean,
      rules:(text:string)=>boolean,mode?:ProtectionMode,categories:(text:string)=>string[]=()=>[],exclude=rules,restricted:(text:string)=>boolean=()=>false):Promise<Check>{
    const tool=payload.tool_name?.toLowerCase();
    const input=payload.tool_input??{};
    const target=input.file_path;
    const edit=this.selective && tool==='edit';
    if(this.selective && tool==='bash' && !incomplete){
      try{
        if(!this.current())return deny('STRICT_SCOPE_DENIED');
        if(mode==='normal'||mode==='moderate'){
          const check=await discover(payload,scanner,mode,exclude);
          return {...check,valid:()=>this.current()};
        }
        if(exclude(this.root))return deny('STRICT_SCOPE_DENIED');
        const command=safeCommand(input,this.root,this.fd,payload.cwd,!mode&&!!this.vault,exclude);
        if(!command&&!mode&&process.env.PFAI_WORK_DISCOVERY==='1'){
          const check=await discover(payload,scanner,'moderate',exclude);
          return {...check,valid:()=>this.current()};
        }
        if(mode && command){
          if(!scanner?.ready||Object.keys(input).some(k=>!['command','CommandLine','Cwd','Blocking','WaitMsBeforeAsync','SafeToAutoRun','Description'].includes(k)))return deny('STRICT_SCOPE_DENIED');
          const names=command.split("'").slice(3).filter((_,i)=>i%2===0);
          const filtered=await filteredCommand(names.filter(n=>!exclude(join(this.root,n))),scanner);
          return {audit:{modelStatus:'skipped',inspectionScope:'not_inspected'},replacement:{CommandLine:filtered},valid:()=>this.current()};
        }
        if(command)return {audit:{modelStatus:'skipped',inspectionScope:'not_inspected'},replacement:{CommandLine:command},valid:()=>this.current()};
      }catch{/* unavailable */}
      return deny('STRICT_SCOPE_DENIED');
    }
    if(!edit&&tool!=='read'&&tool!=='write')return deny('STRICT_SCOPE_DENIED');
    if(typeof target!=='string'||fields.some(k=>Object.hasOwn(input,k)&&input[k]!==target))return deny('STRICT_SCOPE_DENIED');
    const name=basename(target);
    const schema=this.selective && tool==='read' && !incomplete && input.Path===target && mode!=='strict' &&
      process.env.PFAI_WORK_DISCOVERY==='1' && /^(search_code|search_repositories)\.json$/.test(name) &&
      target===join(homedir(),'.gemini/antigravity-cli/mcp/github',name);
    if(schema){
      try{
        if(!this.current()||realpathSync(target)!==target||restricted(target))return deny('STRICT_SCOPE_DENIED');
        const fd=openSync(target,flags);
        try{
          const stat=fstatSync(fd);
          if(!stat.isFile()||stat.uid!==process.getuid?.()||stat.nlink!==1||stat.size>max||(stat.mode&0o022)||
             realpathSync(`/proc/self/fd/${fd}`)!==target)return deny('STRICT_SCOPE_DENIED');
          const bytes=Buffer.alloc(stat.size+1);
          if(readSync(fd,bytes,0,bytes.length,0)!==stat.size)return deny('READ_SCAN_INCOMPLETE');
          const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,-1));
          const obj=JSON.parse(text);
          if(obj.name+'.json'!==name||typeof obj.description!=='string'||!obj.parameters||
             Object.keys(obj).some(k=>!['name','description','parameters'].includes(k)))return deny('STRICT_SCOPE_DENIED');
          const audit=await inspectActivity(scanner,[text]);
          if(audit.modelStatus!=='onnx'||credential(text,categories(text),audit)||audit.modelCount||audit.auditMaskCount||audit.modelCategories.length||rules(text))return deny('SENSITIVE_CONTENT_DENIED');
          return {audit:{...audit,inspectionScope:'file_content'},valid:()=>this.current(),commit:()=>({Path:this.view(text)})};
        }finally{closeSync(fd)}
      }catch{return deny('READ_SCAN_INCOMPLETE')}
    }
    if((mode&&sensitiveName(name))||name.startsWith('.')||/id_rsa|id_ed25519|\.(pem|key)$/i.test(name))return deny('SENSITIVE_FILE_DENIED');
    if(incomplete||target!==join(this.root,name)||!/^[a-z0-9][a-z0-9_. -]{0,180}\.(txt|md|py|ts|js|json|csv)$/i.test(name))return deny('STRICT_SCOPE_DENIED');
    const failure=tool==='read'?'READ_SCAN_INCOMPLETE':'WRITE_SCAN_INCOMPLETE';
    try{
      if(!this.current())return deny('STRICT_SCOPE_DENIED');
      const pinned=`/proc/self/fd/${this.fd}/${name}`;
      const initial=lstatSync(pinned,{throwIfNoEntry:false,bigint:true});
      // Only release an independently rechecked masked value. Ignore fixed placeholders
      // for the second pass, not arbitrary matches or the rest of a credential line.
      let pending:(()=>string)|undefined;
      const clean=async(text:string)=>{
        if(this.selective)text=inspectable(text);
        if(text.includes('\0')||Buffer.byteLength(text)>max)return false;
        if(!text.trim())return true;
        const report=await inspectActivity(scanner,[text]);
        return report.modelStatus==='onnx'&&!report.modelCount&&!report.auditMaskCount&&!report.modelCategories.length&&!rules(text);
      };
      const sanitize=async(text:string)=>{
        if(mode==='strict'||!scanner?.mask||text.includes('\0')||Buffer.byteLength(text)>max)throw Error();
        const plan=this.vault?await prepare(text,scanner,this.vault):undefined;
        pending=plan?.commit;
        const value=plan?.preview??await scanner.mask(text);
        if(!value.trim()||value===text||!value.includes('[PRIVATE]')||Buffer.byteLength(value)>max)throw Error();
        const probe=value.replace(/\b(?:password|passwd|pwd|token|secret|api[_-]?key|authorization)\s*[:=]\s*\[PRIVATE\](?=[ \t]*\r?$)/gim,'[PRIVATE]');
        if(!await clean(probe))throw Error();
        return value;
      };
      if(tool==='write'){
        if(initial || input.Overwrite===true)return deny('STRICT_SCOPE_DENIED');
        const native=this.selective&&input.Path===target&&typeof input.Content==='string';
        const original=native?input.Content as string:'';
        const checked=inspectable(original);
        const referenced=native&&checked!==original;
        const audit=await inspectActivity(scanner,referenced?{...input,Content:checked}:input);
        if(mode && credential(String(input.Content??input.content??input.FileContent??input.CodeContent??''),labels,audit))return deny('SENSITIVE_WRITE_DENIED');
        const prepared={...input};
        if(native&&prepared.Append===false)delete prepared.Append;
        const normalized={...payload,tool_input:prepared};
        const verifiedReference=referenced&&await clean(checked)&&!input.Description;
        let denial=writeDenial(normalized,audit,verifiedReference?[]:labels,false);
        let replacement;
        if(native&&denial==='SENSITIVE_WRITE_DENIED'&&audit.modelStatus==='onnx'){
          const Content=await sanitize(input.Content as string);
          const sanitized={...prepared,Content};
          const verified=await inspectActivity(scanner,{...sanitized,Content:'clean'});
          denial=writeDenial({...payload,tool_input:sanitized},verified,[],false);
          if(!denial)replacement={Content};
        }
        if(!this.current()||lstatSync(pinned,{throwIfNoEntry:false}))return deny('STRICT_SCOPE_DENIED');
        return {audit:{...audit,inspectionScope:'tool_arguments'},denial,replacement,commit:pending?()=>({Content:pending!()}):undefined,
          valid:()=>this.current()&&!lstatSync(pinned,{throwIfNoEntry:false})};
      }
      if(!initial?.isFile()||initial.nlink!==1n||initial.uid!==BigInt(process.getuid!())||initial.size>max||initial.dev!==fstatSync(this.fd,{bigint:true}).dev)return deny(failure);
      const fd=openSync(pinned,flags);
      const same=(stat:typeof initial)=>stat.dev===initial.dev&&stat.ino===initial.ino&&stat.ctimeNs===initial.ctimeNs&&stat.size===initial.size&&stat.nlink===1n;
      try{
        if(!same(fstatSync(fd,{bigint:true})))return deny(failure);
        const bytes=Buffer.alloc(Number(initial.size)+1);
        if(readSync(fd,bytes,0,bytes.length,0)!==Number(initial.size))return deny(failure);
        const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,-1));
        if(text.includes('\0') || (mode&&restricted(text)))return deny(failure);
        const valid=()=>this.current()&&same(lstatSync(pinned,{bigint:true}));
        if(edit){
          const {Target,Replacement,Path}=input;
          if(Path!==target||typeof Target!=='string'||!Target||typeof Replacement!=='string'||Target.includes('\0')||Replacement.includes('\0')||
             Object.keys(input).some(k=>!['file_path','Path','Target','Replacement'].includes(k))||text.indexOf(Target)<0||text.indexOf(Target)!==text.lastIndexOf(Target))return deny('STRICT_SCOPE_DENIED');
          const audit=await inspectActivity(scanner,input);
          if(mode&&credential(Replacement,labels,audit))return deny('SENSITIVE_WRITE_DENIED');
          if(audit.modelStatus!=='onnx'||!await clean(text))return deny('WRITE_SCAN_INCOMPLETE');
          const sensitive=!!(labels.length||audit.modelCount||audit.modelCategories.length||audit.auditMaskCount||rules(Replacement));
          const next=sensitive?await sanitize(Replacement):Replacement;
          const final=text.replace(Target,()=>next);
          if((mode&&restricted(final))||!await clean(final)||!valid())return deny('WRITE_SCAN_INCOMPLETE');
          return {audit:{...audit,inspectionScope:'tool_arguments'},valid,commit:pending?()=>({Replacement:pending!()}):undefined,replacement:sensitive?{Replacement:next}:undefined};
        }
        if(!mode&&this.selective&&!text.trim()&&valid())return {valid,audit:{modelStatus:'skipped',inspectionScope:'not_inspected'}};
        const inspected=this.selective?inspectable(text):text;
        const audit=await inspectActivity(scanner,[inspected]);
        if(!this.current()||!same(fstatSync(fd,{bigint:true}))||!same(lstatSync(pinned,{bigint:true})))return deny(failure);
        if(audit.modelStatus!=='onnx')return {audit:{modelStatus:'failed',inspectionScope:'not_inspected'},denial:failure};
        if(mode && credential(text,[...labels,...categories(inspected)],audit))return deny('SENSITIVE_CONTENT_DENIED');
        const sensitive=!!(audit.modelCount||audit.auditMaskCount||audit.modelCategories.length||rules(inspected));
        if(sensitive&&this.selective&&input.Path===target){
          const value=await sanitize(text);
          if(!valid())return deny(failure);
          return {audit:{...audit,inspectionScope:'file_content'},valid,commit:()=>({Path:this.view(pending?pending():value)})};
        }
        if(mode&&!sensitive&&valid())return {audit:{...audit,inspectionScope:'file_content'},valid,commit:()=>({Path:this.view(text)})};
        return {audit:{...audit,inspectionScope:'file_content'},denial:sensitive?'SENSITIVE_CONTENT_DENIED':undefined,
          valid:()=>this.current()&&same(lstatSync(pinned,{bigint:true}))};
      }finally{closeSync(fd);}
    }catch{return deny(failure);}
  }
}