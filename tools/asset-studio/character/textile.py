"""Paint an original indigo and madder pin-dot print on the fitted blouse UV islands."""
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter


def island_mask(size, coords, faces):
    mask = Image.new('L', size, 0)
    brush = ImageDraw.Draw(mask)
    width, height = size
    for face in faces:
        brush.polygon([(u*width, (1-v)*height) for _, t in face for u,v in [coords[t]]], fill=255)
    return np.asarray(mask.filter(ImageFilter.MaxFilter(9)),dtype=float)/255


def print_map(size):
    width, height = size
    row, col = np.indices((height,width))
    x = col * 41 / width
    y = row * 44 / height
    u = (x + (y.astype(int)%2)*.5) % 1 - .5
    v = y % 1 - .5
    dot = abs(u)/.11 + abs(v)/.16 < 1
    petal = (
        ((abs(u)-.19)**2/.046**2+(abs(v)-.17)**2/.069**2 < 1)
        | ((abs(u)-.18)**2/.067**2+v**2/.032**2 < 1)
    )
    weave = 1 + .012*np.sin(col*np.pi*.66) - .009*np.sin(row*np.pi*.50)
    fiber = np.random.default_rng(14).normal(1,.016,(height,width)) * weave
    base = np.broadcast_to((51.,73.,88.), (*fiber.shape,3)).copy()
    base[dot] = (204,184,149)
    base[petal] = (141,99,85)
    return base * fiber[:,:,None], weave


def rework(base_file, normal_file, uv, shirt):
    with Image.open(base_file) as original:
        base = original.convert('RGB')
    opacity = island_mask(base.size,uv,shirt)[:,:,None]
    paint, _ = print_map(base.size)
    source = np.asarray(base,dtype=float)
    # Relief follows diffuse shading from the authored fabric. The source tee
    # insignia has non-blue colors, which use the surrounding fabric luminance.
    blue = source[:,:,2] > source[:,:,0]*1.26
    brightness = np.clip(np.where(blue,source[:,:,1]/96,1),.68,1.18)
    result = source * (1-opacity) + paint * brightness[:,:,None] * opacity
    Image.fromarray(np.uint8(np.clip(result,0,255))).save(base_file,quality=92,optimize=True)

    with Image.open(normal_file) as original:
        normal = original.convert('RGB')
    opacity = island_mask(normal.size,uv,shirt)
    _, weave = print_map(normal.size)
    pixels = np.array(normal,dtype=float)
    dy, dx = np.gradient(weave)
    pixels[:,:,0] += 85 * dx * opacity
    pixels[:,:,1] += 85 * dy * opacity
    Path(normal_file).parent.mkdir(parents=True,exist_ok=True)
    Image.fromarray(np.uint8(np.clip(pixels,0,255))).save(normal_file,optimize=True)
