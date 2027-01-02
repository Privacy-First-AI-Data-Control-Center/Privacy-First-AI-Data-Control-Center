// Persistent policy worker: length-prefixed JSON frames over private stdin/stdout pipes.
// Modules and the detector pipeline stay loaded. Authorization does not: every request
// fetches and validates the current managed policy into a fresh engine.
import type { Readable } from 'node:stream';
import { z } from 'zod';
import type { PolicyEngineService } from '../policy/policy-engine.service.js';
import { inspectContent } from './gate.js';

export const MAX_FRAME = 2 * 1024 * 1024;

const envelope = z
  .object({
    id: z.string().regex(/^[0-9a-f]{32}$/),
    deadline: z.number().finite(),
    request: z.unknown(),
  })
  .strict();

export function encodeFrame(value: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  if (body.length > MAX_FRAME) throw new Error('Frame too large');
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length);
  return Buffer.concat([head, body]);
}

export class FrameDecoder {
  private buffer = Buffer.alloc(0);
  private readonly utf8 = new TextDecoder('utf-8', { fatal: true });

  get pending(): number {
    return this.buffer.length;
  }

  /** Returns complete frames. Throws on an oversized prefix or malformed body. */
  push(chunk: Buffer): unknown[] {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const frames: unknown[] = [];
    while (this.buffer.length >= 4) {
      const size = this.buffer.readUInt32BE(0);
      if (size > MAX_FRAME) throw new Error('Frame too large');
      if (this.buffer.length < 4 + size) break;
      const body = this.buffer.subarray(4, 4 + size);
      this.buffer = this.buffer.subarray(4 + size);
      frames.push(JSON.parse(this.utf8.decode(body)));
    }
    return frames;
  }
}

type Reply =
  | { id: string; ok: true; result: ReturnType<typeof inspectContent> }
  | { id: string; ok: false; code: 'UNAVAILABLE' | 'REJECTED' | 'DEADLINE' };

export interface WorkerOptions {
  input: Readable;
  write: (frame: Buffer) => void;
  loadEngine: () => Promise<PolicyEngineService>;
  now?: () => number;
  /** Protocol violation. The caller must discard this process. */
  onFatal: () => void;
}

export function runWorker(options: WorkerOptions): void {
  const { input, write, loadEngine, onFatal } = options;
  const now = options.now ?? Date.now;
  const decoder = new FrameDecoder();
  let busy = false;
  let dead = false;

  const fatal = () => {
    if (dead) return;
    dead = true;
    input.removeListener('data', onData);
    onFatal();
  };

  // Error replies carry only a fixed code, never payload text or exception messages.
  async function answer(id: string, deadline: number, request: unknown): Promise<Reply> {
    if (now() >= deadline) return { id, ok: false, code: 'DEADLINE' };
    let engine: PolicyEngineService;
    try {
      engine = await loadEngine();
    } catch {
      return { id, ok: false, code: 'UNAVAILABLE' };
    }
    if (now() >= deadline) return { id, ok: false, code: 'DEADLINE' };
    try {
      return { id, ok: true, result: inspectContent(request, engine) };
    } catch {
      return { id, ok: false, code: 'REJECTED' };
    }
  }

  function onData(chunk: Buffer) {
    // One outstanding request: any byte before the reply is a violation.
    if (busy) return fatal();
    let frames: unknown[];
    try {
      frames = decoder.push(chunk);
    } catch {
      return fatal();
    }
    if (frames.length === 0) return;
    if (frames.length > 1 || decoder.pending) return fatal();
    const parsed = envelope.safeParse(frames[0]);
    if (!parsed.success) return fatal();
    busy = true;
    const { id, deadline, request } = parsed.data;
    void answer(id, deadline, request).then((reply) => {
      if (dead) return;
      let frame: Buffer;
      try {
        frame = encodeFrame(reply);
      } catch {
        return fatal();
      }
      busy = false;
      write(frame);
    });
  }

  input.on('data', onData);
}
