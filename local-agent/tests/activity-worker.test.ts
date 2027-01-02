import { it,expect } from 'vitest';
import { resolve } from 'node:path';
import { inspectActivity } from '../src/events/model-audit.js';
import { ActivityWorker } from '../src/privacy/activity-worker.js';

it('uses the real CPU model and never returns source strings',{timeout:25000},async()=>{
 const scanner=new ActivityWorker(resolve('.venv/bin/python'),resolve('src/privacy/activity_scan.py'),resolve('pii_secret_bundle/onnx_fp32'));
 try{
  await scanner.warm();expect(scanner.ready).toBe(true);
  const report=await inspectActivity(scanner,{text:'Send mail to sample.user@example.com'});
  expect(report).toMatchObject({modelStatus:'onnx',modelCategories:expect.arrayContaining(['EMAIL'])});
  if(report.modelStatus!=='onnx')throw Error('No scan');
  expect(report.modelCount).toBeGreaterThan(0);expect(report.auditMaskCount).toBeGreaterThan(0);
  expect(JSON.stringify(report)).not.toContain('sample.user');
  // An explicit per-request rejection must not take down a healthy scanner.
  expect(await scanner.scan(['\ud800'])).toEqual({modelStatus:'failed'});
  expect(scanner.ready).toBe(true);
  expect(await inspectActivity(scanner,{text:'README.md'})).toMatchObject({modelStatus:'onnx',modelCount:0,auditMaskCount:0});
  expect(await inspectActivity(scanner,{text:'x'.repeat(65537)})).toEqual({modelStatus:'failed'});
 }finally{scanner.close()}
 expect(scanner.ready).toBe(false);
});
it('does not kill a healthy scanner when a larger document takes over three seconds',{timeout:30000},async()=>{
 const fs=await import('node:fs');const {tmpdir}=await import('node:os');
 const dir=fs.mkdtempSync(resolve(tmpdir(),'scanner.'));
 const entry=resolve(dir,'delayed.py');
 fs.writeFileSync(entry,`import runpy,sys,time
sys.path.insert(0,${JSON.stringify(resolve('src/privacy'))})
class Delayed:
 def readline(self,n):
  data=sys.__stdin__.buffer.readline(n)
  if len(data)>4096: time.sleep(3.1)
  return data
class Input:
 buffer=Delayed()
sys.stdin=Input()
runpy.run_path(${JSON.stringify(resolve('src/privacy/activity_scan.py'))},run_name='__main__')`);
 const worker=new ActivityWorker(resolve('.venv/bin/python'),entry,resolve('pii_secret_bundle/onnx_fp32'));
 try{
  await worker.warm();expect(worker.ready).toBe(true);
  expect(await worker.scan(['ordinary text '.repeat(305)])).toMatchObject({modelStatus:'onnx'});
  expect(await worker.scan(['README.md'])).toMatchObject({modelStatus:'onnx'});
 }finally{worker.close();fs.rmSync(dir,{recursive:true,force:true});}
});
it('reports unavailable worker instead of treating it as a clean scan',async()=>{
 const scanner=new ActivityWorker('/missing/python','/missing/worker','/missing/model');
 try{await scanner.warm();expect(scanner.ready).toBe(false);expect(await inspectActivity(scanner,['sample'])).toEqual({modelStatus:'failed'})}finally{scanner.close()}
});
it('recovers after an unexpected detector exit without replaying input or requiring a sacrificial request',{timeout:30000},async()=>{
 const worker=new ActivityWorker(resolve('.venv/bin/python'),resolve('src/privacy/activity_scan.py'),resolve('pii_secret_bundle/onnx_fp32'));
 try{
   await worker.warm();expect(worker.ready).toBe(true);
   const child=(worker as unknown as {child:import('node:child_process').ChildProcess}).child;
   await new Promise<void>(done=>{child.once('exit',()=>done());child.kill()});
   expect(worker.ready).toBe(false);
   expect(await worker.scan(['Unavailable'])).toMatchObject({modelStatus:'failed'});
   const until=Date.now()+11000;
   while(!worker.ready&&Date.now()<until)await new Promise(r=>setTimeout(r,100));
   expect(worker.ready).toBe(true);
   expect(await worker.scan(['README.md'])).toMatchObject({modelStatus:'onnx',modelCount:0});
 }finally{worker.close()}
});
