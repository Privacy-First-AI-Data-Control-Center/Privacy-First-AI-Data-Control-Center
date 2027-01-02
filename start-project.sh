#!/usr/bin/env bash
set -euo pipefail

# Privacy-First AI Data Control Center — 3-Service Local Development Launcher
# Orchestrates:
#   1. backend/     — NestJS Control Center API (default http://localhost:3000)
#   2. local-agent/ — Fastify Local Privacy Enforcement Daemon (default http://127.0.0.1:43127)
#   3. frontend/    — React 19 + Next.js Governance Dashboard (http://localhost:5173)
#
# Usage:
#   ./start-project.sh                      # Start all 3 services in the foreground (Ctrl-C stops all)
#   ./start-project.sh --allow-insecure-dev # Explicitly opt into loopback dev mode for local-agent
#   ./start-project.sh --run-migrations     # Run TypeORM migrations in backend/ before starting
#   ./start-project.sh --setup-hooks        # Run npm run setup:hooks in local-agent/ before starting

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="${PROJECT_ROOT}/backend"
AGENT_DIR="${PROJECT_ROOT}/local-agent"
FRONTEND_DIR="${PROJECT_ROOT}/frontend"

ALLOW_INSECURE_DEV_FLAG=false
RUN_MIGRATIONS=false
SETUP_HOOKS=false

usage() {
  cat <<'EOF'
Usage: ./start-project.sh [OPTIONS]

Starts all 3 services (backend/, local-agent/, frontend/) with unified prefixed
logs and graceful SIGINT/SIGTERM shutdown.

Options:
  --allow-insecure-dev  Explicitly enable ALLOW_INSECURE_LOCAL_DEV=true for local-agent
                        on loopback when a unique LOCAL_WEBHOOK_TOKEN is not configured.
                        NEVER use this flag in production or shared environments.
  --run-migrations      Run `cd backend && npm run migration:run` before starting backend.
  --setup-hooks         Run `cd local-agent && npm run setup:hooks` before starting local-agent.
  -h, --help            Show this help message and exit.
EOF
}

for arg in "$@"; do
  case "${arg}" in
    --allow-insecure-dev)
      ALLOW_INSECURE_DEV_FLAG=true
      ;;
    --run-migrations)
      RUN_MIGRATIONS=true
      ;;
    --setup-hooks)
      SETUP_HOOKS=true
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "[ERROR] Unknown option: ${arg} (use --help for usage)" >&2
      exit 1
      ;;
  esac
done

# Read a KEY=VALUE entry from an .env file without sourcing/executing shell code
# and without ever echoing secret values.
read_env_var() {
  local file="$1"
  local key="$2"
  if [[ ! -f "${file}" ]]; then
    return 0
  fi
  local line
  line="$(grep -E "^${key}=" "${file}" 2>/dev/null | tail -n 1 || true)"
  if [[ -z "${line}" ]]; then
    return 0
  fi
  local val="${line#*=}"
  val="${val%$'\r'}"
  val="${val#\"}"
  val="${val%\"}"
  val="${val#\'}"
  val="${val%\'}"
  printf '%s' "${val}"
}

prefix_output() {
  local label="$1"
  local line
  while IFS= read -r line || [[ -n "${line}" ]]; do
    printf '[%s] %s\n' "${label}" "${line}"
  done
}

# 1. Verify all 3 package directories exist
for dir in "${BACKEND_DIR}" "${AGENT_DIR}" "${FRONTEND_DIR}"; do
  if [[ ! -d "${dir}" ]]; then
    echo "[ERROR] Expected directory not found: ${dir}" >&2
    exit 1
  fi
done

# 2. Read non-sensitive host/port configuration
BACKEND_PORT="${PORT:-$(read_env_var "${BACKEND_DIR}/.env" "PORT")}"
BACKEND_PORT="${BACKEND_PORT:-3000}"

AGENT_HOST="$(read_env_var "${AGENT_DIR}/.env" "HOST")"
AGENT_HOST="${AGENT_HOST:-127.0.0.1}"

AGENT_PORT="$(read_env_var "${AGENT_DIR}/.env" "PORT")"
AGENT_PORT="${AGENT_PORT:-43127}"

FRONTEND_PORT="5173"

# 3. Fail-closed pre-flight check for local-agent webhook auth
# NEVER hardcode a production secret; require either a unique LOCAL_WEBHOOK_TOKEN (>=16 chars)
# or an explicit local-dev opt-in via ALLOW_INSECURE_LOCAL_DEV=true / --allow-insecure-dev.
ENV_WEBHOOK_TOKEN="${LOCAL_WEBHOOK_TOKEN:-$(read_env_var "${AGENT_DIR}/.env" "LOCAL_WEBHOOK_TOKEN")}"
ENV_INSECURE_OPT_IN="${ALLOW_INSECURE_LOCAL_DEV:-$(read_env_var "${AGENT_DIR}/.env" "ALLOW_INSECURE_LOCAL_DEV")}"
ENV_INSECURE_LOWER="$(printf '%s' "${ENV_INSECURE_OPT_IN}" | tr '[:upper:]' '[:lower:]')"

EXAMPLE_PLACEHOLDER="replace-with-secure-local-webhook-token-min-16-chars"
DEV_DEFAULT_TOKEN="dev-local-webhook-token-change-me"

AGENT_INSECURE_EXPORT=""
TOKEN_VALID=true
if [[ -z "${ENV_WEBHOOK_TOKEN}" ]] || (( ${#ENV_WEBHOOK_TOKEN} < 16 )) || [[ "${ENV_WEBHOOK_TOKEN}" == "${EXAMPLE_PLACEHOLDER}" ]] || [[ "${ENV_WEBHOOK_TOKEN}" == "${DEV_DEFAULT_TOKEN}" ]]; then
  TOKEN_VALID=false
fi

if [[ "${TOKEN_VALID}" == false ]]; then
  if [[ "${ALLOW_INSECURE_DEV_FLAG}" == true ]] || [[ "${ENV_INSECURE_LOWER}" == "true" ]]; then
    AGENT_INSECURE_EXPORT="true"
    echo "[WARN] local-agent is starting with explicit ALLOW_INSECURE_LOCAL_DEV=true on loopback (${AGENT_HOST}:${AGENT_PORT})."
    echo "[WARN] Generate a unique LOCAL_WEBHOOK_TOKEN before connecting real AI tool hooks or deploying."
  else
    echo "[ERROR] local-agent requires a unique LOCAL_WEBHOOK_TOKEN (min 16 characters, not the .env.example placeholder)." >&2
    echo "" >&2
    echo "Choose one of the following options:" >&2
    echo "  1. (Recommended) Generate a unique token and add it to local-agent/.env:" >&2
    echo '     node -e "console.log(require('\''crypto'\'').randomBytes(32).toString('\''hex'\''))"' >&2
    echo "  2. (Local loopback dev only) Explicitly opt into insecure local dev mode:" >&2
    echo "     ./start-project.sh --allow-insecure-dev" >&2
    echo "     # or: ALLOW_INSECURE_LOCAL_DEV=true ./start-project.sh" >&2
    exit 1
  fi
fi

# 4. Ensure dependencies exist (and repair corrupted/partial node_modules after moves)
ensure_deps() {
  local name="$1"
  local dir="$2"
  shift 2

  local needs_install=false
  if [[ ! -d "${dir}/node_modules" ]]; then
    needs_install=true
  else
    local marker
    for marker in "$@"; do
      if [[ ! -e "${dir}/${marker}" ]]; then
        needs_install=true
        break
      fi
    done
  fi

  if [[ "${needs_install}" == true ]]; then
    echo "[SETUP] Installing dependencies for ${name}..."
    if [[ -f "${dir}/package-lock.json" ]]; then
      (cd "${dir}" && npm ci)
    else
      rm -rf "${dir}/node_modules"
      (cd "${dir}" && npm install)
    fi
  fi
}

ensure_deps "backend" "${BACKEND_DIR}" "node_modules/.bin/nest"
ensure_deps "local-agent" "${AGENT_DIR}" "node_modules/.bin/tsc" "node_modules/dotenv/dist/index.cjs"
ensure_deps "frontend" "${FRONTEND_DIR}" "node_modules/.bin/next"

# 5. Database migration reminder or optional migration execution
if [[ "${RUN_MIGRATIONS}" == true ]]; then
  echo "[MIGRATE] Running TypeORM database migrations in backend/..."
  (cd "${BACKEND_DIR}" && npm run migration:run)
else
  echo "[INFO] TypeORM schema auto-sync is disabled by default."
  echo "[INFO] If PostgreSQL tables are not migrated yet, run:"
  echo "       cd backend && npm run migration:run"
fi

# 6. Optional local AI tool hook setup
if [[ "${SETUP_HOOKS}" == true ]]; then
  echo "[SETUP] Configuring local AI tool hooks in local-agent/..."
  (cd "${AGENT_DIR}" && npm run setup:hooks)
elif [[ ! -f "${AGENT_DIR}/.claude/settings.json" ]]; then
  echo "[INFO] Claude Code hooks are not yet generated in local-agent/.claude/settings.json."
  echo "[INFO] Run \`./start-project.sh --setup-hooks\` or \`cd local-agent && npm run setup:hooks\` when ready."
fi

if [[ ! -f "${AGENT_DIR}/dist/main.js" ]] || [[ -n "$(find "${AGENT_DIR}/src" -type f -newer "${AGENT_DIR}/dist/main.js" -print -quit 2>/dev/null)" ]] || [[ "${AGENT_DIR}/tsconfig.build.json" -nt "${AGENT_DIR}/dist/main.js" ]]; then
  echo "[BUILD] Building local-agent/..."
  (cd "${AGENT_DIR}" && npm run build)
fi

# 7. Graceful shutdown signal trapping for all 3 child process trees
CHILD_PIDS=()
CLEANED_UP=0

cleanup() {
  if [[ "${CLEANED_UP}" -eq 1 ]]; then
    return 0
  fi
  CLEANED_UP=1
  trap - SIGINT SIGTERM EXIT

  echo ""
  echo "[SHUTDOWN] Stopping backend, local-agent, and frontend gracefully..."

  if [[ ${#CHILD_PIDS[@]} -gt 0 ]]; then
    local pid
    for pid in "${CHILD_PIDS[@]}"; do
      if kill -0 "${pid}" 2>/dev/null; then
        pkill -TERM -P "${pid}" 2>/dev/null || true
        kill -TERM "${pid}" 2>/dev/null || true
      fi
    done

    local deadline=$((SECONDS + 5))
    while (( SECONDS < deadline )); do
      local any_alive=0
      for pid in "${CHILD_PIDS[@]}"; do
        if kill -0 "${pid}" 2>/dev/null; then
          any_alive=1
          break
        fi
      done
      if [[ "${any_alive}" -eq 0 ]]; then
        break
      fi
      sleep 0.2
    done

    for pid in "${CHILD_PIDS[@]}"; do
      if kill -0 "${pid}" 2>/dev/null; then
        pkill -KILL -P "${pid}" 2>/dev/null || true
        kill -KILL "${pid}" 2>/dev/null || true
      fi
    done

    wait "${CHILD_PIDS[@]}" 2>/dev/null || true
  fi

  echo "[SHUTDOWN] All 3 services stopped cleanly."
}

on_signal() {
  local sig="$1"
  echo ""
  echo "[SIGNAL] Received ${sig}."
  cleanup
  exit 0
}

trap 'on_signal SIGINT' SIGINT
trap 'on_signal SIGTERM' SIGTERM
trap cleanup EXIT

# 8. Launch all 3 services
echo ""
echo "========================================================================"
echo "  Privacy-First AI Data Control Center — Local 3-Service Stack"
echo "========================================================================"
echo "  1. Backend API (NestJS):      http://localhost:${BACKEND_PORT}/api/v1"
echo "     Swagger UI:                http://localhost:${BACKEND_PORT}/api"
echo "  2. Local Agent (Fastify):     http://${AGENT_HOST}:${AGENT_PORT}"
echo "     Health Endpoint:           http://${AGENT_HOST}:${AGENT_PORT}/health"
echo "  3. Governance UI (Next.js):      http://localhost:${FRONTEND_PORT}"
echo "========================================================================"
echo "  Press Ctrl-C to stop all services gracefully."
echo ""

# Service 1: Backend API (NestJS with 4 GB heap ceiling for TypeScript watch compilation)
(
  cd "${BACKEND_DIR}"
  export NODE_OPTIONS="${NODE_OPTIONS:+${NODE_OPTIONS} }--max-old-space-size=4096"
  exec npm run start:dev
) > >(prefix_output "backend") 2>&1 &
BACKEND_PID=$!
CHILD_PIDS+=("${BACKEND_PID}")

# Service 2: Local Privacy Enforcement Agent (loopback-only Fastify daemon)
(
  cd "${AGENT_DIR}"
  if [[ "${AGENT_INSECURE_EXPORT}" == "true" ]]; then
    export ALLOW_INSECURE_LOCAL_DEV="true"
  fi
  exec npm start
) > >(prefix_output "local-agent") 2>&1 &
AGENT_PID=$!
CHILD_PIDS+=("${AGENT_PID}")

# Service 3: Frontend Governance Dashboard (React 19 + Next.js)
(
  cd "${FRONTEND_DIR}"
  export PFAI_API_ORIGIN="http://127.0.0.1:${BACKEND_PORT}"
  exec npm run dev
) > >(prefix_output "frontend") 2>&1 &
FRONTEND_PID=$!
CHILD_PIDS+=("${FRONTEND_PID}")

# Wait for child processes; if one terminates early on Bash 5+, stop the rest cleanly.
if (( BASH_VERSINFO[0] >= 5 )); then
  wait -n "${CHILD_PIDS[@]}" || true
  if [[ "${CLEANED_UP}" -eq 0 ]]; then
    echo "[WARN] One of the services exited unexpectedly; stopping remaining services..."
    cleanup
    exit 1
  fi
else
  wait "${CHILD_PIDS[@]}" || true
fi
