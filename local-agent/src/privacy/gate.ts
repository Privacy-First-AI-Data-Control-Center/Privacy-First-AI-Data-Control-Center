import { PrivacyPipeline } from './pipeline.js';
import { PolicyEngineService } from '../policy/policy-engine.service.js';
import { z } from 'zod';

const request = z.object({
  tool: z.enum(['Read', 'UserPromptSubmit']),
  path: z.string().max(4096),
  text: z.string().max(65536),
  labels: z.array(z.string().regex(/^[A-Z_]+$/)).max(32),
  spans: z
    .array(
      z.tuple([z.number().int().nonnegative(), z.number().int().positive()]),
    )
    .max(65536),
});
const pipeline = new PrivacyPipeline();

export function inspectContent(raw: unknown, engine: PolicyEngineService) {
  const { tool, path, text, labels, spans } = request.parse(raw);
  if (
    tool === 'Read' &&
    (!path ||
      pipeline.inspect({ text: path, fieldKind: 'file_path' }).detections
        .length)
  ) {
    throw new Error('Restricted path');
  }
  const fieldKind = tool === 'Read' ? 'tool_argument' : 'prompt';
  const inspection = pipeline.inspect({ text, fieldKind, maxChars: 65536 });
  const categories = [...new Set([...labels, ...inspection.categories])];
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
  // Python offsets count Unicode code points. JS detector offsets count UTF-16 units.
  const points = Array.from(text);
  const offsets = new Map<number, number>([[0, 0]]);
  let unit = 0;
  points.forEach((point, i) => {
    unit += point.length;
    offsets.set(unit, i + 1);
  });
  for (const d of inspection.detections) {
    const start = offsets.get(d.start),
      end = offsets.get(d.end);
    if (start === undefined || end === undefined)
      throw new Error('Invalid UTF-16 boundary');
    spans.push([start, end]);
  }
  const merged: [number, number][] = [];
  for (const [start, end] of spans.sort((a, b) => a[0] - b[0])) {
    if (start >= end || end > points.length) throw new Error('Invalid range');
    const last = merged.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  // Check the exact unmasked fragments without interpreting random placeholders as secrets.
  const parts: string[] = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    parts.push(points.slice(cursor, start).join(''), '[REDACTED]');
    cursor = end;
  }
  parts.push(points.slice(cursor).join(''));
  const residual = pipeline.inspect({
    text: parts.join(''),
    fieldKind,
    maxChars: 262144,
  });
  if (residual.truncated || residual.detections.length)
    throw new Error('Residual data');
  return { spans: merged, warn: result.decision === 'WARN' };
}
