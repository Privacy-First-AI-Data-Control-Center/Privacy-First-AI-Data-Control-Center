import {expect, it} from 'vitest';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {ActivityWorker} from '../src/privacy/activity-worker.js';

function worker(){
 return new ActivityWorker(resolve('.venv/bin/python'),resolve('src/privacy/activity_scan.py'),resolve('pii_secret_bundle/onnx_fp32'));
}
function span(text:string,value:string,kind:string){
 const start=text.indexOf(value);
 return {start,end:start+value.length,kind};
}

it('returns just UTF-16 ranges and joins model-only name tokens', {timeout:25000}, async()=>{
 const scanner=worker();
 try {
  await scanner.warm(); expect(scanner.ready).toBe(true);
  const text='🧪 My name is Jane Smith.\r\n';
  expect(await scanner.spans(text)).toEqual([span(text,'Jane Smith','PERSON')]);
  expect(await scanner.spans('Build complete.')).toEqual([]);
 } finally {scanner.close()}
});
it('covers full rule values and prioritizes the assignment over model guesses', {timeout:25000}, async()=>{
 const scanner=worker();
 try {
  await scanner.warm();
  const text='🧪 Mail demo.user+dev@example.org.\r\nCall +1 (202) 555-0143  \r\nPhone: 555 0123\n'+
   'API_KEY = "demo-alpha-123";\npassword: abc!  \r\nAuthorization: Bearer '+'sample-token\n';
  expect(await scanner.spans(text)).toEqual([
   span(text,'demo.user+dev@example.org','EMAIL'),span(text,'+1 (202) 555-0143','PHONE'),
   span(text,'555 0123','PHONE'),span(text,'demo-alpha-123','SECRET_KEY'),
   span(text,'abc!','PASSWORD'),span(text,'sample-token','AUTH_TOKEN'),
  ]);
 } finally {scanner.close()}
});
it('rejects malformed, raw, overlapping and non-boundary replies without echoing them',async()=>{
 const dir=mkdtempSync(resolve(tmpdir(),'span-worker-'));
 const script=resolve(dir,'reply.py');
 const valid={start:0,end:2,kind:'PERSON'};
 try {
  for(const reply of [[{...valid,end:1}],[{...valid,end:12}],[valid,valid],
   [{...valid,start:2}],[{...valid,kind:'UNKNOWN'}],[{...valid,value:'raw'}],'raw']){
   writeFileSync(script,`print('{"ready":true}')\ninput()\nprint(${JSON.stringify(JSON.stringify(reply))})\ninput()\n`);
   const scanner=new ActivityWorker(resolve('.venv/bin/python'),script,dir);
   try {
    await scanner.warm(); expect(scanner.ready).toBe(true);
    await expect(scanner.spans('🧪abc')).rejects.toThrow(/^Detection failed$/);
    expect(scanner.ready).toBe(false);
   } finally {scanner.close()}
  }
 } finally {rmSync(dir,{recursive:true,force:true})}
});

it('bounds inputs, preserves whitespace boundaries and isolates queued replies', {timeout:25000}, async()=>{
 const scanner=worker();
 try {
  await scanner.warm();
  await expect(scanner.spans('é'.repeat(32769))).rejects.toThrow('Detection failed');
  await expect(scanner.spans('\ud800')).rejects.toThrow('Detection failed');
  const text='\tJane Smith   \r\nJohn Doe\t';
  const [names,empty,blank,mask,report]=await Promise.all([
   scanner.spans(text),scanner.spans(''),scanner.spans(' '.repeat(65536)),
   scanner.mask('Build complete.'),scanner.scan(['Build complete.'])]);
  expect(names).toEqual([span(text,'Jane Smith','PERSON'),span(text,'John Doe','PERSON')]);
  expect(empty).toEqual([]); expect(blank).toEqual([]);
  expect(mask).toBe('Build complete.'); expect(report).toMatchObject({modelStatus:'onnx'});
  const location='My name is Jane Smith. I live in New York. Email jane.smith@example.com.';
  expect(await scanner.spans(location)).toContainEqual(span(location,'New York','LOCATION'));
 } finally {scanner.close()}
 await expect(scanner.spans('example')).rejects.toThrow('Detection failed');
});
it('does not relabel a model-detected grouped card as a phone',{timeout:25000},async()=>{
 const scanner=worker();
 try {
  await scanner.warm();
  const text='Card number: 4111 1111 1111 1111\nSSN: 000-00-0000\n';
  expect(await scanner.spans(text)).toContainEqual(span(text,'4111 1111 1111 1111','FINANCIAL_ID'));
 } finally {scanner.close()}
});
