import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openSync, closeSync, mkdtempSync, mkdirSync, cpSync, writeFileSync, rmSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';

test('installer bridge denies unavailable inspection and applies only verified native replacements',t=>{
  const root=mkdtempSync(join(tmpdir(),'bridge-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const script='integrations/claude-code/installer/antigravity-hook-bridge.mjs';
  for(const path of [script,'connected/protocol.mjs']){
    mkdirSync(dirname(join(root,path)),{recursive:true});
    cpSync(new URL('../../'+path,import.meta.url),join(root,path));
  }
  const preload=join(root,'stub.mjs');
  writeFileSync(preload,`globalThis.fetch=async(url,opts)=>{
    if(process.env.CASE==='offline')throw Error('offline');
    const p=JSON.parse(opts.body);
    if(p.nativeTool!=='run_command'||p.tool_input.CommandLine!=='ls')return Response.json({},{status:400});
    return Response.json({queued:true,connector:'antigravity',hookEventName:'PreToolUse',decision:'redact',
      status:'rewrite_requested',enforcement:'rewrite_requested',agyOverwrite:{CommandLine:process.env.CASE==='good'?"printf ''":"unverified"}});
  };`);
  const payload=join(root,'payload.json');
  writeFileSync(payload,JSON.stringify({hookEventName:'PreToolUse',cwd:root,toolCall:{name:'run_command',args:{CommandLine:'ls'}}}));
  const run=kind=>{
    const fd=openSync(payload,'r');
    try{return JSON.parse(execFileSync(process.execPath,['--import',preload,join(root,script),'PreToolUse','antigravity'],{
      cwd:root,env:{HOME:root,CASE:kind},stdio:[fd,'pipe','pipe'],encoding:'utf8',timeout:5000}));}finally{closeSync(fd);}
  };
  assert.equal(run('offline').decision,'deny');
  assert.equal(run('invalid').decision,'deny');
  assert.deepEqual(run('good'),{decision:'allow',overwrite:{CommandLine:"printf ''"}});
});
