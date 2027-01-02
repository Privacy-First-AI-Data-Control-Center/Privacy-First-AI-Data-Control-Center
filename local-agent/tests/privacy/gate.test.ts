import { expect, it } from 'vitest';
import { inspectContent } from '../../src/privacy/gate.js';
import { PolicyEngineService } from '../../src/policy/policy-engine.service.js';

function policy(condition: Record<string, unknown>, effect = 'BLOCK') {
  const engine = new PolicyEngineService();
  engine.setPolicies([
    {
      id: 1,
      name: 'Test',
      priority: 1,
      status: 'ACTIVE',
      rules: [{ id: 1, ruleType: 'SENSITIVE_DATA', condition, effect }],
    },
  ]);
  return engine;
}
const input = {
  tool: 'Read',
  path: '/project/sample.txt',
  text: '😀 contact alice@example.org',
  labels: [],
  spans: [],
};
it('unions ML and TS ranges using Unicode code points', () => {
  const { spans } = inspectContent(
    { ...input, spans: [[2, 9]] },
    new PolicyEngineService(),
  );
  expect(
    spans.map(([a, b]) => Array.from(input.text).slice(a, b).join('')),
  ).toEqual(['contact', 'alice@example.org']);
});
it('evaluates raw text, path, event and both detection sources', () => {
  for (const condition of [
    { pattern: 'contact' },
    { filePatterns: ['sample.txt'] },
    { eventTypes: ['file.read'] },
    { sensitiveTypes: ['EMAIL_ADDRESS'] },
    { categories: ['person'] },
  ]) {
    expect(() =>
      inspectContent({ ...input, labels: ['PERSON'] }, policy(condition)),
    ).toThrow('Policy restricted');
  }
  expect(
    inspectContent(input, policy({ sensitiveTypes: ['PERSON'] })).spans,
  ).toHaveLength(1);
});
it('does not weaken masking on ALLOW or WARN, and stops for unsupported actions', () => {
  for (const effect of ['REDACT', 'BLOCK', 'REQUIRE_APPROVAL']) {
    expect(() =>
      inspectContent(input, policy({ tools: ['Read'] }, effect)),
    ).toThrow();
  }
  for (const effect of ['ALLOW', 'WARN']) {
    expect(
      inspectContent(input, policy({ tools: ['Read'] }, effect)).spans,
    ).toHaveLength(1);
  }
});
it('rejects malformed or oversized scans and restricted paths', () => {
  for (const change of [
    { spans: [[0, 999]] },
    { text: 'x'.repeat(65537) },
    { path: '/project/.env' },
  ]) {
    expect(() =>
      inspectContent({ ...input, ...change }, new PolicyEngineService()),
    ).toThrow();
  }
});
