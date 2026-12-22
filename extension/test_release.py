import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

from release import prepare


class ExtensionReleaseTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dist = Path(tmp.name)
        self.manifest = self.dist / "extensions.json"
        for browser, version in [("chrome", "1.0"), ("firefox", "2.0")]:
            source = self.dist / browser / "manifest.json"
            source.parent.mkdir()
            source.write_text(json.dumps({"version": version}))
            with ZipFile(self.dist / f"wingharness-{browser}-{version}.zip", "w") as archive:
                archive.write(source, "manifest.json")
        self.edge = self.dist / "wingharness-edge-1.0.zip"
        self.edge.write_bytes((self.dist / "wingharness-chrome-1.0.zip").read_bytes())
        self.firefox = self.dist / "wingharness-firefox-2.0.zip"
        self.candidate = self.dist / "candidate.xpi"
        self.candidate.write_bytes(self.firefox.read_bytes())

    def add_signature_markers(self):
        with ZipFile(self.candidate, "a") as archive:
            for entry in ("mozilla.rsa", "mozilla.sf", "manifest.mf"):
                archive.writestr("META-INF/" + entry, "test fixture")

    def test_unsigned_ignores_stale_xpi(self):
        self.firefox.with_suffix(".xpi").write_bytes(b"stale")
        prepare(self.dist, "v0.0.48", "")
        chrome = self.dist / "wingharness-chrome-1.0.zip"
        self.assertEqual(json.loads(self.manifest.read_bytes()), {
            "release": "v0.0.48", "storeId": None, "edgeStoreId": None, "firefox": None,
            "edge": {"version": "1.0", "filename": self.edge.name,
                     "sha256": hashlib.sha256(chrome.read_bytes()).hexdigest()},
            "firefoxZip": {"version": "2.0", "filename": self.firefox.name,
                           "sha256": hashlib.sha256(self.firefox.read_bytes()).hexdigest()},
            "chrome": {"version": "1.0", "filename": chrome.name,
                       "sha256": hashlib.sha256(chrome.read_bytes()).hexdigest()},
        })

    def test_mismatched_edge_zip(self):
        self.edge.write_bytes(b"wrong package")
        with self.assertRaises(ValueError):
            prepare(self.dist, "v0.0.48", None)

    def test_signed_package_keeps_zip(self):
        self.add_signature_markers()
        original = self.firefox.read_bytes()
        prepare(self.dist, "v0.0.48", "a" * 32, self.candidate)
        manifest = json.loads(self.manifest.read_bytes())
        self.assertEqual(manifest["storeId"], "a" * 32)
        self.assertEqual(manifest["firefox"], {
            "version": "2.0", "filename": "wingharness-firefox-2.0.xpi",
            "sha256": hashlib.sha256(self.candidate.read_bytes()).hexdigest(),
        })
        self.assertEqual(self.firefox.read_bytes(), original)
        self.assertEqual(self.firefox.with_suffix(".xpi").read_bytes(), self.candidate.read_bytes())

    def test_rejects_renamed_zip(self):
        with self.assertRaisesRegex(ValueError, "signature"):
            prepare(self.dist, "v1", None, self.candidate)

    def test_signed_manifest_formatting_only(self):
        with ZipFile(self.candidate, "w") as archive:
            archive.writestr("manifest.json", '{"version":"2.0"}')
        self.add_signature_markers()
        prepare(self.dist, "v1", None, self.candidate)

    def test_rejects_changed_or_ambiguous_manifest(self):
        for data in ['{"version":"2.0","permissions":["tabs"]}',
                     '{"version":"1.0","version":"2.0"}']:
            with ZipFile(self.candidate, "w") as archive:
                archive.writestr("manifest.json", data)
            self.add_signature_markers()
            with self.assertRaises(ValueError):
                prepare(self.dist, "v1", None, self.candidate)

    def test_rejects_changed_payload(self):
        self.add_signature_markers()
        with ZipFile(self.firefox, "a") as archive:
            archive.writestr("changed.js", "test")
        with self.assertRaisesRegex(ValueError, "bump"):
            prepare(self.dist, "v1", None, self.candidate)

    def test_edge_without_chrome(self):
        prepare(self.dist, "v0.0.48", None, edge_id="b" * 32)
        manifest = json.loads(self.manifest.read_bytes())
        self.assertEqual(manifest["edgeStoreId"], "b" * 32)
        self.assertIsNone(manifest["storeId"])
        with self.assertRaises(ValueError):
            prepare(self.dist, "v0.0.48", None, edge_id="invalid")

    def test_rejects_invalid_store_id(self):
        with self.assertRaisesRegex(ValueError, "CHROME_WEB_STORE_ID"):
            prepare(self.dist, "v1", "https://example.com")
