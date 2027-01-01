import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  Injectable,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, LessThan } from 'typeorm';
import { Users } from '../user/entity/users.js';
import { AccountStatus } from '../user/enum/account-status.js';
import { hashAgentSecret as digest } from '../agent/guards/agent-credential.guard.js';
import { PairingSession } from './pairing.entity.js';
import { ConflictException, GoneException } from '@nestjs/common';
import { Workspaces } from '../workspace/entity/workspaces.js';
import { WorkspaceStatus } from '../workspace/enum/workspace-status.js';
import { WorkspaceMembers } from '../workspace-member/entity/workspace-members.js';
import { Role } from '../user/enum/role.js';
import { AuditLogs } from '../audit-logs/entities/audit-logs.entity.js';
import { ActorType } from '../audit-logs/enum/actor-type.js';
import { DeviceStatus } from '../device/enum/device-status.js';
import { Devices } from '../device/entity/devices.js';
import { AgentInstallations } from '../agent/entity/agent-installations.js';
import { AgentCredentials } from '../agent/entity/agent-credentials.entity.js';
import { AgentStatus } from '../agent/enum/agent-status.js';
import type {
  StartPairing,
  PairingDecision,
  RedeemPairing,
} from './pairing.dto.js';

@Injectable()
export class PairingService {
  constructor(@InjectDataSource() private readonly db: DataSource) {}
  async start(input: StartPairing) {
    const reference = randomBytes(32).toString('hex');
    const phrase = randomBytes(4)
      .toString('hex')
      .toUpperCase()
      .replace(/^(.{4})/, '$1-');
    const expiresAt = new Date(Date.now() + 5 * 60_000);
    const repo = this.db.getRepository(PairingSession);
    await repo.delete({ expiresAt: LessThan(new Date(Date.now() - 3600_000)) });
    await repo.insert({
      referenceHash: digest(reference),
      proofHash: input.proofHash.toLowerCase(),
      installationId: input.installationId,
      platform: input.platform,
      deviceName: input.deviceName,
      agentVersion: input.agentVersion,
      phrase,
      expiresAt,
    });
    return { reference, phrase, expiresAt: expiresAt.toISOString() };
  }
  private async checkUser(tx: EntityManager, id: number) {
    // Newly registered accounts start pending verification in the existing login flow.
    if (
      !Number.isSafeInteger(id) ||
      !(await tx.findOne(Users, {
        select: { id: true },
        where: {
          id,
          accountStatus: In([
            AccountStatus.ACTIVE,
            AccountStatus.PENDING_VERIFICATION,
          ]),
        },
        lock: { mode: 'pessimistic_read' },
      }))
    )
      throw new ForbiddenException();
  }
  async inspect(reference: string, userId: number) {
    return this.db.transaction(async (tx) => {
      await this.checkUser(tx, userId);
      const row = await tx.findOneBy(PairingSession, {
        referenceHash: digest(reference),
      });
      if (!row) throw new NotFoundException();
      const { deviceName, platform, phrase, expiresAt, status } = row;
      return {
        deviceName,
        platform,
        phrase,
        expiresAt: expiresAt.toISOString(),
        status: expiresAt.getTime() <= Date.now() ? 'expired' : status,
      };
    });
  }
  private async authorize(
    tx: EntityManager,
    workspaceId: number,
    userId: number,
  ) {
    await this.checkUser(tx, userId);
    if (
      !Number.isSafeInteger(workspaceId) ||
      workspaceId < 1 ||
      workspaceId > 2147483647
    )
      throw new ForbiddenException();
    const workspace = await tx
      .createQueryBuilder(Workspaces, 'w')
      .select('w.ownerUserId', 'owner')
      .where('w.id = :workspaceId AND w.workspaceStatus = :active', {
        workspaceId,
        active: WorkspaceStatus.ACTIVE,
      })
      .setLock('pessimistic_read')
      .getRawOne<{ owner: number }>();
    if (!workspace) throw new ForbiddenException();
    if (workspace.owner === userId) return;
    const member = await tx
      .createQueryBuilder(WorkspaceMembers, 'm')
      .where('m.workspaceId = :workspaceId AND m.userId = :userId', {
        workspaceId,
        userId,
      })
      .setLock('pessimistic_read')
      .getOne();
    if (member?.role !== Role.ADMIN && member?.role !== Role.OWNER)
      throw new ForbiddenException();
  }
  private async lock(tx: EntityManager, reference: string) {
    const row = await tx.findOne(PairingSession, {
      where: { referenceHash: digest(reference) },
      lock: { mode: 'pessimistic_write' },
    });
    if (!row) throw new NotFoundException();
    return row;
  }
  async decide(
    reference: string,
    workspaceId: number,
    userId: number,
    decision: PairingDecision,
  ) {
    return this.db.transaction(async (tx) => {
      const row = await this.lock(tx, reference);
      await this.authorize(tx, workspaceId, userId);
      if (row.expiresAt.getTime() <= Date.now()) throw new GoneException();
      if (row.status !== 'pending')
        throw new ConflictException('Pairing already decided');
      if (row.phrase !== decision.phrase)
        throw new ForbiddenException('Phrase mismatch');
      row.status = decision.approve ? 'approved' : 'denied';
      row.workspaceId = workspaceId;
      row.actorId = userId;
      await tx.save(row);
      await tx.insert(AuditLogs, {
        workspaceId,
        actorUserId: userId,
        actorType: ActorType.USER,
        action: `pairing.${row.status}`,
        targetType: 'pairing',
      });
      return { status: row.status };
    });
  }

  private async enroll(
    tx: EntityManager,
    row: PairingSession,
    workspaceId: number,
  ) {
    const { installationId, deviceName, agentVersion, platform } = row;
    // A session lock alone does not serialize two different references for one installation.
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      installationId,
    ]);
    const [overlap] = await tx.query(
      `SELECT 1 FROM pairing_sessions prior JOIN pairing_sessions current_session ON current_session."referenceHash"=$1 WHERE prior."installationId"=$2 AND prior."consumedAt">=current_session."startedAt" LIMIT 1`,
      [row.referenceHash, installationId],
    );
    const conflict = new ConflictException(
      'Installation cannot be linked; start a new pairing with a fresh installation ID',
    );
    if (overlap) throw conflict;
    const existing = await tx
      .createQueryBuilder(AgentInstallations, 'a')
      .withDeleted()
      .innerJoinAndSelect('a.device', 'd')
      .where('a.installationId = :installationId', { installationId })
      .addSelect('d.workspaceId', 'bound')
      .setLock('pessimistic_write')
      .getRawAndEntities();
    const agent = existing.entities[0];
    if (agent) {
      const device = agent.device;
      if (
        existing.raw[0].bound !== workspaceId ||
        device.deletedAt ||
        agent.deletedAt ||
        device.deviceStatus !== DeviceStatus.ACTIVE ||
        agent.agentStatus === AgentStatus.REVOKED ||
        device.platform !== platform
      )
        throw conflict;
      await tx
        .createQueryBuilder()
        .update(AgentCredentials)
        .set({ revokedAt: new Date() })
        .where('"agentInstallationId"=:id AND "revokedAt" IS NULL', {
          id: agent.id,
        })
        .execute();
      await tx.update(Devices, device.id, { lastSeenAt: new Date() });
      await tx.update(AgentInstallations, agent.id, {
        agentVersion,
        agentStatus: AgentStatus.ACTIVE,
        lastHeartbeatAt: new Date(),
      });
      return { device, installation: agent };
    }
    const device = await tx.save(Devices, {
      deviceName,
      platform,
      hostName: deviceName,
      osVersion: 'unknown',
      workspace: { id: workspaceId },
    });
    const installation = await tx.save(AgentInstallations, {
      device,
      installationId,
      agentVersion,
      agentStatus: AgentStatus.ACTIVE,
    });
    return { device, installation };
  }
  async redeem({ reference, proof }: RedeemPairing) {
    return this.db.transaction(async (tx) => {
      const row = await this.lock(tx, reference);
      if (
        !timingSafeEqual(Buffer.from(digest(proof)), Buffer.from(row.proofHash))
      )
        throw new ForbiddenException();
      if (row.status === 'consumed')
        throw new ConflictException('Pairing already consumed');
      if (row.expiresAt.getTime() <= Date.now())
        return { status: 'expired' } as const;
      if (row.status !== 'approved') return { status: row.status };
      const { workspaceId, actorId, installationId } = row;
      if (!workspaceId || !actorId) throw new ForbiddenException();
      await this.authorize(tx, workspaceId, actorId);
      const { device, installation } = await this.enroll(tx, row, workspaceId);
      const agentCredential = `pfai_dev_${randomBytes(32).toString('hex')}`;
      await tx.save(AgentCredentials, {
        device,
        workspace: { id: workspaceId },
        agentInstallation: installation,
        tokenHash: digest(agentCredential),
        tokenPrefix: agentCredential.slice(0, 16),
        expiresAt: new Date(Date.now() + 90 * 86400_000),
      });
      const deviceId = String(device.id);
      await tx.insert(AuditLogs, {
        workspaceId,
        actorUserId: actorId,
        actorType: ActorType.AGENT,
        action: 'pairing.redeemed',
        targetType: 'device',
        targetId: deviceId,
      });
      if (row.expiresAt.getTime() <= Date.now()) throw new GoneException();
      await tx.update(PairingSession, row.referenceHash, {
        status: 'consumed',
        consumedAt: () => 'clock_timestamp()',
      });
      return {
        status: 'approved',
        workspaceId,
        deviceId,
        installationId,
        agentCredential,
      } as const;
    });
  }
}
