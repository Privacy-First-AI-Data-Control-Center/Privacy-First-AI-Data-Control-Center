import type { MappedClaudeCodeEvent } from '../connectors/claude-code/event-mapper.js';
import type { ClaudeCodeHookPayload } from '../connectors/claude-code/hook-handler.js';
import { PrivacyPipeline } from '../privacy/pipeline.js';
import type { EnqueueResult } from '../queue/sqlite.repository.js';
import { QueueService } from '../queue/queue.service.js';
import {
  RedactionService,
  type SensitiveRuleId,
} from '../security/redaction.service.js';
import { projectSafeMetadata } from './event-allowlist.js';
import { EventNormalizer } from './event-normalizer.js';
import type { NormalizedAgentEvent } from './event.schema.js';

export interface ProcessedEventResult {
  normalizedEvent: NormalizedAgentEvent;
  queueResult: EnqueueResult;
}

export interface EventProcessorOptions {
  redactionService?: RedactionService;
  privacyPipeline?: PrivacyPipeline;
  eventNormalizer?: EventNormalizer;
  queueService?: QueueService;
}

/**
 * Orchestrates the event pipeline:
 * Mapped Event + Transient In-Memory Layered Privacy Inspection -> Allowlisted Projection -> Canonical Normalization -> Persistent Queue.
 * Raw inputs are inspected in memory only for detection telemetry and are NEVER persisted.
 */
export class EventProcessor {
  private readonly redactionService: RedactionService;
  private readonly privacyPipeline: PrivacyPipeline;
  private readonly eventNormalizer: EventNormalizer;
  private readonly queueService: QueueService;

  constructor(options: EventProcessorOptions = {}) {
    this.redactionService = options.redactionService ?? new RedactionService();
    this.privacyPipeline = options.privacyPipeline ?? new PrivacyPipeline();
    this.eventNormalizer = options.eventNormalizer ?? new EventNormalizer();
    this.queueService = options.queueService ?? new QueueService();
  }

  public processMappedEvent(
    mappedEvent: MappedClaudeCodeEvent,
    rawPayloadForInspection?: ClaudeCodeHookPayload,
  ): ProcessedEventResult {
    // 1. Project metadata through strict allowlist (drops any raw/unknown keys by default)
    const allowlistedMetadata = projectSafeMetadata(
      mappedEvent.metadata as Record<string, unknown>,
    );

    // 2. Defense-in-depth redaction scan on safe summary + metadata
    const safeScan = this.redactionService.redactObject({
      summary: mappedEvent.summary,
      metadata: allowlistedMetadata,
    });

    const matchedRules = new Set<SensitiveRuleId>(safeScan.matchedRules);
    const detectedCategories = new Set<string>(safeScan.data.metadata.categories ?? []);
    let redactedCount = safeScan.redactedCount;

    // 3. Transient in-memory scan of raw tool input / error using both RedactionService
    //    and layered PrivacyPipeline so detection telemetry is recorded WITHOUT
    //    retaining any raw input text in logs, metadata, or SQLite.
    if (rawPayloadForInspection) {
      const transientTarget = {
        tool_input: rawPayloadForInspection.tool_input ?? null,
        error: rawPayloadForInspection.error ?? null,
      };

      const transientScan = this.redactionService.redactObject(transientTarget);
      for (const ruleId of transientScan.matchedRules) {
        matchedRules.add(ruleId);
      }

      const layeredInspection = this.privacyPipeline.inspectObject(transientTarget);
      for (const category of layeredInspection.categories) {
        detectedCategories.add(category);
      }

      redactedCount += Math.max(
        transientScan.redactedCount,
        layeredInspection.secretDetectionCount,
      );
    }

    const finalMetadataInput: Record<string, unknown> = {
      ...(safeScan.data.metadata as Record<string, unknown>),
    };
    if (detectedCategories.size > 0) {
      finalMetadataInput.categories = Array.from(detectedCategories);
    }

    // 4. Normalize into canonical allowlisted schema with deterministic dedupeKey
    const normalizedEvent = this.eventNormalizer.toNormalizedAgentEvent(
      mappedEvent,
      {
        summary: safeScan.data.summary,
        metadata: projectSafeMetadata(finalMetadataInput),
        applied: redactedCount > 0,
        matchedRules: Array.from(matchedRules),
        redactedCount,
      },
    );

    // 5. Persist strictly sanitized SafeEvent to local queue
    const queueResult = this.queueService.enqueue(normalizedEvent);

    return {
      normalizedEvent,
      queueResult,
    };
  }

  public inspectRules(input: Record<string, unknown>) {
    return this.redactionService.redactObject(input).matchedRules;
  }

  public getPrivacyPipeline(): PrivacyPipeline {
    return this.privacyPipeline;
  }

  public getQueueService(): QueueService {
    return this.queueService;
  }
}