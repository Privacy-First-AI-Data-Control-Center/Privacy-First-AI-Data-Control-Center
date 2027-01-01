import copy
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import subprocess
import tempfile
import threading
import unittest
from unittest.mock import patch

from cryptography.exceptions import InvalidTag
from src.privacy import automatic
from src.privacy.automatic import handle, BLOCK
from src.privacy.vault import Vault, TTL, MAX_BYTES


class VaultTest(unittest.TestCase):
    def test_isolation_cap_expiry_and_integrity(self):
        now = [0]
        vault = Vault(lambda: now[0])
        a, b = [vault.get(s, True) for s in ("a", "b")]
        original = "alice@example.org"
        token = a.put(original)
        self.assertEqual(a.put(original), token)
        self.assertNotEqual(b.put(original), token)
        self.assertNotIn(original.encode(), a.values[token])
        self.assertEqual(b.restore(token), token)
        self.assertEqual(a.restore(token+token), original*2)
        with self.assertRaises(ValueError):
            a.put("x"*MAX_BYTES)
        a.values[token] = a.values[token][:-1] + bytes([a.values[token][-1] ^ 1])
        with self.assertRaises(InvalidTag):
            a.restore(token)
        vault.close("a")
        self.assertIsNone(vault.get("a"))
        now[0] = TTL
        self.assertIsNone(vault.get("b"))


class FakeDetector:
    def spans(self, text, labels):
        if text.startswith("Alice"):
            labels.add("PERSON")
            yield 0, 5


class PolicyFixture(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.server.requests.append(self.path)
        self.send_response(200)
        self.send_header("Content-Type","application/json")
        self.end_headers()
        self.wfile.write(json.dumps(self.server.snapshot).encode())


class HookTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        for item in ["src", "node_modules", "package.json", "tsconfig.json"]:
            (self.root/item).symlink_to(automatic.ROOT/item)
        self.env = self.root/".env"
        self.env.write_text("LOCAL_WEBHOOK_TOKEN=synthetic-test-only-token\n")
        self.enterContext(patch.multiple(automatic, ROOT=self.root, PROJECT=self.root))
        self.enterContext(patch.dict(os.environ, {"PATH":os.environ["PATH"]},clear=True))
        self.vault = Vault()
        self.path = self.root/"sample.txt"
        self.text = "Alice contact alice@example.org"
        self.path.write_text(self.text)
        self.pre = dict(session_id="test", hook_event_name="PreToolUse", tool_name="Read",
                        tool_use_id="call1",tool_input={"file_path":str(self.path)})
        self.post = dict(self.pre,hook_event_name="PostToolUse",tool_response={
            "type":"text","file":{"filePath":str(self.path),"content":self.text}})

    def run_hook(self,event):
        return handle(copy.deepcopy(event),FakeDetector(),self.vault)

    def test_matching_read_and_restoration(self):
        self.assertEqual(self.run_hook(self.pre),{})
        masked = self.run_hook(self.post)["hookSpecificOutput"]["updatedToolOutput"]["file"]["content"]
        self.assertNotIn("Alice",masked)
        self.assertNotIn("alice@example.org",masked)
        self.assertEqual(self.run_hook(self.post),BLOCK)
        stop = dict(session_id="test",hook_event_name="Stop",last_assistant_message=masked)
        self.assertIn("[[PRIVATE_",masked)
        # Strict Stop: the client never receives restored plaintext. Assertions below report
        # booleans only, so a failure cannot print an original or a token.
        result = self.run_hook(stop)
        self.assertTrue(result == {},"Stop must return an empty object")
        self.assertFalse(any(value in json.dumps(result) for value in ("Alice","alice@example.org")),
                         "Stop output contains an original value")
        self.assertFalse("Local restored response" in json.dumps(result),"Stop output restores a reply")
        # The trusted vault can still round-trip, but only in-process and never through a hook.
        session = self.vault.get("test")
        self.assertTrue(session.restore(masked) == self.text,"Vault round-trip broke")
        self.run_hook(dict(stop,hook_event_name="SessionEnd"))
        self.assertTrue(self.run_hook(stop) == {},"Stop after SessionEnd must be empty")
        self.assertIsNone(self.vault.get("test"))

    def test_failed_checks(self):
        for tool in ["Bash","Write","Grep","Edit","mcp__read"]:
            self.assertFalse(self.run_hook(dict(self.pre,tool_name=tool))["continue"])
        self.assertEqual(self.run_hook(dict(self.pre,hook_event_name="UserPromptSubmit",
                                             prompt="use alice@example.org")),BLOCK)
        self.assertEqual(self.run_hook(self.post),BLOCK)
        self.assertEqual(self.run_hook(self.pre),{})
        self.post["tool_response"]["file"]["content"] = "changed"
        self.assertEqual(self.run_hook(self.post),BLOCK)
        with self.assertRaises(ValueError):
            self.run_hook(dict(self.pre,tool_input={"file_path":str(self.env)}))

    def test_managed_policy(self):
        server = HTTPServer(("127.0.0.1",0),PolicyFixture)
        self.addCleanup(server.server_close)
        server.requests = []
        server.snapshot = dict(workspaceId=1, expiresAt="2099-01-01T00:00:00Z",policies=[dict(
            id=1, priority=1,name="Block names", status="ACTIVE",rules=[dict(id=1,
            effect="BLOCK",ruleType="SENSITIVE_DATA",condition={"sensitiveTypes":["PERSON"]})])])
        threading.Thread(target=server.serve_forever,daemon=True).start()
        self.addCleanup(server.shutdown)
        with self.env.open("a") as f:
            f.write(f"AGENT_WORKSPACE_ID=1\nAGENT_CREDENTIAL_TOKEN=synthetic\nBACKEND_BASE_URL=http://127.0.0.1:{server.server_port}\n")
        with self.assertRaises(subprocess.CalledProcessError):
            self.run_hook(self.pre)
        server.snapshot["policies"] = []
        self.assertEqual(self.run_hook(self.pre),{})
        server.snapshot["expiresAt"] = "2000-01-01T00:00:00Z"
        with self.assertRaises(subprocess.CalledProcessError):
            self.run_hook(dict(self.pre,tool_use_id="second"))
        self.assertEqual(server.requests,["/agent/policies/active?workspaceId=1"]*3)
        server.shutdown()
        server.server_close()
        with self.assertRaises(subprocess.CalledProcessError):
            self.run_hook(dict(self.pre,tool_use_id="offline"))
