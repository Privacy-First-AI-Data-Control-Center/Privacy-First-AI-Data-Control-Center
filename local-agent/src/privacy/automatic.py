"""Claude Code command hooks and idle-expiring, memory-only Linux worker."""
import hashlib
import json
import os
import secrets
import select
import socket
import struct
import subprocess
import sys
import threading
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
MAX_FRAME = 2 * 1024 * 1024
POLICY_TIMEOUT = 12
POLICY_CODES = {"REJECTED": 1, "UNAVAILABLE": 2, "DEADLINE": 2}


class WorkerFailure(Exception):
    """Policy worker transport fault. Carries no payload data."""


class PolicyWorker:
    """One persistent Node policy child over private pipes, one outstanding request.

    Any fault fails the pending operation and discards the child. A later request starts
    a clean child. Requests are never resent and earlier decisions are never reused.
    """

    def __init__(self, command=None, timeout=POLICY_TIMEOUT):
        self.command, self.timeout, self.proc = command, timeout, None

    @property
    def pid(self):
        return self.proc.pid if self.proc else None

    def start(self):
        self.close()
        self.proc = subprocess.Popen(
            self.command or ["node", "--import", "tsx", "src/privacy/gate-cli.ts", "--worker"],
            cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, bufsize=0)
        os.set_blocking(self.proc.stdin.fileno(), False)
        os.set_blocking(self.proc.stdout.fileno(), False)

    def close(self):
        proc, self.proc = self.proc, None
        if proc:
            proc.kill()
            proc.wait()
            proc.stdin.close()
            proc.stdout.close()

    def inspect(self, payload):
        ident = secrets.token_hex(16)
        body = json.dumps({"id": ident, "deadline": int((time.time() + self.timeout) * 1000),
                           "request": payload}).encode()
        if len(body) > MAX_FRAME:
            raise ValueError("Request too large")
        if self.proc is None or self.proc.poll() is not None:
            self.start()
        try:
            reply = self._exchange(struct.pack(">I", len(body)) + body, ident,
                                   time.monotonic() + self.timeout)
        except BaseException as error:
            self.close()
            if not isinstance(error, Exception):
                raise
            reply = None
        if reply is None:
            # Raised outside the handler so no chained exception carries child output.
            raise WorkerFailure("Policy worker failed")
        if reply["ok"]:
            return reply["result"]
        raise subprocess.CalledProcessError(POLICY_CODES[reply["code"]], "policy-worker")

    def _exchange(self, frame, ident, end):
        self._send(frame, end)
        size = struct.unpack(">I", self._recv(4, end))[0]
        if size > MAX_FRAME:
            raise ValueError("Frame too large")
        reply = json.loads(self._recv(size, end).decode("utf-8"))
        if not isinstance(reply, dict) or reply.get("id") != ident:
            raise ValueError("Mismatched reply")
        if reply.get("ok") is False and set(reply) == {"id", "ok", "code"} \
                and reply["code"] in POLICY_CODES:
            return reply
        result = reply.get("result")
        if reply.get("ok") is True and set(reply) == {"id", "ok", "result"} \
                and isinstance(result, dict) and set(result) == {"spans", "warn"} \
                and type(result["warn"]) is bool and isinstance(result["spans"], list) \
                and all(isinstance(s, list) and len(s) == 2 and all(type(v) is int for v in s)
                        for s in result["spans"]):
            return reply
        raise ValueError("Malformed reply")

    def _send(self, data, end):
        fd, view = self.proc.stdin.fileno(), memoryview(data)
        while view:
            self._wait(fd, end, write=True)
            try:
                view = view[os.write(fd, view):]
            except BlockingIOError:
                continue

    def _recv(self, size, end):
        fd, chunks = self.proc.stdout.fileno(), []
        while size:
            self._wait(fd, end)
            try:
                chunk = os.read(fd, min(size, 65536))
            except BlockingIOError:
                continue
            if not chunk:
                raise EOFError("Policy worker exited")
            chunks.append(chunk)
            size -= len(chunk)
        return b"".join(chunks)

    @staticmethod
    def _wait(fd, end, write=False):
        left = end - time.monotonic()
        ready = select.select([] if write else [fd], [fd] if write else [], [], max(left, 0))
        if left <= 0 or not any(ready):
            raise TimeoutError("Policy worker deadline")


CATEGORIES = ("EMAIL", "SECRET_KEY", "AUTH_TOKEN", "PRIVATE_KEY", "SECRET_KEY")


def inspect(text, detector, path="", policy=None, body_start=0, cache=None, session=None):
    """Scan text, then always ask the managed policy. The cache only skips detection work.

    For .ts files text[body_start:] is parsed code: the assignment rule is replaced by Babel
    literal spans, every other finding is kept, the gate detects on the full text, and the
    gate's final spans must verify against the parsed program or the call raises."""
    if __package__:
        from .private_file import RULES
        from .scan_cache import validate_scan, version_key
        from . import code_profile
    else:
        from private_file import RULES
        from scan_cache import validate_scan, version_key
        import code_profile
    if len(RULES) != len(CATEGORIES):
        raise ValueError("Rule categories out of sync")
    if len(text.encode()) > MAX_TEXT or "\0" in text:
        raise ValueError("Invalid text")
    code = code_profile.is_code(path)
    if code and not (type(body_start) is int and 0 <= body_start <= len(text)):
        raise ValueError("Invalid body start")

    def scan():
        labels = set()
        spans = [tuple(s) if isinstance(s, list) else s
                 for s in (detector.spans(text, labels) if text else [])]
        if code:
            indexes, found, literals = code_profile.collect(text, RULES, body_start, ROOT)
            labels.update(CATEGORIES[index] for index in indexes)
            if literals:
                labels.add("SECRET_KEY")
            spans.extend(found)
        else:
            for index, span in code_profile.rule_matches(text, RULES):
                labels.add(CATEGORIES[index])
                spans.append(span)
        return spans, labels

    kind = "file" if path else "prompt"
    # The code profile changes rule handling, so the same text read as .ts or as plain text,
    # or with another body offset, never shares an entry.
    profile = ("ts", body_start) if code else ("plain",)
    versions = version_key(getattr(detector, "versions", None))
    if cache is not None and session is not None and versions:
        spans, labels = cache.scan(session, (str(PROJECT), kind, *profile, *versions), text, scan)
    else:
        spans, labels = map(list, validate_scan(text, *scan()))
    # Keep the validated tuples separate from the list handed to an in-process policy.
    payload = dict(tool="Read" if path else "UserPromptSubmit", path=path,
                   text=text, labels=labels, spans=list(spans))
    if code:
        payload["codeStart"] = body_start
    try:
        if policy is not None:
            result = policy.inspect(payload)
        else:
            result = json.loads(subprocess.run(
                ["node", "--import", "tsx", "src/privacy/gate-cli.ts"],
                cwd=ROOT, input=json.dumps(payload), text=True,
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                timeout=12, check=True).stdout)
        if code:
            # Recheck coverage and placement on every reply, including cache hits.
            code_profile.verify_document(text, result["spans"], body_start, ROOT, required=spans)
        return result
    except Exception:
        # Any policy error (refusal, expiry, revocation, unreachable, worker failure) or failed
        # edit verification drops every session's cached detection work now. An expired snapshot
        # surfaces as a refusal, so the exit code cannot separate the cases. The next request
        # still goes to the policy.
        if cache is not None:
            cache.clear()
        raise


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


def handle(event, detector, vault, policy=None, cache=None):
    return deny(event, decide(event, detector, vault, policy, cache))


def decide(event, detector, vault, policy=None, cache=None):
    sid = event["session_id"]
    kind = event["hook_event_name"]
    if kind == "SessionEnd":
        vault.close(sid)
        if cache is not None:
            cache.purge(sid)
        return {}
    if kind == "Stop":
        # Strict Stop: the client never receives restored plaintext. A user who needs one
        # original asks the separate local viewer (viewer.py), which is not reachable from here.
        return {}
    if kind == "UserPromptSubmit":
        if "@" in event["prompt"]:
            return BLOCK
        decision = inspect(event["prompt"], detector, policy=policy, cache=cache, session=sid)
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
        decision = inspect(text, detector, str(path), policy, cache=cache, session=sid)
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


def respond(event, detector, sessions, policy=None, cache=None):
    try:
        response = handle(event, detector, sessions, policy, cache)
    except subprocess.CalledProcessError as error:
        response = dict(BLOCK, stopReason=(
            "Cannot verify workspace policy. Check enrollment and policy service."
            if error.returncode == 2 else "Local privacy policy rejected this operation."
        ))
    except Exception:
        response = BLOCK
    return deny(event, response)


def serve(console=None):
    """Run the worker. `console` is set only by the opt-in foreground viewer (viewer.py).

    A regular background worker passes none, so reveal stays disabled. The worker has no reveal
    endpoint of its own. Binding fails if another worker is active, so nothing is taken over.
    """
    with socket.socket(socket.AF_UNIX) as server:
        server.bind(ADDRESS)
        server.listen(32)
        server.settimeout(5)
        from private_file import Detector
        detector = Detector()
        from vault import Vault
        sessions = Vault()
        from scan_cache import ScanCache
        cache = ScanCache()
        # One lock orders hook handling and the viewer's vault access. Never held while waiting for a person.
        lock, stop = threading.Lock(), threading.Event()
        # Warm one Node policy child alongside this worker. It restarts lazily after faults.
        policy = PolicyWorker()
        try:
            policy.start()
        except OSError:
            policy.close()
        try:
            if console:
                console(sessions, lock, stop)
            last = time.monotonic()
            while not stop.is_set():
                with lock:
                    sessions.expire()
                    cache.expire()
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
                    except Exception:
                        response = BLOCK
                    else:
                        with lock:
                            response = respond(event, detector, sessions, policy, cache)
                    response = deny(event, response)
                    try:
                        peer.sendall(json.dumps(response).encode())
                    except OSError:
                        pass
                    finally:
                        event = response = None
        finally:
            stop.set()
            cache.clear()
            policy.close()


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
