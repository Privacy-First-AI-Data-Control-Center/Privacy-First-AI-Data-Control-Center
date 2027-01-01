import { activate, deactivate, health, clear, active, tested } from './broker.mjs';
import { execFile } from 'node:child_process';
export { activate, deactivate };
import { catalog, detect } from './inventory.mjs';
import { plan, owned, commit, node, script, state } from './config.mjs';
const all = Object.keys(catalog);
function selected(ids) {
  if (!Array.isArray(ids) || ids.some((id) => !all.includes(id))) throw Error('Invalid selection');
  return [...new Set(ids)];
}
export async function discover() {
  return all.map((id) => {
    const item = detect(id);
    try {
      if (owned(id)) {
        item.scope = 'user';
        if (item.state !== 'unsupported')
          item.state = item.state === 'detected' && plan(id).healthy ? 'configured' : 'broken';
        if (item.state === 'configured') Object.assign(item, health(id));
      }
    } catch {
      item.state = 'broken';
    }
    return item;
  });
}
export async function preview(ids) {
  const lines = [
    'User scope: save private local backups and merge command hooks. Local tool arguments go to the agent for policy checks; sanitized metadata may sync. Actions may be denied, including if the agent stops. Restart clients and approve hook trust prompts. Enforcement unverified.',
  ];
  for (const id of selected(ids)) {
    const { state } = detect(id);
    if (state !== 'detected')
      lines.push(
        `${id}: ${state}` +
          (id === 'hermes'
            ? ' (no dedicated listener route or profile consent adapter)'
            : id === 'codex'
              ? ' (requires CLI 0.180.0)'
              : ''),
      );
    else
      try {
        lines.push(
          `${id}: ${plan(id).healthy ? 'already configured' : 'add/repair tool hooks'}${id === 'codex' ? '; review with /hooks' : ''}`,
        );
      } catch {
        lines.push(`${id}: conflict or missing bundled runtime. Check settings before retrying.`);
      }
  }
  return lines.join('\n');
}
function prepare(id, remove) {
  if (!remove && detect(id).state !== 'detected') throw Error(id + ': missing or unsupported');
  try {
    return plan(id, remove);
  } catch {
    throw Error(
      id +
        ': configuration conflict. Check disabled hooks, invalid JSON, modified entries and bundled runtime.',
    );
  }
}
export async function configure(ids, auth) {
  const chosen = selected(ids);
  if (!chosen.length) throw Error('Select tools first');
  const plans = chosen.map((id) => prepare(id, false));
  await activate(auth);
  commit(plans);
  return 'Configured. Restart clients and review hook trust prompts.';
}
export async function disconnect() {
  deactivate();
  clear();
  commit(all.filter(owned).map((id) => prepare(id, true)));
}

export async function test(ids, auth) {
  const reports = [];
  for (const id of selected(ids)) {
    const item = detect(id);
    if (item.state !== 'detected') {
      reports.push(id + ': ' + item.state);
      continue;
    }
    try {
      if (!owned(id) || !plan(id).healthy) throw Error();
      const data =
        id === 'antigravity'
          ? { toolCall: { name: 'view_file', args: { AbsolutePath: 'privacy-check.txt' } } }
          : id === 'codex'
            ? { tool_name: 'Bash', tool_input: { command: 'echo privacy-check' } }
            : { tool_name: 'Read', tool_input: { file_path: 'privacy-check.txt' } };
      if (!active(auth)) throw Error();
      // Never execute commands parsed from user configuration, even in Test.
      const stdout = await new Promise((resolve, reject) => {
        const child = execFile(
          node,
          [script, state, id, 'probe'],
          {
            windowsHide: true,
            timeout: 7500,
            maxBuffer: 4096,
            env: process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {},
          },
          (error, out) => (error ? reject(error) : resolve(out)),
        );
        child.stdin.on('error', reject);
        child.stdin.end(JSON.stringify(data));
      });
      const { result } = JSON.parse(stdout);
      if (!['allow', 'warn', 'monitor', 'block', 'approval'].includes(result)) throw Error();
      tested(id, true);
      reports.push(
        `${id}: ${result === 'allow' ? 'accepted' : result} (synthetic bridge check, not client verification)`,
      );
    } catch {
      tested(id, false);
      reports.push(id + ': check failed; verify agent and repair hooks.');
    }
  }
  return reports.join('\n');
}
