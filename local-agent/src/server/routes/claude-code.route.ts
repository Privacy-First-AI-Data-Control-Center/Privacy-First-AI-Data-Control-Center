import {z} from 'zod';
import {knownDiscoveryFields} from '../../policy/selective-list.js';
import {localCheck} from '../../policy/local-controls.js';
import { discover, type ProtectedProject, type LocalBlock, type Check } from '../../policy/protected-project.js';
import { writeDenial } from '../../policy/strict-write.js';
import {inspectActivity,type ActivityScanner} from '../../events/model-audit.js';
import type { FastifyInstance } from 'fastify';
import { ConfigService } from '../../config/config.service.js';
import type { ConnectorSlug } from '../../connectors/claude-code/event-mapper.js';
import {
  ClaudeCodeHookHandler,
  ClaudeCodeHookPayloadSchema,
} from '../../connectors/claude-code/hook-handler.js';
import type { PolicyEngineService } from '../../policy/policy-engine.service.js';
import { createWebhookAuthPreHandler } from '../../security/webhook-auth.js';

const taskUpdate=z.strictObject({todos:z.array(z.strictObject({
  content:z.string().trim().min(1).max(512),activeForm:z.string().trim().min(1).max(512),
  status:z.enum(['pending','in_progress','completed'])
})).max(32)});
function cleanAudit(a:Awaited<ReturnType<typeof inspectActivity>>){
  return a.modelStatus==='onnx' && !a.modelCategories.length && !a.auditMaskCount && !a.modelCount;
}

export interface ClaudeCodeRouteOptions {
  project?:ProtectedProject;
  strictWrites?: boolean;
  activityScanner?:ActivityScanner;
  configService: ConfigService;
  hookHandler?: ClaudeCodeHookHandler;
  policyEngine?: PolicyEngineService;
}

/**
 * One local receiver per AI tool, so every event is tagged with its real source:
 * - POST /hooks/claude-code  (Claude Code native HTTP hooks)
 * - POST /hooks/antigravity  (Antigravity, via antigravity-hook-bridge.mjs)
 * - POST /hooks/gemini-cli   (Gemini CLI, via antigravity-hook-bridge.mjs)
 */
const HOOK_ROUTES: ReadonlyArray<{ path: string; connector: ConnectorSlug }> = [
  { path: '/hooks/claude-code', connector: 'claude-code' },
  { path: '/hooks/antigravity', connector: 'antigravity' },
  { path: '/hooks/gemini-cli', connector: 'gemini-cli' },
  { path: '/hooks/codex', connector: 'codex' },
  { path: '/hooks/cursor', connector: 'cursor' },
];

export async function registerClaudeCodeRoute(
  app: FastifyInstance,
  options: ClaudeCodeRouteOptions,
): Promise<void> {
  const { configService, policyEngine } = options;
  if ((options.strictWrites || options.project) && !policyEngine) throw Error('Strict writes require a policy engine');
  const hookHandler = options.hookHandler ?? new ClaudeCodeHookHandler();
  const authPreHandler = createWebhookAuthPreHandler(
    configService.localWebhookToken,
  );

  // Volatile, process-local feedback for the existing desktop window. Do not
  // copy payload fields into diagnostics or upload rule selections.
  type CheckLabel='local'|'format'|'scope'|'metadata'|'policy'|'filtered'|'snapshot'|'allowed'|'unavailable'|'approval';
  let lastCheck:CheckLabel|undefined;
  const scope=options.project;
  if(scope)Object.defineProperty(app,'localReadScope',{value:Object.freeze({
    get folder(){return scope.readFolder;},
    get computer(){return scope.computerEnabled;},
    get moderate(){return policyEngine?.status().protection?.tools.antigravity==='moderate';},
    allowComputer:(restore:boolean)=>scope.allowComputer(restore),
    get ready(){
      const status=policyEngine?.status();
      const mode=status?.protection?.tools.antigravity;
      return status?.sync==='applied'&&(mode==='normal'||mode==='moderate')&&scope.active()&&options.activityScanner?.ready===true;
    },
    select:(path:string|null,restore=false)=>scope.selectReadFolder(path,restore),
    locate:(code:string,token:string)=>scope.locateRead(code,token),
  })});
  Object.defineProperty(app,'lastAgyCheck',{get:()=>lastCheck});
  for (const { path, connector } of HOOK_ROUTES) {
    app.post(
      path,
      {
        preHandler: [authPreHandler],
        bodyLimit: configService.maxBodyBytes,
      },
      async (request, reply) => {
        const parseResult = ClaudeCodeHookPayloadSchema.safeParse(request.body);

        if (!parseResult.success) {
          const invalidFields = parseResult.error.issues.map(
            (issue) => issue.path.join('.') || 'body',
          );
          const details = parseResult.error.issues.map((issue) => ({
            field: issue.path.join('.') || 'body',
            code: issue.code,
          }));

          request.log.warn(
            { requestId: request.id, connector, invalidFields },
            'Rejected invalid hook payload',
          );

          return reply.code(400).send({
            status: 'error',
            error: 'INVALID_HOOK_PAYLOAD',
            message: 'Webhook payload failed validation.',
            details,
          });
        }

        const approvalIdHeader = request.headers['x-approval-id'];
        const approvalId =
          typeof approvalIdHeader === 'string' && approvalIdHeader.trim().length > 0
            ? approvalIdHeader.trim()
            : undefined;

        const isAgy=connector==='antigravity'&&parseResult.data.hook_event_name==='PreToolUse';
        let cause:CheckLabel='policy';
        let detail:Check['detail']|'strict'|'readPath'|'computer'|'invalid'|undefined;
        let evaluation;
        let receipt;
        let commit:(()=>Record<string,string>)|undefined;
        let agyOverwrite:Record<string,string>|undefined;
        try {
          const payload=parseResult.data;
          const ctx=hookHandler.inspectionContext(payload,connector);
          const pilot=connector==='antigravity' && payload.hook_event_name==='PreToolUse' ? options.project : undefined;
          // Coalesce concurrent downloads. Apply dashboard changes before evaluation,
          // not after the previous snapshot has already authorized an operation.
          if(payload.hook_event_name==='PreToolUse' && policyEngine?.status().protection){
            await policyEngine.syncFromBackend();
          }
          const before=policyEngine?.status();
          const mode=payload.hook_event_name==='PreToolUse'?before?.protection?.tools[connector]:undefined;
          const local=connector==='antigravity'&&payload.hook_event_name==='PreToolUse'?localCheck(payload):undefined;
          const current=()=>{
            if(local&&!local.current())return false;
            const now=policyEngine?.status();
            return !mode || (now?.version===before?.version && now?.protection?.tools[connector]===mode &&
              now.protection.nextExpiry===before?.protection?.nextExpiry);
          };
          let localBlock:LocalBlock|undefined;
          let valid:(()=>boolean)|undefined;
          let audit;
          if(local?.blocked && policyEngine){
            cause='local';
            localBlock='STRICT_SCOPE_DENIED';
            audit={modelStatus:'skipped',inspectionScope:'not_inspected'} as const;
          }else if((pilot || mode) && policyEngine){
            const pre=policyEngine.evaluateHook(payload,connector,{...ctx,modeChecked:true});
            if(pre.decision==='BLOCK'){
              audit={modelStatus:'skipped',inspectionScope:'not_inspected'} as const;
            }else{
              const exclude=(path:string)=>{
                if(local?.excluded(path)||hookHandler.contentSensitive(path))return true;
                const sample={...payload,tool_name:'Read',tool_input:{file_path:path}};
                return [sample,{...payload,tool_input:{...payload.tool_input,file_path:path}}].some(operation=>{
                  const result=policyEngine.evaluateHook(operation,connector,{modeChecked:true,...hookHandler.inspectionContext(operation,connector)});
                  return !['ALLOW','WARN'].includes(result.decision);
                });
              };
              let check:Check;
              if(mode){
                const blocked:Check={denial:'STRICT_SCOPE_DENIED',audit:{modelStatus:'skipped',inspectionScope:'not_inspected'}};
                check=blocked;
                const native=payload.nativeTool;
                const input=payload.tool_input??{};
                const expected={read_file:'Read',write_file:'Write',edit_file:'Edit',run_command:'Bash'};
                const metadata={...input};
                if(native==='write_file')delete metadata.Content;
                if(native==='edit_file')delete metadata.Replacement;
                const metadataReport=await inspectActivity(options.activityScanner,metadata);
                if(metadataReport.modelStatus==='failed'||metadataReport.modelStatus==='rules_only')detail='scanner';
                const safeMetadata=cleanAudit(metadataReport)&&!hookHandler.contentSensitive(JSON.stringify(metadata));
                cause=!safeMetadata?'metadata':(!native||ctx.incomplete||
                  (native==='run_command'&&!knownDiscoveryFields(input)))?'format':'scope';
                if(connector==='claude-code'&&mode!=='strict'&&payload.tool_name==='TodoWrite'&&taskUpdate.safeParse(input).success&&safeMetadata&&!ctx.incomplete){
                  check={audit:metadataReport,valid:()=>true};
                }
                if(safeMetadata && connector==='antigravity' && native && expected[native]===payload.tool_name && !ctx.incomplete){
                  if(native==='run_command'&&!pilot){
                    check=await discover(payload,options.activityScanner,mode,exclude);
                  }else if(pilot && (native==='run_command'||(input.Path===input.file_path&&
                    (native!=='read_file'||Object.keys(input).every(k=>['Path','file_path'].includes(k)||
                       (['toolSummary','explanation','Description'].includes(k)&&typeof input[k]==='string'&&input[k].length<=1024)))))){
                    check=await pilot.check(payload,options.activityScanner,ctx.detectedCategories??[],false,
                      text=>hookHandler.contentSensitive(text),mode,text=>hookHandler.contentCategories(text),exclude,
                      text=>!['ALLOW','WARN'].includes(policyEngine.evaluateHook(payload,connector,{
                        ...ctx,modeChecked:true,inspectedText:text,detectedCategories:hookHandler.contentCategories(text)
                      }).decision),current,()=>before?.sync==='applied'&&policyEngine.status().sync==='applied'&&
                        options.activityScanner?.ready===true&&current());
                  }else if(pilot&&native==='read_file')cause='format';
                  if(options.strictWrites && (native==='write_file'||native==='edit_file')){
                    const reason=writeDenial(payload,await inspectActivity(options.activityScanner,input),ctx.detectedCategories??[],false);
                    if(reason)check={...blocked,denial:reason};
                  }
                }
              }else{
                check=await pilot!.check(payload,options.activityScanner,ctx.detectedCategories??[],!!ctx.incomplete,
                  text=>hookHandler.contentSensitive(text),undefined,undefined,local?.excluded);
              }
              if(cause==='scope'){
                detail=mode==='strict'?'strict':check.detail;
                if(mode==='moderate'&&payload.nativeTool==='read_file'&&pilot&&check.denial==='STRICT_SCOPE_DENIED')
                  detail=pilot.computerEnabled?(before?.sync==='applied'?'readPath':'invalid'):'computer';
              }
              commit=check.commit;
              valid=check.valid;
              agyOverwrite=check.replacement;
              localBlock=check.denial;
              audit=check.audit;
            }
          }else audit=await inspectActivity(options.activityScanner,[payload.tool_input,payload.error]);
          const labels=audit.modelStatus==='onnx'?audit.modelCategories:[];
          const detectedCategories=[...new Set([...(ctx.detectedCategories??[]),...labels])];
          if(labels.includes('EMAIL'))detectedCategories.push('EMAIL_ADDRESS');
          if(labels.includes('PHONE'))detectedCategories.push('PHONE_NUMBER');
          localBlock ??= !pilot && options.strictWrites
            ? writeDenial(payload, audit, detectedCategories, Boolean(ctx.incomplete))
            : undefined;
          evaluation = await policyEngine?.decide(payload, connector, {
            approvalId, ...ctx, modeChecked:!!mode, localBlock:current()?localBlock:'STRICT_SCOPE_DENIED', detectedCategories, incomplete:ctx.incomplete||audit.modelStatus==='failed',
          });
          if((pilot||mode) && policyEngine && evaluation && evaluation.decision!=='BLOCK'){
            let unchanged=false;
            try { unchanged=current()&&valid?.()===true; } catch { /* target disappeared */ }
            if(!unchanged) evaluation=await policyEngine.decide(payload,connector,{...ctx,localBlock:'STRICT_SCOPE_DENIED'});
          }
          if((agyOverwrite||commit) && evaluation && !evaluation.monitorOnly && (evaluation.decision==='ALLOW'||evaluation.decision==='WARN')){
            if(commit)agyOverwrite=commit();
            if(!agyOverwrite)throw Error();
            evaluation={...evaluation,decision:'REDACT' as const,reasonCode:agyOverwrite.CommandLine?'NO_MATCH' as const:'SECRET_REDACTED' as const,reason:null};
          }else agyOverwrite=undefined;
          receipt = await hookHandler.handleHookPayload(payload,connector,evaluation,audit);
          if((mode && (!receipt.queued || receipt.duplicate)) || ((mode||local)&&evaluation?.decision!=='BLOCK'&&!current()))throw Error('Protection changed or queue failed');
        } catch {
          if(isAgy)lastCheck='unavailable';
          request.log.error({ connector }, 'Hook inspection or encrypted queue unavailable');
          if (parseResult.data.hook_event_name !== 'PreToolUse' || evaluation?.monitorOnly) {
            return reply.code(503).send({ status: 'error', queued: false });
          }
          const reason = 'Inspection or encrypted storage unavailable. Check agent health and retry.';
          return reply.code(200).send({ status: 'blocked', decision: 'block', enforcement: 'deny_requested',
            connector, hookEventName: 'PreToolUse', queued: false, reasonCode: 'POLICY_INVALID', reason,
            hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
          });
        }

        if (parseResult.data.hook_event_name !== 'PreToolUse' || !evaluation) {
          return reply.code(202).send(receipt);
        }
        const { decision, policyId, policyName, ruleId, reasonCode, reason, policyVersion } = evaluation;
        if(isAgy)lastCheck=decision==='BLOCK'?(reasonCode==='STRICT_SCOPE_DENIED'?(detail==='scanner'?'unavailable':cause):'policy'):
          decision==='REQUIRE_APPROVAL'?'approval':agyOverwrite?.CommandLine?'filtered':agyOverwrite?'snapshot':
          decision==='REDACT'?'policy':'allowed';
        const result = { ...receipt, policyId, policyName, ruleId, reasonCode, policyVersion };
        request.log.info({ connector, decision, policyId, ruleId, reasonCode }, 'Local policy decision');
        if (evaluation.monitorOnly) {
          return reply.code(202).send({ ...result, policyDecision: decision, enforcement: 'monitor_only' });
        }
        if (decision === 'BLOCK' || decision === 'REQUIRE_APPROVAL') {
          return reply.code(200).send({ ...result,
            ...(isAgy&&decision==='BLOCK'?{agyDetail:
              reasonCode==='STRICT_SCOPE_DENIED'?detail??cause:
              reasonCode==='DANGEROUS_COMMAND_DENIED'?'prohibited':
              reasonCode==='APPROVAL_INVALID'?'approval':
              reasonCode==='POLICY_INVALID'?'invalid':
              reasonCode==='SENSITIVE_FILE_DENIED'?'file':
              reasonCode==='SENSITIVE_CONTENT_DENIED'||reasonCode==='SENSITIVE_WRITE_DENIED'?'sensitive':
              reasonCode==='READ_SCAN_INCOMPLETE'||reasonCode==='WRITE_SCAN_INCOMPLETE'?'scanner':'policy'}:{}),
            status: decision === 'BLOCK' ? 'blocked' : 'approval_required',
            decision: decision.toLowerCase(), enforcement: 'deny_requested', reason,
            hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
          });
        }
        if (decision === 'REDACT' && agyOverwrite) return reply.code(200).send({...result,status:'rewrite_requested',decision:'redact',enforcement:'rewrite_requested',agyOverwrite});
        if (decision === 'REDACT') {
          return reply.code(200).send({ ...result, status: 'rewrite_requested', decision: 'redact',
            enforcement: 'rewrite_requested', reason,
            hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: evaluation.redactedToolInput },
          });
        }
        return reply.code(202).send({ ...result, decision: decision.toLowerCase(), enforcement: 'not_attempted',
          ...(decision === 'WARN' ? { systemMessage: reason } : {}),
        });
      },
    );
  }
}