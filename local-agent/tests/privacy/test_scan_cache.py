"""Scan cache: real hits proven by a spy, invalidation, and policy always consulted. Synthetic data only."""
import copy
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from src.privacy import automatic
from src.privacy.automatic import BLOCK, handle, inspect, respond
from src.privacy.scan_cache import ScanCache
from src.privacy.vault import Vault

TEXT = "Alice wrote synthetic-note-1 for the team"
VERSIONS = dict(model="m1", tokenizer="t1", parser="p1", detector="d1")


def pairs(count):
    """Distinct valid spans for a 400-character text."""
    found = ((i, j) for i in range(400) for j in range(i + 1, 401))
    return [next(found) for _ in range(count)]


def disjoint(count):
    """Disjoint, non-touching spans: (0,2), (4,6), ..."""
    return [(4 * i, 4 * i + 2) for i in range(count)]


def disjoint_tight(count):
    """Densest non-touching spans: (0,1), (2,3), ..."""
    return [(2 * i, 2 * i + 1) for i in range(count)]


class SpyDetector:
    """Counts inference calls. Flags a leading 'Alice' unless told to misbehave."""

    def __init__(self, versions=VERSIONS, emit=None, error=None):
        self.versions, self.calls, self.emit, self.error = versions, 0, emit, error

    def spans(self, text, labels):
        self.calls += 1
        if self.error:
            raise self.error
        if self.emit is not None:
            for span in self.emit:
                yield span
            labels.add("PERSON")
        elif text.startswith("Alice"):
            labels.add("PERSON")
            yield 0, 5


class SpyPolicy:
    """Stands in for the managed policy. Counts calls and can be revoked or made to block."""

    def __init__(self):
        self.calls, self.revoked, self.block, self.fail = [], False, False, None

    def inspect(self, payload):
        self.calls.append(copy.deepcopy(payload))
        if self.fail:
            raise self.fail
        if self.revoked:
            raise subprocess.CalledProcessError(2, "policy-worker")
        return {"spans": [[0, 1]] if self.block else [], "warn": False}


class ScanCacheTest(unittest.TestCase):
    def setUp(self):
        self.now = [0.0]
        self.cache = ScanCache(clock=lambda: self.now[0])
        self.detector, self.policy = SpyDetector(), SpyPolicy()

    def scan(self, text=TEXT, session="s1", detector=None, path=""):
        return inspect(text, detector or self.detector, path, self.policy,
                       cache=self.cache, session=session)

    def test_unchanged_repeat_skips_inference_but_still_asks_policy(self):
        first = self.scan()
        second = self.scan()
        self.assertEqual(self.detector.calls, 1)
        self.assertEqual(first, second)
        self.assertEqual(len(self.policy.calls), 2)
        self.assertEqual(self.policy.calls[0], self.policy.calls[1])
        self.assertEqual(self.policy.calls[1]["labels"], ["PERSON"])
        self.assertEqual(self.policy.calls[1]["spans"], [(0, 5)])

    def test_hit_result_cannot_be_mutated_through_the_caller(self):
        # Exercise the cache directly: the policy spy deep-copies, so it cannot prove this.
        context = ("ws", "prompt", *VERSIONS.values())
        compute = lambda: ([(0, 5)], {"PERSON"})
        miss = self.cache.scan("s1", context, TEXT, compute)
        hit = self.cache.scan("s1", context, TEXT, lambda: self.fail("must not rescan"))
        for result in (miss, hit):
            result[0].append((1, 2))
            result[1].append("X")
        again = self.cache.scan("s1", context, TEXT, lambda: self.fail("must not rescan"))
        self.assertEqual(again, ([(0, 5)], ["PERSON"]))
        self.assertIsNot(again[0], hit[0])
        self.assertIsNot(again[1], hit[1])

    def test_tampered_entry_fails_revalidation_and_is_dropped(self):
        context = ("ws", "prompt", *VERSIONS.values())
        self.cache.scan("s1", context, TEXT, lambda: ([(0, 5)], {"PERSON"}))
        entries = self.cache.sessions["s1"].entries
        (digest, entry), = entries.items()
        entry["spans"][1] = len(TEXT) + 9  # end of the first stored span, now past the text
        with self.assertRaises(ValueError):
            self.cache.scan("s1", context, TEXT, lambda: self.fail("must not trust a bad entry"))
        self.assertNotIn(digest, entries)
        calls = []
        self.cache.scan("s1", context, TEXT, lambda: calls.append(1) or ([(0, 5)], {"PERSON"}))
        self.assertEqual(calls, [1])

    def test_changed_input_is_rescanned(self):
        self.scan()
        self.scan(TEXT[:-1] + "!")
        self.assertEqual(self.detector.calls, 2)
        self.scan(TEXT)
        self.assertEqual(self.detector.calls, 2)

    def test_entries_are_scoped_to_session_kind_and_versions(self):
        self.scan()
        self.scan(session="s2")
        self.assertEqual(self.detector.calls, 2)
        self.scan(path=str(Path("/tmp/x")))
        self.assertEqual(self.detector.calls, 3)
        for change in VERSIONS:
            with self.subTest(change=change):
                other = SpyDetector(dict(VERSIONS, **{change: "other"}))
                self.scan(detector=other)
                self.assertEqual(other.calls, 1)
        self.scan()
        self.assertEqual(self.detector.calls, 3)

    def test_workspace_changes_the_key(self):
        self.scan()
        with patch.object(automatic, "PROJECT", Path("/synthetic/other-workspace")):
            self.scan()
        self.assertEqual(self.detector.calls, 2)

    def test_detector_without_versions_is_never_cached(self):
        plain = SpyDetector(versions=None)
        self.scan(detector=plain)
        self.scan(detector=plain)
        self.assertEqual(plain.calls, 2)

    def test_session_end_expiry_and_worker_exit_purge(self):
        vault = Vault()
        end = dict(session_id="s1", hook_event_name="SessionEnd")
        self.scan()
        handle(end, self.detector, vault, self.policy, cache=self.cache)
        self.scan()
        self.assertEqual(self.detector.calls, 2)
        self.now[0] = 10_000
        self.scan()
        self.assertEqual(self.detector.calls, 3)
        self.cache.clear()
        self.scan()
        self.assertEqual(self.detector.calls, 4)

    def test_revocation_blocks_a_cache_hit_and_purges(self):
        self.scan()
        self.policy.revoked = True
        with self.assertRaises(subprocess.CalledProcessError):
            self.scan()
        self.assertEqual(self.detector.calls, 1)
        self.policy.revoked = False
        self.scan()
        self.assertEqual(self.detector.calls, 2)

    def test_policy_change_denies_a_previously_clean_prompt(self):
        vault = Vault()
        event = dict(session_id="s1", hook_event_name="UserPromptSubmit", prompt=TEXT)
        self.assertEqual(respond(event, self.detector, vault, self.policy, self.cache), {})
        self.policy.block = True
        self.assertEqual(respond(event, self.detector, vault, self.policy, self.cache), BLOCK)
        self.policy.block, self.policy.revoked = False, True
        self.assertEqual(respond(dict(event), self.detector, vault, self.policy, self.cache)["continue"],
                         False)
        self.assertEqual(self.detector.calls, 1)

    def test_invalid_scans_are_denied_and_never_cached(self):
        bad = [[(3, 3)], [(-1, 2)], [(0, len(TEXT) + 1)], [(True, 2)], [(0, 2.0)], [(0,)]]
        for emit in bad:
            with self.subTest(emit=emit[:1]):
                detector = SpyDetector(emit=emit)
                with self.assertRaises(ValueError):
                    self.scan(detector=detector)
                with self.assertRaises(ValueError):
                    self.scan(detector=detector)
                self.assertEqual(detector.calls, 2)
        broken = SpyDetector(error=RuntimeError("synthetic"))
        for _ in range(2):
            with self.assertRaises(RuntimeError):
                self.scan(detector=broken)
        self.assertEqual(broken.calls, 2)
        self.assertEqual(self.policy.calls, [])

    def test_invalid_scan_is_a_blocking_hook_response(self):
        event = dict(session_id="s1", hook_event_name="UserPromptSubmit", prompt=TEXT)
        detector = SpyDetector(emit=[(5, 2)])
        self.assertEqual(respond(event, detector, Vault(), self.policy, self.cache), BLOCK)
        self.assertEqual(self.policy.calls, [])

    def test_stores_only_spans_and_labels_never_text_or_decisions(self):
        self.scan()
        self.policy.block = True
        self.scan()
        dump = repr(vars(self.cache)) + repr([vars(s) for s in self.cache.sessions.values()])
        for entry in (e for s in self.cache.sessions.values() for e in s.entries.values()):
            self.assertEqual(set(entry), {"spans", "labels"})
        for forbidden in ("synthetic-note-1", "Alice", "ALLOW", "BLOCK", "warn"):
            self.assertNotIn(forbidden, dump)

    def test_memory_is_bounded(self):
        cache = ScanCache(clock=lambda: 0, max_sessions=2, max_entries=3)
        for n in range(10):
            inspect(f"Alice {n}", self.detector, "", self.policy, cache=cache, session="a")
        self.assertLessEqual(len(cache.sessions["a"].entries), 3)
        self.detector.calls = 0
        inspect("Alice 9", self.detector, "", self.policy, cache=cache, session="a")
        self.assertEqual(self.detector.calls, 0)
        inspect("Alice 0", self.detector, "", self.policy, cache=cache, session="a")
        self.assertEqual(self.detector.calls, 1)
        for sid in ("b", "c"):
            inspect("Alice", self.detector, "", self.policy, cache=cache, session=sid)
        self.assertLessEqual(len(cache.sessions), 2)

    def test_dense_and_duplicate_spans_are_not_wrongly_blocked(self):
        long_text = "x" * 400
        # Overlapping 256/64 windows repeat spans: duplicates collapse and still cache.
        dup = SpyDetector(emit=[(0, 2)] * 5000)
        for cache in (self.cache, None):
            inspect(long_text, dup, "", self.policy, cache=cache, session="s1")
            self.assertEqual(self.policy.calls[-1]["spans"], [(0, 2)])
        dup.calls = 0
        inspect(long_text, dup, "", self.policy, cache=self.cache, session="s1")
        self.assertEqual(dup.calls, 0)
        # Thousands of overlapping distinct spans reach the policy merged, as the gate merges them.
        dense = SpyDetector(emit=pairs(5000))
        for cache in (self.cache, None):
            inspect(long_text, dense, "", self.policy, cache=cache, session="s2")
            self.assertEqual(self.policy.calls[-1]["spans"], [(0, 400)])
        # Thousands of disjoint spans reach the policy unchanged on both paths.
        wide = SpyDetector(emit=disjoint(5000))
        for cache in (self.cache, None):
            inspect("x" * 20002, wide, "", self.policy, cache=cache, session="s3")
            self.assertEqual(self.policy.calls[-1]["spans"], disjoint(5000))

    def test_overlapping_and_touching_spans_merge_like_the_gate(self):
        detector = SpyDetector(emit=[(8, 10), (0, 5), (3, 8), (12, 14), (12, 13)])
        for cache in (self.cache, None):
            inspect("x" * 30, detector, "", self.policy, cache=cache, session="s1")
            self.assertEqual(self.policy.calls[-1]["spans"], [(0, 10), (12, 14)])

    def test_token_level_dense_scan_is_cached_after_merging(self):
        # Hundreds of entities, each split into touching tokens, as the real detector reports.
        tokens, merged, text = [], [], "x" * (12 * 400)
        for n in range(400):
            base = 12 * n
            tokens += [(base, base + 2), (base + 2, base + 3), (base + 3, base + 8), (base + 8, base + 10)]
            merged.append((base, base + 10))
        detector = SpyDetector(emit=tokens)
        for _ in range(3):
            inspect(text, detector, "", self.policy, cache=self.cache, session="s1")
            self.assertEqual(self.policy.calls[-1]["spans"], merged)
        self.assertEqual(detector.calls, 1)

    def test_scan_at_the_gate_limit_is_cached_compactly(self):
        from src.privacy import scan_cache
        text, spans = "x" * 65536, disjoint_tight(32768)
        detector = SpyDetector(emit=spans)
        for _ in range(2):
            inspect(text, detector, "", self.policy, cache=self.cache, session="s1")
        self.assertEqual(detector.calls, 1)
        self.assertEqual(len(self.policy.calls[-1]["spans"]), 32768)
        self.assertLessEqual(self.cache.bytes, 8 * 32768 + 512)
        self.assertLess(self.cache.bytes, scan_cache.MAX_SESSION_BYTES)

    def test_global_byte_budget_bounds_memory_and_oversize_scans_bypass(self):
        cache = ScanCache(clock=lambda: 0, max_sessions=8, max_bytes=6000, max_session_bytes=3000)
        for n in range(40):
            detector = SpyDetector(emit=disjoint(100))
            inspect(f"{n:02d}" + "x" * 20000, detector, "", self.policy, cache=cache, session=f"s{n % 4}")
            self.assertLessEqual(cache.bytes, 6000)
            for session in cache.sessions.values():
                self.assertLessEqual(session.bytes, 3000)
        self.assertGreater(cache.bytes, 0)
        # One scan whose compact entry exceeds the session budget is validated, sent to policy, not stored.
        big = SpyDetector(emit=disjoint(500))
        for _ in range(2):
            inspect("big" + "x" * 20000, big, "", self.policy, cache=cache, session="s9")
            self.assertEqual(len(self.policy.calls[-1]["spans"]), 500)
        self.assertEqual(big.calls, 2)
        self.assertLessEqual(cache.bytes, 6000)

    def test_scan_over_the_gate_limit_is_denied_and_not_cached(self):
        detector = SpyDetector(emit=pairs(65537))
        for _ in range(2):
            with self.assertRaises(ValueError):
                inspect("x" * 400, detector, "", self.policy, cache=self.cache, session="s1")
        self.assertEqual(detector.calls, 2)
        self.assertEqual(self.policy.calls, [])

    def test_unavailable_policy_or_worker_failure_clears_every_session(self):
        failures = [subprocess.CalledProcessError(2, "policy-worker"), automatic.WorkerFailure("x"),
                    subprocess.TimeoutExpired("node", 12)]
        for failure in failures:
            with self.subTest(failure=type(failure).__name__):
                cache, detector = ScanCache(), SpyDetector()
                self.policy.fail = None
                for sid in ("a", "b"):
                    inspect(TEXT, detector, "", self.policy, cache=cache, session=sid)
                self.policy.fail = failure
                with self.assertRaises(type(failure)):
                    inspect(TEXT, detector, "", self.policy, cache=cache, session="a")
                self.assertEqual(cache.sessions, {})
        self.policy.fail = None

    def test_policy_rejection_also_clears_every_session_and_policy_is_asked_again(self):
        # Exit 1 is also how an expired policy snapshot surfaces, so it clears everything too.
        for sid in ("a", "b"):
            inspect(TEXT, self.detector, "", self.policy, cache=self.cache, session=sid)
        self.policy.fail = subprocess.CalledProcessError(1, "policy-worker")
        with self.assertRaises(subprocess.CalledProcessError):
            inspect(TEXT, self.detector, "", self.policy, cache=self.cache, session="a")
        self.assertEqual(self.cache.sessions, {})
        self.assertEqual(self.cache.bytes, 0)
        self.policy.fail = None
        before = len(self.policy.calls)
        inspect(TEXT, self.detector, "", self.policy, cache=self.cache, session="b")
        self.assertEqual(len(self.policy.calls), before + 1)
        self.assertEqual(self.detector.calls, 3)

    def test_no_cache_keeps_previous_behaviour(self):
        inspect(TEXT, self.detector, policy=self.policy)
        inspect(TEXT, self.detector, policy=self.policy)
        self.assertEqual(self.detector.calls, 2)


class ServeCleanupTest(unittest.TestCase):
    def test_worker_exit_clears_the_cache_and_closes_the_policy_child(self):
        import secrets
        import sys
        import types
        from src.privacy import vault as vault_module
        events = []

        class StopCache:
            def expire(self):
                raise RuntimeError("synthetic stop")

            def clear(self):
                events.append("clear")

        class FakePolicy:
            def start(self):
                pass

            def close(self):
                events.append("close")

        modules = {"private_file": types.SimpleNamespace(Detector=object), "vault": vault_module,
                   "scan_cache": types.SimpleNamespace(ScanCache=StopCache)}
        with patch.dict(sys.modules, modules), \
                patch.object(automatic, "PolicyWorker", FakePolicy), \
                patch.object(automatic, "ADDRESS", "\0privacy-test-" + secrets.token_hex(8)):
            with self.assertRaises(RuntimeError):
                automatic.serve()
        self.assertEqual(events, ["clear", "close"])


class CachedReadTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        self.enterContext(patch.multiple(automatic, ROOT=root, PROJECT=root))
        self.path = root / "sample.txt"
        self.path.write_text(TEXT)
        self.cache, self.vault = ScanCache(), Vault()
        self.detector, self.policy = SpyDetector(), SpyPolicy()

    def pre(self, call):
        event = dict(session_id="s1", hook_event_name="PreToolUse", tool_name="Read",
                     tool_use_id=call, tool_input={"file_path": str(self.path)})
        return handle(event, self.detector, self.vault, self.policy, self.cache)

    def test_repeated_read_of_unchanged_file_scans_once_and_edit_rescans(self):
        self.assertEqual(self.pre("c1"), {})
        self.assertEqual(self.pre("c2"), {})
        self.assertEqual(self.detector.calls, 1)
        self.path.write_text(TEXT.replace("team", "teem"))
        self.assertEqual(self.pre("c3"), {})
        self.assertEqual(self.detector.calls, 2)
        self.assertEqual(len(self.policy.calls), 3)
        self.policy.revoked = True
        with self.assertRaises(subprocess.CalledProcessError):
            self.pre("c4")


if __name__ == "__main__":
    unittest.main()
