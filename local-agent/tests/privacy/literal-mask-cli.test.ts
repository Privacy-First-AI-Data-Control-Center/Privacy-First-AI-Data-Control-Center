import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { inspectContent } from '../../src/privacy/gate.js';
import {
  findLiteralSpans,
  verifyMask,
} from '../../src/privacy/literal-masker.js';
import { PolicyEngineService } from '../../src/policy/policy-engine.service.js';

// Synthetic fixtures only. The CLI is the bridge the Python shared path calls.
function cli(request: unknown) {
  const run = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'src/privacy/literal-mask-cli.ts'],
    { input: JSON.stringify(request), encoding: 'utf8', timeout: 20000 },
  );
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

describe('literal-mask-cli', () => {
  it('finds code point spans', () => {
    const text = 'const token = "😀DEMO_1A"; next();';
    const run = cli({ mode: 'find', text });
    expect(run.status).toBe(0);
    const { spans } = JSON.parse(run.stdout) as { spans: [number, number][] };
    expect(spans.map(([s, e]) => Array.from(text).slice(s, e).join(''))).toEqual(
      ['😀DEMO_1A'],
    );
  });

  it('verifies spans and fails closed with no output or diagnostics', () => {
    const text = 'const s = "DEMO_2B"; next();';
    expect(cli({ mode: 'verify', text, spans: [[11, 18]] })).toMatchObject({
      status: 0,
      stdout: '{"ok":true}',
    });
    const start = text.indexOf('next');
    for (const bad of [
      { mode: 'verify', text, spans: [[start, start + 4]] },
      { mode: 'find', text: 'const password = ;' },
      { mode: 'find' },
    ]) {
      const run = cli(bad);
      expect(run.status).toBe(1);
      expect(run.stdout).toBe('');
      expect(run.stderr).not.toContain('DEMO_2B');
    }
  });
});

describe('gate leaves harmless statements alone', () => {
  for (const text of [
    'API_KEY = loadKey(); next();',
    'const apiKey = loadKey(); next();',
    'const password = getPassword(); next();',
    'let token = 0; next();',
  ])
    it(`no gate span on syntax for ${JSON.stringify(text.slice(0, 22))}`, () => {
      const { spans } = inspectContent(
        {
          tool: 'Read',
          path: '/project/sample.ts',
          text,
          codeStart: 0,
          labels: [],
          spans: findLiteralSpans(text),
        },
        new PolicyEngineService(),
      );
      expect(verifyMask(text, spans)).toBe(text);
    });
});

describe('gate and masker agree on the fixtures', () => {
  const fixtures = [
    'const password = getPassword(); next();',
    'const password: string = "DEMO_7Q";',
    'getPassword("DEMO_7Q")',
    '// নাম 😀 password = DEMO_5E\nconst নাম = "😀";\nconst password = `one 😀\ntwo`;\n',
  ];
  for (const text of fixtures)
    it(`gate spans verify for ${JSON.stringify(text.slice(0, 24))}`, () => {
      const literals = findLiteralSpans(text);
      const { spans } = inspectContent(
        {
          tool: 'Read',
          path: '/project/sample.ts',
          text,
          labels: literals.length ? ['SECRET_KEY'] : [],
          spans: literals,
        },
        new PolicyEngineService(),
      );
      const masked = verifyMask(text, spans);
      if (text.startsWith('const password = getPassword')) expect(masked).toBe(text);
      expect(masked).not.toMatch(/DEMO_(7Q|5E)/);
    });
});
