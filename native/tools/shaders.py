"""Write one Godot spatial shader per material of the export, from the same GLSL the web game uses.

The web game patches three.js materials: snippets for the vertex shader head/body, the fragment head, the colour step
(after vertex colours, where `diffuseColor` and `xEm` are set) and the emissive step. Godot's shading language is GLSL
with different built-in names, so each snippet is placed into a fixed template that recreates the three.js variables
they use (diffuseColor, vWPos, vColor, transformed, normal, modelMatrix, xEm, totalEmissiveRadiance) and then hands the
result to Godot: ALBEDO, EMISSION, the hemisphere light (three.js HemisphereLight, added as emission so it matches
exactly) and three.js's linear fog (written to FOG).

Ground layers (roads, land, water, markings) are drawn by the web game with no depth test, in a fixed order, as a
backdrop that everything else covers. Here they are pushed to the far end of the depth range, one step per layer:
everything else is nearer than any of them, and among themselves a later layer is nearer than an earlier one.

   python3 shaders.py <data_dir> <out_dir>
"""
import json, os, re, sys

DATA, OUT = sys.argv[1], sys.argv[2]
os.makedirs(OUT, exist_ok=True)
IDX = json.load(open(os.path.join(DATA, 'index.json')))

GLOBALS = {'uTime', 'uNight', 'uDay', 'uSunCol', 'uHover', 'uFlow', 'uMpp', 'uWind'}

COMMON = '''// shared by every generated material: the web game's noise helpers and its shared uniforms
global uniform float uTime;
global uniform float uNight;
global uniform float uDay;
global uniform vec3 uSunCol;
global uniform float uHover;
global uniform float uFlow;
global uniform float uMpp;
global uniform float uWind;
global uniform vec3 uHemiSky;
global uniform vec3 uHemiGround;
global uniform vec3 uFogColor;
global uniform float uFogNear;
global uniform float uFogFar;

float h21(vec2 p0) { vec2 p = fract(p0 * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vnoise(vec2 p) { vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), u.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), u.x), u.y); }
float fbm(vec2 p0) { vec2 p = p0; float s = 0.0; float a = 0.5; for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }
'''


def fix_literals(src):
    src = re.sub(r'(?<![\w.])\.(\d)', r'0.\1', src)            # .5 -> 0.5
    src = re.sub(r'(?<=\d)\.(?![\d\w])', '.0', src)            # 3. -> 3.0
    src = re.sub(r'(?<![\w.])(\d+)e(-?\d)', r'\1.0e\2', src)   # 1e-5 -> 1.0e-5
    return src


def vec(v):
    return 'vec3(%s)' % ', '.join('%.6f' % x for x in v)


def strip_decls(src, kinds):
    """remove `attribute|varying|uniform <type> <names>;` declarations, returning (rest, [(kind, type, name, arrayLen)])"""
    found = []

    def rep(m):
        kind, typ, names = m.group(1), m.group(2), m.group(3)
        for nm in names.split(','):
            nm = nm.strip(); arr = None
            am = re.match(r'(\w+)\s*\[\s*(\d+)\s*\]', nm)
            if am:
                nm, arr = am.group(1), int(am.group(2))
            found.append((kind, typ, nm, arr))
        return ''
    rest = re.sub(r'\b(%s)\s+(?:highp\s+|mediump\s+|lowp\s+)?(\w+)\s+([\w\s,\[\]]+?)\s*;' % '|'.join(kinds), rep, src)
    return rest, found


def gen(m, inst_color):
    hk = m.get('hk') or {}
    need = m['needs']
    flat = need['flat']
    lit = m['type'] != 'MeshBasicMaterial'
    vhead, vdecl = strip_decls(hk.get('vHead') or '', ['attribute', 'varying', 'uniform'])
    fhead, fdecl = strip_decls(hk.get('fHead') or '', ['varying', 'uniform'])
    vbody = hk.get('vBody') or ''
    fcolor = hk.get('fColor') or ''
    femis = hk.get('fEmissive') or ''
    unis = hk.get('uniforms') or {}

    side = m.get('side', 0)
    cull = {0: 'cull_back', 1: 'cull_front', 2: 'cull_disabled'}.get(side, 'cull_back')
    transparent = bool(m.get('transparent')) and (m.get('opacity', 1) < 1 or bool(m.get('map')))
    modes = ['blend_mix', cull, 'depth_draw_opaque']
    modes += ['diffuse_lambert', 'specular_disabled'] if lit else ['unshaded']
    if not m.get('fog', True):
        modes.append('fog_disabled')

    L = ['shader_type spatial;', 'render_mode %s;' % ', '.join(modes)]
    if inst_color:
        L.append('#define USE_INSTANCING_COLOR')
    L.append('#include "res://shaders/common.gdshaderinc"')
    L.append('// material %d (%s)%s' % (m['id'], m['type'], ' ground layer' if flat else ''))
    if need['uv']:
        L.append('uniform sampler2D map : %sfilter_linear_mipmap, %s;' % ('source_color, ' if m['map'].get('srgb') else '',
                 'repeat_enable' if m['map'].get('wrapS') == 1000 else 'repeat_disable'))
    # uniforms the hooks declare: shared ones come from the include, the rest are this material's constants
    seen = set()
    for kind, typ, nm, arr in vdecl + fdecl:
        if kind == 'uniform' and nm not in GLOBALS and nm not in seen:
            seen.add(nm)
            v = unis.get(nm)
            if arr:
                vals = [vec(x['c']) if isinstance(x, dict) else vec(x) for x in v]
                L.append('const %s %s[%d] = { %s };' % (typ, nm, arr, ', '.join(vals)))
            elif typ == 'float':
                L.append('const float %s = %s;' % (nm, '%.6f' % float(v)))
            elif typ == 'vec3':
                L.append('const vec3 %s = %s;' % (nm, vec(v['c'] if isinstance(v, dict) else v)))
            else:
                raise SystemExit('uniform type %s %s in material %d' % (typ, nm, m['id']))
    vary = {}
    for kind, typ, nm, arr in vdecl + fdecl:
        if kind == 'varying':
            vary[nm] = typ
    L.append('varying vec3 vWPos;')
    L.append('varying vec3 vColor;')
    for nm, typ in vary.items():
        if nm not in ('vWPos', 'vColor'):
            L.append('varying %s %s;' % (typ, nm))
    if vhead.strip():
        L.append(fix_literals(vhead.strip()))
    if fhead.strip():
        L.append(fix_literals(fhead.strip()))

    # ---- vertex
    V = ['void vertex() {', '  vec3 position = VERTEX;']
    V.append('  vec3 normal = %s;' % ('normalize(CUSTOM0.xyz)' if need['nrm'] else 'vec3(0.0, 1.0, 0.0)'))
    V.append('  vec3 color = %s;' % ('CUSTOM1.rgb * CUSTOM1.rgb' if need['col'] else 'vec3(1.0)'))
    if inst_color:
        V.append('  vec3 instanceColor = INSTANCE_CUSTOM.rgb;')
    V.append('  mat4 modelMatrix = MODEL_MATRIX;')
    V.append('  vec3 transformed = VERTEX;')
    for slot, (nm, comps) in zip(('CUSTOM2', 'CUSTOM3'), need['attrs']):
        typ = {1: 'float', 2: 'vec2', 3: 'vec3', 4: 'vec4'}[comps]
        sw = {1: '.x', 2: '.xy', 3: '.xyz', 4: ''}[comps]
        V.append('  %s %s = %s%s;' % (typ, nm, slot, sw))
    V.append('  vColor = %s;' % ('color' if m.get('vc') else 'vec3(1.0)'))
    V.append('#ifdef USE_INSTANCING_COLOR\n  vColor *= instanceColor;\n#endif')
    V.append('  NORMAL = normal;')
    V.append('  vWPos = (MODEL_MATRIX * vec4(transformed, 1.0)).xyz;')
    if vbody.strip():
        V.append('  ' + fix_literals(vbody.strip()))
    if flat:
        # behind everything else, in layer order (reverse-z: far is 0; a GL-style projection: far is +1)
        V.append('  POSITION = PROJECTION_MATRIX * (MODELVIEW_MATRIX * vec4(VERTEX, 1.0));')
        V.append('  float lz = (%d.0 + 1.0) * 2.0e-5;' % m['_layer'])
        V.append('  POSITION.z = (PROJECTION_MATRIX[2][2] > 0.0 ? lz : 1.0 - lz) * POSITION.w;')
    V.append('}')

    # ---- fragment
    col = m.get('color') or [1, 1, 1]
    emis = [c * (m.get('emissiveIntensity') or 1) for c in (m.get('emissive') or [0, 0, 0])]
    F = ['void fragment() {']
    if flat:
        F.append('  if (CAMERA_POSITION_WORLD.y < vWPos.y - 0.05) discard;   // the underside of the ground is never seen')
    F.append('  vec4 diffuseColor = vec4(%s, %.6f);' % (vec(col), m.get('opacity', 1)))
    if need['uv']:
        mp = m['map']
        F.append('  vec2 muv = UV * vec2(%.6f, %.6f) + vec2(%.6f, %.6f);' % (mp['repeat'][0], mp['repeat'][1], mp['offset'][0], mp['offset'][1]))
        if mp.get('flipY', True):
            F.append('  muv.y = 1.0 - muv.y;')
        F.append('  diffuseColor *= texture(map, muv);')
    F.append('  diffuseColor.rgb *= vColor;')
    F.append('  vec3 xEm = vec3(0.0);')
    if fcolor.strip():
        F.append('  ' + fix_literals(fcolor.strip()))
    at = m.get('alphaTest', 0) or 0
    if at > 0:
        F.append('  if (diffuseColor.a < %.6f) discard;' % at)
    F.append('  vec3 totalEmissiveRadiance = %s;' % vec(emis))
    if femis.strip():
        F.append('  ' + fix_literals(femis.strip()))
    F.append('  totalEmissiveRadiance += xEm;')
    F.append('  ALBEDO = diffuseColor.rgb;')
    if lit:
        F.append('  vec3 wN = normalize((INV_VIEW_MATRIX * vec4(NORMAL, 0.0)).xyz);')
        F.append('  EMISSION = totalEmissiveRadiance + diffuseColor.rgb * mix(uHemiGround, uHemiSky, 0.5 * wN.y + 0.5) * 0.3183099;')
        F.append('  ROUGHNESS = 1.0; METALLIC = 0.0; SPECULAR = 0.0;')
    if transparent:
        F.append('  ALPHA = diffuseColor.a;')
    if m.get('fog', True):
        F.append('  FOG = vec4(uFogColor, smoothstep(uFogNear, uFogFar, -VERTEX.z));')
    F.append('}')
    return '\n'.join(L + [''] + V + [''] + F) + '\n'


layers_of = {}
for o in IDX['objects']:
    if o['flat']:
        for sid in o['s']:
            layers_of.setdefault(IDX['surfaces'][sid]['mat'], set()).add(o['layer'])
inst_col = {IDX['surfaces'][sid]['mat'] for mm in IDX['multis'] if mm['col'] for sid in mm['s']}
open(os.path.join(OUT, '..', 'common.gdshaderinc'), 'w').write(COMMON)
n = 0
for m in IDX['materials']:
    if m.get('obc') and not m.get('hk'):
        print('note: material %d had its own onBeforeCompile; drawn as a plain material' % m['id'])
    if m['needs']['flat']:
        for ly in sorted(layers_of.get(m['id'], {0})):    # ground layers: one shader per layer the material is drawn in
            m['_layer'] = ly
            open(os.path.join(OUT, 'm%d_L%d.gdshader' % (m['id'], ly)), 'w').write(gen(m, False)); n += 1
        continue
    open(os.path.join(OUT, 'm%d.gdshader' % m['id']), 'w').write(gen(m, False)); n += 1
    if m['id'] in inst_col:
        open(os.path.join(OUT, 'm%d_ic.gdshader' % m['id']), 'w').write(gen(m, True)); n += 1
print('shaders', n)
