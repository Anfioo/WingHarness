"""Fetch the release's actual extension packages, including assets on drafts."""

import json
import os
import re
import subprocess
import sys
from pathlib import Path
from zipfile import ZipFile

DIST = Path(__file__).resolve().parent / 'dist'


def select(assets, browser):
    pattern = rf'wingharness-{browser}-(\d+(?:\.\d+){{0,3}})\.zip'
    matches = [a for a in assets if re.fullmatch(pattern, a['name'])]
    if len(matches) != 1:
        raise ValueError(f'Expected exactly one {browser} ZIP')
    return matches[0]


def fetch(repo, asset, target):
    if asset['state'] != 'uploaded' or not 0 < asset['size'] <= 16 * 1024 * 1024:
        raise ValueError('Invalid extension asset')
    data = subprocess.check_output(['gh', 'api', '-H', 'Accept: application/octet-stream',
                                    f"{repo}/releases/assets/{int(asset['id'])}"])
    if len(data) != asset['size']:
        raise ValueError('Incomplete extension asset')
    target.write_bytes(data)


def main(mode):
    tag = os.environ['TAG']
    if not re.fullmatch(r'v[0-9][0-9A-Za-z.+-]*', tag):
        raise ValueError('Invalid release tag')
    repo = 'repos/' + os.environ['GITHUB_REPOSITORY']
    pages = json.loads(subprocess.check_output(['gh', 'api', '--paginate', '--slurp',
                                                f'{repo}/releases?per_page=100']))
    releases = [r for page in pages for r in page]
    release = next(r for r in releases if r['tag_name'] == tag)
    if mode != 'edge' and not release['draft']:
        raise ValueError('Only draft releases may be modified')
    DIST.mkdir(parents=True, exist_ok=True)
    for browser in (['chrome', 'edge', 'firefox'] if mode == 'finalize' else [mode]):
        asset = select(release['assets'], browser)
        path = DIST / asset['name']
        fetch(repo, asset, path)
        with ZipFile(path) as archive:
            manifest = archive.read('manifest.json')
            version = json.loads(manifest)['version']
            if path.name != f'wingharness-{browser}-{version}.zip':
                raise ValueError('Package version mismatch')
            if browser != 'edge':
                folder = DIST / browser
                folder.mkdir(exist_ok=True)
                (folder / 'manifest.json').write_bytes(manifest)
            if mode == 'firefox':
                if sum(i.file_size for i in archive.infolist()) > 32 * 1024 * 1024:
                    raise ValueError('Oversized Firefox package')
                archive.extractall(folder)
    if mode == 'edge':
        return
    xpi = path.with_suffix('.xpi')
    sources = [release]
    if mode == 'firefox':
        # A previous desktop release may still be a draft even after AMO signed it.
        sources += [r for r in releases if r != release and not r['draft']]
        sources += [r for r in releases if r != release and r['draft']]
    with open(os.environ['GITHUB_OUTPUT'], 'a', encoding='utf-8') as out:
        print(f'name={xpi.name}', file=out)
        for source in sources:
            candidate = next((a for a in source['assets'] if a['name'] == xpi.name and a['state'] == 'uploaded'), None)
            if candidate:
                fetch(repo, candidate, xpi)
                print(f"Reusing {xpi.name} from {source['tag_name']} pending payload verification")
                print('reuse=true', file=out)
                if source == release:
                    print('attached=true', file=out)
                return


if __name__ == '__main__':
    main(sys.argv[1])
