# Privacy-First AI Data Control Center — Local Monitoring Agent (`local-agent-claude-hook`)

Independent **Node.js + TypeScript + Fastify** local monitoring agent and **Claude Code native HTTP hook** receiver for the **Privacy-First AI Data Control Center**.

---

## 1. Architecture & Responsibilities

```text
Claude Code CLI (SessionStart / PreToolUse / PostToolUse / PostToolUseFailure / SessionEnd)
    │
    ▼  HTTP POST http://127.0.0.1:43127/hooks/claude-code (x-webhook-token)
Fastify Local Webhook Receiver (Loopback-only 127.0.0.1, Constant-Time Token Auth, Body Limit)
    │
    ▼
Claude Code Connector & Event Mapper (Metadata-First Extraction, Capability & Blind-Spot Declaration)
    │
    ▼
Sensitive-Data Redaction Engine (Masks API Keys, Tokens, Passwords, Private Keys, Emails BEFORE Disk)
    │
    ▼
Event Normalizer (Canonical Event Schema + Deterministic SHA-256 dedupeKey)
    │
    ▼
SQLite Persistent Queue (WAL Mode, Bounded Capacity, Exponential Backoff Retries)
    │
    ▼  Device-Bound AgentCredential Auth (/api/v1/agent/*)
NestJS Central Backend API -> PostgreSQL -> Next.js Privacy Dashboard
```

---

## 2. Directory Structure

```text
local-agent-claude-hook/
├── src/
│   ├── main.ts                                  # Bootstrap & graceful SIGINT/SIGTERM shutdown
│   ├── config/
│   │   ├── env.ts                               # Zod environment validation (enforces loopback HOST)
│   │   └── config.service.ts                    # Typed configuration service
│   ├── server/
│   │   ├── http-server.ts                       # Fastify instance factory & Pino log redaction
│   │   └── routes/
│   │       ├── health.route.ts                  # GET /health
│   │       └── claude-code.route.ts             # POST /hooks/claude-code
│   ├── connectors/
│   │   └── claude-code/
│   │       ├── event-mapper.ts                  # Maps Claude Code tools to metadata-first events
│   │       ├── connector.service.ts             # Capability & blind-spot declarations
│   │       └── hook-handler.ts                  # Zod hook validation & receipt handler
│   ├── events/
│   │   ├── event.schema.ts                      # Canonical NormalizedAgentEvent Zod schema
│   │   ├── event-normalizer.ts                  # SHA-256 dedupeKey & event envelope builder
│   │   └── event-processor.ts                   # Orchestrates Redaction -> Normalization -> Queue
│   ├── security/
│   │   ├── webhook-auth.ts                      # Constant-time SHA-256 timingSafeEqual webhook guard
│   │   └── redaction.service.ts                 # Secret & PII redaction before persistence
│   ├── queue/
│   │   ├── sqlite.repository.ts                 # Node 22 node:sqlite WAL persistent queue
│   │   └── queue.service.ts                     # Queue lifecycle, deduplication & retry management
│   ├── backend/
│   │   ├── agent-auth.service.ts                # Device-bound AgentCredential state (UNENROLLED/ENROLLED/REVOKED)
│   │   └── backend-client.ts                    # Client for all 8 /api/v1/agent/* backend routes
│   ├── health/
│   │   └── health.service.ts                    # Agent health & queue status reporting
│   └── diagnostics/
│       └── diagnostics.service.ts               # Sanitized runtime & error diagnostics
├── integrations/
│   └── claude-code/
│       ├── settings.example.json                # Claude Code native HTTP hook configuration
│       └── installer/
│           ├── privacy-first-ai-agent.service   # Linux systemd user unit
│           └── install-agent.sh                 # Installer helper script
├── tests/                                       # Automated Vitest unit, integration & E2E suites
├── .env.example
├── package.json
├── tsconfig.json
└── tsconfig.build.json
```

---

## 3. Quick Start

```bash
cd local-agent-claude-hook

# 1. Copy environment file and set your LOCAL_WEBHOOK_TOKEN
cp .env.example .env

# 2. Run in development watch mode
npm run dev

# 3. Run typecheck, unit/integration/E2E tests, and production build
npm run typecheck
npm test
npm run build
```

---

## 4. Connecting Claude Code Hooks

Copy the `hooks` configuration from [`integrations/claude-code/settings.example.json`](./integrations/claude-code/settings.example.json) into `~/.claude/settings.json` (or `.claude/settings.local.json`) and match the `x-webhook-token` header with `LOCAL_WEBHOOK_TOKEN` in your `.env`.

## Protected file requests to Claude Code

Run from local-agent in your own terminal. Keep the supplied
`pii_secret_bundle/onnx_fp32` directory here (model.onnx, tokenizer.json,
config.json). The training data and model are excluded from Git.

```bash
uv venv --python 3.12 .venv
uv pip install -r requirements-privacy.txt
.venv/bin/python -m unittest tests/privacy/test_private_file.py
npm run -s private-file -- ./example.txt
npm run -s private-file -- ./example.txt --send
```

Enter the task when prompted. Preview is offline. Sending uses the installed
Claude Code CLI in bare mode (configure ANTHROPIC_API_KEY in the environment).
Review the escaped preview carefully. Type SEND only if everything shown is
safe to share. Any other answer cancels. Detection can miss secrets or mask
ordinary text. Use a non-sensitive filename because command history can record it.

Offline preview handles up to 128 KiB. Sending also runs the TypeScript policy
gate and requires a regular project file and a combined input of at most 64 KiB.
The manual command is for a human terminal only. Never pipe restored output to AI.

## Automatic Claude Code privacy hooks (Linux, strict read-only profile)

Use a fresh trusted Claude Code session with project hooks enabled at the repository
root or in local-agent. No per-file command is required. Project settings are in
both .claude directories. Run python3 src/privacy/install_hooks.py from local-agent
to repair the command hooks after a settings reset. The HTTP receiver alone
does not provide automatic masking.

Prerequisites include Node 22.23+ or 24 with npm ci (including tsx), the Python
environment above, the supplied FP32 model and a valid local-agent/.env.
Enrolled sessions fetch current workspace policies for prompts and file scans
using the configured device credential. Production requires enrollment. Missing,
invalid, inaccessible, expired or mismatched policy responses stop managed work.
The standalone development case without enrollment has local restrictions only.
The worker starts automatically and shares the TypeScript policy implementation,
not the monitoring daemon's in-memory cache. Keep both configurations aligned.

- UserPromptSubmit stops detected sensitive prompts and prompts containing @.
- PreToolUse permits only whole Read requests for regular project files up to
  64 KiB, without hidden paths, links or extra parameters. Bash, Grep, Edit,
  Write, MCP and other tool requests stop. The worker reads the file locally
  before native tool execution. Use only in a trusted checkout.
- The Python worker sends text and model spans to a local TypeScript subprocess
  over stdin. The policy API receives a GET request, never the scanned payload.
  Detection combines ONNX, patterns and PrivacyPipeline. Unsupported REDACT and
  approval decisions stop. ALLOW and WARN do not suppress baseline masking.
- PostToolUse checks the session, tool invocation, path, schema and content hash.
  A mismatch or tool failure requests a stop. Exact tokens are restored in a
  separate local Stop message. Machine-readable transcripts can include this
  message. Treat terminals, transcripts and other local hooks as sensitive.
- Session mappings use per-session AES-GCM in memory. They expire after 15 minutes
  or SessionEnd. Limits are 32 sessions, 32 pending reads per session, 2,048
  mappings and 512 KiB of original values per session. Repeated values reuse
  tokens within the session. The worker exits after 15 minutes of inactivity.

This is a hook-based prototype. Same-user processes, the checkout and the client
are trusted. The client sees raw tool results before replacement. Disabled
hooks, timeouts, IDE attachments, other clients, logs, path metadata, automatic
context and network traffic remain outside the guarantee. Detection can miss
secrets. Do not use real credentials for demonstrations.

From local-agent, run the following against synthetic fixtures. The last command
requires the installed Claude CLI. It uses temporary settings and loopback mock
policy and AI endpoints, with dummy credentials.

```bash
npm run typecheck && npm run build && npm test
.venv/bin/python -m unittest discover -s tests/privacy
.venv/bin/python tests/privacy/claude_smoke.py
```

`npm run test:live` checks the whole stack: Claude CLI, hooks, the ONNX model, the real
NestJS backend and PostgreSQL. It needs Docker and a built `backend/dist`. It uses a disposable
in-memory database and synthetic data, and never reads either `.env` file. Only the AI endpoint is
fake, so the test can confirm what would have left the machine.

### Using it day to day

An enrolled agent stops every prompt and read when it cannot verify policy, so start the backend
first (`./start-project.sh` from the repository root), then open `claude` in the repository.
Training code, data and results for the model are described in `training_v2/README.md`.
