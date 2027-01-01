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
  expect(await inspectActivity(scanner,{text:'README.md'})).toMatchObject({modelStatus:'onnx',modelCount:0,auditMaskCount:0});
  expect(await inspectActivity(scanner,{text:'x'.repeat(65537)})).toEqual({modelStatus:'failed'});
 }finally{scanner.close()}
 expect(scanner.ready).toBe(false);
});
it('reports unavailable worker instead of treating it as a clean scan',async()=>{
 const scanner=new ActivityWorker('/missing/python','/missing/worker','/missing/model');
 try{await scanner.warm();expect(scanner.ready).toBe(false);expect(await inspectActivity(scanner,['sample'])).toEqual({modelStatus:'failed'})}finally{scanner.close()}
});
