import {
  boundDetectorText,
  isPlaceholderOrRedacted,
  type Detection,
  type Detector,
  type DetectorInput,
} from './detector.interface.js';

const URL_CANDIDATE_REGEX =
  /[a-zA-Z][a-zA-Z0-9+.-]{1,15}:\/\/[^\s"'<>`(){}]+/g;

const SENSITIVE_QUERY_PARAMS = new Set([
  'token',
  'api_key',
  'apikey',
  'api-key',
  'secret',
  'password',
  'passwd',
  'pwd',
  'access_token',
  'accesstoken',
  'access-token',
  'refresh_token',
  'refreshtoken',
  'client_secret',
  'clientsecret',
  'private_key',
  'privatekey',
  'auth_token',
  'authtoken',
  'x-api-key',
  'session_token',
  'webhook_secret',
]);

const CONSERVATIVE_QUERY_PARAMS = new Set(['key', 'auth']);

const BENIGN_KEY_OR_AUTH_VALUES = new Set([
  'name',
  'id',
  'title',
  'date',
  'time',
  'sort',
  'order',
  'asc',
  'desc',
  'page',
  'limit',
  'offset',
  'basic',
  'bearer',
  'oauth',
  'oauth2',
  'saml',
  'oidc',
  'jwt',
  'ldap',
  'sso',
  'public',
  'private',
  'primary',
  'secondary',
  'default',
  'enabled',
  'disabled',
  'required',
  'optional',
  'created_at',
  'updated_at',
  'username',
  'password',
  'email',
]);

const AUTH_HEADER_REGEX =
  /(?:^|[\r\n,{]\s*)(?:["']?Authorization["']?\s*:\s*["']?|\bAuthorization\s*:\s*)(Bearer|Basic|Token|ApiKey|Digest)\s+([^\s"',;\r\n}]+)/gi;

const API_KEY_HEADER_REGEX =
  /(?:^|[\r\n]\s*)(X-Api-Key|X-Auth-Token|X-Access-Token|X-Secret-Key|X-Webhook-Token|Api-Key)\s*:\s*(['"]?)([^\s'",;\r\n]+)\2/gi;

const CLI_SECRET_FLAG_REGEX =
  /(?:^|[\s;|&(])(--(?:password|passwd|pass|token|secret|api-key|apikey|client-secret|access-token|auth-token|private-key|webhook-secret|db-password))(?:\s*=\s*|\s+)(?:"([^"\r\n]{4,2048})"|'([^'\r\n]{4,2048})'|([^\s"';|&)\r\n]{4,2048}))/gi;

const ENV_LINE_REGEX =
  /(?:^|[\r\n;&|])[\t ]*(?:export[\t ]+)?([A-Z][A-Z0-9_]{2,64})[\t ]*=[\t ]*(?:"([^"\r\n]{4,2048})"|'([^'\r\n]{4,2048})'|([^\s"'#;&|\r\n]{4,2048}))/g;

const SENSITIVE_ENV_KEY_REGEX =
  /(?:^|_)(?:PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|CLIENT_?SECRET|AUTH_?TOKEN|REFRESH_?TOKEN|WEBHOOK_?SECRET|SIGNING_?SECRET|ENCRYPTION_?KEY|MASTER_?KEY|DB_?PASS(?:WORD)?|SERVICE_?ROLE_?KEY|SECRET_?ACCESS_?KEY|CREDENTIAL|CREDENTIALS)$/;

const SENSITIVE_JSON_KEYS = new Set([
  'password',
  'passwd',
  'secret',
  'token',
  'apikey',
  'accesstoken',
  'refreshtoken',
  'privatekey',
  'clientsecret',
  'authtoken',
  'webhooksecret',
  'dbpassword',
  'signingsecret',
  'encryptionkey',
  'masterkey',
  'authorization',
  'xapikey',
  'xauthtoken',
  'xaccesstoken',
  'xsecretkey',
  'xwebhooktoken',
  'bearertoken',
  'sessionsecret',
  'apitoken',
  'servicerolekey',
  'awssecretaccesskey',
  'githubtoken',
  'slacktoken',
  'stripesecret',
  'jwtsecret',
  'secretkey',
  'secretvalue',
]);

const NON_SECRET_JSON_KEY_PREFIX = /^(?:has|is|enable|enabled|require|required|allow|max|min|total|prompt|completion|input|output)/i;
const NON_SECRET_JSON_KEY_SUFFIX = /(?:count|length|type|name|field|label|hint|ref|url|uri|endpoint|header|param|expiry|expires|ttl|mode|enabled|required|valid|exists|format|algorithm|version|id|ids)$/i;

const BASE64_CANDIDATE_REGEX = /\b[A-Za-z0-9+/]{24,2048}={0,2}\b/g;

const DECODED_SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-ant-[A-Za-z0-9_-]{12,}\b/,
  /\bsk-(?!ant-)(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{16,}\b/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/,
  /\b(?:sk|rk)_live_[0-9A-Za-z]{16,}\b/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----/,
  /\b(?:postgres|postgresql|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqp|amqps):\/\/[^:\s/@]+:[^@\s/]+@[^\s/]+/i,
  /\bAuthorization\s*:\s*Bearer\s+[A-Za-z0-9._~+/=-]{12,}/i,
  /\b(?:password|secret|api_key|access_token|client_secret|private_key)\s*[:=]\s*['"]?[A-Za-z0-9._~+/=!@#$%^&*-]{8,}['"]?/i,
];

function isSensitiveJsonKey(rawKey: string): boolean {
  const compact = rawKey.toLowerCase().replace(/[_-]/g, '');
  if (SENSITIVE_JSON_KEYS.has(compact)) {
    return true;
  }
  if (NON_SECRET_JSON_KEY_PREFIX.test(rawKey) || NON_SECRET_JSON_KEY_SUFFIX.test(rawKey)) {
    return false;
  }
  return (
    compact.endsWith('password') ||
    compact.endsWith('passwd') ||
    compact.endsWith('secret') ||
    compact.endsWith('apikey') ||
    compact.endsWith('accesstoken') ||
    compact.endsWith('refreshtoken') ||
    compact.endsWith('privatekey') ||
    compact.endsWith('authtoken') ||
    compact.endsWith('apitoken') ||
    compact.endsWith('bearertoken') ||
    compact.endsWith('encryptionkey') ||
    compact.endsWith('masterkey') ||
    compact.endsWith('secretkey')
  );
}

function unescapeJsonFragment(raw: string): string {
  return raw
    .replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex: string) =>
      String.fromCharCode(parseInt(hex, 16)),
    )
    .replace(/\\(["\\/])/g, '$1')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t');
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function isLikelyRedactedFragment(value: string): boolean {
  if (/^\[REDACTED(?::|$)/i.test(value.trim())) {
    return true;
  }
  return isPlaceholderOrRedacted(value);
}

function isPrintableDecodedUtf8(decoded: string): boolean {
  if (!decoded || decoded.length < 12 || decoded.includes('\uFFFD')) {
    return false;
  }
  let printable = 0;
  for (let i = 0; i < decoded.length; i += 1) {
    const code = decoded.charCodeAt(i);
    if (code === 9 || code === 10 || code === 13 || (code >= 32 && code <= 126)) {
      printable += 1;
    }
  }
  return printable / decoded.length >= 0.92;
}

function matchesDecodedSecret(decoded: string): boolean {
  for (const pattern of DECODED_SECRET_PATTERNS) {
    const match = pattern.exec(decoded);
    if (match) {
      if (!isLikelyRedactedFragment(match[0])) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Deterministic structured-format detector (Layer 1).
 * Inspects URLs (userinfo + sensitive query parameters), HTTP authentication headers,
 * CLI secret flags, JSON key-value secrets (including escaped JSON and \uXXXX escapes),
 * KEY=VALUE assignments, and Base64-encoded secrets.
 * Strictly bounded, side-effect-free, and zero-logging.
 */
export class StructuredDetector implements Detector {
  public readonly name = 'structured';

  public detect(input: DetectorInput): Detection[] {
    const text = boundDetectorText(input.text, input.maxChars);
    if (!text) {
      return [];
    }

    const detections: Detection[] = [];

    this.scanUrls(text, detections);
    this.scanHttpHeaders(text, detections);
    this.scanCliFlags(text, detections);
    this.scanJsonKeyValues(text, detections);
    this.scanEscapedJsonKeyValues(text, detections);
    this.scanEnvLines(text, detections);
    this.scanBase64Secrets(text, detections);

    return detections;
  }

  private scanUrls(text: string, detections: Detection[]): void {
    const regex = new RegExp(URL_CANDIDATE_REGEX.source, URL_CANDIDATE_REGEX.flags);
    let match: RegExpExecArray | null;

    while ((match = regex.exec(text)) !== null) {
      let rawUrl = match[0];
      // Trim trailing sentence punctuation without breaking [REDACTED:...]
      while (rawUrl.length > 0 && /[.,;!?]$/.test(rawUrl)) {
        rawUrl = rawUrl.slice(0, -1);
      }

      const urlStart = match.index;
      const schemeEnd = rawUrl.indexOf('://');
      if (schemeEnd < 0) continue;

      const afterSchemeOffset = schemeEnd + 3;
      const authorityEndCandidates = [
        rawUrl.indexOf('/', afterSchemeOffset),
        rawUrl.indexOf('?', afterSchemeOffset),
        rawUrl.indexOf('#', afterSchemeOffset),
      ].filter((idx) => idx >= 0);
      const authorityEnd =
        authorityEndCandidates.length > 0
          ? Math.min(...authorityEndCandidates)
          : rawUrl.length;

      const authority = rawUrl.slice(afterSchemeOffset, authorityEnd);
      const atIdx = authority.lastIndexOf('@');
      if (atIdx > 0) {
        const userinfo = authority.slice(0, atIdx);
        const colonIdx = userinfo.indexOf(':');
        if (colonIdx >= 0) {
          const rawPass = userinfo.slice(colonIdx + 1);
          const decodedPass = safeDecodeURIComponent(rawPass);
          if (
            rawPass.length >= 3 &&
            !isLikelyRedactedFragment(rawPass) &&
            !isLikelyRedactedFragment(decodedPass)
          ) {
            const passStart = urlStart + afterSchemeOffset + colonIdx + 1;
            const passEnd = passStart + rawPass.length;
            detections.push({
              category: 'URL_CREDENTIAL',
              detector: 'structured',
              confidence: 0.96,
              start: passStart,
              end: passEnd,
              ruleId: 'STRUCTURED_URL_USERINFO_PASSWORD',
              severity: 'critical',
            });
          }
        }
      }

      const queryIdx = rawUrl.indexOf('?', afterSchemeOffset);
      if (queryIdx >= 0) {
        const hashIdx = rawUrl.indexOf('#', queryIdx);
        const queryEnd = hashIdx >= 0 ? hashIdx : rawUrl.length;
        let cursor = queryIdx + 1;

        while (cursor < queryEnd) {
          const ampIdx = rawUrl.indexOf('&', cursor);
          const pairEnd = ampIdx >= 0 && ampIdx < queryEnd ? ampIdx : queryEnd;
          const eqIdx = rawUrl.indexOf('=', cursor);

          if (eqIdx > cursor && eqIdx < pairEnd) {
            const paramName = rawUrl.slice(cursor, eqIdx).trim().toLowerCase();
            const rawVal = rawUrl.slice(eqIdx + 1, pairEnd);
            const decodedVal = safeDecodeURIComponent(rawVal);

            const isStrictParam = SENSITIVE_QUERY_PARAMS.has(paramName);
            const isConservativeParam = CONSERVATIVE_QUERY_PARAMS.has(paramName);

            if (isStrictParam || isConservativeParam) {
              const minLen = isConservativeParam ? 8 : 6;
              const benignConservative =
                isConservativeParam &&
                BENIGN_KEY_OR_AUTH_VALUES.has(decodedVal.toLowerCase());

              if (
                rawVal.length >= minLen &&
                !benignConservative &&
                !isLikelyRedactedFragment(rawVal) &&
                !isLikelyRedactedFragment(decodedVal)
              ) {
                const valStart = urlStart + eqIdx + 1;
                const valEnd = valStart + rawVal.length;
                detections.push({
                  category: 'URL_QUERY_SECRET',
                  detector: 'structured',
                  confidence: isStrictParam ? 0.94 : 0.86,
                  start: valStart,
                  end: valEnd,
                  ruleId: 'STRUCTURED_URL_QUERY_SECRET',
                  severity: 'high',
                });
              }
            }
          }

          cursor = pairEnd + 1;
        }
      }
    }
  }

  private scanHttpHeaders(text: string, detections: Detection[]): void {
    const authRegex = new RegExp(AUTH_HEADER_REGEX.source, AUTH_HEADER_REGEX.flags);
    let match: RegExpExecArray | null;

    while ((match = authRegex.exec(text)) !== null) {
      const full = match[0];
      const tokenVal = match[2];
      if (!tokenVal || tokenVal.length < 8 || isLikelyRedactedFragment(tokenVal)) {
        continue;
      }
      const relIdx = full.lastIndexOf(tokenVal);
      if (relIdx < 0) continue;
      const start = match.index + relIdx;
      detections.push({
        category: 'HTTP_AUTH_HEADER',
        detector: 'structured',
        confidence: 0.96,
        start,
        end: start + tokenVal.length,
        ruleId: 'STRUCTURED_HTTP_AUTHORIZATION',
        severity: 'critical',
      });
    }

    const apiKeyRegex = new RegExp(API_KEY_HEADER_REGEX.source, API_KEY_HEADER_REGEX.flags);
    while ((match = apiKeyRegex.exec(text)) !== null) {
      const full = match[0];
      const val = match[3];
      if (!val || val.length < 6 || isLikelyRedactedFragment(val)) {
        continue;
      }
      const relIdx = full.lastIndexOf(val);
      if (relIdx < 0) continue;
      const start = match.index + relIdx;
      detections.push({
        category: 'HTTP_AUTH_HEADER',
        detector: 'structured',
        confidence: 0.95,
        start,
        end: start + val.length,
        ruleId: 'STRUCTURED_HTTP_API_KEY_HEADER',
        severity: 'critical',
      });
    }
  }

  private scanCliFlags(text: string, detections: Detection[]): void {
    const regex = new RegExp(CLI_SECRET_FLAG_REGEX.source, CLI_SECRET_FLAG_REGEX.flags);
    let match: RegExpExecArray | null;

    while ((match = regex.exec(text)) !== null) {
      const full = match[0];
      const val = match[2] ?? match[3] ?? match[4];
      if (!val) continue;
      // Ignore next CLI flag like `--token --help`
      if (match[4] && val.startsWith('-')) continue;
      if (isLikelyRedactedFragment(val)) continue;
      // Avoid matching UI message strings with multiple spaces
      if (/\s{1,}/.test(val) && val.split(/\s+/).length >= 3) continue;

      const relIdx = full.lastIndexOf(val);
      if (relIdx < 0) continue;
      const start = match.index + relIdx;
      detections.push({
        category: 'CLI_SECRET',
        detector: 'structured',
        confidence: 0.93,
        start,
        end: start + val.length,
        ruleId: 'STRUCTURED_CLI_SECRET_FLAG',
        severity: 'high',
      });
    }
  }

  private scanJsonKeyValues(text: string, detections: Detection[]): void {
    // Linear-time scanner for JSON `"key": "value"` pairs (avoids regex backtracking on escaped quotes)
    let i = 0;
    const len = text.length;

    while (i < len) {
      const keyQuoteStart = text.indexOf('"', i);
      if (keyQuoteStart < 0) break;

      // Skip escaped quotes `\"` (handled by scanEscapedJsonKeyValues)
      if (keyQuoteStart > 0 && text[keyQuoteStart - 1] === '\\') {
        i = keyQuoteStart + 1;
        continue;
      }

      const keyQuoteEnd = this.findClosingQuote(text, keyQuoteStart + 1, 80);
      if (keyQuoteEnd < 0) {
        i = keyQuoteStart + 1;
        continue;
      }

      const keyName = text.slice(keyQuoteStart + 1, keyQuoteEnd);
      let cursor = keyQuoteEnd + 1;
      while (cursor < len && (text[cursor] === ' ' || text[cursor] === '\t' || text[cursor] === '\r' || text[cursor] === '\n')) {
        cursor += 1;
      }

      if (text[cursor] !== ':') {
        i = keyQuoteEnd + 1;
        continue;
      }
      cursor += 1;

      while (cursor < len && (text[cursor] === ' ' || text[cursor] === '\t' || text[cursor] === '\r' || text[cursor] === '\n')) {
        cursor += 1;
      }

      if (text[cursor] !== '"') {
        i = cursor;
        continue;
      }

      const valStart = cursor + 1;
      const valEnd = this.findClosingQuote(text, valStart, 4096);
      if (valEnd < 0) {
        i = valStart;
        continue;
      }

      const rawVal = text.slice(valStart, valEnd);
      const hasUnicodeEscape = rawVal.includes('\\u');
      const unescapedVal = rawVal.includes('\\') ? unescapeJsonFragment(rawVal) : rawVal;

      if (isSensitiveJsonKey(keyName)) {
        if (
          unescapedVal.length >= 4 &&
          !isLikelyRedactedFragment(rawVal) &&
          !isLikelyRedactedFragment(unescapedVal) &&
          !this.isBenignProseOrCodeRef(unescapedVal)
        ) {
          // If it's an Authorization: Bearer value, target the token after Bearer
          const bearerMatch = /^(?:Bearer|Basic|Token)\s+([^\s]+)$/i.exec(unescapedVal);
          if (bearerMatch && bearerMatch[1]) {
            if (!isLikelyRedactedFragment(bearerMatch[1])) {
              const tokenRel = rawVal.lastIndexOf(bearerMatch[1]);
              const start = tokenRel >= 0 ? valStart + tokenRel : valStart;
              const end = tokenRel >= 0 ? start + bearerMatch[1].length : valEnd;
              detections.push({
                category: 'HTTP_AUTH_HEADER',
                detector: 'structured',
                confidence: 0.95,
                start,
                end,
                ruleId: 'STRUCTURED_JSON_AUTH_HEADER',
                severity: 'critical',
              });
            }
          } else {
            detections.push({
              category: 'JSON_SECRET',
              detector: 'structured',
              confidence: 0.92,
              start: valStart,
              end: valEnd,
              ruleId: hasUnicodeEscape
                ? 'STRUCTURED_JSON_ESCAPED_SECRET'
                : 'STRUCTURED_JSON_SECRET',
              severity: 'high',
            });
          }
        }
      } else if (
        hasUnicodeEscape &&
        unescapedVal.length >= 12 &&
        matchesDecodedSecret(unescapedVal)
      ) {
        detections.push({
          category: 'JSON_SECRET',
          detector: 'structured',
          confidence: 0.93,
          start: valStart,
          end: valEnd,
          ruleId: 'STRUCTURED_JSON_UNICODE_ESCAPED_SECRET',
          severity: 'high',
        });
      }

      i = valEnd + 1;
    }
  }

  private scanEscapedJsonKeyValues(text: string, detections: Detection[]): void {
    if (!text.includes('\\"')) {
      return;
    }
    const regex = /\\"([A-Za-z0-9_.-]{2,64})\\"\s*:\s*\\"([^"\\\r\n]{4,2048})\\"/g;
    let match: RegExpExecArray | null;

    while ((match = regex.exec(text)) !== null) {
      const keyName = match[1];
      const rawVal = match[2];
      if (!keyName || !rawVal) continue;
      if (!isSensitiveJsonKey(keyName)) continue;

      const unescapedVal = rawVal.includes('\\u') ? unescapeJsonFragment(rawVal) : rawVal;
      if (
        isLikelyRedactedFragment(rawVal) ||
        isLikelyRedactedFragment(unescapedVal) ||
        this.isBenignProseOrCodeRef(unescapedVal)
      ) {
        continue;
      }

      const relIdx = match[0].lastIndexOf(rawVal);
      if (relIdx < 0) continue;
      const start = match.index + relIdx;
      detections.push({
        category: 'JSON_SECRET',
        detector: 'structured',
        confidence: 0.93,
        start,
        end: start + rawVal.length,
        ruleId: 'STRUCTURED_JSON_ESCAPED_SECRET',
        severity: 'high',
      });
    }
  }

  private scanEnvLines(text: string, detections: Detection[]): void {
    const regex = new RegExp(ENV_LINE_REGEX.source, ENV_LINE_REGEX.flags);
    let match: RegExpExecArray | null;

    while ((match = regex.exec(text)) !== null) {
      const full = match[0];
      const key = match[1];
      const val = match[2] ?? match[3] ?? match[4];
      if (!key || !val) continue;
      if (!SENSITIVE_ENV_KEY_REGEX.test(key)) continue;
      if (isLikelyRedactedFragment(val)) continue;
      if (/^\d{1,5}$/.test(val)) continue;

      const relIdx = full.lastIndexOf(val);
      if (relIdx < 0) continue;
      const start = match.index + relIdx;
      detections.push({
        category: 'ENV_SECRET',
        detector: 'structured',
        confidence: 0.91,
        start,
        end: start + val.length,
        ruleId: 'STRUCTURED_ENV_KEY_VALUE',
        severity: 'high',
      });
    }
  }

  private scanBase64Secrets(text: string, detections: Detection[]): void {
    const regex = new RegExp(BASE64_CANDIDATE_REGEX.source, BASE64_CANDIDATE_REGEX.flags);
    let match: RegExpExecArray | null;

    while ((match = regex.exec(text)) !== null) {
      const candidate = match[0];
      if (candidate.length % 4 === 1) continue;
      // Skip pure hex hashes (UUIDs/git SHAs/digests) and pure alphabetic identifiers
      if (/^[0-9a-fA-F]+$/.test(candidate) || /^[A-Za-z]+$/.test(candidate)) {
        continue;
      }
      if (isLikelyRedactedFragment(candidate)) continue;

      let decoded: string;
      try {
        decoded = Buffer.from(candidate, 'base64').toString('utf8');
      } catch {
        continue;
      }

      if (!isPrintableDecodedUtf8(decoded)) continue;
      if (!matchesDecodedSecret(decoded)) continue;

      detections.push({
        category: 'BASE64_SECRET',
        detector: 'structured',
        confidence: 0.94,
        start: match.index,
        end: match.index + candidate.length,
        ruleId: 'STRUCTURED_BASE64_SECRET',
        severity: 'critical',
      });
    }
  }

  private findClosingQuote(text: string, fromIndex: number, maxLen: number): number {
    const limit = Math.min(text.length, fromIndex + maxLen);
    let i = fromIndex;
    while (i < limit) {
      const ch = text[i];
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '"') {
        return i;
      }
      if (ch === '\n' || ch === '\r') {
        return -1;
      }
      i += 1;
    }
    return -1;
  }

  private isBenignProseOrCodeRef(value: string): boolean {
    const trimmed = value.trim();
    // UI prompt / help messages with 3+ words separated by spaces
    if (trimmed.includes(' ') && trimmed.split(/\s+/).length >= 3 && !trimmed.includes('PRIVATE KEY')) {
      return true;
    }
    // Single dotted property access like `config.apiKey` or `req.headers.authorization`
    if (/^(?:config|opts|options|req|request|ctx|this|self|props|state|input|params|settings|vault|secrets)\.[A-Za-z0-9_.]+$/i.test(trimmed)) {
      return true;
    }
    return false;
  }
}
