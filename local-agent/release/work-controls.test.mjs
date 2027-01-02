import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
test('Only selected owned hook changes, unrelated settings preserved through repeated toggles',async t=>{
 const home=mkdtempSync(join(tmpdir(),'hook-switch-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
 process.env.HOME=home;process.env.PFAI_STATE_DIR=join(home,'state');mkdirSync(process.env.PFAI_STATE_DIR,{mode:0o700});
 const folder=join(home,'.gemini/config');mkdirSync(folder,{recursive:true});const path=join(folder,'hooks.json');
 const before=JSON.stringify({other:1,hooks:{PreToolUse:[{type:'command',command:'other'}]}});writeFileSync(path,before);
 const api=await import('./work-controls.mjs').catch(()=>null);assert.ok(api?.toggle);
 for(const on of [true,true,false,false]){assert.equal(api.toggle(on),on);assert.ok(readFileSync(path,'utf8').includes('other'));}
 assert.equal(readFileSync(path,'utf8'),before);
});
