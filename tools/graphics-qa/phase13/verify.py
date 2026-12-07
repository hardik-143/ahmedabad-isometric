"""Check camera parity and image decoding against the delivered builds and gallery."""
import hashlib
import json
import re
from pathlib import Path
from PIL import Image

root = Path(__file__).resolve().parents[3]
dest = root / 'docs/graphics/phase13'
views = json.loads(Path(__file__).with_name('views.json').read_text())
layers = ['original-High', 'phase1-High', 'phase11-High', 'phase12-High', 'phase13-High']
observations = {layer:json.loads((dest / (layer+'.json')).read_text()) for layer in layers}
gallery = (dest/'comparison.html').read_text()
listed = json.loads(re.search(r'const sites=(.*?);\nconst dom',gallery).group(1))
assert [s['id'] for s in views] == [s['id'] for s in listed]
errors, rows = [], []
for v in views:
    site = v['id']
    ref = observations[layers[0]]['views'][site]
    row = {'id':site, 'positionErrorM':0,'rotationComponentError':0,'playerPositionErrorM':0,'headingErrorRad':0, 'fovErrorDegrees':0,'buffers':{}, 'sunElevation':{}, 'uniqueImages':0}
    digests=set()
    for layer in layers:
        report=observations[layer]
        r=report['views'][site]
        directory = dest.parent/'phase12' if len(rows)<32 and layer!='phase13-High' else dest
        im=directory/'captures'/f'{site}-{layer}.jpg'
        with Image.open(im) as f:
            f.load()
            if list(f.size)!=r['buffer'] or f.size!=(1366,768): errors.append(f'{layer}/{site} buffer')
        def error(k,a,b):
            row[k]=max(row[k],max(abs(x-y) for x,y in zip(a,b)))
        error('positionErrorM',ref['camera']['position'],r['camera']['position'])
        error('rotationComponentError',ref['camera']['quaternion'],r['camera']['quaternion'])
        error('playerPositionErrorM',ref['player'],r['player'])
        error('headingErrorRad',[ref['heading']],[r['heading']])
        error('fovErrorDegrees',[ref['camera']['fov']],[r['camera']['fov']])
        row['buffers'][layer]=r['buffer'];row['sunElevation'][layer]=r['tod']
        digests.add(hashlib.sha256(im.read_bytes()).hexdigest())
        if report['errors'] or report['failed']: errors.append(f'{layer} browser')
    row['uniqueImages']=len(digests)
    if len(digests)!=len(layers) or any(row[k]>1e-5 for k in ['positionErrorM','rotationComponentError','fovErrorDegrees']): errors.append(site+' parity')
    rows.append(row)
result={'views':len(rows),'decodedImages':len(rows)*len(layers),'layers':layers,'checks':rows,'issues':errors}
(dest/'matched-cameras.json').write_text(json.dumps(result,indent=2)+'\n')
if errors: raise SystemExit(errors)
print(result['views'],'matched cameras;',result['decodedImages'],'decoded images')
