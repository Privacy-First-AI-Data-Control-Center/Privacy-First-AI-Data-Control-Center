"""End-to-end check: Claude CLI -> hooks + ONNX model -> real NestJS backend -> real PostgreSQL.

Needs Docker, the Claude CLI and built backend/dist. Uses a disposable in-memory database, a
temporary project and synthetic data. Never reads backend/.env or local-agent/.env. Only the AI
endpoint is fake: it records every byte the client would have sent to the provider.
"""
from http.server import ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.request

from claude_smoke import Mock, ROOT, check_no_restoration, redact, run_cli

BACKEND = ROOT.parent / "backend"
PRIVATE = {
    "PERSON": "Farhana Rahman",
    "EMAIL": "farhana.rahman@example.org",
    "PHONE": "+880 1712-345678",
    "PASSWORD": "Tr0ub4dor&3xyz",
}
SAMPLE = ("Customer record\nName: {PERSON}\nEmail: {EMAIL}\nPhone: {PHONE}\n"
          "db password = {PASSWORD}\nStatus: active since March\n").format(**PRIVATE)


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def call(url, body=None, token=None, method=None):
    request = urllib.request.Request(url, method=method or ("GET" if body is None else "POST"),
        data=None if body is None else json.dumps(body).encode(),
        headers={"Content-Type": "application/json", **({"Authorization": "Bearer " + token} if token else {})})
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            raw = response.read()
    except urllib.error.HTTPError as error:
        raise RuntimeError(f"{request.method} {url}: {error.code} {error.read()[:300]}") from None
    return json.loads(raw) if raw[:1] in (b"{", b"[") else raw.decode()


def wait(url, process, log):
    for _ in range(240):
        try:
            return call(url)
        except (OSError, RuntimeError):
            if process.poll() is not None:
                break
            time.sleep(.5)
    raise RuntimeError("Service did not start: " + redact(log.read_text(), PRIVATE.values()))


def ask_claude(project, home, server, prompt):
    server.payloads, server.tool = [], "Read"
    result = run_cli(["claude", "-p", prompt, "--setting-sources", "project", "--tools", "Read",
        "--allowedTools", "Read", "--max-turns", "2", "--no-session-persistence", "--strict-mcp-config",
        "--output-format", "stream-json", "--verbose"], cwd=project, stdin=subprocess.DEVNULL,
        env=dict(PATH=os.environ["PATH"], HOME=str(home), ANTHROPIC_BASE_URL=server.url,
                 ANTHROPIC_API_KEY="fake", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1"),
        timeout=150, check=False)
    sent = b"".join(server.payloads)
    for category, value in PRIVATE.items():
        assert value.encode() not in sent, category + " reached the AI endpoint"
    # No call may ever send the restoration message upstream or show it to the client.
    assert b"Local restored response" not in sent, "A restoration message reached the AI endpoint"
    assert b"Local restored response" not in result.stdout, "A restoration message reached the CLI"
    return len(server.payloads), sent, result.stdout.decode()


def main():
    container, processes = None, []
    with tempfile.TemporaryDirectory() as tmp, ThreadingHTTPServer(("127.0.0.1", 0), Mock) as ai:
        tmp = Path(tmp)
        try:
            db_port, api_port, agent_port = free_port(), free_port(), free_port()
            db_password = secrets.token_hex(16)
            container = subprocess.run(["docker", "run", "--rm", "-d", "--tmpfs", "/var/lib/postgresql/data",
                "-p", f"127.0.0.1:{db_port}:5432", "-e", "POSTGRES_PASSWORD=" + db_password,
                "postgres:16-alpine"], check=True, capture_output=True, text=True).stdout.strip()
            for _ in range(60):
                if subprocess.run(["docker", "exec", container, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"],
                                  capture_output=True).returncode == 0:
                    break
                time.sleep(.5)

            # Empty working directory: ConfigModule must not find the developer's backend/.env.
            (tmp / "api").mkdir()
            api_log = tmp / "api.log"
            backend = subprocess.Popen(["node", str(BACKEND / "dist/main.js")], cwd=tmp / "api",
                env=dict(PATH=os.environ["PATH"], HOME=str(tmp), NODE_ENV="development", PORT=str(api_port),
                    TYPEORM_SYNCHRONIZE="true", JWT_SECRET=secrets.token_hex(32),
                    DATABASE_URL=f"postgresql://postgres:{db_password}@127.0.0.1:{db_port}/postgres"),
                stdout=api_log.open("w"), stderr=subprocess.STDOUT)
            processes.append(backend)
            api = f"http://127.0.0.1:{api_port}/api/v1"
            wait(api + "/health", backend, api_log)
            print("ok  backend healthy on a disposable database")

            login = dict(email="owner@example.test", username="owner", password=secrets.token_hex(12),
                         displayName="Test Owner")
            call(api + "/auth/register", login)
            jwt = call(api + "/auth/login", dict(userId=login["email"], password=login["password"]))["accessToken"]
            workspace = call(api + "/workspace", dict(name="Live test"), jwt)["id"]
            base = f"{api}/workspaces/{workspace}"
            device = call(base + "/devices/enroll", dict(deviceName="live-test", platform="linux",
                osVersion="test", hostName="test"), jwt)["device"]["id"]
            code = call(f"{base}/devices/{device}/enrollment-code", {}, jwt)["enrollmentToken"]

            home, project = tmp / "home", tmp / "project"
            home.mkdir()
            agent = project / "local-agent"
            agent.mkdir(parents=True)
            for item in (".venv", "node_modules", "pii_secret_bundle"):
                (agent / item).symlink_to(ROOT / item)
            shutil.copytree(ROOT / "src", agent / "src")
            for item in ("package.json", "tsconfig.json"):
                shutil.copy(ROOT / item, agent / item)
            webhook = secrets.token_hex(32)
            env = [f"LOCAL_WEBHOOK_TOKEN={webhook}", f"PORT={agent_port}", f"BACKEND_BASE_URL={api}",
                   "SQLITE_DB_PATH=:memory:", f"AGENT_WORKSPACE_ID={workspace}"]
            (agent / ".env").write_text("\n".join(env) + "\n")

            def start_agent():
                log = tmp / "agent.log"
                process = subprocess.Popen(["node", "--import", "tsx", "src/main.ts"], cwd=agent,
                    env=dict(PATH=os.environ["PATH"], HOME=str(home)), stdout=log.open("a"), stderr=subprocess.STDOUT)
                processes.append(process)
                wait(f"http://127.0.0.1:{agent_port}/health", process, log)
                return process

            daemon = start_agent()
            issued = call(f"http://127.0.0.1:{agent_port}/enroll", dict(enrollmentToken=code), webhook)["backendResponse"]
            daemon.terminate(); daemon.wait(15)
            env += [f"AGENT_DEVICE_ID={issued['deviceId']}", f"AGENT_CREDENTIAL_TOKEN={issued['agentCredential']}"]
            (agent / ".env").write_text("\n".join(env) + "\n")
            start_agent()
            print("ok  agent enrolled with a one-time code")

            # The repository's own privacy hooks, plus the monitoring hook for this agent.
            settings = json.loads((ROOT.parent / ".claude/settings.json").read_text())
            for event in ("SessionStart", "PreToolUse", "PostToolUse", "PostToolUseFailure", "SessionEnd"):
                settings["hooks"].setdefault(event, []).append(dict(hooks=[dict(type="http", timeout=5,
                    url=f"http://127.0.0.1:{agent_port}/hooks/claude-code", headers={"x-webhook-token": webhook})]))
            (project / ".claude").mkdir()
            (project / ".claude/settings.json").write_text(json.dumps(settings))
            ai.sample = project / "customer.txt"
            ai.sample.write_text(SAMPLE)
            ai.url = f"http://127.0.0.1:{ai.server_port}"
            threading.Thread(target=ai.serve_forever, daemon=True).start()

            requests, sent, output = ask_claude(project, home, ai, "read the customer file")
            assert requests == 2 and sent.count(b"[[PRIVATE_") >= len(PRIVATE), (requests, redact(output, PRIVATE.values()))
            assert b"Status: active since March" in sent, "Ordinary text should still be readable"
            # Strict Stop: CLI output and every later request carry tokens only. Booleans, no values.
            check_no_restoration(output.encode(), PRIVATE.values())
            assert not any(value.encode() in sent for value in PRIVATE.values()), "An original reached the AI endpoint"
            print("ok  read allowed: name, email, phone and password masked, ordinary text kept, nothing restored for the client")

            requests, _, _ = ask_claude(project, home, ai, "write to " + PRIVATE["EMAIL"])
            assert requests == 0
            print("ok  prompt containing an email never sent")

            policy = call(base + "/policy", dict(name="Block email", status="ACTIVE", priority=10, rules=[dict(
                ruleType="SENSITIVE_DATA", effect="BLOCK", condition=dict(sensitiveTypes=["EMAIL"]))]), jwt)["id"]
            requests, _, _ = ask_claude(project, home, ai, "read the customer file")
            assert requests == 1
            print("ok  workspace BLOCK policy created in the backend stopped the read")
            call(f"{base}/policy/{policy}/disable", {}, jwt)
            requests, _, output = ask_claude(project, home, ai, "read the customer file")
            assert requests == 2, redact(output, PRIVATE.values())
            print("ok  read allowed again after disabling the policy")

            for _ in range(40):
                rows = subprocess.run(["docker", "exec", container, "pg_dump", "-U", "postgres", "--data-only",
                                       "--inserts"], check=True, capture_output=True, text=True).stdout
                events = [r for r in rows.splitlines() if r.startswith("INSERT INTO public.events ")]
                if events:
                    break
                time.sleep(.5)
            assert events, "No monitoring events reached the backend"
            assert not any(value in rows for value in PRIVATE.values()), "Private value stored in the backend"
            assert "Local restored response" not in rows, "A restoration message was stored in the backend"
            print(f"ok  {len(events)} monitoring events stored, no private value anywhere in the database")

            call(f"{base}/devices/{device}/revoke", {}, jwt)
            # Without a verified policy even a harmless prompt stops, so nothing at all is sent.
            unverified = "Cannot verify workspace policy"
            requests, _, output = ask_claude(project, home, ai, "read the customer file")
            assert requests == 0 and unverified in output, (requests, redact(output, PRIVATE.values()))
            print("ok  everything stopped after the device was revoked")
            backend.terminate(); backend.wait(15)
            requests, _, output = ask_claude(project, home, ai, "read the customer file")
            assert requests == 0 and unverified in output, (requests, redact(output, PRIVATE.values()))
            print("ok  everything stopped while the backend was offline\nPASS")
        finally:
            for process in processes:
                if process.poll() is None:
                    process.terminate()
            # The detached worker holds the model for 15 idle minutes. Stop only this project's one.
            subprocess.run(["pkill", "-f", str(tmp / "project")], capture_output=True)
            if container:
                subprocess.run(["docker", "stop", "-t", "1", container], capture_output=True)
            ai.shutdown()


if __name__ == "__main__":
    main()
