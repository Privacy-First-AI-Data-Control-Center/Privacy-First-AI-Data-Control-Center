import { readProtection, forDevice, type Protection } from './protection.js';
import { randomBytes,createHash } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { AgentInstallations } from './entity/agent-installations.js';
import { AgentCredentials } from './entity/agent-credentials.entity.js';
import { EnrollmentCodes } from './entity/enrollment-codes.entity.js';
import { CreateAgentInstallationDto } from './dto/create-agent-installation.dto.js';
import { CompleteEnrollmentDto } from './dto/complete-enrollment.dto.js';
import { AgentHeartbeatDto } from './dto/agent-heartbeat.dto.js';
import { AgentDiagnosticsDto } from './dto/agent-diagnostics.dto.js';
import { Integrations } from '../integrations/entities/integration.entity.js';
import { Policies } from '../policy/entities/policy.entity.js';
import { PolicyVersions } from '../policy/entities/policy-version.entity.js';
import { ConnectorsService } from '../connectors/connectors.service.js';
import { IntegrationStatus } from '../integrations/enum/integration-status.js';
import { PolicyStatus } from '../policy/enums/policy-status.enum.js';
import { AgentStatus } from './enum/agent-status.js';
import { Devices } from '../device/entity/devices.js';
import { DeviceStatus } from '../device/enum/device-status.js';
import {
  type AuthenticatedAgentContext,
  hashAgentSecret,
} from './guards/agent-credential.guard.js';

const ENROLLMENT_CODE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const AGENT_CREDENTIAL_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 days
const POLICY_SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

@Injectable()
export class AgentService {
  constructor(
    @InjectRepository(AgentInstallations)
    private readonly agentInstallationRepo: Repository<AgentInstallations>,
    @InjectRepository(AgentCredentials)
    private readonly agentCredentialRepo: Repository<AgentCredentials>,
    @InjectRepository(EnrollmentCodes)
    private readonly enrollmentCodeRepo: Repository<EnrollmentCodes>,
    @InjectRepository(Integrations)
    private readonly integrationRepo: Repository<Integrations>,
    @InjectRepository(Policies)
    private readonly policyRepo: Repository<Policies>,
    @InjectRepository(PolicyVersions)
    private readonly policyVersionRepo: Repository<PolicyVersions>,
    @InjectRepository(Devices)
    private readonly deviceRepo: Repository<Devices>,
    private readonly connectorsService: ConnectorsService,
  ) {}

  async getAgentList(deviceId: string): Promise<AgentInstallations[]> {
    return this.agentInstallationRepo.find({
      where: {
        device: {
          id: parseInt(deviceId, 10),
        },
      },
    });
  }

  async enrollAgent(createAgentInstallationDto: CreateAgentInstallationDto): Promise<string> {
    try {
      const agentInfo = this.agentInstallationRepo.create({
        ...createAgentInstallationDto,
        device: { id: createAgentInstallationDto.deviceId },
      });

      const agent = await this.agentInstallationRepo.save(agentInfo);

      if (agent != null) {
        return 'Agent enrolled successfully';
      }
      return 'Failed to enroll agent';
    } catch {
      throw new BadRequestException('Failed to enroll agent installation');
    }
  }

  /**
   * Issues a short-lived, one-time enrollment code bound to a specific workspace and device.
   * Only the SHA-256 hash is persisted; raw token is returned once to the authorized admin.
   */
  async issueEnrollmentCode(
    workspaceId: number,
    deviceId: number,
    createdByUserId?: number,
  ) {
    const device = await this.deviceRepo.findOne({
      where: { id: deviceId, workspace: { id: workspaceId } },
      relations: { workspace: true },
    });

    if (!device) {
      throw new NotFoundException(
        `Device with ID ${deviceId} not found in workspace ${workspaceId}`,
      );
    }

    if (device.deviceStatus === DeviceStatus.REVOKED) {
      throw new ForbiddenException('Cannot issue enrollment code for a revoked device');
    }

    const rawCode = `pfai_enroll_${randomBytes(32).toString('hex')}`;
    const codeHash = hashAgentSecret(rawCode);
    const expiresAt = new Date(Date.now() + ENROLLMENT_CODE_TTL_MS);

    const record = this.enrollmentCodeRepo.create({
      device,
      workspace: device.workspace,
      codeHash,
      expiresAt,
      consumedAt: null,
      createdByUserId: createdByUserId ?? null,
    });
    await this.enrollmentCodeRepo.save(record);

    return {
      enrollmentToken: rawCode,
      deviceId: device.id,
      workspaceId: device.workspace.id,
      expiresAt: expiresAt.toISOString(),
    };
  }

  /**
   * Exchanges a verified one-time enrollment code for a device- and workspace-scoped credential.
   */
  async completeEnrollment(dto: CompleteEnrollmentDto) {
    const codeHash = hashAgentSecret(dto.enrollmentToken);
    const enrollment = await this.enrollmentCodeRepo.findOne({
      where: { codeHash },
      relations: { device: true, workspace: true },
    });

    if (!enrollment) {
      throw new UnauthorizedException('Invalid enrollment code');
    }
    if (enrollment.consumedAt !== null) {
      throw new UnauthorizedException('Enrollment code has already been consumed');
    }
    if (enrollment.expiresAt.getTime() <= Date.now()) {
      throw new UnauthorizedException('Enrollment code has expired');
    }

    const device = enrollment.device;
    const workspace = enrollment.workspace;
    if (!device || !workspace) {
      throw new UnauthorizedException('Enrollment code is missing device or workspace binding');
    }
    if (dto.deviceId !== undefined && dto.deviceId !== device.id) {
      throw new ForbiddenException('Enrollment code is not valid for the requested device');
    }
    if (device.deviceStatus === DeviceStatus.REVOKED) {
      throw new ForbiddenException('Cannot complete enrollment for a revoked device');
    }

    // Consume one-time code atomically before issuing device credential
    enrollment.consumedAt = new Date();
    await this.enrollmentCodeRepo.save(enrollment);

    let agent = await this.agentInstallationRepo.findOne({
      where: { installationId: dto.installationId },
      relations: { device: true },
    });

    if (agent) {
      if (agent.device && agent.device.id !== device.id) {
        throw new ForbiddenException('Installation ID is already bound to another device');
      }
      agent.agentVersion = dto.agentVersion;
      agent.agentStatus = AgentStatus.ACTIVE;
      agent.lastHeartbeatAt = new Date();
      agent = await this.agentInstallationRepo.save(agent);
    } else {
      agent = this.agentInstallationRepo.create({
        installationId: dto.installationId,
        agentVersion: dto.agentVersion,
        agentStatus: AgentStatus.ACTIVE,
        device,
        installedAt: new Date(),
        lastHeartbeatAt: new Date(),
      });
      agent = await this.agentInstallationRepo.save(agent);
    }

    device.lastSeenAt = new Date();
    device.deviceStatus = DeviceStatus.ACTIVE;
    if (dto.platform) device.platform = dto.platform;
    if (dto.osVersion) device.osVersion = dto.osVersion;
    if (dto.hostName ?? dto.hostnameHash) {
      device.hostName = dto.hostName ?? dto.hostnameHash!;
    }
    await this.deviceRepo.save(device);

    const rawCredential = `pfai_dev_${randomBytes(32).toString('hex')}`;
    const expiresAt = new Date(Date.now() + AGENT_CREDENTIAL_TTL_MS);

    await this.agentCredentialRepo.save(
      this.agentCredentialRepo.create({
        agentInstallation: agent,
        device,
        workspace,
        tokenHash: hashAgentSecret(rawCredential),
        tokenPrefix: rawCredential.slice(0, 16),
        expiresAt,
        revokedAt: null,
        lastUsedAt: null,
      }),
    );

    return {
      success: true,
      message: 'Agent enrollment completed successfully',
      installationId: agent.installationId,
      agentStatus: agent.agentStatus,
      deviceId: String(device.id),
      workspaceId: workspace.id,
      agentCredential: rawCredential,
      expiresAt: expiresAt.toISOString(),
      enrolledAt: agent.installedAt,
    };
  }

  /**
   * Rotates an active device-scoped credential, revoking the previous token immediately.
   */
  async rotateAgentCredential(agentAuth: AuthenticatedAgentContext) {
    const existing = await this.agentCredentialRepo.findOne({
      where: { id: agentAuth.credentialId },
      relations: { device: true, workspace: true, agentInstallation: true },
    });

    if (!existing || existing.revokedAt !== null) {
      throw new UnauthorizedException('Active credential not found for rotation');
    }

    existing.revokedAt = new Date();
    await this.agentCredentialRepo.save(existing);

    const rawCredential = `pfai_dev_${randomBytes(32).toString('hex')}`;
    const expiresAt = new Date(Date.now() + AGENT_CREDENTIAL_TTL_MS);

    await this.agentCredentialRepo.save(
      this.agentCredentialRepo.create({
        agentInstallation: existing.agentInstallation,
        device: existing.device,
        workspace: existing.workspace,
        tokenHash: hashAgentSecret(rawCredential),
        tokenPrefix: rawCredential.slice(0, 16),
        expiresAt,
        revokedAt: null,
        lastUsedAt: null,
      }),
    );

    return {
      success: true,
      deviceId: String(existing.device.id),
      workspaceId: existing.workspace.id,
      agentCredential: rawCredential,
      expiresAt: expiresAt.toISOString(),
    };
  }

  async recordHeartbeat(
    dto: AgentHeartbeatDto,
    agentAuth: AuthenticatedAgentContext,
  ) {
    const installationId = agentAuth.installationId;
    const agent = await this.agentInstallationRepo.findOne({
      where: { installationId, device: { id: agentAuth.deviceId } },
      relations: { device: true },
    });

    if (!agent) {
      throw new NotFoundException(`Agent installation with ID ${installationId} not found`);
    }

    if (agent.agentStatus === AgentStatus.REVOKED || agent.device?.deviceStatus === DeviceStatus.REVOKED) {
      return {
        acknowledged: false,
        status: AgentStatus.REVOKED,
        command: 'SHUTDOWN',
        serverTime: new Date().toISOString(),
        message: 'Device or agent credential has been revoked',
      };
    }

    agent.lastHeartbeatAt = new Date();
    if (agent.agentStatus !== AgentStatus.ACTIVE) {
      agent.agentStatus = AgentStatus.ACTIVE;
    }
    if (dto.agentVersion) {
      agent.agentVersion = dto.agentVersion;
    }
    await this.agentInstallationRepo.save(agent);

    if (agent.device) {
      agent.device.lastSeenAt = new Date();
      await this.deviceRepo.save(agent.device);
    }

    return {
      acknowledged: true,
      status: agent.agentStatus,
      serverTime: new Date().toISOString(),
    };
  }

  async getAgentConfig(agentAuth: AuthenticatedAgentContext) {
    const device = await this.deviceRepo.findOne({
      where: { id: agentAuth.deviceId, workspace: { id: agentAuth.workspaceId } },
    });

    return {
      syncedAt: new Date().toISOString(),
      workspaceId: agentAuth.workspaceId,
      deviceId: device?.id ?? agentAuth.deviceId,
      deviceName: device?.deviceName ?? agentAuth.deviceName,
      deviceStatus: device?.deviceStatus ?? null,
      installationId: agentAuth.installationId,
      polling: {
        heartbeatIntervalSeconds: 30,
        policySyncIntervalSeconds: 60,
        connectorSyncIntervalSeconds: 120,
      },
      telemetry: {
        batchSize: 50,
        flushIntervalSeconds: 5,
        maxQueueSize: 5000,
      },
      redaction: {
        enabled: true,
        maskSecrets: true,
      },
      endpoints: {
        heartbeat: '/api/v1/agent/heartbeat',
        diagnostics: '/api/v1/agent/diagnostics',
        connectors: '/api/v1/agent/connectors',
        policies: '/api/v1/agent/policies/active',
        eventsBatch: '/api/v1/agent/events/batch',
        enforcementResults: '/api/v1/agent/enforcement-results',
        rotateCredential: '/api/v1/agent/credentials/rotate',
      },
    };
  }

  async recordDiagnostics(
    dto: AgentDiagnosticsDto,
    agentAuth: AuthenticatedAgentContext,
  ) {
    const agent = await this.agentInstallationRepo.findOne({
      where: {
        installationId: agentAuth.installationId,
        device: { id: agentAuth.deviceId },
      },
      relations: { device: true },
    });

    if (!agent) {
      throw new NotFoundException(
        `Agent installation with ID ${agentAuth.installationId} not found`,
      );
    }

    agent.lastHeartbeatAt = new Date();
    await this.agentInstallationRepo.save(agent);

    if (agent.device) {
      agent.device.lastSeenAt = new Date();
      await this.deviceRepo.save(agent.device);
    }

    return {
      success: true,
      message: 'Agent diagnostics recorded successfully',
      receivedAt: new Date().toISOString(),
      installationId: agent.installationId,
      level: dto.level ?? 'INFO',
    };
  }

  async getAgentConnectorsConfig(agentAuth: AuthenticatedAgentContext) {
    const connectorTypes = await this.connectorsService.findAll();

    const supportedConnectors = await Promise.all(
      connectorTypes.map(async (connector) => {
        const { capabilities } = await this.connectorsService.getCapabilities(connector.id);
        return {
          id: connector.id,
          slug: connector.slug,
          displayName: connector.displayName,
          vendor: connector.vendor,
          documentationUrl: connector.documentationUrl,
          capabilities,
        };
      }),
    );

    const activeIntegrations = await this.integrationRepo.find({
      where: {
        status: IntegrationStatus.ACTIVE,
        workspace: { id: agentAuth.workspaceId },
        deviceId: agentAuth.deviceName,
      },
      relations: {
        connectorType: true,
        capabilities: true,
      },
      order: { id: 'ASC' },
    });

    return {
      syncedAt: new Date().toISOString(),
      workspaceId: agentAuth.workspaceId,
      supportedConnectors,
      configuredIntegrations: activeIntegrations,
    };
  }

  async getActivePolicies(workspaceId: number, deviceId?: string, settings?: Protection) {
    const activePolicies = await this.policyRepo.find({
      where: {
        status: PolicyStatus.ACTIVE,
        workspace: { id: workspaceId },
      },
      relations: {
        workspace: true,
      },
      order: {
        priority: 'DESC',
        createdAt: 'DESC',
      },
    });

    const policiesWithRules = await Promise.all(
      activePolicies.map(async (policy) => {
        const latestVersion = await this.policyVersionRepo.findOne({
          where: { policy: { id: policy.id } },
          relations: { policy_rules: true },
          order: {
            versionNumber: 'DESC',
            policy_rules: { position: 'ASC' },
          },
        });

        return {
          id: policy.id,
          workspaceId: policy.workspace?.id,
          name: policy.name,
          description: policy.description,
          priority: policy.priority,
          status: policy.status,
          policyVersionId: latestVersion?.id ?? null,
          versionNumber: latestVersion?.versionNumber ?? null,
          definitionSnapshot: latestVersion?.definitionSnapshot ?? null,
          rules: (latestVersion?.policy_rules ?? []).filter((rule) => rule.enabled),
          updatedAt: policy.updatedAt,
        };
      }),
    );

    const protection = settings ?? await readProtection(this.policyRepo.manager, workspaceId);
    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + POLICY_SNAPSHOT_TTL_MS);
    const maxVersion = policiesWithRules.reduce(
      (max, p) => Math.max(max, p.versionNumber ?? 0),
      0,
    );

    return {
      schemaVersion: 2,
      protection: deviceId ? forDevice(protection, deviceId, issuedAt.getTime()) : undefined,
      workspaceId,
      deviceId: deviceId ?? null,
      version: `v${maxVersion}-${createHash('sha256').update(JSON.stringify([policiesWithRules, protection])).digest('hex').slice(0,16)}`,
      issuedAt: issuedAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
      syncedAt: issuedAt.toISOString(),
      total: policiesWithRules.length,
      policies: policiesWithRules,
    };
  }

  async revokeDeviceAgents(deviceId: number): Promise<void> {
    await this.agentInstallationRepo.update(
      { device: { id: deviceId } },
      { agentStatus: AgentStatus.REVOKED },
    );
    await this.agentCredentialRepo.update(
      { device: { id: deviceId }, revokedAt: IsNull() },
      { revokedAt: new Date() },
    );
  }
}