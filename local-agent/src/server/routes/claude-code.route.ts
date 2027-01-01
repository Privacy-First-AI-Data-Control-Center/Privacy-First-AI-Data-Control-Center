import type { ProtectedProject, LocalBlock } from '../../policy/protected-project.js';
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

        let evaluation;
        let receipt;
        let commit:(()=>Record<string,string>)|undefined;
        let agyOverwrite:Record<string,string>|undefined;
        try {
          const payload=parseResult.data;
          const ctx=hookHandler.inspectionContext(payload,connector);
          const pilot=connector==='antigravity' && payload.hook_event_name==='PreToolUse' ? options.project : undefined;
          let localBlock:LocalBlock|undefined;
          let valid:(()=>boolean)|undefined;
          let audit;
          if(pilot && policyEngine){
            const pre=policyEngine.evaluateHook(payload,connector,ctx);
            if(pre.decision==='BLOCK'){
              audit={modelStatus:'skipped',inspectionScope:'not_inspected'} as const;
            }else{
              const check=await pilot.check(payload,options.activityScanner,ctx.detectedCategories??[],!!ctx.incomplete,
                text=>hookHandler.contentSensitive(text));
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
            approvalId, ...ctx, localBlock, detectedCategories, incomplete:ctx.incomplete||audit.modelStatus==='failed',
          });
          if(pilot && policyEngine && evaluation && evaluation.decision!=='BLOCK'){
            let unchanged=false;
            try { unchanged=valid?.()===true; } catch { /* target disappeared */ }
            if(!unchanged) evaluation=await policyEngine.decide(payload,connector,{...ctx,localBlock:'STRICT_SCOPE_DENIED'});
          }
          if((agyOverwrite||commit) && evaluation && !evaluation.monitorOnly && (evaluation.decision==='ALLOW'||evaluation.decision==='WARN')){
            if(commit)agyOverwrite=commit();
            if(!agyOverwrite)throw Error();
            evaluation={...evaluation,decision:'REDACT' as const,reasonCode:agyOverwrite.CommandLine?'NO_MATCH' as const:'SECRET_REDACTED' as const,reason:null};
          }else agyOverwrite=undefined;
          receipt = await hookHandler.handleHookPayload(payload,connector,evaluation,audit);
        } catch {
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
        const result = { ...receipt, policyId, policyName, ruleId, reasonCode, policyVersion };
        request.log.info({ connector, decision, policyId, ruleId, reasonCode }, 'Local policy decision');
        if (evaluation.monitorOnly) {
          return reply.code(202).send({ ...result, policyDecision: decision, enforcement: 'monitor_only' });
        }
        if (decision === 'BLOCK' || decision === 'REQUIRE_APPROVAL') {
          return reply.code(200).send({ ...result,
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