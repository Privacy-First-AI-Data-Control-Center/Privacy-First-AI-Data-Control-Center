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
        try {
          evaluation = await policyEngine?.decide(parseResult.data, connector, {
            approvalId, ...hookHandler.inspectionContext(parseResult.data, connector),
          });
          receipt = await hookHandler.handleHookPayload(parseResult.data, connector, evaluation);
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