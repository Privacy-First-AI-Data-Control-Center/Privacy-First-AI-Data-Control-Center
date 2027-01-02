// Runs the production gate over JSONL on stdin. Writes span offsets only, never text.
import { createInterface } from 'node:readline';
import { PolicyEngineService } from '../src/policy/policy-engine.service.js';
import { inspectContent } from '../src/privacy/gate.js';

const engine = new PolicyEngineService();
for await (const line of createInterface({ input: process.stdin })) {
  let out: unknown;
  try {
    out = inspectContent(JSON.parse(line), engine).spans;
  } catch (error) {
    // The worker stops the request here, so nothing is sent.
    const message = error instanceof Error ? error.message : '';
    out = ['Policy restricted', 'Residual data'].includes(message) ? message : 'Other';
  }
  process.stdout.write(JSON.stringify(out) + '\n');
}
