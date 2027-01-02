import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,chmodSync,lstatSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {serveProjects,requestProject} from '../project-control.mjs';

test('terminal owner can inspect status but piped consent cannot grant access', {skip:process.platform!=='linux'},async t=>{
 const home=mkdtempSync(join(tmpdir(),'cli.'));
 t.after(()=>rmSync(home,{recursive:true,force:true}));
 const dir=join(home,'.local/share/privacy-first-agent');mkdirSync(dir,{recursive:true,mode:0o700});
 const scope={ready:true,folder:null,select(folder){this.folder=folder;}};
 const server=await serveProjects(dir,()=>scope);t.after(()=>server.close());
 assert.equal(lstatSync(join(dir,'project.sock')).mode&0o777,0o600);
 async function run(arg){
  const p=spawn(process.execPath,[fileURLToPath(new URL('../project-cli.mjs',import.meta.url)),arg],{cwd:home,env:{HOME:home}});
  let text='';p.stdout.on('data',s=>text+=s);p.stderr.on('data',s=>text+=s);
  p.stdin.on('error',()=>{});p.stdin.end('yes\n');const [code]=await once(p,'close');return {code,text};
 }
 const status=await run('status');assert.equal(status.code,0);assert.match(status.text,/No project/);
 const help=await run('--help');assert.match(help.text,/computer/);
 for(const arg of ['.','computer','reveal','off']){
  const result=await run(arg);assert.notEqual(result.code,0);assert.match(result.text,/interactive terminal/);
 }
 assert.equal(scope.folder,null);
 assert.equal((await requestProject(dir,{op:'status',folder:home})).ok,false);
 chmodSync(dir,0o755);await assert.rejects(requestProject(dir,{op:'status'}));
});
