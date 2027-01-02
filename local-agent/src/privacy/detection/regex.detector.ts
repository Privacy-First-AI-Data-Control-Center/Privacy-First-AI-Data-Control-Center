import {
  boundDetectorText,
  isPlaceholderOrRedacted,
  type Detection,
  type DetectionSeverity,
  type Detector,
  type DetectorInput,
} from './detector.interface.js';

interface CompiledRegexRule {
  readonly ruleId: string;
  readonly category: string;
  readonly severity: DetectionSeverity;
  readonly confidence: number;
  readonly pattern: RegExp;
  readonly validate?: (match: RegExpExecArray, text: string) => boolean;
}

const ASSET_OR_CODE_TLDS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'svg',
  'webp',
  'ico',
  'bmp',
  'avif',
  'css',
  'scss',
  'less',
  'js',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'jsx',
  'map',
  'json',
  'yaml',
  'yml',
  'toml',
  'lock',
  'md',
  'txt',
  'sh',
  'py',
  'go',
  'rs',
  'java',
  'kt',
  'wasm',
]);

const DB_CONNECTION_PASSWORD_REGEX =
  /\b(?:postgres|postgresql|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqp|amqps|mssql|sqlserver):\/\/([^:\s/@"']+):([^@\s/"']+)@([^\s/"']+)/gi;

const PHONE_CONTEXT_REGEX =
  /(?:phone|mobile|cell|tel|telephone|contact|whatsapp|call|sms|hotline|mob|ph|emergency|helpline|fax)(?:[\s_-]*(?:no\.?|number|num|#))?[\s"'`]*[:=\-]?\s*(?:is\s+|at\s+|me\s+at\s+|us\s+at\s+)?['"`]?$/i;

const BD_PHONE_REGEX = /(?<![A-Za-z0-9._])(?:\+?880[-.\s]?|0)1[3-9](?:[-.\s]?\d){8}\b/g;

const INTL_PHONE_REGEX =
  /(?<![A-Za-z0-9._])(?:\+[1-9]\d{0,2}[-.\s]?(?:\(\d{1,4}\)[-.\s]?)?(?:\d[-.\s]?){5,12}\d|\(\d{3}\)[-.\s]?\d{3}[-.\s]?\d{4}|\d{3}[-.\s]\d{3}[-.\s]\d{4})\b/g;

function isValidJwtHeader(token: string): boolean {
  const firstDot = token.indexOf('.');
  if (firstDot <= 0) return false;
  const headerB64 = token.slice(0, firstDot).replace(/-/g, '+').replace(/_/g, '/');
  try {
    const decoded = Buffer.from(headerB64, 'base64').toString('utf8');
    if (!decoded.startsWith('{') || !decoded.endsWith('}')) {
      return false;
    }
    const parsed = JSON.parse(decoded) as Record<string, unknown>;
    return typeof parsed === 'object' && parsed !== null && ('alg' in parsed || 'typ' in parsed || 'kid' in parsed);
  } catch {
    return false;
  }
}

function isLikelyOpenAiKey(matchText: string): boolean {
  if (isPlaceholderOrRedacted(matchText)) return false;
  const body = matchText.slice(3); // after "sk-"
  if (/^(?:proj-|svcacct-|admin-)/.test(body)) {
    const tail = body.replace(/^(?:proj-|svcacct-|admin-)/, '');
    return /[0-9]/.test(tail) || (/[A-Z]/.test(tail) && /[a-z]/.test(tail));
  }
  return /[0-9]/.test(body) || (/[A-Z]/.test(body) && /[a-z]/.test(body));
}

function isValidEmailMatch(match: RegExpExecArray, text: string): boolean {
  const full = match[0];
  if (isPlaceholderOrRedacted(full)) return false;

  const lastDot = full.lastIndexOf('.');
  if (lastDot < 0) return false;
  const tld = full.slice(lastDot + 1).toLowerCase();
  if (ASSET_OR_CODE_TLDS.has(tld)) {
    return false;
  }

  // Avoid matching `pass@db.host.com` inside `postgres://user:pass@db.host.com`
  const prefixWindow = text.slice(Math.max(0, match.index - 64), match.index);
  if (/:\/\/[^\s]*:$/.test(prefixWindow)) {
    return false;
  }

  return true;
}

const PRECOMPILED_RULES: readonly CompiledRegexRule[] = [
  {
    ruleId: 'REGEX_PEM_PRIVATE_KEY',
    category: 'PRIVATE_KEY',
    severity: 'critical',
    confidence: 0.99,
    pattern:
      /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----[\s\S]{0,16384}?-----END (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----/g,
  },
  {
    ruleId: 'REGEX_ANTHROPIC_API_KEY',
    category: 'ANTHROPIC_API_KEY',
    severity: 'critical',
    confidence: 0.99,
    pattern: /\bsk-ant-[A-Za-z0-9_-]{12,}\b/g,
  },
  {
    ruleId: 'REGEX_OPENAI_API_KEY',
    category: 'OPENAI_API_KEY',
    severity: 'critical',
    confidence: 0.98,
    pattern: /\bsk-(?!ant-)(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{16,}\b/g,
    validate: (m) => isLikelyOpenAiKey(m[0]),
  },
  {
    ruleId: 'REGEX_GITHUB_TOKEN',
    category: 'GITHUB_TOKEN',
    severity: 'critical',
    confidence: 0.99,
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  },
  {
    ruleId: 'REGEX_AWS_ACCESS_KEY_ID',
    category: 'AWS_ACCESS_KEY_ID',
    severity: 'critical',
    confidence: 0.97,
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  },
  {
    ruleId: 'REGEX_SLACK_TOKEN',
    category: 'SLACK_TOKEN',
    severity: 'critical',
    confidence: 0.98,
    pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g,
  },
  {
    ruleId: 'REGEX_STRIPE_KEY',
    category: 'STRIPE_KEY',
    severity: 'critical',
    confidence: 0.99,
    pattern: /\b(?:sk|rk)_live_[0-9A-Za-z]{16,}\b/g,
  },
  {
    ruleId: 'REGEX_GOOGLE_API_KEY',
    category: 'GOOGLE_API_KEY',
    severity: 'critical',
    confidence: 0.98,
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g,
  },
  {
    ruleId: 'REGEX_JWT_TOKEN',
    category: 'JWT_TOKEN',
    severity: 'high',
    confidence: 0.97,
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    validate: (m) => isValidJwtHeader(m[0]),
  },
  {
    ruleId: 'REGEX_EMAIL_ADDRESS',
    category: 'EMAIL_ADDRESS',
    severity: 'medium',
    confidence: 0.90,
    pattern: /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}\b/g,
    validate: (m, text) => isValidEmailMatch(m, text),
  },
];

function countDigits(value: string): number {
  let count = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      count += 1;
    }
  }
  return count;
}

function hasPhoneContextBefore(text: string, index: number): boolean {
  const window = text.slice(Math.max(0, index - 64), index);
  return PHONE_CONTEXT_REGEX.test(window);
}

/**
 * Precompiled provider-signature & PII regex detector (Layer 2).
 * All regular expressions are precompiled, bounded, and linear-time (ReDoS-safe).
 * Phone numbers require surrounding phone context so arbitrary numeric IDs are not flagged.
 */
export class RegexDetector implements Detector {
  public readonly name = 'regex';

  public detect(input: DetectorInput): Detection[] {
    const text = boundDetectorText(input.text, input.maxChars);
    if (!text) {
      return [];
    }

    const detections: Detection[] = [];

    for (const rule of PRECOMPILED_RULES) {
      rule.pattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = rule.pattern.exec(text)) !== null) {
        if (rule.validate && !rule.validate(match, text)) {
          continue;
        }
        detections.push({
          category: rule.category,
          detector: 'regex',
          confidence: rule.confidence,
          start: match.index,
          end: match.index + match[0].length,
          ruleId: rule.ruleId,
          severity: rule.severity,
        });
      }
    }

    this.scanDbConnectionPasswords(text, detections);
    this.scanContextValidatedPhones(text, detections);

    return detections;
  }

  private scanDbConnectionPasswords(text: string, detections: Detection[]): void {
    DB_CONNECTION_PASSWORD_REGEX.lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = DB_CONNECTION_PASSWORD_REGEX.exec(text)) !== null) {
      const full = match[0];
      const user = match[1];
      const password = match[2];
      if (!user || !password) continue;
      if (isPlaceholderOrRedacted(password) || /^\[REDACTED(?::|$)/i.test(password)) {
        continue;
      }

      const schemeSep = full.indexOf('://');
      if (schemeSep < 0) continue;
      const passwordOffset = schemeSep + 3 + user.length + 1;
      const start = match.index + passwordOffset;
      detections.push({
        category: 'DB_PASSWORD',
        detector: 'regex',
        confidence: 0.98,
        start,
        end: start + password.length,
        ruleId: 'REGEX_DB_CONNECTION_PASSWORD',
        severity: 'critical',
      });
    }
  }

  private scanContextValidatedPhones(text: string, detections: Detection[]): void {
    // 1. Bangladesh mobile phone numbers (+8801[3-9]... / 01[3-9]...) with phone context
    BD_PHONE_REGEX.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = BD_PHONE_REGEX.exec(text)) !== null) {
      const raw = match[0];
      const digits = countDigits(raw);
      if (digits !== 11 && digits !== 13) continue;
      if (!hasPhoneContextBefore(text, match.index)) continue;

      detections.push({
        category: 'PHONE_NUMBER',
        detector: 'regex',
        confidence: 0.92,
        start: match.index,
        end: match.index + raw.length,
        ruleId: 'REGEX_PHONE_NUMBER_BD',
        severity: 'medium',
      });
    }

    // 2. General international / NANP phone numbers with phone context
    INTL_PHONE_REGEX.lastIndex = 0;
    while ((match = INTL_PHONE_REGEX.exec(text)) !== null) {
      const raw = match[0];
      const digits = countDigits(raw);
      if (digits < 10 || digits > 15) continue;
      // Avoid ISO dates like 2026-11-30
      if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) continue;
      if (!hasPhoneContextBefore(text, match.index)) continue;

      detections.push({
        category: 'PHONE_NUMBER',
        detector: 'regex',
        confidence: 0.89,
        start: match.index,
        end: match.index + raw.length,
        ruleId: 'REGEX_PHONE_NUMBER_INTL',
        severity: 'medium',
      });
    }
  }
}
