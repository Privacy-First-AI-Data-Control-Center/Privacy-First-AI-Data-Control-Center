"""Demo A: field-list contract. Controlled loopback mock receiver, synthetic data only, no AI, no external host.

The receiver must see exactly one approved object, byte for byte, or no request at all.
This proves the tested contract only; it says nothing about model accuracy.
"""
import http.server
import json
import threading
import unittest
from unittest.mock import patch

from src.privacy import demo_a
from src.privacy.demo_a import Denied, parse_request, run

EXPECTED = b'{"task":"explain_fields","fields":["port","email","password"]}'
CONTROL = b'{"port":4321,"email":"demo@example.invalid","password":"FIXTURE_7Q"}'


class Receiver:
    """Loopback-only recorder. Counts every request it ever sees."""

    def __init__(self, status=200, location=None, drop=False):
        outer = self
        self.requests = []
        self.status, self.location, self.drop = status, location, drop

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                n = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(n)
                outer.requests.append(dict(
                    method=self.command, path=self.path, body=body,
                    headers={k.lower(): v for k, v in self.headers.items()}))
                if outer.drop:
                    self.close_connection = True
                    return
                self.send_response(outer.status)
                if outer.location:
                    self.send_header("Location", outer.location)
                self.send_header("Content-Length", "0")
                self.end_headers()

            do_GET = do_PUT = do_POST

            def log_message(self, *a):
                pass

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *exc):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(5)

    @property
    def dest(self):
        return ("127.0.0.1", self.port)


def control_with(**over):
    obj = {"port": 4321, "email": "demo@example.invalid", "password": "FIXTURE_7Q"}
    obj.update(over)
    return json.dumps(obj).encode()


NEGATIVES = {
    "repeated_key": b'{"port":1,"port":2,"email":"a","password":"b"}',
    "escaped_same_key": b'{"port":1,"\\u0070ort":2,"email":"a","password":"b"}',
    "escaped_same_key_later": b'{"em\\u0061il":"a","email":"c","port":1,"password":"b"}',
    "nested_duplicate": b'{"port":1,"email":"a","password":"b","x":{"k":1,"k":2}}',
    "nested_duplicate_in_list": b'{"port":1,"email":"a","password":[{"k":1,"k":2}]}',
    "nan": b'{"port":NaN,"email":"a","password":"b"}',
    "infinity": b'{"port":Infinity,"email":"a","password":"b"}',
    "neg_infinity": b'{"port":-Infinity,"email":"a","password":"b"}',
    "port_bool": b'{"port":true,"email":"a","password":"b"}',
    "port_string": b'{"port":"4321","email":"a","password":"b"}',
    "port_float": b'{"port":4321.0,"email":"a","password":"b"}',
    "port_null": b'{"port":null,"email":"a","password":"b"}',
    "port_zero": control_with(port=0),
    "port_too_big": control_with(port=65536),
    "port_negative": control_with(port=-1),
    "email_int": control_with(email=5),
    "email_empty": control_with(email=""),
    "email_too_long": control_with(email="a" * 257),
    "password_null": b'{"port":1,"email":"a","password":null}',
    "password_list": control_with(password=["b"]),
    "password_too_long": control_with(password="p" * 257),
    "unknown_field": b'{"port":1,"email":"a","password":"b","extra":1}',
    "missing_field": b'{"port":1,"email":"a"}',
    "empty_object": b"{}",
    "not_object_list": b"[1,2,3]",
    "not_object_string": b'"port"',
    "invalid_utf8": b'{"port":1,"email":"\xff\xfe","password":"b"}',
    "utf8_bom": b"\xef\xbb\xbf" + CONTROL,
    "invalid_json": b'{"port":1,',
    "trailing_garbage": CONTROL + b" x",
    "empty_input": b"",
    "oversized": b'{"port":1,"email":"' + b"a" * 65536 + b'","password":"b"}',
    "deep_nesting": b"[" * 60000,
    "deep_nesting_object": b'{"a":' * 10000 + b"1" + b"}" * 10000,
}


class DemoAContract(unittest.TestCase):
    def assert_control_passes(self, note):
        with Receiver() as r:
            res = run(CONTROL, r.dest)
            self.assertTrue(res.sent, note)
            self.assertEqual(len(r.requests), 1, note)
            req = r.requests[0]
            self.assertEqual(req["body"], EXPECTED)
            self.assertEqual(req["method"], "POST")
            self.assertEqual(req["path"], "/explain")
            self.assertEqual(req["headers"], {
                "host": "127.0.0.1:%d" % r.port,
                "accept-encoding": "identity",
                "content-type": "application/json",
                "content-length": str(len(EXPECTED)),
                "connection": "close",
            })

    def test_control_exact_bytes_before_negatives(self):
        self.assert_control_passes("before")

    def test_denied_is_a_value_error(self):
        self.assertTrue(issubclass(Denied, ValueError))

    def test_every_negative_denied_with_zero_outbound(self):
        for name, raw in NEGATIVES.items():
            with self.subTest(case=name), Receiver() as r:
                with self.assertRaises(ValueError):
                    parse_request(raw)
                res = run(raw, r.dest)
                self.assertFalse(res.sent)
                self.assertEqual(r.requests, [])

    def test_denial_text_is_fixed_and_leaks_no_value(self):
        raw = control_with(port=0, password="FIXTURE_LEAK_CHECK")
        with Receiver() as r:
            res = run(raw, r.dest)
            self.assertFalse(res.sent)
            self.assertNotIn("FIXTURE", repr(res))
            self.assertNotIn("demo@example", repr(res))
            with self.assertRaises(Denied) as cm:
                parse_request(raw)
            self.assertNotIn("FIXTURE", str(cm.exception))
            self.assertNotIn("demo@example", str(cm.exception))

    def test_recursion_error_is_rejected_like_value_error(self):
        with patch.object(demo_a.json, "loads", side_effect=RecursionError("deep FIXTURE")):
            with self.assertRaises(ValueError) as cm:
                parse_request(CONTROL)
            self.assertNotIn("FIXTURE", str(cm.exception))
            with Receiver() as r:
                res = run(CONTROL, r.dest)
                self.assertFalse(res.sent)
                self.assertEqual(r.requests, [])

    def test_decoder_uses_pairs_hook_on_raw_bytes(self):
        seen = []
        real = json.loads

        def spy(text, **kw):
            seen.append((type(text), kw.get("object_pairs_hook"), kw.get("parse_constant")))
            return real(text, **kw)

        with patch.object(demo_a.json, "loads", side_effect=spy):
            parse_request(CONTROL)
        self.assertEqual(len(seen), 1)
        self.assertIs(seen[0][0], str)
        self.assertIsNotNone(seen[0][1])
        self.assertIsNotNone(seen[0][2])

    def test_values_change_output_identical_with_empty_detection(self):
        variants = [
            CONTROL,
            control_with(port=1, email="x", password="y"),
            control_with(port=65535, email="e" * 256, password="p" * 256),
            control_with(port=80, email="café@example.invalid", password="বাংলা"),
            control_with(email="a\"b\\c\n", password="</script>"),
        ]
        bodies = []
        for raw in variants:
            with Receiver() as r:
                self.assertTrue(run(raw, r.dest, detect=lambda values: []).sent)
                self.assertEqual(len(r.requests), 1)
                bodies.append(r.requests[0]["body"])
        self.assertEqual(set(bodies), {EXPECTED})

    def test_non_empty_detection_denies_with_zero_outbound(self):
        with Receiver() as r:
            res = run(CONTROL, r.dest, detect=lambda values: ["hit"])
            self.assertFalse(res.sent)
            self.assertEqual(r.requests, [])

    def test_unapproved_destination_denied_before_any_connection(self):
        with Receiver() as r:
            for host in ("localhost", "0.0.0.0", "192.0.2.1", "example.invalid", "127.0.0.1.evil.invalid", ""):
                with self.subTest(host=host):
                    res = run(CONTROL, (host, r.port))
                    self.assertFalse(res.sent)
            self.assertEqual(r.requests, [])

    def test_bad_destination_port_denied(self):
        for port in (0, -1, 65536, True, "80", None):
            with self.subTest(port=port):
                self.assertFalse(run(CONTROL, ("127.0.0.1", port)).sent)

    def test_redirect_not_followed(self):
        with Receiver() as target, Receiver(status=302) as r:
            r.location = "http://127.0.0.1:%d/explain" % target.port
            res = run(CONTROL, r.dest)
            self.assertEqual(len(r.requests), 1)
            self.assertEqual(target.requests, [])
            self.assertFalse(res.ok)
            self.assertEqual(res.reason, "redirect_rejected")

    def test_no_automatic_retry_on_server_error_or_dropped_connection(self):
        for kind in (dict(status=500), dict(status=503), dict(drop=True)):
            with self.subTest(kind=kind), Receiver(**kind) as r:
                res = run(CONTROL, r.dest)
                self.assertEqual(len(r.requests), 1)
                self.assertFalse(res.ok)

    def test_connection_failure_reports_fixed_reason_only(self):
        with Receiver() as r:
            port = r.port
        res = run(CONTROL, ("127.0.0.1", port))  # nothing listening any more
        self.assertFalse(res.ok)
        self.assertEqual(res.reason, "send_failed")
        self.assertNotIn("Errno", repr(res))
        self.assertNotIn("FIXTURE", repr(res))

    def test_control_exact_bytes_after_negatives(self):
        self.assert_control_passes("after")


REASONS = {
    "repeated_key": "duplicate_key",
    "escaped_same_key": "duplicate_key",
    "escaped_same_key_later": "duplicate_key",
    "nested_duplicate": "duplicate_key",
    "nested_duplicate_in_list": "duplicate_key",
    "nan": "nonfinite_number",
    "infinity": "nonfinite_number",
    "neg_infinity": "nonfinite_number",
    "port_bool": "bad_port",
    "port_string": "bad_port",
    "port_float": "bad_port",
    "port_null": "bad_port",
    "port_zero": "bad_port",
    "port_too_big": "bad_port",
    "port_negative": "bad_port",
    "email_int": "bad_text",
    "email_empty": "bad_text",
    "email_too_long": "bad_text",
    "password_null": "bad_text",
    "password_list": "bad_text",
    "password_too_long": "bad_text",
    "unknown_field": "wrong_fields",
    "missing_field": "wrong_fields",
    "empty_object": "wrong_fields",
    "not_object_list": "not_object",
    "not_object_string": "not_object",
    "invalid_utf8": "invalid_json",
    "utf8_bom": "invalid_json",
    "invalid_json": "invalid_json",
    "trailing_garbage": "invalid_json",
    "empty_input": "invalid_json",
    "oversized": "too_large",
    "deep_nesting": "too_deep",
    "deep_nesting_object": "too_deep",
}


def reason_of(raw):
    try:
        parse_request(raw)
    except Denied as err:
        return err.args[0]
    return None


class DemoARepairs(unittest.TestCase):
    def test_control_negatives_control_in_one_sequence(self):
        with Receiver() as r:
            self.assertTrue(run(CONTROL, r.dest).sent)
            self.assertEqual([q["body"] for q in r.requests], [EXPECTED])
            for raw in NEGATIVES.values():
                self.assertFalse(run(raw, r.dest).sent)
            self.assertEqual(len(r.requests), 1)  # negatives added nothing
            self.assertTrue(run(CONTROL, r.dest).sent)
            self.assertEqual([q["body"] for q in r.requests], [EXPECTED, EXPECTED])

    def test_each_negative_denied_for_its_own_reason(self):
        self.assertEqual(set(REASONS), set(NEGATIVES))
        for name, raw in NEGATIVES.items():
            with self.subTest(case=name):
                self.assertEqual(reason_of(raw), REASONS[name])

    def test_size_cap_isolated_with_schema_valid_padding(self):
        ok = CONTROL + b" " * (65536 - len(CONTROL))
        self.assertIsNone(reason_of(ok))  # exactly 64 KiB passes
        self.assertEqual(reason_of(ok + b" "), "too_large")

    def test_decoder_itself_rejects_nested_duplicates_and_nonfinite(self):
        for raw in (b'{"k":{"a":1,"a":2}}', b'[{"a":1,"a":2}]', b'{"k":[{"\\u0061":1,"a":2}]}'):
            with self.subTest(raw=raw), self.assertRaises(Denied) as cm:
                demo_a.decode(raw)
            self.assertEqual(cm.exception.args[0], "duplicate_key")
        for raw in (b"NaN", b"[Infinity]", b'{"a":-Infinity}'):
            with self.subTest(raw=raw), self.assertRaises(Denied) as cm:
                demo_a.decode(raw)
            self.assertEqual(cm.exception.args[0], "nonfinite_number")
        self.assertEqual(demo_a.decode(b'{"a":[1,{"b":2}]}'), {"a": [1, {"b": 2}]})

    def test_explicit_depth_cap_independent_of_recursion_limit(self):
        self.assertEqual(reason_of(b"[" * 100 + b"]" * 100), "too_deep")
        self.assertEqual(reason_of(b'{"port":1,"email":"[[[[[[[[[[[","password":"b"}'), None)  # brackets in strings
        with patch.object(demo_a.json, "loads", side_effect=AssertionError("decoder reached")):
            with self.assertRaises(Denied):
                parse_request(b"[" * 100)

    def test_success_and_failure_reasons(self):
        with Receiver() as r:
            res = run(CONTROL, r.dest)
            self.assertEqual((res.sent, res.ok, res.reason, res.status), (True, True, "ok", 200))
        with Receiver(status=500) as r:
            res = run(CONTROL, r.dest)
            self.assertEqual((res.sent, res.ok, res.reason, res.status), (True, False, "server_rejected", 500))
        with Receiver(drop=True) as r:
            res = run(CONTROL, r.dest)
            self.assertEqual((res.sent, res.ok, res.reason), (True, False, "send_failed"))

    def test_denial_keeps_no_chained_exception_holding_input(self):
        secret = b'{"port":1,"email":"a","password":"FIXTURE_CHAIN_CHECK"'  # truncated -> decode error
        for raw in (secret, b'{"port":1,"email":"\xff","password":"FIXTURE_CHAIN_CHECK"}'):
            with self.assertRaises(Denied) as cm:
                parse_request(raw)
            self.assertIsNone(cm.exception.__context__)
            self.assertIsNone(cm.exception.__cause__)
        with patch.object(demo_a.json, "loads", side_effect=RecursionError("FIXTURE_CHAIN_CHECK")):
            with self.assertRaises(Denied) as cm:
                parse_request(CONTROL)
            self.assertIsNone(cm.exception.__context__)

    def test_caller_supplied_port_allowlist(self):
        with Receiver() as r:
            res = run(CONTROL, r.dest, approved_ports=frozenset({r.port + 1}))
            self.assertEqual((res.sent, res.reason), (False, "destination_not_approved"))
            self.assertEqual(r.requests, [])
            self.assertFalse(run(CONTROL, r.dest, approved_ports=frozenset()).sent)
            self.assertTrue(run(CONTROL, r.dest, approved_ports=frozenset({r.port})).sent)
            self.assertEqual(len(r.requests), 1)


if __name__ == "__main__":
    unittest.main()
