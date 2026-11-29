import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { ConnectorSlug } from '../connectors/claude-code/event-mapper.js';

export type ApprovalStatus =
  | 'PENDING'
  | 'APPROVED'
  | 'CONSUMED'
  | 'REJECTED'
  | 'EXPIRED';

export interface ApprovalRecord {
  approvalId: string;
  deviceId: string;
  connector: ConnectorSlug;
  actionFingerprint: string;
  policyId: number;
  policyVersionId: number | null;
  ruleId: number;
  status: ApprovalStatus;
  createdAt: string;
  expiresAt: string;
  approvedBy?: string;
  consumedAt?: string;
  signature?: string;
}

export interface ApprovalCheckInput {
  deviceId: string;
  connector: ConnectorSlug;
  actionFingerprint: string;
  policyId: number;
  policyVersionId: number | null;
  ruleId: number;
  approvalId?: string;
  isOffline?: boolean;
}

export interface ApprovalCheckResult {
  authorized: boolean;
  reasonCode: 'NO_MATCH' | 'APPROVAL_REQUIRED' | 'APPROVAL_INVALID';
  approvalId: string;
  actionFingerprint: string;
  status: ApprovalStatus;
}

function canonicalize(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalize(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalize(v)}`).join(',')}}`;
}

/**
 * Computes a deterministic SHA-256 fingerprint binding an approval to the exact
 * device, connector, tool, tool arguments, and policy version.
 * Changing any argument or command produces a completely different fingerprint.
 */
export function computeActionFingerprint(params: {
  deviceId: string;
  connector: ConnectorSlug;
  toolName: string;
  toolInput: Record<string, unknown> | undefined;
  policyVersionId: number | null;
}): string {
  const material = [
    params.deviceId,
    params.connector,
    params.toolName.toLowerCase(),
    String(params.policyVersionId ?? 'none'),
    canonicalize(params.toolInput ?? {}),
  ].join('|');

  return createHash('sha256').update(material, 'utf8').digest('hex');
}

export interface ApprovalServiceOptions {
  defaultTtlMs?: number;
  signingSecret?: string;
  now?: () => number;
}

/**
 * Manages the one-time, action-bound REQUIRE_APPROVAL lifecycle:
 * PENDING -> APPROVED -> CONSUMED (single use) | REJECTED | EXPIRED.
 */
export class ApprovalService {
  private readonly records = new Map<string, ApprovalRecord>();
  private readonly defaultTtlMs: number;
  private readonly signingSecret?: string;
  private readonly now: () => number;

  constructor(options: ApprovalServiceOptions = {}) {
    this.defaultTtlMs = options.defaultTtlMs ?? 5 * 60 * 1000; // 5 minutes
    this.signingSecret = options.signingSecret;
    this.now = options.now ?? (() => Date.now());
  }

  private signRecord(record: Omit<ApprovalRecord, 'signature'>): string | undefined {
    if (!this.signingSecret) return undefined;
    const data = [
      record.approvalId,
      record.deviceId,
      record.connector,
      record.actionFingerprint,
      String(record.policyId),
      String(record.policyVersionId ?? 'none'),
      String(record.ruleId),
      record.expiresAt,
    ].join('|');
    return createHmac('sha256', this.signingSecret).update(data, 'utf8').digest('hex');
  }

  private verifySignature(record: ApprovalRecord): boolean {
    if (!this.signingSecret) return true;
    if (!record.signature) return false;
    const expected = this.signRecord(record);
    if (!expected) return false;
    const a = Buffer.from(record.signature, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    return a.length === b.length && timingSafeEqual(a, b);
  }

  public createPendingApproval(params: {
    deviceId: string;
    connector: ConnectorSlug;
    actionFingerprint: string;
    policyId: number;
    policyVersionId: number | null;
    ruleId: number;
    ttlMs?: number;
  }): ApprovalRecord {
    const nowMs = this.now();
    const record: ApprovalRecord = {
      approvalId: randomUUID(),
      deviceId: params.deviceId,
      connector: params.connector,
      actionFingerprint: params.actionFingerprint,
      policyId: params.policyId,
      policyVersionId: params.policyVersionId,
      ruleId: params.ruleId,
      status: 'PENDING',
      createdAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + (params.ttlMs ?? this.defaultTtlMs)).toISOString(),
    };
    this.records.set(record.approvalId, record);
    return { ...record };
  }

  public approve(approvalId: string, approvedBy: string): ApprovalRecord | null {
    const existing = this.records.get(approvalId);
    if (!existing) return null;
    if (Date.parse(existing.expiresAt) <= this.now()) {
      existing.status = 'EXPIRED';
      return null;
    }
    if (existing.status !== 'PENDING') {
      return null;
    }
    existing.status = 'APPROVED';
    existing.approvedBy = approvedBy;
    existing.signature = this.signRecord(existing);
    return { ...existing };
  }

  public reject(approvalId: string): ApprovalRecord | null {
    const existing = this.records.get(approvalId);
    if (!existing || existing.status !== 'PENDING') return null;
    existing.status = 'REJECTED';
    return { ...existing };
  }

  public getRecord(approvalId: string): ApprovalRecord | null {
    const existing = this.records.get(approvalId);
    return existing ? { ...existing } : null;
  }

  /**
   * Verifies and atomically consumes a one-time approval for the exact action fingerprint.
   * If offline, expired, replayed, rejected, tampered, or mismatched -> DENY.
   */
  public verifyAndConsume(input: ApprovalCheckInput): ApprovalCheckResult {
    // Offline cannot verify remote approval -> fail closed
    if (input.isOffline) {
      const pending = this.createPendingApproval(input);
      return {
        authorized: false,
        reasonCode: 'APPROVAL_REQUIRED',
        approvalId: pending.approvalId,
        actionFingerprint: input.actionFingerprint,
        status: 'PENDING',
      };
    }

    const candidate = input.approvalId
      ? this.records.get(input.approvalId)
      : this.findApprovedByFingerprint(input);

    if (!candidate) {
      if (input.approvalId) {
        return {
          authorized: false,
          reasonCode: 'APPROVAL_INVALID',
          approvalId: input.approvalId,
          actionFingerprint: input.actionFingerprint,
          status: 'REJECTED',
        };
      }
      const pending = this.createPendingApproval(input);
      return {
        authorized: false,
        reasonCode: 'APPROVAL_REQUIRED',
        approvalId: pending.approvalId,
        actionFingerprint: input.actionFingerprint,
        status: 'PENDING',
      };
    }

    // Check expiry
    if (Date.parse(candidate.expiresAt) <= this.now()) {
      candidate.status = 'EXPIRED';
      return {
        authorized: false,
        reasonCode: 'APPROVAL_INVALID',
        approvalId: candidate.approvalId,
        actionFingerprint: input.actionFingerprint,
        status: 'EXPIRED',
      };
    }

    // Must be APPROVED (not PENDING, CONSUMED, REJECTED, EXPIRED)
    if (candidate.status !== 'APPROVED') {
      return {
        authorized: false,
        reasonCode: candidate.status === 'PENDING' ? 'APPROVAL_REQUIRED' : 'APPROVAL_INVALID',
        approvalId: candidate.approvalId,
        actionFingerprint: input.actionFingerprint,
        status: candidate.status,
      };
    }

    // Exact binding checks: device, connector, policyVersion, actionFingerprint, signature
    const exactMatch =
      candidate.deviceId === input.deviceId &&
      candidate.connector === input.connector &&
      candidate.policyId === input.policyId &&
      candidate.policyVersionId === input.policyVersionId &&
      candidate.actionFingerprint === input.actionFingerprint &&
      this.verifySignature(candidate);

    if (!exactMatch) {
      return {
        authorized: false,
        reasonCode: 'APPROVAL_INVALID',
        approvalId: candidate.approvalId,
        actionFingerprint: input.actionFingerprint,
        status: 'REJECTED',
      };
    }

    // Atomically consume so it can never be replayed
    candidate.status = 'CONSUMED';
    candidate.consumedAt = new Date(this.now()).toISOString();

    return {
      authorized: true,
      reasonCode: 'NO_MATCH',
      approvalId: candidate.approvalId,
      actionFingerprint: input.actionFingerprint,
      status: 'CONSUMED',
    };
  }

  private findApprovedByFingerprint(input: ApprovalCheckInput): ApprovalRecord | undefined {
    for (const record of this.records.values()) {
      if (
        record.status === 'APPROVED' &&
        record.deviceId === input.deviceId &&
        record.connector === input.connector &&
        record.policyId === input.policyId &&
        record.policyVersionId === input.policyVersionId &&
        record.actionFingerprint === input.actionFingerprint
      ) {
        return record;
      }
    }
    return undefined;
  }
}
