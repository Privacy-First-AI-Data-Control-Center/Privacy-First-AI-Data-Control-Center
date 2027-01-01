"""Opt-in local viewer: a foreground worker that owns its own terminal. Synthetic data only.

There is no viewer socket and no descriptor passing. Only a person typing at the viewer's own
controlling terminal can reveal one value. Assertions report booleans, never the values.
"""
import contextlib
import io
import json
import os
import pty
import re
import select
import secrets
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import unittest.mock
from pathlib import Path

from src.privacy import automatic, viewer
from src.privacy.automatic import handle
from src.privacy.vault import TTL, Vault
from src.privacy.viewer import MESSAGES, Viewer, trusted_terminal

SECRET = "Alice Example <alice@example.org>"
OTHER = "bob@example.net"
MISSING = "[[PRIVATE_" + "0" * 32 + "]]"
VALUE = "SYNTH-SECRET-42"
HARNESS = Path(__file__).with_name("viewer_worker.py")
TOKEN = re.compile(r"\[\[PRIVATE_[0-9a-f]{32}\]\]")


class Console:
    """The person at a terminal: reads what it shows, types lines into it."""

    def __init__(self, master):
        self.master, self.text, self.pos = master, "", 0

    def read(self, wait=.05):
        if not select.select([self.master], [], [], wait)[0]:
            return False
        try:
            self.text += os.read(self.master, 4096).decode("utf-8", "replace")
        except OSError:
            return False
        return True

    def expect(self, marker, wait=20):
        end = time.monotonic() + wait
        while time.monotonic() < end:
            at = self.text.find(marker, self.pos)
            if at >= 0:
                self.pos = at + len(marker)
                return True
            self.read()
        return False

    def type(self, line):
        os.write(self.master, line.encode() + b"\n")

    def settle(self, quiet=.3):
        while self.read(quiet):
            pass


class Terminal:
    """A pseudo terminal pair for in-process Viewer tests."""

    def __init__(self, test):
        self.master, self.slave = pty.openpty()
        test.addCleanup(os.close, self.master)
        test.addCleanup(os.close, self.slave)
        self.console = Console(self.master)

    def run(self, call, answer=None, before_answer=None):
        box, sent = {}, False
        thread = threading.Thread(target=lambda: box.update(status=call()))
        thread.start()
        end = time.monotonic() + 5
        while thread.is_alive() and time.monotonic() < end:
            self.console.read(.02)
            if answer is not None and not sent and "confirm" in self.console.text:
                if before_answer:
                    before_answer()
                os.write(self.master, answer)
                sent = True
        thread.join()
        self.console.settle(.1)
        return box.get("status"), self.console.text


class ViewerTest(unittest.TestCase):
    def setUp(self):
        self.now = [0]
        self.vault = Vault(lambda: self.now[0])
        self.session = self.vault.get("s1", True)
        self.token = self.session.put(SECRET)
        self.other = self.session.put(OTHER)
        self.term = Terminal(self)
        self.viewer = Viewer(self.vault, threading.Lock(), self.term.slave, timeout=.5)
        self.out, self.err = io.StringIO(), io.StringIO()
        stack = contextlib.ExitStack()
        stack.enter_context(contextlib.redirect_stdout(self.out))
        stack.enter_context(contextlib.redirect_stderr(self.err))
        self.addCleanup(stack.close)

    def reveal(self, token=None, answer=b"reveal\n", **kw):
        return self.term.run(lambda: self.viewer.reveal(token or self.token), answer, **kw)

    def assertQuiet(self):
        """No plaintext in any diagnostic stream."""
        for stream in (self.out, self.err):
            self.assertFalse(SECRET in stream.getvalue() or OTHER in stream.getvalue(), "Plaintext in diagnostics")

    def test_explicit_consent_shows_only_the_selected_value_on_the_terminal(self):
        status, shown = self.reveal()
        self.assertTrue(status == "shown", "Consent should reveal")
        self.assertTrue(SECRET in shown, "The selected value must appear on the terminal")
        self.assertFalse(OTHER in shown, "Only the one selected token may be shown")
        self.assertQuiet()

    def test_no_consent_shows_nothing(self):
        for answer in (None, b"\n", b"yes\n", b"REVEAL now\n", b"reveal please\n"):
            with self.subTest(answer=answer):
                status, shown = self.reveal(answer=answer)
                self.assertTrue(status == "declined", "Anything but explicit consent must decline")
                self.assertFalse(SECRET in shown, "Plaintext shown without consent")
        self.assertQuiet()

    def test_typed_ahead_consent_is_discarded(self):
        os.write(self.term.master, b"reveal\n")
        status, shown = self.reveal(answer=None)
        self.assertTrue(status == "declined", "Input that predates the prompt is not consent")
        self.assertFalse(SECRET in shown, "Plaintext shown without consent")

    def test_only_a_real_terminal_can_be_trusted(self):
        read, write = os.pipe()
        self.addCleanup(os.close, read)
        self.addCleanup(os.close, write)
        with self.assertRaises(ValueError):
            Viewer(self.vault, threading.Lock(), write)
        with self.assertRaises(ValueError):
            Viewer(self.vault, threading.Lock(), -1)

    def test_a_terminal_that_is_not_this_processes_own_foreground_terminal_is_refused(self):
        # A pseudo terminal someone else holds is a terminal, but not this process's controlling one.
        with self.assertRaises(OSError):
            trusted_terminal(os.ttyname(self.term.slave))
        with self.assertRaises(OSError):
            trusted_terminal("/nonexistent/terminal")

    def test_wrong_user_cannot_use_the_viewer(self):
        other = os.getuid() + 1
        # The viewer's terminal must belong to the user who runs the worker.
        with self.assertRaises(ValueError):
            Viewer(self.vault, threading.Lock(), self.term.slave, owner=other)
        with self.assertRaises(PermissionError):
            trusted_terminal(os.ttyname(self.term.slave), owner=other)
        # The hook socket, the only way a value enters the vault, also serves one user only.
        peer = lambda uid: unittest.mock.Mock(getsockopt=lambda *a: struct.pack("3i", 1, uid, 1))
        self.assertTrue(automatic.same_user(peer(os.getuid())), "The owner is served")
        self.assertFalse(automatic.same_user(peer(other)), "Another user must not be served")

    def test_unknown_or_malformed_token(self):
        for token in (MISSING, "not-a-token", SECRET, self.token[:-3] + "]]"):
            with self.subTest(well_formed=token == MISSING):
                status, shown = self.reveal(token=token)
                self.assertTrue(status == "unknown", "Unknown token must not reveal")
                self.assertFalse(SECRET in shown, "Plaintext shown for an unknown token")
        self.assertQuiet()

    def test_a_closed_sessions_token_is_unknown(self):
        other = self.vault.get("s2", True)
        self.assertTrue(other.put(SECRET) != self.token, "Tokens are per session")
        self.vault.close("s1")
        status, shown = self.reveal(token=self.token)
        self.assertTrue(status == "unknown", "A closed session's token must be unknown")
        self.assertFalse(SECRET in shown, "Plaintext shown from a closed session")

    def test_expiry_before_the_prompt(self):
        self.now[0] = TTL
        status, shown = self.reveal()
        self.assertTrue(status == "unknown", "An expired session must not reveal")
        self.assertFalse(SECRET in shown, "Plaintext shown after expiry")
        self.assertQuiet()

    def test_expiry_while_waiting_for_consent(self):
        status, shown = self.reveal(before_answer=lambda: self.now.__setitem__(0, TTL))
        self.assertTrue(status == "unknown", "Expiry while waiting for consent must win")
        self.assertFalse(SECRET in shown, "Plaintext shown after expiry during the prompt")
        self.assertQuiet()

    def test_session_end_removes_the_value(self):
        end = dict(session_id="s1", hook_event_name="SessionEnd")
        self.assertTrue(handle(end, None, self.vault) == {}, "SessionEnd should answer empty")
        status, shown = self.reveal()
        self.assertTrue(status == "unknown", "Nothing can be revealed after SessionEnd")
        self.assertFalse(SECRET in shown, "Plaintext shown after SessionEnd")

    def test_session_end_while_waiting_for_consent(self):
        status, shown = self.reveal(before_answer=lambda: handle(
            dict(session_id="s1", hook_event_name="SessionEnd"), None, self.vault))
        self.assertTrue(status == "unknown", "SessionEnd while waiting for consent must win")
        self.assertFalse(SECRET in shown, "Plaintext shown after SessionEnd during the prompt")

    def test_terminal_escape_sequences_in_a_value_are_neutralised(self):
        token = self.session.put("x\x1b[2Jy\x07")
        status, shown = self.reveal(token=token)
        self.assertTrue(status == "shown", "Consent should reveal")
        self.assertFalse("\x1b[2J" in shown or "\x07" in shown, "Control codes reached the terminal")

    def test_console_lets_the_person_pick_one_token_then_quit(self):
        stop, console = threading.Event(), self.term.console
        thread = threading.Thread(target=self.viewer.run, args=(stop,))
        thread.start()
        self.assertTrue(console.expect("Token:", 5), "The viewer should ask for a token")
        console.type(self.other)
        self.assertTrue(console.expect("confirm", 5), "Consent comes after the token")
        console.type("reveal")
        self.assertTrue(console.expect(OTHER, 5), "The chosen value must be shown")
        self.assertTrue(console.expect("Token:", 5), "The viewer asks again")
        console.type("")
        thread.join(5)
        self.assertFalse(thread.is_alive(), "An empty line must end the viewer")
        self.assertTrue(stop.is_set(), "Ending the viewer must stop its worker")
        self.assertFalse(SECRET in console.text, "Only the chosen value may appear")
        self.assertQuiet()

    def test_there_is_no_socket_or_descriptor_reveal_path(self):
        for name in ("serve_peer", "ADDRESS", "peer_uid"):
            self.assertFalse(hasattr(viewer, name), "The viewer must not expose an endpoint")
        self.assertFalse(hasattr(automatic, "open_viewer"), "The worker must not open a viewer endpoint")
        for path in (automatic.__file__, viewer.__file__):
            source = Path(path).read_text()
            for word in ("SCM_RIGHTS", "send_fds", "recv_fds", "SO_PEERCRED"):
                if path == automatic.__file__ and word == "SO_PEERCRED":
                    continue  # The hook socket legitimately checks its own peer.
                self.assertFalse(word in source, "No client-provided descriptor or peer lookup")

    def test_hooks_cannot_look_anything_up(self):
        stop = dict(session_id="s1", hook_event_name="Stop", last_assistant_message=self.token + " " + self.other)
        self.assertTrue(handle(stop, None, self.vault) == {}, "Strict Stop returns an empty object")
        for event in (dict(stop, hook_event_name="Reveal", token=self.token),
                      dict(stop, hook_event_name="Restore", prompt=self.token)):
            result = handle(event, None, self.vault)
            blob = json.dumps(result)
            self.assertFalse(SECRET in blob or OTHER in blob, "A hook returned plaintext")
            self.assertTrue(result.get("continue") is False, "Hooks expose no lookup")


class Worker:
    """A real worker process with a pseudo terminal on stdin that the test types into."""

    def __init__(self, test, suffix, *flags):
        self.master, slave = pty.openpty()
        self.console = Console(self.master)
        self.logfile = test.tmp / f"worker-{secrets.token_hex(4)}.log"
        with self.logfile.open("wb") as log:
            self.proc = subprocess.Popen(
                [sys.executable, str(HARNESS), suffix, str(test.tmp), *flags], stdin=slave, stdout=log, stderr=log,
                env={"PATH": os.environ["PATH"], "HOME": str(test.tmp)}, start_new_session=True)
        os.close(slave)
        test.addCleanup(os.close, self.master)
        test.addCleanup(self.kill)

    def log(self):
        return self.logfile.read_text(errors="replace")

    def kill(self):
        if self.proc.poll() is None:
            self.proc.kill()
        self.proc.wait()


class ProcessTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp()).resolve()
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.suffix = secrets.token_hex(8)
        self.address = "\0privacy-test-viewer-" + self.suffix
        self.enterContext(unittest.mock.patch.object(automatic, "ADDRESS", self.address))
        self.path = self.tmp / "sample.txt"
        self.text = f"Contact {VALUE} today\n"
        self.path.write_text(self.text)

    def start(self, *flags, suffix=None):
        return Worker(self, suffix or self.suffix, *flags)

    def wait_until_serving(self, worker):
        import socket
        end = time.monotonic() + 30
        while time.monotonic() < end:
            self.assertTrue(worker.proc.poll() is None, "The worker exited early")
            with socket.socket(socket.AF_UNIX) as probe:
                try:
                    probe.connect(self.address)
                    return
                except OSError:
                    time.sleep(.1)
        self.fail("The worker never started serving")

    def viewer_worker(self, *flags):
        worker = self.start("--viewer", *flags)
        self.wait_until_serving(worker)
        self.assertTrue(worker.console.expect("Token:"), "The viewer should ask for a token")
        return worker

    def ask(self, event):
        """One hook round trip to this test's worker. Never launches a worker, so it fails if none serves."""
        import socket
        with socket.socket(socket.AF_UNIX) as client:
            client.settimeout(20)
            client.connect(self.address)
            client.sendall(json.dumps(event).encode() + b"\n")
            return json.load(client.makefile("rb"))

    def fill(self, sid="s1", call="c1"):
        pre = dict(session_id=sid, hook_event_name="PreToolUse", tool_name="Read", tool_use_id=call,
                   cwd=str(self.tmp), tool_input={"file_path": str(self.path)})
        self.assertTrue(self.ask(pre) == {}, "The read should be allowed")
        post = dict(pre, hook_event_name="PostToolUse", tool_response={
            "type": "text", "file": {"filePath": str(self.path), "content": self.text}})
        content = self.ask(post)["hookSpecificOutput"]["updatedToolOutput"]["file"]["content"]
        self.assertFalse(VALUE in content, "The hook must mask the value")
        return TOKEN.search(content).group(0)

    def reveal(self, worker, token, answer="reveal"):
        worker.console.type(token)
        self.assertTrue(worker.console.expect("confirm"), "Consent must be asked")
        worker.console.type(answer)

    def test_foreground_viewer_reveals_only_on_its_own_terminal_after_consent(self):
        worker = self.viewer_worker()
        token = self.fill()
        self.assertTrue(self.ask(dict(session_id="s1", hook_event_name="Stop",
                                      last_assistant_message=token)) == {}, "Strict Stop")
        blocked = self.ask(dict(session_id="s1", hook_event_name="Reveal", token=token))
        self.assertFalse(VALUE in json.dumps(blocked), "A hook returned plaintext")
        self.assertTrue(blocked.get("continue") is False, "Hooks expose no lookup")
        self.reveal(worker, token, "no")
        self.assertTrue(worker.console.expect("Token:"), "A refusal returns to the prompt")
        worker.console.settle()
        self.assertFalse(VALUE in worker.console.text, "Plaintext shown without consent")
        self.reveal(worker, token)
        self.assertTrue(worker.console.expect(VALUE), "The chosen value must appear on the viewer's terminal")
        self.assertTrue(worker.console.expect("Token:"))
        worker.console.type("")
        self.assertTrue(worker.proc.wait(20) == 0, "An empty line ends the viewer and its worker")
        self.assertFalse(VALUE in worker.log(), "Plaintext in the worker's diagnostics")

    def test_a_second_viewer_cannot_take_over_an_active_viewer_or_background_worker(self):
        for first_flags in (("--viewer",), ()):
            with self.subTest(first="viewer" if first_flags else "background"):
                first = self.start(*first_flags)
                self.wait_until_serving(first)
                token = self.fill(sid="s" + str(len(first_flags)))
                second = self.start("--viewer")
                self.assertTrue(second.console.expect("already running"), "Takeover must be refused")
                second.console.settle()
                self.assertTrue("discard" in second.console.text, "The refusal must say that stopping loses values")
                self.assertTrue(second.proc.wait(20) == 1, "A refused viewer exits with an error")
                self.assertFalse(VALUE in second.console.text + second.log(), "Plaintext reached the refused viewer")
                self.assertTrue(first.proc.poll() is None, "The active worker must keep running")
                # Fails with a connection error unless the first worker still serves.
                probe = self.ask(dict(session_id="x", hook_event_name="Reveal"))
                self.assertTrue(probe.get("continue") is False, "The active worker must keep serving")
                if first_flags:
                    self.assertTrue(first.console.expect("Token:"), "The active viewer must keep its prompt")
                    self.reveal(first, token)
                    self.assertTrue(first.console.expect(VALUE), "The first viewer keeps its vault")
                first.kill()

    def test_a_background_worker_keeps_reveal_disabled(self):
        worker = self.start()
        self.wait_until_serving(worker)
        token = self.fill()
        worker.console.type(token)
        worker.console.type("reveal")
        worker.console.settle(1)
        self.assertFalse(VALUE in worker.console.text or "confirm" in worker.console.text,
                         "A background worker must never prompt or reveal")
        self.assertTrue(worker.proc.poll() is None, "The worker keeps serving")
        self.assertFalse(VALUE in worker.log(), "Plaintext in the worker's diagnostics")

    def test_the_viewer_needs_its_own_controlling_terminal(self):
        worker = self.start("--viewer", "--no-ctty")
        self.assertTrue(worker.proc.wait(30) == 2, "No trusted terminal means no viewer")
        self.assertTrue("No trusted terminal" in worker.log(), "A safe failure message is expected")
        import socket
        with socket.socket(socket.AF_UNIX) as probe:
            with self.assertRaises(OSError):
                probe.connect(self.address)

    def test_session_end_and_a_real_restart_remove_every_value(self):
        worker = self.viewer_worker()
        token = self.fill()
        self.assertTrue(self.ask(dict(session_id="s1", hook_event_name="SessionEnd")) == {})
        worker.console.type(token)
        self.assertTrue(worker.console.expect(MESSAGES["unknown"]), "SessionEnd must remove the value")
        self.assertTrue(worker.console.expect("Token:"))
        later = self.fill(sid="s2", call="c2")
        worker.kill()  # A real restart: the process, and its in-memory vault, are gone.
        restarted = self.viewer_worker()
        restarted.console.type(later)
        self.assertTrue(restarted.console.expect(MESSAGES["unknown"]), "A restarted worker has no values")
        restarted.console.settle()
        for text in (worker.console.text, restarted.console.text, worker.log(), restarted.log()):
            self.assertFalse(VALUE in text, "Plaintext leaked")


if __name__ == "__main__":
    unittest.main()
