// Run against a disposable local PostgreSQL database after npm run build.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { DataSource } from 'typeorm';
const url = new URL(process.env.MEMBER1_TEST_DATABASE_URL);
assert.equal(url.hostname, '127.0.0.1');
assert.match(url.pathname, /^\/m1_endpoint_tests(_[0-9]+)?$/);
assert.equal(url.search, '');
Object.assign(process.env, {
  NODE_ENV: 'production',
  DATABASE_URL: url.href,
  JWT_SECRET: randomBytes(32).toString('hex'),
  TYPEORM_MIGRATIONS_RUN: 'true',
});
const { AppModule } = await import('../dist/app.module.js');
const { EmailService } = await import('../dist/email/email.service.js');
const mail = new Map();
async function start() {
  const app = await NestFactory.create(AppModule, {
    logger: ['error'],
    abortOnError: false,
  });
  // Capture only at the Gmail API boundary so headers and transport encoding run.
  app.get(EmailService).gmail.users.messages.send = async ({ requestBody }) => {
    const raw = Buffer.from(requestBody.raw, 'base64url').toString('utf8');
    const [headers, body] = raw.split('\r\n\r\n');
    const recipient = headers.match(/^To: (.+)$/m)?.[1];
    assert.match(recipient, /@example\.test$/);
    assert.match(headers, /Content-Type: text\/plain/);
    if (/Subject: (Reset your password|Verify your email)/.test(headers)) {
      const token = body.split(' ').at(-1);
      assert.match(token, /^[0-9a-f]{64}$/);
      mail.set(recipient, token);
    }
    return { data: { id: 'local' } };
  };
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );
  return app;
}
let app = await start();
let db = app.get(DataSource);
let count = 0;
try {
  await app.listen(0, '127.0.0.1');
  const { createOpenApi } = await import('../dist/common/openapi.js');
  const spec = createOpenApi(app);
  for (const route of [
    'register',
    'login',
    'forgot-password',
    'reset-password',
    'resend-verification',
    'verify-email',
    'refresh',
  ])
    assert.deepEqual(spec.paths['/api/v1/auth/' + route].post.security, []);
  assert.ok(spec.paths['/api/v1/auth/sessions/{sessionId}'].delete.summary);
  assert.ok(
    spec.paths['/api/v1/workspaces/{workspaceId}/invitations'].post.summary,
  );
  let base = (await app.getUrl()) + '/api/v1';
  async function call(method, path, token, body, expected) {
    const res = await fetch(base + path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body: body && JSON.stringify(body),
    });
    count++;
    const text = await res.text();
    if (expected ? res.status !== expected : !res.ok)
      throw Error(
        method +
          ' ' +
          path +
          ' returned ' +
          res.status +
          ' expected ' +
          (expected ?? 'success'),
      );
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  const post = (...args) => call('POST', ...args),
    get = (...args) => call('GET', ...args),
    del = (...args) => call('DELETE', ...args),
    patch = (...args) => call('PATCH', ...args);
  const password = 'Test-only-' + randomBytes(10).toString('hex');
  async function account() {
    const username = 'test' + randomBytes(6).toString('hex'),
      email = username + '@example.test';
    const dto = { username, email, displayName: 'Test user', password };
    await post('/auth/register', null, { ...dto, role: 'OWNER' }, 400);
    const { user } = await post('/auth/register', null, dto);
    const token = mail.get(email);
    assert.ok(token);
    await post('/auth/resend-verification', null, { email }, 202);
    await post('/auth/verify-email', null, { token });
    await post('/auth/verify-email', null, { token }, 401);
    const login = () => post('/auth/login', null, { userId: email, password });
    return { ...user, ...(await login()), login };
  }
  const a = await account(),
    b = await account(),
    t = a.accessToken,
    u = b.accessToken;
  assert.equal((await get('/users/me', t)).accountStatus, 'ACTIVE');
  await patch('/users/me', t, { displayName: 'Updated name' });
  await get('/user/me', t);
  await patch('/users/me', t, { email: b.email }, 409);
  await post('/auth/forgot-password', null, { email: a.email }, 202);
  const expired = mail.get(a.email);
  await db.query(
    `UPDATE account_tokens SET "expiresAt"=now()-interval '1 minute' WHERE "userId"=$1`,
    [a.id],
  );
  await post(
    '/auth/reset-password',
    null,
    { token: expired, newPassword: password },
    401,
  );
  await get('/users/me', a.refreshToken, null, 401);
  const second = await a.login();
  const race = await Promise.allSettled(
    [1, 2].map(() =>
      post('/auth/refresh', null, { refreshToken: second.refreshToken }),
    ),
  );
  assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1);
  assert.match(
    race.find((r) => r.status === 'rejected').reason.message,
    /returned 401/,
  );
  const sessions = await get('/auth/sessions', t);
  assert.equal(sessions.length, 2);
  const sid = sessions.find((s) => !s.current).id;
  await del('/auth/sessions/' + sid, u, null, 404);
  await del('/auth/sessions/' + sid, t);
  await get('/users/me', second.accessToken, null, 401);
  const w = await post('/workspaces', t, { name: 'Private' });
  // Exercise the actual web client against this local Nest application.
  const { apiClient: client, tokenStorage } =
    await import('../../frontend/src/lib/api.ts');
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (path, options) => {
    assert.match(path, /^\/api\/v1\//);
    return originalFetch(new URL(path, base), options);
  };
  try {
    tokenStorage.setTokens(t, a.refreshToken);
    assert.equal((await client.auth.me()).id, a.id);
    assert.equal((await client.auth.sessions()).length, 1);
    assert.equal((await client.members.list(w.id))[0].role, 'OWNER');
    assert.deepEqual(await client.devices.list(w.id), []);
    assert.deepEqual(await client.invitations.list(w.id), []);
    await client.integrations.list(w.id);
    await client.events.list(w.id);
    await client.policies.list(w.id);
    await client.dashboard.overview(w.id);
    await client.alerts.list(w.id);
    console.log('Frontend client and shared workspace modules passed');
  } finally {
    globalThis.fetch = originalFetch;
    tokenStorage.clear();
  }
  const path = '/workspaces/' + w.id,
    m = path + '/members',
    d = path + '/devices';
  await get('/workspaces', t);
  await get('/users/me/workspaces', t);
  await get(path, t);
  await patch(path, t, { name: 'Updated workspace' });
  await get(path, u, null, 404);
  await del('/users/me', t, null, 409);
  await post(m, t, { userId: b.id, role: 'VIEWER' });
  await post(m, t, { userId: b.id, role: 'MEMBER' }, 409);
  await get(m, t);
  await get(m, u, null, 403);
  await get(d, u, null, 403);
  await patch(m + '/' + b.id, t, { role: 'MEMBER' });
  await get(d, u);
  await get(m, u, null, 403);
  await patch(m + '/' + b.id, t, { role: 'ADMIN' });
  await get(m, u);
  await del(m + '/' + a.id, u, null, 403);
  await patch(m + '/' + a.id, u, { role: 'VIEWER' }, 403);
  await patch(m + '/' + b.id, u, { role: 'OWNER' }, 400);
  const { device } = await post(d + '/enroll', t, {
    deviceName: 'test',
    platform: 'linux',
    osVersion: '1',
    hostName: 'localhost',
  });
  const dp = d + '/' + device.id;
  await get(dp, t);
  await get(dp + '/status', t);
  await get(dp + '/installations', t);
  await patch(dp, t, { deviceName: 'test2' });
  await patch(dp, t, { deviceStatus: 'ACTIVE' }, 400);
  await get(dp + 'junk', t, null, 400);
  const { enrollmentToken } = await post(dp + '/enrollment-code', t);
  const binding = {
    installationId: 'test-' + randomBytes(10).toString('hex'),
    deviceId: device.id,
  };
  const enroll = () =>
    post('/agent/enrollments/complete', null, {
      ...binding,
      enrollmentToken,
      agentVersion: '1',
    });
  const enrolled = await Promise.allSettled([enroll(), enroll()]);
  assert.equal(enrolled.filter((r) => r.status === 'fulfilled').length, 1);
  assert.match(
    enrolled.find((r) => r.status === 'rejected').reason.message,
    /returned 401/,
  );
  const key = enrolled.find((r) => r.status === 'fulfilled').value
    .agentCredential;
  await get('/agent/config', key);
  await post('/agent/heartbeat', key, binding);
  await post('/agent/heartbeat', key, {
    deviceId: String(device.id),
    agentVersion: '1.0',
    status: 'online',
    uptimeSeconds: 15,
    pendingQueueCount: 0,
    observedAt: new Date().toISOString(),
  });
  await post('/agent/diagnostics', key, {
    deviceId: String(device.id),
    reportedAt: new Date().toISOString(),
    diagnostics: { test: 'omit me' },
  });
  await post(
    '/agent/heartbeat',
    key,
    { ...binding, installationId: 'wrong' },
    403,
  );
  await post(
    '/agent/heartbeat',
    key,
    { ...binding, deviceId: device.id + 1 },
    403,
  );
  await post('/agent/diagnostics', key, { ...binding, message: 'synthetic' });
  const rotated = await post('/agent/credentials/rotate', key);
  await get('/agent/config', key, null, 401);
  await get('/agent/config', rotated.agentCredential);
  await post(dp + '/revoke', t);
  await get('/agent/config', rotated.agentCredential, null, 401);
  await del(m + '/' + b.id, t);
  await get(path, u, null, 404);
  const invites = path + '/invitations',
    inbox = '/users/me/invitations';
  await post(invites, u, { email: b.email, role: 'MEMBER' }, 404);
  await post(invites, t, { email: b.email, role: 'OWNER' }, 400);
  const invitation = await post(invites, t, { email: b.email, role: 'VIEWER' });
  assert.equal((await get(invites, t))[0].id, invitation.id);
  await post(invites, t, { email: b.email, role: 'ADMIN' }, 409);
  const accept = inbox + '/' + invitation.id + '/accept';
  await post(accept, t, null, 404);
  await del(invites + '/' + invitation.id, t);
  await post(accept, u, null, 404);
  const secondInvite = await post(invites, t, {
    email: b.email,
    role: 'MEMBER',
  });
  assert.equal((await get(inbox, u))[0].id, secondInvite.id);
  const acceptSecond = inbox + '/' + secondInvite.id + '/accept';
  await post(acceptSecond, u);
  await post(acceptSecond, u, null, 404);
  assert.equal((await get(path, u)).myRole, 'MEMBER');
  await del(path, t);
  await post('/auth/logout', t);
  await app.close();
  app = await start();
  await app.listen(0, '127.0.0.1');
  db = app.get(DataSource);
  base = (await app.getUrl()) + '/api/v1';
  await get('/users/me', t, null, 401);
  await get('/users/me', u);
  await get('/agent/config', rotated.agentCredential, null, 401);
  const audit = await db.query(
    `SELECT metadata FROM "audit-logs" WHERE "workspaceId"=$1 AND action='agent.diagnostics'`,
    [w.id],
  );
  assert.deepEqual(audit, [
    { metadata: { level: 'INFO' } },
    { metadata: { level: 'INFO' } },
  ]);
  await post('/auth/refresh', null, { refreshToken: a.refreshToken }, 401);
  const another = await a.login();
  await post('/auth/logout-all', another.accessToken);
  await get('/users/me', another.accessToken, null, 401);
  await patch('/users/me/password', u, {
    currentPassword: password,
    newPassword: password + 'x',
  });
  await get('/users/me', u, null, 401);
  await post('/auth/forgot-password', null, { email: b.email }, 202);
  const reset = { token: mail.get(b.email), newPassword: password };
  await post('/auth/reset-password', null, reset);
  await post('/auth/reset-password', null, reset, 401);
  const final = await b.login();
  await del('/users/me', final.accessToken);
  await get('/users/me', final.accessToken, null, 401);
  assert.ok(
    (
      await db.query('SELECT id FROM "audit-logs" WHERE "workspaceId"=$1', [
        w.id,
      ])
    ).length >= 8,
  );
  console.log(count + ' Member 1 HTTP checks passed');
} finally {
  await app.close();
}
