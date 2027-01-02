import type {ActivityScanner} from '../events/model-audit.js';
export type TokenSink={put(kind:string,value:string):string};
const ref=/\[\[PRIVATE_(?:EMAIL|PHONE|PERSON|LOCATION|SECRET_KEY|AUTH_TOKEN|PASSWORD|PRIVATE_KEY|NETWORK_ID|GOV_ID|FINANCIAL_ID|OTHER)_[a-f0-9]{32}\]\]|\[PRIVATE\]/g;
// Recognize only complete opaque references, never an entire line containing a reference.
export function inspectable(text:string){
  return text.replace(ref,'[PRIVATE]').replace(/\b(?:password|passwd|pwd|token|secret|api[_-]?key|authorization)[ \t]*[:=][ \t]*\[PRIVATE\](?=[ \t]*\r?$)/gim,'[PRIVATE]');
}
export async function prepare(text:string,scanner:ActivityScanner, sink:TokenSink){
  if(!scanner.spans)throw Error('Vault detector unavailable');
  const chunks:string[]=[];const values:Array<{kind:string,value:string}>=[];
  let cursor=0;
  // Preserve already substituted lines, keeping offsets unchanged when masking existing refs.
  const safe=text.replace(ref,m=>' '.repeat(m.length));
  const spans=await scanner.spans(safe);
  if(!spans.length||spans.length>64)throw Error('Cannot tokenize');
  for(const {start,end,kind} of spans){
    if(!Number.isInteger(start)||!Number.isInteger(end)||start<cursor||end<=start||end>text.length)throw Error();
    const value=text.slice(start,end);
    if(value!==safe.slice(start,end)||!value.trim()||/[\uD800-\uDFFF]/u.test(value))throw Error();
    chunks.push(text.slice(cursor,start));values.push({kind,value});cursor=end;
  }
  chunks.push(text.slice(cursor));
  const preview=chunks.join('[PRIVATE]');
  if(Buffer.byteLength(preview)+values.length*64>32768)throw Error();
  return {preview,spans,commit(){
    let output=chunks[0]!;
    for(const [index,{kind,value}] of values.entries()){
      const token=sink.put(kind,value);
      if(token.match(ref)?.[0]!==token||!token.startsWith(`[[PRIVATE_${kind}_`))throw Error();
      output+=token+chunks[index+1]!;
    }
    return output;
  }};
}
