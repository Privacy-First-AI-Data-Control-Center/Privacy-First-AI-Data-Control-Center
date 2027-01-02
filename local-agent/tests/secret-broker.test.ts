import {it,expect,vi} from 'vitest';
import {approvedRequest} from '../src/security/secret-broker.js';
const token='[[PRIVATE_SECRET_KEY_'+'a'.repeat(32)+']]';
it('broker never allows caller-selected URLs, credential mismatch, or stale policy',async()=>{
 const send=vi.fn(async()=>new Response('never returned'));const use=vi.fn(()=> 'unbound');
 for(const [service,active] of [['https://invalid.test',true],['github-profile',false],['openai-models',true]] as const){
   await expect(approvedRequest({use},token,service,()=>active,send)).rejects.toThrow('Request refused');
 }
 expect(send).not.toHaveBeenCalled();expect(use).toHaveBeenCalledTimes(1);
});
it('fixed origin status only, no redirects or retries',async()=>{
 for(const [service,url,prefix] of [['github-profile','https://api.github.com/user','ghp_'],['openai-models','https://api.openai.com/v1/models','sk-']] as const){
 const use=()=>prefix+'x'.repeat(40);let ok=false;
 const send=vi.fn(async(input:unknown,init?:RequestInit)=>{ok=input===url&&init?.redirect==='error'&&init.method==='GET'&&new Headers(init.headers).get('Authorization')==='Bearer '+use();return new Response('never returned',{status:200});});
 expect(await approvedRequest({use},token,service,()=>true,send)).toBe(200);expect(ok).toBe(true);expect(send).toHaveBeenCalledTimes(1);
 await expect(approvedRequest({use},token,service,()=>true,async()=>{throw Error('private') })).rejects.toThrow(/^Request refused$/);
 }
});
