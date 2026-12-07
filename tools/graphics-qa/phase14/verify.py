"""Verify exact matched camera transforms and decode the comparison images."""
from pathlib import Path
import hashlib
import json
import math
import re

from PIL import Image


root = Path(__file__).resolve().parents[3]
doc = root / 'docs/graphics/phase14'


def read(file):
    return json.loads(file.read_text())


def decode(file, size):
    with Image.open(file) as im:
        im.load()
        if im.size != tuple(size):
            raise ValueError(f'{file} has size {im.size}, expected {size}')
    return hashlib.sha256(file.read_bytes()).hexdigest()


release = read(doc / 'phase14-High.json')
baseline = read(doc / 'phase13-High.json')
motion = read(doc / 'motion.json')
for report in (release, baseline, motion):
    assert not report['errors'] and not report['failed']
html = (doc / 'comparison.html').read_text()
data = json.loads(re.search(r'/\* REVIEW DATA \*/ (.*?) /\* END REVIEW DATA \*/', html).group(1))
cameras = data['cameras']
assert {camera['id'] for camera in cameras} == release['views'].keys()
assert {clip['id'] for clip in motion['clips']} <= {clip['id'] for clip in data['clips']}
for clip in data['clips']:
    assert (doc / 'captures' / (clip['id']+'.mp4')).is_file()
checked = []
for camera in cameras:
    site = camera['id']
    new = release['views'][site]
    old = baseline['views'][site]
    old_sun = old.get('sunElevation', old.get('tod'))
    assert old['camera'] == new['camera'] and abs(old_sun - new['sunElevation']) < 1e-3, site
    assert old['buffer'] == new['buffer'] == [1366, 768], site
    before = doc / 'captures' / (site+'-phase13.jpg')
    after = doc / 'captures' / (site+'-phase14.jpg')
    checked.append({
        'site': site,
        'reference': 'verified phase13 replay',
        'camera': new['camera'],
        'time': camera.get('time','noon'),
        'buffer': new['buffer'],
        'actorShiftMetres': math.dist(old.get('actor', old.get('player')),new['actor']),
        'sha256': [decode(before,old['buffer']),decode(after,new['buffer'])],
    })
assert len(checked) >= 48
(doc / 'matched-cameras.json').write_text(json.dumps(checked,indent=2)+'\n')
print(f'{len(checked)} matched cameras, {len(checked)*2} decoded images')
