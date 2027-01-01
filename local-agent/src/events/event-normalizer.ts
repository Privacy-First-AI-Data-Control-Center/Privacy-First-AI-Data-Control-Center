import { createHash } from 'node:crypto';
import type { MappedClaudeCodeEvent } from '../connectors/claude-code/event-mapper.js';
import type { SensitiveRuleId } from '../security/redaction.service.js';
import { projectSafeMetadata, type SafeEventMetadata } from './event-allowlist.js';
import {
  EVENT_SCHEMA_VERSION,
  type NormalizedAgentEvent,
  NormalizedAgentEventSchema,
} from './event.schema.js';

export interface NormalizerOptions {
  deviceId?: string;
  queueScope?: string;
}

/**
 * Computes a deterministic SHA-256 deduplication key (`dedupeKey`) so retries or duplicate
 * hook deliveries for the same tool invocation do not create duplicate backend events.
 */
export function computeDedupeKey(event: MappedClaudeCodeEvent, deviceId: string): string {
  const fingerprintParts = [
    deviceId,
    event.connectorSlug,
    event.hookEventName,
    event.eventType,
    event.metadata.policyDecision,
    event.metadata.policyVersion,
    event.sessionId ?? 'no-session',
    // If Claude Code provides a unique tool_use_id, use it with hookEventName for exact deduplication;
    // otherwise fall back to eventId so distinct invocations without tool_use_id remain unique.
    event.toolUseId ? `toolUse:${event.toolUseId}` : `event:${event.eventId}`,
  ];

  return createHash('sha256')
    .update(fingerprintParts.join('|'), 'utf8')
    .digest('hex');
}

export class EventNormalizer {
  private readonly deviceId: string;

  constructor(private readonly options: NormalizerOptions = {}) {
    this.deviceId = options.deviceId ?? 'local-unregistered-device';
  }

  public toNormalizedAgentEvent(
    mappedEvent: MappedClaudeCodeEvent,
    redactionSummary: {
      summary: string;
      metadata: SafeEventMetadata;
      applied: boolean;
      matchedRules: SensitiveRuleId[];
      redactedCount: number;
    },
  ): NormalizedAgentEvent {
    const dedupeKey = computeDedupeKey(mappedEvent, this.deviceId);

    const safeMetadata = projectSafeMetadata({
      ...redactionSummary.metadata,
      hookEventName: mappedEvent.hookEventName,
      toolName: mappedEvent.toolName,
      toolUseId: null,
      permissionMode: null,
      redactionCount: redactionSummary.redactedCount,
    });

    const candidate: NormalizedAgentEvent = {
      eventId: mappedEvent.eventId,
      dedupeKey,
      schemaVersion: EVENT_SCHEMA_VERSION,
      source: {
        queueScope: this.options.queueScope,
        integration: mappedEvent.connectorSlug,
        connectorVersion: mappedEvent.connectorVersion,
        deviceId: this.deviceId,
        sourceKind: 'connector_hook',
      },
      eventType: mappedEvent.eventType,
      category: mappedEvent.category,
      occurredAt: mappedEvent.occurredAt,
      confidence: mappedEvent.confidence,
      severity: mappedEvent.severity,
      summary: redactionSummary.summary,
      correlationId: this.options.queueScope ? null : mappedEvent.sessionId,
      metadata: safeMetadata,
      redaction: {
        applied: redactionSummary.applied,
        rules: redactionSummary.matchedRules,
        redactedCount: redactionSummary.redactedCount,
      },
    };

    return NormalizedAgentEventSchema.parse(candidate);
  }
}