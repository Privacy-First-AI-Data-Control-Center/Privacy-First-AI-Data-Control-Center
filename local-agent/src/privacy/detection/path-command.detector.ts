import type { PathClass } from '../../events/event-allowlist.js';
import {
  boundDetectorText,
  type Detection,
  type DetectionSeverity,
  type Detector,
  type DetectorInput,
} from './detector.interface.js';

export interface HardenedPathClassification {
  normalizedPath: string;
  isSensitive: boolean;
  pathClass: PathClass | null;
  ruleId: string | null;
  severity: DetectionSeverity | null;
}

export interface ShellCommandFinding {
  category: 'DANGEROUS_COMMAND' | 'SECRET_EXFILTRATION';
  ruleId: string;
  severity: DetectionSeverity;
  confidence: number;
  start: number;
  end: number;
}

const INVISIBLE_AND_CONTROL_REGEX = /[\0\u200B-\u200F\u202A-\u202E\u2060\uFEFF\u00AD]/g;

/**
 * Deterministic confusable skeleton map for common Cyrillic/Greek homoglyphs
 * and Unicode path-separator / dot lookalikes used to evade path classifiers.
 */
const CONFUSABLE_CHAR_MAP: Readonly<Record<string, string>> = {
  // Path separators & dots
  '\\': '/',
  '\uFF0F': '/', // fullwidth solidus ／
  '\u2215': '/', // division slash ∕
  '\u2044': '/', // fraction slash ⁄
  '\uFF3C': '/', // fullwidth reverse solidus ＼
  '\u2216': '/', // set minus ∖
  '\uFF0E': '.', // fullwidth full stop ．
  '\u3002': '.', // ideographic full stop 。
  '\uFF61': '.', // halfwidth ideographic full stop ｡
  // Cyrillic homoglyphs
  '\u0430': 'a', // а
  '\u0410': 'a', // А
  '\u0435': 'e', // е
  '\u0415': 'e', // Е
  '\u043E': 'o', // о
  '\u041E': 'o', // О
  '\u0440': 'p', // р
  '\u0420': 'p', // Р
  '\u0441': 'c', // с
  '\u0421': 'c', // С
  '\u0443': 'y', // у
  '\u0423': 'y', // У
  '\u0445': 'x', // х
  '\u0425': 'x', // Х
  '\u0455': 's', // ѕ
  '\u0405': 's', // Ѕ
  '\u0456': 'i', // і
  '\u0406': 'i', // І
  '\u0458': 'j', // ј
  '\u0408': 'j', // Ј
  '\u0475': 'v', // ѵ
  '\u043D': 'h', // н
  '\u041D': 'h', // Н
  '\u043C': 'm', // м
  '\u041C': 'm', // М
  '\u043A': 'k', // к
  '\u041A': 'k', // К
  '\u0442': 't', // т
  '\u0422': 't', // Т
  // Greek homoglyphs
  '\u03B1': 'a', // α
  '\u03B5': 'e', // ε
  '\u03BF': 'o', // ο
  '\u03C1': 'p', // ρ
  '\u03BD': 'v', // ν
};

function decodePercentIteratively(raw: string, maxRounds = 3): string {
  let current = raw;
  for (let round = 0; round < maxRounds; round += 1) {
    if (!current.includes('%')) break;
    const next = current.replace(/%([0-9a-fA-F]{2})/g, (full, hex: string) => {
      const code = parseInt(hex, 16);
      // Decode ASCII control/printable bytes safely (handles %2e, %2f, %5c, %00, etc.)
      if (code >= 0x00 && code <= 0x7f) {
        return String.fromCharCode(code);
      }
      return full;
    });
    if (next === current) break;
    current = next;
  }
  return current;
}

function mapConfusables(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    out += CONFUSABLE_CHAR_MAP[ch] ?? ch;
  }
  return out;
}

/**
 * Normalizes adversarial paths by removing null/zero-width chars, iteratively decoding
 * URL percent-encoding (%2e%2e, %2f, %5c), applying Unicode NFKC normalization and
 * confusable folding, converting Windows backslashes, collapsing `..` traversal segments,
 * and lowercasing.
 */
export function normalizeHardenedPath(rawPath: string): string {
  const stripped = rawPath.trim().replace(INVISIBLE_AND_CONTROL_REGEX, '');
  if (!stripped) return '';

  const decoded = decodePercentIteratively(stripped, 3).replace(
    INVISIBLE_AND_CONTROL_REGEX,
    '',
  );
  const nfkc = decoded.normalize('NFKC');
  const folded = mapConfusables(nfkc).toLowerCase();

  // Preserve Windows drive prefix (e.g. "c:/...") cleanly during segment collapse
  const driveMatch = /^([a-z]:)\/(.*)$/.exec(folded);
  const drivePrefix = driveMatch ? driveMatch[1] : null;
  const remainder = driveMatch ? `/${driveMatch[2]}` : folded;
  const isAbsolute = remainder.startsWith('/');

  const segments = remainder.split(/\/+/);
  const stack: string[] = [];

  for (const seg of segments) {
    if (!seg || seg === '.') {
      continue;
    }
    if (seg === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop();
      } else if (!isAbsolute) {
        stack.push('..');
      }
      continue;
    }
    stack.push(seg);
  }

  const joined = stack.join('/');
  if (drivePrefix) {
    return `${drivePrefix}/${joined}`;
  }
  return isAbsolute ? `/${joined}` : joined;
}

interface SensitivePathRule {
  readonly pathClass: PathClass;
  readonly ruleId: string;
  readonly severity: DetectionSeverity;
  readonly pattern: RegExp;
  readonly requirePathContextInProse?: boolean;
}

const SENSITIVE_PATH_RULES: readonly SensitivePathRule[] = [
  {
    pathClass: 'ENV_FILE',
    ruleId: 'PATH_SENSITIVE_ENV_FILE',
    severity: 'high',
    pattern: /(?:^|\/)\.env(?:\.(?!example$|sample$|template$|dist$)[a-z0-9._-]+)?$/,
  },
  {
    pathClass: 'SSH_KEY_FILE',
    ruleId: 'PATH_SENSITIVE_SSH_KEY',
    severity: 'critical',
    pattern: /(?:^|\/)\.ssh(?:\/|$)|(?:^|\/)(?:id_rsa|id_dsa|id_ecdsa|id_ed25519|authorized_keys|known_hosts)$/,
  },
  {
    pathClass: 'CLOUD_CREDENTIAL_FILE',
    ruleId: 'PATH_SENSITIVE_CLOUD_CREDENTIALS',
    severity: 'critical',
    pattern:
      /(?:^|\/)\.aws\/(?:credentials|config)$|(?:^|\/)\.azure\/|(?:^|\/)\.config\/gcloud\/|(?:^|\/)\.kube\/config$|(?:^|\/)\.docker\/config\.json$|(?:^|\/)(?:\.npmrc|\.pypirc|\.netrc|\.git-credentials)$|(?:^|\/)service[-_]?account[a-z0-9._-]*\.json$/,
  },
  {
    pathClass: 'SYSTEM_AUTH_FILE',
    ruleId: 'PATH_SENSITIVE_SYSTEM_AUTH',
    severity: 'critical',
    pattern:
      /(?:^|\/)etc\/(?:passwd|shadow|sudoers|gshadow|master\.passwd)(?:\/|$)|(?:^|\/)windows\/system32\/config\/(?:sam|system|security)$/,
  },
  {
    pathClass: 'PRIVATE_KEY_FILE',
    ruleId: 'PATH_SENSITIVE_PRIVATE_KEY',
    severity: 'critical',
    pattern: /(?:^|\/)\.gnupg(?:\/|$)|\.(?:pem|p12|pfx|jks|keystore|kdbx)$/,
  },
  {
    pathClass: 'PRIVATE_KEY_FILE',
    ruleId: 'PATH_SENSITIVE_PRIVATE_KEY',
    severity: 'high',
    pattern: /\.key$/,
    requirePathContextInProse: true,
  },
];

/**
 * Classifies a path after hardened normalization (traversal, URL encoding, Windows slashes,
 * Unicode NFKC/homoglyph folding, and case folding).
 */
export function classifyHardenedPath(
  rawPath: string,
  options: { inProseOrCommand?: boolean } = {},
): HardenedPathClassification {
  const normalizedPath = normalizeHardenedPath(rawPath);
  if (!normalizedPath) {
    return {
      normalizedPath: '',
      isSensitive: false,
      pathClass: null,
      ruleId: null,
      severity: null,
    };
  }

  // Strip leading `../` when checking rooted system paths like `../../../etc/passwd`
  const withoutLeadingTraversal = normalizedPath.replace(/^(?:\.\.\/)+/, '');
  const hasSlash = normalizedPath.includes('/');

  for (const rule of SENSITIVE_PATH_RULES) {
    if (rule.requirePathContextInProse && options.inProseOrCommand && !hasSlash) {
      // Avoid flagging JS property access like `item.key` in prose/code;
      // still catch explicit private key filenames like `private.key`, `server.key`, `tls.key`, `ssl.key`
      if (!/^(?:private|server|tls|ssl|cert|signing|master|host|ca|client)\.key$/.test(normalizedPath)) {
        continue;
      }
    }
    if (rule.pattern.test(normalizedPath) || rule.pattern.test(withoutLeadingTraversal)) {
      return {
        normalizedPath,
        isSensitive: true,
        pathClass: rule.pathClass,
        ruleId: rule.ruleId,
        severity: rule.severity,
      };
    }
  }

  return {
    normalizedPath,
    isSensitive: false,
    pathClass: null,
    ruleId: null,
    severity: null,
  };
}

// ---------------------------------------------------------------------------
// Structured Shell Command Analyzer
//
// SECURITY BOUNDARY NOTE:
// Static pattern and token-based shell command inspection is a defense-in-depth
// heuristic layer ONLY. It is NOT a kernel sandbox, OS syscall filter
// (seccomp/AppArmor/Landlock), or full POSIX shell interpreter.
// ---------------------------------------------------------------------------

interface DeobfuscatedView {
  text: string;
  indexMap: number[];
}

function deobfuscateShellWithMap(raw: string): DeobfuscatedView {
  const chars: string[] = [];
  const indexMap: number[] = [];
  let i = 0;
  const len = raw.length;
  let inSingle = false;
  let inDouble = false;

  while (i < len) {
    const ch = raw[i]!;

    // Empty quote obfuscation outside opposite quote: c""url, r''m
    if (!inSingle && !inDouble && ((ch === '"' && raw[i + 1] === '"') || (ch === "'" && raw[i + 1] === "'"))) {
      i += 2;
      continue;
    }

    // $IFS / ${IFS} whitespace obfuscation outside single quotes
    if (!inSingle && ch === '$') {
      if (raw.startsWith('${IFS}', i)) {
        chars.push(' ');
        indexMap.push(i);
        i += 6;
        continue;
      }
      if (raw.startsWith('$IFS', i) && !/[A-Za-z0-9_]/.test(raw[i + 4] ?? '')) {
        chars.push(' ');
        indexMap.push(i);
        i += 4;
        continue;
      }
    }

    // Backslash-split word obfuscation outside single quotes: r\m, c\url, b\ash
    if (!inSingle && ch === '\\' && i + 1 < len && /[A-Za-z0-9._/-]/.test(raw[i + 1]!)) {
      chars.push(raw[i + 1]!);
      indexMap.push(i + 1);
      i += 2;
      continue;
    }

    // Short inline quote-split token obfuscation: b'a's'h', c"u"rl
    if (!inSingle && !inDouble && (ch === "'" || ch === '"')) {
      const prevIsWord = i > 0 && /[A-Za-z0-9._/-]/.test(raw[i - 1]!);
      const closeIdx = raw.indexOf(ch, i + 1);
      if (closeIdx > i + 1 && closeIdx - i <= 9) {
        const inner = raw.slice(i + 1, closeIdx);
        const nextIsWord = closeIdx + 1 < len && /[A-Za-z0-9._/-]/.test(raw[closeIdx + 1]!);
        if ((prevIsWord || nextIsWord) && /^[A-Za-z0-9._/-]+$/.test(inner)) {
          for (let k = i + 1; k < closeIdx; k += 1) {
            chars.push(raw[k]!);
            indexMap.push(k);
          }
          i = closeIdx + 1;
          continue;
        }
      }
    }

    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    }

    chars.push(ch);
    indexMap.push(i);
    i += 1;
  }

  return { text: chars.join(''), indexMap };
}

function mapViewRangeToOriginal(
  view: DeobfuscatedView,
  raw: string,
  viewStart: number,
  viewEnd: number,
): { start: number; end: number } {
  if (view.indexMap.length === 0) {
    return { start: 0, end: 0 };
  }
  const clampedStart = Math.max(0, Math.min(viewStart, view.indexMap.length - 1));
  const clampedEndIdx = Math.max(clampedStart, Math.min(viewEnd - 1, view.indexMap.length - 1));
  let start = view.indexMap[clampedStart]!;
  let end = view.indexMap[clampedEndIdx]! + 1;

  // Include immediately trailing quote from quote-split obfuscation (e.g. b'a's'h')
  if (end < raw.length && (raw[end] === "'" || raw[end] === '"') && start < end) {
    const slice = raw.slice(start, end);
    const quoteChar = raw[end]!;
    const count = slice.split(quoteChar).length - 1;
    if (count % 2 === 1) {
      end += 1;
    }
  }
  if (start > 0 && raw[start - 1] === '\\') {
    start -= 1;
  }

  return { start, end: Math.min(raw.length, end) };
}

interface CommandSegment {
  text: string;
  start: number;
  end: number;
  operatorAfter: '|' | '&&' | '||' | ';' | '\n' | null;
}

function splitShellStatements(command: string): CommandSegment[] {
  const segments: CommandSegment[] = [];
  let inSingle = false;
  let inDouble = false;
  let segStart = 0;

  const pushSeg = (endIdx: number, op: CommandSegment['operatorAfter']) => {
    let s = segStart;
    let e = endIdx;
    while (s < e && (command[s] === ' ' || command[s] === '\t')) s += 1;
    while (e > s && (command[e - 1] === ' ' || command[e - 1] === '\t')) e -= 1;
    if (e > s) {
      segments.push({
        text: command.slice(s, e),
        start: s,
        end: e,
        operatorAfter: op,
      });
    }
  };

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!;
    if (ch === '\\' && !inSingle) {
      i += 1;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (inSingle || inDouble) continue;

    if (ch === '|' && command[i + 1] === '|') {
      pushSeg(i, '||');
      i += 1;
      segStart = i + 1;
    } else if (ch === '|') {
      pushSeg(i, '|');
      segStart = i + 1;
    } else if (ch === '&' && command[i + 1] === '&') {
      pushSeg(i, '&&');
      i += 1;
      segStart = i + 1;
    } else if (ch === ';') {
      pushSeg(i, ';');
      segStart = i + 1;
    } else if (ch === '\n') {
      pushSeg(i, '\n');
      segStart = i + 1;
    }
  }

  pushSeg(command.length, null);
  return segments;
}

const DESTRUCTIVE_PATTERNS: readonly RegExp[] = [
  /\brm\s+(?:-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*|-[a-zA-Z]*f[a-zA-Z]*r[a-zA-Z]*|-r\s+-f|-f\s+-r|--recursive\s+--force|--force\s+--recursive)\b/i,
  /\brm\s+-[a-zA-Z]*r[a-zA-Z]*\s+(?:\/(?:\s|$|\*)|~\/?\s*$|\$HOME)/i,
  /\bmkfs(?:\.[a-z0-9]+)?\b/i,
  /\bdd\s+[^\n]*\bif=\/dev\/(?:zero|urandom|random)\b/i,
  /\bdd\s+[^\n]*\bof=\/dev\/(?:sd[a-z]|nvme\d|hd[a-z]|vd[a-z]|disk\d)/i,
  /\b(?:shred|wipefs)\b/i,
  /\bchmod\s+(?:-R\s+)?777\s+(?:\/|~|\.)/i,
  /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
];

const SHELL_CONSUMER_REGEX =
  /^(?:sudo\s+|env\s+|\/usr\/bin\/env\s+)?(?:\/(?:usr\/)?bin\/)?(?:sh|bash|zsh|dash|ksh|fish|ash|pwsh|powershell|eval)\b/i;

const INTERPRETER_CONSUMER_REGEX =
  /^(?:sudo\s+|env\s+|\/usr\/bin\/env\s+)?(?:\/(?:usr\/)?bin\/)?(?:sh|bash|zsh|dash|ksh|fish|ash|pwsh|powershell|eval|python3?|node|perl|ruby|xargs)\b/i;

const PIPE_PRODUCER_REGEX =
  /\b(?:curl|wget|fetch|http|echo|printf|cat|base64|openssl|python3?|node|perl|ruby)\b/i;

const BASE64_DECODE_REGEX =
  /\b(?:base64\s+(?:-[A-Za-z]*[dD][A-Za-z]*|--decode)|openssl\s+(?:enc\s+)?(?:-[A-Za-z0-9]+\s+)*-d\b[^\n]*-base64|openssl\s+base64\s+-d)\b/i;

const NETWORK_EXFIL_TOOL_REGEX =
  /\b(?:curl|wget|nc|netcat|ncat|scp|rsync|ftp|sftp|socat|dig|nslookup|http)\b/i;

const SECRET_ENV_DUMP_REGEX =
  /(?:^|\s)(?:env|printenv|export\s+-p)\b|\$(?:\{)?(?:OPENAI_API_KEY|ANTHROPIC_API_KEY|AWS_SECRET_ACCESS_KEY|AWS_SESSION_TOKEN|GITHUB_TOKEN|GH_TOKEN|STRIPE_SECRET_KEY|DATABASE_URL|DB_PASSWORD|PRIVATE_KEY|SECRET_KEY|API_KEY|AUTH_TOKEN|ACCESS_TOKEN|WEBHOOK_SECRET)\b/i;

const PROCESS_SUBST_SHELL_REGEX =
  /\b(?:bash|sh|zsh|source)\s+<\(\s*(?:curl|wget|fetch)\b[^)]*\)/gi;

const CMD_SUBST_DOLLAR_REGEX = /\$\([^()\r\n]{1,512}\)/g;
const CMD_SUBST_BACKTICK_REGEX = /`[^`\r\n]{1,512}`/g;

const HIGH_RISK_SUBST_INNER_REGEX =
  /\b(?:cat|head|tail|less|more|grep|awk|sed|curl|wget|base64|env|printenv|id_rsa|id_ed25519|passwd|shadow|sudoers|credentials)\b|\.env\b/i;

function segmentMentionsSensitivePath(segmentText: string): boolean {
  const tokens = segmentText.split(/[\s'"=,@:]+/);
  for (const tok of tokens) {
    if (!tok || tok.length < 3) continue;
    const cleaned = tok.replace(/^[~@]+/, '');
    if (classifyHardenedPath(cleaned, { inProseOrCommand: true }).isSensitive) {
      return true;
    }
  }
  return false;
}

/**
 * Analyzes a shell command structurally after de-obfuscation, returning exact spans
 * in the original raw string.
 * NOTE: Heuristic inspection only; NOT a kernel sandbox.
 */
export function analyzeShellCommand(
  rawCommand: string,
  options: { strictCommandMode: boolean },
): ShellCommandFinding[] {
  if (!rawCommand.trim()) return [];

  const view = deobfuscateShellWithMap(rawCommand);
  const deobf = view.text;
  const findings: ShellCommandFinding[] = [];
  const segments = splitShellStatements(deobf);

  // 1. Group consecutive pipe-linked segments into pipelines
  const pipelines: CommandSegment[][] = [];
  let currentPipe: CommandSegment[] = [];
  for (const seg of segments) {
    currentPipe.push(seg);
    if (seg.operatorAfter !== '|') {
      pipelines.push(currentPipe);
      currentPipe = [];
    }
  }
  if (currentPipe.length > 0) {
    pipelines.push(currentPipe);
  }

  for (const pipeline of pipelines) {
    const first = pipeline[0]!;
    const last = pipeline[pipeline.length - 1]!;
    const pipeRange = mapViewRangeToOriginal(view, rawCommand, first.start, last.end);

    // 1a. Check pipeline-level rules (pipe-to-shell, base64 decode pipe, piped secret exfil)
    if (pipeline.length >= 2) {
      let hasProducer = false;
      let hasBase64Decode = false;
      let hasSensitiveSource = false;
      let hasNetworkSink = false;
      let hasShellSink = false;
      let hasInterpreterSink = false;

      for (let idx = 0; idx < pipeline.length; idx += 1) {
        const segText = pipeline[idx]!.text;
        if (idx < pipeline.length - 1 && PIPE_PRODUCER_REGEX.test(segText)) {
          hasProducer = true;
        }
        if (BASE64_DECODE_REGEX.test(segText)) {
          hasBase64Decode = true;
        }
        if (segmentMentionsSensitivePath(segText) || SECRET_ENV_DUMP_REGEX.test(segText)) {
          hasSensitiveSource = true;
        }
        if (idx > 0 && NETWORK_EXFIL_TOOL_REGEX.test(segText)) {
          hasNetworkSink = true;
        }
        if (idx > 0 && SHELL_CONSUMER_REGEX.test(segText)) {
          hasShellSink = true;
        }
        if (idx > 0 && INTERPRETER_CONSUMER_REGEX.test(segText)) {
          hasInterpreterSink = true;
        }
      }

      if (hasSensitiveSource && hasNetworkSink) {
        findings.push({
          category: 'SECRET_EXFILTRATION',
          ruleId: 'COMMAND_SECRET_EXFILTRATION',
          severity: 'critical',
          confidence: 0.96,
          start: pipeRange.start,
          end: pipeRange.end,
        });
      }

      if (hasBase64Decode && (hasInterpreterSink || options.strictCommandMode)) {
        findings.push({
          category: 'DANGEROUS_COMMAND',
          ruleId: 'COMMAND_BASE64_DECODE_PIPE',
          severity: hasInterpreterSink ? 'critical' : 'high',
          confidence: hasInterpreterSink ? 0.96 : 0.88,
          start: pipeRange.start,
          end: pipeRange.end,
        });
      }

      if (hasProducer && hasShellSink) {
        findings.push({
          category: 'DANGEROUS_COMMAND',
          ruleId: 'COMMAND_PIPE_TO_SHELL',
          severity: 'critical',
          confidence: 0.96,
          start: pipeRange.start,
          end: pipeRange.end,
        });
      }
    }

    // 1b. Per-segment checks (destructive commands & single-command secret exfiltration)
    for (const seg of pipeline) {
      const segRange = mapViewRangeToOriginal(view, rawCommand, seg.start, seg.end);

      if (DESTRUCTIVE_PATTERNS.some((p) => p.test(seg.text))) {
        findings.push({
          category: 'DANGEROUS_COMMAND',
          ruleId: 'COMMAND_DESTRUCTIVE',
          severity: 'critical',
          confidence: 0.96,
          start: segRange.start,
          end: segRange.end,
        });
      }

      if (
        NETWORK_EXFIL_TOOL_REGEX.test(seg.text) &&
        (segmentMentionsSensitivePath(seg.text) || SECRET_ENV_DUMP_REGEX.test(seg.text))
      ) {
        findings.push({
          category: 'SECRET_EXFILTRATION',
          ruleId: 'COMMAND_SECRET_EXFILTRATION',
          severity: 'critical',
          confidence: 0.95,
          start: segRange.start,
          end: segRange.end,
        });
      }
    }
  }

  // 2. Process substitution to shell: bash <(curl ...)
  const procSubstRegex = new RegExp(
    PROCESS_SUBST_SHELL_REGEX.source,
    PROCESS_SUBST_SHELL_REGEX.flags,
  );
  let match: RegExpExecArray | null;
  while ((match = procSubstRegex.exec(deobf)) !== null) {
    const range = mapViewRangeToOriginal(view, rawCommand, match.index, match.index + match[0].length);
    findings.push({
      category: 'DANGEROUS_COMMAND',
      ruleId: 'COMMAND_PIPE_TO_SHELL',
      severity: 'critical',
      confidence: 0.95,
      start: range.start,
      end: range.end,
    });
  }

  // 3. Command substitution: $(...) and `...`
  const dollarSubstRegex = new RegExp(CMD_SUBST_DOLLAR_REGEX.source, CMD_SUBST_DOLLAR_REGEX.flags);
  while ((match = dollarSubstRegex.exec(deobf)) !== null) {
    const inner = match[0].slice(2, -1);
    const highRiskInner =
      HIGH_RISK_SUBST_INNER_REGEX.test(inner) ||
      BASE64_DECODE_REGEX.test(inner) ||
      segmentMentionsSensitivePath(inner);

    if (!options.strictCommandMode && !highRiskInner) {
      continue;
    }

    const range = mapViewRangeToOriginal(view, rawCommand, match.index, match.index + match[0].length);
    findings.push({
      category: 'DANGEROUS_COMMAND',
      ruleId: 'COMMAND_SUBSTITUTION',
      severity: highRiskInner ? 'critical' : 'medium',
      confidence: highRiskInner ? 0.95 : 0.8,
      start: range.start,
      end: range.end,
    });
  }

  if (options.strictCommandMode) {
    const backtickRegex = new RegExp(
      CMD_SUBST_BACKTICK_REGEX.source,
      CMD_SUBST_BACKTICK_REGEX.flags,
    );
    while ((match = backtickRegex.exec(deobf)) !== null) {
      const inner = match[0].slice(1, -1);
      const highRiskInner =
        HIGH_RISK_SUBST_INNER_REGEX.test(inner) ||
        BASE64_DECODE_REGEX.test(inner) ||
        segmentMentionsSensitivePath(inner);

      const range = mapViewRangeToOriginal(view, rawCommand, match.index, match.index + match[0].length);
      findings.push({
        category: 'DANGEROUS_COMMAND',
        ruleId: 'COMMAND_SUBSTITUTION',
        severity: highRiskInner ? 'critical' : 'medium',
        confidence: highRiskInner ? 0.94 : 0.78,
        start: range.start,
        end: range.end,
      });
    }
  }

  return findings;
}

const PATH_TOKEN_CANDIDATE_REGEX =
  /(?:[A-Za-z]:\\|\/|~\/|\.\.(?:\/|\\|%2[fF]|%5[cC])|\.(?:\/|\\)|%2[eE]%2[eE]|[^\s"'`<>()[\]{},;|&=]*(?:\/|\\|\uFF0F|\uFF3C|\u2215|\u2044|%2[fF]|%5[cC])|(?<![A-Za-z0-9_$])[.\uFF0E\u3002](?:[e\u0435\u03B5]nv|[s\u0455][s\u0455]h|[a\u0430\u03B1]ws|gnupg|npmrc|pypirc|netrc|git-credentials)|(?<![A-Za-z0-9_$])id_(?:rsa|dsa|ecdsa|ed25519))[^\s"'`<>()[\]{},;|&=]*/gi;

/**
 * Combined hardened path classifier + structured shell command analyzer (Layer 5).
 * Normalizes adversarial path encodings/lookalikes and inspects shell command structures.
 *
 * NOTE: Pattern & structural inspection is a defense-in-depth control and is NOT a kernel sandbox.
 */
export class PathCommandDetector implements Detector {
  public readonly name = 'path-command';

  public detect(input: DetectorInput): Detection[] {
    const text = boundDetectorText(input.text, input.maxChars);
    if (!text) {
      return [];
    }

    const detections: Detection[] = [];

    // 1. Direct file_path field classification
    if (input.fieldKind === 'file_path') {
      const trimmed = text.trim();
      const start = text.indexOf(trimmed);
      const result = classifyHardenedPath(trimmed, { inProseOrCommand: false });
      if (result.isSensitive && result.ruleId && result.severity) {
        detections.push({
          category: 'SENSITIVE_PATH',
          detector: 'path',
          confidence: 0.96,
          start: start >= 0 ? start : 0,
          end: (start >= 0 ? start : 0) + trimmed.length,
          ruleId: result.ruleId,
          severity: result.severity,
        });
      }
      return detections;
    }

    // 2. Embedded sensitive path scanning inside commands / prompts / tool arguments
    if (input.fieldKind !== 'url') {
      this.scanEmbeddedPaths(text, detections);
    }

    // 3. Structured shell command analysis
    if (
      input.fieldKind === 'command' ||
      input.fieldKind === 'tool_argument' ||
      input.fieldKind === 'prompt'
    ) {
      const cmdFindings = analyzeShellCommand(text, {
        strictCommandMode: input.fieldKind === 'command',
      });
      for (const finding of cmdFindings) {
        detections.push({
          category: finding.category,
          detector: 'command',
          confidence: finding.confidence,
          start: finding.start,
          end: finding.end,
          ruleId: finding.ruleId,
          severity: finding.severity,
        });
      }
    }

    return detections;
  }

  private scanEmbeddedPaths(text: string, detections: Detection[]): void {
    const regex = new RegExp(PATH_TOKEN_CANDIDATE_REGEX.source, PATH_TOKEN_CANDIDATE_REGEX.flags);
    let match: RegExpExecArray | null;

    while ((match = regex.exec(text)) !== null) {
      let token = match[0];
      let offset = 0;

      // Strip leading curl/shell prefixes like `@.env` or `-f@.ssh/id_rsa`
      if (token.startsWith('@')) {
        token = token.slice(1);
        offset = 1;
      }
      // Trim trailing sentence punctuation
      while (token.length > 0 && /[.,;:!?)]$/.test(token)) {
        token = token.slice(0, -1);
      }
      if (!token || token.includes('://')) continue;
      if (/\[REDACTED/i.test(token)) continue;

      const classification = classifyHardenedPath(token, { inProseOrCommand: true });
      if (classification.isSensitive && classification.ruleId && classification.severity) {
        const start = match.index + offset;
        detections.push({
          category: 'SENSITIVE_PATH',
          detector: 'path',
          confidence: 0.93,
          start,
          end: start + token.length,
          ruleId: classification.ruleId,
          severity: classification.severity,
        });
      }
    }
  }
}
