"""Bake the original, tileable urban surface atlas using only the Python standard library.
R = neutral albedo detail, G = roughness, B/A = tangent-space normal x/y.
Each 128 px tile wraps inside an 8 px gutter. Run from any directory.
"""
import math
import random
import struct
import zlib
from pathlib import Path

SIZE = 128
GUTTER = 8
INNER = SIZE - 2 * GUTTER
TAU = math.tau
SURFACES = ("asphalt", "plaster", "concrete", "sandstone", "brick", "marble", "tile", "teak",
            "soil", "grass", "painted metal", "rusted metal", "rubber", "fabric", "glass", "vehicle paint")


def noise_field(side, rng):
    a = [rng.random() - .5 for _ in range(side * side)]

    def sample(u, v):
        x, y = u * side, v * side
        i, j = math.floor(x), math.floor(y)
        fx, fy = x - i, y - j
        fx *= fx * (3 - 2 * fx)
        fy *= fy * (3 - 2 * fy)
        left, right = i % side, (i + 1) % side
        top, bot = j % side * side, (j + 1) % side * side
        return ((1 - fx) * a[top + left] + fx * a[top + right]) * (1 - fy) + ((1 - fx) * a[bot + left] + fx * a[bot + right]) * fy

    return sample


def make_tile(name, seed):
    rng = random.Random(seed)
    cloud, medium, grains = [noise_field(n, rng) for n in (4, 12, 42)]
    height, value, rough = [], [], []
    for y in range(INNER):
        for x in range(INNER):
            u, v = x / INNER, y / INNER
            low, mid, fine = cloud(u, v), medium(u, v), grains(u, v)
            grain = rng.uniform(-.5, .5)
            v0, h, r = .5, 0., .87
            if name == "asphalt":
                chip = max(0, fine + grain * .32 - .12)
                v0 += .13 * low + .17 * mid + .24 * grain + .9 * chip - .25 * max(0, -fine - .2)
                h, r = .15 * fine + .17 * chip + .025 * grain, .84 + .12 * grain - .14 * chip
            elif name == "plaster":
                trowel = medium(u * 2, v + .16 * low)
                v0 += .11 * low + .17 * trowel + .11 * fine + .06 * grain
                h, r = .11 * trowel + .05 * grain, .87 + .09 * grain
            elif name == "concrete":
                pores = max(0, fine + .3 * mid - .21)
                v0 += .20 * low + .12 * mid + .09 * grain - .65 * pores
                h, r = .06 * mid - .21 * pores, .83 + .10 * grain
            elif name == "sandstone":
                bedding = medium(u, v * 4 + .12 * low)
                v0 += .20 * bedding + .1 * low + .13 * grain
                h, r = .11 * bedding + .06 * fine, .82 + .08 * grain
            elif name == "brick":
                row = int(v * 8)
                bx, by = (u * 4 + .5 * row) % 1, (v * 8) % 1
                edge = min(bx, 1 - bx, by * .5, (1 - by) * .5) + .02 * fine
                body = max(0, min(1., (edge - .012) / .026))
                tone = cloud((int(u * 4 + .5 * row) - .5 * row + .4) / 4, (row + .5) / 8)
                v0 += .19 * tone + .12 * grain + (1 - body) * .32
                h, r = .13 * body + .04 * fine, .87 + .06 * grain
            elif name == "marble":
                vein = math.exp(-16 * abs(math.sin(TAU * (u + v + .47 * low + .052 * mid))))
                v0 += .1 * low + .07 * mid - .43 * vein
                h, r = .003 * fine, .31 + .10 * low
            elif name == "tile":
                edge = min((u * 4) % 1, (-u * 4) % 1, (v * 4) % 1, (-v * 4) % 1)
                body = min(1, edge / .047)
                v0 += .12 * mid + .08 * grain - .36 * (1 - body)
                h, r = .07 * body, .55 + .23 * (1 - body)
            elif name == "teak":
                grainline = grains(u * 2 + .13 * low, v / 7) if 0 < v < 1 else 0
                rings = math.sin(TAU * (u * 13 + .9 * medium(u, v) + .3 * low))
                v0 += .10 * low + .20 * grainline + .08 * rings
                h, r = .04 * rings + .03 * fine, .67 + .18 * mid
            elif name in ("soil", "grass"):
                root = max(0, grains(u * 2, v + .09 * mid))
                v0 += .25 * low + .21 * mid + .20 * grain + .18 * root
                h, r = .15 * mid + .11 * grain + .1 * root, .95
            elif name in ("painted metal", "rusted metal"):
                oxide = max(0, mid + .7 * fine) if name.startswith("rust") else 0
                v0 += .09 * low + .07 * grain - .48 * oxide
                h, r = .02 * fine + .10 * oxide, .4 + .6 * oxide
            elif name == "rubber":
                v0 += .09 * low + .12 * grain
                h, r = .04 * grain, .89 + .07 * mid
            elif name == "fabric":
                weave = math.sin(TAU * u * 28) * math.cos(TAU * v * 28)
                v0 += .05 * low + .07 * weave + .06 * grain
                h, r = .035 * weave, .93
            elif name == "glass":
                v0 += .015 * low + .012 * fine
                h, r = .001 * mid, .18 + .06 * cloud(u * 3, v)
            else:
                v0 += .07 * grain + .014 * low
                h, r = .002 * grain, .29 + .03 * mid
            height.append(h)
            value.append(v0)
            rough.append(r)
    out = bytearray(SIZE * SIZE * 4)

    def byte(v):
        return max(0, min(255, round(v * 255)))

    for y in range(SIZE):
        for x in range(SIZE):
            i, j = (x - GUTTER) % INNER, (y - GUTTER) % INNER
            k = j * INNER + i
            dx = (height[j * INNER + (i - 1) % INNER] - height[j * INNER + (i + 1) % INNER]) * 2.5
            dy = (height[((j + 1) % INNER) * INNER + i] - height[((j - 1) % INNER) * INNER + i]) * 2.5
            s = .5 / math.sqrt(dx * dx + dy * dy + 1)
            p = 4 * (y * SIZE + x)
            out[p:p + 4] = bytes(map(byte, (value[k], rough[k], .5 + dx * s, .5 + dy * s)))
    return out


def write_png(path, size, rows):
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))
    header = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) +
                     chunk(b"IDAT", zlib.compress(rows, 9)) + chunk(b"IEND", b""))


if __name__ == "__main__":
    atlas_size = SIZE * 4
    stride = 1 + atlas_size * 4
    rows = bytearray(stride * atlas_size)
    for i, name in enumerate(SURFACES):
        tile = make_tile(name, 151 + 17 * i)
        for y in range(SIZE):
            a = ((i // 4) * SIZE + y) * stride + 1 + (i % 4) * SIZE * 4
            rows[a:a + SIZE * 4] = tile[y * SIZE * 4:(y + 1) * SIZE * 4]
    dest = Path(__file__).resolve().parents[1] / "public" / "graphics" / "urban-surfaces.png"
    write_png(dest, atlas_size, rows)
