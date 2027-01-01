import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  FrameDecoder,
  MAX_FRAME,
  encodeFrame,
  runWorker,
} from '../../src/privacy/gate-worker.js';
import { PolicyEngineService } from '../../src/policy/policy-engine.service.js';

// Synthetic data only.
const TEXT = 'synthetic contact alice@example.org';
const payload = {
  tool: 'UserPromptSubmit',
  path: '',
  text: TEXT,
  labels: [],
  spans: [],
};
const FAR = Date.now() + 60_000;
const id = (n: number) => n.toString(16).padStart(32, '0');

function blocking() {
  const engine = new PolicyEngineService();
  engine.setPolicies([
    {
      id: 1,
      name: 'Synthetic',
      priority: 1,
      status: 'ACTIVE',
      rules: [
        {
          id: 1,
          ruleType: 'SENSITIVE_DATA',
          condition: { pattern: 'contact' },
          effect: 'BLOCK',
        },
      ],
    },
  ]);
  return engine;
}

function harness(loadEngine: () => Promise<PolicyEngineService>, now = Date.now) {
  const input = new PassThrough();
  const frames: any[] = [];
  const decoder = new FrameDecoder();
  let fatal = 0;
  const waiters: (() => void)[] = [];
  runWorker({
    input,
    write: (buf) => {
      frames.push(...decoder.push(buf));
      waiters.splice(0).forEach((w) => w());
    },
    loadEngine,
    now,
    onFatal: () => {
      fatal += 1;
    },
  });
  const next = (count: number) =>
    new Promise<void>((resolve) => {
      const check = () =>
        frames.length >= count ? resolve() : waiters.push(check);
      check();
    });
  return { input, frames, next, fatal: () => fatal };
}

describe('frame codec', () => {
  it('round-trips frames split across arbitrary chunks', () => {
    const buf = Buffer.concat([encodeFrame({ a: 1 }), encodeFrame({ b: 'é' })]);
    const decoder = new FrameDecoder();
    const out: unknown[] = [];
    for (const byte of buf) out.push(...decoder.push(Buffer.from([byte])));
    expect(out).toEqual([{ a: 1 }, { b: 'é' }]);
  });

  it('rejects oversized length prefixes and malformed JSON', () => {
    const big = Buffer.alloc(4);
    big.writeUInt32BE(MAX_FRAME + 1);
    expect(() => new FrameDecoder().push(big)).toThrow();
    const bad = Buffer.concat([Buffer.from([0, 0, 0, 3]), Buffer.from('{x}')]);
    expect(() => new FrameDecoder().push(bad)).toThrow();
    expect(() => encodeFrame({ s: 'x'.repeat(MAX_FRAME) })).toThrow();
  });
});

describe('persistent policy worker', () => {
  it('reuses the process but fetches and validates policy for every request', async () => {
    const engines: PolicyEngineService[] = [];
    const h = harness(async () => {
      const engine = new PolicyEngineService();
      engines.push(engine);
      return engine;
    });
    h.input.write(encodeFrame({ id: id(1), deadline: FAR, request: payload }));
    await h.next(1);
    h.input.write(encodeFrame({ id: id(2), deadline: FAR, request: payload }));
    await h.next(2);
    expect(h.frames.map((f) => [f.id, f.ok])).toEqual([
      [id(1), true],
      [id(2), true],
    ]);
    expect(h.frames[0].result.spans).toHaveLength(1);
    expect(engines).toHaveLength(2);
    expect(engines[0]).not.toBe(engines[1]);
  });

  it('answers policy unavailability and rejection without leaking payloads, then recovers', async () => {
    const plan = [
      async () => {
        throw new Error(`Policy sync failed ${TEXT}`);
      },
      async () => blocking(),
      async () => new PolicyEngineService(),
    ];
    const h = harness(() => plan.shift()!());
    for (let n = 1; n <= 3; n++) {
      h.input.write(encodeFrame({ id: id(n), deadline: FAR, request: payload }));
      await h.next(n);
    }
    expect(h.frames.map((f) => [f.ok, f.code])).toEqual([
      [false, 'UNAVAILABLE'],
      [false, 'REJECTED'],
      [true, undefined],
    ]);
    expect(JSON.stringify(h.frames.slice(0, 2))).not.toContain('alice');
    expect(h.fatal()).toBe(0);
  });

  it('isolates requests: a rejected request does not change the next result', async () => {
    const plan = [
      async () => new PolicyEngineService(),
      async () => blocking(),
      async () => new PolicyEngineService(),
    ];
    const h = harness(() => plan.shift()!());
    for (let n = 1; n <= 3; n++) {
      h.input.write(encodeFrame({ id: id(n), deadline: FAR, request: payload }));
      await h.next(n);
    }
    expect(h.frames[2].result).toEqual(h.frames[0].result);
  });

  it('refuses expired deadlines before loading policy', async () => {
    let loads = 0;
    const h = harness(async () => {
      loads += 1;
      return new PolicyEngineService();
    });
    h.input.write(
      encodeFrame({ id: id(1), deadline: Date.now() - 1, request: payload }),
    );
    await h.next(1);
    expect(h.frames[0]).toEqual({ id: id(1), ok: false, code: 'DEADLINE' });
    expect(loads).toBe(0);
  });

  it('treats malformed envelopes and a second outstanding request as fatal', async () => {
    for (const envelope of [
      { id: 'short', deadline: FAR, request: payload },
      { id: id(1), deadline: 'soon', request: payload },
      { id: id(1), deadline: FAR, request: payload, extra: true },
      [],
    ]) {
      const h = harness(async () => new PolicyEngineService());
      h.input.write(encodeFrame(envelope));
      await new Promise((r) => setImmediate(r));
      expect(h.fatal()).toBe(1);
      expect(h.frames).toHaveLength(0);
    }
    let release!: () => void;
    const h = harness(
      () =>
        new Promise((resolve) => {
          release = () => resolve(new PolicyEngineService());
        }),
    );
    h.input.write(encodeFrame({ id: id(1), deadline: FAR, request: payload }));
    await new Promise((r) => setImmediate(r));
    h.input.write(encodeFrame({ id: id(2), deadline: FAR, request: payload }));
    await new Promise((r) => setImmediate(r));
    expect(h.fatal()).toBe(1);
    release();
    await new Promise((r) => setImmediate(r));
    expect(h.frames).toHaveLength(0);
  });
});
