"""Prepare release metadata from the packaged ZIPs and an optional Mozilla XPI."""

import hashlib
import json
import os
import re
import sys
from pathlib import Path
from zipfile import ZipFile


DIST = Path(__file__).resolve().parent / "dist"


def package(dist, browser):
    version = json.loads((dist / browser / "manifest.json").read_bytes())["version"]
    if not re.fullmatch(r"\d+(?:\.\d+){0,3}", version):
        raise ValueError(f"Invalid {browser} extension version")
    return version, dist / f"wingharness-{browser}-{version}.zip"


def asset(version, path):
    return {
        "version": version,
        "filename": path.name,
        "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
    }


def check_xpi(source, candidate):
    # Trust only web-ext's signing output or an existing repository release.
    # Check packaging and payload here; Firefox verifies Mozilla's signature.
    with ZipFile(source) as original, ZipFile(candidate) as signed:
        names = signed.namelist()
        for name in ["META-INF/mozilla.rsa", "META-INF/mozilla.sf", "META-INF/manifest.mf"]:
            if name not in names or not signed.getinfo(name).file_size:
                raise ValueError("Missing Mozilla signature files")
        payload = {n for n in names if not n.startswith("META-INF/") and not n.endswith("/")}
        if len(names) != len(set(names)) or payload != set(original.namelist()):
            raise ValueError("Firefox payload changed; bump the Firefox extension version")
        for name in payload:
            if name == "manifest.json":
                # Mozilla reserializes the manifest. Ignore whitespace and key order only.
                if signed.getinfo(name).file_size > 65536:
                    raise ValueError("Oversized signed manifest")
                if canonical_manifest(signed.read(name)) == canonical_manifest(original.read(name)):
                    continue
            elif (signed.getinfo(name).file_size == original.getinfo(name).file_size
                  and signed.read(name) == original.read(name)):
                continue
            raise ValueError(f"Firefox payload changed: {name}; bump the Firefox extension version")


def canonical_manifest(data):
    def unique(pairs):
        obj = dict(pairs)
        if len(obj) != len(pairs):
            raise ValueError("Duplicate manifest key")
        return obj

    return json.dumps(json.loads(data, object_pairs_hook=unique), sort_keys=True, allow_nan=False)


def prepare(dist, tag, store_id, candidate=None, *, edge_id=None):
    if not re.fullmatch(r"v[0-9][0-9A-Za-z.+-]*", tag):
        raise ValueError("Invalid release tag")
    if store_id and not re.fullmatch(r"[a-p]{32}", store_id):
        raise ValueError("Invalid CHROME_WEB_STORE_ID")
    if edge_id and not re.fullmatch(r"[a-p]{32}", edge_id):
        raise ValueError("Invalid EDGE_ADDONS_ID")
    chrome = asset(*package(dist, "chrome"))
    edge = asset(chrome["version"], dist / f"wingharness-edge-{chrome['version']}.zip")
    if edge["sha256"] != chrome["sha256"]:
        raise ValueError("Edge package must match the Chromium build")
    version, source = package(dist, "firefox")
    if not source.is_file():
        raise FileNotFoundError(source)
    firefox = None
    if candidate:
        check_xpi(source, candidate)
        xpi = source.with_suffix(".xpi")
        if candidate != xpi:
            xpi.write_bytes(candidate.read_bytes())
        firefox = asset(version, xpi)
    manifest = {"release": tag, "storeId": store_id or None, "edgeStoreId": edge_id or None, "chrome": chrome, "edge": edge,
                "firefoxZip": asset(version, source), "firefox": firefox}
    (dist / "extensions.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    if sys.argv[1:] == ["--verify-xpi"]:
        source = package(DIST, "firefox")[1]
        check_xpi(source, source.with_suffix(".xpi"))
    else:
        candidates = [Path(arg) for arg in sys.argv[1:]]
        if len(candidates) > 1:
            raise ValueError("Expected at most one signed XPI")
        prepare(DIST, os.environ["TAG"], os.getenv("CHROME_WEB_STORE_ID"), *candidates,
                edge_id=os.getenv("EDGE_ADDONS_ID"))
