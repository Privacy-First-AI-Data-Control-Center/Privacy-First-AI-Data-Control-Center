"""Persistent Node policy worker: reuse, revalidation, fault denial and recovery. Synthetic data only."""
import copy
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import HTTPServer
from pathlib import Path
from unittest.mock import patch

from src.privacy import automatic
from src.privacy.automatic import BLOCK, PolicyWorker, WorkerFailure, handle, respond
from src.privacy.vault import Vault
from tests.privacy.test_automatic import FakeDetector, PolicyFixture

TEXT = "synthetic-marker-7f3a contact"
PAYLOAD = dict(tool="UserPromptSubmit", path="", text=TEXT, labels=[], spans=[])
OK = {"spans": [], "warn": False}

# A stand-in child speaking the same frame protocol. Its first spawn misbehaves on its
# first request according to MODE; every later request or spawn answers normally.
FAKE = r'''
import json, os, struct, sys, time
mode, state = sys.argv[1], sys.argv[2]
spawns = os.path.join(state, "spawns")
with open(spawns, "a") as f:
    f.write(f"{os.getpid()}\n")
first = len(open(spawns).read().split()) == 1
count = 0
inp, out = sys.stdin.buffer, sys.stdout.buffer
def send(raw):
    out.write(struct.pack(">I", len(raw)) + raw)
    out.flush()
while True:
    head = inp.read(4)
    if len(head) < 4:
        break
    frame = json.loads(inp.read(struct.unpack(">I", head)[0]))
    count += 1
    with open(os.path.join(state, f"requests-{os.getpid()}"), "a") as f:
        f.write("1\n")
    m = mode if first and count == 1 else "good"
    reply = {"id": frame["id"], "ok": True, "result": {"spans": [], "warn": False}}
    if m == "malformed":
        out.write(struct.pack(">I", 5) + b"notjs"); out.flush(); continue
    if m == "oversized":
        out.write(struct.pack(">I", 64 * 1024 * 1024)); out.flush(); time.sleep(30)
    if m == "mismatched":
        reply["id"] = "0" * 32
    if m == "badshape":
        reply["result"] = {"spans": "x", "warn": False}
    if m == "crash":
        os._exit(1)
    if m == "timeout":
        time.sleep(30)
    if m in ("REJECTED", "UNAVAILABLE", "DEADLINE"):
        reply = {"id": frame["id"], "ok": False, "code": m}
    send(json.dumps(reply).encode())
'''


class FakeChildTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dir = Path(temp.name)
        (self.dir / "fake.py").write_text(FAKE)

    def worker(self, mode, timeout=5.0):
        state = self.dir / mode
        state.mkdir()
        worker = PolicyWorker(command=[sys.executable, "-I", str(self.dir / "fake.py"), mode, str(state)],
                              timeout=timeout)
        self.addCleanup(worker.close)
        return worker, state

    @staticmethod
    def spawns(state):
        return [int(p) for p in (state / "spawns").read_text().split()]

    @staticmethod
    def requests(state, pid):
        return len((state / f"requests-{pid}").read_text().split())

    def test_fault_denies_discards_child_and_recovers_on_next_request(self):
        for mode in ["malformed", "oversized", "mismatched", "badshape", "crash", "timeout"]:
            with self.subTest(mode=mode):
                worker, state = self.worker(mode, timeout=1.0 if mode == "timeout" else 5.0)
                started = time.monotonic()
                with self.assertRaises(WorkerFailure) as caught:
                    worker.inspect(copy.deepcopy(PAYLOAD))
                self.assertLess(time.monotonic() - started, 4)
                self.assertNotIn("synthetic-marker", str(caught.exception))
                self.assertIsNone(worker.pid)
                first = self.spawns(state)[0]
                with self.assertRaises(ProcessLookupError):
                    os.kill(first, 0)
                # Never resent automatically.
                self.assertEqual(self.requests(state, first), 1)
                self.assertEqual(worker.inspect(copy.deepcopy(PAYLOAD)), OK)
                self.assertEqual(len(self.spawns(state)), 2)
                self.assertEqual(self.requests(state, first), 1)

    def test_policy_decisions_fail_the_operation_but_keep_the_child(self):
        for code, returncode in [("REJECTED", 1), ("UNAVAILABLE", 2), ("DEADLINE", 2)]:
            with self.subTest(code=code):
                worker, state = self.worker(code)
                with self.assertRaises(subprocess.CalledProcessError) as caught:
                    worker.inspect(copy.deepcopy(PAYLOAD))
                self.assertEqual(caught.exception.returncode, returncode)
                pid = worker.pid
                self.assertEqual(worker.inspect(copy.deepcopy(PAYLOAD)), OK)
                self.assertEqual(worker.pid, pid)
                self.assertEqual(self.spawns(state), [pid])

    def test_worker_failure_is_a_blocking_hook_response(self):
        worker, _ = self.worker("crash")
        event = dict(session_id="s", hook_event_name="UserPromptSubmit", prompt=TEXT)
        self.assertEqual(respond(event, FakeDetector(), Vault(), worker), BLOCK)
        self.assertEqual(respond(event, FakeDetector(), Vault(), worker), {})


class NodeWorkerTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        for item in ["src", "node_modules", "package.json", "tsconfig.json"]:
            (self.root / item).symlink_to(automatic.ROOT / item)
        self.env = self.root / ".env"
        self.env.write_text("LOCAL_WEBHOOK_TOKEN=synthetic-test-only-token\n")
        self.enterContext(patch.multiple(automatic, ROOT=self.root, PROJECT=self.root))
        self.enterContext(patch.dict(os.environ, {"PATH": os.environ["PATH"]}, clear=True))
        self.vault = Vault()
        self.path = self.root / "sample.txt"
        self.text = "Alice contact alice@example.org"
        self.path.write_text(self.text)
        self.pre = dict(session_id="test", hook_event_name="PreToolUse", tool_name="Read",
                        tool_use_id="call1", tool_input={"file_path": str(self.path)})
        self.post = dict(self.pre, hook_event_name="PostToolUse", tool_response={
            "type": "text", "file": {"filePath": str(self.path), "content": self.text}})
        self.worker = PolicyWorker()
        self.addCleanup(self.worker.close)

    def run_hook(self, event):
        return handle(copy.deepcopy(event), FakeDetector(), self.vault, self.worker)

    def test_reuses_one_node_process_across_operations(self):
        self.assertEqual(self.run_hook(self.pre), {})
        pid = self.worker.pid
        self.assertIsNotNone(pid)
        masked = self.run_hook(self.post)["hookSpecificOutput"]["updatedToolOutput"]["file"]["content"]
        self.assertNotIn("alice@example.org", masked)
        self.assertEqual(self.run_hook(dict(self.pre, tool_use_id="call2")), {})
        prompt = dict(session_id="other", hook_event_name="UserPromptSubmit", prompt="Alice says hi")
        self.assertEqual(self.run_hook(prompt), BLOCK)
        self.assertEqual(self.run_hook(dict(prompt, prompt="plain words")), {})
        self.assertEqual(self.worker.pid, pid)

    def test_revalidates_managed_policy_for_every_operation(self):
        server = HTTPServer(("127.0.0.1", 0), PolicyFixture)
        self.addCleanup(server.server_close)
        server.requests = []
        server.snapshot = dict(workspaceId=1, expiresAt="2099-01-01T00:00:00Z", policies=[dict(
            id=1, priority=1, name="Block names", status="ACTIVE", rules=[dict(id=1,
            effect="BLOCK", ruleType="SENSITIVE_DATA", condition={"sensitiveTypes": ["PERSON"]})])])
        threading.Thread(target=server.serve_forever, daemon=True).start()
        with self.env.open("a") as f:
            f.write(f"AGENT_WORKSPACE_ID=1\nAGENT_CREDENTIAL_TOKEN=synthetic\n"
                    f"BACKEND_BASE_URL=http://127.0.0.1:{server.server_port}\n")
        call = iter(f"call{n}" for n in range(10))

        def attempt(returncode=None):
            event = dict(self.pre, tool_use_id=next(call))
            if returncode is None:
                return self.run_hook(event)
            with self.assertRaises(subprocess.CalledProcessError) as caught:
                self.run_hook(event)
            self.assertEqual(caught.exception.returncode, returncode)

        attempt(1)
        pid = self.worker.pid
        server.snapshot["policies"] = []
        self.assertEqual(attempt(), {})
        server.snapshot["expiresAt"] = "2000-01-01T00:00:00Z"
        attempt(2)
        server.snapshot.update(expiresAt="2099-01-01T00:00:00Z", workspaceId=2)
        attempt(2)
        server.snapshot["workspaceId"] = 1
        self.assertEqual(attempt(), {})
        self.assertEqual(server.requests, ["/agent/policies/active?workspaceId=1"] * 5)
        server.shutdown()
        server.server_close()
        attempt(2)
        self.assertEqual(self.worker.pid, pid)


if __name__ == "__main__":
    unittest.main()
