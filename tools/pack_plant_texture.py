"""Pack GPU-native variants of the original planting atlas. Requires Pillow and basisu 1.16+."""
import argparse
import gzip
import subprocess
import tempfile
from pathlib import Path

from PIL import Image

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--basisu', default='basisu', help='path to the Basis Universal encoder')
args = parser.parse_args()
directory = Path(__file__).resolve().parents[1] / 'public/graphics'
with tempfile.TemporaryDirectory() as temp:
    work = Path(temp)
    with Image.open(directory / 'planting.webp') as source:
        source.transpose(Image.Transpose.FLIP_TOP_BOTTOM).save(work / 'planting.png')
    subprocess.run([args.basisu, '-ktx2', '-mipmap', '-q', '210', '-file', 'planting.png'], cwd=work, check=True)
    subprocess.run([args.basisu, '-unpack', '-ktx_only', 'planting.ktx2'], cwd=work, check=True)
    for output, codec in [('ETC2_RGBA', 'etc2'), ('BC3_RGBA', 'bc3')]:
        raw = (work / f'planting_transcoded_{output}_0000.ktx').read_bytes()
        (directory / f'planting-{codec}.ktx.gz').write_bytes(gzip.compress(raw, 9, mtime=0))
