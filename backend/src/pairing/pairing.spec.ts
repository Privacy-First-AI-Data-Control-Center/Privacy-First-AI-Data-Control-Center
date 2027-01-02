/// <reference types="vite/client" />
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { DataSource, getMetadataArgsStorage } from 'typeorm';
import { hashAgentSecret } from '../agent/guards/agent-credential.guard.js';
import { Users } from '../user/entity/users.js';
import { Workspaces } from '../workspace/entity/workspaces.js';
import { Role } from '../user/enum/role.js';

const socket = process.env.PAIRING_TEST_SOCKET;
const proof = 'a'.repeat(64);
const fixture = () => ({
  proofHash: hashAgentSecret(proof),
  installationId: randomUUID(),
  platform: 'linux' as const,
  deviceName: 'Lab PC',
  agentVersion: '1.0.0',
});
// Opt in only on a disposable, local PostgreSQL Unix socket. Never use the app database.
describe.skipIf(!socket)('pairing on PostgreSQL', () => {
  let db: DataSource,
    admin: DataSource,
    service: import('./pairing.service.js').PairingService;
  let owner: number, workspace: number;
  const database = 'pair_' + randomUUID().replaceAll('-', '');
  beforeAll(async () => {
    if (!socket?.startsWith('/')) throw Error('Unix socket required');
    const options = {
      type: 'postgres' as const,
      host: socket,
      port: 5432,
      username: 'postgres',
    };
    admin = await new DataSource({
      ...options,
      database: 'postgres',
    }).initialize();
    await admin.query(`CREATE DATABASE ${database}`);
    await Promise.all(
      Object.values(
        import.meta.glob([
          '../*/entity/*.ts',
          '../*/entities/*.entity.ts',
          './*.entity.ts',
        ]),
      ).map((load) => load()),
    );
    const entities = getMetadataArgsStorage()
      .tables.map((t) => t.target)
      .filter((t) => typeof t === 'function');
    db = await new DataSource({
      ...options,
      database,
      entities,
      synchronize: true,
    }).initialize();
    owner = (
      await db.manager.save(Users, {
        username: 'owner',
        email: 'owner@example.invalid',
        passwordHash: 'fixture',
        displayName: 'Owner',
        role: Role.MEMBER,
      })
    ).id;
    workspace = (
      await db.manager.save(Workspaces, {
        name: 'Lab',
        ownerUser: { id: owner },
      })
    ).id;
    const { PairingService } = await import('./pairing.service.js');
    service = new PairingService(db);
  }, 15000);
  afterAll(async () => {
    if (db?.isInitialized) await db.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
      await admin.destroy();
    }
  });
  it('starts an opaque session; inspection is not enrollment', async () => {
    const input = fixture();
    const session = await service.start(input);
    expect(session.reference).toMatch(/^[a-f0-9]{64}$/);
    expect(await service.inspect(session.reference, owner)).toEqual({
      deviceName: 'Lab PC',
      platform: 'linux',
      phrase: session.phrase,
      expiresAt: session.expiresAt,
      status: 'pending',
    });
    const rows = await db.query('SELECT * FROM pairing_sessions');
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(session.reference);
    expect(JSON.stringify(rows)).not.toContain(proof);
    expect(await db.query('SELECT id FROM devices')).toHaveLength(0);
  });
  it('requires workspace authority and exact phrase; denial is final and audited', async () => {
    const { reference, phrase } = await service.start(fixture());
    const decision = { phrase, approve: false };
    await expect(
      service.decide(reference, workspace + 1, owner, decision),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      service.decide(reference, workspace, owner, {
        ...decision,
        phrase: 'wrong',
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(await service.decide(reference, workspace, owner, decision)).toEqual(
      { status: 'denied' },
    );
    await expect(
      service.decide(reference, workspace, owner, { phrase, approve: true }),
    ).rejects.toMatchObject({ status: 409 });
    expect(await db.query(`SELECT action FROM "audit-logs"`)).toEqual([
      { action: 'pairing.denied' },
    ]);
  });
  async function approve(
    input = fixture(),
    workspaceId = workspace,
    userId = owner,
  ) {
    const { reference, phrase } = await service.start(input);
    await service.decide(reference, workspaceId, userId, {
      phrase,
      approve: true,
    });
    return { reference, proof };
  }
  it('only the initiating proof can redeem; concurrent calls issue one credential', async () => {
    const input = fixture();
    const { reference, phrase } = await service.start(input);
    const request = { reference, proof };
    expect(await service.redeem(request)).toEqual({ status: 'pending' });
    await service.decide(reference, workspace, owner, {
      phrase,
      approve: true,
    });
    await expect(
      service.redeem({ reference, proof: 'b'.repeat(64) }),
    ).rejects.toMatchObject({ status: 403 });
    const results = await Promise.allSettled([
      service.redeem(request),
      service.redeem(request),
    ]);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    const result = results.find((r) => r.status === 'fulfilled')?.value;
    expect(result?.status).toBe('approved');
    if (!result?.agentCredential) throw Error('missing credential');
    expect(result).toMatchObject({
      workspaceId: workspace,
      installationId: input.installationId,
      deviceId: expect.any(String),
    });
    expect(await db.query('SELECT "tokenHash" FROM agent_credentials')).toEqual(
      [{ tokenHash: hashAgentSecret(result.agentCredential) }],
    );
    expect(await db.query('SELECT id FROM devices')).toHaveLength(1);
    const audit = await db.query(
      `SELECT * FROM "audit-logs" WHERE action='pairing.redeemed'`,
    );
    expect(audit).toHaveLength(1);
    for (const value of [result.agentCredential, proof, reference, phrase])
      expect(JSON.stringify(audit)).not.toContain(value);
    await expect(service.redeem(request)).rejects.toMatchObject({
      status: 409,
    });
  });
  it('reconnect rotates in place, rejects overlapping sessions, workspace changes and revocation', async () => {
    const input = fixture();
    const a = await approve(input),
      b = await approve(input);
    const attempts = await Promise.allSettled([
      service.redeem(a),
      service.redeem(b),
    ]);
    expect(attempts.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(attempts.find((x) => x.status === 'rejected')?.reason.status).toBe(
      409,
    );
    const first = attempts.find((x) => x.status === 'fulfilled')?.value;
    if (!first?.deviceId) throw Error('missing device');
    const next = await service.redeem(await approve(input));
    expect(next).toMatchObject({ deviceId: first.deviceId });
    expect(
      await db.query(
        'SELECT id FROM agent_credentials WHERE "deviceId"=$1 AND "revokedAt" IS NULL',
        [first.deviceId],
      ),
    ).toHaveLength(1);
    const other = await db.manager.save(Workspaces, {
      name: 'Other',
      ownerUser: { id: owner },
    });
    await expect(
      service.redeem(await approve(input, other.id)),
    ).rejects.toMatchObject({ status: 409 });
    await db.query(`UPDATE devices SET "deviceStatus"='REVOKED' WHERE id=$1`, [
      first.deviceId,
    ]);
    await expect(service.redeem(await approve(input))).rejects.toMatchObject({
      status: 409,
    });
  });
  it('rechecks admin membership before issuing a credential', async () => {
    const user = await db.manager.save(Users, {
      username: 'admin',
      email: 'admin@example.invalid',
      passwordHash: 'fixture',
      displayName: 'Admin',
      role: Role.OWNER,
    });
    await db.query(
      `INSERT INTO workspace_members ("workspaceId","userId",role) VALUES ($1,$2,'ADMIN')`,
      [workspace, user.id],
    );
    const request = await approve(fixture(), workspace, user.id);
    await db.query(
      `UPDATE workspace_members SET role='VIEWER' WHERE "userId"=$1`,
      [user.id],
    );
    await expect(service.redeem(request)).rejects.toMatchObject({
      status: 403,
    });
    await expect(approve(fixture(), workspace, user.id)).rejects.toMatchObject({
      status: 403,
    });
  });
  it('denial and expiry cannot yield credentials', async () => {
    const { reference, phrase } = await service.start(fixture());
    await service.decide(reference, workspace, owner, {
      phrase,
      approve: false,
    });
    expect(await service.redeem({ reference, proof })).toEqual({
      status: 'denied',
    });
    const request = await approve();
    await db.query(
      `UPDATE pairing_sessions SET "expiresAt"=now() WHERE "referenceHash"=$1`,
      [hashAgentSecret(request.reference)],
    );
    expect(await service.redeem(request)).toEqual({ status: 'expired' });
  });
  it('handles HTTP validation, JWT boundaries, no-store responses and request throttling', async () => {
    const { Test } = await import('@nestjs/testing');
    const { TypeOrmModule } = await import('@nestjs/typeorm');
    const { default: request } = await import('supertest');
    const { JwtGuard } = await import('../auth/jwtGuard.guard.js');
    const { PairingModule } = await import('./pairing.module.js');
    const module = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRootAsync({
          useFactory: () => ({ ...db.options, synchronize: false }),
        }),
        PairingModule,
      ],
    })
      .overrideGuard(JwtGuard)
      .useValue({
        canActivate(ctx: import('@nestjs/common').ExecutionContext) {
          const req = ctx.switchToHttp().getRequest();
          req.user = { id: owner };
          return req.headers.authorization === 'Bearer synthetic';
        },
      })
      .compile();
    const app = module.createNestApplication();
    await app.listen(0, '127.0.0.1');
    try {
      const client = request(app.getHttpServer());
      const start = () => client.post('/pairing/start');
      await start()
        .send({ ...fixture(), extra: 'path' })
        .expect(400);
      const res = await start()
        .send(fixture())
        .expect(201)
        .expect('Cache-Control', 'no-store');
      const { reference, phrase } = res.body;
      await client.get(`/pairing/${reference}`).expect(403);
      await client
        .get(`/pairing/${reference}`)
        .set('Authorization', 'Bearer synthetic')
        .expect(200);
      const decide = () =>
        client.post(`/workspaces/${workspace}/pairing/${reference}/decision`);
      await decide().send({ phrase, approve: true }).expect(403);
      await decide()
        .set('Authorization', 'Bearer synthetic')
        .send({ phrase, approve: 'false' })
        .expect(400);
      await decide()
        .set('Authorization', 'Bearer synthetic')
        .send({ phrase, approve: true })
        .expect(201);
      await client
        .post('/pairing/redeem')
        .send({ reference, proof })
        .expect(201)
        .expect('Cache-Control', 'no-store');
      const burst = await Promise.all(
        Array.from({ length: 9 }, () => start().send(fixture())),
      );
      expect(burst.some((r) => r.status === 429)).toBe(true);
    } finally {
      await app.close();
    }
  }, 15000);
  it('reversible migration supports the same pairing flow', async () => {
    const { Pairing1900000000001 } =
      await import('../database/migrations/1900000000001-Pairing.js');
    const migration = new Pairing1900000000001();
    const runner = db.createQueryRunner();
    try {
      await migration.down(runner);
      await migration.up(runner);
      expect((await service.redeem(await approve())).status).toBe('approved');
    } finally {
      await runner.release();
    }
  });
  it('rolls back issuance and permits retry when the audit write fails', async () => {
    const input = fixture();
    const request = await approve(input);
    await db.query(
      `ALTER TABLE "audit-logs" ADD CONSTRAINT test_audit_failure CHECK(action <> 'pairing.redeemed') NOT VALID`,
    );
    try {
      await expect(service.redeem(request)).rejects.toMatchObject({
        code: '23514',
      });
      expect(
        await db.query(
          'SELECT id FROM agent_installations WHERE "installationId"=$1',
          [input.installationId],
        ),
      ).toHaveLength(0);
    } finally {
      await db.query(
        'ALTER TABLE "audit-logs" DROP CONSTRAINT test_audit_failure',
      );
    }
    expect((await service.redeem(request)).status).toBe('approved');
  });
});
it('accepts only explicit boolean decisions and bounded synthetic device metadata', async () => {
  const { validateSync } = await import('class-validator');
  const { StartPairing, PairingDecision } = await import('./pairing.dto.js');
  const check = (values: object) =>
    validateSync(Object.assign(new StartPairing(), fixture(), values));
  expect(check({})).toHaveLength(0);
  for (const values of [
    { deviceName: 'user@example.invalid' },
    { deviceName: '/home/test' },
    { proofHash: 'invalid' },
    { installationId: 'bad' },
    { platform: 'other' },
  ])
    expect(check(values).length).toBeGreaterThan(0);
  expect(
    validateSync(
      Object.assign(new PairingDecision(), {
        approve: 'false',
        phrase: '1111-2222',
      }),
    ),
  ).toHaveLength(1);
});
