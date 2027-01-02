import { afterEach, describe, expect, it, vi } from 'vitest';
import { inspectContent } from '../../src/privacy/gate.js';
import { PrivacyPipeline } from '../../src/privacy/pipeline.js';
import {
  UnsupportedCodeError,
  verifyMask,
} from '../../src/privacy/literal-masker.js';
import { PolicyEngineService } from '../../src/policy/policy-engine.service.js';

// Synthetic fixtures only. The Node gate runs on its own: no Python findings, no labels.
const PHONE = '+12025550123';
const cut = (text: string, spans: [number, number][]) =>
  spans.map(([a, b]) => Array.from(text).slice(a, b).join(''));
const read = (text: string, codeStart = 0, spans: [number, number][] = []) => ({
  tool: 'Read',
  path: '/project/sample.ts',
  text,
  codeStart,
  labels: [],
  spans,
});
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
const open = () => new PolicyEngineService();

afterEach(() => {
  vi.restoreAllMocks();
});

describe('argument-free call exemptions', () => {
  const text = 'const note = "😀 alice@example.org";\nAPI_KEY = loadKey();';

  it('keeps the getter after an offset-changing mask and reports the assignment category', () => {
    const { spans } = inspectContent(read(text), open());
    expect(cut(text, spans)).toEqual(['alice@example.org']);
    expect(verifyMask(text, spans)).toContain('API_KEY = loadKey();');
    expect(() =>
      inspectContent(read(text), policy({ sensitiveTypes: ['ENV_SECRET'] })),
    ).toThrow('Policy restricted');
  });

  it('does not exempt a second finding with exactly the same call offsets', () => {
    const real = PrivacyPipeline.prototype.inspect;
    vi.spyOn(PrivacyPipeline.prototype, 'inspect').mockImplementation(
      function (this: PrivacyPipeline, input) {
        const result = real.call(this, input);
        if (input.text === text) {
          const assignment = result.detections.find(
            (d) => d.ruleId === 'STRUCTURED_ENV_KEY_VALUE',
          )!;
          result.detections.push({
            ...assignment,
            detector: 'context',
            category: 'CONTEXT_SECRET',
            ruleId: 'CONTEXT_KEY_VALUE_SECRET',
          });
          result.categories.push('CONTEXT_SECRET');
        }
        return result;
      },
    );
    expect(() => inspectContent(read(text), open())).toThrow(UnsupportedCodeError);
    expect(() =>
      inspectContent(read(text), policy({ sensitiveTypes: ['CONTEXT_SECRET'] })),
    ).toThrow('Policy restricted');
  });

  it.each([
    'abcdef0123456789'.repeat(2), // Hex triggers the entropy rule only in secret context.
    'aBcDefgHiJkL1234MnoP5678', // Also detected in isolation; policy still needs the category.
  ])('keeps entropy findings when the assignment wins the pipeline merge: %s', (name) => {
    const source = `API_KEY = ${name}();`;
    expect(() => inspectContent(read(source), open())).toThrow(UnsupportedCodeError);
    expect(() =>
      inspectContent(read(source), policy({ sensitiveTypes: ['HIGH_ENTROPY_SECRET'] })),
    ).toThrow('Policy restricted');
  });

  it.each([
    { ruleId: 'SYNTHETIC_OTHER_RULE' },
    { detector: 'context' },
    { category: 'CONTEXT_SECRET' },
  ])('rejects changed residual identity at the translated getter offsets: %o', (change) => {
    const real = PrivacyPipeline.prototype.inspect;
    vi.spyOn(PrivacyPipeline.prototype, 'inspect').mockImplementation(
      function (this: PrivacyPipeline, input) {
        const result = real.call(this, input);
        if (input.text.includes('[REDACTED]')) {
          for (const d of result.detections)
            if (d.ruleId === 'STRUCTURED_ENV_KEY_VALUE') Object.assign(d, change);
        }
        return result;
      },
    );
    expect(() => inspectContent(read(text), open())).toThrow('Residual data');
  });
});

describe('assembled credentials and property tests without Python spans', () => {
  it('masks joined credentials alongside other detections and keeps the policy category', () => {
    const text = 'const dsn = ["host=db;password=", "DEMO_1A"].join(""); const to = "alice@example.org";';
    const { spans } = inspectContent(read(text), open());
    expect(cut(text, spans)).toEqual(['DEMO_1A', 'alice@example.org']);
    expect(verifyMask(text, spans)).not.toMatch(/DEMO_|example\.org/);
    expect(() => inspectContent(read(text), policy({ sensitiveTypes: ['SECRET_KEY'] })))
      .toThrow('Policy restricted');
  });

  it.each([
    'const dsn = ["pass", "word=", "DEMO_1B"].join("");',
    'const check = (s: string) => /^password=DEMO_2B$/.test(s);',
    'const password = `${12}${34}`;',
    'const dsn = ["token=", 12, 34].join("");',
    'const ok = `alice@example.org` in cfg;',
  ])('blocks unsafe source under ALLOW: %s', (text) => {
    expect(() => inspectContent(read(text), open())).toThrow(UnsupportedCodeError);
  });

  it('keeps a getter intact but refuses independent spans in its in operand', () => {
    const text = 'const cfg = { slot: 1 }; class C { get token() { return `slot` in cfg ? cfg[`slot`] : undefined; } }';
    expect(inspectContent(read(text), open()).spans).toEqual([]);
    const at = text.indexOf('`slot`') + 1;
    expect(() => inspectContent(read(text, 0, [[at, at + 4]]), open())).toThrow(UnsupportedCodeError);
  });
});

describe('gate detects on the full original source', () => {
  it('covers the entire concatenated credential under ALLOW without Python spans', () => {
    const text = 'const dsn = "host=db;password=" + "DEMO_1A";';
    const { spans } = inspectContent(read(text), open());
    expect(verifyMask(text, spans)).not.toContain('DEMO_1A');
    expect(() =>
      inspectContent(read(text), policy({ sensitiveTypes: ['SECRET_KEY'] })),
    ).toThrow('Policy restricted');
  });

  it('keeps independent detections alongside nested template and addition findings', () => {
    const text = [
      'const dsn = `pwd=${wrap("DEMO_2A" + `DEMO_2B`)}` + "DEMO_2C";',
      'const to = "alice@example.org"; const password = getPassword(); next();',
    ].join('\n');
    const { spans } = inspectContent(read(text), open());
    expect(cut(text, spans)).toEqual([
      'DEMO_2A', 'DEMO_2B', 'DEMO_2C', 'alice@example.org',
    ]);
    const masked = verifyMask(text, spans);
    expect(masked).not.toMatch(/DEMO_|example\.org/);
    expect(masked).toContain('const password = getPassword(); next();');
  });

  it('preserves computed property names and blocks explicit spans in them', () => {
    for (const text of [
      'const token = cfg[`slot`];',
      'const token = cfg?.[`prefix-${"slot"}`];',
      'const token = { [pick(`slot`)]: getPassword() };',
    ]) {
      expect(inspectContent(read(text), open()).spans).toEqual([]);
      const at = text.indexOf('slot');
      expect(() => inspectContent(read(text, 0, [[at, at + 4]]), open())).toThrow(
        UnsupportedCodeError,
      );
    }
  });

  it('blocks a separate detector finding in a template key under ALLOW', () => {
    const text = 'const x = cfg[`alice@example.org`];';
    expect(() => inspectContent(read(text), open())).toThrow(UnsupportedCodeError);
  });

  it('blocks a phone number in code it cannot mask instead of passing it', () => {
    for (const text of [
      `const phone = ${PHONE};`,
      `const t = \`\${phone = ${PHONE}}\`;`,
    ])
      expect(() => inspectContent(read(text), open()), text).toThrow(
        UnsupportedCodeError,
      );
  });

  it('keeps the category for policy even when the span cannot be masked', () => {
    const text = `const phone = ${PHONE};`;
    expect(() =>
      inspectContent(read(text), policy({ sensitiveTypes: ['PHONE_NUMBER'] })),
    ).toThrow('Policy restricted');
  });

  it('keeps PHONE_NUMBER and a safe span for a quoted number that needs its context', () => {
    const text = `const নাম = "😀"; const phone = "${PHONE}"; next();`;
    const { spans } = inspectContent(read(text), open());
    expect(cut(text, spans)).toEqual([PHONE]);
    expect(verifyMask(text, spans)).toMatch(
      /^const নাম = "😀"; const phone = "\[\[PRIVATE_0+\]\]"; next\(\);$/,
    );
    expect(() =>
      inspectContent(read(text), policy({ sensitiveTypes: ['PHONE_NUMBER'] })),
    ).toThrow('Policy restricted');
    expect(
      inspectContent(read(text), policy({ sensitiveTypes: ['EMAIL_ADDRESS'] }))
        .spans,
    ).toEqual(spans);
  });

  it('allows getters and masks literal and comment findings in place', () => {
    const getter =
      'const password = getPassword(); next();\nclass A { get token() { return this.loadToken(); } }\n';
    expect(inspectContent(read(getter), open()).spans).toEqual([]);
    const literal =
      'const to = "alice@example.org"; next();\n// reach bob@example.org\n';
    const { spans } = inspectContent(read(literal), open());
    expect(cut(literal, spans)).toEqual(['alice@example.org', 'bob@example.org']);
    const masked = verifyMask(literal, spans);
    expect(masked).toContain('"; next();\n// reach [[PRIVATE_');
    expect(masked).not.toMatch(/example\.org/);
  });

  it('leaves an argument-free call alone but blocks calls or names that carry data', () => {
    expect(inspectContent(read('API_KEY = loadKey(); next();'), open()).spans).toEqual(
      [],
    );
    for (const text of [
      `API_KEY = load(${PHONE}); next();`,
      'API_KEY = AKIA0000000000000000(); next();',
      'API_KEY = AKIA0000000000000000; next();',
    ])
      expect(() => inspectContent(read(text), open()), text).toThrow(
        UnsupportedCodeError,
      );
  });

  it('fails closed on secret values no detector sees: numeric types, templates, calls, returns', () => {
    for (const text of [
      'interface C { token: 12345678 }',
      'type Token = 123456789;',
      'function f(token: 98765432) {}',
      'class A { token: 99999999 }',
      'type Token = 123456789n | 987654321n;',
      'type Token = -12345678;',
      'const token = `${12345678}`;',
      'const token = String(12345678);',
      'function getToken() { return 12345678; }',
    ])
      expect(() => inspectContent(read(text), open()), text).toThrow(
        UnsupportedCodeError,
      );
  });

  it('fails closed on a PIN or data regex wrapped in a call, with no Python spans', () => {
    for (const text of [
      'const password = String(1234);',
      'const token = String(/DEMO_77/);',
      'function getPassword() { return helper(1234); }',
      'const password = 1234;',
    ])
      expect(() => inspectContent(read(text), open()), text).toThrow(
        UnsupportedCodeError,
      );
    for (const text of [
      'const secret = Buffer.alloc(1024);',
      'const token = h.replace(/^Bearer\\s+/i, "");',
    ])
      expect(inspectContent(read(text), open()).spans, text).toEqual([]);
  });

  it('fails closed on a power of two or a load size hint, with no Python spans', () => {
    for (const text of [
      'const password = String(4096);',
      'const password = helper(wrap(1024));',
      'const secret = Buffer.alloc(8, 2048);',
      'const secret = Buffer.alloc(4096 as number);',
      'const getToken = () => load(1024);',
    ])
      expect(() => inspectContent(read(text), open()), text).toThrow(
        UnsupportedCodeError,
      );
    for (const text of [
      'const secret = Buffer.alloc(1024);',
      'const secret = Buffer.allocUnsafe(65536);',
      'const token = h.replace(/^Bearer\\s+/i, "");',
      'const password = getPassword(); next();',
    ])
      expect(inspectContent(read(text), open()).spans, text).toEqual([]);
  });

  it('masks secret literals and reports their category without Python spans', () => {
    const text = 'const password: string = "DEMO_7Q"; next();';
    const { spans } = inspectContent(read(text), open());
    expect(cut(text, spans)).toEqual(['DEMO_7Q']);
    expect(verifyMask(text, spans)).toMatch(/= "\[\[PRIVATE_0+\]\]"; next\(\);$/);
    expect(() =>
      inspectContent(read(text), policy({ sensitiveTypes: ['SECRET_KEY'] })),
    ).toThrow('Policy restricted');
  });

  it('keeps the task prefix plain and blocks a span reaching into the code body', () => {
    const prefix = `Task: call me at ${PHONE}\n\nFile contents:\n`;
    const text = `${prefix}const a = 1;\n`;
    const start = Array.from(prefix).length;
    expect(cut(text, inspectContent(read(text, start), open()).spans)).toEqual([
      PHONE,
    ]);
    expect(() =>
      inspectContent(read(text, start, [[start - 3, start + 5]]), open()),
    ).toThrow(UnsupportedCodeError);
  });

  it('runs the final residual check over the full masked source', () => {
    const seen: string[] = [];
    const real = PrivacyPipeline.prototype.inspect;
    vi.spyOn(PrivacyPipeline.prototype, 'inspect').mockImplementation(
      function (this: PrivacyPipeline, input) {
        seen.push(input.text);
        return real.call(this, input);
      },
    );
    inspectContent(read(`const phone = "${PHONE}"; next();`), open());
    expect(seen).toContain('const phone = "[REDACTED]"; next();');
  });

  it('fails closed on a residual finding in code', () => {
    const real = PrivacyPipeline.prototype.inspect;
    vi.spyOn(PrivacyPipeline.prototype, 'inspect').mockImplementation(
      function (this: PrivacyPipeline, input) {
        const result = real.call(this, input);
        const at = input.text.indexOf('next');
        if (!input.text.includes('[REDACTED]') || at < 0) return result;
        return {
          ...result,
          detections: [
            {
              category: 'PHONE_NUMBER',
              detector: 'regex' as const,
              confidence: 1,
              start: at,
              end: at + 4,
              ruleId: 'SYNTHETIC',
              severity: 'high' as const,
            },
          ],
        };
      },
    );
    expect(() =>
      inspectContent(read(`const phone = "${PHONE}"; next();`), open()),
    ).toThrow('Residual data');
  });

  it('fails closed when the first content scan is truncated', () => {
    const real = PrivacyPipeline.prototype.inspect;
    let first = true;
    vi.spyOn(PrivacyPipeline.prototype, 'inspect').mockImplementation(
      function (this: PrivacyPipeline, input) {
        const result = real.call(this, input);
        if (input.fieldKind === 'file_path' || !first) return result;
        first = false;
        return { ...result, truncated: true };
      },
    );
    expect(() => inspectContent(read('const a = 1;'), open())).toThrow(
      'Truncated scan',
    );
  });
});
