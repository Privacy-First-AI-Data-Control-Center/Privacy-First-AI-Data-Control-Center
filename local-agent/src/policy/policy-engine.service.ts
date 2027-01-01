import { z } from 'zod';
import type { BackendClient } from '../backend/backend-client.js';
import type { ConnectorSlug } from '../connectors/claude-code/event-mapper.js';
import type { ClaudeCodeHookPayload } from '../connectors/claude-code/hook-handler.js';
import {
  SAFE_REASON_MESSAGES,
  type PolicyReasonCode,
} from '../events/event-allowlist.js';
import { RedactionService } from '../security/redaction.service.js';
import {
  ApprovalService,
  computeActionFingerprint,
} from './approval.service.js';
import {
  type ConnectorCapabilityOverrides,
  resolveConnectorCapabilities,
} from './connector-capabilities.js';

export const POLICY_EFFECTS = [
  'ALLOW',
  'WARN',
  'REQUIRE_APPROVAL',
  'REDACT',
  'BLOCK',
] as const;

export type PolicyRuleEffect = (typeof POLICY_EFFECTS)[number];

/**
 * Deterministic effect precedence (Section 7.1):
 * BLOCK (1) > REQUIRE_APPROVAL (2) > REDACT (3) > WARN (4) > ALLOW (5)
 */
const EFFECT_PRECEDENCE: Record<PolicyRuleEffect, number> = {
  BLOCK: 1,
  REQUIRE_APPROVAL: 2,
  REDACT: 3,
  WARN: 4,
  ALLOW: 5,
};

const MAX_PATTERN_LENGTH = 256;
const MAX_PATTERNS_PER_RULE = 100;
const MAX_INSPECT_CHARS = 65_536;

/**
 * Heuristic check rejecting known catastrophic-backtracking (ReDoS) regex shapes:
 * nested quantifiers like (a+)+, (a*)*, (a+)*, ([a-z]+){2,}, or backreferences \1.
 */
const UNSAFE_REGEX_PATTERNS: readonly RegExp[] = [
  /\([^)]*[+*][^)]*\)[+*{]/,
  /\([^)]*\|[^)]*\)[+*{]/,
  /\\[1-9]/,
  /\(\?<[=!][^)]*[+*][^)]*\)/,
];

export function isSafeRegexBody(body: string): boolean {
  if (!body || body.length > MAX_PATTERN_LENGTH) {
    return false;
  }
  return !UNSAFE_REGEX_PATTERNS.some((unsafe) => unsafe.test(body));
}

export const ActivePolicyRuleSchema = z.object({
  id: z.number().int().positive(),
  ruleType: z.string().trim().min(1).max(64),
  condition: z.record(z.string(), z.unknown()).default({}),
  effect: z.enum(POLICY_EFFECTS),
  actionConfig: z.record(z.string(), z.unknown()).nullable().optional(),
  enabled: z.boolean().default(true),
  position: z.number().int().min(0).max(10_000).default(0),
});

export const ActivePolicyRecordSchema = z.object({
  id: z.number().int().positive(),
  workspaceId: z.number().int().positive().optional(),
  name: z.string().trim().min(1).max(128),
  description: z.string().max(1024).nullable().optional(),
  priority: z.number().int().min(-10_000).max(10_000),
  status: z.string().trim().min(1).max(32),
  policyVersionId: z.number().int().positive().nullable().optional(),
  versionNumber: z.number().int().nonnegative().nullable().optional(),
  rules: z.array(ActivePolicyRuleSchema).max(500),
});

export interface ActivePolicyRule {
  id: number;
  ruleType: string;
  condition: Record<string, unknown>;
  effect: PolicyRuleEffect;
  actionConfig?: Record<string, unknown> | null;
  enabled: boolean;
  position: number;
}

export interface ActivePolicyRecord {
  id: number;
  workspaceId?: number;
  name: string;
  description?: string | null;
  priority: number;
  status: string;
  policyVersionId?: number | null;
  versionNumber?: number | null;
  rules: ActivePolicyRule[];
}

export interface PolicySnapshotMeta {
  version: string | null;
  fetchedAt: string | null;
  expiresAt: string | null;
  workspaceId: number | null;
}

export interface PolicyEvaluationResult {
  decision: PolicyRuleEffect;
  policyId: number | null;
  policyVersionId: number | null;
  policyName: string | null;
  ruleId: number | null;
  reasonCode: PolicyReasonCode;
  reason: string | null;
  categories: string[];
  approvalId?: string;
  actionFingerprint?: string;
  redactedToolInput?: Record<string, unknown>;
  redactedCount?: number;
}

interface CompiledMatcher {
  test(target: string): boolean;
}

interface CompiledRule {
  rule: ActivePolicyRule;
  connectors: readonly string[];
  tools: readonly string[];
  sensitiveTypes: readonly string[];
  eventTypes: readonly string[];
  fileMatchers: readonly CompiledMatcher[];
  commandMatchers: readonly CompiledMatcher[];
  genericMatchers: readonly CompiledMatcher[];
}

interface CompiledPolicy {
  policy: ActivePolicyRecord;
  rules: readonly CompiledRule[];
}

interface ImmutablePolicySnapshot {
  readonly policies: readonly ActivePolicyRecord[];
  readonly compiled: readonly CompiledPolicy[];
  readonly meta: PolicySnapshotMeta;
}

function asStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    return [value.trim()];
  }
  return [];
}

function compilePatternStrict(pattern: string): CompiledMatcher {
  const trimmed = pattern.trim();
  if (!trimmed || trimmed.length > MAX_PATTERN_LENGTH) {
    throw new Error(`Invalid pattern length (must be 1..${MAX_PATTERN_LENGTH} chars)`);
  }

  // Regex literal format: /pattern/flags
  if (trimmed.startsWith('/') && trimmed.lastIndexOf('/') > 0) {
    const lastSlash = trimmed.lastIndexOf('/');
    const body = trimmed.slice(1, lastSlash);
    const flags = trimmed.slice(lastSlash + 1) || 'i';
    if (!/^[gimsuvy]*$/.test(flags)) {
      throw new Error('Invalid regex flags in policy pattern');
    }
    if (!isSafeRegexBody(body)) {
      throw new Error('Rejected potentially catastrophic regex pattern');
    }
    const safeFlags = flags.replace(/g/g, '');
    const compiled = new RegExp(body, safeFlags);
    return { test: (target: string) => compiled.test(target) };
  }

  // Glob with * wildcard
  if (trimmed.includes('*')) {
    const starCount = (trimmed.match(/\*/g) ?? []).length;
    if (starCount > 8) {
      throw new Error('Too many wildcards in glob pattern');
    }
    const escaped = trimmed.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    const compiled = new RegExp(escaped, 'i');
    return { test: (target: string) => compiled.test(target) };
  }

  const lowerPattern = trimmed.toLowerCase();
  return { test: (target: string) => target.toLowerCase().includes(lowerPattern) };
}

function compileRule(rule: ActivePolicyRule): CompiledRule {
  const cond = rule.condition ?? {};
  const connectors = [
    ...asStringArray(cond.connectors),
    ...asStringArray(cond.integrations),
    ...asStringArray(cond.connector),
  ].map((c) => c.toLowerCase());

  const tools = [
    ...asStringArray(cond.tools),
    ...asStringArray(cond.toolNames),
    ...asStringArray(cond.toolName),
  ].map((t) => t.toLowerCase());

  const rawFilePatterns = [
    ...asStringArray(cond.filePatterns),
    ...asStringArray(cond.filePattern),
    ...asStringArray(cond.blockedFiles),
    ...asStringArray(cond.paths),
  ];

  const rawCommandPatterns = [
    ...asStringArray(cond.commandPatterns),
    ...asStringArray(cond.commandPattern),
    ...asStringArray(cond.blockedCommands),
  ];

  const rawGenericPatterns = [
    ...asStringArray(cond.pattern),
    ...asStringArray(cond.patterns),
    ...asStringArray(cond.regex),
    ...asStringArray(cond.keywords),
  ];

  const totalPatterns =
    rawFilePatterns.length + rawCommandPatterns.length + rawGenericPatterns.length;
  if (totalPatterns > MAX_PATTERNS_PER_RULE) {
    throw new Error(`Rule ${rule.id} exceeds max pattern count (${MAX_PATTERNS_PER_RULE})`);
  }

  return {
    rule,
    connectors,
    tools,
    sensitiveTypes: [...asStringArray(cond.sensitiveTypes), ...asStringArray(cond.sensitiveType),
      ...asStringArray(cond.categories)].map(s => s.toLowerCase()),
    eventTypes: [...asStringArray(cond.eventTypes), ...asStringArray(cond.eventType)].map(s => s.toLowerCase()),
    fileMatchers: rawFilePatterns.map(compilePatternStrict),
    commandMatchers: rawCommandPatterns.map(compilePatternStrict),
    genericMatchers: rawGenericPatterns.map(compilePatternStrict),
  };
}

function extractInspectableInputs(
  toolInput: Record<string, unknown> | undefined,
): {
  filePaths: string[];
  commands: string[];
  rawText: string;
} {
  const input = toolInput ?? {};
  const filePaths: string[] = [];
  const commands: string[] = [];

  const fileKeys = [
    'file_path',
    'filePath',
    'path',
    'Path',
    'TargetFile',
    'AbsolutePath',
    'target',
    'filename',
  ];
  for (const key of fileKeys) {
    const val = input[key];
    if (typeof val === 'string' && val.trim()) {
      filePaths.push(val.trim().slice(0, 4096));
    }
  }

  const commandKeys = ['command', 'CommandLine', 'cmd', 'script'];
  for (const key of commandKeys) {
    const val = input[key];
    if (typeof val === 'string' && val.trim()) {
      commands.push(val.trim().slice(0, 8192));
    }
  }

  let rawText = '';
  try {
    rawText = JSON.stringify(input).slice(0, MAX_INSPECT_CHARS);
  } catch {
    rawText = '';
  }

  return { filePaths, commands, rawText };
}

export interface PolicyEngineOptions {
  backendClient?: BackendClient;
  approvalService?: ApprovalService;
  redactionService?: RedactionService;
  connectorCapabilities?: ConnectorCapabilityOverrides;
  redactionFallbackMode?: 'block' | 'warn';
  deviceId?: string;
  now?: () => number;
}

export interface SetPoliciesOptions {
  version?: string;
  expiresAt?: string | null;
  workspaceId?: number | null;
}

export interface PolicyValidationOutcome {
  ok: boolean;
  total: number;
  errorCode: string | null;
}

export class PolicyEngineService {
  private snapshot: ImmutablePolicySnapshot = Object.freeze({
    policies: Object.freeze([]),
    compiled: Object.freeze([]),
    meta: Object.freeze({
      version: null,
      fetchedAt: null,
      expiresAt: null,
      workspaceId: null,
    }),
  });

  private readonly backendClient?: BackendClient;
  private readonly approvalService: ApprovalService;
  private readonly redactionService: RedactionService;
  private readonly connectorCapabilities?: ConnectorCapabilityOverrides;
  private readonly redactionFallbackMode: 'block' | 'warn';
  private readonly deviceId: string;
  private readonly now: () => number;

  constructor(options: PolicyEngineOptions = {}) {
    this.backendClient = options.backendClient;
    this.approvalService = options.approvalService ?? new ApprovalService({ now: options.now });
    this.redactionService = options.redactionService ?? new RedactionService();
    this.connectorCapabilities = options.connectorCapabilities;
    this.redactionFallbackMode = options.redactionFallbackMode ?? 'block';
    this.deviceId = options.deviceId ?? 'local-unregistered-device';
    this.now = options.now ?? (() => Date.now());
  }

  public getApprovalService(): ApprovalService {
    return this.approvalService;
  }

  public getCachedPolicies(): {
    lastSyncedAt: string | null;
    version: string | null;
    expiresAt: string | null;
    total: number;
    policies: readonly ActivePolicyRecord[];
  } {
    return {
      lastSyncedAt: this.snapshot.meta.fetchedAt,
      version: this.snapshot.meta.version,
      expiresAt: this.snapshot.meta.expiresAt,
      total: this.snapshot.policies.length,
      policies: this.snapshot.policies,
    };
  }

  /**
   * Validates and precompiles policies into a new immutable snapshot, then swaps atomically.
   * Throws on invalid/malformed/expired policies while leaving the previous valid snapshot intact.
   */
  public setPolicies(
    policies: unknown,
    options: SetPoliciesOptions = {},
  ): void {
    const result = this.trySetPolicies(policies, options);
    if (!result.ok) {
      throw new Error(`Invalid policy snapshot rejected: ${result.errorCode}`);
    }
  }

  public trySetPolicies(
    policies: unknown,
    options: SetPoliciesOptions = {},
  ): PolicyValidationOutcome {
    if (!Array.isArray(policies)) {
      return { ok: false, total: this.snapshot.policies.length, errorCode: 'POLICIES_NOT_ARRAY' };
    }

    if (options.expiresAt) {
      const expMs = Date.parse(options.expiresAt);
      if (Number.isNaN(expMs) || expMs <= this.now()) {
        return { ok: false, total: this.snapshot.policies.length, errorCode: 'POLICY_SNAPSHOT_EXPIRED' };
      }
    }

    const parsedPolicies: ActivePolicyRecord[] = [];
    const seenPolicyIds = new Set<number>();

    for (const candidate of policies) {
      const parsed = ActivePolicyRecordSchema.safeParse(candidate);
      if (!parsed.success) {
        return { ok: false, total: this.snapshot.policies.length, errorCode: 'POLICY_SCHEMA_INVALID' };
      }
      const policy = parsed.data;
      if (seenPolicyIds.has(policy.id)) {
        return { ok: false, total: this.snapshot.policies.length, errorCode: 'DUPLICATE_POLICY_ID' };
      }
      seenPolicyIds.add(policy.id);

      const seenRuleIds = new Set<number>();
      for (const rule of policy.rules) {
        if (seenRuleIds.has(rule.id)) {
          return { ok: false, total: this.snapshot.policies.length, errorCode: 'DUPLICATE_RULE_ID' };
        }
        seenRuleIds.add(rule.id);
      }

      parsedPolicies.push(policy);
    }

    const sortedPolicies = [...parsedPolicies].sort(
      (a, b) => (b.priority ?? 0) - (a.priority ?? 0) || a.id - b.id,
    );

    const compiledPolicies: CompiledPolicy[] = [];
    try {
      for (const policy of sortedPolicies) {
        const sortedRules = [...policy.rules]
          .filter((r) => r.enabled !== false)
          .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.id - b.id);

        const compiledRules = sortedRules.map((rule) => compileRule(rule));
        compiledPolicies.push(Object.freeze({ policy, rules: Object.freeze(compiledRules) }));
      }
    } catch {
      return { ok: false, total: this.snapshot.policies.length, errorCode: 'POLICY_PATTERN_INVALID' };
    }

    // Atomic immutable snapshot swap
    this.snapshot = Object.freeze({
      policies: Object.freeze(sortedPolicies),
      compiled: Object.freeze(compiledPolicies),
      meta: Object.freeze({
        version: options.version ?? null,
        fetchedAt: new Date(this.now()).toISOString(),
        expiresAt: options.expiresAt ?? null,
        workspaceId: options.workspaceId ?? null,
      }),
    });

    return {
      ok: true,
      total: this.snapshot.policies.length,
      errorCode: null,
    };
  }

  public async syncFromBackend(): Promise<{
    ok: boolean;
    total: number;
    errorMessage: string | null;
  }> {
    if (!this.backendClient) {
      return {
        ok: false,
        total: this.snapshot.policies.length,
        errorMessage: 'No backend client configured',
      };
    }

    const res = await this.backendClient.fetchActivePolicies();
    if (!res.ok || !res.data) {
      return {
        ok: false,
        total: this.snapshot.policies.length,
        errorMessage: res.errorMessage ?? `HTTP ${res.statusCode}`,
      };
    }

    const validation = this.trySetPolicies(res.data.policies, {
      version: typeof res.data.version === 'string' ? res.data.version : undefined,
      expiresAt: typeof res.data.expiresAt === 'string' ? res.data.expiresAt : undefined,
      workspaceId: typeof res.data.workspaceId === 'number' ? res.data.workspaceId : undefined,
    });

    if (!validation.ok) {
      return {
        ok: false,
        total: this.snapshot.policies.length,
        errorMessage: validation.errorCode ?? 'POLICY_SCHEMA_INVALID',
      };
    }

    return {
      ok: true,
      total: this.snapshot.policies.length,
      errorMessage: null,
    };
  }

  /**
   * Evaluates a PreToolUse hook payload against the current immutable compiled snapshot.
   * Performs zero network I/O and zero database queries.
   * Enforces deterministic precedence: BLOCK > REQUIRE_APPROVAL > REDACT > WARN > ALLOW.
   */
  public evaluateHook(
    payload: ClaudeCodeHookPayload,
    connectorSlug: ConnectorSlug,
    options: { approvalId?: string; isOffline?: boolean; inspectedText?: string; detectedCategories?: string[]; eventType?: string } = {},
  ): PolicyEvaluationResult {
    if (payload.hook_event_name !== 'PreToolUse') {
      return {
        decision: 'ALLOW',
        policyId: null,
        policyVersionId: null,
        policyName: null,
        ruleId: null,
        reasonCode: 'NO_MATCH',
        reason: null,
        categories: [],
      };
    }

    // Expired policy snapshot fails closed (never silently ALLOW)
    const snap = this.snapshot;
    if (snap.meta.expiresAt && Date.parse(snap.meta.expiresAt) <= this.now()) {
      return {
        decision: 'BLOCK',
        policyId: null,
        policyVersionId: null,
        policyName: null,
        ruleId: null,
        reasonCode: 'POLICY_INVALID',
        reason: SAFE_REASON_MESSAGES.POLICY_INVALID,
        categories: ['POLICY_EXPIRED'],
      };
    }

    const { filePaths, commands, rawText } = extractInspectableInputs(payload.tool_input);
    const toolName = (payload.tool_name ?? '').toLowerCase();

    interface MatchedCandidate {
      policy: ActivePolicyRecord;
      compiledRule: CompiledRule;
      matchKind: 'file' | 'command' | 'generic' | 'scope';
    }

    const matches: MatchedCandidate[] = [];

    for (const compiledPolicy of snap.compiled) {
      for (const compiledRule of compiledPolicy.rules) {
        const matchKind = this.matchCompiledRule(compiledRule, {
          connectorSlug,
          toolName,
          filePaths,
          commands,
          rawText,
          inspectedText: options.inspectedText,
          categories: options.detectedCategories?.map(c => c.toLowerCase()),
          eventType: options.eventType,
        });
        if (matchKind) {
          matches.push({
            policy: compiledPolicy.policy,
            compiledRule,
            matchKind,
          });
        }
      }
    }

    if (matches.length === 0) {
      return {
        decision: 'ALLOW',
        policyId: null,
        policyVersionId: null,
        policyName: null,
        ruleId: null,
        reasonCode: 'NO_MATCH',
        reason: null,
        categories: [],
      };
    }

    // Deterministic precedence:
    // 1. Effect precedence: BLOCK (1) > REQUIRE_APPROVAL (2) > REDACT (3) > WARN (4) > ALLOW (5)
    // 2. Policy priority descending (already preserved in scan order)
    // 3. Rule position ascending (already preserved in scan order)
    matches.sort((a, b) => {
      const effectDiff =
        EFFECT_PRECEDENCE[a.compiledRule.rule.effect] -
        EFFECT_PRECEDENCE[b.compiledRule.rule.effect];
      if (effectDiff !== 0) return effectDiff;
      const priorityDiff = (b.policy.priority ?? 0) - (a.policy.priority ?? 0);
      if (priorityDiff !== 0) return priorityDiff;
      return (a.compiledRule.rule.position ?? 0) - (b.compiledRule.rule.position ?? 0);
    });

    const winner = matches[0]!;
    const { policy, compiledRule, matchKind } = winner;
    const { rule } = compiledRule;
    const category = rule.ruleType.toUpperCase();

    // 1. BLOCK
    if (rule.effect === 'BLOCK') {
      const reasonCode: PolicyReasonCode =
        matchKind === 'command'
          ? 'DANGEROUS_COMMAND_DENIED'
          : matchKind === 'file'
            ? 'SENSITIVE_FILE_DENIED'
            : 'POLICY_MATCH_BLOCKED';
      return {
        decision: 'BLOCK',
        policyId: policy.id,
        policyVersionId: policy.policyVersionId ?? null,
        policyName: policy.name,
        ruleId: rule.id,
        reasonCode,
        reason: this.resolveSafeReason(rule, reasonCode),
        categories: [category],
      };
    }

    // 2. REQUIRE_APPROVAL
    if (rule.effect === 'REQUIRE_APPROVAL') {
      const actionFingerprint = computeActionFingerprint({
        deviceId: this.deviceId,
        connector: connectorSlug,
        toolName,
        toolInput: payload.tool_input,
        policyVersionId: policy.policyVersionId ?? null,
      });

      const approvalCheck = this.approvalService.verifyAndConsume({
        deviceId: this.deviceId,
        connector: connectorSlug,
        actionFingerprint,
        policyId: policy.id,
        policyVersionId: policy.policyVersionId ?? null,
        ruleId: rule.id,
        approvalId: options.approvalId,
        isOffline: options.isOffline,
      });

      if (approvalCheck.authorized) {
        return {
          decision: 'ALLOW',
          policyId: policy.id,
          policyVersionId: policy.policyVersionId ?? null,
          policyName: policy.name,
          ruleId: rule.id,
          reasonCode: 'NO_MATCH',
          reason: null,
          categories: [category],
          approvalId: approvalCheck.approvalId,
          actionFingerprint,
        };
      }

      return {
        decision: 'REQUIRE_APPROVAL',
        policyId: policy.id,
        policyVersionId: policy.policyVersionId ?? null,
        policyName: policy.name,
        ruleId: rule.id,
        reasonCode: approvalCheck.reasonCode,
        reason: SAFE_REASON_MESSAGES[approvalCheck.reasonCode],
        categories: [category],
        approvalId: approvalCheck.approvalId,
        actionFingerprint,
      };
    }

    // 3. REDACT
    if (rule.effect === 'REDACT') {
      const capabilities = resolveConnectorCapabilities(
        connectorSlug,
        this.connectorCapabilities,
      );

      if (!capabilities.canRewriteInput) {
        const fallbackDecision =
          this.redactionFallbackMode === 'warn' ? 'WARN' : 'BLOCK';
        return {
          decision: fallbackDecision,
          policyId: policy.id,
          policyVersionId: policy.policyVersionId ?? null,
          policyName: policy.name,
          ruleId: rule.id,
          reasonCode: 'REDACTION_UNSUPPORTED',
          reason: SAFE_REASON_MESSAGES.REDACTION_UNSUPPORTED,
          categories: [category],
        };
      }

      const rawInput = payload.tool_input ?? {};
      const redactedOutcome = this.redactionService.redactObject(rawInput);

      // Residual verification: ensure zero detector matches and zero rule matches remain
      const residualSecretCheck = this.redactionService.redactObject(
        redactedOutcome.data,
      );
      const redactedInputs = extractInspectableInputs(redactedOutcome.data);
      const residualRuleMatch = this.matchCompiledRule(compiledRule, {
        connectorSlug,
        toolName,
        filePaths: redactedInputs.filePaths,
        commands: redactedInputs.commands,
        rawText: redactedInputs.rawText,
      });

      const hasResidual =
        residualSecretCheck.applied ||
        !redactedOutcome.applied ||
        (residualRuleMatch !== null && compiledRule.genericMatchers.length > 0);

      if (hasResidual) {
        return {
          decision: 'BLOCK',
          policyId: policy.id,
          policyVersionId: policy.policyVersionId ?? null,
          policyName: policy.name,
          ruleId: rule.id,
          reasonCode: 'REDACTION_VERIFICATION_FAILED',
          reason: SAFE_REASON_MESSAGES.REDACTION_VERIFICATION_FAILED,
          categories: [category],
        };
      }

      return {
        decision: 'REDACT',
        policyId: policy.id,
        policyVersionId: policy.policyVersionId ?? null,
        policyName: policy.name,
        ruleId: rule.id,
        reasonCode: 'SECRET_REDACTED',
        reason: SAFE_REASON_MESSAGES.SECRET_REDACTED,
        categories: [category, ...redactedOutcome.matchedRules],
        redactedToolInput: redactedOutcome.data,
        redactedCount: redactedOutcome.redactedCount,
      };
    }

    // 4. WARN
    if (rule.effect === 'WARN') {
      return {
        decision: 'WARN',
        policyId: policy.id,
        policyVersionId: policy.policyVersionId ?? null,
        policyName: policy.name,
        ruleId: rule.id,
        reasonCode: 'POLICY_MATCH_WARNED',
        reason: this.resolveSafeReason(rule, 'POLICY_MATCH_WARNED'),
        categories: [category],
      };
    }

    // 5. ALLOW
    return {
      decision: 'ALLOW',
      policyId: policy.id,
      policyVersionId: policy.policyVersionId ?? null,
      policyName: policy.name,
      ruleId: rule.id,
      reasonCode: 'NO_MATCH',
      reason: null,
      categories: [category],
    };
  }

  private resolveSafeReason(
    rule: ActivePolicyRule,
    reasonCode: PolicyReasonCode,
  ): string {
    const configured =
      typeof rule.actionConfig?.reason === 'string'
        ? rule.actionConfig.reason.trim()
        : '';
    if (configured.length > 0 && configured.length <= 256) {
      return configured;
    }
    return SAFE_REASON_MESSAGES[reasonCode];
  }

  private matchCompiledRule(
    compiled: CompiledRule,
    ctx: {
      connectorSlug: string;
      toolName: string;
      filePaths: string[];
      commands: string[];
      rawText: string;
      inspectedText?: string;
      categories?: string[];
      eventType?: string;
    },
  ): 'file' | 'command' | 'generic' | 'scope' | null {
    if (
      compiled.connectors.length > 0 &&
      !compiled.connectors.includes(ctx.connectorSlug.toLowerCase())
    ) {
      return null;
    }

    if (
      compiled.tools.length > 0 &&
      !compiled.tools.includes(ctx.toolName)
    ) {
      return null;
    }

    if (ctx.categories && compiled.sensitiveTypes.length &&
        !compiled.sensitiveTypes.some(type => ctx.categories?.includes(type))) return null;
    if (ctx.eventType && compiled.eventTypes.length &&
        !compiled.eventTypes.includes(ctx.eventType)) return null;

    for (const matcher of compiled.fileMatchers) {
      for (const fp of ctx.filePaths) {
        if (matcher.test(fp)) return 'file';
      }
      if (matcher.test(ctx.rawText)) return 'file';
    }

    for (const matcher of compiled.commandMatchers) {
      for (const cmd of ctx.commands) {
        if (matcher.test(cmd)) return 'command';
      }
      if (matcher.test(ctx.rawText)) return 'command';
    }

    for (const matcher of compiled.genericMatchers) {
      for (const fp of ctx.filePaths) {
        if (matcher.test(fp)) return 'generic';
      }
      for (const cmd of ctx.commands) {
        if (matcher.test(cmd)) return 'generic';
      }
      if (matcher.test(ctx.rawText) || (ctx.inspectedText !== undefined && matcher.test(ctx.inspectedText))) return 'generic';
    }

    if (
      compiled.fileMatchers.length === 0 &&
      compiled.commandMatchers.length === 0 &&
      compiled.genericMatchers.length === 0 &&
      (compiled.tools.length > 0 || compiled.connectors.length > 0 ||
        (ctx.categories && compiled.sensitiveTypes.length > 0) ||
        (ctx.eventType && compiled.eventTypes.length > 0))
    ) {
      return 'scope';
    }

    return null;
  }
}
