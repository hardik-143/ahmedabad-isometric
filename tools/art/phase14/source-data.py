"""Verify the precise MakeHuman input bundle used for the player build."""
import argparse
import hashlib
import urllib.request
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument('directory', type=Path)
parser.add_argument('--pack', type=Path, required=True)
parser.add_argument('--female', action='store_true')
args = parser.parse_args()
args.directory.mkdir(parents=True, exist_ok=True)
url = 'https://raw.githubusercontent.com/makehumancommunity/makehuman/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/makehuman/data/'
entries = {
    'base.obj': '3dobjs/base.obj',
    'male.target': 'targets/macrodetails/asian-male-young.target',
    'male-old.target': 'targets/macrodetails/asian-male-old.target',
    'eye-left-closure.target': 'targets/expression/units/asian/eye-left-closure.target',
    'eye-right-closure.target': 'targets/expression/units/asian/eye-right-closure.target',
    'default_weights.mhw': 'rigs/default_weights.mhw',
}
digests = {
    'base.obj': '8e761e6624b8f54536409135d1636da63b32486a90d4897f84e121d144f6fb4c',
    'male.target': 'ed2e8c191cb6b87b4a2d97c80486acb2604fa549316c7aa2a738a5d5a14334dc',
    'male-old.target': '36dc5a3a135ded33885e814806b0e3668ca5bf44bddcebdee48ae75ae68bc3d3',
    'default_weights.mhw': '0f3641d651ae3d00ad6b4ccee43142edb109d3bd909d27d9e4139ef1beed8625',
    'eye-left-closure.target': '96d43015f95af63d1d5d64c2d234ac29571d7b05a21e900cf5ee15a246337ebf',
    'eye-right-closure.target': '772a8a1c62dac36fa2ed6b0808d167bda298ec1ece956af0561e7324a0c91a6b',
}
if args.female:
    entries['female.target'] = 'targets/macrodetails/asian-female-young.target'
    digests['female.target'] = '095fe79694fa19e1fe98d93009ec116199bd524e081c640351a10eccf2cca1eb'
expected_pack = 'b542127a8e25547c7c29c19f2d1d2adb9a664c80396ecd694095dbc8028a0107'
if hashlib.file_digest(args.pack.open('rb'), 'sha256').hexdigest() != expected_pack:
    raise ValueError('Unexpected CC0 system pack digest')
for name, suffix in entries.items():
    dest = args.directory/name
    if not dest.exists():
        with urllib.request.urlopen(url + suffix, timeout=90) as res:
            dest.write_bytes(res.read())
    digest = hashlib.sha256(dest.read_bytes()).hexdigest()
    if digest != digests[name]:
        raise ValueError(f'Unexpected input digest: {name}')
    print(name, digest)
