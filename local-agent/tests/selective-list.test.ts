import { execFileSync } from 'node:child_process';
import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { safeCommand } from '../src/policy/selective-list.js';

let root: string, fd: number;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'listing-'));
  fd = openSync(root, 'r');
});
afterEach(() => {
  closeSync(fd);
  rmSync(root, { recursive: true, force: true });
});
const request = (command: string) => ({ command, CommandLine: command });
function output(command: string) {
  const replacement = safeCommand(request(command), root, fd, root);
  expect(replacement).toBeDefined();
  return execFileSync('/bin/sh', ['-c', replacement!], { encoding: 'utf8', env: {} });
}

it('prints only public direct names regardless of display flags', () => {
  mkdirSync(join(root, 'src'));
  for (const name of ['README.md', 'index.ts', '.hidden', 'credentials.json', 'my-secret.txt',
    'id_ed25519.pub', 'login.pem', 'token.txt', '«redacted:sk-…»', 'ghp_example', '«redacted:AKIA…»',
    'bad;pwd', 'bad\nline', 'bad name', "bad'quote", '$(pwd)', 'bad%fmt', '-flag']) {
    writeFileSync(join(root, name), 'not for listing');
  }
  symlinkSync('README.md', join(root, 'alias'));
  for (const cmd of ['ls', 'ls -l', 'ls -al .', `ls -la ${root}`, 'ls -a -l']) {
    expect(output(cmd)).toBe('README.md\nindex.ts\nsrc\n');
  }
});

it('matches only the exact home-relative spelling of the pinned project', () => {
  const project = join(root, 'AGY-Privacy-Test', 'workspace');
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, 'public.txt'), 'synthetic');
  writeFileSync(join(project, '.hidden'), '');
  const projectFd = openSync(project, 'r');
  vi.stubEnv('HOME', root);
  try {
    const list = (target: string) => safeCommand(request(`ls -la ${target}`), project, projectFd, undefined);
    const alias = '~/AGY-Privacy-Test/workspace';
    expect(list(alias)).toBe("printf '%s\n' 'public.txt'");
    expect(list(alias + '/')).toBe(list(project));
    for (const target of ['~', '~/other', '~user/AGY-Privacy-Test/workspace', alias + '/..', alias + ';pwd', alias + ' .']) {
      expect(list(target)).toBeUndefined();
    }
    expect(safeCommand(request(`ls -la ${alias}`), project, projectFd, '/')).toBeUndefined();
    expect(safeCommand(request(`ls -la ${alias}`), project, fd, project)).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
    closeSync(projectFd);
  }
});

it('prints the validated root instead of executing pwd in the shell', () => {
  expect(output('pwd')).toBe(`${root}\n`);
  expect(output('ls')).toBe('');
});

it('rejects scope changes, aliases, extra operands, unsupported flags and shell syntax', () => {
  for (const cmd of ['ls -R', 'ls -la -x', 'ls ..', 'ls /', `ls ${root}/../`, 'ls . .', 'ls | pwd',
    'ls\n', 'ls\t-l', 'ls;pwd', 'ls $(pwd)', 'pwd -P', 'pwd && ls']) {
    expect(safeCommand(request(cmd), root, fd, root)).toBeUndefined();
  }
  for (const cmd of ['ls', 'pwd']) {
    const input = request(cmd);
    expect(safeCommand({ ...input, command: 'other' }, root, fd, root)).toBeUndefined();
    expect(safeCommand({ ...input, Cwd: '/' }, root, fd, root)).toBeUndefined();
    expect(safeCommand(input, root, fd, '/')).toBeUndefined();
    expect(safeCommand(input, root, -1, root)).toBeUndefined();
  }
});

it('filters embedded credential markers and refuses a sensitive pwd component', () => {
  for (const name of ['report-sk-demo.txt', 'notes_ghp_demo.md', 'client.pfx.bak', 'id_rsa.pub',
    'apiKey.txt', 'private', 'example.env.local', 'pat_demo.txt', 'xoxb-demo', 'plain.txt']) {
    writeFileSync(join(root, name), 'synthetic');
  }
  expect(output('ls')).toBe('plain.txt\n');
  const child = join(root, 'secret-project');
  mkdirSync(child, { mode: 0o700 });
  const childFd = openSync(child, 'r');
  try {
    expect(safeCommand(request('pwd'), child, childFd, child)).toBeUndefined();
  } finally {
    closeSync(childFd);
  }
});

it('requires a confirmed root for relative commands and bounds listing work', () => {
  expect(safeCommand(request('ls'), root, fd, undefined)).toBeUndefined();
  expect(safeCommand(request('pwd'), root, fd, undefined)).toBeUndefined();
  expect(safeCommand(request(`ls -la ${root}`), root, fd, undefined)).toBeDefined();
  expect(safeCommand({ ...request('pwd'), Cwd: root }, root, fd, undefined)).toBeDefined();
  for (let i = 0; i < 1025; i++) writeFileSync(join(root, `item-${i}`), '');
  expect(safeCommand(request('ls'), root, fd, root)).toBeUndefined();
});
