import { describe, expect, it } from 'vitest';
import { parse } from '@babel/parser';
import {
  UnsupportedCodeError,
  clipToLiterals,
  findLiteralSpans,
  literalView,
  verifyMask,
} from '../../src/privacy/literal-masker.js';

// Synthetic fixtures only. Offsets are Unicode code points, like the Python side.
const points = (source: string, [start, end]: [number, number]) =>
  Array.from(source).slice(start, end).join('');
const cp = (source: string, unit: number) =>
  Array.from(source.slice(0, unit)).length;
const reparses = (source: string) =>
  parse(source, {
    sourceType: 'module',
    plugins: ['typescript'],
    errorRecovery: false,
  });

describe('findLiteralSpans', () => {
  it('leaves a call, its semicolon and the next statement alone', () => {
    const source = 'const password = getPassword(); next();';
    expect(findLiteralSpans(source)).toEqual([]);
    expect(verifyMask(source, [])).toBe(source);
  });

  it('masks only the literal interior and keeps quotes and type', () => {
    const source = 'const password: string = "DEMO_7Q";';
    const spans = findLiteralSpans(source);
    expect(spans.map((s) => points(source, s))).toEqual(['DEMO_7Q']);
    const masked = verifyMask(source, spans);
    expect(masked).toMatch(/^const password: string = "\[\[PRIVATE_0+\]\]";$/);
    expect(() => reparses(masked)).not.toThrow();
    expect(masked).not.toContain('DEMO_7Q');
  });

  it('inspects call arguments: a call is not an exemption', () => {
    const source = 'getPassword("DEMO_7Q")';
    const spans = findLiteralSpans(source);
    expect(spans.map((s) => points(source, s))).toEqual(['DEMO_7Q']);
    expect(() => reparses(verifyMask(source, spans))).not.toThrow();
  });

  it('masks fallback literals, member assignments and object properties', () => {
    const source = [
      'const password = process.env.PW ?? "DEMO_1A";',
      'config.apiKey = "DEMO_2B";',
      'const o = { "secret": \'DEMO_3C\', token: `DEMO_4D`, label: "plain" };',
    ].join('\n');
    const spans = findLiteralSpans(source);
    expect(spans.map((s) => points(source, s))).toEqual([
      'DEMO_1A',
      'DEMO_2B',
      'DEMO_3C',
      'DEMO_4D',
    ]);
    expect(() => reparses(verifyMask(source, spans))).not.toThrow();
  });

  it('places spans by code point around comments, Bangla, emoji and multiline strings', () => {
    const source = [
      '// নাম 😀 password = DEMO_5E',
      'const নাম = "😀";',
      '/* token: DEMO_6F */',
      'const password = `line one 😀',
      'line two`;',
      'const token = "DEMO_7G\\',
      'cont";',
    ].join('\n');
    const spans = findLiteralSpans(source);
    expect(spans.map((s) => points(source, s))).toEqual([
      'DEMO_5E',
      'DEMO_6F',
      'line one 😀\nline two',
      'DEMO_7G\\\ncont',
    ]);
    const masked = verifyMask(source, spans);
    expect(() => reparses(masked)).not.toThrow();
    expect(masked).toContain('const নাম = "😀";');
    expect(masked).toContain('*/');
    for (const secret of ['DEMO_5E', 'DEMO_6F', 'DEMO_7G', 'line two'])
      expect(masked).not.toContain(secret);
  });

  it('rejects invalid TypeScript instead of guessing', () => {
    expect(() => findLiteralSpans('const password = ;')).toThrow(
      UnsupportedCodeError,
    );
    expect(() => findLiteralSpans('const password = "unterminated')).toThrow(
      UnsupportedCodeError,
    );
  });

  it('parses without executing the input', () => {
    const marker = '__literalMaskerRan';
    findLiteralSpans(`globalThis.${marker} = true; const password = "DEMO_8H";`);
    expect((globalThis as Record<string, unknown>)[marker]).toBeUndefined();
  });
});

describe('credential findings the old assignment rule covered', () => {
  const masked = (source: string) => {
    const spans = findLiteralSpans(source);
    return { spans, text: verifyMask(source, spans) };
  };

  it('scans assignment-style text inside string and template literals', () => {
    const cases: [string, string][] = [
      ['const dsn = "host=db;password=DEMO_1A";', 'DEMO_1A'],
      ['exec("mysql --password=DEMO_2B");', 'DEMO_2B'],
      ['const log = "token: DEMO_3C";', 'DEMO_3C'],
      ['const t = `api_key=DEMO_4D ${x}`;', 'DEMO_4D'],
      ["run('secret = DEMO_5E');", 'DEMO_5E'],
    ];
    for (const [source, secret] of cases) {
      const { spans, text } = masked(source);
      expect(spans.map((s) => points(source, s)).join('|')).toContain(secret);
      expect(text).not.toContain(secret);
      expect(() => reparses(text)).not.toThrow();
    }
  });

  it('masks a credential continued in a separate literal without consuming syntax', () => {
    const source = 'const dsn = "host=db;password=" + "DEMO_1A";';
    const { spans, text } = masked(source);
    expect(spans.map((s) => points(source, s))).toEqual(['DEMO_1A']);
    expect(text).toMatch(/^const dsn = "host=db;password=" \+ "\[\[PRIVATE_0+\]\]";$/);
  });

  it('follows partial assignments through nested additions and template expressions', () => {
    const source = [
      'const label = "😀";',
      'send("token: DEMO_2A" + (flag ? wrap("DEMO_2B") : `DEMO_2C`) + "DEMO_2D");',
      'const url = `host=${host};api_key=${wrap("DEMO_3A" + `DEMO_3B`)}DEMO_3C`;',
      'const other = `pwd: ${`${"DEMO_4A"}`}` + "DEMO_4B";',
      'const plain = "label=" + "public"; next();',
    ].join('\n');
    const { spans, text } = masked(source);
    expect(spans.map((s) => points(source, s))).toEqual([
      'DEMO_2A', 'DEMO_2B', 'DEMO_2C', 'DEMO_2D',
      'DEMO_3A', 'DEMO_3B', 'DEMO_3C', 'DEMO_4A', 'DEMO_4B',
    ]);
    expect(text).not.toContain('DEMO_');
    expect(text).toContain('const plain = "label=" + "public"; next();');
    expect(() => reparses(text)).not.toThrow();
  });

  it('blocks unmaskable continuations even if no detector supplies a span', () => {
    for (const source of [
      'const dsn = "password=" + wrap(123456);',
      'const dsn = `secret=${read(/DEMO_5A/)}`;',
      'const dsn = "access-key=" + (flag ? "DEMO_5B" : load(4096));',
    ]) {
      expect(() => masked(source)).toThrow(UnsupportedCodeError);
      expect(() => verifyMask(source, [])).toThrow(UnsupportedCodeError);
    }
  });

  it('blocks assignment markers split between static pieces', () => {
    for (const source of [
      'const dsn = "pass" + "word=" + "DEMO_8A";',
      'const dsn = "password" + "=DEMO_8B";',
      'const dsn = `api_${"key"}=${"DEMO_8C"}`;',
    ])
      expect(() => masked(source)).toThrow(UnsupportedCodeError);
  });

  it('keeps method calls intact when an assignment continues in concat arguments', () => {
    const source = 'const dsn = "pwd=".concat("DEMO_8D", wrap("DEMO_8E")); next();';
    const { spans, text } = masked(source);
    expect(spans.map((s) => points(source, s))).toEqual(['DEMO_8D', 'DEMO_8E']);
    expect(text).toContain('.concat(');
    expect(text).toContain(')); next();');
  });

  it('masks literals anywhere inside a secret-named binding value', () => {
    const cases: [string, string[]][] = [
      ['const password = "DEMO_1A" + "DEMO_1B";', ['DEMO_1A', 'DEMO_1B']],
      ['const secret = Buffer.from("DEMO_2A");', ['DEMO_2A']],
      ['const token = atob("DEMO_3A");', ['DEMO_3A']],
      ['const apiKey = new Secret("DEMO_4A");', ['DEMO_4A']],
      ['const token = ["DEMO_5A", `DEMO_5B`];', ['DEMO_5A', 'DEMO_5B']],
      ['const password = { value: "DEMO_6A" };', ['DEMO_6A']],
    ];
    for (const [source, secrets] of cases) {
      const { spans, text } = masked(source);
      expect(spans.map((s) => points(source, s))).toEqual(secrets);
      for (const secret of secrets) expect(text).not.toContain(secret);
      expect(() => reparses(text)).not.toThrow();
    }
  });

  it('covers private class fields and private member assignments', () => {
    const source =
      'class A { #password = "DEMO_7A"; #token = ""; static apiKey = "DEMO_7B"; m() { this.#token = "DEMO_7C"; } }';
    const { spans, text } = masked(source);
    expect(spans.map((s) => points(source, s))).toEqual([
      'DEMO_7A',
      'DEMO_7B',
      'DEMO_7C',
    ]);
    expect(() => reparses(text)).not.toThrow();
  });

  it('fails closed on numeric secret values it cannot mask', () => {
    for (const source of [
      'const password = 123456;',
      'config.token = -12345;',
      'const o = { secret: 99999999999n };',
    ])
      expect(() => findLiteralSpans(source)).toThrow(UnsupportedCodeError);
  });

  it('does not block harmless numbers or mask unrelated strings', () => {
    const source =
      'const tokenCount = 5; const retries = 3; enum Kind { Token = 1 } const label = "plain text";';
    expect(findLiteralSpans(source)).toEqual([]);
  });
});

describe('second review: initialisers, numbers, rule spans, structure, speed', () => {
  const secretsOf = (source: string) =>
    findLiteralSpans(source).map((s) => points(source, s));

  it('masks strings inside function and class initialisers of secret names', () => {
    const cases: [string, string][] = [
      ['const getToken = () => "DEMO_1A";', 'DEMO_1A'],
      ['const o = { password: () => "DEMO_1B" };', 'DEMO_1B'],
      ['const secret = function () { return "DEMO_1C"; };', 'DEMO_1C'],
      ['const token = class { static v = "DEMO_1D"; };', 'DEMO_1D'],
    ];
    for (const [source, secret] of cases) {
      expect(secretsOf(source)).toEqual([secret]);
      expect(verifyMask(source, findLiteralSpans(source))).not.toContain(secret);
    }
  });

  it('blocks long numeric secrets in every secret-named position', () => {
    for (const source of [
      'function f(password = 123456) {}',
      'if (password === 123456) {}',
      'new Secret(123456);',
      'password(123456);',
      'enum E { Password = 123456 }',
      'const password = [1, 2, 123456];',
      'const password = { pin: 123456 };',
      'set("token", 123456);',
    ])
      expect(() => findLiteralSpans(source), source).toThrow(
        UnsupportedCodeError,
      );
  });

  it('does not block short numeric sentinels or unrelated calls', () => {
    for (const source of [
      'let token = 0;',
      'nextToken = 1;',
      'const n = cache.token ?? 0;',
      'const o = { secret: 0 };',
      'const secret = Buffer.alloc(1024);',
      'getPassword(5);',
    ])
      expect(() => findLiteralSpans(source), source).not.toThrow();
  });

  it('leaves property keys and module specifiers alone, and the verifier sees them', () => {
    const source =
      'const token = process.env["GITHUB_TOKEN"] ?? "DEMO_2A"; const secret = { "k": "DEMO_2B" }; const r = require("pkg");';
    expect(secretsOf(source)).toEqual(['DEMO_2A', 'DEMO_2B']);
    for (const part of ['GITHUB_TOKEN', 'k', 'pkg']) {
      const start = cp(source, source.indexOf(`"${part}"`) + 1);
      expect(() =>
        verifyMask(source, [[start, start + part.length]]),
      ).toThrow(UnsupportedCodeError);
    }
  });

  it('keeps a template lookup intact even under a secret binding', () => {
    const source = 'const token = cfg[`slot`];';
    expect(verifyMask(source, findLiteralSpans(source))).toBe(source);
  });

  it('rejects explicit findings in any part of a structural expression', () => {
    for (const source of [
      'const token = cfg[`slot`];',
      'const x = cfg?.[`slot-${id}`];',
      'const x = cfg[`${pick("slot")}`];',
      'const x = cfg[("sl" + `slot`) as string];',
      'const x = { [`key-${"slot"}`]: value };',
      'class C { [wrap(`slot`)]() {} }',
      'const x = require(`pkg/${"slot"}`);',
      'const x = import("pkg/" + `slot`);',
    ]) {
      const start = cp(source, source.indexOf('slot'));
      expect(() => verifyMask(source, [[start, start + 4]])).toThrow(
        UnsupportedCodeError,
      );
    }
  });

  it('separates nested computed keys from sensitive values and fallbacks', () => {
    const source = [
      'const token = cfg?.[`slot-${"id"}`] ?? "DEMO_6A";',
      'const secret = { ["prefix" + `key`]: wrap("DEMO_6B") };',
      'const o = { [`password`]: "DEMO_6C" };',
      'cfg[`token`] = "DEMO_6D";',
      'class C { get [`apiKey`]() { return "DEMO_6E"; } }',
    ].join('\n');
    expect(secretsOf(source)).toEqual([
      'DEMO_6A', 'DEMO_6B', 'DEMO_6C', 'DEMO_6D', 'DEMO_6E',
    ]);
    const text = verifyMask(source, findLiteralSpans(source));
    expect(text).toContain('cfg?.[`slot-${"id"}`] ??');
    expect(text).toContain('["prefix" + `key`]');
    expect(text).not.toContain('DEMO_');
  });

  it('blocks a credential finding inside a computed key instead of dropping it', () => {
    for (const source of [
      'const x = cfg["password=" + "DEMO_7A"];',
      'const x = cfg[`token=${"DEMO_7B"}`];',
      'const x = cfg[makeToken("DEMO_7C")];',
    ])
      expect(() => verifyMask(source, findLiteralSpans(source))).toThrow(
        UnsupportedCodeError,
      );
  });

  it('clips rule spans to the literal they start in', () => {
    const at = (source: string, part: string): [number, number] => {
      const start = cp(source, source.indexOf(part));
      return [start, start + Array.from(part).length];
    };
    const one = 'const a = "Bearer DEMO_3A"; next();';
    expect(
      clipToLiterals(one, [at(one, 'DEMO_3A"; next();')]).map((s) =>
        points(one, s),
      ),
    ).toEqual(['DEMO_3A']);
    const concat = "const b = 'Bearer ' + t;";
    expect(clipToLiterals(concat, [at(concat, "' + t;")])).toEqual([]);
    const tpl = 'const c = `Bearer ${x}`;';
    expect(clipToLiterals(tpl, [at(tpl, '${x}`;')])).toEqual([]);
    const key =
      'const k = "-----BEGIN PRIVATE KEY-----\\n" + "DEMO_3B" + "-----END PRIVATE KEY-----";';
    const whole: [number, number] = [
      cp(key, key.indexOf('-----BEGIN')),
      cp(key, key.indexOf('PRIVATE KEY-----";', key.indexOf('END')) + 17),
    ];
    const pieces = clipToLiterals(key, [whole]).map((s) => points(key, s));
    expect(pieces.join('|')).toContain('DEMO_3B');
    expect(() => verifyMask(key, clipToLiterals(key, [whole]))).not.toThrow();
  });

  it('scans a long hyphenated literal in linear time', () => {
    const source = `const s = "${'a-'.repeat(32000)}";`;
    const started = performance.now();
    findLiteralSpans(source);
    expect(performance.now() - started).toBeLessThan(1500);
  });
});

describe('final review: type literals, rule findings in code, structure, depth', () => {
  const at = (source: string, part: string, from = 0): [number, number] => {
    const start = cp(source, source.indexOf(part, from));
    return [start, start + Array.from(part).length];
  };
  const secretsOf = (source: string) =>
    findLiteralSpans(source).map((s) => points(source, s));

  it('masks string literal types under secret names, not just initialisers', () => {
    const cases: [string, string[]][] = [
      ['const password: "DEMO_1A" = "DEMO_1A";', ['DEMO_1A', 'DEMO_1A']],
      ['interface C { token: "DEMO_1B" }', ['DEMO_1B']],
      ['type Password = "DEMO_1C";', ['DEMO_1C']],
      ['class A { secret: "DEMO_1D" = "DEMO_1D"; }', ['DEMO_1D', 'DEMO_1D']],
      ['function f(apiKey: "DEMO_1E") {}', ['DEMO_1E']],
      ['const password = x as "DEMO_1F";', ['DEMO_1F']],
    ];
    for (const [source, secrets] of cases) {
      expect(secretsOf(source), source).toEqual(secrets);
      const masked = verifyMask(source, findLiteralSpans(source));
      for (const secret of secrets) expect(masked).not.toContain(secret);
      expect(() => reparses(masked)).not.toThrow();
    }
  });

  it('keeps type property names and ordinary types alone', () => {
    expect(secretsOf('interface C { "token": "DEMO_2A"; name: "plain" }')).toEqual(
      ['DEMO_2A'],
    );
    expect(secretsOf('type Kind = "a" | "b"; let x: "c" = "c";')).toEqual([]);
  });

  it('blocks rule findings that start in code instead of dropping them', () => {
    const regex = 'const r = /AKIA0000000000000000/;';
    expect(() =>
      clipToLiterals(regex, [at(regex, 'AKIA0000000000000000')]),
    ).toThrow(UnsupportedCodeError);
    const bearer = 'const r = /Bearer DEMO_3A/;';
    expect(() => clipToLiterals(bearer, [at(bearer, 'DEMO_3A/')])).toThrow(
      UnsupportedCodeError,
    );
    const ident = 'const AKIA0000000000000000 = 1;';
    expect(() =>
      clipToLiterals(ident, [at(ident, 'AKIA0000000000000000')]),
    ).toThrow(UnsupportedCodeError);
  });

  it('still discards only the code tail of a match that starts in a literal', () => {
    const tight = 'const h = "Bearer "+token;';
    expect(clipToLiterals(tight, [at(tight, '"+token;')])).toEqual([]);
    const tail = 'const h = "Bearer DEMO_3B"+suffix;';
    expect(
      clipToLiterals(tail, [at(tail, 'DEMO_3B"+suffix;')]).map((s) =>
        points(tail, s),
      ),
    ).toEqual(['DEMO_3B']);
  });

  it('treats every key, specifier and import type as structure', () => {
    const cases: [string, string][] = [
      ['import { "a b" as c } from "m"; export { c };', 'a b'],
      ['const c = 1; export { c as "d e" };', 'd e'],
      ['interface I { "m n"(): void }', 'm n'],
      ['type T = import("pkgname").X;', 'pkgname'],
    ];
    for (const [source, part] of cases) {
      const span = at(source, part);
      expect(() => verifyMask(source, [span]), source).toThrow(
        UnsupportedCodeError,
      );
    }
  });

  it('fails with a typed error on very deep values', () => {
    const source = `const password = 0${' + 1'.repeat(30000)};`;
    expect(() => findLiteralSpans(source)).toThrow(UnsupportedCodeError);
  });

  it('exempts only clearly non-secret numeric names, and blocks other sensitive values', () => {
    for (const source of ['const maxToken = 4096;', 'const MAX_TOKEN = 4096;'])
      expect(() => findLiteralSpans(source), source).not.toThrow();
    for (const source of [
      'const nextToken = 4096;',
      'const token = /DEMO_4A/;',
      'const secret = [/DEMO_4B/];',
    ])
      expect(() => findLiteralSpans(source), source).toThrow(
        UnsupportedCodeError,
      );
    expect(() => findLiteralSpans('const token = /[a-z]/;')).not.toThrow();
  });
});

describe('review 3: unmaskable values under secret names, in any nesting', () => {
  it('blocks numeric and bigint literal types under secret names', () => {
    for (const source of [
      'interface C { token: 12345678 }',
      'type Token = 123456789;',
      'function f(token: 98765432) {}',
      'class A { token: 99999999 }',
      'type Token = 123456789n | 987654321n;',
      'type Token = -12345678;',
      'let token: 12345678 | undefined;',
      'type Secret = { value: 12345678 };',
      'type Token = `x${12345678}`;',
    ])
      expect(() => findLiteralSpans(source), source).toThrow(
        UnsupportedCodeError,
      );
  });

  it('blocks numbers in templates, ordinary calls, sequences and function returns', () => {
    for (const source of [
      'const token = `${12345678}`;',
      'const token = String(12345678);',
      'const password = decode(12345);',
      'const secret = wrap({ pin: 1234 });',
      'const token = await Promise.resolve(12345678);',
      'const token = (0, 12345678);',
      'const getToken = () => 12345678;',
      'function getToken() { return 12345678; }',
      'class A { getPassword() { return 12345678; } }',
      'const o = { secret() { return 12345678; } };',
      'class A { get token() { return 12345678; } }',
      'function getToken(): 12345678 { return x; }',
      'declare function getToken(): 12345678;',
    ])
      expect(() => findLiteralSpans(source), source).toThrow(
        UnsupportedCodeError,
      );
  });

  it('masks strings returned by secret-named functions, methods and getters', () => {
    const cases: [string, string][] = [
      ['function getPassword() { return "DEMO_9A"; }', 'DEMO_9A'],
      ['class A { get token() { return "DEMO_9B"; } }', 'DEMO_9B'],
      ['const o = { secret() { return `DEMO_9C`; } };', 'DEMO_9C'],
    ];
    for (const [source, secret] of cases) {
      const spans = findLiteralSpans(source);
      expect(spans.map((s) => points(source, s)), source).toEqual([secret]);
      const masked = verifyMask(source, spans);
      expect(masked).not.toContain(secret);
      expect(() => reparses(masked)).not.toThrow();
    }
  });

  it('keeps getter, limit, short, parameter and pattern controls passing', () => {
    for (const source of [
      'const password = getPassword(); next();',
      'class A { get token() { return this.loadToken(); } }',
      'const secret = Buffer.alloc(1024);',
      'const getToken = () => load(1024);',
      'interface C { token: string; ttl: 3600 }',
      'interface L { maxToken: 4096 }',
      'let token: 0 | 1 = 0;',
      'function f(token?: number) {}',
      'class A { refresh() { return 12345678; } }',
      'const token = h.replace(/^Bearer\\s+/i, "");',
    ])
      expect(findLiteralSpans(source), source).toEqual([]);
  });
});

describe('review 4: call arguments and regex patterns are not exempt by position', () => {
  it('blocks a short PIN or a data regex wrapped in any conversion, promise or helper', () => {
    for (const source of [
      'const password = String(1234);',
      'const token = String(/DEMO_77/);',
      'const password = Promise.resolve(1234);',
      'const password = toText(-1234);',
      'const secret = helper(wrap(1234));',
      'function getPassword() { return String(1234); }',
      'const token = await wrap(/DEMO_77/);',
      'const token = h.replace(/DEMO_77/, "");',
      'const secret = Buffer.from(1234);',
      'const secret = Buffer.alloc(8, 1234);',
      'const token = /\\x44\\x45\\x4d\\x4f/;',
    ])
      expect(() => findLiteralSpans(source), source).toThrow(
        UnsupportedCodeError,
      );
  });

  it('keeps explicit sizes and harmless pattern syntax passing', () => {
    for (const source of [
      'const secret = Buffer.alloc(1024);',
      'const secret = Buffer.alloc(1000);',
      'const secret = Buffer.allocUnsafe(65536);',
      'const getToken = () => load(1024);',
      'const token = h.replace(/^Bearer\\s+/i, "");',
      'const token = h.replace(/\\bBearer\\s+/i, "");',
      'const password = getPassword(); next();',
      'class A { get token() { return this.loadToken(); } }',
    ])
      expect(findLiteralSpans(source), source).toEqual([]);
  });
});

describe('review 5: a power of two is not a size, and release rechecks size hints', () => {
  it('blocks a power of two in any conversion, helper, promise or fill argument', () => {
    for (const source of [
      'const password = String(4096);',
      'const password = helper(wrap(1024));',
      'const secret = Buffer.alloc(8, 2048);',
      'const token = await Promise.resolve(8192);',
      'const password = toText(-2048);',
      'function getToken() { return String(1024); }',
      'const token = cfg.load(1024);',
      'const token = load(1024, 1);',
      'const token = load(4096 as number);',
    ])
      expect(() => findLiteralSpans(source), source).toThrow(
        UnsupportedCodeError,
      );
  });

  it('keeps a Buffer allocator size only as a direct literal at position 0', () => {
    for (const source of [
      'const secret = Buffer.alloc(-2048);',
      'const secret = Buffer.alloc((4096));',
      'const secret = Buffer.alloc(4096 as number);',
      'const secret = Buffer.alloc(flag ? 4096 : 0);',
      'const secret = Buffer.alloc(String(4096));',
      'const secret = Buffer.alloc(0x44454d4f);',
    ])
      expect(() => findLiteralSpans(source), source).toThrow(
        UnsupportedCodeError,
      );
    for (const source of [
      'const secret = Buffer.alloc(1024);',
      'const secret = Buffer.alloc(1000);',
      'const secret = Buffer.allocUnsafe(65536);',
    ]) {
      expect(findLiteralSpans(source), source).toEqual([]);
      expect(verifyMask(source, []), source).toBe(source);
    }
  });

  it('lets the finder hint load(1024), but the release check refuses it', () => {
    const source = 'const getToken = () => load(1024);';
    expect(findLiteralSpans(source)).toEqual([]);
    expect(() => verifyMask(source, [])).toThrow(UnsupportedCodeError);
    const masked = 'const getToken = () => load(1024); const s = "DEMO_5A";';
    const start = cp(masked, masked.indexOf('DEMO_5A'));
    expect(() => verifyMask(masked, [[start, start + 7]])).toThrow(
      UnsupportedCodeError,
    );
  });
});

describe('assembled credentials and property tests', () => {
  it('masks joined data without editing the marker, lookup or following statement', () => {
    const source = [
      'const dsn = ["host=db;password=", "DEMO_1A"].join("");',
      'const s = (["😀", `token:`, cfg[`slot`] ?? wrap("DEMO_1B"), `DEMO_1C`] as const)?.["join"]?.("");',
      'const t = ["public", "DEMO_1D"].join(";pwd=");',
      'const u = ["api-key=", ["DEMO_1E", "DEMO_1F"].join("")].join() + "DEMO_1G";',
      'const plain = ["label=", "public"].join(""); next();',
    ].join('\n');
    const spans = findLiteralSpans(source);
    expect(spans.map((s) => points(source, s))).toEqual([
      'DEMO_1A', 'DEMO_1B', 'DEMO_1C', 'DEMO_1D', 'DEMO_1E', 'DEMO_1F', 'DEMO_1G',
    ]);
    const masked = verifyMask(source, spans);
    expect(masked.replace(/\[\[PRIVATE_0+\]\]/g, 'X')).toBe(source.replace(/DEMO_1[A-G]/g, 'X'));
  });

  it.each([
    '["pass", "word=", "DEMO_1H"].join("")',
    '["password", "DEMO_1I"].join("=")',
    '["api_", "key"].join("") + "=DEMO_1J"',
    '["pa", , "sswd=DEMO_1K"].join("")',
    '["access-", ...["key=", "DEMO_1L"]].join("")',
    '["to" as string, "ken=DEMO_1M"].join(separator)',
    '["pass", "DEMO_1N"].join("word=")',
    '["api", "key=DEMO_1O"].join("_")',
    '["pass", "wo", "rd=DEMO_1P"].join(``)',
    '"pass" + ["wo", "rd=DEMO_1Q"].join("")',
    '["pa\\x73s", "word=DEMO_1R"].join("")',
    '["pass", ...extra, "word=DEMO_1X"].join("")',
    '["token", "DEMO_1Y"].join(flag ? "=" : ":")',
    '["pass", "word=DEMO_1Z"]["join" as const]("")',
  ])('rejects a split assignment in %s', (expression) => {
    const source = `const dsn = ${expression};`;
    expect(() => findLiteralSpans(source)).toThrow(UnsupportedCodeError);
    expect(() => verifyMask(source, [])).toThrow(UnsupportedCodeError);
  });

  it('refuses ambiguous joins and follows a credential through repeated separators', () => {
    for (const source of [
      'const dsn = ["pwd=", "DEMO_1S"].reverse().join("");',
      'const dsn = ["token=", "DEMO_1T"].join(separator);',
    ]) {
      expect(() => findLiteralSpans(source)).toThrow(UnsupportedCodeError);
      expect(() => verifyMask(source, [])).toThrow(UnsupportedCodeError);
    }
    const source = 'const s = ["pwd=", "DEMO_1U", "DEMO_1V"].join("DEMO_1W");';
    expect(verifyMask(source, findLiteralSpans(source))).not.toContain('DEMO_');
  });

  it.each([
    'const check = (s: string) => /^password=DEMO_2B$/.test(s);',
    'const patterns = [/^api_key: DEMO_2C/i, /abc/];',
    'const check = /pwd=xy/;',
    'const s = ["token=", /xy/].join("");',
  ])('refuses an uneditable regex assignment: %s', (source) => {
    expect(() => verifyMask(source, [])).toThrow(UnsupportedCodeError);
    expect(() => findLiteralSpans(source)).toThrow(UnsupportedCodeError);
  });

  it.each([
    'const password = `${12}${34}`;',
    'const secret = `${1}${2}${3}${4}`;',
    'const token = [12, 34n].join("");',
    'const password = `${(12 as number)}${String(34)}`;',
    'const password = "".concat(12, 34);',
    'type Password = `${12}${34}`;',
    'function getPassword() { return String(12) + String(34); }',
    'const s = `secret=${wrap(12)}${34}`;',
    'const dsn = "pwd=".concat(12, 34);',
    'const dsn = "api_key=" + 12 + "DEMO_3A";',
    'const dsn = ["token=", 12, 34].join("");',
    'const dsn = ["token=", "DEMO_3B"].join(12);',
  ])('blocks numeric data fragments even with no release spans: %s', (source) => {
    expect(() => verifyMask(source, [])).toThrow(UnsupportedCodeError);
    expect(() => findLiteralSpans(source)).toThrow(UnsupportedCodeError);
  });

  it('keeps harmless lookups, sizes, sentinels and unrelated numeric text', () => {
    const source = [
      'const label = `${12}${34}`; const check = /^password$/i;',
      'const password = `${cfg[12]}${cfg[`slot-${34}`]}`;',
      'const name = ["first", "last"].join(separator);',
      'const key = ["pass", "word=label"].join("-");',
      'const token = 0; const secret = Buffer.alloc(1024);',
    ].join('\n');
    expect(findLiteralSpans(source)).toEqual([]);
    expect(verifyMask(source, [])).toBe(source);
  });

  it('does not mistake authentication syntax in a getter for interpolated regex data', () => {
    const source = 'class C { get token() { return `${h.replace(/^Bearer\\s+/i, "")}`; } }';
    expect(verifyMask(source, findLiteralSpans(source))).toBe(source);
  });

  it('protects the entire in key, but not the tested object or fallback data', () => {
    const source = [
      'const cfg = { slot: 1 };',
      'class C { get token() { return `slot` in cfg ? cfg[`slot`] : undefined; } }',
      'const secret = ("pre" + `key-${pick("part")}`) in { x: "DEMO_4A" } ? cfg["key"] : "DEMO_4B";',
    ].join('\n');
    const spans = findLiteralSpans(source);
    expect(spans.map((s) => points(source, s))).toEqual(['DEMO_4A', 'DEMO_4B']);
    expect(verifyMask(source, spans)).toContain('`slot` in cfg ? cfg[`slot`] : undefined');
    for (const key of ['slot', 'pre', 'key-', 'part']) {
      const start = source.indexOf(key, source.indexOf('return'));
      expect(() => verifyMask(source, [[start, start + key.length]])).toThrow(UnsupportedCodeError);
    }
  });

  it('does not discard an independent credential finding in an in key', () => {
    for (const source of [
      'const ok = "pwd=DEMO_4C" in cfg;',
      'const ok = makeToken("DEMO_4D") in cfg;',
      'const ok = ["secret=", "DEMO_4E"].join("") in cfg;',
    ])
      expect(() => verifyMask(source, findLiteralSpans(source))).toThrow(UnsupportedCodeError);
  });
});

describe('mask review regressions', () => {
  function blocked(source: string) {
    expect(() => reparses(source)).not.toThrow();
    expect(() => findLiteralSpans(source)).toThrow(UnsupportedCodeError);
    expect(() => verifyMask(source, [])).toThrow(UnsupportedCodeError);
  }

  function masksOnly(source: string, ...values: string[]) {
    const spans = findLiteralSpans(source);
    expect(spans.map((s) => points(source, s))).toEqual(values);
    const masked = verifyMask(source, spans);
    expect(masked.replace(/\[\[PRIVATE_0+\]\]/g, 'X')).toBe(
      values.reduce((text, value) => text.replace(value, 'X'), source),
    );
  }

  it.each([
    'const Buffer = { alloc: String }; const password = Buffer.alloc(1234);',
    'function f(Buffer: any) { return { token: Buffer.allocUnsafe(1234) }; }',
    'const f = ({ Buffer }: any) => setPassword(Buffer.allocUnsafeSlow(1234));',
    'import { Other as Buffer } from "pkg"; const token = Buffer.alloc(1234);',
    'function f() { const token = Buffer.alloc(1234); if (ok) { var Buffer = obj; } }',
    'Buffer.alloc = String; const password = Buffer.alloc(1234);',
    'globalThis.Buffer = { alloc: String }; const password = Buffer.alloc(1234);',
    'Object.assign(Buffer, { alloc: String }); const password = Buffer.alloc(1234);',
  ])('1: refuses a shadowed or replaced allocator (%#)', blocked);

  it('1: keeps genuine allocator sizes outside a shadowing scope', () => {
    masksOnly('function f(Buffer: any) { return Buffer; } const token = Buffer.alloc(1000);');
    masksOnly('import { Buffer } from "node:buffer"; const token = Buffer.allocUnsafe(1024);');
    masksOnly('const cfg = { Buffer: null }; const token = Buffer.allocUnsafeSlow(1234);');
    masksOnly('type Buffer = Uint8Array; const token = Buffer.alloc(1024);');
    masksOnly('const { Buffer: item } = cfg; const token = Buffer.alloc(1024);');
  });

  it('2: rejects numbers passed to asserted secret callees', () => {
    blocked('setPassword!(1234);');
    blocked('(obj["setToken"] as Setter)?.(1234);');
    blocked('new (Secret satisfies Factory)(1234);');
    blocked('(setPassword<number>)(1234);');
  });

  it('2: masks asserted calls without masking their syntax or ordinary siblings', () => {
    masksOnly('setPassword!("DEMO_1A"); (<Setter>obj.setToken)!("DEMO_1B"); show!("ok");',
      'DEMO_1A', 'DEMO_1B');
  });

  it.each([
    'const password = String.fromCharCode(49,50,51,52);',
    'setPassword(String["fromCodePoint"]?.(...[49, 50, 51, 52]));',
    'const token = Buffer.from([49, 50, 51, 52]);',
    'const token = encode(12, 34);',
    'setPassword!(12, 34);',
  ])('3: rejects short numeric data assembled by a call (%#)', blocked);

  it('3: keeps isolated sentinels, sizes and unrelated character conversions', () => {
    masksOnly('const s = String.fromCharCode(49,50,51,52); const token = read(0);');
    masksOnly('const token = Buffer.alloc(1024, 0); getPassword(5);');
  });

  it.each([
    'const s = `😀 Bearer ${String(1234)}`;',
    'const s = `Bearer ${ String(1234) }`;',
    'const s = `Bearer ${x}${12}${34}`;',
    'const s = `Bearer ${wrap("DEMO_1C", /xy/)}`;',
    'const s = "Bearer " + String(1234);',
    'const s = "Bearer "+1234;',
  ])('4: never clips away uneditable data at a literal boundary (%#)', (source) => {
    const match = /Bearer\s+(\S+)/.exec(source)!;
    const start = cp(source, source.indexOf(match[1], match.index));
    expect(() => clipToLiterals(source, [[start, start + Array.from(match[1]).length]]))
      .toThrow(UnsupportedCodeError);
  });

  it('4: keeps data in a substitution even if the rule ends before it', () => {
    const source = 'const s = `Bearer ${ wrap("DEMO_1D") }`; next(1234);';
    const start = source.indexOf('${');
    const spans = clipToLiterals(source, [[start, start + 2]]);
    expect(spans.map((s) => points(source, s))).toEqual(['DEMO_1D']);
    expect(verifyMask(source, spans)).toContain('`; next(1234);');
  });

  it('4: rejects other boundary hits and keeps unrelated template text outside a bearer match', () => {
    const source = 'const s = `Bearer DEMO_1A status=${200}`;';
    const start = source.indexOf('DEMO_1A');
    expect(clipToLiterals(source, [[start, start + 7]])).toEqual([[start, start + 7]]);
    const close = source.indexOf('${');
    expect(() => clipToLiterals(source, [[close, close + 2]])).toThrow(UnsupportedCodeError);
  });

  it('5: handles inline concat spreads and nested asserted arrays in output order', () => {
    masksOnly('const s = "".concat(...["pwd=", "DEMO_1A"]);', 'DEMO_1A');
    masksOnly('const s = "".concat(...(["ok", ...["token:", wrap("DEMO_2A")]] as const), `DEMO_2B`);',
      'DEMO_2A', 'DEMO_2B');
    masksOnly('const s = "".concat(...["label=", "plain"], ...extra);');
  });

  it('5: fails closed for split keys, numeric fragments and ambiguous credential spreads', () => {
    blocked('const s = "".concat(...["pw", "d=", "DEMO_2C"]);');
    blocked('const s = "".concat(...["pwd=", 12, 34]);');
    blocked('const s = "".concat(...["pwd=", ...rest]);');
    blocked('const s = "".concat(..."pw", ..."d=", "DEMO_2D");');
  });

  it.each([
    'const password = /১২৩৪/u.source;',
    'const secret = /𝟙𝟚𝟛𝟜/u;',
    'const token = /এখানে/u;',
    'const s = "pwd=" + /১২/u.source;',
  ])('6: rejects Unicode literal data in a regex (%#)', blocked);

  it('6: does not treat a Unicode range or character class as a credential', () => {
    masksOnly('const token = /[০-৯]\\d+/u; const secret = /\\p{L}+/u;');
  });

  it('7: protects file and function directive assignments while keeping real directives', () => {
    const source = '"pwd=DEMO_1A"; "use strict"; function f() { \'😀 token: DEMO_3A\'; next(); }';
    masksOnly(source, 'DEMO_1A', 'DEMO_3A');
    expect(literalView(source)).toContain('pwd=DEMO_1A');
    const start = source.indexOf('use strict');
    expect(() => verifyMask(source, [[start, start + 3]])).toThrow(UnsupportedCodeError);
  });

  it('7: checks decoded assignments in directive prologues too', () => {
    blocked('"pw\\x64=DEMO_3B";');
  });

  it('10: protects only the Object.hasOwn key, including nested key expressions', () => {
    masksOnly('const token = Object.hasOwn(cfg, "slot") ? cfg["slot"] : undefined;');
    masksOnly('const token = (Object as any).hasOwn(cfg, "slot") ? cfg["slot"] : undefined;');
    const source = 'const secret = Object["hasOwn"]?.({ x: "DEMO_4A" }, `slot-${pick("part")}`) ? cfg[key] : "DEMO_4B";';
    masksOnly(source, 'DEMO_4A', 'DEMO_4B');
    const start = source.indexOf('part');
    expect(() => verifyMask(source, [[start, start + 4]])).toThrow(UnsupportedCodeError);
  });

  it('10: never exempts other receivers, shadowed methods, spreads or independent hits', () => {
    masksOnly('const token = other.hasOwn(cfg, "DEMO_4C");', 'DEMO_4C');
    masksOnly('function f(Object: any) { const token = Object.hasOwn(cfg, "DEMO_4D"); }', 'DEMO_4D');
    masksOnly('Object.hasOwn = fn; const token = Object.hasOwn(cfg, "DEMO_4I");', 'DEMO_4I');
    masksOnly('const token = Object.hasOwn(...args, "DEMO_4E");', 'DEMO_4E');
    masksOnly('const token = Object.hasOwn(cfg, ...["DEMO_4F"]);', 'DEMO_4F');
    for (const source of [
      'const ok = Object.hasOwn(cfg, "pwd=DEMO_4G");',
      'const ok = Object.hasOwn(cfg, makeToken("DEMO_4H"));',
    ])
      expect(() => verifyMask(source, findLiteralSpans(source))).toThrow(UnsupportedCodeError);
  });
});

describe('verifyMask', () => {
  const source = 'const password = getPassword(); next();\nconst s = "a😀b";';
  const span = (part: string): [number, number] => {
    const start = cp(source, source.indexOf(part));
    return [start, start + Array.from(part).length];
  };

  it('blocks a span that crosses statements, syntax or an identifier', () => {
    for (const part of ['getPassword(); next();', 'password', 'next'])
      expect(() => verifyMask(source, [span(part)])).toThrow(
        UnsupportedCodeError,
      );
  });

  it('blocks empty, reversed and out-of-range spans', () => {
    expect(() => verifyMask(source, [[0, 9999]])).toThrow(UnsupportedCodeError);
    expect(() => verifyMask(source, [[5, 5]])).toThrow(UnsupportedCodeError);
    expect(() => verifyMask(source, [[9, 3]])).toThrow(UnsupportedCodeError);
  });

  it('accepts literal-interior spans from other detectors', () => {
    const masked = verifyMask(source, [span('a😀b')]);
    expect(masked).toMatch(/const s = "\[\[PRIVATE_0+\]\]";$/);
  });

  it('blocks a span covering a quote, which would change the expression', () => {
    const start = span('"a')[0];
    expect(() => verifyMask(source, [[start, start + 2]])).toThrow(
      UnsupportedCodeError,
    );
  });
});
