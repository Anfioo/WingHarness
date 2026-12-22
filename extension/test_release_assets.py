import io
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

import assets
from release import prepare
from sign_firefox import already_exists


class SigningTest(unittest.TestCase):
    def test_only_the_requested_version_conflict_is_nonfatal(self):
        output = """Waiting for validation...
WebExtError: Submission failed (2): Conflict
{"version": ["Version 0.1.1 already exists."]}
    at sign.js:102"""
        self.assertTrue(already_exists(output, '0.1.1'))
        self.assertFalse(already_exists(output, '0.1.2'))
        self.assertFalse(already_exists(output.replace('Conflict', 'Unauthorized'), '0.1.1'))
        self.assertFalse(already_exists(output.replace('already exists', 'is invalid'), '0.1.1'))


class ReleaseAssetsTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dist = Path(tmp.name)
        self.out = self.dist / 'output'
        self.files = {}
        self.draft = {'tag_name': 'v1.0.0', 'draft': True, 'assets': []}
        self.old = {'tag_name': 'v0.9.0', 'draft': False, 'assets': []}
        self.add(self.draft, 'chrome')
        self.add(self.draft, 'edge', data=self.files[1])
        self.add(self.draft, 'firefox')

    def add(self, release, browser, signed=False, data=None):
        if data is None:
            buf = io.BytesIO()
            with ZipFile(buf, 'w') as z:
                z.writestr('manifest.json', '{"version":"0.1.0"}')
                if signed:
                    for name in ['mozilla.rsa', 'mozilla.sf', 'manifest.mf']:
                        z.writestr('META-INF/' + name, 'fixture')
            data = buf.getvalue()
        asset_id = len(self.files) + 1
        self.files[asset_id] = data
        suffix = 'xpi' if signed else 'zip'
        release['assets'].append({'id': asset_id, 'size': len(data), 'state': 'uploaded',
                                  'name': f'wingharness-{browser}-0.1.0.{suffix}'})

    def fetch(self, mode):
        def gh(cmd):
            if '--paginate' in cmd:
                return json.dumps([[self.draft], [self.old]]).encode()
            return self.files[int(cmd[-1].split('/')[-1])]
        env = {'TAG': 'v1.0.0', 'GITHUB_REPOSITORY': 'test/repo', 'GITHUB_OUTPUT': str(self.out)}
        with patch.dict(os.environ, env), patch.object(assets, 'DIST', self.dist), \
                patch.object(assets.subprocess, 'check_output', gh):
            assets.main(mode)

    def test_unsigned_draft_does_not_advertise_old_signature(self):
        self.add(self.old, 'firefox', signed=True)
        self.fetch('finalize')
        prepare(self.dist, 'v1.0.0', None, *self.dist.glob('*.xpi'), edge_id='b' * 32)
        manifest = json.loads((self.dist / 'extensions.json').read_bytes())
        self.assertIsNone(manifest['firefox'])
        self.assertEqual(manifest['edgeStoreId'], 'b' * 32)

    def test_reuse_signed_version(self):
        self.add(self.old, 'firefox', signed=True)
        self.fetch('firefox')
        self.assertIn('reuse=true', self.out.read_text())
        self.assertNotIn('attached=true', self.out.read_text())

    def test_reuse_prior_draft_but_verify_before_reattaching(self):
        self.old['draft'] = True
        self.test_reuse_signed_version()

    def test_rerun_with_signed_draft(self):
        self.add(self.draft, 'firefox', signed=True)
        self.fetch('finalize')
        self.assertIn('attached=true', self.out.read_text())
        prepare(self.dist, 'v1.0.0', None, *self.dist.glob('*.xpi'))
        self.assertEqual(json.loads((self.dist / 'extensions.json').read_bytes())['firefox']['version'], '0.1.0')

    def test_missing_zip_cannot_be_replaced_by_a_local_build(self):
        self.draft['assets'].pop()
        with self.assertRaises(ValueError):
            self.fetch('finalize')
