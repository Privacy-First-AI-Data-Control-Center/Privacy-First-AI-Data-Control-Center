import { createHash } from 'node:crypto';
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { DeviceStatus } from '../../device/enum/device-status.js';
import { AgentCredentials } from '../entity/agent-credentials.entity.js';
import { AgentStatus } from '../enum/agent-status.js';

export interface AuthenticatedAgentContext {
  credentialId: number;
  deviceId: number;
  deviceName: string;
  workspaceId: number;
  installationId: string;
}

export interface AgentAuthenticatedRequest {
  headers: Record<string, string | string[] | undefined>;
  query?: Record<string, unknown>;
  body?: Record<string, unknown>;
  agentAuth?: AuthenticatedAgentContext;
}

export function hashAgentSecret(rawSecret: string): string {
  return createHash('sha256').update(rawSecret, 'utf8').digest('hex');
}

function extractBearerToken(
  headers: Record<string, string | string[] | undefined>,
): string | null {
  const rawAuth = headers.authorization ?? headers.Authorization;
  const authValue = Array.isArray(rawAuth) ? rawAuth[0] : rawAuth;
  if (typeof authValue !== 'string') return null;
  const match = authValue.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();
  return token && token.length >= 16 ? token : null;
}

/**
 * Authenticates machine-to-machine `/api/v1/agent/*` requests using device-scoped
 * credentials stored as SHA-256 hashes in `agent_credentials`.
 * Enforces revocation, expiry, active device status, and strict workspace isolation.
 */
@Injectable()
export class AgentCredentialGuard implements CanActivate {
  constructor(
    @InjectRepository(AgentCredentials)
    private readonly credentialRepo: Repository<AgentCredentials>,
  ) {}

  public async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context
      .switchToHttp()
      .getRequest<AgentAuthenticatedRequest>();

    const rawToken = extractBearerToken(request.headers ?? {});
    if (!rawToken) {
      throw new UnauthorizedException(
        'Missing or malformed agent credential token',
      );
    }

    const tokenHash = hashAgentSecret(rawToken);
    const credential = await this.credentialRepo.findOne({
      where: { tokenHash },
      relations: {
        device: { workspace: true },
        workspace: true,
        agentInstallation: { device: true },
      },
    });

    if (!credential) {
      throw new UnauthorizedException('Invalid agent credential');
    }

    if (credential.revokedAt !== null) {
      throw new UnauthorizedException('Agent credential has been revoked');
    }

    if (credential.expiresAt.getTime() <= Date.now()) {
      throw new UnauthorizedException('Agent credential has expired');
    }

    if (
      !credential.device ||
      credential.device.deviceStatus !== DeviceStatus.ACTIVE
    ) {
      throw new UnauthorizedException('Bound device is revoked or inactive');
    }

    if (
      !credential.agentInstallation ||
      credential.agentInstallation.agentStatus !== AgentStatus.ACTIVE
    ) {
      throw new UnauthorizedException('Bound agent installation is revoked');
    }

    if (
      !credential.workspace ||
      credential.device.workspace?.id !== credential.workspace.id ||
      credential.agentInstallation.device?.id !== credential.device.id
    ) {
      throw new UnauthorizedException(
        'Agent credential has no bound workspace',
      );
    }

    // If caller sends x-agent-device-id header, ensure it matches the bound device
    const headerDeviceRaw = request.headers?.['x-agent-device-id'];
    const headerDevice = Array.isArray(headerDeviceRaw)
      ? headerDeviceRaw[0]
      : headerDeviceRaw;
    if (typeof headerDevice === 'string' && headerDevice.trim().length > 0) {
      const trimmed = headerDevice.trim();
      const matchesNumericId = trimmed === String(credential.device.id);
      const matchesName = trimmed === credential.device.deviceName;
      if (!matchesNumericId && !matchesName) {
        throw new ForbiddenException(
          'Device header does not match authenticated credential',
        );
      }
    }

    // Enforce strict workspace ownership: never allow Device A to access Workspace B
    const requestedWorkspaceRaw =
      request.body?.workspaceId ?? request.query?.workspaceId;
    if (
      requestedWorkspaceRaw !== undefined &&
      requestedWorkspaceRaw !== null &&
      String(requestedWorkspaceRaw).trim() !== ''
    ) {
      const parsedWorkspaceId = Number(requestedWorkspaceRaw);
      if (
        !Number.isInteger(parsedWorkspaceId) ||
        parsedWorkspaceId !== credential.workspace.id
      ) {
        throw new ForbiddenException(
          'Authenticated device does not belong to the requested workspace',
        );
      }
    }

    // Best-effort last-used timestamp tracking
    credential.lastUsedAt = new Date();
    await this.credentialRepo.update(
      { id: credential.id },
      { lastUsedAt: credential.lastUsedAt },
    );

    request.agentAuth = {
      credentialId: credential.id,
      deviceId: credential.device.id,
      deviceName: credential.device.deviceName,
      workspaceId: credential.workspace.id,
      installationId: credential.agentInstallation.installationId,
    };

    return true;
  }
}
