"""Synthetic local inference only. No hooks or clients."""
import json
from pathlib import Path
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
WORKER = ROOT / 'src/privacy/activity_scan.py'


def run_worker(lines, **env):
    return subprocess.run([sys.executable, '-u', str(WORKER)], cwd=ROOT.parent,
                          env={'PYTHONDONTWRITEBYTECODE': '1', **env},
                          input=b''.join(line + b'\n' for line in lines),
                          capture_output=True, timeout=60)


class ActivityScan(unittest.TestCase):
    def test_projection_and_limits(self):
        from unittest.mock import patch
        with patch.object(sys, 'path', [str(WORKER.parent), *sys.path]):
            import activity_scan as worker

            class SyntheticDetector:
                def spans(self, text, categories):
                    if text == 'bad':
                        raise ValueError(text)
                    categories.add('EMAIL' if text != 'unknown' else text)
                    return [(i, i+1) for i in range(0, len(text), 2)]

            detector = SyntheticDetector()
            self.assertEqual(worker.mask('a12345b', [(3, 6), (1, 3), (2, 4)]), ('a[PRIVATE]b', 1))
            for text in ['bad', 'unknown', 'x ' * 10001]:
                self.assertEqual(worker.request(json.dumps([text]).encode(), detector), {'modelStatus': 'failed'})
            with patch.object(worker.time, 'monotonic_ns', side_effect=[0, 61000000000]):
                result = worker.scan(['password=sample'], detector)
            self.assertEqual(result, dict(modelStatus='onnx', modelCategories=['EMAIL'], modelCount=8,
                                          auditMaskCount=5, modelLatencyMs=60000))

    def test_invalid_requests_and_recovery(self):
        invalid = [b'not-json', b'{}', b'[null]', b'[false]', b'["\xff"]',
                   b'["\\ud800"]', json.dumps([''] * 129).encode(),
                   json.dumps(['x' * 32769] * 2).encode(), b'x' * 900000]
        valid = json.dumps([' ' * 65536] + [''] * 127).encode()
        proc = run_worker([*invalid, valid], PFAI_MODEL_DIR=str(ROOT / 'pii_secret_bundle/onnx_fp32'))
        self.assertEqual(proc.returncode, 0)
        self.assertFalse(proc.stderr)
        lines = proc.stdout.splitlines()
        self.assertEqual(lines[:-1], [b'{"ready":true}'] + [b'{"modelStatus":"failed"}'] * len(invalid))
        self.assertEqual(json.loads(lines[-1])['auditMaskCount'], 0)

    def test_startup_failure_is_silent(self):
        for path in ['pii_secret_bundle/onnx_fp32', str(WORKER / 'missing')]:
            proc = run_worker([], PFAI_MODEL_DIR=path)
            self.assertNotEqual(proc.returncode, 0)
            self.assertFalse(proc.stdout or proc.stderr)

    def test_real_model(self):
        email = 'Contact fixture@example.com for help.'
        window = 'word ' * 205 + email + ' word' * 110
        proc = run_worker([json.dumps(row).encode() for row in
                           ([window], ['sort the list'], [email, email])])
        self.assertEqual(proc.returncode, 0)
        self.assertFalse(proc.stderr)
        ready, *results = proc.stdout.splitlines()
        self.assertEqual(ready, b'{"ready":true}')
        self.assertEqual(len(results), 3)
        for line, n in zip(results, [1, 0, 2]):
            result = json.loads(line)
            latency = result.pop('modelLatencyMs')
            self.assertIs(type(latency), int)
            self.assertTrue(0 <= latency <= 60000)
            self.assertEqual(result, dict(modelStatus='onnx', modelCategories=['EMAIL'] if n else [],
                                          modelCount=n, auditMaskCount=n))


if __name__ == '__main__':
    unittest.main()
