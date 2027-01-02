export type DetectorKind =
  | 'structured'
  | 'regex'
  | 'context'
  | 'entropy'
  | 'path'
  | 'command';

export type DetectionSeverity = 'low' | 'medium' | 'high' | 'critical';

export type DetectorFieldKind =
  | 'prompt'
  | 'tool_argument'
  | 'file_path'
  | 'command'
  | 'url';

export interface Detection {
  category: string;
  detector: DetectorKind;
  confidence: number;
  start: number;
  end: number;
  ruleId: string;
  severity: DetectionSeverity;
}

export interface DetectorInput {
  text: string;
  fieldKind: DetectorFieldKind;
  locale?: string;
  maxChars: number;
}

export interface Detector {
  readonly name: string;
  detect(input: DetectorInput): Detection[];
}

export const DEFAULT_MAX_CHARS = 32_768;

export const SEVERITY_RANK: Readonly<Record<DetectionSeverity, number>> = {
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

export const DETECTOR_ORDER_RANK: Readonly<Record<DetectorKind, number>> = {
  structured: 1,
  regex: 2,
  context: 3,
  entropy: 4,
  path: 5,
  command: 6,
};

export function boundDetectorText(text: string, maxChars: number): string {
  const limit = Number.isFinite(maxChars) ? Math.max(0, Math.trunc(maxChars)) : DEFAULT_MAX_CHARS;
  return text.length > limit ? text.slice(0, limit) : text;
}

const REDACTED_MARKER_REGEX = /\[REDACTED(?::[A-Z0-9_:-]+)?\]/i;
const ENCODED_REDACTED_MARKER_REGEX = /%5BREDACTED(?:%3A[A-Z0-9_:-]+)?%5D/i;
const ANGLE_PLACEHOLDER_REGEX = /^<[^<>]{1,64}>$/;
const TEMPLATE_VAR_REGEX =
  /^(?:\$\{[^}]{1,128}\}|\{\{[^}]{1,128}\}\}|\$[A-Za-z_][A-Za-z0-9_]{0,63}|%[A-Za-z_][A-Za-z0-9_]{0,63}%)$/;
const MASKED_ONLY_REGEX = /^(?:\*{3,}|x{3,}|•{3,}|\.{3,}|_{3,}|-{3,}|#{3,})$/i;
const ENV_ACCESS_REGEX =
  /^(?:process\.env\.[A-Za-z_][A-Za-z0-9_]*|import\.meta\.env\.[A-Za-z_][A-Za-z0-9_]*|os\.environ(?:\.get)?\([^)]*\)|env\.[A-Za-z_][A-Za-z0-9_]*)$/i;
const PLACEHOLDER_PREFIX_REGEX =
  /^(?:your|my|example|sample|dummy|fake|placeholder|replace|insert|enter|put_your)[_-]/i;

const EXACT_PLACEHOLDER_VALUES = new Set([
  '',
  'null',
  'undefined',
  'none',
  'nil',
  'true',
  'false',
  'yes',
  'no',
  'on',
  'off',
  'n/a',
  'na',
  'todo',
  'tbd',
  'empty',
  'changeme',
  'change-me',
  'change_me',
  'replaceme',
  'replace-me',
  'replace_me',
  'example',
  'sample',
  'dummy',
  'fake',
  'test',
  'testing',
  'placeholder',
  'redacted',
  'masked',
  'hidden',
  'omitted',
  'secret',
  'password',
  'passwd',
  'token',
  'apikey',
  'api_key',
  'api-key',
  'access_token',
  'client_secret',
  'private_key',
  'your_api_key',
  'your-api-key',
  'your_secret',
  'your-secret',
  'your_token',
  'your-token',
  'your_password',
  'your-password',
  'string',
  'number',
  'boolean',
  'object',
  'array',
  'unknown',
  'any',
  'void',
  'never',
  'buffer',
  'dev',
  'local',
  'localhost',
]);

/**
 * Returns true if the extracted candidate value is an already-redacted marker,
 * template variable reference, boolean/null literal, or standard placeholder.
 * Never logs or mutates inputs.
 */
export function isPlaceholderOrRedacted(rawValue: string): boolean {
  const trimmed = rawValue.trim().replace(/^['"`]|['"`]$/g, '').trim();
  if (!trimmed) {
    return true;
  }
  if (REDACTED_MARKER_REGEX.test(trimmed) || ENCODED_REDACTED_MARKER_REGEX.test(trimmed)) {
    return true;
  }
  if (
    ANGLE_PLACEHOLDER_REGEX.test(trimmed) ||
    TEMPLATE_VAR_REGEX.test(trimmed) ||
    MASKED_ONLY_REGEX.test(trimmed) ||
    ENV_ACCESS_REGEX.test(trimmed)
  ) {
    return true;
  }
  const lower = trimmed.toLowerCase();
  if (EXACT_PLACEHOLDER_VALUES.has(lower)) {
    return true;
  }
  if (PLACEHOLDER_PREFIX_REGEX.test(lower)) {
    return true;
  }
  return false;
}
