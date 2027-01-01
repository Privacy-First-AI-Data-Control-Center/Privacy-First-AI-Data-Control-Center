"""PreToolUse refusals must deny the tool call, not only stop the session.

Covers handle(), the real hook process (worker and client exception paths), the shell
fallback emitted by install_hooks.py, and the installed Claude CLI against a loopback
mock provider. Synthetic data only. Every file lives in a temporary sandbox that is
removed afterwards; no permission bypass flags are used.
"""
import copy
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest

from src.privacy.automatic import BLOCK, handle
from src.privacy.vault import Vault

AGENT = Path(__file__).resolve().parents[2]
DENY = {"hookEventName": "PreToolUse", "permissionDecision": "deny"}
OLD_FALLBACK = {"continue": False, "stopReason": "Privacy hook failed"}
OTHER_EVENTS = ("UserPromptSubmit", "PostToolUse", "PostToolUseFailure", "Stop", "SessionEnd")


def denied(response):
    specific = response.get("hookSpecificOutput") or {}
    return response.get("continue") is False and all(specific.get(k) == v for k, v in DENY.items())


REAL_SETTINGS = [AGENT.parent / ".claude/settings.json", AGENT / ".claude/settings.json"]


def snapshot_settings():
    return [p.read_bytes() if p.exists() else None for p in REAL_SETTINGS]


def sandbox(tmp, name, venv=True, bundle=True, env="LOCAL_WEBHOOK_TOKEN=synthetic-test-only-token\n"):
    """Synthetic project with a copy of the product code and installer-generated settings."""
    before = snapshot_settings()
    project = Path(tmp) / name
    agent = project / "local-agent"
    agent.mkdir(parents=True)
    for item in ["node_modules"] + [".venv"] * venv + ["pii_secret_bundle"] * bundle:
        (agent / item).symlink_to(AGENT / item)
    shutil.copytree(AGENT / "src", agent / "src", ignore=shutil.ignore_patterns("__pycache__"))
    for item in ("package.json", "tsconfig.json"):
        shutil.copy(AGENT / item, agent / item)
    (agent / ".env").write_text(env)
    subprocess.run([sys.executable, str(agent / "src/privacy/install_hooks.py")], check=True,
                   capture_output=True, timeout=30)
    # The sandbox copy of the installer writes only inside the sandbox, never the checkout.
    assert snapshot_settings() == before, "sandbox installer changed a checkout settings file"
    hooks = json.loads((project / ".claude/settings.json").read_text())["hooks"]
    return project, hooks


def stop_worker(project):
    # The detached worker idles for 15 minutes. Stop only this sandbox's one.
    subprocess.run(["pkill", "-f", str(project)], capture_output=True)


def pre_event(project, tool, tool_input, call="toolu_synthetic"):
    return dict(session_id="synthetic-session", hook_event_name="PreToolUse", cwd=str(project),
                tool_name=tool, tool_input=tool_input, tool_use_id=call)


def run_command(project, hooks, event):
    command = hooks[event["hook_event_name"]][-1]["hooks"][0]["command"]
    result = subprocess.run(["sh", "-c", command], input=json.dumps(event), capture_output=True,
                            text=True, cwd=project, timeout=120,
                            env=dict(PATH=os.environ["PATH"], CLAUDE_PROJECT_DIR=str(project)))
    return json.loads(result.stdout)


class PolicyFixture(BaseHTTPRequestHandler):
    """Loopback stand-in for the policy service."""

    def log_message(self, *args):
        pass

    def do_GET(self):
        self.server.requests.append(self.path)
        self.send_response(500 if self.server.fail else 200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(b"{}" if self.server.fail else json.dumps(self.server.snapshot).encode())


class HandleDenyTest(unittest.TestCase):
    def test_pretooluse_refusals_deny_and_other_events_keep_block(self):
        vault = Vault()
        for tool in ["Bash", "Write", "Edit", "Grep", "mcp__synthetic"]:
            event = pre_event(AGENT, tool, {"command": "true"})
            self.assertTrue(denied(handle(copy.deepcopy(event), None, vault)), tool)
            post = handle(dict(event, hook_event_name="PostToolUse"), None, vault)
            self.assertIs(post["continue"], False)
            self.assertNotIn("hookSpecificOutput", post)
        prompt = dict(session_id="s", hook_event_name="UserPromptSubmit", prompt="use a@example.org")
        self.assertEqual(handle(prompt, None, vault), BLOCK)


class HookProcessDenyTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.tmp = temp.name

    def test_worker_refusal_and_exception_deny(self):
        project, hooks = sandbox(self.tmp, "worker")
        self.addCleanup(stop_worker, project)
        bash = pre_event(project, "Bash", {"command": "true"})
        self.assertTrue(denied(run_command(project, hooks, bash)))
        # Restricted path raises inside the worker: the exception path must deny too.
        secret = pre_event(project, "Read", {"file_path": str(project / "local-agent/.env")}, "toolu_2")
        self.assertTrue(denied(run_command(project, hooks, secret)))
        post = run_command(project, hooks, dict(bash, hook_event_name="PostToolUse"))
        self.assertIs(post["continue"], False)
        self.assertNotIn("hookSpecificOutput", post)

    def test_policy_refusals_deny(self):
        # Managed policy through a loopback fixture: BLOCK rule (gate exit 1) and failed sync (exit 2).
        server = ThreadingHTTPServer(("127.0.0.1", 0), PolicyFixture)
        self.addCleanup(server.server_close)
        server.requests, server.fail = [], False
        server.snapshot = dict(workspaceId=1, expiresAt="2099-01-01T00:00:00Z", policies=[dict(
            id=1, name="Block email", priority=1, status="ACTIVE", rules=[dict(id=1, ruleType="SENSITIVE_DATA",
            effect="BLOCK", condition={"sensitiveTypes": ["EMAIL"]})])])
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        env = ("LOCAL_WEBHOOK_TOKEN=synthetic-test-only-token\nAGENT_WORKSPACE_ID=1\n"
               f"AGENT_CREDENTIAL_TOKEN=synthetic\nBACKEND_BASE_URL=http://127.0.0.1:{server.server_port}\n")
        project, hooks = sandbox(self.tmp, "policy", env=env)
        self.addCleanup(stop_worker, project)
        sample = project / "sample.txt"
        sample.write_text("Contact alice@example.org\n")
        cases = [(False, "Local privacy policy rejected this operation."),
                 (True, "Cannot verify workspace policy. Check enrollment and policy service.")]
        for number, (fail, reason) in enumerate(cases):
            with self.subTest(reason=reason):
                server.fail = fail
                event = pre_event(project, "Read", {"file_path": str(sample)}, f"toolu_policy{number}")
                result = run_command(project, hooks, event)
                self.assertEqual(len(server.requests), number + 1)
                self.assertEqual(result.get("stopReason"), reason)
                self.assertTrue(denied(result))
                self.assertEqual(result["hookSpecificOutput"]["permissionDecisionReason"], reason)

    def test_client_exception_denies(self):
        # Without the model the worker dies after binding, so the hook client fails.
        project, hooks = sandbox(self.tmp, "client", bundle=False)
        self.addCleanup(stop_worker, project)
        sample = project / "sample.txt"
        sample.write_text("synthetic text\n")
        event = pre_event(project, "Read", {"file_path": str(sample)})
        self.assertTrue(denied(run_command(project, hooks, event)))

    def test_installer_fallback_denies_pretooluse_only(self):
        project, hooks = sandbox(self.tmp, "fallback", venv=False)
        self.assertEqual(set(hooks), {"PreToolUse", *OTHER_EVENTS})
        for event, entries in hooks.items():
            self.assertEqual(len(entries), 1, event)
        result = run_command(project, hooks, pre_event(project, "Write", {"file_path": "x"}))
        self.assertTrue(denied(result))
        for event in OTHER_EVENTS:
            self.assertEqual(run_command(project, hooks, dict(session_id="s", hook_event_name=event)),
                             OLD_FALLBACK, event)


class Provider(BaseHTTPRequestHandler):
    """Loopback stand-in for the AI provider: always asks for one tool call."""

    def log_message(self, *args):
        pass

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        self.server.requests.append(body)
        answer = b"tool_result" in body
        block = (dict(type="text", text="") if answer else
                 dict(type="tool_use", id=f"toolu_{len(self.server.requests)}", name=self.server.tool, input={}))
        delta = (dict(type="text_delta", text="done") if answer else
                 dict(type="input_json_delta", partial_json=json.dumps(self.server.tool_input)))
        usage = dict(input_tokens=1, output_tokens=1)
        message = dict(type="message", role="assistant", id="msg_synthetic", model="claude-sonnet-4-6",
                       content=[], stop_reason=None, usage=usage)
        events = [dict(type="message_start", message=message),
                  dict(type="content_block_start", index=0, content_block=block),
                  dict(type="content_block_delta", index=0, delta=delta),
                  dict(type="content_block_stop", index=0),
                  dict(type="message_delta", delta=dict(stop_reason="end_turn" if answer else "tool_use"),
                       usage=usage),
                  dict(type="message_stop")]
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for event in events:
            self.wfile.write(f"event: {event['type']}\ndata: {json.dumps(event)}\n\n".encode())


def summary(messages):
    """Sanitized evidence: message shapes only, never text or tool inputs."""
    rows = []
    for m in messages:
        row = [m.get("type"), m.get("subtype")]
        for c in (m.get("message") or {}).get("content") or []:
            if isinstance(c, dict) and c.get("type") in ("tool_use", "tool_result"):
                row.append((c["type"], c.get("name"), c.get("is_error")))
        if m.get("type") == "result":
            row.append(("permission_denials", [d.get("tool_name") for d in m.get("permission_denials") or []]))
        rows.append(tuple(row))
    return rows


class ClaudeCliDenyTest(unittest.TestCase):
    """Installed Claude CLI, loopback mock provider, dummy key, temporary HOME and project."""

    @classmethod
    def setUpClass(cls):
        assert shutil.which("claude"), "Claude CLI is required for this test"
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.tmp = Path(temp.name)
        cls.home = cls.tmp / "home"
        cls.home.mkdir()
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Provider)
        cls.addClassCleanup(cls.server.server_close)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.addClassCleanup(cls.server.shutdown)

    def ask(self, project, tool, tool_input):
        self.server.requests, self.server.tool, self.server.tool_input = [], tool, tool_input
        result = subprocess.run(
            ["claude", "-p", "use the tool once", "--setting-sources", "project", "--tools", tool,
             "--allowedTools", tool, "--max-turns", "2", "--no-session-persistence",
             "--strict-mcp-config", "--output-format", "stream-json", "--verbose"],
            cwd=project, stdin=subprocess.DEVNULL, capture_output=True, timeout=180,
            env=dict(PATH=os.environ["PATH"], HOME=str(self.home),
                     ANTHROPIC_BASE_URL=f"http://127.0.0.1:{self.server.server_port}",
                     ANTHROPIC_API_KEY="synthetic-dummy-key", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1"))
        messages = []
        for line in result.stdout.splitlines():
            try:
                messages.append(json.loads(line))
            except ValueError:
                pass
        return messages

    def targets(self, project):
        write, bash = project / "cli-write.txt", project / "cli-bash.txt"
        return [("Write", {"file_path": str(write), "content": "synthetic\n"}, write),
                ("Bash", {"command": f"touch '{bash}'"}, bash)]

    def assert_blocked(self, project):
        for tool, tool_input, target in self.targets(project):
            with self.subTest(tool=tool):
                messages = self.ask(project, tool, tool_input)
                evidence = summary(messages)
                self.assertTrue(self.server.requests, evidence)
                requested = [c for m in messages if m.get("type") == "assistant"
                             for c in m["message"]["content"] if c.get("type") == "tool_use"]
                self.assertEqual([c["name"] for c in requested], [tool], evidence)
                results = [m for m in messages if m.get("type") == "result"]
                self.assertTrue(results, evidence)
                denials = [d.get("tool_name") for d in results[-1].get("permission_denials") or []]
                self.assertIn(tool, denials, evidence)
                self.assertFalse(target.exists(), evidence)

    def test_control_cli_permits_write_and_bash_without_product_hook(self):
        project = self.tmp / "control"
        (project / ".claude").mkdir(parents=True)
        (project / ".claude/settings.json").write_text("{}\n")
        for tool, tool_input, target in self.targets(project):
            with self.subTest(tool=tool):
                evidence = summary(self.ask(project, tool, tool_input))
                self.assertTrue(target.exists(), evidence)
                target.unlink()

    def test_product_hook_denies_write_and_bash(self):
        project, _ = sandbox(self.tmp, "normal")
        self.addCleanup(stop_worker, project)
        self.assert_blocked(project)
        self.assertEqual(sorted(p.name for p in project.glob("cli-*")), [])

    def test_installer_fallback_denies_write_and_bash(self):
        project, hooks = sandbox(self.tmp, "fallback", venv=False)
        # Only the installer's PreToolUse entry; its interpreter is absent so the fallback answers.
        (project / ".claude/settings.json").write_text(json.dumps({"hooks": {"PreToolUse": hooks["PreToolUse"]}}))
        self.assert_blocked(project)
        self.assertEqual(sorted(p.name for p in project.glob("cli-*")), [])


if __name__ == "__main__":
    unittest.main()
