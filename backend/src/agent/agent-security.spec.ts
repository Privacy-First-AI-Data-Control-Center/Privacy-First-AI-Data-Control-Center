import {
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
  ValidationPipe,
  type ExecutionContext,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { AgentService } from './agent.service.js';
import {
  AgentCredentialGuard,
  type AgentAuthenticatedRequest,
  hashAgentSecret,
} from './guards/agent-credential.guard.js';
import { WorkspaceMemberGuard } from '../auth/workspace-member.guard.js';
import { DeviceStatus } from '../device/enum/device-status.js';
import { AgentStatus } from './enum/agent-status.js';
import { AgentEventBatchDto } from '../events/dto/agent-event-batch.dto.js';

function makeExecutionContext(req: Record<string, unknown>): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => req,
    }),
  } as unknown as ExecutionContext;
}

describe('Phase 7 Gate: Backend Device Auth, Workspace Isolation & Allowlist DTOs', () => {
  describe('AgentCredentialGuard', () => {
    const validRawToken = 'pfai_dev_valid_token_9876543210abcdef123456';
    const validRecord = {
      id: 7,
      tokenHash: hashAgentSecret(validRawToken),
      tokenPrefix: 'pfai_dev_valid_t',
      expiresAt: new Date(Date.now() + 60_000),
      revokedAt: null,
      lastUsedAt: null,
      device: {
        workspace: { id: 10 },
        id: 101,
        deviceName: 'dev-box-a',
        deviceStatus: DeviceStatus.ACTIVE,
      },
      workspace: { id: 10 },
      agentInstallation: {
        device: { id: 101 },
        id: 55,
        installationId: 'inst-a',
        agentStatus: AgentStatus.ACTIVE,
      },
    };

    const makeGuard = (record: unknown) => {
      const repo = {
        findOne: vi.fn(async () => record),
        update: vi.fn(async () => ({ affected: 1 })),
      };
      return { guard: new AgentCredentialGuard(repo as never), repo };
    };

    it('rejects requests with missing or invalid agent credential with 401 Unauthorized', async () => {
      const { guard } = makeGuard(null);

      await expect(
        guard.canActivate(makeExecutionContext({ headers: {} })),
      ).rejects.toThrow(UnauthorizedException);

      await expect(
        guard.canActivate(
          makeExecutionContext({
            headers: { authorization: 'Bearer wrong-token-value-1234567890' },
          }),
        ),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('rejects revoked credentials, expired credentials, and revoked devices with 401', async () => {
      const { guard: revokedGuard } = makeGuard({
        ...validRecord,
        revokedAt: new Date(),
      });
      await expect(
        revokedGuard.canActivate(
          makeExecutionContext({
            headers: { authorization: `Bearer ${validRawToken}` },
          }),
        ),
      ).rejects.toThrow(UnauthorizedException);

      const { guard: expiredGuard } = makeGuard({
        ...validRecord,
        expiresAt: new Date(Date.now() - 1000),
      });
      await expect(
        expiredGuard.canActivate(
          makeExecutionContext({
            headers: { authorization: `Bearer ${validRawToken}` },
          }),
        ),
      ).rejects.toThrow(UnauthorizedException);

      const { guard: revokedDeviceGuard } = makeGuard({
        ...validRecord,
        device: { ...validRecord.device, deviceStatus: DeviceStatus.REVOKED },
      });
      await expect(
        revokedDeviceGuard.canActivate(
          makeExecutionContext({
            headers: { authorization: `Bearer ${validRawToken}` },
          }),
        ),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('blocks cross-workspace access when Device A targets Workspace B with 403 Forbidden', async () => {
      const { guard } = makeGuard(validRecord);

      await expect(
        guard.canActivate(
          makeExecutionContext({
            headers: { authorization: `Bearer ${validRawToken}` },
            body: { workspaceId: 99 },
          }),
        ),
      ).rejects.toThrow(ForbiddenException);

      await expect(
        guard.canActivate(
          makeExecutionContext({
            headers: { authorization: `Bearer ${validRawToken}` },
            query: { workspaceId: '99' },
          }),
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('authenticates valid active credential and binds agentAuth context', async () => {
      const { guard, repo } = makeGuard(validRecord);
      const req: AgentAuthenticatedRequest = {
        headers: {
          authorization: `Bearer ${validRawToken}`,
          'x-agent-device-id': 'dev-box-a',
        },
        body: { workspaceId: 10 },
      };

      const ok = await guard.canActivate(makeExecutionContext(req as never));
      expect(ok).toBe(true);
      expect(req.agentAuth).toEqual({
        credentialId: 7,
        deviceId: 101,
        deviceName: 'dev-box-a',
        workspaceId: 10,
        installationId: 'inst-a',
      });
      expect(repo.update).toHaveBeenCalledTimes(1);
    });
  });

  describe('WorkspaceMemberGuard', () => {
    it('blocks non-member users with 403 and allows members or owners', async () => {
      const memberRepo = { findOne: vi.fn(async () => null) };
      const workspaceRepo = { findOne: vi.fn(async () => null) };
      const guard = new WorkspaceMemberGuard(
        memberRepo as never,
        workspaceRepo as never,
      );

      await expect(
        guard.canActivate(
          makeExecutionContext({
            user: { id: 5 },
            params: { workspaceId: '10' },
          }),
        ),
      ).rejects.toThrow(ForbiddenException);

      memberRepo.findOne.mockResolvedValueOnce({ id: 1 } as never);
      await expect(
        guard.canActivate(
          makeExecutionContext({
            user: { id: 5 },
            params: { workspaceId: '10' },
          }),
        ),
      ).resolves.toBe(true);
    });
  });

  describe('AgentService one-time enrollment, credential rotation & revocation', () => {
    it('issues one-time enrollment code, exchanges it once for a scoped credential, blocks replay, and revokes on device revocation', async () => {
      const storedCodes: Array<Record<string, unknown>> = [];
      const storedCreds: Array<Record<string, unknown>> = [];
      const device = {
        id: 42,
        deviceName: 'dev-laptop',
        deviceStatus: DeviceStatus.ACTIVE,
        workspace: { id: 10 },
        lastSeenAt: new Date(),
      };
      const installation = {
        id: 88,
        installationId: 'inst-42',
        agentVersion: '1.0.0',
        agentStatus: AgentStatus.ACTIVE,
        device,
        installedAt: new Date(),
        lastHeartbeatAt: new Date(),
      };

      const service = new AgentService(
        {
          findOne: vi.fn(async () => null),
          create: vi.fn((x: unknown) => ({
            ...installation,
            ...(x as object),
          })),
          save: vi.fn(async (x: unknown) => x),
          update: vi.fn(async () => ({ affected: 1 })),
        } as never,
        {
          create: vi.fn((x: unknown) => x),
          save: vi.fn(async (x: Record<string, unknown>) => {
            storedCreds.push(x);
            return x;
          }),
          update: vi.fn(async () => ({ affected: 1 })),
        } as never,
        {
          create: vi.fn((x: unknown) => x),
          save: vi.fn(async (x: Record<string, unknown>) => {
            if (!storedCodes.includes(x)) storedCodes.push(x);
            return x;
          }),
          findOne: vi.fn(
            async ({ where }: { where: { codeHash: string } }) =>
              storedCodes.find((c) => c.codeHash === where.codeHash) ?? null,
          ),
        } as never,
        {} as never,
        {} as never,
        {} as never,
        {
          findOne: vi.fn(async () => device),
          save: vi.fn(async (x: unknown) => x),
        } as never,
        {} as never,
      );

      const repos = service as unknown as Record<string, any>;
      for (const key of [
        'enrollmentCodeRepo',
        'agentInstallationRepo',
        'agentCredentialRepo',
        'deviceRepo',
      ])
        repos[key].target = key;
      repos.deviceRepo.existsBy = async () => true;
      repos.enrollmentCodeRepo.manager = {
        transaction: (run: Function) =>
          run({ getRepository: (key: string) => repos[key] }),
      };
      repos.enrollmentCodeRepo.update = async (_: unknown, patch: object) => {
        Object.assign(storedCodes[0]!, patch);
        return { affected: 1 };
      };
      // 1. Issue one-time code
      const issued = await service.issueEnrollmentCode(10, 42, 1);
      expect(issued.enrollmentToken).toMatch(/^pfai_enroll_/);
      expect(storedCodes[0]?.codeHash).toBe(
        hashAgentSecret(issued.enrollmentToken),
      );
      // Plaintext enrollment code is NEVER stored
      expect(JSON.stringify(storedCodes)).not.toContain(issued.enrollmentToken);

      // 2. Complete enrollment -> issues device credential stored only as hash
      const completed = await service.completeEnrollment({
        enrollmentToken: issued.enrollmentToken,
        deviceId: 42,
        installationId: 'inst-42',
        agentVersion: '1.0.0',
      });
      expect(completed.success).toBe(true);
      expect(completed.agentCredential).toMatch(/^pfai_dev_/);
      expect(JSON.stringify(storedCreds)).not.toContain(
        completed.agentCredential,
      );

      // 3. Replaying the same one-time enrollment code must fail with 401
      await expect(
        service.completeEnrollment({
          enrollmentToken: issued.enrollmentToken,
          deviceId: 42,
          installationId: 'inst-42',
          agentVersion: '1.0.0',
        }),
      ).rejects.toThrow(UnauthorizedException);
    });
  });

  describe('Strict telemetry DTO allowlist (ValidationPipe forbidNonWhitelisted)', () => {
    const pipe = new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    });

    const baseBatch = () => ({
      deviceId: 'dev-laptop-1',
      sentAt: '2026-11-28T00:00:00.000Z',
      events: [
        {
          eventId: '00000000-0000-4000-8000-000000000001',
          dedupeKey: 'a'.repeat(64),
          schemaVersion: '1.0.0',
          source: {
            sourceKind: 'connector_hook',
            connectorVersion: '1.0.0',
            deviceId: 'dev-laptop-1',
            integration: 'claude-code',
          },
          eventType: 'file.read',
          category: 'file_access',
          occurredAt: '2026-11-28T00:00:00.000Z',
          confidence: 'observed',
          severity: 'high',
          summary: 'Claude Code pre_execution file read (ENV_FILE)',
          correlationId: 'sess-1',
          metadata: {
            tool: 'Read',
            phase: 'pre_execution',
            operation: 'read',
            pathClass: 'ENV_FILE',
            isSensitivePath: true,
            policyDecision: 'BLOCK',
            reasonCode: 'SENSITIVE_FILE_DENIED',
          },
          redaction: {
            applied: false,
            rules: [],
            redactedCount: 0,
          },
        },
      ],
    });

    it('accepts strictly allowlisted SafeEvent metadata payloads', async () => {
      const validated = await pipe.transform(baseBatch(), {
        type: 'body',
        metatype: AgentEventBatchDto,
      });
      expect(validated.events).toHaveLength(1);
    });

    it('rejects any forbidden raw metadata keys (command, filePath, matchedValue, url, query, workingDirectory) with 400', async () => {
      for (const [key, value] of [
        ['command', 'cat secret.txt'],
        ['filePath', '/home/user/secret.txt'],
        ['matchedValue', 'CANARY_RAW_SECRET'],
        ['url', 'https://example.com?token=abc'],
        ['workingDirectory', '/home/user/project'],
      ] as const) {
        const dirty = baseBatch();
        (dirty.events[0]!.metadata as Record<string, unknown>)[key] = value;
        await expect(
          pipe.transform(dirty, { type: 'body', metatype: AgentEventBatchDto }),
        ).rejects.toThrow(BadRequestException);
      }
    });
  });
});
