# Connector Support Matrix, Threat Model & Operations Guide

> **Engineering Honesty Notice:** This document defines the exact, verified security boundaries, connector capabilities, privacy modes, measured benchmarks, known bypasses, and operational recovery procedures for **Privacy-First AI Data Control Center**. Every security claim below maps directly to implemented source modules and automated tests.

---

## Strict Claude Code project profile

The table below describes the HTTP monitoring connectors. The separate Linux
project command hooks enforce a read-only profile and replace supported outputs.
See [configuration and limits](../local-agent/README.md#automatic-claude-code-privacy-hooks-linux-strict-read-only-profile)
and the [team handoff](Privacy-Engineering-Handoff.pdf). These hooks cannot
enforce OS isolation or guarantee coverage outside the configured client.

## 1. Connector Support & Capability Matrix

The local enforcement daemon (`local-agent/`) exposes dedicated loopback HTTP endpoints (`http://127.0.0.1:43127/hooks/<connector>`) and enforces explicit per-connector capability flags defined in [`local-agent/src/policy/connector-capabilities.ts`](../local-agent/src/policy/connector-capabilities.ts).

| Connector | Slug | Hook Transport & Config | `PreToolUse` Deny Status | `canDeny` | `canWarn` | `canRewriteInput` (`REDACT`) | `canObserveOutput` | `canEnforceNetworkEgress` |
| :--- | :--- | :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| **Claude Code** | `claude-code` | Native HTTP hooks (`POST /hooks/claude-code`) via `.claude/settings.json` (`npm run setup:hooks`) | **Verified `PreToolUse` deny** (`hookSpecificOutput.permissionDecision: "deny"`) | `true` | `true` | **`false` (fail-closed default)** | `true` | `false` |
| **Cursor** | `cursor` | Command hook bridge (`antigravity-hook-bridge.mjs` → `POST /hooks/cursor`) via `~/.cursor/hooks.json` | **Adapter-supported — verify per client version** (emits `{"permission":"deny","user_message","agent_message"}`) | `true`\* | `true` | **`false` (fail-closed default)** | `true` | `false` |
| **Antigravity** | `antigravity` | Command hook bridge (`antigravity-hook-bridge.mjs` → `POST /hooks/antigravity`) via `~/.gemini/config/hooks.json` | **Adapter-supported — verify per client version** (emits `{"decision":"deny","reason"}`) | `true`\* | `true` | **`false` (fail-closed default)** | `true` | `false` |
| **Gemini CLI** | `gemini-cli` | Command hook bridge (`antigravity-hook-bridge.mjs` → `POST /hooks/gemini-cli`) via `~/.gemini/settings.json` | **Adapter-supported — verify per client version** (emits `{"decision":"deny","reason"}`) | `true`\* | `true` | **`false` (fail-closed default)** | `true` | `false` |

\* **Adapter-supported / verify-per-version caveat:** `Claude Code` native HTTP hook interception and deny envelopes are verified end-to-end by automated tests (`local-agent/tests/connectors/claude-code.test.ts`, `tests/server/claude-code.route.test.ts`, `tests/server/e2e-pipeline.test.ts`). `Cursor`, `Antigravity`, and `Gemini CLI` integrate through [`local-agent/integrations/claude-code/installer/antigravity-hook-bridge.mjs`](../local-agent/integrations/claude-code/installer/antigravity-hook-bridge.mjs), which translates tool names and hook schemas into the local agent contract. Because third-party IDE/CLI hook contracts evolve across releases, teams must verify deny behavior against each installed client version before treating those adapters as preventive controls.

### Fail-Closed `REDACT` Input Rewriting Policy

- All connectors default to `canRewriteInput: false` in `DEFAULT_CONNECTOR_CAPABILITIES`.
- When a `REDACT` policy rule matches a tool call on a connector with `canRewriteInput: false`, `PolicyEngineService.evaluateHook` (`local-agent/src/policy/policy-engine.service.ts`) **fails closed to `BLOCK`** with reason code `REDACTION_UNSUPPORTED` (unless an operator explicitly configures `redactionFallbackMode: 'warn'`).
- Input rewriting (`hookSpecificOutput.updatedInput`) is only emitted if a verified connector version explicitly enables `canRewriteInput: true` via `ConnectorCapabilityOverrides`.
- Even when `canRewriteInput: true` is enabled, the engine runs a **residual verification pass** over the redacted payload (`RedactionService` + rule re-evaluation, mirroring `PrivacyPipeline.sanitizeWithVerification`). If any residual secret or matched rule survives sanitization, or if input truncation occurred, the engine fails closed to `BLOCK` (`REDACTION_VERIFICATION_FAILED`).

---

## 2. Honest Scope & Known Bypass Disclosures

**Privacy-First AI Data Control Center** provides **local hook-level policy enforcement and allowlist-only metadata governance** for supported AI coding assistants on developer workstations. It is **not** a kernel-level Data Loss Prevention (DLP) product, host firewall, or endpoint EDR.

### Explicitly Out of Scope / Known Bypasses

1. **Browser-based AI web chats:** Prompts, file uploads, or code pasted into web interfaces (ChatGPT, Claude.ai, Gemini web, Perplexity, etc.) are **not** inspected or blocked. No browser extension or TLS MITM proxy is installed.
2. **Manual developer copy/paste:** Copying secrets from local files into chat apps, email, issue trackers, or external terminals outside hooked AI tools is not intercepted.
3. **Unhooked tools, custom scripts, and direct LLM SDK calls:** Custom scripts (`curl`, Python/Node SDKs, unhooked editors, or standalone MCP servers that do not invoke configured client hooks) bypass `local-agent/`.
4. **Privileged or local user disabling hooks:** A developer with write access to their own home/project directory can edit or delete `.claude/settings.json`, `~/.cursor/hooks.json`, `~/.gemini/config/hooks.json`, or `~/.gemini/settings.json`, stop `local-agent`, or execute commands directly in a regular shell.
5. **Command-bridge fail-open when daemon is stopped:** In [`antigravity-hook-bridge.mjs`](../local-agent/integrations/claude-code/installer/antigravity-hook-bridge.mjs), if `local-agent` is stopped or fails to respond within 2 seconds, the bridge returns `allow` so IDE sessions do not hang. Stopping `local-agent` therefore disables bridge enforcement for Cursor, Antigravity, and Gemini CLI until the daemon is restarted.
6. **Same-user malware:** Malware running under the same OS user account can read `local-agent/.env`, read `.claude/settings.json` (containing `LOCAL_WEBHOOK_TOKEN`), access unlocked OS keyring entries owned by that user, or terminate `local-agent`.
7. **Compromised OS, kernel, or root/Administrator attacker:** A privileged host compromise can inspect process memory, extract active encryption keys from RAM, alter binaries, or bypass any user-space hook.
8. **Network egress enforcement (`canEnforceNetworkEgress: false`):** The agent does not install root CAs, eBPF probes, or host firewall rules; it only inspects tool arguments passed into supported hooks.
9. **Novel/obfuscated secrets and unstructured PII:** Deterministic detection relies on 5 rule/heuristic layers (`Structured`, `Regex`, `Context`, `Entropy`, `Path/Command`). Multi-turn split secrets, custom obfuscation/encoding, proprietary identifiers without custom policy rules, and unstructured natural-language PII can produce false negatives. (The strict Claude Code project profile adds a local NER model. It reduces these misses but does not remove them. The HTTP monitoring connectors do not use it.)

---

## 3. Privacy Modes

Organizations and developers can operate the system in three clearly defined modes:

| Mode | Enforcement Behavior | Telemetry & Sync Behavior | Recommended Use & Cautions |
| :--- | :--- | :--- | :--- |
| **Strict local** | Full local `PreToolUse` evaluation (`BLOCK`, `WARN`, `REDACT` fail-closed, `REQUIRE_APPROVAL` denied offline). Policies evaluate strictly from local cached snapshots with zero cloud network calls. | Cloud telemetry sync is disabled or disconnected; encrypted records remain local in `node:sqlite` (or are pruned locally). No data leaves the workstation. | Best for air-gapped or high-sensitivity local workflows. **Caution:** Centralized dashboards, live team policy updates, and remote approvals are unavailable. Monitor snapshot `expiresAt` values because expired snapshots intentionally fail closed to `BLOCK` (`POLICY_INVALID`). |
| **Balanced** *(Default)* | Full local `PreToolUse` enforcement (`BLOCK > REQUIRE_APPROVAL > REDACT > WARN > ALLOW`) synced against active workspace policies every 15 seconds. | **Allowlist-only metadata** (`SafeEventMetadataSchema`) is buffered in the AES-256-GCM encrypted SQLite WAL queue and flushed to `backend/` using device-scoped SHA-256 credentials (`AgentCredentialGuard`). Raw file contents, paths, commands, prompts, URLs, and matched secrets are dropped locally. | Default mode for team governance. **Caution:** Coarse metadata (event type, connector slug, `pathClass` such as `ENV_FILE`, `hostCategory` such as `EXTERNAL_API`, `commandRiskLevel`, policy/rule IDs, byte lengths, timestamps) is sent to the workspace control plane. |
| **Observe-only** | Workspace policies use `WARN` / `ALLOW` effects (or operators evaluate draft rules via the Backend dry-run Simulator `POST /api/v1/workspaces/:workspaceId/policies/:id/simulate` and Frontend Simulator page). | Allowlisted metadata and policy warnings are logged and synced for visibility and tuning. | Useful during initial onboarding to tune rules and measure impact before enforcement. **Caution: Observe-only provides zero preventive protection** — sensitive file reads and destructive commands are **not** blocked in this mode. |

---

## 4. Living Threat Model & Residual-Risk Register

| # | Threat | Implemented Mitigations (Verified Code & Tests) | Residual Risk & Operational Caveats |
| :-: | :--- | :--- | :--- |
| **1** | **Telemetry leak** *(raw secrets, paths, commands, prompts, or stack traces entering logs, local DB, or cloud sync)* | Strict allowlist projection (`SafeEventMetadataSchema`, `projectSafeMetadata`, `classifyPathByExtension`, `classifyHostCategory`, `sanitizeErrorCode`) in `local-agent/src/events/event-allowlist.ts`; Fastify/Pino log redaction (`req.body`, `*.token`, `*.secret`, `*.tool_input`, etc.) in `local-agent/src/server/http-server.ts`; `RedactionService` (`local-agent/src/security/redaction.service.ts`) + `PrivacyPipeline` (`local-agent/src/privacy/pipeline.ts`); backend `AgentEventBatchDto` / `NormalizedAgentEventDto` enforced by global `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true })` (`backend/src/main.ts`); `ResponseInterceptor` stripping `passwordHash` (`backend/src/common/interceptors/response.interceptor.ts`). Verified by `local-agent/tests/security/canary-leak.test.ts`. | Coarse metadata (timing, counts, `pathClass`, `hostCategory`, `toolName`) can still reveal high-level developer workflow patterns. Admins must not place secrets inside policy names (`allowlistPolicyName`). |
| **2** | **Local DB theft** *(offline theft of `data/agent-queue.db`, `-wal`, or `-shm`)* | Per-row AES-256-GCM encryption (random 96-bit nonce, 128-bit auth tag) with HKDF-SHA-256 purpose-separated keys (`queue-encryption`) and immutable record AAD (`v1\|tableName\|installationId\|schemaVersion\|eventId`) in `local-agent/src/security/queue-crypto.ts` and `local-agent/src/queue/sqlite.repository.ts`. Master keys are stored in the native OS credential manager (`OsCredentialKeyProvider` using Linux `secret-tool` / macOS `security` in `local-agent/src/security/key-provider.ts`), never beside SQLite files or derived from hostname. Supports atomic key rotation (`rotateEncryptionKey`), retention pruning, and `PRAGMA wal_checkpoint(TRUNCATE)`. Verified by `local-agent/tests/security/queue-crypto.test.ts`. | Indexed SQLite envelope columns (`event_id`, `dedupe_key`, `event_type`, `severity`, `status`, timestamps) remain readable if the file is copied. A same-user attacker with access to an unlocked OS keychain can retrieve the master key. Windows native Credential Manager/DPAPI CLI support is not yet implemented in `NativeOsCredentialStoreAdapter` (fails closed into `LOCKED` state on `win32`). |
| **3** | **Malicious local process** *(rogue host process forging hooks or probing the local agent)* | Strict loopback-only binding (`127.0.0.1`, `localhost`, `::1` via Zod in `local-agent/src/config/env.ts`); mandatory `LOCAL_WEBHOOK_TOKEN` (min 16 chars; fails closed unless `ALLOW_INSECURE_LOCAL_DEV=true` in development); constant-time SHA-256 + `timingSafeEqual` verification (`local-agent/src/security/webhook-auth.ts`); 1 MB body ceiling (`MAX_BODY_BYTES`); strict Zod payload schema; `x-content-type-options: nosniff` and `cache-control: no-store`. The same token is required on `GET /events`, `GET /policies`, `POST /policies/sync`, `POST /sync`, and `POST /enroll`. Verified by `local-agent/tests/security/webhook-auth.test.ts` and `local-agent/tests/server/control-routes-auth.test.ts`. | A same-user process able to read `local-agent/.env` or `.claude/settings.json` can obtain `LOCAL_WEBHOOK_TOKEN`. Only `GET /health` is open without `x-webhook-token`; it reveals enrollment state and queue counts. |
| **4** | **Hook bypass** *(evading `PreToolUse` enforcement)* | Verified `PreToolUse` deny envelope for Claude Code (`local-agent/src/server/routes/claude-code.route.ts`); command-bridge deny output for Cursor/Antigravity/Gemini CLI (`antigravity-hook-bridge.mjs`); fail-closed `REDACT` capability check (`canRewriteInput: false` → `BLOCK`); Unicode homoglyph, invisible character, and path-traversal normalization in `PathCommandDetector` (`local-agent/src/privacy/detection/path-command.detector.ts`). | Local users can edit hook files, stop the daemon, use browser web chats, or run direct shell commands outside hooked tools. `antigravity-hook-bridge.mjs` fails open when `local-agent` is offline. |
| **5** | **Policy poisoning** *(malformed, duplicate, expired, or tampered policy snapshots)* | Strict Zod validation (`ActivePolicyRecordSchema`, `ActivePolicyRuleSchema`), duplicate policy/rule ID rejection, bounded pattern compilation (max 256 chars/pattern, max 100 patterns/rule, max 8 glob wildcards), `expiresAt` validation (expired cached snapshots fail closed to `BLOCK` with `POLICY_INVALID`), and atomic immutable snapshot swapping that retains the previous valid snapshot on any error (`PolicyEngineService.trySetPolicies` in `local-agent/src/policy/policy-engine.service.ts`). Verified by `local-agent/tests/policy/policy-engine.test.ts`. | Policy snapshots rely on authenticated transport (TLS + `AgentCredentialGuard`) rather than detached cryptographic signatures (e.g., Ed25519). A compromised backend or workspace `OWNER`/`ADMIN` can publish schema-valid permissive policies. |
| **6** | **ReDoS** *(catastrophic backtracking in policy regexes or detector inputs)* | `isSafeRegexBody()` rejects nested quantifiers, alternation under quantifiers, backreferences (`\1`), lookbehind quantifiers, and patterns > 256 chars (`local-agent/src/policy/policy-engine.service.ts`); glob wildcards capped at 8; payload inspection strictly bounded (`MAX_INSPECT_CHARS = 65,536` in policy engine, `DEFAULT_MAX_CHARS = 32,768` in `detector.interface.ts`, `MAX_BODY_BYTES = 1,048,576` in Fastify). Verified by `local-agent/tests/policy/policy-engine.test.ts` and `tests/privacy/detector-pipeline.test.ts`. | Static regex heuristics block common backtracking shapes but do not offer formal linear-time guarantees like RE2 for arbitrary admin-authored regex rules. |
| **7** | **Detector false negatives** *(sensitive secrets/PII missed by local inspection)* | 5-layer deterministic pipeline (`StructuredDetector` → `RegexDetector` → `ContextDetector` → `EntropyDetector` → `PathCommandDetector`) in `local-agent/src/privacy/pipeline.ts` with Unicode confusable folding, placeholder/hash suppression, deterministic span merging, and post-redaction residual verification (`sanitizeWithVerification` fails closed on truncation or residual detections). Verified at 50/50 positive recall and 0 FP / 259 hard-negative spans (`local-agent/tests/privacy/detector-pipeline.test.ts`). | Inputs larger than `maxChars` truncate tail bytes (`inspect` reports `truncated: true`; `sanitizeWithVerification` fails closed). Split/encoded secrets, custom proprietary formats without workspace rules, and unstructured natural-language PII can evade deterministic rules. The strict Claude Code profile adds a local NER model, which also misses some values. |
| **8** | **Approval replay** *(reusing a `REQUIRE_APPROVAL` grant across tools, inputs, devices, or policy versions)* | `ApprovalService` (`local-agent/src/policy/approval.service.ts`) computes a canonicalized SHA-256 `actionFingerprint` over `deviceId \| connector \| toolName \| policyVersionId \| canonicalize(toolInput)`, enforces a 5-minute TTL, optional HMAC-SHA-256 signature verification (`timingSafeEqual`), offline fail-closed denial, and atomic single-use consumption (`PENDING → APPROVED → CONSUMED`). Verified by `local-agent/tests/policy/policy-engine.test.ts`. | Approval records currently reside in daemon memory (lost on restart; remote multi-user approval distribution requires future backend/UI workflow wiring). A local attacker with memory access to the daemon process could tamper with in-memory records. |
| **9** | **Cloud account compromise** *(stolen user credentials, cross-workspace IDOR, or leaked agent credentials)* | `bcrypt` password hashing, mandatory private `JWT_SECRET` (min 32 chars, no default in any environment) (`backend/src/auth/jwt-secret.util.ts`), strict `401` login failures (`backend/src/auth/auth.service.ts`), server-side workspace isolation & 4-tier RBAC (`JwtGuard`, `RolesGuard`, `WorkspaceMemberGuard` in `backend/src/auth/workspace-member.guard.ts`, `WorkspaceRoleGuard` in `backend/src/alert/guard/workspace-role.guard.ts`), device-scoped SHA-256 hashed credentials in `agent_credentials` + one-time `enrollment_codes` with revocation/expiry/device/workspace binding (`AgentCredentialGuard` in `backend/src/agent/guards/agent-credential.guard.ts`), and zero raw secrets/files persisted in PostgreSQL. Verified by `backend/src/auth/auth-hardening.spec.ts`, `backend/src/agent/agent-security.spec.ts`, and `backend/src/workspace/workspace-security.spec.ts`. | Compromised workspace `OWNER`/`ADMIN` credentials can modify workspace policies or inspect sanitized audit metadata. MFA/SSO, refresh-token revocation lists, and authentication rate limiting are recommended before public multi-tenant exposure. |

---

## 5. Measured Performance Benchmarks

All performance figures below were measured directly via `cd local-agent && npm run benchmark` ([`local-agent/src/benchmarks/run-benchmarks.ts`](../local-agent/src/benchmarks/run-benchmarks.ts)). We do **not** publish unverified marketing latency claims.

### Test Environment

- **CPU:** `AMD Ryzen 7 5700U with Radeon Graphics (16 cores)`
- **OS:** `linux 7.0.0-43-generic (x64)`
- **Runtime:** `Node.js v22.23.4`

### Measured Results

| Benchmark Workload | Sample Size & Parameters | `p50` | `p95` | `p99` | `max` | Throughput |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| **`PolicyEngineService.evaluateHook`** | 10,000 warm iterations · 5 policies / 25 rules · 173 B avg payload | `0.0125 ms` | `0.0205 ms` | `0.0250 ms` | `1.4660 ms` | `69,707 ops/sec` |
| **`PrivacyPipeline.inspect`** | 2,000 iterations · 5 deterministic detectors (`structured`, `regex`, `context`, `entropy`, `path/command`) | `0.0289 ms` | `0.1038 ms` | `0.1379 ms` | `0.3883 ms` | `28,082 ops/sec` |
| **`SqliteQueueRepository`** | 1,000 iterations · AES-256-GCM WAL insert + fetch + decrypt · 765 B avg payload | `0.2004 ms` | `0.2396 ms` | `0.3127 ms` | `10.3596 ms` | `4,527 ops/sec` |

### Detector Accuracy Gate (Measured on Synthetic Corpus)

Measured in [`local-agent/tests/privacy/detector-pipeline.test.ts`](../local-agent/tests/privacy/detector-pipeline.test.ts):

- **Positive detection corpus:** `50/50 (100%)` synthetic secret/PII/path/command samples detected.
- **Hard-negative corpus:** `0 FP / 259 spans` (`0.00%` false-positive rate across 60 realistic code, hash, UUID, placeholder, and config samples).

> **Measurement Caveat:** Latency benchmarks measure in-process engine execution without network I/O. End-to-end hook latency in live IDE sessions includes local loopback HTTP framing, JSON parsing, and host OS scheduling variance.

---

## 6. Operations, Backup/Restore, Key-Loss Recovery & Clean Uninstall

### 6.1 Database Migrations (PostgreSQL / TypeORM)

Production schema synchronization is disabled (`backend/src/database/data-source.ts` sets `synchronize: false`; `backend/src/app.module.ts` only permits `TYPEORM_SYNCHRONIZE=true` when `NODE_ENV=development`). Always manage schema changes through reviewed TypeORM migrations:

```bash
cd backend
npm run migration:show     # Inspect pending and applied migrations
npm run migration:run      # Build and apply reviewed migrations
npm run migration:revert   # Roll back the most recent migration
```

### 6.2 Backup & Restore

- **Control Plane (PostgreSQL):** Take a consistent snapshot before any upgrade or migration:
  ```bash
  pg_dump --format=custom --file="pfai-backup-$(date +%Y%m%d).dump" "$DATABASE_URL"
  # Restore:
  pg_restore --clean --if-exists --dbname="$DATABASE_URL" pfai-backup-YYYYMMDD.dump
  ```
- **Local Agent Encrypted Queue (`local-agent/data/agent-queue.db`):**
  1. Stop `local-agent` gracefully (`SIGINT`/`SIGTERM`) so `SqliteQueueRepository.close()` checkpoints the WAL (`PRAGMA wal_checkpoint(TRUNCATE)`).
  2. Back up `local-agent/data/agent-queue.db`.
  3. **Important:** Encrypted queue rows are bound via AAD (`installationId`) and encrypted with HKDF keys derived from the master secret in the host OS credential store (`service: privacy-first-ai-local-agent`, account `queue-master-key:<keyId>`). Copying the `.db` file to another machine without the matching OS keychain secret will intentionally fail decryption.

### 6.3 OS Keychain `LOCKED` State & Key-Loss Recovery

When `OsCredentialKeyProvider` (`local-agent/src/security/key-provider.ts`) detects existing encrypted data (`active_key_id` or queued rows) but cannot retrieve the master key from the OS credential store (e.g., locked GNOME Keyring / KWallet, locked macOS Keychain, or deleted key), `SqliteQueueRepository` transitions to **`LOCKED`** state and throws `QueueKeyLockedError`. **It never silently deletes or overwrites encrypted records.**

1. **Preferred Recovery (Restore Keychain Access):**
   - **Linux (`libsecret`):** Unlock your login keyring and verify `secret-tool lookup service privacy-first-ai-local-agent account queue-master-key:<keyId>` succeeds, then restart `local-agent`.
   - **macOS (Keychain):** Unlock the login keychain (`security unlock-keychain`) and verify `security find-generic-password -s privacy-first-ai-local-agent -a queue-master-key:<keyId> -w`, then restart `local-agent`.
2. **Explicit Confirmed Reset (Permanent Key Loss):**
   If the OS credential store entry was permanently wiped and un-synced local queue events can be discarded:
   - Stop `local-agent` cleanly.
   - Either invoke the explicit confirmation API `SqliteQueueRepository.resetLockedQueue(true)` or manually delete the unrecoverable local queue files:
     ```bash
     rm -f local-agent/data/agent-queue.db local-agent/data/agent-queue.db-wal local-agent/data/agent-queue.db-shm
     ```
   - Restart `local-agent` while the OS keychain is unlocked; a fresh 256-bit CSPRNG master key will be generated and stored automatically.

### 6.4 Clean Uninstall

To completely remove **Privacy-First AI Data Control Center** from a developer workstation:

1. **Stop running services:**
   - Press `Ctrl-C` in `./start-project.sh`, or if installed as a Linux `systemd` user unit:
     ```bash
     systemctl --user disable --now privacy-first-ai-agent.service
     rm -f ~/.config/systemd/user/privacy-first-ai-agent.service
     systemctl --user daemon-reload
     ```
2. **Revoke device credentials:**
   - In the Governance Dashboard (`Devices` page) or via the backend API, revoke the workstation's device record and active agent credentials so no token can authenticate again.
3. **Remove AI assistant hook files:**
   - **Claude Code:** Delete `local-agent/.claude/settings.json` (and remove hook entries from any project `.claude/settings.json` where configured).
   - **Cursor:** Remove hook entries from or delete `~/.cursor/hooks.json`.
   - **Antigravity / Gemini CLI:** Remove bridge hook entries referencing `antigravity-hook-bridge.mjs` from `~/.gemini/config/hooks.json` and `~/.gemini/settings.json`.
4. **Purge OS credential store secrets:**
   - **Linux:** `secret-tool clear service privacy-first-ai-local-agent`
   - **macOS:** `security delete-generic-password -s privacy-first-ai-local-agent`
5. **Remove local databases and environment files:**
   ```bash
   rm -rf local-agent/data/
   rm -f local-agent/.env backend/.env frontend/.env
   ```
   Optionally delete the repository directory once verified.
