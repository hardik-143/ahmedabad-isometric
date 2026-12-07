"""Collect and verify the CC0 inputs for face-surfaces.py. Use any existing copy of the system pack."""
import argparse
import hashlib
import shutil
import urllib.request
import zipfile
from pathlib import Path

commit = 'a8bc2d54ff0ac92e78ff71431b1023eda42bf482'
raw = f'https://raw.githubusercontent.com/makehumancommunity/makehuman/{commit}/makehuman/data/'
pack = 'https://files.makehumancommunity.org/asset_packs/makehuman_system_assets/makehuman_system_assets_cc0.zip'
inputs = [
    ('base.obj', raw+'3dobjs/base.obj', '8e761e6624b8f54536409135d1636da63b32486a90d4897f84e121d144f6fb4c'),
    ('adult.target', raw+'targets/macrodetails/asian-male-young.target', 'ed2e8c191cb6b87b4a2d97c80486acb2604fa549316c7aa2a738a5d5a14334dc'),
    ('low-poly.obj', 'eyes/low-poly/low-poly.obj', '783fe1e6331162c876520b4c2bed7a8ca06354ca15497e8ebd68bb1b59f4d3de'),
    ('brown_eye.png', 'eyes/materials/brown_eye.png', '4659691c7295ad6206c78b003e5fd0e5f91dcd53032fa914a229bb48cabe424b'),
    ('short04.obj', 'hair/short04/short04.obj', '676964a133ee35ffcea1195382bf75542da7a298931e4001bc7b0d7b707225de'),
    ('short04_diffuse.png', 'hair/short04/short04_diffuse.png', '0bef7fc0e403db5a40fabb2111ebfa6f7e8158e204c6e56b8da98e9ef527846e'),
    ('young_lightskinned_male_diffuse3.png', 'skins/young_asian_male/young_lightskinned_male_diffuse3.png',
     'f50016a5507fc687dc8df06599c8ea48de950cd185de33a71cafc1319ddab4d5'),
]

def download(url, out):
    partial = out.with_suffix(out.suffix+'.part')
    with urllib.request.urlopen(url, timeout=120) as response, partial.open('wb') as file:
        shutil.copyfileobj(response, file)
    partial.replace(out)

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('directory', type=Path)
parser.add_argument('--pack', type=Path)
args = parser.parse_args()
args.directory.mkdir(exist_ok=True, parents=True)
archive = args.pack or args.directory/'makehuman_system_assets_cc0.zip'
for name, origin, digest in inputs:
    dest = args.directory/name
    if not dest.exists():
        if origin.startswith('https://'):
            download(origin, dest)
        else:
            if not archive.exists():
                download(pack, archive)
            with zipfile.ZipFile(archive) as z:
                dest.write_bytes(z.read(origin))
    if hashlib.sha256(dest.read_bytes()).hexdigest() != digest:
        raise ValueError(f'Unexpected source content: {dest}')
    print(name, digest)
