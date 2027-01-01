#!/usr/bin/env bash
set -euo pipefail

# Setup Claude Code HTTP Hooks for Privacy-First AI Local Agent
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
AGENT_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
TARGET_Project_CLAUDE_DIR="${AGENT_ROOT}/.claude"

if [[ ! -f "${AGENT_ROOT}/.env" ]]; then
  cp "${AGENT_ROOT}/.env.example" "${AGENT_ROOT}/.env"
  echo "[1/5] Created ${AGENT_ROOT}/.env from .env.example"
fi

# Read LOCAL_WEBHOOK_TOKEN and PORT from .env (or fall back to defaults)
WEBHOOK_TOKEN="$(grep -E '^LOCAL_WEBHOOK_TOKEN=' "${AGENT_ROOT}/.env" | cut -d'=' -f2- | tr -d '"' | tr -d "'" || true)"
PORT="$(grep -E '^PORT=' "${AGENT_ROOT}/.env" | cut -d'=' -f2- | tr -d '"' | tr -d "'" || true)"

WEBHOOK_TOKEN="${WEBHOOK_TOKEN:-replace-with-secure-local-webhook-token-min-16-chars}"
PORT="${PORT:-43127}"
HOOK_URL="http://127.0.0.1:${PORT}/hooks/claude-code"

mkdir -p "${TARGET_Project_CLAUDE_DIR}"

cat <<EOF > "${TARGET_Project_CLAUDE_DIR}/settings.json"
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "http",
            "url": "${HOOK_URL}",
            "headers": {
              "x-webhook-token": "${WEBHOOK_TOKEN}"
            },
            "timeout": 5
          }
        ]
      }
    ],
    "PreToolUse": [
      {
        "matcher": "*",
        "hooks": [
          {
            "type": "http",
            "url": "${HOOK_URL}",
            "headers": {
              "x-webhook-token": "${WEBHOOK_TOKEN}"
            },
            "timeout": 5
          }
        ]
      }
    ],
    "PostToolUse": [
      {
        "matcher": "*",
        "hooks": [
          {
            "type": "http",
            "url": "${HOOK_URL}",
            "headers": {
              "x-webhook-token": "${WEBHOOK_TOKEN}"
            },
            "timeout": 5
          }
        ]
      }
    ],
    "PostToolUseFailure": [
      {
        "matcher": "*",
        "hooks": [
          {
            "type": "http",
            "url": "${HOOK_URL}",
            "headers": {
              "x-webhook-token": "${WEBHOOK_TOKEN}"
            },
            "timeout": 5
          }
        ]
      }
    ],
    "SessionEnd": [
      {
        "hooks": [
          {
            "type": "http",
            "url": "${HOOK_URL}",
            "headers": {
              "x-webhook-token": "${WEBHOOK_TOKEN}"
            },
            "timeout": 5
          }
        ]
      }
    ]
  }
}
EOF

python3 "${AGENT_ROOT}/src/privacy/install_hooks.py"
echo "[2/5] Generated ${TARGET_Project_CLAUDE_DIR}/settings.json pointing to ${HOOK_URL}"

# Setup Cursor Hooks (~/.cursor/hooks.json) using the universal hook bridge
BRIDGE_SCRIPT="${SCRIPT_DIR}/antigravity-hook-bridge.mjs"
CURSOR_DIR="${HOME}/.cursor"
mkdir -p "${CURSOR_DIR}"
cat <<EOF > "${CURSOR_DIR}/hooks.json"
{
  "version": 1,
  "hooks": {
    "beforeReadFile": [
      {
        "command": "node '${BRIDGE_SCRIPT}' beforeReadFile cursor"
      }
    ],
    "beforeShellExecution": [
      {
        "command": "node '${BRIDGE_SCRIPT}' beforeShellExecution cursor"
      }
    ],
    "afterFileEdit": [
      {
        "command": "node '${BRIDGE_SCRIPT}' afterFileEdit cursor"
      }
    ],
    "stop": [
      {
        "command": "node '${BRIDGE_SCRIPT}' stop cursor"
      }
    ]
  }
}
EOF
echo "[3/5] Generated ${CURSOR_DIR}/hooks.json pointing to http://127.0.0.1:${PORT}/hooks/cursor"

# Setup Antigravity Hooks (~/.gemini/config/hooks.json) while preserving other entries
ANTIGRAVITY_CONFIG_DIR="${HOME}/.gemini/config"
ANTIGRAVITY_HOOKS_FILE="${ANTIGRAVITY_CONFIG_DIR}/hooks.json"
mkdir -p "${ANTIGRAVITY_CONFIG_DIR}"
BRIDGE_SCRIPT_PATH="${BRIDGE_SCRIPT}" ANTIGRAVITY_HOOKS_FILE="${ANTIGRAVITY_HOOKS_FILE}" node -e '
const fs = require("node:fs");
const hooksFile = process.env.ANTIGRAVITY_HOOKS_FILE;
const bridge = process.env.BRIDGE_SCRIPT_PATH;
const quotedBridge = bridge.replace(/'\''/g, "'\''\\'\'''\''");

let data = {};
if (fs.existsSync(hooksFile)) {
  const raw = fs.readFileSync(hooksFile, "utf8").trim();
  if (raw) {
    data = JSON.parse(raw);
  }
}

data["privacy-first-ai-agent"] = {
  enabled: true,
  SessionStart: [
    {
      type: "command",
      command: `node '\''${quotedBridge}'\'' SessionStart antigravity`,
      timeout: 5,
    },
  ],
  PreToolUse: [
    {
      matcher: "*",
      hooks: [
        {
          type: "command",
          command: `node '\''${quotedBridge}'\'' PreToolUse antigravity`,
          timeout: 5,
        },
      ],
    },
  ],
  PostToolUse: [
    {
      matcher: "*",
      hooks: [
        {
          type: "command",
          command: `node '\''${quotedBridge}'\'' PostToolUse antigravity`,
          timeout: 5,
        },
      ],
    },
  ],
  Stop: [
    {
      type: "command",
      command: `node '\''${quotedBridge}'\'' Stop antigravity`,
      timeout: 5,
    },
  ],
};

fs.writeFileSync(hooksFile, JSON.stringify(data, null, 2) + "\n", "utf8");
'
echo "[4/5] Updated ${ANTIGRAVITY_HOOKS_FILE} (privacy-first-ai-agent) -> ${BRIDGE_SCRIPT}"
echo "[5/5] Claude Code, Antigravity, Gemini CLI & Cursor hooks are ready for ${AGENT_ROOT}!"
