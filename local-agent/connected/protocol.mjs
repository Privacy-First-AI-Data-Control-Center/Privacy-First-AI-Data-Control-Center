import { createHmac, randomBytes } from 'node:crypto';
import { request } from 'node:http';

export const random = () => randomBytes(32).toString('hex');
export const pipe = (name) =>
  process.platform === 'win32' ? `\\\\.\\pipe\\privacy-${name}` : `\0privacy-${name}`;
export const proof = (key, value) => createHmac('sha256', key).update(value).digest('hex');
export async function bounded(stream, limit = 1048576) {
  let size = 0;
  const chunks = [];
  for await (const chunk of stream) {
    if ((size += chunk.length) > limit) throw Error('Size limit exceeded');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}
const aliases = new Map(
  Object.entries({
    run_command: 'Bash',
    run_shell_command: 'Bash',
    Shell: 'Bash',
    view_file: 'Read',
    read_file: 'Read',
    write_file: 'Write',
    write_to_file: 'Write',
    replace: 'Edit',
    edit_file: 'Edit',
    replace_file_content: 'Edit',
    multi_replace_file_content: 'MultiEdit',
    apply_patch: 'Edit',
    search_file_content: 'Grep',
    list_directory: 'LS',
    glob: 'Glob',
    web_fetch: 'WebFetch',
  }),
);
function normalize(id, data, post) {
  const agy = id === 'antigravity';
  const name = agy ? data.toolCall?.name : data.tool_name;
  const input = agy ? data.toolCall?.args : data.tool_input;
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    typeof name !== 'string' ||
    !name.trim()
  )
    throw Error('Invalid input');
  const args = { ...input };
  const path =
    input.file_path ??
    input.path ??
    input.AbsolutePath ??
    input.TargetFile ??
    input.Path ??
    input.target_file;
  if (path !== undefined) args.file_path = path;
  if (input.CommandLine !== undefined) args.command = input.CommandLine;
  return {
    hook_event_name: post ? 'PostToolUse' : 'PreToolUse',
    tool_name: aliases.get(name) ?? name,
    tool_input: args,
    cwd: data.cwd,
    session_id: data.session_id ?? data.conversation_id ?? data.conversationId,
    tool_use_id: data.tool_use_id ?? data.toolCall?.id,
  };
}
const nativeFields = new Map([
  ['read_file', 'Path'],
  ['write_file', 'Content'],
  ['edit_file', 'Replacement'],
  ['run_command', 'CommandLine'],
]);
function validOverwrite(data, overwrite) {
  const field = nativeFields.get(data?.toolCall?.name);
  const args = data?.toolCall?.args;
  return (
    field !== undefined &&
    (data.hookEventName === undefined || data.hookEventName === 'PreToolUse') &&
    args && typeof args === 'object' && !Array.isArray(args) &&
    Object.hasOwn(args, field) && typeof args[field] === 'string' &&
    overwrite && typeof overwrite === 'object' && !Array.isArray(overwrite) &&
    Object.keys(overwrite).length === 1 && Object.hasOwn(overwrite, field) &&
    typeof overwrite[field] === 'string' && overwrite[field] !== args[field]
  );
}
export function decision(id, code, body, data) {
  if (body.queued === false && !body.duplicate) throw Error('Storage failure');
  if (body.connector !== id || body.hookEventName !== 'PreToolUse') throw Error('Wrong receipt');
  if (Object.hasOwn(body, 'agyOverwrite')) {
    if (
      id === 'antigravity' &&
      code === 200 &&
      body.queued === true &&
      (body.duplicate === undefined || body.duplicate === false) &&
      (body.policyDecision === undefined || body.policyDecision === 'REDACT') &&
      body.status === 'rewrite_requested' &&
      body.decision === 'redact' &&
      body.enforcement === 'rewrite_requested' &&
      !Object.hasOwn(body, 'hookSpecificOutput') &&
      validOverwrite(data, body.agyOverwrite)
    )
      return { overwrite: body.agyOverwrite };
    throw Error('Invalid overwrite receipt');
  }
  if (code === 202 && body.status === 'accepted' && !body.hookSpecificOutput) {
    if (
      body.enforcement === 'monitor_only' &&
      ['BLOCK', 'REQUIRE_APPROVAL', 'REDACT', 'WARN', 'ALLOW'].includes(body.policyDecision)
    )
      return 'monitor';
    if (body.enforcement === 'not_attempted' && ['allow', 'warn'].includes(body.decision))
      return body.decision;
  }
  if (
    code === 200 &&
    body.enforcement === 'deny_requested' &&
    body.hookSpecificOutput?.permissionDecision === 'deny'
  ) {
    if (body.status === 'blocked' && body.decision === 'block') return 'block';
    if (body.status === 'approval_required' && body.decision === 'require_approval') return 'approval';
  }
  // Generic REDACT receipts must never release the original.
  throw Error('Unsupported or malformed response');
}
export async function send(id, data, { port, webhook }, post = false) {
  const body = JSON.stringify(normalize(id, data, post));
  const response = await new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        agent: false,
        path: '/hooks/' + id,
        method: 'POST',
        signal: AbortSignal.timeout(4500),
        headers: { 'x-webhook-token': webhook, 'content-type': 'application/json' },
      },
      resolve,
    );
    req.on('error', reject);
    req.end(body);
  });
  const limit = id === 'antigravity' && !post ? 1048576 : 65536;
  const receipt = JSON.parse(await bounded(response, limit));
  if (post) {
    if (
      response.statusCode === 202 &&
      receipt.status === 'accepted' &&
      receipt.connector === id &&
      receipt.hookEventName === 'PostToolUse'
    )
      return 'observed';
    throw Error('Invalid completion receipt');
  }
  return decision(id, response.statusCode, receipt, data);
}
export function output(id, result, data) {
  if (id === 'antigravity' && validOverwrite(data, result?.overwrite))
    return { decision: 'allow', overwrite: result.overwrite };
  const deny = !['allow', 'warn', 'monitor'].includes(result);
  const reason =
    result === 'block'
      ? 'Denied by local privacy policy.'
      : result === 'approval'
        ? 'Approval required. Review the request before retrying.'
        : 'Privacy check unavailable. Check agent status.';
  if (id === 'cursor')
    return deny
      ? { permission: 'deny', user_message: reason, agent_message: reason }
      : { permission: 'allow' };
  if (id === 'gemini-cli' || id === 'antigravity')
    return deny ? { decision: 'deny', reason } : { decision: 'allow' };
  if (deny)
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
    };
  // An explicit permissionDecision:allow would bypass the client's own approval UI.
  return result === 'warn' ? { systemMessage: 'Privacy policy warning. Review this action.' } : {};
}