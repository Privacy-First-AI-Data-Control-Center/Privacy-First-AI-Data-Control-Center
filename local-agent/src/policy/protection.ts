import { z } from 'zod';

const mode = z.enum(['normal','moderate','strict']);
const tools = z.strictObject({
  antigravity:mode, 'claude-code':mode, 'gemini-cli':mode, cursor:mode, codex:mode,
});
const state = z.strictObject({mode,minimum:mode,tools,floors:tools});
function valid(s:z.infer<typeof state>){
  const rank=(name:z.infer<typeof mode>)=>mode.options.indexOf(name);
  return rank(s.mode)>=rank(s.minimum)&&tools.keyof().options.every(tool=>
    rank(s.tools[tool])>=rank(s.floors[tool])&&rank(s.floors[tool])>=rank(s.minimum));
}
export const protectionSchema=state.extend({
  revision:z.number().int().nonnegative(),
  transitions:z.array(state.extend({at:z.iso.datetime()}).refine(valid)).max(32)
}).refine(valid).refine(p=>p.transitions.every((t,i)=>!i||Date.parse(t.at)>Date.parse(p.transitions[i-1]!.at)));
export type Protection=z.infer<typeof protectionSchema>;
export function currentProtection(p:Protection,now:number){
  const remaining=p.transitions.filter(t=>Date.parse(t.at)>now);
  const current=p.transitions[p.transitions.length-remaining.length-1]??p;
  return {revision:p.revision,mode:current.mode,minimum:current.minimum,tools:{...current.tools},floors:{...current.floors},
    nextExpiry:remaining[0]?.at??null};
}
