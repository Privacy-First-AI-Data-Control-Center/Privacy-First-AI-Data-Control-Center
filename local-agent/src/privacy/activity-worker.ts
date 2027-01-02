import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';
import {dirname} from 'node:path';
import {z} from 'zod';
import {auditFields,scanReport,type ActivityScanner} from '../events/model-audit.js';

const failure={modelStatus:'failed'} as const;
const spanReply=z.array(z.object({
 start:z.number().int().nonnegative(),end:z.number().int().positive(),
 kind:z.enum([...auditFields.modelCategories.element.options,'OTHER']),
}).strict()).max(10000);
function validSpans(reply:unknown,text:string){
 if(!Array.isArray(reply)||reply.length>10000)return;
 const checked=spanReply.safeParse(reply);
 if(!checked.success)return;
 // Inputs are well-formed UTF-16. No boundary can point at a low surrogate.
 const splitsPair=(offset:number)=>/[\uDC00-\uDFFF]/.test(text.charAt(offset));
 let cursor=0;
 for(const {start,end} of checked.data){
  if(start<cursor||start>=end||end>text.length||splitsPair(start)||splitsPair(end))return;
  cursor=end;
 }
 return checked.data;
}
// A single bounded request at a time; never retry a possibly inspected payload.
export class ActivityWorker implements ActivityScanner {
 private child?:ChildProcessWithoutNullStreams;
 private pending?: (value:unknown)=>void;
 private replyLimit=2048;
 private startup?:Promise<void>;
 private stopped=false;
 private retryAfter=0;
 private recovery?:NodeJS.Timeout;
 private failures=0;
 private initialized=false;
 private tail:Promise<void>=Promise.resolve();
 private depth=0;
 get ready(){return this.initialized;}
 constructor(private python:string,private script:string,private model:string){}
 private stop(){
  const old=this.child;this.child=undefined;this.initialized=false;
  clearTimeout(this.recovery);
  if(!this.stopped){
   // Recover independently of requests. Never replay the failed payload.
   const delay=Math.min(60000,1000*2**Math.min(6,this.failures++));
   this.retryAfter=Date.now()+delay;
   this.recovery=setTimeout(()=>{this.retryAfter=0;void this.warm();},delay).unref();
  }
  old?.kill('SIGKILL');this.pending?.(failure);
 }
 close(){this.stopped=true;this.stop()}
 private receive(timeout:number,limit=2048){
  this.replyLimit=limit;
  return new Promise<unknown>(resolve=>{
   const timer=setTimeout(()=>this.stop(),timeout);
   this.pending=value=>{clearTimeout(timer);this.pending=undefined;resolve(value)};
  });
 }
 warm():Promise<void>{
  if(this.startup)return this.startup;
  if(this.ready||this.stopped||Date.now()<this.retryAfter)return Promise.resolve();
  clearTimeout(this.recovery);
  this.startup=this.launch().catch(()=>this.stop()).finally(()=>{this.startup=undefined});return this.startup;
 }
 private async launch(){
  const child=this.child=spawn(this.python,['-I','-B','-u','-c',
   'import sys,runpy,os;sys.path.insert(0,os.path.dirname(sys.argv[1]));runpy.run_path(sys.argv[1],run_name="__main__")',this.script],{
   cwd:dirname(this.script),windowsHide:true,env:{PFAI_MODEL_DIR:this.model,LC_ALL:'C.UTF-8',OPENBLAS_NUM_THREADS:'1',TOKENIZERS_PARALLELISM:'false',OMP_NUM_THREADS:'1'}});
  const failed=()=>{if(this.child===child)this.stop()};
  child.on('error',failed);child.on('exit',failed);child.stdin.on('error',failed);
  child.stderr.resume();child.stdout.on('error',failed);child.stderr.on('error',failed);
  let line='';child.stdout.setEncoding('utf8');
  child.stdout.on('data',(chunk:string)=>{
   if(this.child!==child)return;
   line+=chunk;
   if(line.length>this.replyLimit||!this.pending)return failed();
   const end=line.indexOf('\n');if(end<0)return;
   if(end!==line.length-1)return failed();
   try{const value:unknown=JSON.parse(line);line='';this.pending(value)}catch{failed()}
  });
  const hello=await this.receive(15000);
  if(this.child===child && hello && typeof hello==='object' && 'ready' in hello && hello.ready===true)this.initialized=true;
  else failed();
 }
 async scan(values:string[]):Promise<unknown>{
  if(!Array.isArray(values))return failure;
  return this.request(values);
 }
 async mask(text:string):Promise<string>{
  if(typeof text!=='string'||Buffer.byteLength(text)>65536||/[\uD800-\uDFFF]/u.test(text))throw Error('Masking failed');
  const result=await this.request({mask:text});
  if(typeof result!=='string')throw Error('Masking failed');
  return result;
 }
 async spans(text:string){
  if(typeof text!=='string'||Buffer.byteLength(text)>65536||/[\uD800-\uDFFF]/u.test(text))throw Error('Detection failed');
  const result=await this.request({spans:text});
  if(!Array.isArray(result))throw Error('Detection failed');
  return result;
 }
 private async request(values:string[]|{mask:string}|{spans:string}){
  if(this.depth>=8||this.stopped)return failure;
  if(!this.ready){void this.warm();return failure}
  // CPU inference cost grows with token windows. Keep a bounded queue wait
  // separate from the execution budget; a queued timeout must not kill a worker.
  const deadline=Date.now()+12000;
  const size=Array.isArray(values)?values.reduce((n,v)=>n+Buffer.byteLength(v),0):Buffer.byteLength('mask' in values?values.mask:values.spans);
  const budget=size>=4096?12000:2900;
  this.depth++;
  const result=this.tail.then(async()=>{
   const left=deadline-Date.now();if(!this.ready||!this.child||left<1)return failure;
   // A compact span needs <64 ASCII bytes, including five-digit offsets.
   const limit=Array.isArray(values)?2048:
    'spans' in values?64*10000+3:6*65536+90000+3;
   const response=this.receive(budget,limit);
   this.child.stdin.write(JSON.stringify(values)+'\n');
   const reply=await response;
   // A well-formed negative response is not a transport fault. Deny only
   // this request. Corrupt replies, timeouts and exits still restart the child.
   if(z.strictObject({modelStatus:z.literal('failed')}).safeParse(reply).success)return failure;
   if('spans' in values){
    const spans=validSpans(reply,values.spans);
    if(spans)return spans;
    this.stop();return failure;
   }
   if('mask' in values){
    if(typeof reply==='string'&&Buffer.byteLength(reply)<=65536+80000)return reply;
    this.stop();return failure;
   }
   const checked=scanReport.safeParse(reply);
   if(!checked.success){this.stop();return failure}
   this.failures=0;
   return checked.data;
  }).catch(()=>{this.stop();return failure}).finally(()=>{this.depth--});
  this.tail=result.then(()=>{});return result;
 }
}
