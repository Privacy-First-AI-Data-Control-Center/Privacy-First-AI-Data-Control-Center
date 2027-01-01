# Connected command hooks (user scope)

Package `tools`, `inventory`, `config`, `bridge`, `broker`, `protocol` (.mjs) next to `../bin/node` or `../bin/node.exe`. Desktop sets `PFAI_STATE_DIR` to private per-user data **before import**. On each listener start call `await tools.activate({port:server.server.address().port,webhook:profile.webhook})` and deactivate before shutdown. Do not put the webhook in the command or settings. The broker holds it in memory; a per-start private file authenticates the local named pipe (Windows) or abstract socket (Linux). The child validates the broker before sending arguments. The broker only forwards known sources to the configured loopback listener, without redirects. Same-user malware can modify hooks or access IPC state. This is not OS isolation.

## Support and verification boundary

| ID | User configuration / version | Command bridge |
|---|---|---|
| claude-code | `.claude/settings.json` or `CLAUDE_CONFIG_DIR` | PreToolUse denial via `permissionDecision`; PostToolUse receipt. No automatic permission grant. Not the separate strict Linux profile. |
| gemini-cli | `.gemini/settings.json` | BeforeTool decision deny; AfterTool receipt. |
| cursor | `.cursor/hooks.json` v1 | preToolUse permission deny, failClosed requested. Local desktop only. |
| antigravity | `.gemini/config/hooks.json` | Named PreToolUse regex group; toolCall args; decision deny. |
| codex | `CODEX_HOME/hooks.json` or `.codex/hooks.json`; **0.180.0 only** | PreToolUse denial, PostToolUse receipt; review `/hooks` trust. Unknown/upgraded versions unsupported. Shell arguments are not a trace of filesystem operations. |
| hermes | install-stamp baseVersion **1.1.2** inspected (not the older project version) | Unsupported here: Hermes has `pre_tool_call` and profile-specific command consent (`agent/shell_hooks/{wire,consent}.py`), but this listener has no `/hooks/hermes`. Never mislabel these events or edit profile YAML/trust. |

Discovery checks PATH, user install directories and app/package metadata, never executes clients. Unknown version = null. First four adapters target the documented hooks, **not** verified client releases. Unsupported client settings, policies, disabled hooks, alternate profiles, trust prompts, crashes and client-side timeouts can bypass protection. A changed Codex version needs review or disconnect (a previously installed hook requests denial when incompatible). No input rewriting or verification of actual prevention. On server `monitor_only` the command passes through; `deny_requested` includes pending approval. Retry the same action after approval; no local replay. Unsupported rewrites and invalid responses fail closed in the running pre-hook. `monitoring` means live command receipt during this process, not proof of protection. A synthetic Test can queue a harmless event but does not set lastEvent or verified.

## Operation and checks

Preview only selected tools, confirm in desktop, configure, restart clients and approve hook trust there. Backups can contain other settings: keep state private. The installer rejects malformed, duplicate, disabled and linked destinations; edits use same-directory replacement, original backups and per-entry ownership manifests. Close competing editors. Repair remerges missing entries. Resolve modified owned commands manually before retrying disconnect. Disconnect restores unchanged files byte-for-byte or removes exact owned entries while retaining later edits. Restart clients after removal.

Run `node --import tsx --test connected/checks.mjs desktop/tests/worker.test.mjs` from local-agent on Linux. Synthetic isolated fixtures run installed commands with scripted stdin, a real authenticated Fastify listener, actual policy engine and queue. No AI client is launched. Separately, on a disposable consented machine, record the binary version, confirm client hook trust and an unrelated hook, run a harmless write and check its marker independently; block a second fixture, wait for policy sync and check absence of its marker. Repeat in monitoring mode (marker must exist); check sanitized event phase and test restart, repair, disconnect. Windows, real clients and mobile behavior require separate validation.
