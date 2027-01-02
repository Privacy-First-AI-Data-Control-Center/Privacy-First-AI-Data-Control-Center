import { PrivacyPipeline } from './pipeline.js';
import { ContextDetector } from './detection/context.detector.js';
import type { Detection, DetectorInput } from './detection/detector.interface.js';
import { EntropyDetector } from './detection/entropy.detector.js';
import { PathCommandDetector } from './detection/path-command.detector.js';
import { RegexDetector } from './detection/regex.detector.js';
import { StructuredDetector } from './detection/structured.detector.js';
import { PolicyEngineService } from '../policy/policy-engine.service.js';
import { z } from 'zod';
import {
  UnsupportedCodeError,
  dataFreeCalls,
  findLiteralSpans,
  literalView,
  verifyMask,
  type Span,
} from './literal-masker.js';

const request = z.object({
  tool: z.enum(['Read', 'UserPromptSubmit']),
  path: z.string().max(4096),
  text: z.string().max(65536),
  // Code point where parsed TypeScript starts. Absent: plain text. Detectors always see the
  // full original text. This only decides where edits must be verified against the program.
  codeStart: z.number().int().nonnegative().optional(),
  labels: z.array(z.string().regex(/^[A-Z_]+$/)).max(32),
  spans: z
    .array(
      z.tuple([z.number().int().nonnegative(), z.number().int().positive()]),
    )
    .max(65536),
});
const pipeline = new PrivacyPipeline();
const MASK = '[REDACTED]';

function isEnvAssignment(d: Detection): boolean {
  return d.detector === 'structured' &&
    d.ruleId === 'STRUCTURED_ENV_KEY_VALUE' && d.category === 'ENV_SECRET';
}

// The pipeline gives an overlap the winning rule's identity. Only when considering a
// call exemption, recover independent hits inside that merged range, in full context.
const callChecks = [
  new StructuredDetector(), new RegexDetector(), new ContextDetector(),
  new EntropyDetector(), new PathCommandDetector(),
];
const canCheckCalls = pipeline.getDetectorNames().every((name) =>
  callChecks.some((detector) => detector.name === name),
);

function callConflicts(input: DetectorInput, candidates: Detection[]): Detection[] {
  if (!candidates.length) return [];
  const inCall = new Uint8Array(input.text.length);
  for (const d of candidates) inCall.fill(1, d.start, d.end);
  return callChecks.flatMap((detector) => detector.detect(input))
    .filter((d) => inCall[d.start] && !isEnvAssignment(d));
}

export function inspectContent(raw: unknown, engine: PolicyEngineService) {
  const { tool, path, text, codeStart, labels, spans } = request.parse(raw);
  if (
    tool === 'Read' &&
    (!path ||
      pipeline.inspect({ text: path, fieldKind: 'file_path' }).detections
        .length)
  ) {
    throw new Error('Restricted path');
  }
  const fieldKind = tool === 'Read' ? 'tool_argument' : 'prompt';
  const scan = (input: string, maxChars: number) => {
    const result = pipeline.inspect({ text: input, fieldKind, maxChars });
    if (result.truncated) throw new Error('Truncated scan');
    return result;
  };
  // Python offsets count Unicode code points. JS detector offsets count UTF-16 units.
  const points = Array.from(text);
  const offsets = new Map<number, number>([[0, 0]]);
  let unit = 0;
  points.forEach((point, i) => {
    unit += point.length;
    offsets.set(unit, i + 1);
  });
  const place = (start: number, end: number): Span => {
    const from = offsets.get(start),
      to = offsets.get(end);
    if (from === undefined || to === undefined)
      throw new Error('Invalid UTF-16 boundary');
    return [from, to];
  };
  const code = codeStart !== undefined;
  if (code && codeStart > points.length) throw new Error('Invalid range');
  const head = code ? points.slice(0, codeStart).join('') : text;
  const body = code ? points.slice(codeStart).join('') : '';

  // Independent detectors see the full original text: syntax, context and task prefix.
  const full = scan(text, 65536);
  // Supplementary: literal and comment bodies alone. Same length, so offsets are the same.
  const view = code ? scan(head + literalView(body), 65536) : undefined;
  // Only the full-source ENV heuristic can mistake a whole data-free getter for a
  // value. Never exempt a second finding (including a literal-view hit) by position.
  const free = new Map<Detection, Span>();
  const callCandidates: Detection[] = [];
  if (code && canCheckCalls && full.detections.some(isEnvAssignment)) {
    const calls = new Set(dataFreeCalls(body).map(
      ([s, e]) => `${s + codeStart},${e + codeStart}`,
    ));
    for (const d of full.detections) {
      if (!isEnvAssignment(d)) continue;
      const span = place(d.start, d.end);
      if (!calls.has(String(span))) continue;
      // Recover merged categories even when the isolated scan denies the exemption.
      callCandidates.push(d);
      if (!scan(text.slice(d.start, d.end), 65536).detections.length)
        free.set(d, span);
    }
  }
  const conflicts = callConflicts({ text, fieldKind, maxChars: 65536 }, callCandidates);
  // The masker's own reading of the parsed body, independent of any Python input: secret
  // literal and comment spans, and a typed error for a secret value that cannot be masked
  // (a number or regex in any nesting), which no detector may see.
  const literals: Span[] = code
    ? findLiteralSpans(body).map(([s, e]) => [s + codeStart, e + codeStart])
    : [];
  // Every category reaches the policy, including ones whose span cannot be masked.
  const categories = [
    ...new Set([
      ...labels,
      ...full.categories,
      ...(view?.categories ?? []),
      ...conflicts.map((d) => d.category),
      ...(literals.length ? ['SECRET_KEY'] : []),
    ]),
  ];
  const result = engine.evaluateHook(
    {
      hook_event_name: 'PreToolUse',
      tool_name: tool,
      tool_input: { file_path: path, categories },
    },
    'claude-code',
    {
      inspectedText: text,
      detectedCategories: categories,
      eventType: tool === 'Read' ? 'file.read' : 'ai.prompt.submitted',
    },
  );
  if (!['ALLOW', 'WARN'].includes(result.decision))
    throw new Error('Policy restricted');

  for (const d of full.detections)
    if (!free.has(d)) spans.push(place(d.start, d.end));
  for (const d of view?.detections ?? []) spans.push(place(d.start, d.end));
  for (const d of conflicts) spans.push(place(d.start, d.end));
  for (const span of literals) spans.push(span);
  const merged: [number, number][] = [];
  for (const [start, end] of spans.sort((a, b) => a[0] - b[0])) {
    if (start >= end || end > points.length) throw new Error('Invalid range');
    const last = merged.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  if (code) {
    // The task prefix is plain text. Every edit in the code body must sit inside one literal
    // or comment body and leave the parsed program unchanged, or the request fails. This runs
    // even with no edits: verifyMask rechecks every secret-named value without size hints.
    const edits: Span[] = [];
    for (const [start, end] of merged) {
      if (end <= codeStart) continue;
      if (start < codeStart)
        throw new UnsupportedCodeError('Span crosses into the code body');
      edits.push([start - codeStart, end - codeStart]);
    }
    verifyMask(body, edits);
  }

  // Check the exact unmasked fragments of the full text without interpreting random
  // placeholders as secrets. `at` maps unmasked code point boundaries to residual offsets.
  const parts: string[] = [];
  const at = new Map<number, number>();
  let cursor = 0;
  let out = 0;
  const keep = (to: number) => {
    for (let i = cursor; i < to; i++) {
      at.set(i, out);
      out += points[i]!.length;
    }
    at.set(to, out);
    parts.push(points.slice(cursor, to).join(''));
  };
  for (const [start, end] of merged) {
    keep(start);
    parts.push(MASK);
    out += MASK.length;
    cursor = end;
  }
  keep(points.length);
  const residual = parts.join('');
  const allowed = new Set([...free.values()].map(([s, e]) => `${at.get(s)},${at.get(e)}`));
  const remaining = scan(residual, 262144).detections;
  for (const d of remaining)
    if (!isEnvAssignment(d) || !allowed.has(`${d.start},${d.end}`))
      throw new Error('Residual data');
  if (callConflicts({ text: residual, fieldKind, maxChars: 262144 }, remaining).length)
    throw new Error('Residual data');
  if (code) {
    const split = at.get(codeStart)!;
    const view = residual.slice(0, split) + literalView(residual.slice(split));
    if (scan(view, 262144).detections.length) throw new Error('Residual data');
  }
  return { spans: merged, warn: result.decision === 'WARN' };
}
