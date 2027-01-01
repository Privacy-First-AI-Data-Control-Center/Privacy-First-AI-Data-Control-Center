import type { ClaudeCodeHookPayload } from '../connectors/claude-code/hook-handler.js';
import type { Report } from '../events/model-audit.js';

export type WriteDenial = 'WRITE_SCAN_INCOMPLETE' | 'SENSITIVE_WRITE_DENIED';

const targets = ['file_path', 'path', 'AbsolutePath', 'TargetFile', 'Path', 'target_file'];
const bodies = ['content', 'Content', 'FileContent', 'CodeContent'];
const known = new Set([...targets, ...bodies, 'Overwrite', 'IsArtifact', 'Description', 'EmptyFile']);

// Only canonical file mutations from the connector protocol. No filesystem access.
export function writeDenial(
  payload: ClaudeCodeHookPayload,
  audit: Report,
  categories: readonly string[],
  incomplete: boolean,
): WriteDenial | undefined {
  if (payload.hook_event_name !== 'PreToolUse') return;
  const tool = payload.tool_name?.toLowerCase();
  if (!tool || !['write', 'edit', 'multiedit', 'notebookedit'].includes(tool)) return;
  if (incomplete || audit.modelStatus !== 'onnx') return 'WRITE_SCAN_INCOMPLETE';
  if (categories.length || audit.modelCategories.length || audit.modelCount || audit.auditMaskCount) {
    return 'SENSITIVE_WRITE_DENIED';
  }
  // A patch is not proof of the resulting bytes. Never reconstruct from an untrusted path.
  const input = payload.tool_input ?? {};
  // The bridge retains the client's original field when it adds file_path.
  // target_file alone is not visible to the policy engine; require its canonical alias.
  if ((Object.hasOwn(input, 'EmptyFile') && input.EmptyFile !== false) ||
      (Object.hasOwn(input, 'Overwrite') && typeof input.Overwrite !== 'boolean') ||
      (Object.hasOwn(input, 'IsArtifact') && typeof input.IsArtifact !== 'boolean') ||
      (Object.hasOwn(input, 'Description') && typeof input.Description !== 'string')) {
    return 'WRITE_SCAN_INCOMPLETE';
  }
  const keys = Object.keys(input);
  const paths = keys.filter(key => targets.includes(key));
  const target = input.file_path ?? input.TargetFile ?? input.path ?? input.AbsolutePath ?? input.Path;
  if (keys.some(key => !known.has(key)) || !paths.length ||
      typeof target !== 'string' || !target.trim() || target !== target.trim() ||
      [...target].some(ch => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127) ||
      paths.some(key => input[key] !== target)) {
    return 'WRITE_SCAN_INCOMPLETE';
  }
  const fields = keys.filter(key => bodies.includes(key));
  const content = fields.length === 1 ? input[fields[0]!] : undefined;
  if (tool !== 'write' || typeof content !== 'string' || content.includes('\0')) {
    return 'WRITE_SCAN_INCOMPLETE';
  }
  return undefined;
}