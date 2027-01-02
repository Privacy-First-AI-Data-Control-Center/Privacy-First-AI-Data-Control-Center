import { auditFields } from './model-audit.js';
import { z } from 'zod';

export const PATH_CLASSES = [
  'ENV_FILE',
  'SSH_KEY_FILE',
  'PRIVATE_KEY_FILE',
  'CLOUD_CREDENTIAL_FILE',
  'SYSTEM_AUTH_FILE',
  'CONFIG_FILE',
  'SOURCE_FILE',
  'OTHER_FILE',
] as const;

export type PathClass = (typeof PATH_CLASSES)[number];

export const HOST_CATEGORIES = [
  'LOCALHOST',
  'PUBLIC_DOCS',
  'CODE_HOSTING',
  'EXTERNAL_API',
  'EXTERNAL_HOST',
  'INVALID_URL',
] as const;

export type HostCategory = (typeof HOST_CATEGORIES)[number];

export const SAFE_ERROR_CODES = [
  'NONE',
  'PERMISSION_DENIED',
  'NOT_FOUND',
  'TIMEOUT',
  'NETWORK_ERROR',
  'VALIDATION_ERROR',
  'TOOL_EXECUTION_FAILED',
] as const;

export type SafeErrorCode = (typeof SAFE_ERROR_CODES)[number];

export const COMMAND_RISK_LEVELS = ['normal', 'elevated', 'high'] as const;
export type CommandRiskLevel = (typeof COMMAND_RISK_LEVELS)[number];

export const POLICY_REASON_CODES = [
  'NO_MATCH',
  'SENSITIVE_FILE_DENIED',
  'SENSITIVE_CONTENT_DENIED',
  'READ_SCAN_INCOMPLETE',
  'STRICT_SCOPE_DENIED',
  'SENSITIVE_WRITE_DENIED',
  'WRITE_SCAN_INCOMPLETE',
  'DANGEROUS_COMMAND_DENIED',
  'SECRET_REDACTED',
  'APPROVAL_REQUIRED',
  'APPROVAL_INVALID',
  'APPROVAL_CONSUMED',
  'REDACTION_UNSUPPORTED',
  'REDACTION_VERIFICATION_FAILED',
  'POLICY_INVALID',
  'POLICY_MATCH_BLOCKED',
  'POLICY_MATCH_WARNED',
] as const;

export type PolicyReasonCode = (typeof POLICY_REASON_CODES)[number];

export const SAFE_REASON_MESSAGES: Record<PolicyReasonCode, string> = {
  NO_MATCH: 'Action allowed by local policy.',
  SENSITIVE_CONTENT_DENIED: 'Sensitive file content detected. Access denied.',
  READ_SCAN_INCOMPLETE: 'The file could not be fully inspected.',
  STRICT_SCOPE_DENIED: 'Operation outside the protected project pilot.',
  SENSITIVE_WRITE_DENIED: 'Strict writes: sensitive tool arguments detected.',
  WRITE_SCAN_INCOMPLETE: 'Strict writes: a complete write could not be inspected.',
  SENSITIVE_FILE_DENIED: 'Access to a protected file category was denied by local privacy policy.',
  DANGEROUS_COMMAND_DENIED: 'High-risk command execution was denied by local privacy policy.',
  SECRET_REDACTED: 'Sensitive data detected and sanitized locally before proceeding.',
  APPROVAL_REQUIRED: 'Action requires explicit one-time approval before execution.',
  APPROVAL_CONSUMED: 'One-time approval consumed.',
  APPROVAL_INVALID: 'Approval token is missing, invalid, expired, or does not match this action.',
  REDACTION_UNSUPPORTED: 'Connector does not support input redaction; action denied in strict mode.',
  REDACTION_VERIFICATION_FAILED: 'Residual sensitive data remained after sanitization; action denied.',
  POLICY_INVALID: 'Policy validation failed; action denied fail-closed.',
  POLICY_MATCH_BLOCKED: 'Action denied by active workspace privacy policy.',
  POLICY_MATCH_WARNED: 'Action triggered a workspace privacy policy warning.',
};

const SOURCE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.c',
  '.cpp',
  '.h',
  '.hpp',
  '.cs',
  '.rb',
  '.php',
  '.sql',
  '.html',
  '.css',
  '.scss',
  '.md',
  '.txt',
  '.sh',
]);

const CONFIG_EXTENSIONS = new Set([
  '.json',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.xml',
  '.conf',
  '.cfg',
  '.properties',
  '.lock',
]);

const TOOL_NAMES = new Set(['Bash', 'Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit',
  'Glob', 'Grep', 'LS', 'WebFetch', 'WebSearch']);
const SAFE_IDENTIFIER_REGEX = /^[A-Za-z0-9._:-]{1,128}$/;
const SAFE_POLICY_NAME_REGEX = /^[A-Za-z0-9 _.,:/()\-&]{1,128}$/;

export function clampNonNegativeInt(
  value: unknown,
  max = 100_000_000,
): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }
  const intVal = Math.trunc(value);
  if (intVal < 0) return 0;
  return Math.min(intVal, max);
}

export function allowlistToolName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || !TOOL_NAMES.has(trimmed)) {
    return trimmed ? 'unknown_tool' : null;
  }
  return trimmed;
}

export function allowlistSafeId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || !SAFE_IDENTIFIER_REGEX.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export function allowlistPolicyName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().slice(0, 128);
  if (!trimmed || !SAFE_POLICY_NAME_REGEX.test(trimmed)) {
    return 'Workspace Privacy Policy';
  }
  return trimmed;
}

/**
 * Classifies a non-sensitive file path purely by extension category.
 * Sensitive path detection is evaluated locally by the caller before calling this helper.
 * Never returns the raw file path or filename.
 */
export function classifyPathByExtension(
  rawPath: string | null | undefined,
  sensitiveClass?: PathClass | null,
): PathClass | null {
  if (!rawPath || !rawPath.trim()) {
    return null;
  }
  if (sensitiveClass) {
    return sensitiveClass;
  }

  const normalized = rawPath.trim().replace(/\\/g, '/').toLowerCase();
  const baseName = normalized.slice(normalized.lastIndexOf('/') + 1);
  const dotIdx = baseName.lastIndexOf('.');
  if (dotIdx > 0) {
    const ext = baseName.slice(dotIdx);
    if (SOURCE_EXTENSIONS.has(ext)) return 'SOURCE_FILE';
    if (CONFIG_EXTENSIONS.has(ext)) return 'CONFIG_FILE';
  }
  return 'OTHER_FILE';
}

/**
 * Classifies a URL into a coarse host category without retaining the URL,
 * hostname, path, or query string parameters.
 */
export function classifyHostCategory(
  rawUrl: string | null | undefined,
): HostCategory | null {
  if (!rawUrl || !rawUrl.trim()) {
    return null;
  }

  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '[::1]'
    ) {
      return 'LOCALHOST';
    }
    if (
      host.startsWith('docs.') ||
      host.startsWith('developer.') ||
      host.endsWith('.readthedocs.io') ||
      host === 'developer.mozilla.org'
    ) {
      return 'PUBLIC_DOCS';
    }
    if (
      host === 'github.com' ||
      host === 'gitlab.com' ||
      host === 'bitbucket.org' ||
      host === 'raw.githubusercontent.com'
    ) {
      return 'CODE_HOSTING';
    }
    if (host.startsWith('api.')) {
      return 'EXTERNAL_API';
    }
    return 'EXTERNAL_HOST';
  } catch {
    return 'INVALID_URL';
  }
}

/**
 * Converts arbitrary raw error text into a bounded static error code.
 * Never returns raw error messages, stack traces, or embedded secrets.
 */
export function sanitizeErrorCode(
  rawError: string | null | undefined,
): SafeErrorCode {
  if (!rawError || !rawError.trim()) {
    return 'NONE';
  }
  const lower = rawError.toLowerCase();
  if (
    lower.includes('eperm') ||
    lower.includes('eacces') ||
    lower.includes('permission') ||
    lower.includes('denied') ||
    lower.includes('forbidden') ||
    lower.includes('unauthorized')
  ) {
    return 'PERMISSION_DENIED';
  }
  if (lower.includes('enoent') || lower.includes('not found')) {
    return 'NOT_FOUND';
  }
  if (lower.includes('timeout') || lower.includes('timed out') || lower.includes('etimedout')) {
    return 'TIMEOUT';
  }
  if (
    lower.includes('econn') ||
    lower.includes('enotfound') ||
    lower.includes('network') ||
    lower.includes('socket')
  ) {
    return 'NETWORK_ERROR';
  }
  if (lower.includes('invalid') || lower.includes('validation') || lower.includes('schema')) {
    return 'VALIDATION_ERROR';
  }
  return 'TOOL_EXECUTION_FAILED';
}

export const SafeEventMetadataSchema = z
  .object({
    tool: z.string().max(64).nullable().optional(),
    phase: z.enum(['pre_execution', 'completed', 'failed']).optional(),
    operation: z
      .enum(['read', 'write', 'edit', 'search', 'execute', 'network', 'tool'])
      .optional(),
    pathClass: z.enum(PATH_CLASSES).nullable().optional(),
    isSensitivePath: z.boolean().optional(),
    contentByteLength: z.number().int().nonnegative().nullable().optional(),
    editCount: z.number().int().nonnegative().optional(),
    replaceAll: z.boolean().optional(),
    offset: z.number().int().nonnegative().nullable().optional(),
    limit: z.number().int().nonnegative().nullable().optional(),
    timeoutMs: z.number().int().nonnegative().nullable().optional(),
    fileContentCaptured: z.boolean().optional(),
    payloadContentCaptured: z.boolean().optional(),
    promptContentCaptured: z.boolean().optional(),
    hostCategory: z.enum(HOST_CATEGORIES).nullable().optional(),
    commandRiskLevel: z.enum(COMMAND_RISK_LEVELS).optional(),
    outcome: z.enum(['pending', 'success', 'failure']).optional(),
    errorCode: z.enum(SAFE_ERROR_CODES).optional(),
    permissionMode: z.string().max(32).nullable().optional(),
    hookEventName: z.string().max(64).optional(),
    toolName: z.string().max(64).nullable().optional(),
    toolUseId: z.string().max(128).nullable().optional(),
    inputKeyCount: z.number().int().nonnegative().optional(),
    enforcement: z.enum(['deny_requested', 'monitor_only', 'not_attempted', 'rewrite_requested']).optional(),
    policyVersion: z.string().regex(/^v\d{1,16}-[a-f0-9]{16}$/i).optional(),
    policyDecision: z
      .enum(['ALLOW', 'WARN', 'REQUIRE_APPROVAL', 'REDACT', 'BLOCK'])
      .optional(),
    policyId: z.number().int().positive().nullable().optional(),
    policyVersionId: z.number().int().positive().nullable().optional(),
    policyName: z.string().max(128).nullable().optional(),
    ruleId: z.number().int().positive().nullable().optional(),
    reasonCode: z.enum(POLICY_REASON_CODES).optional(),
    ...z.object(auditFields).partial().shape,
    categories: z.array(z.string().max(64)).max(20).optional(),
    redactionCount: z.number().int().nonnegative().optional(),
    evaluationLatencyMs: z.number().int().nonnegative().optional(),
  })
  .strict();

export type SafeEventMetadata = z.output<typeof SafeEventMetadataSchema>;

/**
 * Projects arbitrary input into a brand-new, strictly allowlisted SafeEventMetadata object.
 * Any unknown or sensitive field (command, filePath, url, query, workingDirectory,
 * description, pattern, matchedValue, raw error, policyReason, etc.) is dropped by default.
 */
export function projectSafeMetadata(
  input: Record<string, unknown>,
): SafeEventMetadata {
  const projected: Record<string, unknown> = {};

  if ('tool' in input) {
    projected.tool = allowlistToolName(input.tool);
  }
  if (
    input.phase === 'pre_execution' ||
    input.phase === 'completed' ||
    input.phase === 'failed'
  ) {
    projected.phase = input.phase;
  }
  if (
    input.operation === 'read' ||
    input.operation === 'write' ||
    input.operation === 'edit' ||
    input.operation === 'search' ||
    input.operation === 'execute' ||
    input.operation === 'network' ||
    input.operation === 'tool'
  ) {
    projected.operation = input.operation;
  }
  if (
    input.pathClass === null ||
    (typeof input.pathClass === 'string' &&
      (PATH_CLASSES as readonly string[]).includes(input.pathClass))
  ) {
    projected.pathClass = input.pathClass;
  }
  if (typeof input.isSensitivePath === 'boolean') {
    projected.isSensitivePath = input.isSensitivePath;
  }
  if ('contentByteLength' in input) {
    projected.contentByteLength = clampNonNegativeInt(input.contentByteLength);
  }
  if (typeof input.editCount === 'number') {
    const val = clampNonNegativeInt(input.editCount, 10000);
    if (val !== null) projected.editCount = val;
  }
  if (typeof input.replaceAll === 'boolean') {
    projected.replaceAll = input.replaceAll;
  }
  if ('offset' in input) {
    projected.offset = clampNonNegativeInt(input.offset);
  }
  if ('limit' in input) {
    projected.limit = clampNonNegativeInt(input.limit);
  }
  if ('timeoutMs' in input) {
    projected.timeoutMs = clampNonNegativeInt(input.timeoutMs, 3_600_000);
  }
  if (typeof input.fileContentCaptured === 'boolean') {
    projected.fileContentCaptured = input.fileContentCaptured;
  }
  if (typeof input.payloadContentCaptured === 'boolean') {
    projected.payloadContentCaptured = input.payloadContentCaptured;
  }
  if (typeof input.promptContentCaptured === 'boolean') {
    projected.promptContentCaptured = input.promptContentCaptured;
  }
  if (
    input.hostCategory === null ||
    (typeof input.hostCategory === 'string' &&
      (HOST_CATEGORIES as readonly string[]).includes(input.hostCategory))
  ) {
    projected.hostCategory = input.hostCategory;
  }
  if (
    typeof input.commandRiskLevel === 'string' &&
    (COMMAND_RISK_LEVELS as readonly string[]).includes(input.commandRiskLevel)
  ) {
    projected.commandRiskLevel = input.commandRiskLevel;
  }
  if (
    input.outcome === 'pending' ||
    input.outcome === 'success' ||
    input.outcome === 'failure'
  ) {
    projected.outcome = input.outcome;
  }
  if (
    typeof input.errorCode === 'string' &&
    (SAFE_ERROR_CODES as readonly string[]).includes(input.errorCode)
  ) {
    projected.errorCode = input.errorCode;
  }
  if ('permissionMode' in input) {
    const pm = allowlistSafeId(input.permissionMode);
    projected.permissionMode = pm ? pm.slice(0, 32) : null;
  }
  if (typeof input.hookEventName === 'string') {
    const safeHook = allowlistSafeId(input.hookEventName);
    if (safeHook) projected.hookEventName = safeHook.slice(0, 64);
  }
  if ('toolName' in input) {
    projected.toolName = allowlistToolName(input.toolName);
  }
  if ('toolUseId' in input) {
    projected.toolUseId = allowlistSafeId(input.toolUseId);
  }
  if (typeof input.inputKeyCount === 'number') {
    const val = clampNonNegativeInt(input.inputKeyCount, 1000);
    if (val !== null) projected.inputKeyCount = val;
  }
  if (typeof input.policyVersion === 'string' && /^v\d{1,16}-[a-f0-9]{16}$/i.test(input.policyVersion)) {
    projected.policyVersion = input.policyVersion;
  }
  if (['deny_requested', 'monitor_only', 'not_attempted', 'rewrite_requested'].includes(String(input.enforcement))) {
    projected.enforcement = input.enforcement;
  }
  if (
    input.policyDecision === 'ALLOW' ||
    input.policyDecision === 'WARN' ||
    input.policyDecision === 'REQUIRE_APPROVAL' ||
    input.policyDecision === 'REDACT' ||
    input.policyDecision === 'BLOCK'
  ) {
    projected.policyDecision = input.policyDecision;
  }
  if ('policyId' in input) {
    projected.policyId =
      typeof input.policyId === 'number' && Number.isInteger(input.policyId) && input.policyId > 0
        ? input.policyId
        : null;
  }
  if ('policyVersionId' in input) {
    projected.policyVersionId =
      typeof input.policyVersionId === 'number' &&
      Number.isInteger(input.policyVersionId) &&
      input.policyVersionId > 0
        ? input.policyVersionId
        : null;
  }
  if ('policyName' in input) {
    projected.policyName =
      input.policyName === null ? null : allowlistPolicyName(input.policyName);
  }
  if ('ruleId' in input) {
    projected.ruleId =
      typeof input.ruleId === 'number' && Number.isInteger(input.ruleId) && input.ruleId > 0
        ? input.ruleId
        : null;
  }
  if (
    typeof input.reasonCode === 'string' &&
    (POLICY_REASON_CODES as readonly string[]).includes(input.reasonCode)
  ) {
    projected.reasonCode = input.reasonCode;
  }
  if (Array.isArray(input.categories)) {
    const safeCategories = input.categories
      .filter((c): c is string => typeof c === 'string')
      .map((c) => c.trim().toUpperCase())
      .filter((c) => /^[A-Z0-9_:-]{1,64}$/.test(c))
      .slice(0, 20);
    projected.categories = Array.from(new Set(safeCategories));
  }
  if (typeof input.redactionCount === 'number') {
    const val = clampNonNegativeInt(input.redactionCount, 10_000);
    if (val !== null) projected.redactionCount = val;
  }
  if (typeof input.evaluationLatencyMs === 'number') {
    const val = clampNonNegativeInt(input.evaluationLatencyMs, 60_000);
    if (val !== null) projected.evaluationLatencyMs = val;
  }

  const audit=z.object(auditFields).partial().safeParse(input);
  if(audit.success && audit.data.modelStatus) Object.assign(projected,audit.data);
  return SafeEventMetadataSchema.parse(projected);
}