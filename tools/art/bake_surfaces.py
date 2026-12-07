"""Bake Poly Haven CC0 scans into the game's channel-packed material library (Pillow, numpy)."""
import argparse
import hashlib
import json
from pathlib import Path
from urllib.request import Request, urlopen

import numpy as np
from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[2]
DEST = ROOT / 'public/graphics/scans'
SETS = {'asphalt_02': 0, 'plastered_wall_02': 1, 'worn_concrete_floor': 2,
        'brown_mud_dry': 8, 'precast_stone_paving': 14, 'gravel_floor_02': 15}
HEADERS = {'User-Agent': 'GTA-Ahmedabad-asset-baker/1.1'}

def fetch(url):
    with urlopen(Request(url, headers=HEADERS), timeout=35) as response:
        return response.read()

def source(cache, name, entry):
    dest = cache / entry['url'].split('/')[-1]
    if not dest.exists() or hashlib.md5(dest.read_bytes()).hexdigest() != entry['md5']:
        data = fetch(entry['url'])
        if hashlib.md5(data).hexdigest() != entry['md5']:
            raise ValueError(f'Unexpected source digest for {name}')
        dest.write_bytes(data)
    return dest

def gutter(tile, size):
    pad = size // 16
    pixels = np.asarray(tile.resize((size-2*pad, size-2*pad), Image.Resampling.LANCZOS))
    return Image.fromarray(np.pad(pixels, ((pad,pad),(pad,pad),(0,0)), mode='wrap'))

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--cache', type=Path, required=True)
    cache = parser.parse_args().cache
    cache.mkdir(parents=True, exist_ok=True)
    DEST.mkdir(parents=True, exist_ok=True)
    original = Image.open(ROOT / 'public/graphics/urban-surfaces.png').convert('RGBA')
    packed = {}
    for name,index in SETS.items():
        meta = json.loads(fetch('https://api.polyhaven.com/files/'+name))
        maps = [Image.open(source(cache,name,meta[k]['1k']['jpg'])).convert('RGB') for k in ('Diffuse','Rough','nor_gl')]
        lum = np.asarray(ImageOps.grayscale(maps[0]),dtype=float)
        # Center reflectance variation on the calibrated architectural pigment.
        detail = Image.fromarray(np.clip(124+(lum-lum.mean())*min(2.5,36/max(10,lum.std())),24,226).astype('uint8'))
        packed[index] = Image.merge('RGBA',(detail, maps[1].getchannel('R'), maps[2].getchannel('R'), maps[2].getchannel('G')))
    for size,label in [(256,'high'),(512,'ultra')]:
        atlas=original.resize((4*size,4*size),Image.Resampling.BILINEAR)
        for index,tile in packed.items():
            atlas.paste(gutter(tile,size),(index%4*size,index//4*size))
        # All four channels are independent data. Lossless WebP preserves normal XY.
        atlas.save(DEST/f'city-{label}.webp',lossless=True,method=5,exact=True)
    sky='kloofendal_38d_partly_cloudy_puresky'
    meta=json.loads(fetch('https://api.polyhaven.com/files/'+sky))
    hdr=source(cache,sky,meta['hdri']['1k']['hdr'])
    # Store the actual angular radiance at two sizes. RGBE to linear RGB, resized
    # in radiance space, then compressed to a portable RGBE8 equirectangular map.
    import struct
    with hdr.open('rb') as f:
        while f.readline().strip(): pass
        dims=f.readline().split()
        h,w=int(dims[1]),int(dims[3]); img=np.empty((h,w,4),np.uint8)
        for y in range(h):
            a,b,ww=struct.unpack('>BBH', f.read(4))
            if (a,b,ww)!=(2,2,w): raise ValueError('Unsupported Radiance encoding')
            for k in range(4):
                x=0
                while x<w:
                    count=f.read(1)[0]
                    if count>128:
                        n=count-128; img[y,x:x+n,k]=f.read(1)[0]
                    else:
                        n=count; img[y,x:x+n,k]=np.frombuffer(f.read(n),'u1')
                    x+=n
    rgb=img[:,:,:3].astype(np.float32)*np.exp2(img[:,:,3].astype(np.float32)-136)[:,:,None]
    # Remove the captured solar disc; the game supplies the geographically oriented sun.
    lum=rgb @ np.array([.2126,.7152,.0722],np.float32)
    rgb*=np.minimum(1., np.quantile(lum[:h//2],.99)/np.maximum(lum,.0001))[:,:,None]
    np.clip(rgb,0,100000,out=rgb)
    # The scene samples this map as linear radiance with exposure applied in its shaders.
    # Display-referred dome and water share one WebP. The lighting probe stays linear.
    for width in (512,1024):
        bands=[np.asarray(Image.fromarray(rgb[:,:,k]).resize((width,width//2),Image.Resampling.BOX)) for k in range(3)]
        low=np.stack(bands,axis=-1)
        display=low*2.1/(1.+low*1.25)
        srgb=np.where(display<=.00313,12.92*display,1.055*np.power(display,1/2.4)-.055)
        Image.fromarray(np.clip(srgb*255,0,255).astype('u1')).save(DEST/f'sky-{width}.webp',quality=89)
    w=128
    probe=np.stack([np.asarray(Image.fromarray(rgb[:,:,k]).resize((w,w//2),Image.Resampling.BOX)) for k in range(3)],axis=-1)
    power=np.floor(np.log2(np.maximum(probe.max(axis=2),1e-18)))+1
    mantissa=np.clip(np.round(probe*np.exp2(-power)[:,:,None]*255),0,255).astype('u1')
    (DEST/'daylight.rgbe').write_bytes(np.dstack([mantissa,(power+128).astype('u1')]).tobytes())
    print('Baked surfaces and measured daylight radiance from', hdr.name, 'sky median', np.median(lum[:h//2]))
if __name__=='__main__':
    main()
