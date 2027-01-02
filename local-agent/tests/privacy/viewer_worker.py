"""Test-only worker process: the real automatic.serve, a fake detector, a fake policy. Synthetic data.

    viewer_worker.py SUFFIX PROJECT_DIR [--viewer [--no-ctty]]

Without --viewer this is a regular background worker. With --viewer it is the opt-in foreground
viewer that owns the worker. It first takes its stdin terminal as its controlling terminal, the way
a terminal emulator hands a shell its terminal. --no-ctty skips that, so no trusted terminal exists.
"""
import fcntl
import sys
import termios
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "src" / "privacy"))
import automatic  # noqa: E402
import private_file  # noqa: E402
import viewer  # noqa: E402

VALUE = "SYNTH-SECRET-42"


class FakeDetector:
    def spans(self, text, labels):
        at = text.find(VALUE)
        if at >= 0:
            labels.add("PERSON")
            yield at, at + len(VALUE)


class FakePolicy:
    def start(self):
        pass

    def close(self):
        pass

    def inspect(self, payload):
        return {"spans": payload["spans"], "warn": False}


def main(suffix, project, *flags):
    automatic.ADDRESS = "\0privacy-test-viewer-" + suffix
    automatic.PROJECT = Path(project)
    private_file.Detector = FakeDetector
    automatic.PolicyWorker = FakePolicy
    if "--viewer" not in flags:
        return automatic.serve()
    if "--no-ctty" not in flags:
        fcntl.ioctl(0, termios.TIOCSCTTY, 0)
    return viewer.main([])


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
