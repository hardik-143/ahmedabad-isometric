"""Export the riverfront proof area from the running web game for the Godot build.
Writes native/data/: world.json (materials with their GLSL, meshes, multimeshes, textures), world.bin (all arrays),
col.json + col.bin (walls, decks, posts, ground heights, water), player.glb (character + animations), scooter.glb.
   python3 export.py <out_dir> [half_size_m]"""
import asyncio, base64, json, os, sys
sys.path.insert(0, '/home/claude/reel')
from playwright.async_api import async_playwright
REEL = '/home/claude/reel'
src = open(REEL + '/repl_land.py').read(); ns = {}
exec(src.split('async def launch')[0], ns)
NM = ns['NM']; OUT = sys.argv[1]; HALF = float(sys.argv[2]) if len(sys.argv) > 2 else 1000
os.makedirs(OUT, exist_ok=True)

def patch(app):
    reps = [
        ("const key = 'h' + (hookId++);", "const key = 'h' + (hookId++); mat.userData.hk = { vHead, vBody, fHead, fColor, fEmissive, flatGround, uniforms };"),
        ("window.AMD = { ", "window.AMD = { scene, pcam, THREE, PROP_COL, buildRide, avWear, avLook, AV_LOOK, CH_PLAYER, NOISE, icRelease, ASPH, waterAt, "),
    ]
    for a, b in reps:
        assert app.count(a) == 1, a
        app = app.replace(a, b, 1)
    return app

JS = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'export_page.js')).read()

async def pull(pg, name):
    n = await pg.evaluate(f"window.__X.{name}.byteLength")
    out = bytearray(); step = 6 << 20
    for o in range(0, n, step):
        out += base64.b64decode(await pg.evaluate(f"""(() => {{ const u = new Uint8Array(window.__X.{name}, {o}, Math.min({step}, {n} - {o})); let s = '';
          for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); }})()"""))
    return bytes(out)

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', '--js-flags=--max-old-space-size=7000'])
        pg = await b.new_page(viewport={'width': 480, 'height': 270})
        app = patch(ns['patched_app']())
        async def cdn(route):
            u = route.request.url.split('cdn.jsdelivr.net/npm/')[1]; pkg, rest = u.split('/', 1); name = pkg.rsplit('@', 1)[0]
            await route.fulfill(path=NM + name + '/' + rest, content_type='application/javascript')
        await pg.route('https://cdn.jsdelivr.net/npm/**', cdn)
        await pg.route('https://fonts.googleapis.com/**', lambda r: r.fulfill(body='', content_type='text/css'))
        await pg.route('https://fonts.gstatic.com/**', lambda r: r.abort())
        await pg.route('**/app.js*', lambda r: r.fulfill(body=app, content_type='application/javascript'))
        errs = []; pg.on('pageerror', lambda e: errs.append(str(e)[:300])); pg.on('console', lambda m: print('console:', m.text[:300]) if 'export' in m.text.lower() else None)
        await pg.goto('http://localhost:8765/?lq'); await pg.wait_for_selector('#loader.hide', timeout=600000)
        await pg.evaluate("AMD.IC.off = true; 1")
        await pg.evaluate(open(REEL + '/overlay.js').read())
        await pg.evaluate("(() => { const L = AMD.travelPlaces()[0]; tp(L.x, L.z, Math.atan2(L.face[1] - L.z, L.face[0] - L.x)); return 1; })()")
        await pg.wait_for_timeout(25000)
        await pg.evaluate("(() => { try { AMD.icRelease(); } catch (e) {} return 1; })()")
        await pg.wait_for_timeout(1500)
        info = await pg.evaluate(JS.replace('__HALF__', str(HALF)))
        print('export:', json.dumps(info['stats']))
        for name, fn in [('world', 'world.bin'), ('col', 'col.bin'), ('player', 'player.glb'), ('scooter', 'scooter.glb')]:
            data = await pull(pg, name)
            open(os.path.join(OUT, fn), 'wb').write(data); print(fn, len(data))
        json.dump(info['world'], open(os.path.join(OUT, 'world.json'), 'w'))
        json.dump(info['col'], open(os.path.join(OUT, 'col.json'), 'w'))
        os.makedirs(os.path.join(OUT, 'tex'), exist_ok=True)
        for k, d in info['tex'].items():
            open(os.path.join(OUT, 'tex', k + '.png'), 'wb').write(base64.b64decode(d.split(',', 1)[1]))
        print('textures', len(info['tex']), 'errors', errs[:3])
        await b.close()
asyncio.run(main())
