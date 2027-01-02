import type {Report} from '../../events/model-audit.js';
import { randomUUID } from 'node:crypto';
import { DEFAULT_MAX_CHARS } from '../../privacy/detection/detector.interface.js';
import { z } from 'zod';
import { projectSafeMetadata } from '../../events/event-allowlist.js';
import { EventProcessor } from '../../events/event-processor.js';
import type { PolicyEvaluationResult } from '../../policy/policy-engine.service.js';
import { ClaudeCodeConnectorService } from './connector.service.js';
import type {
  ConfidenceLevel,
  ConnectorSlug,
  EventSeverity,
  NormalizedEventCategory,
  NormalizedEventType,
} from './event-mapper.js';

export const CLAUDE_CODE_HOOK_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'Notification',
  'Stop',
  'SubagentStop',
  'PreCompact',
  'SessionEnd',
] as const;

export type ClaudeCodeHookEventName = (typeof CLAUDE_CODE_HOOK_EVENTS)[number];

/**
 * Zod schema validating and allowlisting fields from Claude Code native HTTP hook payloads.
 * Unknown top-level fields are stripped so arbitrary unvalidated properties are not persisted.
 */
export const ClaudeCodeHookPayloadSchema = z
  .object({
    hook_event_name: z.enum(CLAUDE_CODE_HOOK_EVENTS),
    session_id: z.string().trim().min(1).max(256).optional(),
    transcript_path: z.string().trim().max(2048).optional(),
    cwd: z.string().trim().max(2048).optional(),
    permission_mode: z.string().trim().max(128).optional(),
    nativeTool: z.enum(['run_command','write_file','edit_file','read_file']).optional(),
    tool_name: z.string().trim().min(1).max(256).optional(),
    tool_use_id: z.string().trim().max(256).optional(),
    tool_input: z.record(z.string(), z.unknown()).optional(),
    tool_response: z.unknown().optional(),
    error: z.string().trim().max(4096).optional(),
  })
  .strip()
  .superRefine((data, ctx) => {
    const toolEvents: ClaudeCodeHookEventName[] = [
      'PreToolUse',
      'PostToolUse',
      'PostToolUseFailure',
    ];
    if (toolEvents.includes(data.hook_event_name) && !data.tool_name) {
      ctx.addIssue({
        code: 'custom',
        path: ['tool_name'],
        message: `tool_name is required when hook_event_name is ${data.hook_event_name}`,
      });
    }
  });

export type ClaudeCodeHookPayload = z.output<typeof ClaudeCodeHookPayloadSchema>;

export interface HookReceiptResult {
  status: 'accepted';
  receiptId: string;
  eventId: string;
  dedupeKey: string;
  queued: boolean;
  duplicate: boolean;
  redacted: boolean;
  connector: ConnectorSlug;
  hookEventName: ClaudeCodeHookEventName;
  eventType: NormalizedEventType;
  category: NormalizedEventCategory;
  severity: EventSeverity;
  confidence: ConfidenceLevel;
  toolName: string | null;
  sessionId: string | null;
  summary: string;
  receivedAt: string;
}

export interface ClaudeCodeHookHandlerOptions {
  connectorService?: ClaudeCodeConnectorService;
  eventProcessor?: EventProcessor;
  managed?: boolean;
}

export class ClaudeCodeHookHandler {
  private readonly connectorService: ClaudeCodeConnectorService;
  private readonly eventProcessor: EventProcessor;

  constructor(private readonly options: ClaudeCodeHookHandlerOptions = {}) {
    this.connectorService =
      options.connectorService ?? new ClaudeCodeConnectorService();
    this.eventProcessor = options.eventProcessor ?? new EventProcessor();
  }

  public contentCategories(text:string):string[] {
    return [...this.eventProcessor.inspectRules({content:text}),
      ...this.eventProcessor.getPrivacyPipeline().inspect({text,fieldKind:'tool_argument'}).detections.map(d=>d.category)];
  }

  public contentSensitive(text:string):boolean {
    return this.eventProcessor.inspectRules({content:text}).length>0 ||
      this.eventProcessor.getPrivacyPipeline().inspect({text,fieldKind:'tool_argument'}).detections.length>0;
  }

  public inspectionContext(payload: ClaudeCodeHookPayload, connector: ConnectorSlug) {
    if (payload.hook_event_name !== 'PreToolUse') return {};
    const input = payload.tool_input ?? {};
    // Mirror PrivacyPipeline.inspectObject limits rather than accepting a partial scan.
    let strings = 0;
    function withinBounds(node: unknown, depth: number): boolean {
      if (depth > 8) return false;
      if (typeof node === 'string') return ++strings <= 128;
      if (node && typeof node === 'object') return Object.values(node).every(v => withinBounds(v, depth + 1));
      return true;
    }
    if (this.options.managed && (!withinBounds(input, 0) || JSON.stringify(input).length > DEFAULT_MAX_CHARS)) {
      return { incomplete: true };
    }
    const { eventType } = this.connectorService.normalizeHookPayload(payload, connector);
    const inspection = this.eventProcessor.getPrivacyPipeline().inspectObject(input);
    const fallback = this.eventProcessor.inspectRules(input);
    const detectedCategories = [...inspection.categories, ...fallback];
    if (detectedCategories.includes('EMAIL_ADDRESS')) detectedCategories.push('EMAIL');
    return { eventType, detectedCategories };
  }

  public async handleHookPayload(
    payload: ClaudeCodeHookPayload,
    connectorSlug: ConnectorSlug = 'claude-code',
    policyEvaluation?: PolicyEvaluationResult,
    audit?:Report,
  ): Promise<HookReceiptResult> {
    const receiptId = randomUUID();
    const receivedAt = new Date().toISOString();
    const mappedEvent = this.connectorService.normalizeHookPayload(payload, connectorSlug);

    if (policyEvaluation && payload.hook_event_name === 'PreToolUse') {
      const deny = policyEvaluation.decision === 'BLOCK' || policyEvaluation.decision === 'REQUIRE_APPROVAL';
      mappedEvent.metadata = projectSafeMetadata({
        ...mappedEvent.metadata,
        policyDecision: policyEvaluation.decision,
        policyId: policyEvaluation.policyId,
        policyVersionId: policyEvaluation.policyVersionId,
        policyVersion: policyEvaluation.policyVersion,
        enforcement: policyEvaluation.monitorOnly ? 'monitor_only' : deny ? 'deny_requested' :
          policyEvaluation.decision === 'REDACT' ? 'rewrite_requested' : 'not_attempted',
        ruleId: policyEvaluation.ruleId,
        reasonCode: policyEvaluation.reasonCode,
      });
      if (
        policyEvaluation.decision === 'BLOCK' ||
        policyEvaluation.decision === 'REQUIRE_APPROVAL'
      ) {
        mappedEvent.severity = 'high';
      }
    }

    if(audit)mappedEvent.metadata=projectSafeMetadata({...mappedEvent.metadata,...audit});
    const { normalizedEvent, queueResult } =
      this.eventProcessor.processMappedEvent(mappedEvent, payload);

    return {
      status: 'accepted',
      receiptId,
      eventId: queueResult.eventId,
      dedupeKey: queueResult.dedupeKey,
      queued: queueResult.enqueued,
      duplicate: queueResult.duplicate,
      redacted: this.options.managed ? false : normalizedEvent.redaction.applied,
      connector: mappedEvent.connectorSlug,
      hookEventName: mappedEvent.hookEventName,
      eventType: mappedEvent.eventType,
      category: mappedEvent.category,
      severity: mappedEvent.severity,
      confidence: mappedEvent.confidence,
      toolName: mappedEvent.toolName,
      sessionId: this.options.managed ? null : mappedEvent.sessionId,
      summary: normalizedEvent.summary,
      receivedAt,
    };
  }
}