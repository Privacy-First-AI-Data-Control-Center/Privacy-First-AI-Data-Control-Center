import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, realpathSync } from 'node:fs';

const sensitive = /secret|sensitive|confidential|private|cred|pass|pwd|auth|cookie|session|token|key|cert|vault|shadow|sudoers|ssh|id_rsa|id_ed25519|id_ecdsa|id_dsa|wallet|netrc|npmrc|kubeconfig|service[-_.]?account/i;
const credential = /(?:^|[._-])(?:env|aws|pem|p12|pfx|ppk|jks|crt|der|gpg|kdbx|sk|rk|pk|gh[pousr]|pat|github_pat|glpat|xox[a-z]|bearer)(?:[._-]|$)|AKIA|ASIA[A-Z0-9]|AIza|eyJ|[a-z0-9]{20}|\d{7}/i;

function visible(name: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(name) && !sensitiveName(name);
}

// Build a bounded snapshot now. The replacement never accesses the filesystem.
export function safeCommand(input: Record<string, unknown>, root: string, fd: number,
  cwd: string | undefined, broker = false, exclude:(path:string)=>boolean=()=>false): string | undefined {
  const line = input.CommandLine;
  if (typeof line !== 'string' || line !== input.command || line.length > 4096) return undefined;
  if (!/^\/[a-zA-Z0-9._/-]+$/.test(root) || (cwd !== undefined && cwd !== root)) return undefined;
  for (const key of ['Cwd', 'cwd', 'WorkingDirectory', 'working_directory']) {
    if (Object.hasOwn(input, key) && input[key] !== root) return undefined;
  }
  if (broker && (cwd === root || input.Cwd === root)) {
    const use = /^pf-use (github-profile|openai-models|custom) (\[\[PRIVATE_(?:SECRET_KEY|AUTH_TOKEN)_[a-f0-9]{32}\]\]|[a-f0-9]{12})$/.exec(line);
    if (use && realpathSync(`/proc/self/fd/${fd}`) === root) {
      const id = use[2].length === 12 ? use[2] : createHash('sha256').update(use[2]).digest('hex').slice(0,12);
      return `/usr/bin/python3 -I -S /opt/privacy-first-agent/resources/app/desktop/pf_use.py ${use[1]} ${id}`;
    }
  }
  // Hooks run before shell expansion. Derive the only accepted alias from the
  // trusted root, not from the incoming command. Never execute that command.
  const home = homedir();
  const target = line.split(' ').at(-1)?.replace(/\/$/, '');
  const explicitRoot = target === root || (home.startsWith('/') && root.startsWith(`${home}/`)
    && target === `~${root.slice(home.length)}`);
  if (cwd !== root && input.Cwd !== root && !explicitRoot) return undefined;
  if (line !== 'pwd') {
    const args = line.split(' ');
    if (args.shift() !== 'ls') return undefined;
    if (explicitRoot || args.at(-1) === '.' || args.at(-1) === './') args.pop();
    if (args.length > 4 || !args.every(arg => /^-[alh1]{1,4}$/.test(arg))) return undefined;
  }
  try {
    const pinned = `/proc/self/fd/${fd}`;
    if (realpathSync(pinned) !== root) return undefined;
    if (line === 'pwd') {
      if (root.split('/').some(part => sensitive.test(part) || credential.test(part))) return undefined;
      return `printf '%s\n' '${root}'`;
    }
    const dir = opendirSync(pinned);
    const names: string[] = [];
    try {
      for (let count = 0; ; count++) {
        const entry = dir.readSync();
        if (!entry) break;
        if (count >= 1024) return undefined;
        if ((entry.isFile() || entry.isDirectory()) && visible(entry.name) && !exclude(join(root,entry.name))) names.push(entry.name);
      }
    } finally {
      dir.closeSync();
    }
    return names.length ? `printf '%s\n' ${names.sort().map(name => `'${name}'`).join(' ')}` : "printf ''";
  } catch {
    return undefined;
  }
}
import {inspectActivity,type ActivityScanner} from '../events/model-audit.js';
import { join } from 'node:path';

export type ProtectionMode = 'normal' | 'moderate' | 'strict';

export function sensitiveName(name:string) {
  return name.startsWith('.') || sensitive.test(name) || credential.test(name.replaceAll(' ', '-')) ||
    /personal|payroll|bank|medical|finance|taxes|passport|identity|pii|login|password|backup|address|contacts|otp|recovery|signature|^mail$|^(pictures|videos|music|downloads|node_modules)$|\.(db|sqlite|sql|zip|p12|ovpn)$/i.test(name);
}

function ordinary(name:string) {
  return /^[a-zA-Z0-9][a-zA-Z0-9._ -]{0,79}$/.test(name) && !/[. ]$/.test(name) && !sensitiveName(name);
}

import {DiscoveryError,parseDiscovery,type Query} from './discovery-query.js';
const directoryFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY | constants.O_NONBLOCK;

export function knownDiscoveryFields(input:Record<string,unknown>){
  return Object.keys(input).every(key=>['command','CommandLine','Cwd','cwd','WorkingDirectory','working_directory',
    'Blocking','WaitMsBeforeAsync','SafeToAutoRun','Description','explanation','toolSummary'].includes(key));
}
// Only a small grammar. Neither a shell nor a filesystem-capable command receives the input.
export function homeSnapshot(input:Record<string,unknown>, cwd:string|undefined,
    exclude:(absolute:string)=>boolean, mode:ProtectionMode,granted:readonly import('./approved-reads.js').ApprovedReads[]=[]):string[]|undefined {
  const line=input.CommandLine;
  const home=homedir();
  if(mode==='strict'||process.platform!=='linux'||!home.startsWith('/')||home==='/'||realpathSync(home)!==home ||
      typeof line!=='string'||line!==input.command||line.length>2048||
      !knownDiscoveryFields(input))return;
  for(const key of ['toolSummary','Description','explanation']){
    if(Object.hasOwn(input,key)&&(typeof input[key]!=='string'||input[key].length>1024))return;
  }
  const locations:unknown[]=['Cwd','cwd','WorkingDirectory','working_directory']
    .filter(k=>Object.hasOwn(input,k)&&input[k]!=='').map(k=>input[k]);
  if(cwd!==undefined&&cwd!=='')locations.push(cwd);
  const canonical=(v:unknown)=>v==='~'||v==='~/'?home:typeof v==='string'?v.replace(/\/$/,''):'';
  const base=locations.length?canonical(locations[0]):home;
  const computer=mode==='moderate'&&granted.length>0;
  const allowed=computer?granted.filter(r=>r.current()).map(r=>r.folder):[home];
  const anchor=(path:string)=>allowed.find(root=>root===path||path.startsWith(root+'/'));
  const parts=(path:string)=>path===anchor(path)?[]:path.slice(anchor(path)!.length+1).split('/');
  function validate(path:string){
    if(!anchor(path)||parts(path).length>(computer?16:10)||!parts(path).every(ordinary)||exclude(path))
      throw new DiscoveryError('folder');
    return path;
  }
  if(locations.some(v=>canonical(v)!==base))return;
  validate(base);
  function absolute(raw:string){
    const target=raw.replace(/\/$/,'').replace(/^\$HOME(?=\/|$)/,()=>home);
    if(target==='~')return validate(home);
    if(target.startsWith('~/'))return validate(home+target.slice(1));
    if(target.startsWith('/'))return validate(target);
    if(!locations.length||!target)throw new DiscoveryError('folder');
    return validate(target==='.'?base:base+'/'+target.replace(/^\.\//,''));
  }
  const uid=process.getuid!();
  const pinned=(fd:number)=>'/proc/self/fd/'+fd;
  const files=new Set<string>();
  const anchors=new Map<string,number>();
  let inspected=0;
  try {

    // Pin every component before reading. A missing explicit root is skippable
    // in a multi-root request; a link, policy denial or owner mismatch is not.
    function read(path:string,q:Query,optional=false):string[]|undefined {
      const fds:number[]=[];
      try {
        const origin=anchor(path);
        if(!origin||exclude(origin))throw new DiscoveryError('folder');
        if(!anchors.has(origin))anchors.set(origin,openSync(origin,directoryFlags));
        let fd=anchors.get(origin)!,current=origin;
        const device=fstatSync(fd).dev;
        function check(){
          const stat=fstatSync(fd);
          if(stat.uid!==uid||stat.dev!==device||realpathSync(pinned(fd))!==current||exclude(current))
            throw new DiscoveryError('folder');
        }
        check();
        for(const part of parts(path)){
          current=join(current,part);
          if(!ordinary(part)||exclude(current))throw new DiscoveryError('folder');
          try { fd=openSync(join(pinned(fd),part),directoryFlags); }
          catch(error){
            if(optional&&(error as NodeJS.ErrnoException).code==='ENOENT')return;
            throw new DiscoveryError('folder');
          }
          fds.push(fd);check();
        }
        if(q.kind==='pwd')return [path];
        const onlyDirs=q.kind==='find'?(!computer||q.entry==='d'):q.glob||(mode==='moderate'&&path===home);
        const names:string[]=[];
        let count=0,bytes=0;
        const dir=opendirSync(pinned(fd));
        try {
          for(let entry;(entry=dir.readSync());){
            if(++count>1024||++inspected>8192)throw new DiscoveryError('limit');
            const name=entry.name;
            if(!ordinary(name)||(!entry.isDirectory()&&(onlyDirs||!entry.isFile())))continue;
            const stat=lstatSync(join(pinned(fd),name),{throwIfNoEntry:false});
            if(!stat||stat.uid!==uid||stat.dev!==device||(!stat.isDirectory()&&(onlyDirs||!stat.isFile()||stat.nlink!==1))||exclude(join(path,name)))continue;
            if(q.kind==='find'&&stat.isFile())files.add(join(path,name));
            bytes+=name.length+3;
            if(bytes>16384||names.length>=256)throw new DiscoveryError('limit');
            names.push(name);
          }
        }finally{dir.closeSync();}
        check();
        return names.sort();
      }finally{for(const fd of fds.reverse())closeSync(fd);}
    }
    const queries=parseDiscovery(line,computer);
    const output=new Set<string>();
    for(const q of queries){
      // POSIX / means search the authorized user data roots, never the OS root.
      const roots=[...new Set(q.roots.flatMap(raw=>computer&&raw==='/'&&q.kind==='find'?allowed.filter(p=>!exclude(p)):[absolute(raw)]))];
      files.clear();
      const found:string[]=[],overflow:string[]=[];
      type Branch={path:string;level:number;origin:string};
      const branches:Branch[][]=[];
      const workTree=/^(study|studies|projects?|work|workspaces?|dev|code|documents|desktop|repos|src|school|university)$/i;
      // A hidden ancestor of HOME is not a hidden entry in this snapshot.
      // Keep explicit path exclusions absolute and check hidden children as usual.
      const omit=(path:string)=>q.omit.some(p=>matchesName(
        p.value==='*/.*'?path.slice(anchor(path)!.length):path,p.value,p.ignoreCase));
      function children({path,level,origin}:Branch,names:string[],queue:Branch[]){
        let siblings=0;
        for(const name of names){
          const child=join(path,name);
          const display=origin?child.slice(origin.length+1):child;
          if(q.kind!=='find'){
            found.push(q.kind==='pwd'?path:q.glob?child+'/':display);
            continue;
          }
          if(omit(child))continue;
          const wanted=!q.names.length||q.names.some(p=>matchesName(name,p.value,p.ignoreCase));
          const file=files.has(child);
          if(wanted&&(q.entry!=='f'||file)&&level+1>=q.min)(siblings++<(path===home?24:8)?found:overflow).push(display);
          if(file||level+1>=q.depth||display.length>320||omit(child+'/'))continue;
          const next={path:child,level:level+1,origin};
          if(path===home){
            if(computer||workTree.test(name)||(q.names.length&&wanted))branches.push([next]);
          }else if(queue.length<128)queue.push(next);
        }
      }
      let existing=false;
      for(const path of roots){
        const names=read(path,q,roots.length>1);
        if(!names)continue;
        existing=true;
        const queue:Branch[]=[];
        children({path,level:0,origin:roots.length>1?(roots.every(p=>anchor(p)===home)?home:''):path},names,queue);
        if(queue.length)branches.push(queue);
      }
      if(!existing)throw new DiscoveryError('folder');
      // Round-robin so one large work tree cannot hide every other project.
      let budget=computer?160:48;
      while(branches.length&&budget--&&found.length<q.limit&&inspected<8192){
        const queue=branches.shift()!;
        const next=queue.shift()!;
        try { children(next,read(next.path,q)!,queue); }
        catch { /* omit inaccessible or oversized descendants, never explicit roots */ }
        if(queue.length)branches.push(queue);
      }
      for(const value of [...found,...overflow].slice(0,q.limit)){
        if(!/^[a-zA-Z0-9._ /-]+$/.test(value))throw new DiscoveryError('folder');
        output.add(value);
      }
    }
    const result=[...output].slice(0,queries.length>1?100:256).sort();
    if(result.join('   ').length>60000)throw new DiscoveryError('limit');
    return result;
  }finally{for(const fd of anchors.values())closeSync(fd);}
}

function matchesName(name:string,pattern:string,ignoreCase:boolean){
  const value=ignoreCase?name.toLowerCase():name;
  const parts=(ignoreCase?pattern.toLowerCase():pattern).split('*');
  if(parts.length===1)return value===parts[0];
  const first=parts.shift()!,last=parts.pop()!;
  if(!value.startsWith(first)||!value.endsWith(last))return false;
  let offset=first.length;
  for(const part of parts){
    const index=value.indexOf(part,offset);
    if(index<0)return false;
    offset=index+part.length;
  }
  return offset<=value.length-last.length;
}

// The worker scans each name independently. Keep those per-name results, not
// a batch total: a single private entry should not cost repeated full scans or
// suppress unrelated results. Never include names that were not checked.
export async function filteredCommand(names:string[],scanner:ActivityScanner|undefined){
  const clean:string[]=[];
  const deadline=performance.now()+3500;
  for(const name of names.slice(0,256)){
    if(performance.now()>deadline)break;
    const result=await inspectActivity(scanner,[name]);
    if(result.modelStatus!=='onnx')throw Error('Listing scan unavailable');
    if(!result.modelCount&&!result.modelCategories.length&&!result.auditMaskCount)clean.push(name);
  }
  return clean.length ? `printf '%s\n' ${clean.map(n=>`'${n}'`).join(' ')}` : "printf ''";
}