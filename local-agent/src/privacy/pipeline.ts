import { ContextDetector } from './detection/context.detector.js';
import {
  DEFAULT_MAX_CHARS,
  DETECTOR_ORDER_RANK,
  SEVERITY_RANK,
  type Detection,
  type DetectionSeverity,
  type Detector,
  type DetectorFieldKind,
  type DetectorInput,
} from './detection/detector.interface.js';
import { EntropyDetector } from './detection/entropy.detector.js';
import { PathCommandDetector } from './detection/path-command.detector.js';
import { RegexDetector } from './detection/regex.detector.js';
import { StructuredDetector } from './detection/structured.detector.js';

export interface PrivacyInspectInput {
  text: string;
  fieldKind: DetectorFieldKind;
  locale?: string;
  maxChars?: number;
}

export interface PrivacyInspectionResult {
  detections: Detection[];
  categories: string[];
  ruleIds: string[];
  highestSeverity: DetectionSeverity | null;
  truncated: boolean;
  inspectedLength: number;
}

export interface SanitizationVerificationResult {
  sanitizedText: string;
  redactedCount: number;
  detections: Detection[];
  categories: string[];
  verified: boolean;
  residualDetections: Detection[];
  truncated: boolean;
}

export interface ObjectInspectionSummary {
  categories: string[];
  ruleIds: string[];
  detectionCount: number;
  secretDetectionCount: number;
  highestSeverity: DetectionSeverity | null;
}

export interface PrivacyPipelineOptions {
  detectors?: readonly Detector[];
  defaultMaxChars?: number;
}

const FILE_PATH_KEYS = new Set([
  'file_path',
  'filepath',
  'path',
  'targetfile',
  'absolutepath',
  'notebook_path',
  'filename',
]);

const COMMAND_KEYS = new Set(['command', 'commandline', 'cmd', 'script']);
const URL_KEYS = new Set(['url', 'uri', 'href', 'endpoint']);
const PROMPT_KEYS = new Set(['prompt', 'message', 'query']);

const SECRET_DETECTORS = new Set(['structured', 'regex', 'context', 'entropy']);

function inferFieldKindFromKey(
  keyName: string | undefined,
  fallback: DetectorFieldKind,
): DetectorFieldKind {
  if (!keyName) return fallback;
  const lower = keyName.toLowerCase();
  if (FILE_PATH_KEYS.has(lower)) return 'file_path';
  if (COMMAND_KEYS.has(lower)) return 'command';
  if (URL_KEYS.has(lower)) return 'url';
  if (PROMPT_KEYS.has(lower)) return 'prompt';
  return fallback;
}

/**
 * Returns negative if `a` has strictly higher priority than `b`.
 * Prefers higher severity, then higher confidence, then wider span, then deterministic detector order.
 */
function compareDetectionPriority(a: Detection, b: Detection): number {
  const sevDiff = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
  if (sevDiff !== 0) return sevDiff;

  const confDiff = b.confidence - a.confidence;
  if (Math.abs(confDiff) > 1e-9) return confDiff > 0 ? 1 : -1;

  const lenDiff = b.end - b.start - (a.end - a.start);
  if (lenDiff !== 0) return lenDiff;

  const detDiff = DETECTOR_ORDER_RANK[a.detector] - DETECTOR_ORDER_RANK[b.detector];
  if (detDiff !== 0) return detDiff;

  return a.ruleId.localeCompare(b.ruleId);
}

/**
 * Deterministically merges overlapping detection spans into strictly non-overlapping,
 * start-sorted spans, preserving the highest-severity / highest-confidence classification.
 */
export function mergeOverlappingDetections(
  rawDetections: readonly Detection[],
  textLength: number,
): Detection[] {
  const valid = rawDetections.filter(
    (d) =>
      Number.isInteger(d.start) &&
      Number.isInteger(d.end) &&
      d.start >= 0 &&
      d.end > d.start &&
      d.end <= textLength,
  );

  if (valid.length <= 1) {
    return valid.map((d) => ({ ...d }));
  }

  const sorted = [...valid].sort((a, b) => {
    if (a.start !== b.start) return a.start - b.start;
    return compareDetectionPriority(a, b);
  });

  const merged: Detection[] = [];
  let current: Detection = { ...sorted[0]! };

  for (let i = 1; i < sorted.length; i += 1) {
    const next = sorted[i]!;
    if (next.start < current.end) {
      const winner = compareDetectionPriority(current, next) <= 0 ? current : next;
      current = {
        ...winner,
        start: Math.min(current.start, next.start),
        end: Math.max(current.end, next.end),
      };
    } else {
      merged.push(current);
      current = { ...next };
    }
  }
  merged.push(current);

  return merged;
}

function highestSeverityOf(detections: readonly Detection[]): DetectionSeverity | null {
  let highest: DetectionSeverity | null = null;
  let bestRank = 0;
  for (const d of detections) {
    const rank = SEVERITY_RANK[d.severity];
    if (rank > bestRank) {
      bestRank = rank;
      highest = d.severity;
    }
  }
  return highest;
}

/**
 * Layered deterministic privacy inspection & sanitization pipeline (Phase 4).
 * Runs detectors in fixed order: structured -> regex -> context -> entropy -> path/command.
 * Bounded, side-effect-free, zero-logging (never logs raw inputs or matched values).
 */
export class PrivacyPipeline {
  private readonly detectors: readonly Detector[];
  private readonly defaultMaxChars: number;

  constructor(options: PrivacyPipelineOptions = {}) {
    this.detectors = options.detectors ?? [
      new StructuredDetector(),
      new RegexDetector(),
      new ContextDetector(),
      new EntropyDetector(),
      new PathCommandDetector(),
    ];
    this.defaultMaxChars =
      options.defaultMaxChars !== undefined && Number.isFinite(options.defaultMaxChars)
        ? Math.max(0, Math.trunc(options.defaultMaxChars))
        : DEFAULT_MAX_CHARS;
  }

  public getDetectorNames(): string[] {
    return this.detectors.map((d) => d.name);
  }

  public inspect(input: PrivacyInspectInput): PrivacyInspectionResult {
    const maxChars =
      input.maxChars !== undefined && Number.isFinite(input.maxChars)
        ? Math.max(0, Math.trunc(input.maxChars))
        : this.defaultMaxChars;

    const truncated = input.text.length > maxChars;
    const boundedText = truncated ? input.text.slice(0, maxChars) : input.text;

    const detectorInput: DetectorInput = {
      text: boundedText,
      fieldKind: input.fieldKind,
      locale: input.locale,
      maxChars,
    };

    const collected: Detection[] = [];
    for (const detector of this.detectors) {
      const results = detector.detect(detectorInput);
      for (const item of results) {
        collected.push(item);
      }
    }

    const detections = mergeOverlappingDetections(collected, boundedText.length);
    const categories = Array.from(new Set(detections.map((d) => d.category)));
    const ruleIds = Array.from(new Set(detections.map((d) => d.ruleId)));

    return {
      detections,
      categories,
      ruleIds,
      highestSeverity: highestSeverityOf(detections),
      truncated,
      inspectedLength: boundedText.length,
    };
  }

  /**
   * Replaces all detected spans with `[REDACTED:<CATEGORY>]` and re-runs the full
   * detector pipeline to verify zero residual detections remain (fail-closed if truncated
   * or if any residual detection survives sanitization).
   */
  public sanitizeWithVerification(
    text: string,
    fieldKind: DetectorFieldKind = 'tool_argument',
    options: { locale?: string; maxChars?: number } = {},
  ): SanitizationVerificationResult {
    const maxChars =
      options.maxChars !== undefined && Number.isFinite(options.maxChars)
        ? Math.max(0, Math.trunc(options.maxChars))
        : this.defaultMaxChars;

    const initial = this.inspect({
      text,
      fieldKind,
      locale: options.locale,
      maxChars,
    });

    const workingText = initial.truncated ? text.slice(0, maxChars) : text;

    let sanitizedText: string;
    if (initial.detections.length === 0) {
      sanitizedText = workingText;
    } else {
      const parts: string[] = [];
      let cursor = 0;
      for (const det of initial.detections) {
        if (det.start > cursor) {
          parts.push(workingText.slice(cursor, det.start));
        }
        parts.push(`[REDACTED:${det.category}]`);
        cursor = det.end;
      }
      if (cursor < workingText.length) {
        parts.push(workingText.slice(cursor));
      }
      sanitizedText = parts.join('');
    }

    // Residual verification pass on the sanitized output
    const verificationMaxChars = Math.max(maxChars, sanitizedText.length);
    const residual = this.inspect({
      text: sanitizedText,
      fieldKind,
      locale: options.locale,
      maxChars: verificationMaxChars,
    });

    const verified = !initial.truncated && residual.detections.length === 0;

    return {
      sanitizedText,
      redactedCount: initial.detections.length,
      detections: initial.detections,
      categories: initial.categories,
      verified,
      residualDetections: residual.detections,
      truncated: initial.truncated,
    };
  }

  /**
   * Transiently inspects a structured object in memory and returns only safe
   * metadata-first telemetry counts and category/rule names (never raw values).
   */
  public inspectObject(
    value: unknown,
    defaultFieldKind: DetectorFieldKind = 'tool_argument',
  ): ObjectInspectionSummary {
    const categories = new Set<string>();
    const ruleIds = new Set<string>();
    let detectionCount = 0;
    let secretDetectionCount = 0;
    let highestSeverity: DetectionSeverity | null = null;
    let bestRank = 0;
    let visitedStrings = 0;
    const MAX_VISITED_STRINGS = 128;
    const MAX_DEPTH = 8;

    const record = (detections: readonly Detection[]) => {
      for (const d of detections) {
        categories.add(d.category);
        ruleIds.add(d.ruleId);
        detectionCount += 1;
        if (SECRET_DETECTORS.has(d.detector)) {
          secretDetectionCount += 1;
        }
        const rank = SEVERITY_RANK[d.severity];
        if (rank > bestRank) {
          bestRank = rank;
          highestSeverity = d.severity;
        }
      }
    };

    const visit = (node: unknown, keyName: string | undefined, depth: number): void => {
      if (node === null || node === undefined || depth > MAX_DEPTH || visitedStrings >= MAX_VISITED_STRINGS) {
        return;
      }

      if (typeof node === 'string') {
        if (!node) return;
        visitedStrings += 1;
        const fieldKind = inferFieldKindFromKey(keyName, defaultFieldKind);

        if (fieldKind === 'tool_argument' && keyName) {
          // Include JSON key context transiently so key-aware structured/context detectors fire
          const contextualJson = JSON.stringify({ [keyName]: node });
          const res = this.inspect({ text: contextualJson, fieldKind });
          record(res.detections);
        } else {
          const res = this.inspect({ text: node, fieldKind });
          record(res.detections);
        }
        return;
      }

      if (Array.isArray(node)) {
        for (const item of node) {
          if (visitedStrings >= MAX_VISITED_STRINGS) break;
          visit(item, keyName, depth + 1);
        }
        return;
      }

      if (typeof node === 'object') {
        for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
          if (visitedStrings >= MAX_VISITED_STRINGS) break;
          visit(v, k, depth + 1);
        }
      }
    };

    visit(value, undefined, 0);

    return {
      categories: Array.from(categories),
      ruleIds: Array.from(ruleIds),
      detectionCount,
      secretDetectionCount,
      highestSeverity,
    };
  }
}
