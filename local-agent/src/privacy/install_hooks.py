"""Merge privacy commands with existing monitoring hooks."""
import json
from pathlib import Path

agent = Path(__file__).resolve().parents[2]
for root, prefix in [(agent.parent, "local-agent/"), (agent, "")]:
    path = root / ".claude/settings.json"
    settings = json.loads(path.read_text()) if path.exists() else {}
    hooks = settings.setdefault("hooks", {})
    for event in ("UserPromptSubmit", "PreToolUse", "PostToolUse", "PostToolUseFailure", "Stop", "SessionEnd"):
        fallback = {"continue": False, "stopReason": "Privacy hook failed"}
        if event == "PreToolUse":
            # continue:false alone lets the tool run. Deny the call explicitly.
            fallback["hookSpecificOutput"] = {"hookEventName": "PreToolUse", "permissionDecision": "deny",
                                              "permissionDecisionReason": "Privacy hook failed"}
        command = (
            f'base="$CLAUDE_PROJECT_DIR/{prefix}"\n'
            '"$base/.venv/bin/python" "$base/src/privacy/automatic.py" || '
            f"echo '{json.dumps(fallback, separators=(',', ':'))}'"
        )
        entries = hooks.setdefault(event, [])
        entries[:] = [e for e in entries if not any(
            "src/privacy/automatic.py" in h.get("command", "") for h in e["hooks"]
        )]
        entry = {"hooks": [{"type": "command", "command": command, "timeout": 120}]}
        entries.append(entry)
    path.parent.mkdir(exist_ok=True)
    path.write_text(json.dumps(settings, indent=2) + "\n")
