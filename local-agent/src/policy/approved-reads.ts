import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { sensitiveName } from './selective-list.js';

const directory=constants.O_DIRECTORY|constants.O_RDONLY|constants.O_NOFOLLOW;
const pinned=(fd:number)=>`/proc/self/fd/${fd}`;
function safePart(s:string){
  return /^[a-zA-Z0-9][a-zA-Z0-9_. -]{0,180}$/.test(s)&&!/[. ]$/.test(s)&&!sensitiveName(s);
}
// Only these OS-defined roots can be opened by a computer-wide consent.
export function volumeParents(){
  const user=basename(homedir());
  return ['/mnt',join('/media',user),join('/run/media',user)];
}
export function computerRoot(path:string){
  return path===homedir()||volumeParents().includes(dirname(path))&&safePart(basename(path));
}
// Additional, session-local read scope. Only the local owner controls can select it.
// Keep this separate from the private write root, previews and vault identity.
export class ApprovedReads {
  private fd=-1;
  private readonly refs=new Map<string,{target:string,key:string,start:number,end:number,expires:number,current:()=>boolean}>();
  private code='';
  enableRestore(){return this.code=randomBytes(12).toString('hex');}
  get reversible(){return !!this.code;}
  identity(){const s=fstatSync(this.fd,{bigint:true});return `${s.dev}:${s.ino}`;}
  shareRestore(code:string){if(this.computer&&/^[a-f0-9]{24}$/.test(code))this.code=code;}
  // Store offsets, never the original values. The terminal must re-open the
  // same file version. Neither the hook nor the activity feed can restore it.
  remember(kind:string,target:string,key:string,start:number,end:number,current:()=>boolean){
    if(!this.code||!this.current()||!current())throw Error('Expired scope');
    const now=Date.now();
    for(const [token,row] of this.refs){
      if(row.expires<=now)this.refs.delete(token);
      else if(row.target===target&&row.key===key&&row.start===start&&row.end===end&&
        token.startsWith(`[[PRIVATE_${kind}_`)&&row.current())return token;
    }
    const token=`[[PRIVATE_${kind}_${randomBytes(16).toString('hex')}]]`;
    if(/^(EMAIL|PHONE|PERSON|LOCATION)$/.test(kind)){
      if(this.refs.size>=512)this.refs.delete(this.refs.keys().next().value!);
      this.refs.set(token,{target,key,start,end,current,expires:now+900000});
    }
    return token;
  }
  locate(code:string,token:string){
    const row=this.refs.get(token);
    if(!this.code||this.code!==code||!row||row.expires<=Date.now()||!this.current()||!row.current())throw Error('Invalid reference');
    const {target,key,start,end}=row;
    if(this.snapshot(target,()=>false).key!==key)throw Error('Source changed');
    return {folder:this.folder,target,key,start,end,computer:this.computer};
  }
  constructor(readonly folder:string,private computer=false){
    const home=homedir();
    const allowed=computer?computerRoot(folder):folder.startsWith(home+'/')&&folder.slice(home.length+1).split('/').every(safePart);
    if(!allowed||folder==='/'||realpathSync(folder)!==folder)throw Error('Invalid read root');
    this.fd=openSync(folder,directory);
    if(!this.current()){this.close();throw Error('Unsafe project');}
  }
  close(){this.refs.clear();this.code='';if(this.fd>=0)closeSync(this.fd);this.fd=-1;}
  current(){
    if(this.fd<0)return false;
    try{
      const stat=fstatSync(this.fd,{bigint:true});
      return stat.uid===BigInt(process.getuid!())&&!(stat.mode&0o022n)&&
        realpathSync(this.folder)===this.folder&&realpathSync(pinned(this.fd))===this.folder;
    }catch{return false;}
  }
  snapshot(target:string,exclude:(path:string)=>boolean){
    if(!target.startsWith(this.folder+'/'))throw Error('Not selected');
    const parts=target.slice(this.folder.length+1).split('/');
    if(parts.length>16||!parts.every(safePart)||!/[.](?:txt|md|py|tsx?|jsx?|mjs|cjs|json|csv|css|html|rs|toml|ya?ml|sh)$/i.test(target))throw Error('Unsupported path');
    const inspect=(copy:boolean)=>{
      if(!this.current()||exclude(this.folder))throw Error('Restricted root');
      const stack:number[]=[];
      try{
        let fd=this.fd, path=this.folder;
        const device=fstatSync(fd,{bigint:true}).dev;
        for(const [i,part] of parts.entries()){
          path=join(path,part);
          if(exclude(path))throw Error('Restricted path');
          const last=i===parts.length-1;
          fd=openSync(join(pinned(fd),part),last?constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK:directory);
          stack.push(fd);
          const s=fstatSync(fd,{bigint:true});
          if(s.uid!==BigInt(process.getuid!())||s.dev!==device||(s.mode&0o022n)||realpathSync(pinned(fd))!==path||
             (last&&(!s.isFile()||s.nlink!==1n||s.size>32768n)))throw Error('Unsafe entry');
        }
        const before=fstatSync(fd,{bigint:true});
        const key=`${before.dev}:${before.ino}:${before.ctimeNs}:${before.size}`;
        if(!copy)return {key,text:''};
        const buf=Buffer.alloc(Number(before.size)+1);
        if(readSync(fd,buf,0,buf.length,0)!==Number(before.size)||fstatSync(fd,{bigint:true}).ctimeNs!==before.ctimeNs||
           realpathSync(pinned(fd))!==target)throw Error('Changed file');
        const text=new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,-1));
        if(text.includes('\0'))throw Error('Binary');
        return {key,text};
      }finally{for(const fd of stack.reverse())closeSync(fd);}
    };
    const {key,text}=inspect(true);
    return {text,key,valid:()=>{try{return inspect(false).key===key;}catch{return false;}}};
  }
}
