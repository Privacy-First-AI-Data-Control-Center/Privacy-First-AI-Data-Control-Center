import {
  boundDetectorText,
  isPlaceholderOrRedacted,
  type Detection,
  type Detector,
  type DetectorInput,
} from './detector.interface.js';

const CONTEXT_KEY_VALUE_REGEX =
  /(?<![A-Za-z0-9_])((?:[A-Za-z][A-Za-z0-9_-]{0,20}[_-])?(?:password|passwd|secret|api[_-]?key|access[_-]?token|private[_-]?key|client[_-]?secret|db[_-]?password|webhook[_-]?secret|signing[_-]?secret|auth[_-]?token|refresh[_-]?token|encryption[_-]?key|master[_-]?key|service[_-]?role[_-]?key|secret[_-]?key|secret[_-]?access[_-]?key|bearer[_-]?token|apiKey|accessToken|privateKey|clientSecret|dbPassword|webhookSecret|signingSecret|authToken|refreshToken|encryptionKey|masterKey|serviceRoleKey|secretKey|bearerToken|jwtSecret|redisPassword|smtpPassword))(?![A-Za-z0-9_])['"`]?\s*(?:(?::=)|(?<![=!<>])=(?!=)|:(?![/:])|\bis\b)\s*(?:"([^"\r\n]{4,1024})"|'([^'\r\n]{4,1024})'|`([^`\r\n]{4,1024})`|([^\s,;)\]}'"`]{5,512}))/gi;

const NON_SECRET_KEY_PREFIX_REGEX =
  /^(?:has|is|get|set|check|validate|verify|enable|enabled|require|required|allow|min|max|total|format|mask|redact|sanitize)(?:[_-]|[A-Z])/;

const CODE_TYPE_KEYWORDS = new Set([
  'string',
  'number',
  'boolean',
  'unknown',
  'any',
  'void',
  'never',
  'object',
  'symbol',
  'bigint',
  'null',
  'undefined',
  'true',
  'false',
  'buffer',
  'uint8array',
  'promise',
  'record',
  'readonly',
  'partial',
  'required',
  'optional',
  'nullable',
  'default',
  'inherited',
  'configured',
  'provided',
  'missing',
  'invalid',
  'valid',
  'expired',
  'revoked',
]);

const DOTTED_CODE_REF_REGEX = /^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)+$/;
const CAMEL_CASE_VAR_REGEX = /^[a-z]{2,}(?:[A-Z][a-z]+)+$/;
const PASCAL_CASE_TYPE_REGEX = /^[A-Z][a-z]{2,}(?:[A-Z][a-z]+)+$/;
const SCREAMING_ENUM_REGEX = /^[A-Z]{2,}(?:_[A-Z]{2,}){1,5}$/;

function isBenignQuotedValue(val: string): boolean {
  const trimmed = val.trim();
  if (trimmed.length < 5) return true;
  if (isPlaceholderOrRedacted(trimmed)) return true;
  if (/^\[REDACTED(?::|$)/i.test(trimmed)) return true;
  if (trimmed.includes('${') || trimmed.includes('{{')) return true;
  // File paths should be evaluated by PathCommandDetector, not as inline secret strings
  if (/^(?:\.{1,2}\/|\/|~\/|[A-Za-z]:\\)/.test(trimmed) && !trimmed.includes('PRIVATE KEY')) {
    return true;
  }
  // Multi-word UI messages / documentation prose
  if (
    !trimmed.includes('PRIVATE KEY') &&
    trimmed.includes(' ') &&
    trimmed.split(/\s+/).length >= 3
  ) {
    return true;
  }
  if (DOTTED_CODE_REF_REGEX.test(trimmed)) return true;
  if (CODE_TYPE_KEYWORDS.has(trimmed.toLowerCase())) return true;
  return false;
}

function isBenignUnquotedValue(val: string): boolean {
  const trimmed = val.trim();
  if (trimmed.length < 6) return true;
  if (isPlaceholderOrRedacted(trimmed)) return true;
  if (/^\[REDACTED(?::|$)/i.test(trimmed)) return true;
  // Strip trailing TS union/optional chars like `string|` or `string?`
  const cleanedType = trimmed.replace(/[?|&]+$/g, '').toLowerCase();
  if (CODE_TYPE_KEYWORDS.has(cleanedType)) return true;
  if (trimmed.includes('|') && trimmed.split('|').every((p) => CODE_TYPE_KEYWORDS.has(p.trim().toLowerCase()))) {
    return true;
  }
  // Code expressions, function calls, array/index ops, arrow funcs, URLs, paths
  if (/[()[\]{}]|=>|\?\.|\?\?|&&|\|\||:\/\//.test(trimmed)) return true;
  if (/^(?:\.{1,2}\/|\/|~\/|[A-Za-z]:\\)/.test(trimmed)) return true;
  if (DOTTED_CODE_REF_REGEX.test(trimmed)) return true;
  // Pure variable/type/enum identifiers with zero digits and zero secret punctuation
  if (!/[0-9!@#$%^&*+=~]/.test(trimmed)) {
    if (
      CAMEL_CASE_VAR_REGEX.test(trimmed) ||
      PASCAL_CASE_TYPE_REGEX.test(trimmed) ||
      SCREAMING_ENUM_REGEX.test(trimmed) ||
      /^[a-z]{1,10}$/.test(trimmed)
    ) {
      return true;
    }
  }
  return false;
}

function hasStrongSecretShape(value: string): boolean {
  const hasLower = /[a-z]/.test(value);
  const hasUpper = /[A-Z]/.test(value);
  const hasDigit = /[0-9]/.test(value);
  const hasSymbol = /[^A-Za-z0-9]/.test(value);
  const classes =
    (hasLower ? 1 : 0) + (hasUpper ? 1 : 0) + (hasDigit ? 1 : 0) + (hasSymbol ? 1 : 0);
  return value.length >= 12 && classes >= 3;
}

/**
 * Context-aware key/value secret detector (Layer 3).
 * Detects sensitive key assignments across YAML, TOML, prose, JS/TS/Python literals,
 * while excluding standard placeholders, template vars, type annotations, and code refs.
 */
export class ContextDetector implements Detector {
  public readonly name = 'context';

  public detect(input: DetectorInput): Detection[] {
    const text = boundDetectorText(input.text, input.maxChars);
    if (!text) {
      return [];
    }

    const detections: Detection[] = [];
    const regex = new RegExp(CONTEXT_KEY_VALUE_REGEX.source, CONTEXT_KEY_VALUE_REGEX.flags);
    let match: RegExpExecArray | null;

    while ((match = regex.exec(text)) !== null) {
      const full = match[0];
      const key = match[1];
      if (!key || NON_SECRET_KEY_PREFIX_REGEX.test(key)) {
        continue;
      }

      const quotedVal = match[2] ?? match[3] ?? match[4];
      const unquotedVal = match[5];
      const val = quotedVal ?? unquotedVal;
      if (!val) continue;

      if (quotedVal !== undefined) {
        if (isBenignQuotedValue(quotedVal)) continue;
      } else if (unquotedVal !== undefined) {
        if (isBenignUnquotedValue(unquotedVal)) continue;
      }

      const relIdx = full.lastIndexOf(val);
      if (relIdx < 0) continue;
      const start = match.index + relIdx;
      const strong = hasStrongSecretShape(val);

      detections.push({
        category: 'CONTEXT_SECRET',
        detector: 'context',
        confidence: strong ? 0.90 : 0.84,
        start,
        end: start + val.length,
        ruleId: 'CONTEXT_KEY_VALUE_SECRET',
        severity: 'high',
      });
    }

    return detections;
  }
}
