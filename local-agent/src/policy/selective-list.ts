import { opendirSync, realpathSync } from 'node:fs';

const sensitive = /secret|sensitive|confidential|private|cred|pass|pwd|auth|cookie|session|token|key|cert|vault|shadow|sudoers|ssh|id_rsa|id_ed25519|id_ecdsa|id_dsa|wallet|netrc|npmrc|kubeconfig|service[-_.]?account/i;
const credential = /(?:^|[._-])(?:env|aws|pem|p12|pfx|ppk|jks|crt|der|gpg|kdbx|sk|rk|pk|gh[pousr]|pat|github_pat|glpat|xox[a-z]|bearer)(?:[._-]|$)|AKIA|ASIA[A-Z0-9]|AIza|eyJ|[a-z0-9]{20}|\d{7}/i;

function visible(name: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(name) && !sensitive.test(name) && !credential.test(name);
}

// Build a bounded snapshot now. The replacement never accesses the filesystem.
export function safeCommand(input: Record<string, unknown>, root: string, fd: number,
  cwd: string | undefined): string | undefined {
  const line = input.CommandLine;
  if (typeof line !== 'string' || line !== input.command || line.length > 4096) return undefined;
  if (!/^\/[a-zA-Z0-9._/-]+$/.test(root) || (cwd !== undefined && cwd !== root)) return undefined;
  for (const key of ['Cwd', 'cwd', 'WorkingDirectory', 'working_directory']) {
    if (Object.hasOwn(input, key) && input[key] !== root) return undefined;
  }
  const absolute = line.endsWith(` ${root}`) || line.endsWith(` ${root}/`);
  if (cwd !== root && input.Cwd !== root && !absolute) return undefined;
  if (line !== 'pwd') {
    const args = line.split(' ');
    if (args.shift() !== 'ls') return undefined;
    if (absolute || args.at(-1) === '.' || args.at(-1) === './') args.pop();
    if (args.length > 4 || !args.every(arg => /^-[alh1]{1,4}$/.test(arg))) return undefined;
  }
  try {
    const pinned = `/proc/self/fd/${fd}`;
    if (realpathSync(pinned) !== root) return undefined;
    if (line === 'pwd') {
      if (root.split('/').some(part => sensitive.test(part) || credential.test(part))) return undefined;
      return `printf '%s\n' '${root}'`;
    }
    const dir = opendirSync(pinned);
    const names: string[] = [];
    try {
      for (let count = 0; ; count++) {
        const entry = dir.readSync();
        if (!entry) break;
        if (count >= 1024) return undefined;
        if ((entry.isFile() || entry.isDirectory()) && visible(entry.name)) names.push(entry.name);
      }
    } finally {
      dir.closeSync();
    }
    return names.length ? `printf '%s\n' ${names.sort().map(name => `'${name}'`).join(' ')}` : "printf ''";
  } catch {
    return undefined;
  }
}
