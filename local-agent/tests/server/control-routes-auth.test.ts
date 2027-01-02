import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { ConfigService } from '../../src/config/config.service.js';
import { buildServer } from '../../src/server/http-server.js';

const TOKEN = 'synthetic-control-route-token-12345';
const ROUTES = [
  ['GET', '/events'],
  ['GET', '/policies'],
  ['POST', '/policies/sync'],
  ['POST', '/sync'],
  ['POST', '/enroll'],
] as const;

describe('Local control routes require the webhook token', () => {
  let server: FastifyInstance;
  const backend = vi.fn<typeof fetch>();

  beforeEach(async () => {
    backend.mockReset();
    backend.mockImplementation(async () =>
      Response.json({ deviceId: '2', agentCredential: 'synthetic-issued-credential' }, { status: 201 }),
    );
    vi.stubGlobal('fetch', backend);
    server = await buildServer({
      configService: new ConfigService({
        skipDotenv: true,
        env: { NODE_ENV: 'test', LOG_LEVEL: 'silent', LOCAL_WEBHOOK_TOKEN: TOKEN },
      }),
    });
  });

  afterEach(async () => {
    await server.close();
    vi.unstubAllGlobals();
  });

  const send = (method: 'GET' | 'POST', url: string, headers: Record<string, string> = {}) =>
    server.inject({
      method,
      url,
      headers,
      ...(method === 'POST' ? { payload: { enrollmentToken: 'synthetic-attacker-code' } } : {}),
    });

  it.each(ROUTES)('%s %s rejects a missing or wrong token before contacting the backend', async (method, url) => {
    expect((await send(method, url)).statusCode).toBe(401);
    expect((await send(method, url, { 'x-webhook-token': 'wrong-token-wrong-token' })).statusCode).toBe(401);
    expect(backend).not.toHaveBeenCalled();
  });

  it.each(ROUTES)('%s %s accepts the configured token', async (method, url) => {
    expect((await send(method, url, { 'x-webhook-token': TOKEN })).statusCode).toBe(200);
  });

  it('an unauthorized /enroll leaves the device enrollment unchanged', async () => {
    await send('POST', '/enroll');
    expect((await send('GET', '/health')).json().enrollmentState).toBe('UNENROLLED');
    await send('POST', '/enroll', { 'x-webhook-token': TOKEN });
    expect((await send('GET', '/health')).json().enrollmentState).toBe('ENROLLED');
  });

  it('keeps /health open for liveness checks', async () => {
    expect((await send('GET', '/health')).statusCode).toBe(200);
  });
});
