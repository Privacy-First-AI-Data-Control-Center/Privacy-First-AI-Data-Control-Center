"""Opt-in local viewer: reveal one vault value, to the person at this terminal, and nowhere else.

There is no viewer socket, no descriptor passing and no lookup on the hook socket or in any hook.
A person starts this program first, in a terminal of their own:

    python src/privacy/viewer.py

It then owns the foreground worker. Hooks reach that worker through the normal hook socket, and
the person interacts with it only through this process's controlling terminal. Regular background
workers have no viewer, so for them reveal stays disabled. If a worker is already running, this
refuses to start instead of taking it over. Nothing here logs or prints a value except on the
terminal, after the person types the consent word.

Limits:
- Start the viewer BEFORE the AI session. A hook starts a background worker on demand, and once
  one is running the viewer refuses to start. Stopping that worker discards every value it holds,
  so reveal works only for values read after the viewer started.
- This process trusts the operating-system user, the user's own terminal and the terminal's other
  end. A program running as the same user that controls that terminal, or that starts a worker
  first, is outside what this can defend against.
"""
import errno
import os
import select
import sys
import termios
import threading
import time

if __package__:
    from . import automatic
    from .vault import TOKEN
else:
    import automatic
    from vault import TOKEN

PROMPT_TIMEOUT = 30
MESSAGES = {
    "shown": "Shown above, on this terminal only.",
    "declined": "Cancelled. Nothing was revealed.",
    "unknown": "Unknown or expired token. Nothing was revealed.",
    "denied": "Refused. Nothing was revealed.",
}


def clean(text):
    """Neutralise terminal control codes that a hostile value could carry."""
    return "".join(c if c.isprintable() or c in "\n\t" else repr(c)[1:-1] for c in text)


def say(tty, text):
    data = memoryview(text.encode())
    while data:
        data = data[os.write(tty, data):]


def terminal_owner(fd):
    """Owner of the real terminal behind a descriptor. /dev/tty itself is a root-owned alias."""
    name = os.ttyname(fd)
    if name == "/dev/tty":
        # Resolve the alias through this process's own controlling terminal number.
        with open("/proc/self/stat") as stat:
            fields = stat.read().rsplit(")", 1)[1].split()
        number = int(fields[4])
        major, minor = (number >> 8) & 0xFFF, (number & 0xFF) | ((number >> 12) & 0xFFF00)
        if 136 <= major <= 143:
            name = f"/dev/pts/{(major - 136) * 256 + minor}"
        elif major == 4:
            name = f"/dev/tty{minor}"
        else:
            raise OSError("Unknown terminal")
    return os.stat(name).st_uid


def trusted_terminal(path="/dev/tty", owner=None):
    """Open this process's own controlling terminal: the user's own, and in the foreground."""
    owner = os.getuid() if owner is None else owner
    fd = os.open(path, os.O_RDWR | os.O_NOCTTY)
    try:
        if not os.isatty(fd):
            raise OSError("Not a terminal")
        if terminal_owner(fd) != owner:
            raise PermissionError("Terminal belongs to another user")
        if os.tcgetpgrp(fd) != os.getpgrp():
            raise OSError("Not this process's foreground terminal")
    except BaseException:
        os.close(fd)
        raise
    return fd


class Viewer:
    """Asks for one token, asks for consent, shows one value. Works only on its own terminal."""

    def __init__(self, vault, lock, tty, timeout=PROMPT_TIMEOUT, owner=None):
        owner = os.getuid() if owner is None else owner
        if not os.isatty(tty) or terminal_owner(tty) != owner:
            raise ValueError("The user's own terminal is required")
        self.vault, self.lock, self.tty, self.timeout = vault, lock, tty, timeout

    def reveal(self, token):
        """Return a status word. An error never carries a value."""
        try:
            return self._reveal(token)
        except Exception:
            return "denied"

    def _reveal(self, token):
        if not isinstance(token, str) or not TOKEN.fullmatch(token) or not self._live(token):
            return "unknown"
        answer = self._line("Reveal this one value on this terminal only?\n"
                            "Type 'reveal' to confirm; anything else cancels: ", self.timeout)
        if answer is None or answer.strip() != "reveal":
            return "declined"
        # Look again after the wait: the session may have ended or expired while the person decided.
        with self.lock:
            session = self.vault.find(token)
            value = session.reveal(token) if session else None
        if value is None:
            return "unknown"
        say(self.tty, clean(value) + "\n")
        return "shown"

    def run(self, stop):
        """Prompt for tokens until an empty line, end of input, or the worker stops."""
        try:
            say(self.tty, "Local viewer. Paste one [[PRIVATE_...]] token to reveal it. An empty line quits.\n")
            while not stop.is_set():
                line = self._line("Token: ", None, stop)
                if not line or not line.strip():
                    break
                status = self.reveal(line.strip())
                if status != "shown":
                    say(self.tty, MESSAGES[status] + "\n")
        except Exception:
            pass  # No detail: an error must never carry a value.
        finally:
            stop.set()

    def _live(self, token):
        with self.lock:
            return self.vault.find(token) is not None

    def _line(self, prompt, timeout, stop=None):
        try:
            termios.tcflush(self.tty, termios.TCIFLUSH)  # Input typed before the prompt is not consent.
        except termios.error:
            pass
        say(self.tty, prompt)
        end = None if timeout is None else time.monotonic() + timeout
        data = b""
        while b"\n" not in data and len(data) < 256:
            if stop is not None and stop.is_set():
                return None
            wait = .5 if end is None else min(.5, end - time.monotonic())
            if wait <= 0:
                return None
            if not select.select([self.tty], [], [], wait)[0]:
                continue
            chunk = os.read(self.tty, 256)
            if not chunk:
                return None
            data += chunk
        return data.split(b"\n")[0].decode("utf-8", "replace")


def main(argv):
    if argv:
        print("Usage: viewer.py", file=sys.stderr)
        return 2
    try:
        tty = trusted_terminal()
    except OSError:
        print("No trusted terminal. Reveal is disabled.", file=sys.stderr)
        return 2
    try:
        automatic.serve(console=lambda vault, lock, stop: threading.Thread(
            target=Viewer(vault, lock, tty).run, args=(stop,), daemon=True).start())
    except Exception as error:
        already = getattr(error, "errno", None) == errno.EADDRINUSE
        say(tty, ("A worker is already running. Stopping it discards every value it holds, so stop it "
                  "only if that is acceptable. Reveal stays disabled."
                  if already else "The worker could not run. Reveal is disabled.") + "\n")
        return 1
    say(tty, "Viewer closed. Every local value is gone.\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
