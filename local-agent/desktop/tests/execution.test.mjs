import test from 'node:test';
import assert from 'node:assert/strict';
import {Controller} from '../core.mjs';
import {mkdtempSync,rmSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
const ref='[[PRIVATE_SECRET_KEY_'+'c'.repeat(32)+']]';
const spec={url:'https://api.example.com/check',method:'POST',body:'{"mode":"check"}'};
test('broker resolves one scoped ID and rejects stale approvals',async()=>{
 const app=new Controller({origin:'https://example.invalid'});
 let count=0;
 app.server={privateVault:{list:()=>[{token:ref,kind:'SECRET_KEY'}],request:(t,s,p)=>{assert.ok(t===ref&&s==='custom'&&p===spec);count++;return 201}}};
 const {items:[{id}]}=await app.vault({op:'list'});
 const send=(until)=>app.vault({op:'execute',service:'custom',id,spec,until});
 assert.equal((await send(Date.now()-1)).failed,true);
 assert.equal((await send(Date.now()+10000)).status,201);
 assert.equal(count,1);
});
test('Python and terminal use owner-only socket with one approval per call',async t=>{
 const b=await import('../execution.cjs').catch(()=>null);assert.ok(b?.default?.listen);
 const dir=mkdtempSync(join(tmpdir(),'pf-'));chmodSync(dir,0o700);
 let approve=false,uses=0;
 const server=b.default.listen(dir,async ({service,id},alive)=>{
   assert.equal(service,'custom');assert.match(id,/^[a-f0-9]{12}$/);
   if(!approve||!alive())return; uses++;return 202;
 });
 t.after(()=>{server.close();rmSync(dir,{recursive:true,force:true})});
 await new Promise(r=>server.once('listening',r));
 const file=fileURLToPath(new URL('../pf_use.py',import.meta.url));
 const run=(args)=>promisify(execFile)('/usr/bin/python3',['-I','-S',...args],{env:{XDG_RUNTIME_DIR:dir}});
 await assert.rejects(run([file,'custom',ref]));assert.equal(uses,0);approve=true;
 assert.equal((await run([file,'custom',ref])).stdout,'HTTP 202\n');
 assert.equal((await run(['-c',`import runpy;print(runpy.run_path('${file}')['request']('custom','123abcdef012'))`])).stdout,'202\n');
 await assert.rejects(run([file,'unknown',ref]));assert.equal(uses,2);
});
test('transport rejects shared directories, extra fields and unapproved calls',async t=>{
 const {listen}=await import('../execution.cjs');
 const dir=mkdtempSync(join(tmpdir(),'pf-safe-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 chmodSync(dir,0o755);
 assert.throws(()=>listen(dir,async()=>200));
 chmodSync(dir,0o700);
 let calls=0;
 const server=listen(dir,async()=>{calls++;throw Error('fixture-private');});
 t.after(()=>server.close());
 await new Promise(r=>server.once('listening',r));
 const {connect}=await import('node:net');
 const send=line=>new Promise((resolve,reject)=>{
  const conn=connect(server.address());let out='';
  conn.on('connect',()=>conn.write(line+'\n')).on('data',d=>out+=d).on('end',()=>resolve(out)).on('error',reject);
 });
 for(const input of ['custom 123abcdef012 extra','custom '+ref,'unknown 123abcdef012','custom 123abcdef012\ncustom 123abcdef012'])
  assert.equal(await send(input),'DENY\n');
 assert.equal(calls,0);
 assert.equal(await send('github-profile 123abcdef012'),'DENY\n');
 assert.equal(calls,1);
});
