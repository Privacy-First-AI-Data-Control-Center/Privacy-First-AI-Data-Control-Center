"""Synthetic scan-cache benchmark. Not a release benchmark and not a unit test.

Run from local-agent: .venv/bin/python -m tests.privacy.bench_scan_cache
Stand-in detector: deterministic CPU work per 256-char window, counted like ONNX calls.
In-process only: there is no Node worker and no one-shot condition, and the policy is a
zero-cost spy, so Node startup and policy time are NOT measured. The two conditions are
"no cache" and "cache". The one-shot / warm-worker / warm-worker-plus-cache comparison needs
the persistent worker and is out of scope for the cache.
"""
import hashlib
import statistics
import subprocess
import time
import tracemalloc

from src.privacy.automatic import inspect
from src.privacy.scan_cache import ScanCache

VERSIONS = dict(model="m", tokenizer="t", parser="p", detector="d")
RUNS = 30


class Detector:
    versions = VERSIONS

    def __init__(self):
        self.calls = 0

    def spans(self, text, labels):
        for offset in range(0, max(len(text), 1), 192):
            self.calls += 1
            data = text[offset:offset + 256].encode()
            for _ in range(100):  # stand-in for one inference window
                data = hashlib.sha256(data).digest()
        labels.add("PERSON")
        # Token-level output like the real detector: one entity per line, split into four
        # touching tokens (about 1300 merged spans in 60 KiB).
        cursor = 0
        while cursor < len(text):
            base = cursor + 10
            if base + 10 <= len(text):
                for a, b in ((0, 2), (2, 3), (3, 8), (8, 10)):
                    yield base + a, base + b
            newline = text.find("\n", cursor)
            if newline == -1:
                break
            cursor = newline + 1


class Policy:
    revoked = False

    def inspect(self, payload):
        if self.revoked:
            raise subprocess.CalledProcessError(2, "policy-worker")
        return {"spans": [], "warn": False}


def fixture(kib):
    line = "synthetic row 0000 lorem ipsum dolor sit amet\n"
    return (line * (kib * 1024 // len(line) + 1))[: kib * 1024]


def timed(fn):
    start = time.perf_counter()
    fn()
    return (time.perf_counter() - start) * 1000


def summary(samples):
    ordered = sorted(samples)
    return statistics.median(ordered), ordered[int(0.95 * (len(ordered) - 1))]


def run(kib, cached, scenario):
    detector, policy = Detector(), Policy()
    cache = ScanCache() if cached else None
    text = fixture(kib)
    scan = lambda body: inspect(body, detector, "", policy, cache=cache, session="bench")
    tracemalloc.start()
    cold = timed(lambda: scan(text))
    samples, measured = [], 0

    def sample(fn):
        nonlocal measured
        before = detector.calls
        samples.append(timed(fn))
        measured += detector.calls - before

    for n in range(RUNS):
        if scenario == "edit":
            # Every run edits a distinct position, so no edited body repeats and none can hit.
            body = text[:n] + "#" + text[n + 1:]
            sample(lambda: scan(body))
        elif scenario == "revoke":
            policy.revoked = True
            try:
                sample(lambda: _denied(scan, text))
            finally:
                policy.revoked = False
            scan(text)  # restore after the purge; its inference is not counted
        else:
            sample(lambda: scan(text))
    peak = tracemalloc.get_traced_memory()[1] / 1024
    tracemalloc.stop()
    return cold, *summary(samples), peak, measured, (cache.bytes / 1024 if cache else 0)


def _denied(scan, text):
    try:
        scan(text)
    except subprocess.CalledProcessError:
        return
    raise SystemExit("revoked policy did not deny")


if __name__ == "__main__":
    print(f"{'scenario':8} {'KiB':>3} {'condition':12} {'cold ms':>8} {'p50 ms':>8} {'p95 ms':>8} "
          f"{'peak KiB':>9} {'infer calls':>11} {'cache KiB':>9}")
    for scenario in ("repeat", "edit", "revoke"):
        for kib in (1, 10, 60):
            for cached in (False, True):
                cold, p50, p95, peak, calls, held = run(kib, cached, scenario)
                print(f"{scenario:8} {kib:>3} {'cache' if cached else 'no cache':12} "
                      f"{cold:8.2f} {p50:8.2f} {p95:8.2f} {peak:9.0f} {calls:11} {held:9.1f}")
