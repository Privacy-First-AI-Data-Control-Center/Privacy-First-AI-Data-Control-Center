import { it, expect, vi } from 'vitest';
import { PairingThrottle } from './pairing.controller.js';
import type { ExecutionContext } from '@nestjs/common';
import type { DataSource } from 'typeorm';
it('separates edge clients only behind an explicitly trusted gateway', async () => {
  const buckets: string[] = [];
  const throttle = new PairingThrottle({
    query: async (_: string, args: string[]) => {
      buckets.push(args[0]);
      return [{ hits: 2 }];
    },
  } as unknown as DataSource);
  async function hit(ip: string) {
    await throttle.canActivate({
      getHandler: () => function start() {},
      switchToHttp: () => ({
        getRequest: () => ({
          socket: { remoteAddress: '127.0.0.1' },
          headers: { 'x-forwarded-for': ip },
          params: {},
        }),
      }),
    } as unknown as ExecutionContext);
  }
  try {
    vi.stubEnv('PFAI_TRUST_EDGE', 'false');
    await hit('192.0.2.1');
    await hit('192.0.2.2');
    expect(buckets[0]).toBe(buckets[1]);
    vi.stubEnv('PFAI_TRUST_EDGE', 'true');
    await hit('192.0.2.1');
    await hit('192.0.2.2');
    expect(buckets[2]).not.toBe(buckets[3]);
    await hit('192.0.2.2, 192.0.2.3');
    expect(buckets[4]).toBe(buckets[0]);
  } finally {
    vi.unstubAllEnvs();
  }
});
