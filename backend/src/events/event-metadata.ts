import { EventAttributes } from './entities/event-attribute.entity.js';

export const POLICY_VERSION = /^v\d{1,16}-[a-f0-9]{16}$/i;
const tools = [
  'Bash',
  'Read',
  'Write',
  'Edit',
  'MultiEdit',
  'NotebookEdit',
  'Glob',
  'Grep',
  'LS',
  'WebFetch',
  'WebSearch',
  'unknown_tool',
];
export const MODEL_CATEGORIES = [
  'AUTH_TOKEN',
  'EMAIL',
  'FINANCIAL_ID',
  'GOV_ID',
  'LOCATION',
  'NETWORK_ID',
  'PASSWORD',
  'PERSON',
  'PHONE',
  'PRIVATE_KEY',
  'SECRET_KEY',
];
export const CODES = {
  inspectionScope: ['file_content', 'tool_arguments', 'not_inspected'],
  modelStatus: ['onnx', 'rules_only', 'failed', 'skipped'],
  enforcement: [
    'deny_requested',
    'monitor_only',
    'not_attempted',
    'rewrite_requested',
  ],
  phase: ['pre_execution', 'completed', 'failed'],
  operation: ['read', 'write', 'edit', 'search', 'execute', 'network', 'tool'],
  pathClass: [
    'ENV_FILE',
    'SSH_KEY_FILE',
    'PRIVATE_KEY_FILE',
    'CLOUD_CREDENTIAL_FILE',
    'SYSTEM_AUTH_FILE',
    'CONFIG_FILE',
    'SOURCE_FILE',
    'OTHER_FILE',
  ],
  hostCategory: [
    'LOCALHOST',
    'PUBLIC_DOCS',
    'CODE_HOSTING',
    'EXTERNAL_API',
    'EXTERNAL_HOST',
    'INVALID_URL',
  ],
  commandRiskLevel: ['normal', 'elevated', 'high'],
  outcome: ['pending', 'success', 'failure'],
  errorCode: [
    'NONE',
    'PERMISSION_DENIED',
    'NOT_FOUND',
    'TIMEOUT',
    'NETWORK_ERROR',
    'VALIDATION_ERROR',
    'TOOL_EXECUTION_FAILED',
  ],
  policyDecision: ['ALLOW', 'WARN', 'REQUIRE_APPROVAL', 'REDACT', 'BLOCK'],
  reasonCode: [
    'NO_MATCH',
    'SENSITIVE_FILE_DENIED',
    'SENSITIVE_WRITE_DENIED',
    'WRITE_SCAN_INCOMPLETE',
    'SENSITIVE_CONTENT_DENIED',
    'READ_SCAN_INCOMPLETE',
    'STRICT_SCOPE_DENIED',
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
  ],

  connector: [
    'claude-code',
    'gemini-cli',
    'cursor',
    'antigravity',
    'codex',
    'hermes',
  ],
  tool: tools,
  toolName: tools,
  hookEventName: [
    'PreToolUse',
    'PostToolUse',
    'PostToolUseFailure',
    'SessionStart',
    'SessionEnd',
    'UserPromptSubmit',
    'Stop',
    'SubagentStop',
    'PreCompact',
    'Notification',
  ],
};
const categories = new Set([
  'SENSITIVE_DATA',
  'EVENT_TYPE',
  'INTEGRATION',
  'POLICY_EXPIRED',
  'SENSITIVE_FILE',
  'DANGEROUS_COMMAND',
  'SECRET_EXFILTRATION',
  'PRIVATE_KEY',
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'GITHUB_TOKEN',
  'AWS_ACCESS_KEY_ID',
  'SLACK_TOKEN',
  'STRIPE_KEY',
  'GOOGLE_API_KEY',
  'JWT_TOKEN',
  'EMAIL_ADDRESS',
  'DB_PASSWORD',
  'PHONE_NUMBER',
  'HIGH_ENTROPY_SECRET',
  'CONTEXT_SECRET',
  'URL_CREDENTIAL',
  'URL_QUERY_SECRET',
  'HTTP_AUTH_HEADER',
  'CLI_SECRET',
  'JSON_SECRET',
  'ENV_SECRET',
  'BASE64_SECRET',
  ...CODES.pathClass,
]);
export const maxima = {
  modelCount: 10000,
  auditMaskCount: 10000,
  modelLatencyMs: 60000,
  contentByteLength: 100000000,
  editCount: 10000,
  offset: 100000000,
  limit: 100000000,
  timeoutMs: 3600000,
  inputKeyCount: 1000,
  redactionCount: 10000,
  evaluationLatencyMs: 60000,
};
export type Metadata = Record<string, string | number | boolean | string[]>;

// Current agents also send exact receipt suffixes in summary. Never retain its text.
export function project(input: Record<string, unknown>, summary = '') {
  const safe: Metadata = {};
  for (const [key, values] of Object.entries(CODES)) {
    const value = input[key];
    if (typeof value === 'string' && values.includes(value)) safe[key] = value;
  }
  const suffix = summary.split(' · ').slice(1);
  if (suffix.at(-1) === 'approval_consumed') {
    suffix.pop();
    safe.reasonCode ??= 'APPROVAL_CONSUMED';
  }
  const version = suffix.at(-1);
  if (version && POLICY_VERSION.test(version)) {
    suffix.pop();
    safe.policyVersion = version;
  }
  if (
    typeof input.policyVersion === 'string' &&
    POLICY_VERSION.test(input.policyVersion)
  )
    safe.policyVersion = input.policyVersion;
  const enforcement = suffix.at(-1);
  if (enforcement && CODES.enforcement.includes(enforcement))
    safe.enforcement ??= enforcement;
  for (const key of ['policyId', 'policyVersionId', 'ruleId']) {
    const n = input[key];
    if (
      typeof n === 'number' &&
      Number.isInteger(n) &&
      n > 0 &&
      n <= 2147483647
    )
      safe[key] = n;
  }
  for (const [key, max] of Object.entries(maxima)) {
    const n = input[key];
    if (typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= max)
      safe[key] = n;
  }
  for (const key of [
    'isSensitivePath',
    'replaceAll',
    'fileContentCaptured',
    'payloadContentCaptured',
    'promptContentCaptured',
  ]) {
    const flag = input[key];
    if (typeof flag === 'boolean') safe[key] = flag;
  }
  if (Array.isArray(input.categories)) {
    const codes = input.categories
      .slice(0, 20)
      .filter((c): c is string => typeof c === 'string' && categories.has(c));
    if (codes.length) safe.categories = [...new Set(codes)];
  }
  const labels = input.modelCategories;
  if (
    Array.isArray(labels) &&
    labels.length <= 20 &&
    labels.every(
      (label) => typeof label === 'string' && MODEL_CATEGORIES.includes(label),
    )
  ) {
    safe.modelCategories = [...new Set(labels)];
  }
  return safe;
}
export function describeEvent(meta: Metadata) {
  const disposition =
    meta.enforcement === 'deny_requested'
      ? 'Deny requested'
      : meta.enforcement === 'rewrite_requested'
        ? 'Rewrite requested'
        : 'Observed';
  return [meta.connector, meta.operation, meta.phase, disposition, meta.outcome]
    .filter(Boolean)
    .join(' · ');
}
export function attributesFor(meta: Metadata) {
  return Object.entries(meta).map(([attributeKey, value]) => {
    const attr = new EventAttributes();
    attr.attributeKey = attributeKey;
    attr.isSensitive = false;
    attr.isRedacted = false;
    attr.valueType = Array.isArray(value) ? 'json' : typeof value;
    if (typeof value === 'number') attr.numericValue = value;
    else if (typeof value === 'boolean') attr.booleanValue = value;
    else
      attr.stringValue =
        typeof value === 'string' ? value : JSON.stringify(value);
    return attr;
  });
}

export function readAttributes(rows: EventAttributes[] = []) {
  const input: Record<string, unknown> = Object.create(null);
  const ids = new Map<string, number>();
  for (const row of rows) {
    if (row.isSensitive || row.isRedacted) continue;
    const key = row.attributeKey;
    if (
      (key === 'categories' || key === 'modelCategories') &&
      row.valueType === 'json' &&
      row.stringValue &&
      row.stringValue.length <= 2048
    ) {
      try {
        input[key] = JSON.parse(row.stringValue);
      } catch {
        continue;
      }
    } else if (row.valueType === 'string') input[key] = row.stringValue;
    else if (row.valueType === 'number') input[key] = row.numericValue;
    else if (row.valueType === 'boolean') input[key] = row.booleanValue;
    else continue;
    ids.set(key, row.id);
  }
  const meta = project(input);
  const attributes = attributesFor(meta);
  for (const attr of attributes) attr.id = ids.get(attr.attributeKey)!;
  return { attributes, summary: describeEvent(meta) };
}

const eventCodes = new Set([
  'ai.session.started',
  'ai.session.ended',
  'ai.prompt.submitted',
  'ai.turn.stopped',
  'ai.subagent.stopped',
  'ai.context.compacting',
  'ai.notification.received',
  'tool.command.started',
  'tool.command.completed',
  'tool.command.failed',
  'file.read',
  'file.write',
  'file.edit',
  'file.search',
  'network.request',
  'tool.call.started',
  'tool.call.completed',
  'tool.call.failed',
]);
export function safeCategory(category: string) {
  return [
    'ai_session',
    'command_execution',
    'file_access',
    'network_access',
    'prompt_interaction',
    'system_notification',
  ].includes(category)
    ? category
    : 'general';
}
export function safeType(code: string, category: string) {
  const normalized = eventCodes.has(code) ? code : 'unknown';
  return {
    code: normalized,
    name: normalized.replace(/[._]/g, ' ').toUpperCase(),
    category: safeCategory(category),
  };
}
export function version(value?: string) {
  return value && /^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(value) ? value : '1.0.0';
}
export function safeSeverity(value?: string) {
  const level = value?.toUpperCase() ?? '';
  return ['INFO', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(level)
    ? level
    : 'INFO';
}
export function safeConfidence(value: string) {
  return [
    'observed',
    'inferred',
    'unavailable',
    'LOW',
    'MEDIUM',
    'HIGH',
  ].includes(value)
    ? value
    : 'unavailable';
}