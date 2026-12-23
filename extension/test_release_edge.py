import json
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile, ZipInfo

from edge_version import decision, package


class EdgeVersionTest(unittest.TestCase):
    def test_compare_versions_numerically(self):
        self.assertEqual(decision(('0.1.10', 'a'), [('0.1.9', 'b')]), 'submit')
        self.assertEqual(decision(('0.1.9', 'b'), [('0.1.10', 'a')]), 'skip')
        self.assertEqual(decision(('0.1.1', 'a'), [('0.1.1.0', 'a')]), 'skip')
        self.assertEqual(decision(('0.1.1', 'a'), []), 'submit')

    def test_payload_not_zip_timestamp(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'wingharness-edge-0.1.1.zip'

            def build(year, body):
                with ZipFile(path, 'w') as z:
                    z.writestr('manifest.json', json.dumps({'version': '0.1.1'}))
                    z.writestr(ZipInfo('file.js', (year, 1, 1, 0, 0, 0)), body)
                return package(path)

            old = build(2025, 'original')
            self.assertEqual(decision(build(2026, 'original'), [old]), 'skip')
            with self.assertRaisesRegex(ValueError, 'version bump'):
                decision(build(2026, 'changed'), [old])
            with self.assertRaisesRegex(ValueError, 'mismatch'):
                package(path.rename(path.with_name('wingharness-edge-0.1.2.zip')))
