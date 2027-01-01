"""Projection checks using synthetic tokens, without client or network access."""
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

with patch.object(sys, 'path', [str(Path(__file__).resolve().parents[2] / 'src/privacy'), *sys.path]):
    import activity_scan
    import private_file


class SyntheticDetector:
    def spans(self, text, categories):
        for i in range(0, len(text), 2):
            if text[i] == '!':
                categories.add('PASSWORD')
                yield i, i + 1


def request(value):
    return activity_scan.request(json.dumps({'spans': value}).encode(), SyntheticDetector())


class TypedActivity(unittest.TestCase):
    def test_invalid_requests_fail_without_echo(self):
        for value in [None, ['raw'], 'é' * 32769, '\ud800', '! ' * 10001]:
            self.assertEqual(request(value), {'modelStatus': 'failed'})
        self.assertEqual(request('  \r\n'), [])
        self.assertEqual(len(request('! ' * 10000)), 10000)

    def test_assignment_boundaries_and_precedence(self):
        for key, raw, value, kind in [
            ('API_KEY ', '!demo', '!demo', 'SECRET_KEY'),
            ('password', 'synthetic phrase  ', 'synthetic phrase', 'PASSWORD'),
            ('apiKey', '`synthetic`;', 'synthetic', 'SECRET_KEY'),
            ('Authorization', 'Bearer demo', 'demo', 'AUTH_TOKEN'),
        ]:
            text = f'{key}={raw}\r\nBuild complete.'
            start = text.index(value)
            self.assertEqual(request(text), [dict(start=start, end=start + len(value), kind=kind)])


if __name__ == '__main__':
    unittest.main()
