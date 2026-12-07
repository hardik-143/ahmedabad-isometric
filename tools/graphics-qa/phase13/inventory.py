"""Read distributed GLB metadata without expanding geometry into another copy."""
import io
import json
import struct
import sys
from pathlib import Path
from PIL import Image

root = Path(__file__).resolve().parents[3]
rows = {}
for path in sorted((root/'public/models').rglob('*.glb')):
    data = path.read_bytes()
    size, = struct.unpack_from('<I', data, 12)
    gltf = json.loads(data[20:20+size])
    start = 28 + size
    textures, meshes = [], {}
    for image in gltf.get('images', []):
        if 'bufferView' not in image:
            textures.append({'uri':image.get('uri')})
            continue
        v = gltf['bufferViews'][image['bufferView']]
        offset = start + v.get('byteOffset', 0)
        with Image.open(io.BytesIO(data[offset:offset+v['byteLength']])) as im:
            textures.append({'name':image.get('name'), 'format':im.format, 'size':im.size})
    for i, mesh in enumerate(gltf.get('meshes', [])):
        count = 0
        for p in mesh['primitives']:
            if p.get('mode',4)==4:
                acc = p.get('indices', p['attributes']['POSITION'])
                count += gltf['accessors'][acc]['count'] // 3
        meshes[mesh.get('name',str(i))] = count
    rows[str(path.relative_to(root/'public'))] = {'bytes':len(data), 'triangles':sum(meshes.values()),
      'meshes':meshes, 'images':textures, 'extensions':gltf.get('extensionsUsed',[]),
      'jointCounts':[len(s['joints']) for s in gltf.get('skins',[])]}
out = Path(sys.argv[1]) if len(sys.argv) > 1 else root/'docs/graphics/phase13/geometry-inventory.json'
out.write_text(json.dumps(rows,indent=2)+'\n')
