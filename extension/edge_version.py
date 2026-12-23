"""Compare Edge package contents with confirmed submissions, not desktop tags."""

import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from zipfile import ZipFile

# First manual Partner Center submission, before the automated ledger existed.
INITIAL = {
    '4aed80f7-458d-46cb-9002-98816a7e017e':
        ('0.1.1', '9e6f18f2599d97f2542af1de4801aaa6a199105e235c4ed014b026b296373379'),
}


def version_key(version):
    if not re.fullmatch(r'[0-9]+(?:\.[0-9]+){0,3}', version):
        raise ValueError('Invalid Edge version')
    parts = tuple(map(int, version.split('.')))
    if max(parts) > 65535 or not any(parts):
        raise ValueError('Invalid Edge version')
    return parts + (0,) * (4 - len(parts))


def package(path):
    with ZipFile(path) as archive:
        names = archive.namelist()
        if len(names) != len(set(names)) or sum(i.file_size for i in archive.infolist()) > 32 * 1024 * 1024:
            raise ValueError('Invalid Edge ZIP')
        version = json.loads(archive.read('manifest.json'))['version']
        version_key(version)
        if path.name != f'wingharness-edge-{version}.zip':
            raise ValueError('Edge package version mismatch')
        files = sorted((name, hashlib.sha256(archive.read(name)).hexdigest()) for name in names)
    digest = hashlib.sha256(json.dumps(files, separators=(',', ':')).encode()).hexdigest()
    return version, digest


def decision(current, history):
    version, digest = current
    key = version_key(version)
    for previous, fingerprint in history:
        if version_key(previous) == key and digest != fingerprint:
            raise ValueError('Edge contents changed without a version bump; update extension/manifest.json')
    if any(version_key(previous) >= key for previous, _ in history):
        return 'skip'
    return 'submit'


def main(path):
    product = os.environ['EDGE_PRODUCT_ID'].lower()
    if not re.fullmatch(r'[a-z0-9-]+', product):
        raise ValueError('Invalid Edge product ID')
    current = package(path)
    prefix = f'edge-submitted/{product}/'
    refs = subprocess.check_output([
        'gh', 'api', '--paginate', f'repos/{os.environ["GITHUB_REPOSITORY"]}/git/matching-refs/tags/{prefix}',
        '--jq', '.[].ref',
    ], text=True)
    history = [INITIAL[product]] if product in INITIAL else []
    for line in refs.splitlines():
        version, fingerprint = line.removeprefix('refs/tags/' + prefix).split('/')
        history.append((version, fingerprint))
    action = decision(current, history)
    with open(os.environ['GITHUB_OUTPUT'], 'a', encoding='utf-8') as output:
        print(f'action={action}', file=output)
        print(f'marker={prefix}{current[0]}/{current[1]}', file=output)
    if action == 'skip':
        message = f'Edge {current[0]} skipped: this version or a newer one was already submitted.'
        print(message)
        with open(os.environ['GITHUB_STEP_SUMMARY'], 'a', encoding='utf-8') as summary:
            print(message, file=summary)


if __name__ == '__main__':
    path, = sys.argv[1:]
    main(Path(path))
