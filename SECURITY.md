# Security & Privacy Policy

This document states the **implemented, test-verified security and privacy controls** for **Privacy-First AI Data Control Center**, along with its explicit trust boundaries and vulnerability disclosure process.

For the full per-connector capability matrix, known bypass disclosures, privacy modes, measured benchmarks, living threat model, and key-loss recovery procedures, see **[docs/SUPPORT_MATRIX_AND_THREAT_MODEL.md](./docs/SUPPORT_MATRIX_AND_THREAT_MODEL.md)**.

---

## Verified Security Boundaries & Implemented Controls

Every guarantee below maps directly to implemented code and passing automated tests across the monorepo:

### 1. Metadata-Only Telemetry Allowlist & Canary Verification (Phase 1)
- **Strict Allowlist Projection:** Normalized events pass through `projectSafeMetadata()` and `SafeEventMetadataSchema` ([`local-agent/src/events/event-allowlist.ts`](./local-agent/src/events/event-allowlist.ts)). Raw file contents, file paths, shell commands, full prompts, URLs, query parameters, stack traces, and matched secrets are dropped locally and replaced with bounded classifications (`pathClass`, `hostCategory`, `commandRiskLevel`, `errorCode`, `reasonCode`).
- **Structured Log Redaction:** Fastify/Pino logging explicitly censors `req.body`, `*.tool_input`, `*.matchedValue`, `*.token`, `*.secret`, `*.password`, and auth headers ([`local-agent/src/server/http-server.ts`](./local-agent/src/server/http-server.ts)).
- **Loopback-Only Webhook Auth:** `local-agent/` binds strictly to loopback (`127.0.0.1`, `localhost`, or `::1` via Zod in [`local-agent/src/config/env.ts`](./local-agent/src/config/env.ts)), requires a `LOCAL_WEBHOOK_TOKEN` (min 16 characters, failing closed in production and default development unless `ALLOW_INSECURE_LOCAL_DEV=true` is explicitly set), and verifies tokens in constant time using SHA-256 + `crypto.timingSafeEqual` ([`local-agent/src/security/webhook-auth.ts`](./local-agent/src/security/webhook-auth.ts)).
- **Automated Verification:** [`local-agent/tests/security/canary-leak.test.ts`](./local-agent/tests/security/canary-leak.test.ts) verifies that synthetic canary strings do not leak into Pino logs, HTTP responses, normalized events, encrypted SQLite DB/WAL files, or outbound backend sync batches; [`local-agent/tests/security/webhook-auth.test.ts`](./local-agent/tests/security/webhook-auth.test.ts) verifies auth rejection and loopback enforcement.

### 2. Fail-Closed 5-Effect Local Policy Engine (Phase 2)
- **Deterministic Precedence:** [`PolicyEngineService`](./local-agent/src/policy/policy-engine.service.ts) evaluates `PreToolUse` payloads purely in memory against a precompiled immutable snapshot with strict precedence: `BLOCK > REQUIRE_APPROVAL > REDACT > WARN > ALLOW`.
- **Fail-Closed Validation & Snapshot Swapping:** Malformed schemas, duplicate IDs, unsafe regexes (`isSafeRegexBody`), patterns exceeding bounds (256 chars / 100 patterns per rule / 8 glob wildcards), and expired snapshots are rejected while preserving the last valid snapshot; an expired cached snapshot fails closed to `BLOCK` (`POLICY_INVALID`).
- **Fail-Closed Connector Capabilities:** All connectors default to `canRewriteInput: false` ([`local-agent/src/policy/connector-capabilities.ts`](./local-agent/src/policy/connector-capabilities.ts)). Matching a `REDACT` rule on an unsupported connector fails closed to `BLOCK` (`REDACTION_UNSUPPORTED`) unless explicitly overridden.
- **Single-Use Action-Bound Approvals:** [`ApprovalService`](./local-agent/src/policy/approval.service.ts) binds `REQUIRE_APPROVAL` records to a canonicalized SHA-256 `actionFingerprint` (`deviceId`, `connector`, `toolName`, `policyVersionId`, `toolInput`), enforces 5-minute TTL expiry, denies offline verification fail-closed, and atomically consumes each approval (`PENDING → APPROVED → CONSUMED`) to block replay.
- **Automated Verification:** [`local-agent/tests/policy/policy-engine.test.ts`](./local-agent/tests/policy/policy-engine.test.ts).

### 3. Encrypted Local Queue & OS Keychain Custody (Phase 3)
- **Authenticated Encryption at Rest:** Queued events in `node:sqlite` (WAL mode) are encrypted per row with AES-256-GCM (random 96-bit nonces, 128-bit auth tags), HKDF-SHA-256 purpose-separated keys (`queue-encryption`), and immutable record AAD binding (`tableName`, `installationId`, `schemaVersion`, `eventId`) ([`local-agent/src/security/queue-crypto.ts`](./local-agent/src/security/queue-crypto.ts), [`local-agent/src/queue/sqlite.repository.ts`](./local-agent/src/queue/sqlite.repository.ts)).
- **OS Credential Store Custody & Safe Lockout:** Master secrets are stored in the native OS credential manager (`OsCredentialKeyProvider` using Linux `secret-tool` / macOS `security` in [`local-agent/src/security/key-provider.ts`](./local-agent/src/security/key-provider.ts)) and are never written beside SQLite files or derived from machine hostnames. If an existing encrypted queue cannot load its key, the repository enters a non-destructive `LOCKED` state (`QueueKeyLockedError`) rather than silently wiping records.
- **Key Rotation & Retention:** Supports atomic key rotation (`rotateEncryptionKey`), exponential backoff retries with jitter and sanitized error codes, and retention pruning with `PRAGMA wal_checkpoint(TRUNCATE)`.
- **Automated Verification:** [`local-agent/tests/security/queue-crypto.test.ts`](./local-agent/tests/security/queue-crypto.test.ts) and [`local-agent/tests/reliability/queue-reliability.test.ts`](./local-agent/tests/reliability/queue-reliability.test.ts).

### 4. Layered Deterministic 5-Layer Privacy Detector Engine (Phase 4)
- **Fixed-Order Bounded Inspection:** [`PrivacyPipeline`](./local-agent/src/privacy/pipeline.ts) inspects bounded inputs (`DEFAULT_MAX_CHARS = 32,768`) across 5 deterministic detectors (`StructuredDetector`, `RegexDetector`, `ContextDetector`, `EntropyDetector`, `PathCommandDetector`) with Unicode homoglyph/path-traversal folding, placeholder/hash false-positive suppression, deterministic span merging, and post-redaction residual verification (`sanitizeWithVerification` fails closed on truncation or surviving matches).
- **Automated Verification:** [`local-agent/tests/privacy/detector-pipeline.test.ts`](./local-agent/tests/privacy/detector-pipeline.test.ts) (`50/50` positive corpus recall; `0 FP / 259 spans` across 60 hard-negative samples).

### 5. Control Plane Auth, Device Credentials, RBAC & Migrations (Phase 7)
- **Device-Scoped Agent Auth:** Machine-to-machine `/api/v1/agent/*` routes are protected by [`AgentCredentialGuard`](./backend/src/agent/guards/agent-credential.guard.ts), which verifies SHA-256 hashed credentials in `agent_credentials` (issued via one-time `enrollment_codes`), enforces revocation, expiry, active device/installation status, `x-agent-device-id` consistency, and strict workspace binding.
- **User Auth & Per-Workspace RBAC:** Passwords are hashed with `bcrypt`; every environment requires a private `JWT_SECRET` of at least 32 characters ([`backend/src/auth/jwt-secret.util.ts`](./backend/src/auth/jwt-secret.util.ts)); invalid logins raise HTTP `401`; global `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true })` and global [`ResponseInterceptor`](./backend/src/common/interceptors/response.interceptor.ts) strip `passwordHash`; workspace isolation and 4-tier RBAC (`OWNER`, `ADMIN`, `MEMBER`, `VIEWER`) are enforced server-side via `JwtGuard`, `RolesGuard`, [`WorkspaceMemberGuard`](./backend/src/auth/workspace-member.guard.ts), and [`WorkspaceRoleGuard`](./backend/src/alert/guard/workspace-role.guard.ts).
- **Reviewed Schema Migrations:** TypeORM `synchronize` is disabled in [`backend/src/database/data-source.ts`](./backend/src/database/data-source.ts) and defaults to `false` in [`backend/src/app.module.ts`](./backend/src/app.module.ts).
- **Automated Verification:** [`backend/src/auth/auth-hardening.spec.ts`](./backend/src/auth/auth-hardening.spec.ts), [`backend/src/agent/agent-security.spec.ts`](./backend/src/agent/agent-security.spec.ts), and [`backend/src/workspace/workspace-security.spec.ts`](./backend/src/workspace/workspace-security.spec.ts).

---

## Scope Limitations & Out-of-Scope Vectors

This project enforces local hook-level controls on supported AI coding assistants; it does **not** protect against browser-based AI web chats, manual copy/paste, unhooked scripts/clients, same-user malware, compromised OS/kernel environments, or a local user intentionally disabling hooks. Read the complete disclosure and residual-risk register in **[docs/SUPPORT_MATRIX_AND_THREAT_MODEL.md](./docs/SUPPORT_MATRIX_AND_THREAT_MODEL.md)**.

---

## Supported Components

| Component | Path | Status |
| :--- | :--- | :--- |
| **Control Center Backend API** | [`backend/`](./backend/) | Actively maintained (NestJS 12 + PostgreSQL/TypeORM) |
| **Local Hook & Redaction Agent** | [`local-agent/`](./local-agent/) | Actively maintained (Fastify 5 + `node:sqlite`) |
| **Web Governance Dashboard** | [`frontend/`](./frontend/) | Actively maintained (React 19 + TypeScript + Vite) |

---

## Reporting a Vulnerability

If you discover a security or privacy issue (such as a hook bypass, telemetry leak, redaction miss, crypto flaw, or RBAC/workspace isolation bypass):

1. **Do not** post live credentials, exploit payloads, or real `.env` secrets in public GitHub Issues or pull requests.
2. Send a sanitized private security report to the organization maintainers ([@shohagranasuvo](https://github.com/shohagranasuvo), [@ayanhalder27](https://github.com/ayanhalder27), [@ahnaftanvir21](https://github.com/ahnaftanvir21), [@munna89-ig](https://github.com/munna89-ig)) including:
   - Affected component (`backend`, `local-agent`, or `frontend`) and file/endpoint path
   - Minimal reproduction steps using clearly synthetic/redacted fixtures
   - Expected vs. actual enforcement, redaction, or access-control behavior
3. We aim to acknowledge and triage reports within **48 hours**.
