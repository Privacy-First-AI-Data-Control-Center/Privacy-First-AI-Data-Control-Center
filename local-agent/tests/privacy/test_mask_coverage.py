"""Synthetic TypeScript findings with an in-process policy; no model or provider."""
import unittest
from unittest.mock import Mock

from src.privacy import automatic, code_profile
from src.privacy.scan_cache import ScanCache


PATH = "/project/sample.ts"


def span(text, value):
    start = text.index(value)
    return [start, start + len(value)]


class Detector:
    versions = dict(model="m", tokenizer="t", parser="p", detector="d")

    def __init__(self, *values):
        self.values = values
        self.calls = 0

    def spans(self, text, labels):
        self.calls += 1
        for value in self.values:
            labels.add("PERSON")
            yield span(text, value)


class MaskCoverageTest(unittest.TestCase):
    def test_empty_reply_cannot_drop_model_literal_or_rule_findings(self):
        for text, detector, value, label in [
            ("const password = getPassword(); next();", Detector("next"), "next", "PERSON"),
            ('const password: string = "DEMO_7Q";', Detector(), "DEMO_7Q", "SECRET_KEY"),
            ('const to = "alice@example.org";', Detector(), "alice@example.org", "EMAIL"),
        ]:
            with self.subTest(label=label):
                policy = Mock()
                policy.inspect.return_value = {"spans": [], "warn": False}
                with self.assertRaisesRegex(code_profile.UnsupportedCode, "does not cover"):
                    automatic.inspect(text, detector, PATH, policy)
                payload = policy.inspect.call_args.args[0]
                self.assertEqual(payload["labels"], [label])
                self.assertEqual(payload["spans"], [tuple(span(text, value))])

    def test_partial_or_unrelated_edits_cannot_replace_a_finding(self):
        text = 'const s = "😀 hello Alice Smith";'
        start, end = span(text, "Alice Smith")
        for edits in ([[start, end - 1]], [[start + 1, end]], [span(text, "hello")],
                      [[start, start + 3], [start + 4, end]]):
            with self.subTest(edits=edits):
                policy = Mock()
                policy.inspect.return_value = {"spans": edits, "warn": True}
                with self.assertRaisesRegex(code_profile.UnsupportedCode, "does not cover"):
                    automatic.inspect(text, Detector("Alice Smith"), PATH, policy)

    def test_wider_edit_can_cover_multiple_findings_but_must_still_verify(self):
        text = 'const s = "😀 Alice and Bob";'
        policy = Mock()
        policy.inspect.return_value = {"spans": [span(text, "😀 Alice and Bob")], "warn": True}
        result = automatic.inspect(text, Detector("Alice", "Bob"), PATH, policy)
        self.assertEqual(result, policy.inspect.return_value)
        policy.inspect.return_value = {"spans": [[0, len(text)]], "warn": False}
        with self.assertRaises(code_profile.UnsupportedCode):
            automatic.inspect(text, Detector("Alice", "Bob"), PATH, policy)

    def test_cached_prefix_and_body_findings_survive_policy_input_mutation(self):
        prefix = "Task: 😀 Alice\n\nFile contents:\n"
        text = prefix + 'const token = "DEMO_7Q";'
        cache, detector, policy = ScanCache(), Detector("Alice"), Mock()
        edits = [span(text, "Alice"), span(text, "DEMO_7Q")]
        policy.inspect.return_value = {"spans": edits, "warn": False}
        args = (text, detector, PATH, policy, len(prefix), cache, "synthetic")
        self.assertEqual(automatic.inspect(*args)["spans"], edits)
        self.assertEqual(policy.inspect.call_args.args[0]["labels"], ["PERSON", "SECRET_KEY"])

        def drop_prefix(payload):
            payload["spans"].pop(0)
            return {"spans": edits[1:], "warn": False}

        policy.inspect.side_effect = drop_prefix
        with self.assertRaisesRegex(code_profile.UnsupportedCode, "does not cover"):
            automatic.inspect(*args)
        self.assertEqual(detector.calls, 1)
        self.assertEqual(policy.inspect.call_count, 2)
        self.assertEqual(cache.sessions, {})

    def test_out_of_order_reply_cannot_reintroduce_covered_text(self):
        text = 'const s = "Alice and Bob";'
        policy = Mock()
        policy.inspect.return_value = {"spans": [span(text, "Bob"), span(text, "Alice")], "warn": False}
        with self.assertRaisesRegex(code_profile.UnsupportedCode, "Invalid mask ranges"):
            automatic.inspect(text, Detector("Alice", "Bob"), PATH, policy)

    def test_standalone_verification_requires_literal_coverage_but_allows_getters(self):
        code_profile.verify("const password = getPassword();", [])
        with self.assertRaisesRegex(code_profile.UnsupportedCode, "does not cover"):
            code_profile.verify('const password = "DEMO_7Q";', [])
