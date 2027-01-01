<div align="center">

<img src="./.github/assets/logo.svg" alt="Privacy-First AI Data Control Center Logo" width="96" height="96" />

# Privacy-First AI Data Control Center

**Local privacy guardrails, deterministic secret detection, encrypted offline telemetry, and team governance for AI coding assistants.**

[![CI Pipeline](https://github.com/Privacy-First-AI-Data-Control-Center/Privacy-First-AI-Data-Control-Center/actions/workflows/ci.yml/badge.svg)](https://github.com/Privacy-First-AI-Data-Control-Center/Privacy-First-AI-Data-Control-Center/actions/workflows/ci.yml)
[![Live Swagger API](https://img.shields.io/badge/Swagger_API-Live_on_Railway-85EA2D?logo=swagger&logoColor=black)](https://dynamic-enchantment-production-a30c714b.up.railway.app/api)
[![NestJS](https://img.shields.io/badge/NestJS-12-E0234E?logo=nestjs&logoColor=white)](https://nestjs.com/)
[![Fastify](https://img.shields.io/badge/Fastify-5-000000?logo=fastify&logoColor=white)](https://fastify.dev/)
[![React](https://img.shields.io/badge/React-19_·_Vite-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-TypeORM-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Node.js](https://img.shields.io/badge/Node.js-22.23%2B_%2F_24%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

[Live Swagger Docs](https://dynamic-enchantment-production-a30c714b.up.railway.app/api) · [Support Matrix & Threat Model](./docs/SUPPORT_MATRIX_AND_THREAT_MODEL.md) · [Security Policy](./SECURITY.md) · [Contributing Guide](./CONTRIBUTING.md)

</div>

---

## 📖 Overview

Modern AI coding assistants (**Claude Code**, **Cursor**, **Antigravity**, and **Gemini CLI**) can read local files and execute shell commands autonomously. **Privacy-First AI Data Control Center** pairs a local, loopback-only policy enforcement daemon with a centralized NestJS + PostgreSQL control plane and a React 19 Governance Dashboard:

1. **Local Enforcement & Inspection (`local-agent/`):** Intercepts supported AI tool hooks on loopback (`127.0.0.1:43127`), evaluates a fail-closed 5-effect policy engine (`BLOCK > REQUIRE_APPROVAL > REDACT > WARN > ALLOW`) and a 5-layer deterministic privacy detector in memory, strips raw paths/commands/file contents/secrets through a strict metadata allowlist (`SafeEventMetadataSchema`), and buffers telemetry in an AES-256-GCM encrypted `node:sqlite` WAL queue keyed from the OS credential store.
2. **Centralized Control Plane (`backend/`):** A multi-workspace **NestJS 12 + PostgreSQL/TypeORM** API (31 entities including `agent_credentials` and `enrollment_codes`, reviewed migrations, Swagger UI) providing 4-tier per-workspace RBAC (`OWNER`, `ADMIN`, `MEMBER`, `VIEWER`), device-scoped SHA-256 agent authentication, policy versioning & dry-run simulation, risk scoring, alert triage, audit logs, and scheduled compliance exports.
3. **Web Governance Dashboard (`frontend/`):** A **React 19 + TypeScript + Vite + Tailwind CSS v4** control center (`http://localhost:5173`) with 9 workspace views (`Dashboard`, `Devices`, `Integrations`, `Policies`, `Simulator`, `Events`, `Alerts`, `Audit Logs`, and `Settings`) and client-side role gating backed by server-side authorization.

> **Honest Scope Notice:** Hook-based local enforcement applies only to configured, supported AI coding assistants. Browser-based AI web chats, manual copy/paste, unhooked scripts, same-user malware, and OS/kernel compromises are out of scope. See **[docs/SUPPORT_MATRIX_AND_THREAT_MODEL.md](./docs/SUPPORT_MATRIX_AND_THREAT_MODEL.md)** for the full connector capability matrix, privacy modes, and residual-risk register.

---

## 🌐 Live Deployment

| Service | URL |
| :--- | :--- |
| **REST API Base (`v1`)** | [`https://dynamic-enchantment-production-a30c714b.up.railway.app/api/v1`](https://dynamic-enchantment-production-a30c714b.up.railway.app/api/v1) |
| **Interactive Swagger UI** | [`https://dynamic-enchantment-production-a30c714b.up.railway.app/api`](https://dynamic-enchantment-production-a30c714b.up.railway.app/api) |

---

## 🏗️ System Architecture

```mermaid
flowchart LR
  subgraph DevMachine["Developer Workstation (Loopback 127.0.0.1:43127)"]
    AITools["Supported AI Assistants\n(Claude Code · Cursor · Antigravity · Gemini CLI)"]
    Hook["Hook Receiver\n(x-webhook-token + Zod)"]
    PolicyEngine["5-Effect Policy Engine &\n5-Layer Deterministic Detectors"]
    Allowlist["Metadata Allowlist\n(SafeEventMetadataSchema)"]
    SQLiteQueue["Encrypted SQLite WAL Queue\n(AES-256-GCM + HKDF + OS Keychain)"]

    AITools -->|"1. Hook Payload"| Hook
    Hook -->|"2. PreToolUse Evaluation"| PolicyEngine
    PolicyEngine -->|"Allow / Warn / Redact / Approval / Block"| AITools
    PolicyEngine -->|"3. Drop Raw Secrets/Paths/Commands"| Allowlist
    Allowlist -->|"4. Encrypted Metadata"| SQLiteQueue
  end

  subgraph CloudControl["Control Center Backend (NestJS 12 + PostgreSQL)"]
    API["REST API (/api/v1)\n(JWT + Workspace RBAC + AgentCredentialGuard)"]
    Modules["Governance Modules\nPolicies · Simulator · Risk · Alerts · Audit · Reports"]
    DB[("PostgreSQL\n(31 Entities · Migrations)")]

    API --> Modules --> DB
  end

  subgraph WebUI["Governance Dashboard (React 19 + Vite :5173)"]
    Dashboard["9 Authenticated Views\n(Owner · Admin · Member · Viewer)"]
  end

  SQLiteQueue <-->|"Device-Scoped SHA-256 Auth (15s policy sync + telemetry)"| API
  Dashboard <-->|"REST API + JWT"| API
```

---

## 📂 Repository Layout

```text
.
├── backend/                                 # NestJS 12 REST API (31 entities, migrations, RBAC, AgentCredentialGuard, Swagger)
├── local-agent/                             # Fastify 5 loopback daemon, 5-effect PolicyEngine, 5-layer detectors, encrypted node:sqlite queue
├── frontend/                                # React 19 + TypeScript + Vite + Tailwind v4 Governance Dashboard (9 pages)
├── docs/
│   └── SUPPORT_MATRIX_AND_THREAT_MODEL.md   # Connector capability matrix, bypass disclosures, privacy modes, threat model, ops & benchmarks
├── .github/                                 # CI workflow, logo, issue forms, PR template & CODEOWNERS
├── SECURITY.md                              # Verified security controls, trust boundaries & vulnerability reporting
└── start-project.sh                         # 3-service local launcher (backend + local-agent + frontend) with SIGINT/SIGTERM cleanup
```

---

## ⚡ Measured Performance Benchmarks

Measured locally via `cd local-agent && npm run benchmark` ([`local-agent/src/benchmarks/run-benchmarks.ts`](./local-agent/src/benchmarks/run-benchmarks.ts)) on:
- **Hardware:** `AMD Ryzen 7 5700U with Radeon Graphics (16 cores)`
- **OS / Runtime:** `linux 7.0.0-43-generic (x64)` · `Node.js v22.23.4`

| Workload | Iterations & Configuration | `p50` | `p95` | `p99` | `max` | Throughput |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| **`PolicyEngineService.evaluateHook`** | 10,000 warm · 5 policies / 25 rules · 173 B avg payload | `0.0125 ms` | `0.0205 ms` | `0.0250 ms` | `1.4660 ms` | `69,707 ops/sec` |
| **`PrivacyPipeline.inspect`** | 2,000 iterations · 5 deterministic detectors | `0.0289 ms` | `0.1038 ms` | `0.1379 ms` | `0.3883 ms` | `28,082 ops/sec` |
| **`SqliteQueueRepository`** | 1,000 encrypted AES-256-GCM WAL insert+fetch+decrypt · 765 B avg | `0.2004 ms` | `0.2396 ms` | `0.3127 ms` | `10.3596 ms` | `4,527 ops/sec` |

**Deterministic Detector Corpus Gate:** `50/50 (100%)` synthetic positive recall · `0 FP / 259 spans` (`0.00%` across 60 hard-negative samples).

> *Note:* These benchmarks measure in-process engine latencies (no network I/O). End-to-end hook latency includes local loopback HTTP framing and OS scheduling. See [docs/SUPPORT_MATRIX_AND_THREAT_MODEL.md](./docs/SUPPORT_MATRIX_AND_THREAT_MODEL.md#5-measured-performance-benchmarks) for details.

---

## ✅ Verified Automated Test Suites

| Package | Command | Test Files | Tests Passed | Key Security & Functional Coverage |
| :--- | :--- | :---: | :---: | :--- |
| **`local-agent/`** | `cd local-agent && npm test` | `15` | `75` | Phase 1 canary zero-leak gate, webhook auth, Phase 2 5-effect policy engine & approval replay protection, Phase 3 AES-256-GCM + HKDF + key rotation/LOCKED recovery, Phase 4 5-layer detector corpus (50/50 recall, 0/259 FP), queue reliability, E2E pipeline |
| **`backend/`** | `cd backend && npm test` | `16` | `46` | Auth hardening (`JWT_SECRET`, `401` login), `AgentCredentialGuard` device/workspace isolation, `WorkspaceMemberGuard` anti-IDOR, policy service & simulator, findings, integrations, retention/export/deletion jobs, alerts |
| **`frontend/`** | `cd frontend && npm test` | `5` | `35` | RBAC matrix (`rbac.test.ts`), `RoleGate` (`RoleGate.test.tsx`), API client (`api.test.ts`), Ops & Monitoring pages (`ops-pages.test.tsx`), Governance pages (`governance-pages.test.tsx`) |
| **Total** | — | **`36`** | **`156`** | **100% passing across all 3 packages** |

> **Detector Architecture Note:** The monitoring daemon inspects deterministically through the 5 bounded detector layers (`Structured`, `Regex`, `Context`, `Entropy`, `Path/Command`). The automatic Claude Code privacy hooks add a locally trained DeBERTa-v3-xsmall token classifier (11 categories, ONNX, CPU only). The weights are not in Git. See [local-agent/training_v2/README.md](./local-agent/training_v2/README.md) for training and evaluation.

---

## ✨ Core Features

- **Fail-Closed Local Policy Enforcement (`local-agent/`):** Evaluates `PreToolUse` hooks against cached immutable snapshots (`BLOCK > REQUIRE_APPROVAL > REDACT > WARN > ALLOW`), rejects unsafe regexes and expired snapshots, enforces single-use SHA-256 action-fingerprinted approvals, and defaults `canRewriteInput` to `false` (failing closed to `BLOCK` on unsupported connectors).
- **Allowlist-Only Telemetry & Encrypted Queue (`local-agent/`):** Drops raw paths, commands, prompts, file contents, and matched secrets via `SafeEventMetadataSchema`; encrypts buffered events per row with AES-256-GCM + HKDF-SHA-256 + AAD and OS credential store custody (`secret-tool` on Linux, `security` on macOS).
- **Hardened Control Plane (`backend/`):** Multi-workspace NestJS 12 API with `bcrypt` auth, mandatory `JWT_SECRET` (no default), device-scoped SHA-256 credentials (`agent_credentials` + one-time `enrollment_codes`), 4-role per-workspace RBAC (`JwtGuard`, `RolesGuard`, `WorkspaceMemberGuard`, `WorkspaceRoleGuard`), reviewed TypeORM migrations (`synchronize: false` by default), policy simulation, alerts, audit trail, retention/deletion/export jobs, and Swagger UI.
- **Governance Dashboard (`frontend/`):** React 19 + Vite SPA supporting login/registration, workspace switching, executive metrics, device enrollment & credential revocation, connector integration management, policy CRUD, live dry-run policy simulator, sanitized event explorer, alert triage, role-gated audit logs, and workspace settings.

---

## 🚀 Local Quickstart

### Prerequisites

- **Node.js `22.23+` or `24+`** *(built-in `node:sqlite` is required by `local-agent/`)*
- **PostgreSQL 15+** *(local instance or hosted connection URI)*
- **Linux `libsecret` (`secret-tool`) or macOS Keychain** *(for persistent `local-agent/` OS keychain storage)*

### 1. Backend API & Database Migrations (`backend/`)

```bash
cd backend
npm install
```

Create `backend/.env` with your local PostgreSQL connection string and development secrets (never commit `.env` files):

```ini
NODE_ENV=development
PORT=3000
DATABASE_URL=postgresql://<user>:<password>@<host>:5432/<database>
JWT_SECRET=<generate-a-strong-random-secret>
CORS_ORIGINS=http://localhost:5173,http://127.0.0.1:5173
```

The backend refuses to start without a private `JWT_SECRET` of at least 32 characters. Generate one with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

In development the API listens on `127.0.0.1` only. A hosted deployment must set `JWT_SECRET` and either `NODE_ENV=production` or `HOST=0.0.0.0`.

TypeORM `synchronize` is disabled by default. Run reviewed migrations before starting the server:

```bash
cd backend
npm run migration:run
# Optional: inspect or revert migrations
npm run migration:show
npm run migration:revert
```

Start the backend standalone:

```bash
cd backend
NODE_OPTIONS="--max-old-space-size=4096" npm run start:dev
```

Swagger UI is served at `http://localhost:3000/api` (REST API base: `http://localhost:3000/api/v1`).

### 2. Local Privacy Agent (`local-agent/`)

```bash
cd local-agent
cp .env.example .env
npm install
npm run build
```

Generate a unique `LOCAL_WEBHOOK_TOKEN` (minimum 16 characters) and set it in `local-agent/.env` alongside `BACKEND_BASE_URL=http://127.0.0.1:3000/api/v1`:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Configure local Claude Code & Cursor hooks and start the loopback daemon:

```bash
cd local-agent
npm run setup:hooks
npm start
```

> For quick loopback-only development without setting a custom `LOCAL_WEBHOOK_TOKEN`, you may explicitly opt in with `ALLOW_INSECURE_LOCAL_DEV=true npm start` (never use in production).

### 3. Governance Dashboard (`frontend/`)

```bash
cd frontend
cp .env.example .env
npm install
npm run dev
```

Open **`http://localhost:5173`** (Vite proxies `/api` requests to `http://127.0.0.1:3000` by default).

### 4. One-Command 3-Service Launcher

From the repository root, launch **`backend/`**, **`local-agent/`**, and **`frontend/`** together with unified logs and graceful `SIGINT`/`SIGTERM` shutdown:

```bash
# Standard launch (requires unique LOCAL_WEBHOOK_TOKEN in local-agent/.env or environment)
./start-project.sh

# Run pending PostgreSQL migrations first, then start all 3 services
./start-project.sh --run-migrations

# Quick loopback-only local dev opt-in (when LOCAL_WEBHOOK_TOKEN is not yet configured)
./start-project.sh --allow-insecure-dev

# Also generate/refresh local AI tool hook configs before launching
./start-project.sh --setup-hooks
```

Press **`Ctrl-C`** to cleanly terminate all three services and checkpoint the local SQLite WAL.

---

## 👥 Engineering Team

Built by **Team Glitch in the Matrix** for **CSC4161 — Advance Programming in Web Technology** at the **Department of Computer Science, American International University-Bangladesh (AIUB)** under the guidance of **Md. Khairul Alam Mazumder ([@Robinak47](https://github.com/Robinak47))**.

| Team Member | GitHub | Core Ownership & Modules |
| :--- | :--- | :--- |
| **Shohag Rana** | [@shohagranasuvo](https://github.com/shohagranasuvo) | Events & Telemetry, Connectors, Integrations (`QueryRunner` tx), Agent Sync, Local Agent & Policy Blocker, `@Cron` Reports, Monitoring Coverage & Search, Middleware/Interceptors/Filters, Railway Deployment |
| **Ayan Halder** | [@ayanhalder27](https://github.com/ayanhalder27) | Authentication & JWT, Users, Workspaces, Workspace Members & RBAC, Device Enrollment, Agent Lifecycle |
| **Ahnaf Tanvir** | [@ahnaftanvir21](https://github.com/ahnaftanvir21) | Policies, Policy Versions & Rules, Policy Simulator, Sensitive Data Types & Findings, Risk Rules, Policy Decisions, Enforcement Actions |
| **Md. Rofiqullah Munna** | [@munna89-ig](https://github.com/munna89-ig) | Executive Dashboard, Security Alerts Lifecycle, Audit Logs, Data Retention Schedules, Data Exports, Deletion Requests, System Health |

---

## 🤝 Contributing, Security & Operations

- Read [CONTRIBUTING.md](./CONTRIBUTING.md) for our branch strategy (`feature` → `dev` → `main`), commit conventions, and workflow.
- Review [SECURITY.md](./SECURITY.md) for verified security boundaries and private vulnerability disclosure instructions.
- Review [docs/SUPPORT_MATRIX_AND_THREAT_MODEL.md](./docs/SUPPORT_MATRIX_AND_THREAT_MODEL.md) for connector capabilities, known bypasses, privacy modes, threat model, key-loss recovery, and clean uninstall instructions.

## 📄 License

Distributed under the [MIT License](./LICENSE).
