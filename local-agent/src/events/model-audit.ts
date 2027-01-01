import {z} from 'zod';
export const auditFields = {
 inspectionScope:z.enum(['file_content','tool_arguments','not_inspected']).optional(),
 modelStatus:z.enum(['onnx','rules_only','failed','skipped']),
 modelCategories:z.array(z.enum(['AUTH_TOKEN','EMAIL','FINANCIAL_ID','GOV_ID','LOCATION','NETWORK_ID','PASSWORD','PERSON','PHONE','PRIVATE_KEY','SECRET_KEY'])).max(11),
 modelCount:z.number().int().min(0).max(10000),
 auditMaskCount:z.number().int().min(0).max(10000),
 modelLatencyMs:z.number().int().min(0).max(60000),
};
export const scanReport=z.object({...auditFields,modelStatus:z.literal('onnx')}).strict();
export type Report=z.output<typeof scanReport>|{modelStatus:'rules_only'|'skipped'|'failed';inspectionScope?:'not_inspected'|'tool_arguments'};
export interface ActivityScanner {readonly ready:boolean;scan:(values:string[])=>Promise<unknown>;mask?(text:string):Promise<string>;spans?(text:string):Promise<Array<{start:number,end:number,kind:string}>>;close:()=>void}

// Only traverse hook-provided strings. Never open a referenced file or send its name to the server.
export async function inspectActivity(scanner:ActivityScanner|undefined,input:unknown):Promise<Report>{
 if(!scanner)return {modelStatus:'rules_only'};
 const failed={modelStatus:'failed'} as const;
 try{
   const values:string[]=[];let bytes=0, nodes=0;
   function visit(value:unknown,depth:number){
     if(depth>10||++nodes>4096)throw Error();
     if(typeof value==='string'&&value.trim()){
       bytes+=Buffer.byteLength(value);
       if(values.length>=128||bytes>65536)throw Error();
       values.push(value);
     }else if(value&&typeof value==='object')for(const v of Object.values(value))visit(v,depth+1);
   }
   visit(input,0);
   if(!values.length)return {modelStatus:'skipped'};
   const checked=scanReport.safeParse(await scanner.scan(values));
   return checked.success?checked.data:failed;
 }catch{return failed;}
}