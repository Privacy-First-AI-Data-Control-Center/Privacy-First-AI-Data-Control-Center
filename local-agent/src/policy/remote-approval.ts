import { createHmac, randomBytes } from 'node:crypto';
import type { BackendClient } from '../backend/backend-client.js';
import type { ConnectorSlug } from '../connectors/claude-code/event-mapper.js';
import type { ClaudeCodeHookPayload } from '../connectors/claude-code/hook-handler.js';
import type { PolicyEvaluationResult } from './policy-engine.service.js';

const actions = new Map([
  ['Read', 'read'], ['Write', 'write'], ['Edit', 'edit'], ['MultiEdit', 'edit'],
  ['NotebookEdit', 'edit'], ['Bash', 'shell'], ['WebFetch', 'external'], ['WebSearch', 'external'],
]);

/** No remote replay. Deny immediately on creation, then check only on a local retry.
 * A new tool_use_id identifies a retry, not a different action. Session and cwd must match.
 * Losing this in-memory map invalidates all pending retries. */
export class RemoteApproval {
  private readonly key = randomBytes(32);
  private readonly pending = new Map<string, { binding: string; id: string; expires: number }>();
  private readonly busy = new Set<string>();

  constructor(private readonly client: BackendClient) {}

  async authorize(payload: ClaudeCodeHookPayload, tool: ConnectorSlug, result: PolicyEvaluationResult,
    deviceId: string, workspaceId: number, version: string, current: () => boolean): Promise<boolean> {
    const context = JSON.stringify([deviceId, workspaceId, version, result.policyId, result.policyVersionId,
      result.ruleId, tool, payload.hook_event_name, payload.tool_name, payload.tool_input,
      payload.session_id, payload.cwd, payload.permission_mode]);
    const action = actions.get(payload.tool_name ?? '') ?? 'other';
    const matches = (row: Record<string, unknown>) =>
      (row.version === undefined || row.version === version) &&
      (row.deviceId === undefined || row.deviceId === deviceId) &&
      (row.workspaceId === undefined || row.workspaceId === workspaceId) &&
      (row.tool === undefined || row.tool === tool) &&
      (row.action === undefined || row.action === action);
    const fingerprint = createHmac('sha256', this.key).update(context).digest('hex');
    if (this.busy.has(fingerprint) || this.busy.size >= 16 || !current()) return false;
    this.busy.add(fingerprint);
    try {
      const existing = this.pending.get(fingerprint);
      if (!existing) {
        for (const [k, entry] of this.pending) if (entry.expires <= Date.now()) this.pending.delete(k);
        if (this.pending.size >= 256) return false;
        const binding = createHmac('sha256', this.key).update(context).update(randomBytes(32)).digest('hex');
        const response = await this.client.approval('', { binding, version, tool, action });
        if (response?.status === 'pending' && matches(response) && typeof response.id === 'string' &&
            /^[a-zA-Z0-9_-]{1,128}$/.test(response.id) && typeof response.expiresAt === 'string' && current()) {
          const expires = Math.min(Date.parse(response.expiresAt), Date.now() + 300_000);
          if (expires > Date.now()) this.pending.set(fingerprint, { id: response.id, binding, expires });
        }
        return false;
      }
      const { id, binding, expires } = existing;
      if (expires <= Date.now()) {
        this.pending.delete(fingerprint);
        return false;
      }
      const response = await this.client.approval(`/${id}`);
      if (response?.id !== id || response.status === 'pending') return false;
      this.pending.delete(fingerprint);
      if (!matches(response) || typeof response.expiresAt !== 'string') return false;
      const deadline = Math.min(expires, Date.parse(response.expiresAt));
      if (response.status !== 'approved' || !(Date.now() < deadline) || !current()) return false;
      const consumed = await this.client.approval(`/${id}/consume`, { binding, version });
      return consumed?.status === 'consumed' && Date.now() < deadline && current();
    } catch {
      return false;
    } finally {
      this.busy.delete(fingerprint);
    }
  }
}