import { expect, it } from 'vitest';
import { resolve } from 'node:path';
import { scanReport } from '../src/events/model-audit.js';
import { ActivityWorker } from '../src/privacy/activity-worker.js';

function worker() {
 return new ActivityWorker(resolve('.venv/bin/python'), resolve('src/privacy/activity_scan.py'), resolve('pii_secret_bundle/onnx_fp32'));
}

it('isolates selective CPU masking from queued audit reports', {timeout:25000}, async()=>{
 const scanner=worker();
 try {
  await scanner.warm(); expect(scanner.ready).toBe(true);
  const ordinary='\tBuild complete.  \r\n'+' '.repeat(2200);
  const text=ordinary+'password: abc!\nMail demo@example.org\n';
  const [view,report,plain]=await Promise.all([scanner.mask(text),scanner.scan([text]),scanner.mask(ordinary)]);
  expect(view===ordinary+'password: [PRIVATE]\nMail [PRIVATE]\n').toBe(true);
  expect(scanReport.safeParse(report).success).toBe(true);
  expect(plain===ordinary).toBe(true);
 } finally {scanner.close()}
});
it('covers split phone spans without changing adjacent lines', {timeout:25000}, async()=>{
 const scanner=worker();
 try {
  await scanner.warm();
  const view=await scanner.mask('Call +1 (202) 555-0143 or +880 1712-345678\r\nReady.\n');
  expect(view==='Call [PRIVATE] or [PRIVATE]\r\nReady.\n').toBe(true);
  const local=await scanner.mask('Phone: 555 0123\nBuild: 2026.12.1234\n');
  expect(local==='Phone: [PRIVATE]\nBuild: 2026.12.1234\n').toBe(true);
 } finally {scanner.close()}
});
it('rejects malformed or oversize input without disrupting CPU inference', {timeout:25000}, async()=>{
 const scanner=worker();
 try {
  await scanner.warm();
  await expect(scanner.mask('é'.repeat(32769))).rejects.toThrow('Masking failed');
  await expect(scanner.mask('\ud800')).rejects.toThrow('Masking failed');
  expect(scanner.ready).toBe(true);
  // No static rule for names: the model must contribute to this view.
  expect(await scanner.mask('My name is Jane Smith.')==='My name is [PRIVATE] [PRIVATE].').toBe(true);
  expect(await scanner.mask('')).toBe('');
 } finally {scanner.close()}
 await expect(scanner.mask('example')).rejects.toThrow('Masking failed');
});
