"""Turn the web game's export (export.py: world.json/bin, col.json/bin, player.glb, scooter.glb, tex/) into the files the
Godot proof loads at run time:

  data/index.json      materials (with their GLSL hooks), mesh surfaces, objects, multimeshes, lighting, collision layout
  data/m/<n>.bin       one mesh surface: positions f32x3, then optional normal (RGBA8 snorm), colour (RGBA8, sqrt-encoded),
                       uv f32x2, up to two custom attributes (f32 x1..4), indices i32. Offsets are in index.json.
  data/i/<n>.bin       one multimesh: per instance 12 floats (rows of the 3x4 transform) [+ 4 floats colour]
  data/col.bin         collision arrays (walls, decks, posts, boxes, trees, ground heights, water / promenade mask) and an
                       8 m bucket grid for each kind, so the game only tests what is near you
  data/tex/*.png.bin   textures (not .png, so Godot copies them as they are instead of importing them)
  data/player.glb.bin, data/scooter.glb.bin

Everything outside the exported box (plus a margin) is cut away triangle by triangle: road and ground layers are
city-wide meshes and most of them lies outside the riverfront area.

   python3 convert.py <export_dir> <data_dir>
"""
import json, os, re, shutil, sys
import numpy as np

SRC, DST = sys.argv[1], sys.argv[2]
MARGIN = 40.0
W = json.load(open(os.path.join(SRC, 'world.json')))
B = np.memmap(os.path.join(SRC, 'world.bin'), dtype=np.uint8, mode='r')
CX, CZ = W['center']; H = W['half'] + MARGIN
X0, X1, Z0, Z1 = CX - H, CX + H, CZ - H, CZ + H
MATS = {m['id']: m for m in W['materials']}
# a texture used by a second material was exported as its bare id: give it the first one's description
TEXD = {m['map']['id']: m['map'] for m in W['materials'] if isinstance(m.get('map'), dict)}
for m in W['materials']:
    if isinstance(m.get('map'), str):
        m['map'] = TEXD[m['map']]
GEOS = {g['id']: g for g in W['geos']}

for sub in ('m', 'i', 'tex'):
    os.makedirs(os.path.join(DST, sub), exist_ok=True)


def f32(off, n):
    return np.frombuffer(B, np.float32, n, off)


def u32(off, n):
    return np.frombuffer(B, np.uint32, n, off)


def attr(g, name):
    a = g['attrs'].get(name)
    if not a:
        return None
    return f32(a['off'], a['n'] * a['s']).reshape(a['n'], a['s'])


# ---- what each material needs from a mesh: the custom attributes its hooks declare go to CUSTOM2 / CUSTOM3
def mat_attrs(m):
    hk = m.get('hk') or {}
    decl = re.findall(r'attribute\s+(float|vec2|vec3|vec4)\s+(\w+)\s*;', hk.get('vHead') or '')
    decl.sort(key=lambda t: (t[1] in ('aM', 'aId'), t[1]))
    assert len(decl) <= 2, (m['id'], decl)
    return [(n, {'float': 1, 'vec2': 2, 'vec3': 3, 'vec4': 4}[t]) for t, n in decl]


def mat_needs(m):
    hk = m.get('hk') or {}
    flat = bool(hk.get('flatGround'))
    lit = m['type'] != 'MeshBasicMaterial'
    return {'flat': flat, 'nrm': lit and not flat, 'col': bool(m.get('vc')), 'uv': bool(m.get('map')), 'attrs': mat_attrs(m)}


NEEDS = {mid: mat_needs(m) for mid, m in MATS.items()}


class Out:
    def __init__(self):
        self.surfaces = []      # json entries
        self.files = {}         # same triangles, same attributes: one file for both road passes
        self.n = 0
        self.bytes = 0

    def surface(self, g, tri_idx_local, nonindexed, mid, pos3, okey=None):
        """tri_idx_local: (T,3) vertex indices of the triangles kept. Writes the compacted surface, returns its id."""
        need = NEEDS[mid]
        key = (okey, g['id'], tri_idx_local[:1].tobytes(), tri_idx_local[-1:].tobytes(), len(tri_idx_local), json.dumps(need))
        if key in self.files:
            e = dict(self.files[key], mat=mid)
            self.surfaces.append(e)
            return len(self.surfaces) - 1
        used, inv = np.unique(tri_idx_local.reshape(-1), return_inverse=True)
        nv = len(used)
        parts, sec, off = [], {}, 0

        def put(name, arr, extra=None):
            nonlocal off
            b = np.ascontiguousarray(arr).tobytes()
            pad = (-len(b)) % 4
            sec[name] = [off] + ([extra] if extra is not None else [])
            parts.append(b + b'\0' * pad); off += len(b) + pad

        P = pos3[used].astype(np.float32)
        put('pos', P)
        if need['nrm']:
            n = attr(g, 'normal')
            n = n[used] if n is not None and n.shape[1] == 3 else np.tile([0, 1, 0], (nv, 1))
            q = np.clip(np.round(n * 127), -127, 127).astype(np.int8)
            put('nrm', np.concatenate([q, np.zeros((nv, 1), np.int8)], 1))
        if need['col']:
            c = attr(g, 'color')
            c = c[used, :3] if c is not None else np.ones((nv, 3), np.float32)
            q = np.clip(np.round(np.sqrt(np.clip(c, 0, 1)) * 255), 0, 255).astype(np.uint8)
            put('col', np.concatenate([q, np.full((nv, 1), 255, np.uint8)], 1))
        if need['uv']:
            u = attr(g, 'uv')
            put('uv', u[used].astype(np.float32) if u is not None else np.zeros((nv, 2), np.float32))
        for slot, (name, comps) in zip(('c2', 'c3'), need['attrs']):
            a = attr(g, name)
            v = np.zeros((nv, comps), np.float32)
            if comps == 4:
                v[:, 3] = 1.0
            if a is not None:
                k = min(comps, a.shape[1]); v[:, :k] = a[used, :k]
            put(slot, v, comps)
        idx = inv.astype(np.int32).reshape(-1, 3)[:, [0, 2, 1]].reshape(-1)   # three.js: counter-clockwise front faces; Godot: clockwise
        put('idx', idx)
        sid = len(self.surfaces)
        fn = 'm/%d.bin' % sid
        with open(os.path.join(DST, fn), 'wb') as fh:
            for p in parts:
                fh.write(p)
        self.bytes += off
        lo, hi = P.min(0), P.max(0)
        e = {'f': fn, 'nv': int(nv), 'ni': int(len(idx)), 's': sec, 'mat': mid,
             'aabb': [float(x) for x in lo] + [float(x) for x in (hi - lo)]}
        self.surfaces.append(e); self.files[key] = e
        return sid


OUT = Out()
objects, multis = [], []
cache = {}
stat = {'tri_in': 0, 'tri_out': 0}
FLAT_ROS = sorted({o['ro'] for o in W['objs'] if o['kind'] == 'mesh' and o.get('flat2')})

for o in W['objs']:
    g = GEOS[o['geo']]
    a = g['attrs']['position']
    P = f32(a['off'], a['n'] * a['s']).reshape(a['n'], a['s'])
    if a['s'] == 2:
        P = np.stack([P[:, 0], np.zeros(len(P), np.float32), P[:, 1]], 1)
    tris = (u32(g['index']['off'], g['index']['n']).reshape(-1, 3) if g['index'] else np.arange(g['nv'], dtype=np.uint32).reshape(-1, 3))
    groups = g['groups'] or [[0, len(tris) * 3, 0]]
    if o['kind'] == 'mesh':
        M = np.array(o['m'], np.float64).reshape(4, 4).T
        key = (o['geo'], tuple(np.round(M.reshape(-1), 4)), tuple(o['mat']))
        if key in cache:
            sids = cache[key]
        else:
            wp = P.astype(np.float64) @ M[:3, :3].T + M[:3, 3]
            tx, tz = wp[tris, 0], wp[tris, 2]
            keep = (tx.max(1) >= X0) & (tx.min(1) <= X1) & (tz.max(1) >= Z0) & (tz.min(1) <= Z1)
            sids = []
            for start, count, mi in groups:
                t0, t1 = start // 3, (start + count) // 3
                sel = np.nonzero(keep[t0:t1])[0] + t0
                stat['tri_in'] += t1 - t0; stat['tri_out'] += len(sel)
                if len(sel):
                    mid = o['mat'][min(mi, len(o['mat']) - 1)]
                    sids.append(OUT.surface(g, tris[sel], not g['index'], mid, P, key[:2]))
            cache[key] = sids
        if not sids:
            continue
        flat = bool(o.get('flat2'))
        objects.append({'s': sids, 'm': [float(x) for x in o['m']], 'cs': bool(o['cs']), 'flat': flat,
                        'layer': FLAT_ROS.index(o['ro']) if flat else -1})
    else:
        T = f32(o['m'], o['n'] * 16).reshape(o['n'], 4, 4).transpose(0, 2, 1)      # row-major 4x4 per instance
        rows = T[:, :3, :].reshape(o['n'], 12)
        C = f32(o['c'], o['n'] * 3).reshape(o['n'], 3) if o['c'] != -1 else None
        buf = rows if C is None else np.concatenate([rows, C, np.ones((o['n'], 1), np.float32)], 1)
        fn = 'i/%d.bin' % len(multis)
        np.ascontiguousarray(buf, np.float32).tofile(os.path.join(DST, fn))
        sids = []
        for start, count, mi in groups:
            t0, t1 = start // 3, (start + count) // 3
            sids.append(OUT.surface(g, tris[t0:t1], not g['index'], o['mat'][min(mi, len(o['mat']) - 1)], P, ('i', o['geo'])))
        multis.append({'s': sids, 'f': fn, 'n': o['n'], 'col': C is not None, 'cs': bool(o['cs'])})

# ---- collision, with an 8 m bucket grid per kind (CSR: start[cell], then item ids)
C = json.load(open(os.path.join(SRC, 'col.json')))
CB = np.memmap(os.path.join(SRC, 'col.bin'), dtype=np.uint8, mode='r')
cf = lambda d: np.frombuffer(CB, np.float32, d['n'], d['off']).copy()
CELL = 8.0
gx0, gz0 = C['center'][0] - C['half'] - 40, C['center'][1] - C['half'] - 40
GN = int(np.ceil((2 * C['half'] + 80) / CELL))


def buckets(boxes):
    """boxes: (N,4) x0,z0,x1,z1 -> CSR start (GN*GN+1) and ids"""
    cells = [[] for _ in range(GN * GN)]
    i0 = np.clip(((boxes[:, 0] - gx0) // CELL).astype(int), 0, GN - 1); i1 = np.clip(((boxes[:, 2] - gx0) // CELL).astype(int), 0, GN - 1)
    j0 = np.clip(((boxes[:, 1] - gz0) // CELL).astype(int), 0, GN - 1); j1 = np.clip(((boxes[:, 3] - gz0) // CELL).astype(int), 0, GN - 1)
    for k in range(len(boxes)):
        for j in range(j0[k], j1[k] + 1):
            for i in range(i0[k], i1[k] + 1):
                cells[j * GN + i].append(k)
    start = np.zeros(GN * GN + 1, np.int32)
    start[1:] = np.cumsum([len(c) for c in cells])
    ids = np.array([k for c in cells for k in c], np.int32)
    return start, ids


walls = cf(C['walls']).reshape(-1, 7)
decks = cf(C['decks']).reshape(-1, 9)
circ = cf(C['circ']).reshape(-1, 4)
boxes = cf(C['boxes']).reshape(-1, 7)
trees = cf(C['trees']).reshape(-1, 4)
pad = 1.0
wb = np.stack([np.minimum(walls[:, 0], walls[:, 2]) - pad, np.minimum(walls[:, 1], walls[:, 3]) - pad,
               np.maximum(walls[:, 0], walls[:, 2]) + pad, np.maximum(walls[:, 1], walls[:, 3]) + pad], 1)
dr = decks[:, 6] + pad
db = np.stack([np.minimum(decks[:, 0], decks[:, 2]) - dr, np.minimum(decks[:, 1], decks[:, 3]) - dr,
               np.maximum(decks[:, 0], decks[:, 2]) + dr, np.maximum(decks[:, 1], decks[:, 3]) + dr], 1)
cb = np.stack([circ[:, 0] - circ[:, 2] - pad, circ[:, 1] - circ[:, 2] - pad, circ[:, 0] + circ[:, 2] + pad, circ[:, 1] + circ[:, 2] + pad], 1)
br = np.hypot(boxes[:, 3], boxes[:, 4]) + pad
bb = np.stack([boxes[:, 0] - br, boxes[:, 1] - br, boxes[:, 0] + br, boxes[:, 1] + br], 1)
tb = np.stack([trees[:, 0] - trees[:, 3] - pad, trees[:, 1] - trees[:, 3] - pad, trees[:, 0] + trees[:, 3] + pad, trees[:, 1] + trees[:, 3] + pad], 1)

col_parts, col_off = [], 0
col_meta = {'cell': CELL, 'gx0': gx0, 'gz0': gz0, 'gn': GN}


def cput(name, arr, dtype):
    global col_off
    b = np.ascontiguousarray(arr, dtype).tobytes(); padb = (-len(b)) % 4
    col_meta[name] = [col_off, int(np.asarray(arr).size)]
    col_parts.append(b + b'\0' * padb); col_off += len(b) + padb


for name, arr, bx in (('walls', walls, wb), ('decks', decks, db), ('circ', circ, cb), ('boxes', boxes, bb), ('trees', trees, tb)):
    cput(name, arr, np.float32)
    s, ids = buckets(bx) if len(arr) else (np.zeros(GN * GN + 1, np.int32), np.zeros(0, np.int32))
    cput(name + '_start', s, np.int32); cput(name + '_ids', ids, np.int32)
G = C['grid']
NG = G['n']
hts = np.frombuffer(CB, np.float32, NG * NG, G['heights']).copy()
wat = np.frombuffer(CB, np.uint8, NG * NG, G['water']).copy()
prom = np.frombuffer(CB, np.uint8, NG * NG, G['prom']).copy()
cput('heights', hts, np.float32)
cput('mask', (wat | (prom << 1)).astype(np.uint8), np.uint8)
col_meta.update({'grid_n': NG, 'grid_x0': G['x0'], 'grid_z0': G['z0'], 'grid_step': G['step'],
                 'spawn': C['spawn'], 'ride': C['ride'], 'wall_stride': 7, 'deck_stride': 9})
with open(os.path.join(DST, 'col.bin'), 'wb') as fh:
    for p in col_parts:
        fh.write(p)

# ---- assets
for fn in os.listdir(os.path.join(SRC, 'tex')):
    shutil.copy(os.path.join(SRC, 'tex', fn), os.path.join(DST, 'tex', fn + '.bin'))
for fn in ('player.glb', 'scooter.glb'):
    shutil.copy(os.path.join(SRC, fn), os.path.join(DST, fn + '.bin'))

used_mats = sorted({s['mat'] for s in OUT.surfaces})
index = {
    'center': W['center'], 'half': W['half'], 'env': W['env'], 'player': W['player'], 'flat_ros': FLAT_ROS,
    'materials': [dict(MATS[m], needs=NEEDS[m]) for m in used_mats],
    'surfaces': OUT.surfaces, 'objects': objects, 'multis': multis, 'col': col_meta,
}
json.dump(index, open(os.path.join(DST, 'index.json'), 'w'))
print('surfaces', len(OUT.surfaces), 'objects', len(objects), 'multis', len(multis), 'materials', len(used_mats))
print('triangles kept %d of %d' % (stat['tri_out'], stat['tri_in']), 'mesh MB %.1f' % (OUT.bytes / 1e6), 'col MB %.1f' % (col_off / 1e6))
