// Owner terminal only. Never accept a reveal code or reference via argv.
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {Writable} from 'node:stream';
import {requestProject} from './project-control.mjs';
import {ApprovedReads} from '../dist/policy/approved-reads.js';

const dir=join(homedir(),'.local/share/privacy-first-agent');
const ask=async request=>{
  const result=await requestProject(dir,request);
  if(result?.ok!==true)throw Error();
  return result;
};
async function run(args){
  const [arg,option]=args;
  if(!arg||arg==='--help'){
    console.log('privacy-project computer [--restore] | FOLDER [--restore] | status | off | reveal\nFor example, inside your project: privacy-project .');return;
  }
  if(args.length>2||(option!==undefined&&(option!=='--restore'||['status','off','reveal'].includes(arg))))throw Error();
  if(arg==='status'){
    const r=await ask({op:'status'});
    console.log((r.computer?(r.moderate&&r.ready?'Computer reads enabled.':'Computer reads paused.'):r.active?'Project selected.':'No project selected.')+' '+(r.ready?'Ready for scanned reads.':'Check policy mode and detector.'));return;
  }
  if(!process.stdin.isTTY||!process.stdout.isTTY){
    console.error('Use your own interactive terminal, not an AI tool or pipe.');process.exitCode=2;return;
  }
  const hidden=arg==='reveal';
  const rl=createInterface({input:process.stdin,terminal:true,historySize:0,
    output:hidden?new Writable({write(chunk,enc,done){done();}}):process.stdout});
  try{
    if(arg==='off'){
      await ask({op:'off'});console.log('Extra read access removed. Hook unchanged.');return;
    }
    if(hidden){
      process.stdout.write('Local display only. Enter your restore code (hidden): ');
      const code=await rl.question('');
      process.stdout.write('\nPaste one personal reference (hidden): ');
      const token=await rl.question('');process.stdout.write('\n');
      if(!/^[0-9a-f]{24}$/.test(code)||!/^\[\[PRIVATE_(EMAIL|PHONE|PERSON|LOCATION)_[0-9a-f]{32}\]\]$/.test(token))throw Error();
      const {folder,target,key,start,end,computer}=await ask({op:'locate',token,code});
      const scope=new ApprovedReads(folder,computer===true);
      try{
        const snapshot=scope.snapshot(target,()=>false);
        if(snapshot.key!==key||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>=end||end>snapshot.text.length||!snapshot.valid())throw Error();
        console.log(JSON.stringify(snapshot.text.slice(start,end)).replace(/[\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,'?'));
      }finally{scope.close();}
      return;
    }
    const computer=arg==='computer';
    const folder=computer?undefined:resolve(arg);
    if(folder)new ApprovedReads(folder).close();
    const state=await ask({op:'status'});
    if(!state.ready||(computer&&!state.moderate))throw Error();
    const restore=option==='--restore';
    if(computer){
      console.log('Moderate mode: allow AGY scanned reads and filtered file searches across your Home and eligible mounted data drives?');
      console.log('Applies to all AGY sessions on this device and workspace. Replaces your project selection and persists across agent restarts.');
      console.log('Ordinary text may reach the AI. Detected personal data is masked; blocked paths, credentials and Strict restrictions stay in force.');
      console.log('Detection can miss sensitive data. To revoke, run privacy-project off.');
    }else console.log(`AGY scanned reads only: ${folder}\nReplaces the current selection until removed or the agent stops. All AGY sessions on this agent can request reads. Blocks remain active.`);
    if(restore)console.log('Enable local personal-data references for 15 minutes per reference. Never share the restore code.');
    if((await rl.question('Allow? Type yes: '))!=='yes'){console.log('Cancelled.');process.exitCode=1;return;}
    const r=await ask({...(computer?{op:'computer'}:{op:'select',folder}),confirm:true,...(restore?{restore:true}:{})});
    console.log('Scanned reads enabled. Use agy now.');
    if(restore&&/^[a-f0-9]{24}$/.test(r.code))console.log('Private restore code: '+r.code);
  }finally{rl.close();}
}
run(process.argv.slice(2)).catch(()=>{
  console.error(process.argv[2]==='reveal'?'Cannot reveal: check code, reference, policy, file version or expiry.':
    'Project control unavailable. Check the running selective agent, Normal/Moderate mode and an owned project under Home without links or group/other write access.');process.exitCode=1;
});
