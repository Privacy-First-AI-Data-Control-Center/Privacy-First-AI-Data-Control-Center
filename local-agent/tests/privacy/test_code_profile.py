"""Shared Python path for parsed TypeScript: literal masking, no statement masking.

Synthetic data only. Spans are Unicode code points, matching gate.ts.
"""
import contextlib
import copy
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch

from src.privacy import automatic, private_file
from src.privacy.code_profile import UnsupportedCode, is_code, literal_spans, rule_matches, verify
from src.privacy.private_file import RULES, protect
from src.privacy.scan_cache import ScanCache
from src.privacy.vault import Vault


class ModelDetector:
    """Stands in for the ONNX model: reports the first occurrence of each given value."""

    def __init__(self, *values):
        self.values = values

    def spans(self, text, labels=None):
        for value in self.values:
            start = text.find(value)
            if start >= 0:
                if labels is not None:
                    labels.add("PERSON")
                yield start, start + len(value)


class EchoPolicy:
    """Loopback stand-in for the policy worker: unions and merges spans, no network."""

    def inspect(self, payload):
        merged = []
        for start, end in sorted(map(tuple, payload["spans"])):
            if merged and start <= merged[-1][1]:
                merged[-1] = (merged[-1][0], max(end, merged[-1][1]))
            else:
                merged.append((start, end))
        return {"spans": [list(span) for span in merged], "warn": False}


def cut(text, spans):
    return [text[start:end] for start, end in spans]


def apply(text, spans):
    parts, cursor = [], 0
    for start, end in spans:
        parts.extend([text[cursor:start], "[[PRIVATE_" + "0" * 32 + "]]"])
        cursor = end
    return "".join(parts) + text[cursor:]


class RuleSelectionTest(unittest.TestCase):
    def test_only_ts_paths_use_the_profile(self):
        self.assertTrue(is_code("/p/a.ts"))
        for path in ["", "/p/a.txt", "/p/a.tsx", "/p/a.js", "/p/a.ts.txt"]:
            self.assertFalse(is_code(path))

    def test_assignment_rule_is_replaced_only_for_code(self):
        text = "const password = getPassword(); next();"
        plain = [(i, s) for i, s in rule_matches(text, RULES)]
        self.assertEqual([cut(text, [s])[0] for i, s in plain], ["getPassword(); next();"])
        self.assertEqual(list(rule_matches(text, RULES, code_from=0)), [])

    def test_other_rules_and_the_prefix_keep_plain_handling(self):
        prefix = "Task: password = hunter2\n\nFile contents:\n"
        body = 'const a = "alice@example.org"; const password = getPassword();'
        found = [(i, s) for i, s in rule_matches(prefix + body, RULES, code_from=len(prefix))]
        values = [(prefix + body)[s[0]:s[1]] for i, s in found]
        self.assertEqual(sorted(values), ["alice@example.org", "hunter2"])


class SharedPathTest(unittest.TestCase):
    def inspect(self, text, *values, path="/p/a.ts", start=0):
        return automatic.inspect(text, ModelDetector(*values), path, EchoPolicy(), start)["spans"]

    def test_call_and_next_statement_survive(self):
        text = "const password = getPassword(); next();"
        self.assertEqual(self.inspect(text), [])

    def test_literal_interior_is_masked_and_reparsed(self):
        text = 'const password: string = "DEMO_7Q";'
        spans = self.inspect(text)
        self.assertEqual(cut(text, spans), ["DEMO_7Q"])
        self.assertEqual(apply(text, spans), 'const password: string = "[[PRIVATE_' + "0" * 32 + ']]";')

    def test_call_argument_is_inspected(self):
        text = 'getPassword("DEMO_7Q")'
        self.assertEqual(cut(text, self.inspect(text)), ["DEMO_7Q"])

    def test_code_point_offsets_with_comment_bangla_emoji_and_multiline(self):
        text = '// নাম 😀 password = DEMO_5E\nconst নাম = "😀";\nconst password = `one 😀\ntwo`;\n'
        spans = self.inspect(text)
        self.assertEqual(cut(text, spans), ["DEMO_5E", "one 😀\ntwo"])
        self.assertNotIn("DEMO_5E", apply(text, spans))

    def test_model_finding_inside_a_literal_is_retained(self):
        text = 'const greeting = "hello Alice Smith"; next();'
        self.assertEqual(cut(text, self.inspect(text, "Alice Smith")), ["Alice Smith"])

    def test_model_finding_on_syntax_blocks_instead_of_being_dropped(self):
        text = "const password = getPassword(); next();"
        with self.assertRaises(UnsupportedCode):
            self.inspect(text, "next")

    def test_invalid_typescript_is_rejected_but_plain_text_is_not(self):
        text = "const password = ;"
        with self.assertRaises(UnsupportedCode):
            self.inspect(text)
        plain = self.inspect("password = hunter2 rest", path="/p/a.txt")
        self.assertEqual(cut("password = hunter2 rest", plain), ["hunter2 rest"])

    def test_task_prefix_keeps_plain_handling_before_the_file_body(self):
        prefix = "Task: keep password = hunter2\n\nFile contents:\n"
        body = "const password = getPassword(); next();\nconst token = 'DEMO_9Z';\n"
        spans = self.inspect(prefix + body, start=len(prefix))
        self.assertEqual(cut(prefix + body, spans), ["hunter2", "DEMO_9Z"])

    def test_span_crossing_the_body_boundary_blocks(self):
        prefix = "Task: x\n"
        body = 'const s = "y";'
        with self.assertRaises(UnsupportedCode):
            self.inspect(prefix + body, "x\nconst", start=len(prefix))


class HelperTest(unittest.TestCase):
    def test_literal_spans_and_verify_round_trip(self):
        text = 'const token = "😀DEMO_1A"; next();'
        spans = literal_spans(text)
        self.assertEqual(cut(text, spans), ["😀DEMO_1A"])
        verify(text, spans)
        start = text.index("next")
        with self.assertRaises(UnsupportedCode):
            verify(text, [(start, start + 4)])

    def test_protect_preview_uses_the_same_profile(self):
        text = "const password = getPassword(); next();\nconst token = 'DEMO_2B';\n"
        masked, mapping = protect(text, ModelDetector(), "/p/a.ts", 0)
        self.assertIn("const password = getPassword(); next();", masked)
        self.assertNotIn("DEMO_2B", masked)
        self.assertEqual(len(mapping), 1)
        self.assertIsNotNone(re.search(r"token = '\[\[PRIVATE_[0-9a-f]{32}\]\]'", masked))


class LeakRegressionTest(unittest.TestCase):
    """Credentials the old assignment rule masked must not pass through the code profile."""

    def inspect(self, text):
        return automatic.inspect(text, ModelDetector(), "/p/a.ts", EchoPolicy())["spans"]

    def test_preview_masks_concatenated_assignment_with_empty_model(self):
        text = 'const dsn = "host=db;password=" + "DEMO_1A";'
        masked, mapping = protect(text, ModelDetector(), "/p/a.ts")
        self.assertEqual(len(mapping), 1)
        self.assertNotIn("DEMO_1A", masked)
        self.assertEqual(masked, 'const dsn = "host=db;password=" + "' + next(iter(mapping)) + '";')
        self.assertEqual(cut(text, self.inspect(text)), ["DEMO_1A"])

    def test_nested_assignment_preserves_independent_rule_and_model_hits(self):
        text = ('const dsn = `pwd=${wrap("DEMO_2A" + `DEMO_2B`)}` + "DEMO_2C";\n'
                'const to = "alice@example.org"; const name = "Alice Smith";\n'
                'const password = getPassword(); next();')
        detector = ModelDetector("Alice Smith")
        spans = automatic.inspect(text, detector, "/p/a.ts", EchoPolicy())["spans"]
        self.assertEqual(cut(text, spans),
                         ["DEMO_2A", "DEMO_2B", "DEMO_2C", "alice@example.org", "Alice Smith"])
        masked, _ = protect(text, detector, "/p/a.ts")
        self.assertNotRegex(masked, r"DEMO_|example\.org|Alice Smith")
        self.assertIn("const password = getPassword(); next();", masked)

    def test_preview_preserves_template_lookup_and_nested_keys(self):
        text = 'const token = cfg[`slot`];'
        self.assertEqual(protect(text, ModelDetector(), "/p/a.ts"), (text, {}))
        nested = 'const secret = { [`key-${"slot"}`]: cfg["a" + `b`] ?? "DEMO_3A" };'
        self.assertEqual(cut(nested, self.inspect(nested)), ["DEMO_3A"])

    def test_explicit_model_findings_in_computed_keys_block(self):
        for text in ('const token = cfg[`slot`];', 'const x = cfg?.[`key-${wrap("slot")}`];'):
            with self.assertRaises(UnsupportedCode):
                protect(text, ModelDetector("slot"), "/p/a.ts")
            with self.assertRaises(UnsupportedCode):
                automatic.inspect(text, ModelDetector("slot"), "/p/a.ts", EchoPolicy())

    def test_assignment_text_inside_literals_is_masked(self):
        for text, secret in [
            ('const dsn = "host=db;password=DEMO_1A";', "DEMO_1A"),
            ('exec("mysql --password=DEMO_2B");', "DEMO_2B"),
            ('const log = "token: DEMO_3C";', "DEMO_3C"),
        ]:
            self.assertNotIn(secret, apply(text, self.inspect(text)))

    def test_wrapped_and_concatenated_values_are_masked(self):
        for text, secret in [
            ('const password = "DEMO_1A" + "DEMO_1B";', "DEMO_1B"),
            ('const secret = Buffer.from("DEMO_2A");', "DEMO_2A"),
            ('class A { #password = "DEMO_3A"; }', "DEMO_3A"),
        ]:
            self.assertNotIn(secret, apply(text, self.inspect(text)))

    def test_numeric_secret_blocks(self):
        with self.assertRaises(UnsupportedCode):
            self.inspect("const password = 123456;")

    def test_extension_match_ignores_case(self):
        self.assertTrue(is_code("/p/A.TS"))


class AssembledCredentialPreviewTest(unittest.TestCase):
    def test_join_masks_only_data_with_an_empty_model(self):
        text = 'const dsn = ["host=db;password=", "DEMO_1A"].join("");'
        masked, mapping = protect(text, ModelDetector(), "/p/a.ts")
        self.assertEqual(list(mapping.values()), ["DEMO_1A"])
        self.assertEqual(masked, text.replace("DEMO_1A", next(iter(mapping))))

    def test_split_join_markers_are_not_released(self):
        for text in ('const s = ["pass", "word=", "DEMO_1B"].join("");',
                     'const s = ["api_key", "DEMO_1C"].join("=");'):
            with self.subTest(text=text), self.assertRaises(UnsupportedCode):
                protect(text, ModelDetector(), "/p/a.ts")

    def test_assignment_in_regex_blocks_with_an_empty_model(self):
        text = 'const check = (s: string) => /^password=DEMO_2B$/.test(s);'
        with self.assertRaises(UnsupportedCode):
            protect(text, ModelDetector(), "/p/a.ts")

    def test_short_numeric_fragments_block_with_an_empty_model(self):
        for text in ('const password = `${12}${34}`;',
                     'const dsn = ["pwd=", 12, 34].join("");'):
            with self.subTest(text=text), self.assertRaises(UnsupportedCode):
                protect(text, ModelDetector(), "/p/a.ts")

    def test_in_and_lookup_preserve_the_same_property(self):
        text = ('const cfg = { slot: 1 };\n'
                'class C { get token() { return `slot` in cfg ? cfg[`slot`] : undefined; } }')
        self.assertEqual(protect(text, ModelDetector(), "/p/a.ts"), (text, {}))
        with self.assertRaises(UnsupportedCode):
            protect('const found = `slot` in cfg;', ModelDetector("slot"), "/p/a.ts")

    def test_join_keeps_other_rules_and_model_findings(self):
        text = ('const s = ["token=", cfg["slot"] ?? "DEMO_4A"].join("");\n'
                'const email = "alice@example.org"; const name = "Alice Smith";')
        masked, mapping = protect(text, ModelDetector("Alice Smith"), "/p/a.ts")
        self.assertEqual(list(mapping.values()), ["DEMO_4A", "alice@example.org", "Alice Smith"])
        self.assertIn('cfg["slot"]', masked)


class MaskReviewPreviewTest(unittest.TestCase):
    """Only the local literal helper and Python rules, with an empty detector."""

    def test_bearer_rule_cannot_drop_data_at_a_literal_boundary(self):
        for text in ('const s = `😀 Bearer ${String(1234)}`;',
                     'const s = `Bearer ${ String(1234) }`;',
                     'const s = "Bearer " + String(1234);'):
            with self.subTest(text=text):
                self.assertTrue(list(rule_matches(text, RULES, code_from=0)))
                with self.assertRaises(UnsupportedCode):
                    protect(text, ModelDetector(), "/p/a.ts")

    def test_bearer_substitution_masks_only_embedded_data(self):
        text = 'const s = `Bearer ${ wrap("DEMO_1A") }`; next(1234);'
        masked, mapping = protect(text, ModelDetector(), "/p/a.ts")
        self.assertEqual(list(mapping.values()), ["DEMO_1A"])
        self.assertEqual(masked, text.replace("DEMO_1A", next(iter(mapping))))

    def test_shadowed_allocator_asserted_call_character_codes_and_unicode_regex_block(self):
        for text in ('const Buffer = { alloc: String }; const password = Buffer.alloc(1234);',
                     'setPassword!(1234);',
                     'const password = String.fromCharCode(49,50,51,52);',
                     'const password = /১২৩৪/u.source;'):
            with self.subTest(text=text), self.assertRaises(UnsupportedCode):
                protect(text, ModelDetector(), "/p/a.ts")

    def test_directives_asserted_calls_and_spreads_keep_their_syntax(self):
        text = ('"pwd=DEMO_2A"; "use strict"; setPassword!("DEMO_2B");\n'
                'const s = "".concat(...["pwd=", "DEMO_2C"]); next();')
        masked, mapping = protect(text, ModelDetector(), "/p/a.ts")
        self.assertEqual(list(mapping.values()), ["DEMO_2A", "DEMO_2B", "DEMO_2C"])
        for placeholder, value in mapping.items():
            text = text.replace(value, placeholder)
        self.assertEqual(masked, text)

    def test_has_own_key_matches_lookup_and_explicit_hits_still_block(self):
        text = 'const token = Object.hasOwn(cfg, "slot") ? cfg["slot"] : undefined;'
        self.assertEqual(protect(text, ModelDetector(), "/p/a.ts"), (text, {}))
        with self.assertRaises(UnsupportedCode):
            protect(text, ModelDetector("slot"), "/p/a.ts")


class SecondReviewTest(unittest.TestCase):
    def inspect(self, text):
        return automatic.inspect(text, ModelDetector(), "/p/a.ts", EchoPolicy())["spans"]

    def test_bearer_rule_is_clipped_to_its_literal(self):
        text = 'const a = "Bearer DEMO_3A"; next();'
        self.assertEqual(cut(text, self.inspect(text)), ["DEMO_3A"])
        self.assertNotIn("DEMO_3A", apply(text, self.inspect(text)))

    def test_bearer_in_ordinary_code_does_not_block_the_read(self):
        for text in ["const b = 'Bearer ' + t;", 'const b = "Bearer "+t;',
                     "const c = `Bearer ${x}`;"]:
            self.assertEqual(self.inspect(text), [], text)
        header = "const h = { Authorization: `Bearer ${this.credentialToken}` };"
        spans = self.inspect(header)
        self.assertEqual(cut(header, spans), ["Bearer "])
        verify(header, spans)  # reparses and keeps the program shape
        self.assertIn("${this.credentialToken}` };", apply(header, spans))

    def test_function_initialisers_and_numeric_calls(self):
        text = 'const getToken = () => "DEMO_1A";'
        self.assertNotIn("DEMO_1A", apply(text, self.inspect(text)))
        with self.assertRaises(UnsupportedCode):
            self.inspect("new Secret(123456);")

    def test_private_key_split_across_literals_is_masked_in_pieces(self):
        text = ('const k = "-----BEGIN PRIVATE KEY-----\\n" + "DEMO_3B" + '
                '"\\n-----END PRIVATE KEY-----";')
        self.assertNotIn("DEMO_3B", apply(text, self.inspect(text)))


class FinalReviewTest(unittest.TestCase):
    def inspect(self, text):
        return automatic.inspect(text, ModelDetector(), "/p/a.ts", EchoPolicy())["spans"]

    def test_type_level_literals_are_masked_and_the_result_verifies(self):
        for text, secrets in [
            ('const password: "DEMO_1A" = "DEMO_1A";', ["DEMO_1A", "DEMO_1A"]),
            ('interface C { token: "DEMO_1B" }', ["DEMO_1B"]),
            ('type Password = "DEMO_1C";', ["DEMO_1C"]),
        ]:
            spans = self.inspect(text)
            self.assertEqual(cut(text, spans), secrets, text)
            verify(text, spans)
            self.assertNotIn("DEMO_", apply(text, spans))

    def test_rule_findings_that_start_in_code_block(self):
        for text in ["const r = /Bearer DEMO_5A/;", "const r = /AKIA0000000000000000/;",
                     "const AKIA0000000000000000 = 1;"]:
            with self.assertRaises(UnsupportedCode, msg=text):
                self.inspect(text)

    def test_unmaskable_sensitive_values_block_and_limits_do_not(self):
        self.assertEqual(self.inspect("const maxToken = 4096;"), [])
        for text in ["const nextToken = 4096;", "const token = /DEMO_6A/;"]:
            with self.assertRaises(UnsupportedCode, msg=text):
                self.inspect(text)

    def test_harmless_statements_have_no_findings(self):
        for text in ["API_KEY = loadKey(); next();", "const apiKey = loadKey(); next();"]:
            self.assertEqual(self.inspect(text), [], text)


class UnmaskableValueFamilyTest(unittest.TestCase):
    """Review 3: numbers under secret names in types, templates, calls and returns block."""

    def inspect(self, text):
        return automatic.inspect(text, ModelDetector(), "/p/a.ts", EchoPolicy())["spans"]

    def test_numeric_values_in_any_nesting_block_with_an_empty_model(self):
        for text in [
            "interface C { token: 12345678 }",
            "type Token = 123456789;",
            "function f(token: 98765432) {}",
            "class A { token: 99999999 }",
            "type Token = 123456789n | 987654321n;",
            "type Token = -12345678;",
            "const token = `${12345678}`;",
            "const token = String(12345678);",
            "function getToken() { return 12345678; }",
            "class A { get token() { return 12345678; } }",
        ]:
            with self.assertRaises(UnsupportedCode, msg=text):
                self.inspect(text)

    def test_getter_and_benign_numeric_controls_still_pass(self):
        for text in ["const password = getPassword(); next();",
                     "class A { get token() { return this.loadToken(); } }",
                     "const secret = Buffer.alloc(1024);",
                     "interface L { maxToken: 4096 }"]:
            self.assertEqual(self.inspect(text), [], text)

    def test_wrapped_pin_and_data_regex_block_but_sizes_and_bearer_syntax_pass(self):
        for text in ("const password = String(1234);", "const token = String(/DEMO_77/);"):
            with self.assertRaises(UnsupportedCode, msg=text):
                self.inspect(text)
        for text in ("const secret = Buffer.alloc(1024);",
                     'const token = h.replace(/^Bearer\\s+/i, "");'):
            self.assertEqual(self.inspect(text), [], text)

    def test_powers_of_two_and_load_size_hints_block_but_buffer_sizes_pass(self):
        for text in ("const password = String(4096);",
                     "const password = helper(wrap(1024));",
                     "const secret = Buffer.alloc(8, 2048);",
                     "const getToken = () => load(1024);"):
            with self.assertRaises(UnsupportedCode, msg=text):
                self.inspect(text)
        for text in ("const secret = Buffer.alloc(1024);",
                     "const secret = Buffer.allocUnsafe(65536);"):
            self.assertEqual(self.inspect(text), [], text)

    def test_string_returned_by_a_secret_named_function_is_masked(self):
        text = 'function getPassword() { return "DEMO_9A"; }'
        spans = self.inspect(text)
        self.assertEqual(cut(text, spans), ["DEMO_9A"])
        verify(text, spans)


class HookPathTest(unittest.TestCase):
    """A .ts file through decide(): PreToolUse inspection, then PostToolUse masking."""

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        for item in ["src", "node_modules", "package.json", "tsconfig.json"]:
            (self.root / item).symlink_to(automatic.ROOT / item)
        (self.root / ".env").write_text("LOCAL_WEBHOOK_TOKEN=synthetic-test-only-token\n")
        self.enterContext(patch.multiple(automatic, ROOT=self.root, PROJECT=self.root))
        self.enterContext(patch.dict(os.environ, {"PATH": os.environ["PATH"]}, clear=True))
        self.vault = Vault()
        self.path = self.root / "sample.ts"

    def events(self, text):
        self.path.write_text(text)
        pre = dict(session_id="test", hook_event_name="PreToolUse", tool_name="Read",
                   tool_use_id="call1", tool_input={"file_path": str(self.path)})
        post = dict(pre, hook_event_name="PostToolUse", tool_response={
            "type": "text", "file": {"filePath": str(self.path), "content": text}})
        return pre, post

    def test_typescript_read_masks_literals_and_keeps_statements(self):
        text = ("const password = getPassword(); next();\n"
                'const dsn = "host=db;password=DEMO_1A";\n'
                'const token: string = "DEMO_2B";\n')
        pre, post = self.events(text)
        self.assertEqual(automatic.handle(copy.deepcopy(pre), ModelDetector(), self.vault), {})
        out = automatic.handle(copy.deepcopy(post), ModelDetector(), self.vault)
        masked = out["hookSpecificOutput"]["updatedToolOutput"]["file"]["content"]
        self.assertIn("const password = getPassword(); next();", masked)
        for secret in ("DEMO_1A", "DEMO_2B"):
            self.assertNotIn(secret, masked)
        self.assertEqual(len(re.findall(r"\[\[PRIVATE_[0-9a-f]{32}\]\]", masked)), 2)
        self.assertIn('const token: string = "[[PRIVATE_', masked)
        # Strict Stop: the client never receives restored plaintext.
        stop = dict(session_id="test", hook_event_name="Stop", last_assistant_message=masked)
        result = automatic.handle(stop, ModelDetector(), self.vault)
        self.assertEqual(result, {})
        for secret in ("DEMO_1A", "DEMO_2B"):
            self.assertNotIn(secret, json.dumps(result))

    def test_bearer_header_code_is_read_and_its_literal_masked(self):
        text = ("const h = { Authorization: `Bearer ${this.credentialToken}` };\n"
                'const u = "Bearer DEMO_4A"; next();\n')
        pre, post = self.events(text)
        self.assertEqual(automatic.handle(copy.deepcopy(pre), ModelDetector(), self.vault), {})
        out = automatic.handle(copy.deepcopy(post), ModelDetector(), self.vault)
        masked = out["hookSpecificOutput"]["updatedToolOutput"]["file"]["content"]
        self.assertNotIn("DEMO_4A", masked)
        self.assertIn("${this.credentialToken}` };", masked)
        self.assertIn("next();", masked)

    def test_gate_does_not_flag_statements_in_a_typescript_read(self):
        text = ("API_KEY = loadKey(); next();\n"
                "const apiKey = loadKey();\n"
                'const token: "DEMO_6A" = "DEMO_6A";\n')
        pre, post = self.events(text)
        self.assertEqual(automatic.handle(copy.deepcopy(pre), ModelDetector(), self.vault), {})
        out = automatic.handle(copy.deepcopy(post), ModelDetector(), self.vault)
        masked = out["hookSpecificOutput"]["updatedToolOutput"]["file"]["content"]
        self.assertIn("API_KEY = loadKey(); next();\nconst apiKey = loadKey();\n", masked)
        self.assertNotIn("DEMO_6A", masked)
        # The type literal and the initialiser hold the same value, so both get its token.
        tokens = re.findall(r"\[\[PRIVATE_[0-9a-f]{32}\]\]", masked)
        self.assertEqual(len(tokens), 2)
        self.assertEqual(len(set(tokens)), 1)

    def test_unsupported_typescript_denies_the_read(self):
        for text in ("const password = 123456;\n", "const password = ;\n"):
            pre, _ = self.events(text)
            response = automatic.respond(copy.deepcopy(pre), ModelDetector(), self.vault)
            self.assertFalse(response["continue"])
            self.assertEqual(response["hookSpecificOutput"]["permissionDecision"], "deny")

    def test_independent_gate_denies_a_phone_number_it_cannot_mask(self):
        # No Python finding: only the Node gate, reading the full source, sees these.
        for text in ("const phone = +12025550123;\n", "const t = `${phone = +12025550123}`;\n"):
            pre, _ = self.events(text)
            response = automatic.respond(copy.deepcopy(pre), ModelDetector(), self.vault)
            self.assertFalse(response["continue"], text)
            self.assertEqual(response["hookSpecificOutput"]["permissionDecision"], "deny")

    def test_numeric_type_secret_denies_the_read(self):
        pre, _ = self.events("interface C { token: 12345678 }\n")
        response = automatic.respond(copy.deepcopy(pre), ModelDetector(), self.vault)
        self.assertFalse(response["continue"])
        self.assertEqual(response["hookSpecificOutput"]["permissionDecision"], "deny")

    def test_real_gate_fails_closed_even_if_the_python_profile_misses(self):
        # Simulate a Python-side miss: the real Node gate must still refuse on its own.
        with patch("src.privacy.code_profile.collect", return_value=(set(), [], False)):
            for text in ("type Token = 123456789;\n", "function getToken() { return 12345678; }\n"):
                with self.assertRaises(subprocess.CalledProcessError, msg=text):
                    automatic.inspect(text, ModelDetector(), str(self.path), None, 0)

    def test_real_gate_refuses_a_wrapped_pin_or_regex_without_python_findings(self):
        with patch("src.privacy.code_profile.collect", return_value=(set(), [], False)):
            for text in ("const password = String(1234);\n", "const token = String(/DEMO_77/);\n"):
                with self.assertRaises(subprocess.CalledProcessError, msg=text):
                    automatic.inspect(text, ModelDetector(), str(self.path), None, 0)

    def test_real_gate_refuses_powers_of_two_and_load_hints_without_python_findings(self):
        with patch("src.privacy.code_profile.collect", return_value=(set(), [], False)):
            for text in ("const password = String(4096);\n",
                         "const password = helper(wrap(1024));\n",
                         "const secret = Buffer.alloc(8, 2048);\n",
                         "const getToken = () => load(1024);\n"):
                with self.assertRaises(subprocess.CalledProcessError, msg=text):
                    automatic.inspect(text, ModelDetector(), str(self.path), None, 0)

    def test_independent_gate_masks_a_quoted_phone_number_in_place(self):
        text = 'const নাম = "😀";\nconst phone = "+12025550123"; next();\n'
        pre, post = self.events(text)
        self.assertEqual(automatic.handle(copy.deepcopy(pre), ModelDetector(), self.vault), {})
        out = automatic.handle(copy.deepcopy(post), ModelDetector(), self.vault)
        masked = out["hookSpecificOutput"]["updatedToolOutput"]["file"]["content"]
        self.assertNotIn("+12025550123", masked)
        self.assertIn('const নাম = "😀";\n', masked)
        self.assertRegex(masked, r'const phone = "\[\[PRIVATE_[0-9a-f]{32}\]\]"; next\(\);')


class CodeProfileCacheTest(unittest.TestCase):
    """Identical text read as .ts and as plain, or from another body offset, never shares a scan."""

    class Detector(ModelDetector):
        versions = dict(model="m1", tokenizer="t1", parser="p1", detector="d1")

        def __init__(self, *values):
            super().__init__(*values)
            self.calls = 0

        def spans(self, text, labels=None):
            self.calls += 1
            yield from super().spans(text, labels)

    class Policy(EchoPolicy):
        def __init__(self):
            self.calls, self.reply = [], None

        def inspect(self, payload):
            self.calls.append(copy.deepcopy(payload))
            if self.reply is not None:
                return {"spans": self.reply, "warn": False}
            return super().inspect(payload)

    def setUp(self):
        self.cache, self.policy = ScanCache(), self.Policy()

    def run_inspect(self, text, detector, path, start=0):
        return automatic.inspect(text, detector, path, self.policy, start,
                                 cache=self.cache, session="s1")

    def test_identical_text_is_scanned_per_profile_and_every_hit_asks_policy(self):
        text = "const password = getPassword(); next();"
        detector = self.Detector()
        plain = self.run_inspect(text, detector, "/p/a.txt")
        code = self.run_inspect(text, detector, "/p/a.ts")
        self.assertEqual(cut(text, plain["spans"]), ["getPassword(); next();"])
        self.assertEqual(code["spans"], [])
        self.assertEqual(detector.calls, 2)
        self.assertEqual(self.run_inspect(text, detector, "/p/a.txt"), plain)
        self.assertEqual(self.run_inspect(text, detector, "/p/a.ts"), code)
        self.assertEqual(detector.calls, 2)
        self.assertEqual(len(self.policy.calls), 4)
        self.assertNotIn("codeStart", self.policy.calls[2])
        self.assertEqual(self.policy.calls[2]["labels"], ["SECRET_KEY"])
        self.assertEqual(self.policy.calls[3]["codeStart"], 0)
        self.assertEqual(self.policy.calls[3]["labels"], [])

    def test_body_offset_is_part_of_the_key(self):
        text = "let password = getPassword(); next();\n"
        detector = self.Detector()
        self.assertEqual(self.run_inspect(text, detector, "/p/a.ts", 0)["spans"], [])
        as_prefix = self.run_inspect(text, detector, "/p/a.ts", len(text))
        self.assertEqual(cut(text, as_prefix["spans"]), ["getPassword(); next();"])
        self.assertEqual(self.policy.calls[1]["codeStart"], len(text))
        self.assertEqual(detector.calls, 2)

    def test_hits_keep_model_and_rule_findings(self):
        text = 'const greeting = "hello Alice Smith"; const to = "alice@example.org"; next();'
        detector = self.Detector("Alice Smith")
        first = self.run_inspect(text, detector, "/p/a.ts")
        second = self.run_inspect(text, detector, "/p/a.ts")
        self.assertEqual(detector.calls, 1)
        self.assertEqual(first, second)
        self.assertEqual(cut(text, first["spans"]), ["Alice Smith", "alice@example.org"])
        self.assertEqual(self.policy.calls[0], self.policy.calls[1])
        self.assertEqual(self.policy.calls[1]["labels"], ["EMAIL", "PERSON"])

    def test_unverifiable_gate_reply_fails_closed_and_clears_the_cache(self):
        text = 'const token = "DEMO_1A"; next();'
        detector = self.Detector()
        self.run_inspect(text, detector, "/p/a.ts")
        self.policy.reply = [[0, 5]]  # covers the keyword "const": not a literal body
        with self.assertRaises(UnsupportedCode):
            self.run_inspect(text, detector, "/p/a.ts")
        self.assertEqual(self.cache.sessions, {})
        self.policy.reply = None
        self.run_inspect(text, detector, "/p/a.ts")
        self.assertEqual(detector.calls, 2)


class ManualCliWiringTest(unittest.TestCase):
    """private_file.main passes the task-prefix length so only the file body is parsed."""

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.file = Path(temp.name) / "sample.ts"
        self.file.write_text("const password = getPassword(); next();\nconst token = 'DEMO_9Z';\n")
        self.task = "keep password = hunter2"
        self.prefix = f"Task: {self.task}\n\nFile contents:\n"

    def run_main(self, *argv, answers):
        class Terminal(io.StringIO):
            def isatty(self):
                return True

        out = Terminal()
        with patch.object(private_file, "Detector", lambda: ModelDetector()), \
                patch("sys.argv", ["private_file.py", str(self.file), *argv]), \
                patch("sys.stdin", Terminal()), \
                patch("builtins.input", side_effect=answers), contextlib.redirect_stdout(out):
            private_file.main()
        return out.getvalue()

    def test_preview_masks_prefix_and_literals_not_statements(self):
        shown = self.run_main(answers=[self.task])
        self.assertIn("const password = getPassword(); next();", shown)
        for secret in ("hunter2", "DEMO_9Z"):
            self.assertNotIn(secret, shown)

    def test_send_path_gets_the_body_offset(self):
        calls = []
        fake_automatic = types.ModuleType("automatic")
        fake_automatic.read_path = lambda event: Path(event["tool_input"]["file_path"])
        fake_automatic.inspect = lambda text, detector, path, **kw: (
            calls.append((text, path, kw)) or {"spans": [], "warn": False})
        fake_vault = types.ModuleType("vault")
        fake_vault.Vault = lambda: types.SimpleNamespace(
            get=lambda *a, **k: types.SimpleNamespace(put=lambda v: "[[PRIVATE_x]]"))
        with patch.dict(sys.modules, {"automatic": fake_automatic, "vault": fake_vault}):
            self.run_main("--send", answers=[self.task, "no"])
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][2], {"body_start": len(self.prefix)})
        self.assertTrue(calls[0][0].startswith(self.prefix))


if __name__ == "__main__":
    unittest.main()
