import {
  boundDetectorText,
  isPlaceholderOrRedacted,
  type Detection,
  type Detector,
  type DetectorInput,
} from './detector.interface.js';

const TOKEN_REGEX = /[A-Za-z0-9+/_-]{18,254}={0,2}/g;

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GIT_SHA40_REGEX = /^[0-9a-f]{40}$/;
const PURE_HEX_REGEX = /^[0-9a-f]{32,128}$/i;

const SNAKE_LOWER_REGEX = /^[a-z][a-z0-9]*(?:_[a-z0-9]+){2,}$/;
const KEBAB_LOWER_REGEX = /^[a-z][a-z0-9]*(?:-[a-z0-9]+){2,}$/;
const SCREAMING_SNAKE_REGEX = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+){2,}$/;
const SCREAMING_KEBAB_REGEX = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+){2,}$/;

const SRI_OR_DIGEST_PREFIX_REGEX =
  /(?:sha(?:1|224|256|384|512)|md5|blake2b?|crc32|etag|integrity)[\s"'=:_-]{1,8}$/i;

const SECRET_CONTEXT_BEFORE_REGEX =
  /(?:secret|token|api[_-]?key|password|passwd|private[_-]?key|client[_-]?secret|hmac|signing[_-]?key|master[_-]?key|encryption[_-]?key|credential|bearer)[\s"'=:_-]{1,12}$/i;

const HASH_CONTEXT_BEFORE_REGEX =
  /(?:commit|sha|sha1|sha256|sha512|hash|digest|checksum|integrity|etag|dedupe|dedupekey|fingerprint|revision|rev|ref|objectid|blob)[\s"'=:_-]{1,12}$/i;

const COMMON_FILE_EXTENSION_AFTER_REGEX =
  /^\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|txt|ya?ml|toml|css|scss|html|xml|svg|png|jpe?g|webp|gif|py|go|rs|java|kt|rb|php|sh|sql|lock|map|log|env)\b/i;

const COMMON_PATH_SEGMENT_REGEX =
  /(?:^|\/)(?:src|dist|build|lib|bin|etc|var|tmp|home|users|node_modules|tests?|spec|packages|components|routes|controllers|services|models|utils|helpers|config|assets|public|static|privacy|detection|security|events|queue|policy|backend|frontend|api|v\d+)\//i;

const MIN_TOKEN_LENGTH = 20;
const MIN_ENTROPY = 4.0;

/**
 * Computes Shannon entropy in bits per character for a string.
 */
export function shannonEntropy(value: string): number {
  const len = value.length;
  if (len === 0) return 0;

  const freq = new Map<number, number>();
  for (let i = 0; i < len; i += 1) {
    const code = value.charCodeAt(i);
    freq.set(code, (freq.get(code) ?? 0) + 1);
  }

  let entropy = 0;
  for (const count of freq.values()) {
    const p = count / len;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function getSurroundingChunk(text: string, start: number, end: number): string {
  let left = start;
  while (left > 0 && !/[\s"'`<>()[\]{},;]/.test(text[left - 1]!)) {
    left -= 1;
  }
  let right = end;
  while (right < text.length && !/[\s"'`<>()[\]{},;]/.test(text[right]!)) {
    right += 1;
  }
  return text.slice(left, right);
}

function isUrlOrPathContext(
  token: string,
  text: string,
  start: number,
  end: number,
): boolean {
  const chunk = getSurroundingChunk(text, start, end);

  // Skip URLs (handled by StructuredDetector)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]{1,15}:\/\//.test(chunk) || chunk.includes('://') || chunk.startsWith('git@')) {
    return true;
  }

  // Skip Windows or POSIX paths adjacent to separators or extensions
  const prevChar = start > 0 ? text[start - 1] : '';
  const nextChar = end < text.length ? text[end] : '';
  if (prevChar === '\\' || nextChar === '\\') {
    return true;
  }
  if (COMMON_FILE_EXTENSION_AFTER_REGEX.test(text.slice(end, end + 12))) {
    return true;
  }
  if (token.includes('/')) {
    if (COMMON_PATH_SEGMENT_REGEX.test(token) || COMMON_PATH_SEGMENT_REGEX.test(chunk)) {
      return true;
    }
    // Pure lowercase/hyphenated slash paths like `foo/bar-baz/qux-service` without base64 signs
    if (
      !token.includes('+') &&
      !token.includes('=') &&
      /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+$/.test(token)
    ) {
      const segments = token.split('/');
      const wordLikeSegments = segments.filter((seg) => /^[a-z][a-z0-9._-]{1,}$/i.test(seg));
      if (wordLikeSegments.length >= 2) {
        return true;
      }
    }
  }

  return false;
}

function isInsideRedactedMarker(text: string, start: number, end: number): boolean {
  const windowStart = Math.max(0, start - 16);
  const windowEnd = Math.min(text.length, end + 4);
  const around = text.slice(windowStart, windowEnd);
  return /\[REDACTED(?::[A-Z0-9_:-]+)?\]/i.test(around);
}

function analyzeTokenShape(token: string): {
  charClasses: number;
  lowerCount: number;
  upperCount: number;
  digitCount: number;
  symbolCount: number;
  digitRuns: number;
  hasBase64Punct: boolean;
} {
  let lowerCount = 0;
  let upperCount = 0;
  let digitCount = 0;
  let symbolCount = 0;
  let digitRuns = 0;
  let inDigitRun = false;
  let hasBase64Punct = false;

  for (let i = 0; i < token.length; i += 1) {
    const c = token.charCodeAt(i);
    if (c >= 97 && c <= 122) {
      lowerCount += 1;
      inDigitRun = false;
    } else if (c >= 65 && c <= 90) {
      upperCount += 1;
      inDigitRun = false;
    } else if (c >= 48 && c <= 57) {
      digitCount += 1;
      if (!inDigitRun) {
        digitRuns += 1;
        inDigitRun = true;
      }
    } else {
      symbolCount += 1;
      inDigitRun = false;
      if (c === 43 || c === 47 || c === 61) {
        hasBase64Punct = true;
      }
    }
  }

  const charClasses =
    (lowerCount > 0 ? 1 : 0) +
    (upperCount > 0 ? 1 : 0) +
    (digitCount > 0 ? 1 : 0) +
    (symbolCount > 0 ? 1 : 0);

  return {
    charClasses,
    lowerCount,
    upperCount,
    digitCount,
    symbolCount,
    digitRuns,
    hasBase64Punct,
  };
}

/**
 * Shannon entropy + shape heuristic secret detector (Layer 4).
 * Applies strong hard-negative filters to ignore UUIDs, 40-char git SHAs,
 * hex digests without secret context, SRI hashes, file paths, URLs,
 * and camelCase / PascalCase / snake_case / kebab-case code identifiers.
 */
export class EntropyDetector implements Detector {
  public readonly name = 'entropy';

  public detect(input: DetectorInput): Detection[] {
    if (input.fieldKind === 'file_path' || input.fieldKind === 'url') {
      return [];
    }

    const text = boundDetectorText(input.text, input.maxChars);
    if (text.length < MIN_TOKEN_LENGTH) {
      return [];
    }

    const detections: Detection[] = [];
    const regex = new RegExp(TOKEN_REGEX.source, TOKEN_REGEX.flags);
    let match: RegExpExecArray | null;

    while ((match = regex.exec(text)) !== null) {
      const token = match[0];
      const start = match.index;
      const end = start + token.length;

      if (token.length < MIN_TOKEN_LENGTH) continue;
      if (isInsideRedactedMarker(text, start, end)) continue;
      if (isPlaceholderOrRedacted(token)) continue;
      if (UUID_REGEX.test(token)) continue;

      const beforeWindow = text.slice(Math.max(0, start - 48), start);
      if (SRI_OR_DIGEST_PREFIX_REGEX.test(beforeWindow)) continue;
      if (token.startsWith('sha256-') || token.startsWith('sha384-') || token.startsWith('sha512-')) {
        continue;
      }

      // 40-char lowercase git commit SHAs are always ignored
      if (GIT_SHA40_REGEX.test(token)) continue;

      const hasSecretContext =
        SECRET_CONTEXT_BEFORE_REGEX.test(beforeWindow) &&
        !HASH_CONTEXT_BEFORE_REGEX.test(beforeWindow);

      // Pure hex hashes require explicit secret context (never flag plain digests/dedupe keys)
      if (PURE_HEX_REGEX.test(token)) {
        if (!hasSecretContext) continue;
      }

      if (isUrlOrPathContext(token, text, start, end)) continue;

      // Normal snake_case, kebab-case, SCREAMING_SNAKE_CASE identifiers
      if (
        SNAKE_LOWER_REGEX.test(token) ||
        KEBAB_LOWER_REGEX.test(token) ||
        SCREAMING_SNAKE_REGEX.test(token) ||
        SCREAMING_KEBAB_REGEX.test(token)
      ) {
        continue;
      }

      const shape = analyzeTokenShape(token);
      const letterCount = shape.lowerCount + shape.upperCount;
      if (letterCount === 0) continue;

      // Require mixed character classes
      const isStrongTwoClassNonHex =
        !PURE_HEX_REGEX.test(token) &&
        token.length >= 28 &&
        shape.charClasses === 2 &&
        shape.digitCount >= 6 &&
        shape.digitRuns >= 4;

      if (shape.charClasses < 3 && !isStrongTwoClassNonHex && !PURE_HEX_REGEX.test(token)) {
        continue;
      }

      // Reject camelCase / PascalCase code identifiers containing only 1 isolated number (e.g. Sha256, OAuth2, V2, Iso8601)
      if (!shape.hasBase64Punct && !PURE_HEX_REGEX.test(token)) {
        if (shape.digitCount < 3 || shape.digitRuns < 2) {
          continue;
        }
        if (shape.digitCount / token.length < 0.08 && !hasSecretContext) {
          continue;
        }
      }

      const entropy = shannonEntropy(token);
      if (entropy < MIN_ENTROPY) continue;
      if (isStrongTwoClassNonHex && entropy < 4.2) continue;

      const confidence = Math.min(
        0.9,
        Number(
          (
            0.62 +
            Math.min(0.18, (entropy - MIN_ENTROPY) * 0.15) +
            (hasSecretContext ? 0.1 : 0)
          ).toFixed(2),
        ),
      );

      detections.push({
        category: 'HIGH_ENTROPY_SECRET',
        detector: 'entropy',
        confidence,
        start,
        end,
        ruleId: 'ENTROPY_HIGH_RANDOMNESS_TOKEN',
        severity: hasSecretContext || entropy >= 4.5 ? 'high' : 'medium',
      });
    }

    return detections;
  }
}
