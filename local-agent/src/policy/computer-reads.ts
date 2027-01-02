import {randomUUID,createHash} from 'node:crypto';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {closeSync,constants,fstatSync,lstatSync,openSync,readdirSync,readFileSync,realpathSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {ApprovedReads,volumeParents,computerRoot} from './approved-reads.js';

// No hooks, paths, cwd or environment flags can turn this on. Consent belongs
// to the local installation, server, workspace and device, not to an AI tool.
export class ComputerReads {
  private roots:ApprovedReads[]=[];
  private record='';
  constructor(private state?:{dir:string;scope:string}){
    if(!state)return;
    try{
      const saved=this.read();
      if(!saved)return;
      const keys:unknown=JSON.parse(saved);
      if(!Array.isArray(keys)||!keys.length||keys.length>16||keys.some(x=>typeof x!=='string'||!/^[a-f0-9]{64}$/.test(x)))return;
      const roots=this.open(keys);
      this.record=saved;this.roots=roots;
    }catch{/* A stale or unavailable owner grant never expands access. */}
  }
  private file(){
    if(!this.state)throw Error();
    const {dir,scope}=this.state;
    const stat=lstatSync(dir);
    if(!/^[a-f0-9]{64}$/.test(scope)||realpathSync(dir)!==dir||!stat.isDirectory()||stat.uid!==process.getuid!()||(stat.mode&0o077))throw Error();
    return join(dir,'computer-reads-'+scope+'.json');
  }
  private read(){
    const file=this.file();
    if(!lstatSync(file,{throwIfNoEntry:false}))return '';
    const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
      const s=fstatSync(fd);
      if(!s.isFile()||s.uid!==process.getuid!()||s.nlink!==1||s.size>2048||(s.mode&0o077))throw Error();
      return readFileSync(fd,'utf8');
    }finally{closeSync(fd);}
  }
  private id(root:ApprovedReads){
    return createHash('sha256').update(JSON.stringify([root.folder,root.identity()])).digest('hex');
  }
  private open(saved?:string[]){
    const home=new ApprovedReads(homedir(),true);
    if(saved&&saved[0]!==this.id(home)){home.close();throw Error('Home changed');}
    const roots=[home];
    for(const parent of volumeParents()){
      try{
        if(realpathSync(parent)!==parent)continue;
        for(const item of readdirSync(parent,{withFileTypes:true}).slice(0,64)){
          if(roots.length>=16)break;
          const path=join(parent,item.name);
          if(!item.isDirectory()||!computerRoot(path))continue;
          try{
            const root=new ApprovedReads(path,true);
            if(saved&&!saved.includes(this.id(root)))root.close();else roots.push(root);
          }catch{/* Skip unavailable, shared and non-owned volumes. */}
        }
      }catch{/* This volume parent may not exist. */}
    }
    return roots;
  }
  get active(){
    try{return !!this.roots[0]?.current()&&(!this.state||this.read()===this.record);}catch{return false;}
  }
  get available(){return this.active?this.roots.filter(root=>root.current()):[];}
  access(path:string){return this.available.find(root=>path.startsWith(root.folder+'/'));}
  enable(restore:boolean){
    const next=this.open();
    try{
      const value=JSON.stringify(next.map(root=>this.id(root)));
      if(this.state){
        const file=this.file(),temp=file+'.'+randomUUID();
        writeFileSync(temp,value,{flag:'wx',mode:0o600,flush:true});
        try{renameSync(temp,file);}catch{unlinkSync(temp);throw Error('Cannot save permission');}
      }
      this.close();this.record=value;this.roots=next;
      if(restore){
        const code=next[0]!.enableRestore();for(const r of next.slice(1))r.shareRestore(code);return code;
      }
      return undefined;
    }catch(e){for(const r of next)r.close();throw e;}
  }
  locate(code:string,token:string){
    for(const root of this.available){try{return root.locate(code,token);}catch{/* Different volume or stale reference. */}}
    throw Error('Unavailable');
  }
  disable(){
    this.close();
    if(this.state){const file=this.file();if(lstatSync(file,{throwIfNoEntry:false}))unlinkSync(file);}
  }
  close(){for(const root of this.roots)root.close();this.roots=[];this.record='';}
}
