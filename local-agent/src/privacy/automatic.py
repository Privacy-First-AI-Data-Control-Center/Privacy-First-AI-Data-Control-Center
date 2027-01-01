"""Claude Code command hooks and idle-expiring, memory-only Linux worker."""
import hashlib
import json
import os
import socket
import struct
import subprocess
import sys
import time
from pathlib import Path

# One abstract Unix socket per user and project. No mapping files on disk.
project = hashlib.sha256(os.fsencode(Path(__file__).resolve())).hexdigest()[:20]
ADDRESS = f"\0privacy-file-v6-{os.getuid()}-{project}"
TTL = 900
BLOCK = {"continue": False, "stopReason": "Local privacy scan unavailable or unsupported output."}


ROOT = Path(__file__).resolve().parents[2]
PROJECT = ROOT.parent
MAX_TEXT = 65536


def inspect(text, detector, path=""):
    if __package__:
        from .private_file import RULES
    else:
        from private_file import RULES
    import re
    if len(text.encode()) > MAX_TEXT or "\0" in text:
        raise ValueError("Invalid text")
    labels = set()
    spans = list(detector.spans(text, labels)) if text else []
    for category, rule in zip(("EMAIL","SECRET_KEY","AUTH_TOKEN","PRIVATE_KEY","SECRET_KEY"), RULES, strict=True):
        for match in re.finditer(rule, text):
            labels.add(category)
            spans.append(match.span(1))
    payload = dict(tool="Read" if path else "UserPromptSubmit", path=path,
                   text=text, labels=sorted(labels), spans=spans)
    result = subprocess.run(["node", "--import", "tsx", "src/privacy/gate-cli.ts"],
                            cwd=ROOT, input=json.dumps(payload), text=True,
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                            timeout=12, check=True)
    return json.loads(result.stdout)


def read_path(event):
    data = event["tool_input"]
    if set(data) != {"file_path"}:
        raise ValueError("Only whole files")
    path = Path(data["file_path"])
    if not path.is_absolute():
        path = Path(event["cwd"]) / path
    real = path.resolve(strict=True)
    relative = real.relative_to(PROJECT)
    if real != path or any(part.startswith(".") for part in relative.parts):
        raise ValueError("Restricted path")
    if not real.is_file() or real.stat().st_nlink != 1 or real.stat().st_size > MAX_TEXT:
        raise ValueError("Unsupported file")
    return real


def deny(event, response):
    """A PreToolUse refusal must also deny the call. continue:false alone lets the tool run."""
    if isinstance(event, dict) and event.get("hook_event_name") == "PreToolUse" \
            and response.get("continue") is False:
        response = dict(response, hookSpecificOutput={
            "hookEventName": "PreToolUse", "permissionDecision": "deny",
            "permissionDecisionReason": response.get("stopReason", BLOCK["stopReason"])})
    return response


def handle(event, detector, vault):
    return deny(event, decide(event, detector, vault))


def decide(event, detector, vault):
    sid = event["session_id"]
    kind = event["hook_event_name"]
    if kind == "SessionEnd":
        vault.close(sid)
        return {}
    if kind == "Stop":
        session = vault.get(sid)
        message = event.get("last_assistant_message") or ""
        if not session or len(message) > MAX_TEXT:
            return {}
        restored = session.restore(message)
        if restored == message:
            return {}
        safe = "".join(c if c.isprintable() or c in "\n\t" else repr(c)[1:-1] for c in restored)
        return {"systemMessage": "Local restored response\n" + safe}
    if kind == "UserPromptSubmit":
        if "@" in event["prompt"]:
            return BLOCK
        decision = inspect(event["prompt"], detector)
        if decision["spans"]:
            return BLOCK
        return {"systemMessage": "Workspace policy warning"} if decision["warn"] else {}
    if kind not in ("PreToolUse", "PostToolUse") or event.get("tool_name") != "Read":
        return dict(BLOCK, stopReason="Protected session permits only successful whole-file Read calls.")
    path = read_path(event)
    call = event["tool_use_id"]
    if not isinstance(call, str) or not 1 <= len(call) <= 256:
        return BLOCK
    session = vault.get(sid, create=kind == "PreToolUse")
    if kind == "PreToolUse":
        if len(session.reads) >= 32 or call in session.reads:
            return BLOCK
        with path.open("rb") as source:
            raw = source.read(MAX_TEXT+1)
        text = raw.decode("utf-8").replace("\r\n", "\n")
        decision = inspect(text, detector, str(path))
        # Bind the exact inspected bytes to one invocation. Never cache the file.
        if len(decision["spans"]) > 2048:
            return BLOCK
        session.reads[call] = (str(path), hashlib.sha256(text.encode()).digest(), decision["spans"])
        return {"systemMessage": "Workspace policy warning"} if decision["warn"] else {}
    if not session:
        return BLOCK
    approved = session.reads.pop(call, None)
    output = event["tool_response"]
    if not approved or output.get("type") != "text" or set(output) != {"type", "file"}:
        return BLOCK
    file = output["file"]
    if set(file) - {"filePath", "content", "numLines", "startLine", "totalLines"}:
        return BLOCK
    if file.get("filePath") != str(path) or approved[0] != str(path):
        return BLOCK
    if any(type(file[k]) is not int for k in file.keys() - {"filePath", "content"}):
        return BLOCK
    text = file["content"]
    if hashlib.sha256(text.encode()).digest() != approved[1]:
        return BLOCK
    parts, cursor = [], 0
    for start, end in approved[2]:
        if not cursor <= start < end <= len(text):
            return BLOCK
        parts.extend([text[cursor:start], session.put(text[start:end])])
        cursor = end
    file["content"] = "".join(parts) + text[cursor:]
    return {"hookSpecificOutput": {
        "hookEventName": "PostToolUse", "updatedToolOutput": output,
        "additionalContext": "Keep [[PRIVATE_...]] tokens unchanged when quoting values. Never seek their originals."
    }}


def same_user(peer):
    credentials = peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12)
    return struct.unpack("3i", credentials)[1] == os.getuid()


def serve():
    with socket.socket(socket.AF_UNIX) as server:
        server.bind(ADDRESS)
        server.listen(32)
        server.settimeout(5)
        from private_file import Detector
        detector = Detector()
        from vault import Vault
        sessions = Vault()
        last = time.monotonic()
        while True:
            sessions.expire()
            try:
                peer, _ = server.accept()
            except TimeoutError:
                if time.monotonic() - last > TTL:
                    return
                continue
            with peer:
                if not same_user(peer):
                    continue
                last = time.monotonic()
                peer.settimeout(5)
                event = None
                try:
                    event = json.loads(peer.makefile("rb").readline(4 * 1024 * 1024))
                    response = handle(event, detector, sessions)
                except subprocess.CalledProcessError as error:
                    response = dict(BLOCK, stopReason=(
                        "Cannot verify workspace policy. Check enrollment and policy service."
                        if error.returncode == 2 else "Local privacy policy rejected this operation."
                    ))
                except Exception:
                    response = BLOCK
                response = deny(event, response)
                try:
                    peer.sendall(json.dumps(response).encode())
                except OSError:
                    pass
                finally:
                    event = response = None


def request(event):
    with socket.socket(socket.AF_UNIX) as client:
        client.settimeout(100)
        for attempt in range(100):
            try:
                client.connect(ADDRESS)
                break
            except ConnectionRefusedError:
                if event["hook_event_name"] in ("Stop", "SessionEnd"):
                    return {}
                if attempt == 0:
                    subprocess.run([sys.executable, __file__, "launch"], check=True, start_new_session=True,
                                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                     stderr=subprocess.DEVNULL)
                time.sleep(.05)
        if not same_user(client):
            return BLOCK
        client.sendall(json.dumps(event).encode() + b"\n")
        return json.load(client.makefile("rb"))


if __name__ == "__main__":
    if sys.argv[1:] == ["launch"]:
        # Detach the worker so the short-lived hook can reap its launcher.
        if os.fork() == 0:
            serve()
    else:
        event = None
        try:
            event = json.load(sys.stdin)
            result = request(event)
        except Exception:
            result = BLOCK
        print(json.dumps(deny(event, result)))
