// Compile read-only intents, never a shell program. No token reaches a subprocess.
export class DiscoveryError extends Error {
  constructor(readonly detail:'command'|'depth'|'folder'|'limit'|'scanner') { super(detail); }
}
function reject():never { throw new DiscoveryError('command'); }
type Pattern={value:string;ignoreCase:boolean};
export type Query={kind:'pwd'|'ls'|'find';roots:string[];glob:boolean;depth:number;min:number;
  entry?:'d'|'f';names:Pattern[];omit:Pattern[];limit:number};

function tokens(line:string){
  if(!line.trim() || line.length>2048 || /[\x00-\x08\x0a-\x1f\x7f]/.test(line)) reject();
  // No substitutions, shell comments, escaped operators or quoted command names.
  const token=/[ \t]+|&&|;|\||2>|\\[()]|(?:[a-zA-Z0-9._/~$*!-]|\\ |"[a-zA-Z0-9._ /~$*!-]+"|'[a-zA-Z0-9._ /*!-]+')+/y;
  const result:string[]=[];
  for(let i=0;i<line.length;){
    token.lastIndex=i;
    const raw=token.exec(line)?.[0];
    if(!raw || result.length>=128)reject();
    i=token.lastIndex;
    if(!raw.trim())continue;
    if(!result.length||[';','&&','|'].includes(result.at(-1)!)){
      if(!/^[a-z]+$/.test(raw))reject();
    }
    const value=raw.replace(/["']/g,'').replaceAll('\\ ',' ');
    if(value.includes('$')&&!/^\$HOME(?:\/[^$]*)?$/.test(value))reject();
    result.push(value);
  }
  return result;
}

function parseStage(args:string[],computer:boolean):Query {
  const kind=args.shift();
  if(kind!=='ls'&&kind!=='find'&&kind!=='pwd')reject();
  const query:Query={kind,roots:[],glob:false,depth:1,min:1,names:[],omit:[],limit:256};
  const pipe=args.indexOf('|');
  if(pipe>=0){
    const tail=args.splice(pipe).join(' ');
    const head=/^\| head (?:-n ?|-)?([1-9]\d{0,2})$/.exec(tail);
    if(!head||kind==='pwd')reject();
    query.limit=Number(head[1]);
  }
  if(args.at(-2)==='2>'&&args.at(-1)==='/dev/null')args.splice(-2);
  if(args.includes('2>'))reject();
  if(kind==='pwd'&&args.length)reject();
  let end=false;
  while(args.length){
    const word=args[0]!;
    if(!end && word==='--'){end=true;args.shift();continue;}
    if(kind==='ls'&&!end&&/^-[dalh1A]{1,6}$/.test(word)){
      if(word.includes('d'))query.glob=true;
      args.shift();continue;
    }
    if(/^[-!\\]/.test(word))break;
    if(query.roots.length>=12)reject();
    query.roots.push(args.shift()!);
  }
  if(!query.roots.length)query.roots.push('.');
  if(kind!=='find'){
    if(args.length)reject();
    if(query.glob)query.roots=query.roots.map(root=>{
      if(root==='*/')return '.';
      if(!root.endsWith('/*/'))reject();
      return root.slice(0,-2);
    });
    return query;
  }
  query.limit=Math.min(query.limit,100);
  let depth=false,min=false,dirs=false;
  function pattern(path:boolean):Pattern{
    const op=args.shift(),value=args.shift();
    if(!op||!value||!(path?['-path','-ipath']:['-name','-iname']).includes(op))reject();
    if(path ? !/^[a-zA-Z0-9._ /*-]{1,128}$/.test(value)||!value.includes('/') : !/^[a-zA-Z0-9._ *-]{1,64}$/.test(value))reject();
    return {value,ignoreCase:op.startsWith('-i')};
  }
  while(args.length){
    const op=args.shift()!;
    if(op==='-maxdepth'||op==='-mindepth'){
      const n=args.shift();
      if(!n||!(computer?/^[0-8]$/:/^[0-5]$/).test(n))throw new DiscoveryError('depth');
      if(op==='-maxdepth'){
        if(depth||n==='0')throw new DiscoveryError('depth');
        query.depth=Number(n);depth=true;
      }else{
        if(min)reject();
        query.min=Number(n);min=true;
      }
    }else if(op==='-type'&&!dirs){
      const type=args.shift();
      if(type!=='d'&&!(computer&&type==='f'))reject();
      query.entry=type;dirs=true;
    }
    else if(op==='-print'&&!args.length)break;
    else if(op==='-not'||op==='!')query.omit.push(pattern(true));
    else if(op==='-a'||op==='-and'){
      if(!args.length||(!dirs&&!query.omit.length&&!query.names.length)||['-a','-and'].includes(args[0]!))reject();
    }else{
      if(query.names.length)reject();
      const group=op==='\\(';
      if(!group)args.unshift(op);
      query.names.push(pattern(false));
      while(args[0]==='-o'||args[0]==='-or'){
        args.shift();query.names.push(pattern(false));
      }
      if(group&&args.shift()!=='\\)')reject();
    }
  }
  if(!depth&&computer){query.depth=8;depth=true;}
  if(!depth||query.min>query.depth)throw new DiscoveryError('depth');
  if(!dirs&&!query.names.length)reject();
  return query;
}

export function parseDiscovery(line:string,computer=false){
  const words=tokens(line);
  const split=words.findIndex(v=>v===';'||v==='&&');
  if(split===-1)return [parseStage(words,computer)];
  const left=parseStage(words.slice(0,split),computer);
  const right=words.slice(split+1);
  if(words[split]===';'&&right.slice(0,3).join(' ')==='echo --- ;')right.splice(0,3);
  const other=parseStage(right,computer);
  if(![left,other].some(q=>q.kind==='ls')||![left,other].some(q=>q.kind==='find'))reject();
  // Prioritize matches before adding the companion listing.
  return left.kind==='find'?[left,other]:[other,left];
}
