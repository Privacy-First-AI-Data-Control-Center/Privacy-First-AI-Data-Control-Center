import subprocess
import unittest
from unittest.mock import patch

from src.privacy.private_file import Detector, protect, restore, ask


class PrivateFileTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.detector = Detector()

    def test_real_detector(self):
        text = "Task: Summarize\n\nFile contents:\nContact Alice Smith at alice@example.org\nAPI_KEY=synthetic-test-12345"
        masked, mapping = protect(text, self.detector)
        self.assertIn("Summarize", masked)
        for value in ["Alice", "Smith", "alice@example.org", "synthetic-test-12345"]:
            self.assertNotIn(value, masked)
        self.assertEqual(restore(masked, mapping), text)

    @patch("src.privacy.private_file.subprocess.run")
    def test_round_trip(self, run):
        text = "📄 " + "hello " * 280 + "Contact Alice Smith at alice@example.org"
        masked, mapping = protect(text, self.detector)
        self.assertNotIn("alice@example.org", masked)
        self.assertNotIn("Alice", masked)
        run.return_value = subprocess.CompletedProcess([], 0, masked + masked)
        self.assertEqual(restore(ask(masked), mapping), text + text)
        self.assertEqual(run.call_args.kwargs["input"], masked)
        _, other = protect(text, self.detector)
        self.assertEqual(restore(masked, other), masked)


if __name__ == "__main__":
    unittest.main()
