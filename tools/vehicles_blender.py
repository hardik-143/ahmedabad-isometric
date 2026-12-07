"""The vehicles you see up close, modelled in Blender (run headless with the bpy module):

    python tools/vehicles_blender.py public/models/vehicles.glb     (then tools/bus_pack.mjs to compress it)

One GLB with a node per model; wheels are separate nodes so the app can spin them and steer the front ones:
  Bus, BusWheel         12 m Janmarg AC bus (white over blue, orange waist stripe, doors on the right) and its wheel
  Scooter, ScooterWheel step-through scooter (Activa-like); the body panels use the 'Paint' material, recoloured in app
  Auto, AutoWheel       Bajaj-style CNG auto rickshaw: green body, yellow canvas roof, single front wheel

Blender is Z-up with every vehicle along +X (front) and its right side towards -Y; glTF export turns that into +X
forward, Y up, right side towards +Z, which is how the app places vehicles. Wheels are built round their own centre
with the axle along Blender Y (glTF Z), so the app spins them about local Z.

Material names carry meaning for the app: HeadLamp, TailLamp, LED / Indicator and Glass glow at night (VEHMAT lamp
kinds 1, 2, 3 and 4); Paint takes the rider's chosen colour; anything else is plain.
"""
import math, sys
import bpy

OUT = sys.argv[-1] if sys.argv[-1].endswith('.glb') else 'vehicles.glb'
bpy.ops.wm.read_factory_settings(use_empty=True)


def srgb(c):
    c = c / 255.0
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


MATS = {}


def mat(name, rgb, rough=0.6, metal=0.0):
    if name in MATS:
        return MATS[name]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (srgb(rgb[0]), srgb(rgb[1]), srgb(rgb[2]), 1)
    b.inputs['Roughness'].default_value = rough
    b.inputs['Metallic'].default_value = metal
    MATS[name] = m
    return m


PARTS = []


def box(x0, x1, y0, y1, z0, z1, m, bevel=0.0, seg=2, rake=0.0, taper=0.0):
    """Axis box; rake pulls the top front edge back by that much, taper narrows the top (in y) by that much a side."""
    bpy.ops.mesh.primitive_cube_add(size=1)
    o = bpy.context.active_object
    o.scale = (x1 - x0, y1 - y0, z1 - z0)
    o.location = ((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    for v in o.data.vertices:
        if v.co.z > 0:
            if rake and v.co.x > 0:
                v.co.x -= rake
            if taper:
                v.co.y -= math.copysign(taper, v.co.y)
    o.data.materials.append(m)
    if bevel:
        b = o.modifiers.new('bevel', 'BEVEL')
        b.width = bevel
        b.segments = seg
        b.limit_method = 'ANGLE'
    PARTS.append(o)
    return o


def cyl(x, y, z, r, depth, m, verts=16, axis='Y', r2=None):
    if r2 is None:
        bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=r, depth=depth, location=(x, y, z))
    else:
        bpy.ops.mesh.primitive_cone_add(vertices=verts, radius1=r, radius2=r2, depth=depth, location=(x, y, z))
    o = bpy.context.active_object
    if axis == 'Y':
        o.rotation_euler = (math.pi / 2, 0, 0)
    elif axis == 'X':
        o.rotation_euler = (0, math.pi / 2, 0)
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)
    o.data.materials.append(m)
    PARTS.append(o)
    return o


def rod(a, b, r, m, verts=8):
    """A round bar from point a to point b."""
    ax, ay, az = a; bx, by, bz = b
    dx, dy, dz = bx - ax, by - ay, bz - az
    L = math.sqrt(dx * dx + dy * dy + dz * dz)
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=r, depth=L, location=((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2))
    o = bpy.context.active_object
    o.rotation_mode = 'QUATERNION'
    from mathutils import Vector
    o.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(Vector((dx, dy, dz)).normalized())
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)
    o.data.materials.append(m)
    PARTS.append(o)
    return o


def panel(name, sections, material, sides=16):
    """Loft a pressed panel along the wheelbase. Each section is x, half width, bottom and crown."""
    verts, faces = [], []
    for x, width, bottom, top in sections:
        for k in range(sides):
            angle = 2 * math.pi * k / sides
            verts.append((x, width * math.cos(angle), (bottom + top) / 2 + (top - bottom) / 2 * math.sin(angle)))
    for i in range(len(sections) - 1):
        for k in range(sides):
            a, b = i * sides + k, i * sides + (k + 1) % sides
            faces.append((a, b, b + sides, a + sides))
    faces += [tuple(reversed(range(sides))), tuple(range(len(verts) - sides, len(verts)))]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.materials.append(material)
    for poly in mesh.polygons[:-2]:
        poly.use_smooth = True
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    PARTS.append(obj)


def shell(name, rings, material):
    """Closed pressed or sewn shell from matching cross sections, with consistent outward normals."""
    import bmesh
    size = len(rings[0])
    vertices = [point for ring in rings for point in ring]
    faces = [tuple(reversed(range(size))), tuple(range(len(vertices)-size, len(vertices)))]
    for i in range(len(rings)-1):
        for j in range(size):
            a, b = i*size+j, i*size+(j+1)%size
            faces.append((a, b, b+size, a+size))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], faces)
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    mesh.materials.append(material)
    for face in mesh.polygons:
        face.use_smooth = len(face.vertices) == 4
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    PARTS.append(obj)


def pipe(points, radius, material):
    for a,b in zip(points,points[1:]):
        rod(a,b,radius,material)


def front_guard(axle, height, radius, width, material):
    # Rolled steel mudguard, wrapped over the tyre with an open underside.
    rings=[]
    for k in range(19):
        a=math.radians(24+139*k/18)
        def pt(y, r):
            return (axle+r*math.cos(a),y,height+r*math.sin(a))
        rings.append([pt(y*width,radius+dr) for y,dr in [
            (-1,-.024),(-.96,.004),(-.74,.017),(0,.029),(.74,.017),(.96,.004),(1,-.024),
            (.91,-.026),(.83,-.009),(0,.009),(-.83,-.009),(-.91,-.026)]])
    shell('Rolled mudguard',rings,material)


def finish(name):
    """Apply modifiers and join everything built since the last finish() into one object called name."""
    global PARTS
    bpy.ops.object.select_all(action='DESELECT')
    for o in PARTS:
        bpy.context.view_layer.objects.active = o
        for mdf in list(o.modifiers):
            bpy.ops.object.modifier_apply(modifier=mdf.name)
        o.select_set(True)
    bpy.context.view_layer.objects.active = PARTS[0]
    bpy.ops.object.join()
    o = bpy.context.active_object
    o.name = name
    o.data.name = name
    # Keep authored rounded panel normals and crisp casing edges.
    PARTS = []
    tris = sum(len(p.vertices) - 2 for p in o.data.polygons)
    print(f'{name}: {tris} triangles, materials {[m.name for m in o.data.materials]}')
    return o


C = dict(
    white=mat('Body', (242, 242, 238), 0.35), blue=mat('Skirt', (28, 92, 160), 0.4), orange=mat('Stripe', (240, 130, 30), 0.4),
    glass=mat('Glass', (30, 40, 48), 0.1, 0.2), dark=mat('Trim', (38, 40, 44), 0.6), tyre=mat('Tyre', (22, 22, 24), 0.9),
    rim=mat('Rim', (170, 174, 178), 0.3, 0.8), roof=mat('Roof', (200, 204, 206), 0.5), head=mat('HeadLamp', (250, 246, 225), 0.2),
    tail=mat('TailLamp', (190, 30, 24), 0.3), led=mat('LED', (255, 170, 40), 0.3), ind=mat('Indicator', (255, 150, 30), 0.3),
    paint=mat('Paint', (200, 40, 40), 0.3), seat=mat('Seat', (30, 26, 24), 0.8), chrome=mat('Chrome', (200, 204, 208), 0.2, 0.9),
    green=mat('AutoGreen', (34, 120, 62), 0.4), yellow=mat('AutoYellow', (242, 200, 46), 0.7), grey=mat('Engine', (96, 100, 104), 0.6),
)


# ---------------------------------------------------------------- Janmarg bus (no wheels: BusWheel)
def bus():
    L0, L1, W, ZB, ZS, ZT = -6.0, 6.0, 1.275, 0.33, 1.02, 3.08
    AXLES, AR = (-3.6, 3.6), 0.66
    cuts = [L0] + [v for a in AXLES for v in (a - AR, a + AR)] + [L1]
    for i in range(0, len(cuts), 2):
        box(cuts[i], cuts[i + 1], -W, W, ZB, ZS, C['blue'], bevel=0.05)
    for a in AXLES:
        box(a - AR, a + AR, -W + 0.32, W - 0.32, ZB, ZS, C['dark'])
        for s in (-1, 1):
            box(a - AR - 0.04, a + AR + 0.04, s * W - 0.03, s * W + 0.03, ZS - 0.04, ZS + 0.02, C['dark'])
    # A real cabin behind the window belt. Sliding upper lights, open bays,
    # bent handrails and upholstered seats expose parallax from the street.
    box(L0,L1,-W,W,ZS,1.36,C['white'],bevel=.05)
    box(L0,L1-.13,-W,W,2.62,ZT,C['white'],bevel=.10,seg=3)
    for x in (L0+.08,L1-.15):
        for side in [-1,1]:
            box(x-.07,x+.07,side*(W-.12)-.055,side*(W-.12)+.055,1.32,2.68,C['dark'])
        box(x-.07,x+.07,-W+.035,W-.035,2.53,2.68,C['dark'])
    # Open the driver's sightline through the windscreen and right-hand cab.
    box(5.29,5.79,-.98,.98,1.24,1.40,C['dark'],bevel=.045)
    box(4.62,5.03,.24,.84,1.36,1.48,C['upholstery'],bevel=.04)
    box(4.57,4.68,.24,.84,1.42,2.11,C['upholstery'],bevel=.055)
    rod((5.57,.52,1.35),(5.32,.52,1.69),.038,C['dark'])
    for i in range(16):
        a,b=math.tau*i/16,math.tau*(i+1)/16
        def steering(t): return (5.33+.11*math.cos(t),.52+.19*math.sin(t),1.69+.15*math.cos(t))
        rod(steering(a),steering(b),.014,C['dark'],6)
    for i in range(3):
        rod((5.33,.52,1.69),steering(i*math.tau/3),.012,C['dark'],6)
    for side in (-1,1):
        rod((-5.55,side*.79,2.49),(5.10,side*.79,2.49),.023,C['chrome'])
        for j in range(9):
            x=-5.25+j*1.18
            y=side*.79
            box(x-.25,x+.22,y-.35,y+.35,1.14,1.25,C['upholstery'],bevel=.045,seg=3)
            box(x-.26,x-.15,y-.34,y+.34,1.22,1.83,C['upholstery'],bevel=.055,seg=3)
            if j%2==0:
                rod((x-.22,y-side*.38,1.08),(x-.22,y-side*.38,2.67),.024,C['rail'])
    box(L0 + 0.15, L1 - 0.3, -W - 0.006, -W + 0.02, 1.02, 1.14, C['orange'])
    box(L0 + 0.15, L1 - 0.3, W - 0.02, W + 0.006, 1.02, 1.14, C['orange'])
    DOORS = (2.3, -2.3)
    for sgn in (1, -1):
        y0, y1 = (W - 0.01, W + 0.012) if sgn > 0 else (-W - 0.012, -W + 0.01)
        x = L0 + 0.45
        while x < L1 - 0.6:
            x2 = min(x + 1.32, L1 - 0.6)
            if sgn < 0 and any(abs((x + x2) / 2 - d) < 1.05 for d in DOORS):
                x = x2 + 0.1
                continue
            box(x-.08,x+.027,y0-.015,y1+.015,1.34,2.67,C['dark'])
            box(x,x2,y0,y1,2.24,2.61,C['glass'])
            box(x,x2,y0-.008,y1+.008,2.21,2.25,C['rim'])
            # The forward fixed light and opening slider occupy different grooves.
            box(x,x+.36*(x2-x),y0,y1,1.36,2.22,C['glass'])
            box(x+.36*(x2-x)-.011,x+.36*(x2-x)+.011,y0-.01,y1+.01,1.36,2.24,C['dark'])
            x = x2 + 0.1
    for d in DOORS:
        for off in [-.59,0,.59]:
            box(d+off-.032,d+off+.032,-W-.016,-W+.02,.38,2.68,C['dark'])
        box(d-.62,d+.62,-W-.016,-W+.02,.38,.49,C['dark'])
        for s in (-1, 1):
            box(d + s * 0.3 - 0.26, d + s * 0.3 + 0.26, -W - 0.024, -W + 0.004, 0.5, 2.58, C['glass'])
    k = 0.14 / (ZT - ZS)
    box(L1 - 0.02 - k * (2.55 - ZS), L1 + 0.012 - k * (1.05 - ZS), -W + 0.12, W - 0.12, 1.05, 2.55, C['glass'], rake=k * 1.5)
    xr = L1 - k * (2.72 - ZS)
    box(xr - 0.02, xr + 0.02, -0.95, 0.95, 2.62, 2.92, C['dark'])
    box(xr + 0.015, xr + 0.03, -0.85, 0.85, 2.68, 2.86, C['led'])
    for s in (-1, 1):
        box(L1 - 0.02, L1 + 0.025, s * 0.78 - 0.2, s * 0.78 + 0.2, 0.55, 0.72, C['head'])
        box(L1 - 0.02, L1 + 0.025, s * 1.08 - 0.1, s * 1.08 + 0.1, 0.55, 0.72, C['ind'])
        box(L0 - 0.025, L0 + 0.02, s * 1.0 - 0.14, s * 1.0 + 0.14, 0.6, 1.0, C['tail'])
        box(L0 - 0.025, L0 + 0.02, s * 1.0 - 0.1, s * 1.0 + 0.1, 1.02, 1.16, C['ind'])
        box(L1 - 0.15, L1 + 0.28, s * (W - 0.05) - 0.03, s * (W + 0.12), 2.2, 2.25, C['dark'])
        box(L1 + 0.22, L1 + 0.3, s * (W + 0.05) - 0.08, s * (W + 0.05) + 0.08, 1.75, 2.25, C['dark'])
        box(L1 + 0.02, L1 + 0.04, s * 0.45 - 0.45, s * 0.45 + 0.45, 1.12, 1.15, C['dark'])
    box(L1 - 0.05, L1 + 0.06, -W + 0.05, W - 0.05, 0.33, 0.5, C['dark'], bevel=0.03)
    box(L0 - 0.06, L0 + 0.05, -W + 0.05, W - 0.05, 0.33, 0.5, C['dark'], bevel=0.03)
    box(L0 - 0.012, L0 + 0.01, -W + 0.2, W - 0.2, 1.4, 2.5, C['glass'])
    box(-2.6, 2.4, -0.95, 0.95, ZT - 0.02, ZT + 0.36, C['roof'], bevel=0.12, seg=3)
    box(-5.4, -3.4, -0.85, 0.85, ZT - 0.02, ZT + 0.18, C['roof'], bevel=0.05)
    # Side enamel fleet boards, service display and rear registration sit proud of the metalwork.
    for side in (-1, 1):
        y = side * (W + 0.018)
        box(-0.85, 0.85, y - 0.006, y + 0.006, 1.13, 1.37, C['brand'])
    box(L0 - 0.061, L0 - 0.052, -0.27, 0.27, 0.61, 0.77, C['fleetPlate'])
    box(xr + 0.031, xr + 0.041, -0.88, 0.88, 2.64, 2.89, C['destination'])
    # Intake slots and roof-mounted condenser fan guards.
    for x in (-1.5, 0.65):
        cyl(x, 0, ZT + 0.365, 0.49, 0.022, C['dark'], 20, axis='Z')
        for j in range(-3, 4):
            y = j * 0.11
            dx = math.sqrt(0.45**2 - y**2)
            rod((x-dx, y, ZT+0.39), (x+dx, y, ZT+0.39), 0.012, C['rim'], 5)
    for j in range(5):
        box(L0-.025, L0-.01, -.56, .56, .87+j*.075, .90+j*.075, C['dark'])
    finish('Bus')


def revolved(name, profile, material, segments=32):
    """Spin an axle/radius cross section around Y. Indices follow the outside wall."""
    vertices, faces = [], []
    for y, radius in profile:
        for j in range(segments):
            a = j * math.tau / segments
            vertices.append((radius * math.cos(a), y, radius * math.sin(a)))
    for i in range(len(profile)):
        k = (i+1) % len(profile)
        for j in range(segments):
            jj = (j+1) % segments
            faces.append((i*segments+j, k*segments+j, k*segments+jj, i*segments+jj))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], faces)
    mesh.materials.append(material)
    for f in mesh.polygons:
        f.use_smooth = True
    obj = bpy.data.objects.new(name,mesh)
    bpy.context.collection.objects.link(obj)
    PARTS.append(obj)


def wheel(name, r, w, rim_r, spokes=0, hub=.08):
    half = w / 2
    revolved('Pneumatic tyre', [(-half*.60,rim_r),(-half*1.03,r*.82),(-half,r*.91),
        (-half*.78,r*.973),(-half*.4,r), (half*.4,r),(half*.78,r*.973),
        (half,r*.91),(half*1.03,r*.82),(half*.60,rim_r)], C['tyre'])
    revolved('Alloy rim barrel', [(-half*.88,rim_r*.90),(-half*.90,rim_r*1.035),
        (half*.90,rim_r*1.035),(half*.88,rim_r*.90)], C['rim'])
    cyl(0,0,0,hub,w*.98,C['grey'],18)
    for k in range(spokes):
        a = k*math.tau/spokes
        for offset in (-.08,.15):
            b = a+offset
            rod((math.cos(a)*hub*.75,0,math.sin(a)*hub*.75),
                (math.cos(b)*rim_r*.97,-half*.47,math.sin(b)*rim_r*.97),r*.061,C['rim'],6)
        for sign in (-1,1):
            cyl(math.cos(a)*hub*.68,sign*half,math.sin(a)*hub*.68,r*.038,.009,C['chrome'],6)
    finish(name)


# ---------------------------------------------------------------- scooter (front wheel x 0.62, rear x -0.55, r 0.25)
def scooter():
    P, D, S = C['paint'], C['dark'], C['seat']
    box(-0.25, 0.4, -0.16, 0.16, 0.27, 0.33, D)                                        # floorboard
    panel('Pressed legshield',[(.28,.12,.30,.40),(.35,.20,.29,.78),
          (.40,.225,.34,.96),(.47,.19,.43,1.005),(.53,.135,.57,.92),(.57,.071,.65,.84)],P,24)           # leg shield
    front_guard(.62,.25,.26,.103,P)
    rod((0.6, 0, 0.3), (0.5, 0, 1.0), 0.03, D)                                         # steering column
    panel('Instrument nacelle',[(.35,.053,1.011,1.054),(.387,.159,.974,1.085),(.455,.207,.979,1.115),(.527,.167,.994,1.117),(.595,.090,1.017,1.101),(.627,.041,1.035,1.084)],P,20)                              # handlebar cover
    box(.606,.631,-.073,.073,1.021,1.088,C['head'],bevel=.014,seg=3)                                   # headlamp
    for s in (-1, 1):
        rod((0.46, 0, 1.04), (0.44, s * 0.36, 1.04), 0.016, D)                          # bars
        rod((0.44, s * 0.28, 1.04), (0.44, s * 0.38, 1.04), 0.022, S)                   # grips
        rod((0.48, s * 0.16, 1.08), (0.46, s * 0.2, 1.3), 0.008, C['chrome'])          # mirror stalks
        box(0.43, 0.49, s * 0.2 - 0.06, s * 0.2 + 0.06, 1.28, 1.36, D)                  # mirrors
        box(.519,.551,s*.105-.023,s*.105+.023,.794,.855,C['ind'],bevel=.012,seg=3)          # front indicators
    panel('Pressed rear body', [(-.867,.014,.579,.612),(-.84,.092,.544,.661),
          (-.791,.153,.498,.701),(-.71,.195,.436,.729),(-.59,.22,.402,.750),
          (-.44,.234,.381,.755),(-.30,.221,.355,.733),(-.18,.196,.317,.685),
          (-.10,.162,.298,.607),(-.043,.131,.29,.513),(.01,.113,.283,.402),
          (.10,.098,.279,.349),(.174,.079,.280,.321)],P,28)
    panel('Saddle', [(-.806,.027,.713,.731),(-.77,.108,.697,.757),(-.68,.174,.707,.789),
          (-.51,.186,.718,.809),(-.37,.175,.72,.801),(-.24,.151,.696,.771),
          (-.16,.11,.663,.733),(-.108,.061,.635,.694),(-.092,.018,.632,.662)],S,24)
    for side in (-1,1):
        pipe([(-.805,side*.098,.657),(-.73,side*.153,.676),(-.61,side*.184,.692),
              (-.44,side*.197,.695),(-.29,side*.19,.677),(-.18,side*.17,.628),
              (-.10,side*.145,.553),(-.054,side*.126,.473)],.006,D)
    for side in (-1,1):
        rod((.43, side*.094,.55),(.62,side*.094,.255),.020,C['chrome'],8)
        for j in range(3):
            rod((-.65+j*.072,side*.22,.545),(-.57+j*.072,side*.222,.59),.009,D,6)
        box(.425,.432,side*.20-.05,side*.20+.05,1.29,1.348,C['mirror'])
    box(-.841,-.83,-.105,.105,.424,.493,C['scootPlate'])
    box(-.868,-.832,-.084,.084,.577,.627,C['tail'],bevel=.020,seg=3)                                 # tail lamp
    rod((-0.78, -0.17, 0.82), (-0.5, -0.17, 0.82), 0.012, C['chrome'])                  # grab rail
    rod((-0.78, 0.17, 0.82), (-0.5, 0.17, 0.82), 0.012, C['chrome'])
    rod((-0.78, -0.17, 0.82), (-0.78, 0.17, 0.82), 0.012, C['chrome'])
    box(-0.62, -0.22, 0.03, 0.16, 0.15, 0.36, C['grey'])                                # engine / swing arm (left)
    exhaust=[]
    for x,y,z,r in [(-.89,-.152,.293,.025),(-.86,-.155,.290,.037),(-.78,-.156,.275,.051),
                     (-.58,-.150,.235,.057),(-.48,-.144,.221,.047),(-.44,-.129,.217,.025)]:
        exhaust.append([(x,y+r*math.cos(j*math.tau/14),z+r*math.sin(j*math.tau/14)) for j in range(14)])
    shell('Silencer',exhaust,D)
    rod((-.79,-.195,.285),(-.545,-.192,.246),.016,C['rim'])
    rod((-.62,-.151,.27),(-.59,-.145,.41),.017,C['grey'])
    box(-.837,-.814,-.038,.038,.46,.579,D,bevel=.006)
    box(-0.76, -0.38, -0.12, 0.12, 0.47, 0.52, D)                                       # rear mudguard lip
    for side in (-1,1):
        for j in range(4):
            rod((-.15,side*(.052+j*.029),.337),(.28,side*(.052+j*.029),.337),.005,C['grey'],5)
        rod((-.61,side*.138,.25),(-.46,side*.14,.48),.022,C['grey'])
        rod((.37,side*.32,1.008),(.49,side*.24,1.034),.008,C['chrome'])
    panel('Transmission cover',[(-.74,.08,.17,.29),(-.60,.13,.12,.34),(-.38,.12,.15,.36),
        (-.22,.075,.24,.34)],C['grey'])
    finish('Scooter')


# ---------------------------------------------------------------- auto rickshaw (front wheel x 1.0, rear x -0.85 at +-0.6, r 0.22)
def auto():
    G, Y, D = C['green'], C['yellow'], C['dark']
    vinyl = mat('BenchVinyl',(102,65,43),.64)
    welt = mat('BenchWelt',(139,99,65),.66)
    canvas = mat('HoodBinding',(103,76,35),.82)
    floor = mat('Footboard',(65,60,54),.82)
    # The frame, well and narrow parcel tray leave the passenger access open.
    panel('Floor pan',[(-1.30,.32,.25,.35),(-1.18,.55,.23,.37),(-.47,.59,.21,.33),
          (.30,.57,.22,.32),(.72,.43,.27,.34),(.85,.16,.29,.34)],D)
    box(-1.14,.66,-.55,.55,.302,.338,floor,bevel=.021)
    for side in (-1,1):
        for j in range(4):
            rod((-.39,side*(.20+j*.082),.343),(.60,side*(.20+j*.082),.343),.006,D,6)
        box(-.52,.49,side*.62-.068,side*.62+.068,.222,.253,C['rim'],bevel=.014)
        # The lower edge follows the rear tyre; the outer panel turns back into
        # the inner wing, never stretching across the empty passenger bay.
        flank=[(-1.32,.49,.32,.76),(-1.27,.60,.29,.80),(-1.18,.65,.28,.81)]
        for k in range(15):
            a=math.pi*(1-k/14)
            flank.append((-.85+.286*math.cos(a),.683,.252+.283*math.sin(a),.81-.027*k/14))
        flank += [(-.48,.677,.27,.74),(-.41,.66,.29,.62),(-.36,.637,.30,.45),(-.33,.58,.32,.355)]
        rings=[]
        for x,w,base,top in flank:
            rings.append([(x,side*y,h) for y,h in [
                (w-.078,base+.025),(w-.017,base),(w,base+.030),(w+.008,(base+top)*.51),
                (w-.006,top-.032),(w-.024,top),(w-.082,top-.008),(w-.095,top-.036)]])
        shell('Pressed rear quarter',rings,G)
        pipe([(x,side*(w-.016),top+.001) for x,w,base,top in flank],.011,C['chrome'])
        pipe([(x,side*(w+.008),base+.013) for x,w,base,top in flank[3:18]],.014,D)
        pipe([(-1.22,side*.59,.83),(-1.17,side*.616,1.013),(-1.1,side*.62,1.055),
              (-.72,side*.62,1.055),(-.66,side*.616,1.00),(-.63,side*.61,.80)],.014,C['chrome'])
    panel('Engine locker',[(-1.27,.38,.33,.51),(-1.14,.503,.28,.576),
          (-.80,.505,.27,.567),(-.59,.46,.35,.536)],G,20)
    # Narrow tail gate with embossed cooling ribs; set behind the cushions.
    panel('Tail press',[(-1.365,.47,.35,.72),(-1.32,.615,.31,.79),(-1.24,.64,.34,.80),
          (-1.19,.56,.37,.74)],G,24)
    for side in (-1,1):
        cyl(-1.338,side*.49,.60,.065,.055,C['dark'],20,axis='X')
        cyl(-1.373,side*.49,.60,.055,.018,C['tail'],20,axis='X')
        for j in range(3):
            box(-1.367,-1.34,side*.31-.075,side*.31+.075,.535+j*.038,.547+j*.038,D,bevel=.005)
    box(-1.379,-1.362,-.155,.155,.55,.66,C['rickPlate'])
    # Cushions have separate bolsters, piping and sewn raised ribs.
    box(-1.17,-.55,-.58,.58,.514,.626,D,bevel=.052,seg=4)
    box(-1.19,-.515,-.59,.59,.614,.735,vinyl,bevel=.050,seg=4)
    box(-1.18,-1.065,-.58,.58,.713,1.106,vinyl,bevel=.050,seg=5)
    for j in range(9):
        y=-.49+j*.1225
        rod((-1.074,y,.756),(-1.066,y,1.065),.011,welt,8)
        rod((-1.036,y,.735),(-.565,y,.735),.006,welt,8)
    pipe([(-1.048,-.516,1.065),(-1.048,.516,1.065)],.012,welt)
    box(.14,.50,-.22,.22,.34,.57,D,bevel=.046)
    box(.10,.56,-.252,.252,.555,.669,vinyl,bevel=.045,seg=4)
    box(.09,.18,-.21,.21,.645,.84,vinyl,bevel=.037,seg=4)
    # The crowned cowl is wider by the windscreen and curves back beside
    # the driver's knees. The tyre sits ahead of the apron, in open space.
    rings=[]
    for h,w,nose,back in [(.326,.24,.86,.55),(.38,.386,.92,.545),(.50,.448,1.017,.555),
                           (.60,.510,1.095,.57),(.73,.55,1.112,.592),(.86,.571,1.046,.61),
                           (.954,.565,.955,.626),(.987,.53,.919,.668)]:
        rings.append([(back+(nose-back)*f,side*w,h) for f,side in [
            (1,0),(.975,.27),(.87,.58),(.65,.84),(.40,.97),(.13,1),(0,.94),(.12,.85),
            (.47,.80),(.69,.54),(.77,.24),(.79,0),(.77,-.24),(.69,-.54),(.47,-.8),
            (.12,-.85),(0,-.94),(.13,-1),(.4,-.97),(.65,-.84),(.87,-.58),(.975,-.27)]])
    shell('Crowned open apron',rings,G)
    front_guard(1.,.22,.270,.122,G)
    for s in (-1,1):
        rod((1.,s*.087,.22),(.838,s*.088,.588),.022,C['chrome'])
        cyl(1.058,s*.276,.717,.095,.062,D,24,axis='X')
        cyl(1.098,s*.276,.717,.085,.027,C['chrome'],24,axis='X')
        cyl(1.113,s*.276,.717,.074,.020,C['head'],24,axis='X')
        cyl(.955,s*.435,.822,.041,.043,C['ind'],16,axis='X')
        pipe([(.611,s*.53,.987),(.771,s*.54,.996),(.870,s*.447,1.003),
              (.933,s*.27,1.004),(.958,0,1.005)],.011,C['chrome'])
    # A high sun strip and rubber seals follow the compound windshield.
    # Glass is separated into its own transparent batch by the vehicle loader.
    glass=mat('SunStrip',(78,111,119),.20,.16)
    def screen(y,z):
        return (.947-.21*(z-.98)-.124*(abs(y)/.56)**2,y,z)
    for s in (-1,1):
        pipe([screen(s*.535,.973),screen(s*.568,1.13),screen(s*.537,1.53),screen(s*.45,1.604)],.026,D)
        pipe([screen(s*.535,.973),screen(s*.568,1.13),screen(s*.537,1.53)],.009,C['chrome'])
        rod((.774,s*.52,1.20),(.85,s*.68,1.36),.012,C['chrome'])
        box(.816,.873,s*.69-.054,s*.69+.054,1.31,1.427,D,bevel=.027,seg=3)
        box(.812,.824,s*.69-.048,s*.69+.048,1.324,1.414,C['mirror'],bevel=.012)
    def glazing(name, pairs, reverse=False):
        # Single thickness; front- and rear-facing planes get their own outward normals.
        vertices = [point for pair in pairs for point in pair]
        faces = [(i,i+2,i+3,i+1) for i in range(0,len(vertices)-2,2)]
        if reverse: faces = [tuple(reversed(face)) for face in faces]
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(vertices,[],faces)
        mesh.materials.append(C['glass'])
        for poly in mesh.polygons: poly.use_smooth=True
        obj = bpy.data.objects.new(name,mesh)
        bpy.context.collection.objects.link(obj)
        PARTS.append(obj)
    glazing('Curved windshield',[(screen(y,.992),screen(y,1.522))
            for y in [-.535+j*1.07/14 for j in range(15)]])
    for low,high,material in [(1.515,1.577,glass),(1.577,1.596,D),(.982,.995,D)]:
        rings=[]
        for j in range(13):
            y=-.526+j*.526/6
            x,y,z=screen(y,low); a,b,c=screen(y,high)
            rings.append([(x-.006,y,z),(x+.006,y,z),(a+.006,b,c),(a-.006,b,c)])
        shell('Windscreen strip',rings,material)
    pipe([screen(-.38,1.0),screen(-.105,1.237)],.011,D)
    pipe([screen(-.28,1.11),screen(.01,1.35)],.015,D)
    box(.685,.87,-.45,.45,.88,.965,D,bevel=.027)
    rod((.79,0,.75),(.72,0,1.02),.026,D)
    for side in (-1,1):
        rod((.72,0,1.02),(.665,side*.31,1.036),.018,C['chrome'])
        rod((.685,side*.23,1.036),(.663,side*.32,1.039),.023,D)
    box(.615,.75,-.44,-.26,1.007,1.14,D,bevel=.024,seg=3)
    box(.607,.623,-.42,-.28,1.034,1.11,C['meter'],bevel=.005)
    # A stretched hood draped over seven bows. Outer skirt and rear canvas
    # visibly roll over the corners; edges dip between attachment points.
    stations=[(-1.37,.54,1.60,1.37),(-1.31,.67,1.74,1.30),(-1.18,.725,1.835,1.38),
              (-.97,.741,1.858,1.515),(-.76,.742,1.832,1.531),(-.55,.743,1.858,1.538),
              (-.32,.74,1.828,1.525),(-.08,.738,1.855,1.54),(.16,.731,1.831,1.535),
              (.38,.721,1.851,1.551),(.65,.69,1.819,1.561),(.82,.637,1.795,1.568),
              (.91,.58,1.741,1.574),(.93,.54,1.684,1.60)]
    rings=[]; edges=[[],[]]
    for x,w,top,hem in stations:
        arch=[]
        for j in range(19):
            theta=math.pi*j/18
            arch.append((x,-w*math.cos(theta),hem+(top-hem)*math.sin(theta)**.55))
        rings.append(arch+[(xx,yy*.991,zz-.016) for xx,yy,zz in reversed(arch)])
        edges[0].append(arch[0]);edges[1].append(arch[-1])
    shell('Sewn storm hood',rings,Y)
    for points in edges: pipe(points,.016,canvas)
    for side in (-1,1):
        pipe([(-1.245,side*.613,.79),(-1.24,side*.637,1.42),(-1.19,side*.64,1.66)],.022,D)
        pipe([(.63,side*.53,.945),(.71,side*.56,1.24),(.71,side*.59,1.60)],.021,D)
    for z0,z1,width in [(.77,1.02,.64),(1.02,1.38,.30),(1.38,1.60,.64)]:
        # Split the middle band to leave a genuine rear window.
        spans=[(-.65,-.32),(.32,.65)] if width==.30 else [(-width,width)]
        for y0,y1 in spans:
            rings=[]
            for j in range(9):
                y=y0+(y1-y0)*j/8
                x=-1.33+.17*(abs(y)/.65)**3
                rings.append([(x,y,z0),(x+.029,y,z0),(x+.038,y,z1),(x+.005,y,z1)])
            shell('Rear hood curtain',rings,canvas)
    glazing('Rear hood window', [((x,y,1.018),(x+.005,y,1.384))
            for y in [-.326+j*.652/8 for j in range(9)]
            for x in [-1.33+.17*(abs(y)/.65)**3]], reverse=True)
    for side in (-1,1):
        # The folded rear quarter curtain shades the bench; the centre entry stays open.
        points=[(-1.265,1.43,.600),(-1.170,1.41,.676),(-1.030,1.51,.694),(-.885,1.55,.705)]
        rings=[]
        for j,(x,top,w) in enumerate(points):
            bottom=[.793,.837,1.12,1.46][j]
            rings.append([(x,side*w,bottom),(x,side*(w-.016),bottom),(x,side*(w-.018),top),(x,side*w,top)])
        shell('Rear quarter curtain',rings,Y)
        pipe([(x,side*w,[.793,.837,1.12,1.46][j]) for j,(x,top,w) in enumerate(points)],.011,canvas)
    finish('Auto')


C.update(upholstery=mat('TransitFabric',(51,79,87),.93), rail=mat('GrabRail',(217,169,69),.44), meter=mat('MeterDial',(190,190,164),.42), scootPlate=mat('ScooterPlate',(229,230,222),.46), rickPlate=mat('RickPlate',(239,190,54),.48),
         fleetPlate=mat('BusPlate',(239,190,54),.48), brand=mat('JanmargBoard',(235,232,220),.46),
         destination=mat('ServiceBoard',(25,29,30),.50), mirror=mat('MirrorFace',(174,185,190),.13,.90))

bus()
wheel('BusWheel', 0.5, 0.3, 0.3, spokes=6, hub=0.09)
scooter()
wheel('ScooterWheel', 0.25, 0.1, 0.16, spokes=5, hub=0.04)
auto()
wheel('AutoWheel', 0.22, 0.12, 0.14, spokes=4, hub=0.04)
bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', export_yup=True, export_apply=True, export_materials='EXPORT')
print('wrote', OUT)
