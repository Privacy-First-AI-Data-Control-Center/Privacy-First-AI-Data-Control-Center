"""The smoke scripts' helpers must fail safely: no prompt, original or token in any message."""
import json
import unittest

from tests.privacy import claude_smoke

ORIGINAL = "SYNTH-SECRET-42"
TOKEN = "[[PRIVATE_" + "a1" * 16 + "]]"


def stream(*events):
    return "\n".join(json.dumps(event) for event in events)


class SmokeHelperTest(unittest.TestCase):
    def test_a_failed_cli_run_does_not_leak_its_prompt(self):
        for command, timeout in ((["sh", "-c", "exit 3", ORIGINAL], 5), (["sleep", "5", ORIGINAL], .2)):
            with self.assertRaises(AssertionError) as caught:
                claude_smoke.run_cli(command, timeout=timeout)
            self.assertFalse(ORIGINAL in str(caught.exception), "The prompt reached the failure message")
            self.assertTrue(caught.exception.__cause__ is None and caught.exception.__suppress_context__,
                            "The failure must not chain the command")

    def test_redact_removes_tokens_and_originals(self):
        text = claude_smoke.redact(f"a {TOKEN} b {ORIGINAL} c", [ORIGINAL])
        self.assertFalse(TOKEN in text or ORIGINAL in text, "Redaction left a value behind")
        self.assertTrue(len(claude_smoke.redact("x" * 5000, [])) <= 1500, "Redacted output must stay short")

    def test_assistant_texts_reads_replies_and_the_result(self):
        output = stream(
            {"type": "assistant", "message": {"content": [{"type": "text", "text": TOKEN},
                                                           {"type": "tool_use", "name": "Read"}]}},
            {"type": "result", "result": "done"})
        self.assertTrue(claude_smoke.assistant_texts(output) == [TOKEN, "done"], "Every reply must be found")
        self.assertTrue(claude_smoke.assistant_texts("not json\n[]") == [], "Garbage yields no replies")

    def test_check_no_restoration_accepts_a_token_and_fails_without_values(self):
        good = stream({"type": "assistant", "message": {"content": [{"type": "text", "text": TOKEN}]}}).encode()
        self.assertTrue(claude_smoke.check_no_restoration(good, [ORIGINAL]) == TOKEN, "A token reply is fine")
        for bad in (good + b"\nLocal restored response", good + b"\n" + ORIGINAL.encode(),
                    stream({"type": "result", "result": "done"}).encode()):
            with self.assertRaises(AssertionError) as caught:
                claude_smoke.check_no_restoration(bad, [ORIGINAL])
            self.assertFalse(ORIGINAL in str(caught.exception) or TOKEN in str(caught.exception),
                             "The failure message must carry no value")


if __name__ == "__main__":
    unittest.main()
