// One request per process over stdin/stdout for the Python shared path. Fails closed:
// any error exits non-zero with no output, so no source text reaches diagnostics.
//   {"mode":"find","text":...,"rules":[]}  -> {"spans":[...],"clipped":[...]}
//   {"mode":"verify","text":...,"spans":[]} -> {"ok":true}
// Offsets are Unicode code points.
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import {
  clipToLiterals,
  findLiteralSpans,
  verifyMask,
} from './literal-masker.js';

const spans = z
  .array(z.tuple([z.number().int().nonnegative(), z.number().int()]))
  .max(65536);
const request = z.discriminatedUnion('mode', [
  // rules: independent regex rule spans, clipped to the literals they overlap.
  z.object({
    mode: z.literal('find'),
    text: z.string().max(262144),
    rules: spans.optional(),
  }),
  z.object({
    mode: z.literal('verify'),
    text: z.string().max(262144),
    spans,
  }),
]);

try {
  const input = request.parse(JSON.parse(readFileSync(0, 'utf8')));
  if (input.mode === 'find') {
    process.stdout.write(
      JSON.stringify({
        spans: findLiteralSpans(input.text),
        clipped: clipToLiterals(input.text, input.rules ?? []),
      }),
    );
  } else {
    verifyMask(input.text, input.spans);
    process.stdout.write(JSON.stringify({ ok: true }));
  }
} catch {
  process.exitCode = 1;
}
