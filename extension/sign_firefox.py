"""Handle only AMO's exact duplicate-version response as a nonfatal no-op."""

import json
import os
import shutil
import subprocess
from pathlib import Path


def already_exists(output, version):
    _, separator, response = output.partition('WebExtError: Submission failed (2): Conflict')
    if not separator:
        return False
    try:
        error, _ = json.JSONDecoder().raw_decode(response.lstrip())
    except ValueError:
        return False
    return error == {'version': [f'Version {version} already exists.']}


def main():
    temp = Path(os.environ['RUNNER_TEMP'])
    source = Path('extension/dist/firefox')
    version = json.loads((source / 'manifest.json').read_bytes())['version']
    signed = temp / 'signed'
    result = subprocess.run([
        temp / 'signing/node_modules/.bin/web-ext', 'sign', '--channel=unlisted',
        f'--source-dir={source}', f'--artifacts-dir={signed}',
    ], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    if result.returncode and already_exists(result.stdout, version):
        message = (f'Firefox {version} already exists on AMO. No matching XPI was found. '
                   f'Attach {os.environ["XPI"]} to the draft and rerun signing.')
        print(f'::warning::{message}')
        with open(os.environ['GITHUB_STEP_SUMMARY'], 'a', encoding='utf-8') as summary:
            print(message, file=summary)
        return
    print(result.stdout, end='')
    result.check_returncode()
    package, = signed.glob('*.xpi')
    shutil.copyfile(package, source.parent / os.environ['XPI'])
    with open(os.environ['GITHUB_OUTPUT'], 'a', encoding='utf-8') as out:
        print('signed=true', file=out)


if __name__ == '__main__':
    main()
