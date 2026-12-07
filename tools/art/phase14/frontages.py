"""Build editable Ahmedabad joinery and street assets in Blender.

blender -b --python tools/art/phase14/frontages.py -- \
  public/models/frontages.glb assets/phase14/frontages.blend /tmp/reference-frontages.glb
"""
import json
import math
import struct
import sys
from collections import Counter
from pathlib import Path

import bpy
from mathutils import Vector
from mathutils.geometry import tessellate_polygon

source, blend, output = (Path(p).resolve() for p in sys.argv[sys.argv.index('--')+1:])
bpy.ops.wm.read_factory_settings(use_empty=True)
blend.parent.mkdir(exist_ok=True, parents=True)


def collection(name):
    result = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(result)
    return result


authoring = collection('01 — Player-distance models')
middle = collection('02 — Mid-distance silhouette meshes')
finishes = (
    'plaster', 'limestone', 'brick', 'teak',
    'iron', 'brass', 'pane', 'interior',
    'paint', 'blind', 'canvas', 'tile',
    'terracotta', 'pavement', 'teal', 'screen',
)
raw = source.read_bytes()
jsize = struct.unpack_from('<I', raw, 12)[0]
gltf = json.loads(raw[20:20+jsize])
payload = 28 + jsize


def texture(name, colour_space):
    image = next(x for x in gltf['images'] if x['name'] == name)
    view = gltf['bufferViews'][image['bufferView']]
    begin = payload + view.get('byteOffset', 0)
    encoded = raw[begin:begin+view['byteLength']]
    target = output.with_name(name + '.jpg')
    target.write_bytes(encoded)
    bitmap = bpy.data.images.load(str(target))
    bitmap.name = name
    bitmap.colorspace_settings.name = colour_space
    bitmap.pack()
    target.unlink()
    return bitmap


atlas = bpy.data.materials.new('Street finishes — scanned plaster and original joinery atlas')
atlas.use_nodes = True
nodes, links = atlas.node_tree.nodes, atlas.node_tree.links
bsdf = nodes['Principled BSDF']
base = nodes.new('ShaderNodeTexImage')
base.image = texture('Street finishes', 'sRGB')
orm = nodes.new('ShaderNodeTexImage')
orm.image = texture('Street microsurface', 'Non-Color')
channels = nodes.new('ShaderNodeSeparateColor')
links.new(base.outputs['Color'], bsdf.inputs['Base Color'])
links.new(orm.outputs['Color'], channels.inputs['Color'])
links.new(channels.outputs['Green'], bsdf.inputs['Roughness'])
links.new(channels.outputs['Blue'], bsdf.inputs['Metallic'])


class Model:
    # X along the street-facing elevation, Y up and Z towards the street.
    def __init__(self, name, high=True):
        self.name = name if high else name + 'Mid'
        self.high = high
        self.vertices, self.faces, self.uv = [], [], []
        self.parts = {}
        self.current = 'Structure'
        self.tris = Counter()

    def part(self, name):
        self.current = name

    def face(self, points, finish, uv_rotation=False):
        tile = finishes.index(finish)
        px, py = tile % 4, 3 - tile // 4
        start = len(self.vertices)
        self.vertices.extend((x, -z, y) for x, y, z in points)
        self.faces.append(tuple(range(start, start + len(points))))
        self.parts.setdefault(self.current, []).extend(self.faces[-1])
        self.tris[self.current] += len(points) - 2
        n = (Vector(points[1])-Vector(points[0])).cross(Vector(points[2])-Vector(points[0]))
        axis = max(range(3), key=lambda i: abs(n[i]))
        a, b = [(2, 1), (0, 2), (0, 1)][axis]
        if uv_rotation: a, b = b, a
        u0 = min(p[a] for p in points)
        v0 = min(p[b] for p in points)
        width = max(.001, max(p[a] for p in points) - u0)
        height = max(.001, max(p[b] for p in points) - v0)
        # Glass uses a full tile; trims and plaster choose a repeatable area of
        # the photograph and keep grain scale within the dimension of the part.
        if finish == 'pane':
            us = vs = .87
            jx = jy = .04
        else:
            us = min(.85, width / max(width, 1.7))
            vs = min(.85, height / max(height, 1.7))
            jx = .06+(1-us-.12)*(.5+.5*math.sin(u0*23.73 + v0*13.7))
            jy = .06+(1-vs-.12)*(.5+.5*math.sin(u0*7.68 + v0*31.2))
        self.uv.extend(((px + jx + us*(p[a] - u0)/width)*.25,
                        (py + jy + vs*(p[b] - v0)/height)*.25) for p in points)

    def prism(self, outline, rear, front, finish, uv_rotation=False):
        # The front cap faces the road in counterclockwise order.
        # Triangle caps keep scallops and asymmetric profiles editable.
        if sum(x0*y1-x1*y0 for (x0,y0),(x1,y1) in zip(outline, outline[1:]+outline[:1])) < 0:
            outline = outline[::-1]
        near = [(x, y, front) for x, y in outline]
        far = [(x, y, rear) for x, y in outline]
        for corners in tessellate_polygon([[Vector((x,y,0)) for x,y in outline]]):
            self.face([near[i] for i in corners], finish, uv_rotation)
            self.face([far[i] for i in reversed(corners)], finish, uv_rotation)
        for i in range(len(near)):
            j = (i + 1) % len(near)
            self.face([near[j], near[i], far[i], far[j]], finish, uv_rotation)

    def block(self, x0, x1, y0, y1, z0, z1, finish, bevel=0):
        v = max(0,min(bevel,(x1-x0)*.21,(y1-y0)*.21))
        if v and self.high:
            outline = [(x0+v,y0),(x1-v,y0),(x1,y0+v),(x1,y1-v),
                       (x1-v,y1),(x0+v,y1),(x0,y1-v),(x0,y0+v)]
            self.prism(outline,z0,z1,finish)
        else:
            self.prism([(x0,y0),(x1,y0),(x1,y1),(x0,y1)],z0,z1,finish)

    def sweep(self, points, width, depth, finish):
        # Sweep a continuous four-sided section around cooked wrought curves.
        # This keeps believable rail joints and uninterrupted highlight lines.
        rings=[]
        for i,p in enumerate(points):
            before=points[max(0,i-1)]
            after=points[min(len(points)-1,i+1)]
            dx,dy=after[0]-before[0],after[1]-before[1]
            l=math.hypot(dx,dy) or 1
            nx,ny=-dy*width/l,dx*width/l
            x,y,z=p
            rings.append([(x-nx,y-ny,z-depth),(x-nx,y-ny,z+depth),
                          (x+nx,y+ny,z+depth),(x+nx,y+ny,z-depth)])
        for a,b in zip(rings,rings[1:]):
            for i in range(4):
                j=(i+1)%4
                self.face([a[i],a[j],b[j],b[i]],finish)
        self.face(rings[0][::-1],finish)
        self.face(rings[-1],finish)

    def finish(self):
        mesh = bpy.data.meshes.new(self.name)
        mesh.from_pydata(self.vertices, [], self.faces)
        mesh.update()
        mesh.materials.append(atlas)
        uv = mesh.uv_layers.new(name='Shared 1K surface atlas')
        uv.data.foreach_set('uv', [k for pair in self.uv for k in pair])
        asset = bpy.data.objects.new(self.name, mesh)
        (authoring if self.high else middle).objects.link(asset)
        for name, indices in self.parts.items():
            asset.vertex_groups.new(name=name).add(indices,1,'REPLACE')
        asset['units'] = 'metres'
        asset['triangles before welding'] = sum(self.tris.values())
        asset['street direction'] = '+Z after GLB axis conversion'
        return asset


def frame(m, left, right, bottom, top, z, trim='teak', glass=True, mullions=1):
    b = m.block
    if glass:
        b(left,right,bottom,top,z-.038,z,'pane')
    else:
        b(left,right,bottom,top,z-.038,z,'interior')
    for x in [left,right-.068]:
        b(x,x+.068,bottom,top,z-.016,z+.081,trim,.012)
    for h in [bottom,top-.074]:
        b(left+.052,right-.052,h,h+.074,z-.012,z+.076,trim,.009)
    for j in range(mullions):
        x=left+(j+1)*(right-left)/(mullions+1)
        b(x-.029,x+.029,bottom+.06,top-.06,z-.016,z+.059,trim)
    if m.high:
        h = bottom+(top-bottom)*.68
        b(left+.068,right-.068,h,h+.028,z,z+.055,trim)


def brackets(m, x, y, z, finish='teak'):
    # A carved, load-bearing knee below an Ahmedabad timber oriel.
    # The running shape is continuous through the neck and bell of the console.
    shape = [(0,.00),(.143,.02),(.198,.065),(.211,.134),(.298,.221),
             (.448,.268),(.593,.377),(.64,.48),(.66,.52),(.00,.52)]
    if not m.high: shape = [shape[k] for k in (0,1,4,6,8,9)]
    side0 = [(x-.093,y+h,z+d) for d,h in shape]
    side1 = [(x+.093,y+h,z+d) for d,h in shape]
    for n in (side0,side1):
        # Concave end grain is triangulated separately.
        for t in tessellate_polygon([[Vector(v) for v in n]]):
            m.face([n[i] for i in (t if n is side0 else t[::-1])],finish)
    for i in range(len(shape)):
        j=(i+1)%len(shape)
        m.face([side0[i],side1[i],side1[j],side0[j]],finish)
    if m.high:
        for side in [-1,1]:
            m.sweep([(x+side*.098,y+h+.074,z+d*.91) for d,h in shape[1:-2]],
                    .016,.017,'brass')


def timber_column(m, x, bottom, top, z):
    b=m.block
    b(x-.104,x+.104,bottom,top,z-.105,z+.103,'teak',.027)
    b(x-.152,x+.152,bottom,bottom+.139,z-.124,z+.129,'teak',.024)
    b(x-.149,x+.149,top-.205,top-.033,z-.124,z+.129,'teak',.019)
    if m.high:
        for band in [.115,.224]:
            b(x-.118,x+.118,top-band,top-band+.034,z-.108,z+.139,'brass',.012)
        b(x-.028,x+.027,bottom+.17,top-.268,z+.099,z+.126,'brass')


def plaster_field(m, colour, top=3.10):
    m.part('Plaster between the structural jambs')
    m.block(-1.97,1.97,.028,top-.025,.01,.038,colour)
    m.block(-1.98,1.98,0,.117,.026,.072,'limestone',.012)
    m.block(-1.98,1.98,top-.111,top-.028,.023,.081,'teak' if colour=='brick' else 'limestone',.009)


def pol_enclosed(m):
    plaster_field(m,'plaster')
    m.part('Projected timber box and bracketed cornice')
    b=m.block
    for x in [-1.40,-.56,.53,1.38]:
        brackets(m,x,-.36,.06)
    b(-1.76,1.70,.118,.255,.054,.858,'teak',.03)
    b(-1.81,1.73,.204,.282,.055,.898,'brass',.018)
    b(-1.73,1.69,.255,2.57,.116,.77,'interior')
    for x0,x1 in [(-1.57,-.62),(-.53,.54),(.63,1.52)]:
        m.part('Panelled shutters and shallow glazing returns')
        frame(m,x0,x1,.84,2.26,.795,mullions=2 if m.high else 1)
        b(x0,x1,.298,.832,.767,.832,'teal',.023)
        b(x0+.123,x1-.123,.424,.723,.821,.852,'teak',.028)
    for x in [-1.64,-.576,.579,1.61]:
        timber_column(m,x,.256,2.56,.789)
    b(-1.81,1.77,2.45,2.56,.041,.86,'teak',.028)
    b(-1.88,1.84,2.56,2.654,.027,.926,'teak',.021)
    b(-1.92,1.87,2.655,2.743,.015,.965,'terracotta',.014)


def iron_rail(m, left, right, low, high, z):
    b=m.block
    for h in [low,high]:
        b(left,right,h,h+.040,z-.037,z+.029,'iron',.014)
    sections = 9 if m.high else 6
    for j in range(sections):
        x=left+.1+(j+.5)*(right-left-.2)/sections
        b(x-.022,x+.022,low+.019,high,z-.017,z+.016,'iron')
        if m.high:
            m.sweep([(x-.091,(low+high)/2,z),(x,(low+high)/2-.126,z),
                     (x+.093,(low+high)/2,z),(x,(low+high)/2+.126,z),
                     (x-.091,(low+high)/2,z)],.013,.012,'iron')


def pol_gallery(m):
    plaster_field(m,'paint')
    b=m.block
    m.part('Arcaded windows and open iron gallery')
    for a in [-1.37,.11]:
        x1=a+1.26
        frame(m,a,x1,.43,2.29,.128)
        for side in [-1,1]:
            x=a-.083 if side<0 else x1+.019
            b(x,x+.063,.43,2.37,.03,.176,'limestone',.01)
    b(-1.84,1.82,.073,.27,.053,.790,'limestone',.032)
    b(-1.72,1.74,.125,.185,.78,.849,'teak',.017)
    iron_rail(m,-1.67,1.70,.276,1.14,.739)
    for x in [-1.70,1.70]:
        b(x-.057,x+.057,.266,1.211,.067,.759,'iron',.015)
        b(x-.064,x+.064,.20,1.22,.690,.795,'iron',.013)
    m.part('Chiselled brackets and tiled eaves')
    for x in [-1.56,.0,1.56]:
        brackets(m,x,-.36,.058,'limestone')
    b(-1.90,1.90,2.43,2.555,.020,.481,'teak',.028)
    b(-1.93,1.93,2.55,2.68,.016,.661,'terracotta',.018)
    if m.high:
        for i in range(14):
            x=-1.82+i*.268
            b(x,x+.134,2.49,2.56,.423,.563,'teak',.011)


def pol_shutters(m):
    plaster_field(m,'brick')
    b=m.block
    m.part('Asymmetric shutter arrangement')
    for x0,x1,low,high in [(-1.62,-.17,.48,2.46),(.32,1.41,1.03,2.21)]:
        b(x0-.075,x1+.075,low-.135,low+.015,.04,.305,'limestone',.02)
        b(x0-.026,x1+.024,low,high,.04,.15,'teak',.025)
        b(x0+.053,x1-.056,low+.071,high-.075,.14,.181,'teal',.013)
        if m.high:
            for side in [x0+.085,x1-.236]:
                b(side,side+.137,low+.174,high-.16,.175,.192,'teak',.018)
        b(x0-.07,x1+.068,high-.035,high+.091,.037,.235,'limestone',.021)


def pol_door(m):
    b=m.block
    m.part('Otla plinth and true stepped jambs')
    b(-1.77,1.77,.032,.166,.045,.65,'limestone',.022)
    b(-1.57,1.57,.164,.30,.058,.474,'limestone',.026)
    b(-1.41,1.41,.282,.408,.047,.369,'tile',.022)
    b(-1.145,1.145,.401,2.79,.06,.086,'interior')
    for x in [-1.08,1.08]:
        timber_column(m,x,.396,2.64,.155)
    b(-1.23,1.23,2.558,2.721,.067,.29,'teak',.032)
    for x in [-.47,.47]:
        m.part('Rebated leaf and forged hardware')
        b(x-.447,x+.447,.411,2.478,.095,.161,'teal',.026)
        for lo,hi in [(.576,1.29),(1.438,2.324)]:
            b(x-.333,x+.333,lo,hi,.152,.19,'teak',.019)
            if m.high:
                b(x-.267,x+.267,lo+.073,hi-.070,.183,.211,'teal',.022)
    b(-.045,.05,.426,2.478,.143,.216,'teak',.018)
    for x in [-.085,.085]:
        b(x-.027,x+.027,1.13,1.279,.208,.278,'brass',.014)
    b(-1.42,1.42,2.695,2.79,.066,.348,'teak',.027)
    if m.high:
        for i in range(9):
            x=-1.05+i*.265
            m.prism([(x-.075,2.695),(x,2.642),(x+.075,2.695),(x,2.750)],
                    .318,.375,'brass')


def pol_ground(m):
    plaster_field(m,'plaster', 3.08)
    b=m.block
    m.part('Side-window iron screen and masonry surrounds')
    b(-1.51,-.42,.844,2.149,.051,.149,'interior',.017)
    b(-1.59,-.374,.767,.869,.057,.269,'limestone',.032)
    for x in [-1.50,-.48]:
        b(x-.064,x+.064,.86,2.135,.04,.214,'teak',.019)
    b(-1.56,-.40,2.097,2.21,.044,.253,'limestone',.024)
    for i in range(8 if m.high else 4):
        x=-1.39+i*(.83/(7 if m.high else 3))
        b(x-.018,x+.018,.86,2.1,.162,.204,'iron',.004)
    b(-1.49,-.46,1.533,1.568,.153,.221,'iron')
    m.part('Eccentric entrance, stone step and panelled leaf')
    b(.21,1.60,.032,.165,.036,.422,'limestone',.031)
    b(.275,1.541,.164,.288,.038,.300,'tile',.020)
    b(.35,1.43,.288,2.48,.047,.081,'interior')
    for x in [.381,1.395]:
        timber_column(m,x,.289,2.46,.131)
    b(.317,1.458,2.394,2.54,.051,.186,'teak',.022)
    for x in [.438,.907]:
        b(x,x+.431,.30,2.398,.079,.142,'teal',.031)
        for h in [.49,1.39]:
            b(x+.054,x+.377,h,h+.686,.13,.174,'teak',.019)
    b(.821,.946,1.176,1.216,.169,.213,'brass',.010)


def ground_shop(m, mood):
    b=m.block
    m.part('Recessed opening and inhabited sill')
    # A shallow dark inner shell in front of the survey mass. This is
    # street-visible display depth; it has no walkable interior.
    b(-1.79,1.79,.065,2.83,.045,.090,'interior')
    b(-1.85,1.85,.058,.215,.07,.792,'tile',.028)
    trim='teak' if mood=='pol' else 'limestone'
    for x in [-1.80,1.80]:
        b(x-.113,x+.113,.16,2.94,.045,.67,trim,.024)
    b(-1.87,1.87,2.412,2.921,.055,.704,'teak' if mood=='pol' else 'paint',.014)
    b(-1.88,1.88,2.933,3.031,.048,.73,'limestone',.018)
    if mood=='closed':
        m.part('Steel shutter slats and guide channels')
        b(-1.679,1.682,.216,2.465,.105,.24,'blind',.013)
        b(-1.70,-1.64,.213,2.46,.098,.282,'iron',.014)
        b(1.64,1.70,.213,2.46,.098,.282,'iron',.014)
        if m.high:
            for j in range(14):
                h=.37+j*.144
                b(-1.64,1.64,h,h+.024,.235,.254,'iron',.005)
        b(-.083,.093,.24,.365,.236,.295,'iron',.011)
    else:
        m.part('Shelves and shop merchandise')
        for y in [.69,1.15,1.64,2.08]:
            b(-1.55,1.46,y,y+.055,.119,.339,'teak',.012)
            if m.high:
                for i in range(5):
                    x=-1.48+i*.63 + .084*math.sin(i*21+y*15)
                    h=.12+.12*(.5+.5*math.sin(i*3-y*6))
                    finish=('plaster','teal','terracotta','brass','paint')[(i+int(3*y))%5]
                    b(x,x+.33,y+.055,y+.055+h,.126,.279,finish,.018)
        if mood in ('snacks','pol'):
            m.part('Counter, door return and canvas awning')
            a0,a1=(-1.49,.67) if mood=='pol' else (-.52,1.64)
            b(a0,a1,.202,.84,.28,.644,'teak',.014)
            b(a0-.021,a1+.022,.83,.904,.235,.70,'tile',.02)
            if mood=='snacks':
                b(a0,a1,.906,1.205,.588,.617,'pane')
                b(a0,a0+.043,.893,1.222,.575,.651,'iron')
                b(a1-.043,a1,.893,1.222,.575,.651,'iron')
            # Roof pitch and hanging edge are authored separately from the sign.
            m.face([(-1.86,2.71,.615),(1.86,2.71,.615),(1.75,2.39,1.0),(-1.71,2.39,1.0)],'canvas')
            m.face([(-1.71,2.37,1.0),(1.75,2.37,1.0),(1.75,2.39,1.0),(-1.71,2.39,1.0)],'canvas')
            b(-1.71,1.75,2.318,2.398,.987,1.012,'canvas',.014)
        else:
            m.part('Framed display and deep central entry')
            frame(m,-1.641,-.598,.247,2.36,.618,'iron', m.high)
            frame(m,.608,1.641,.24,2.36,.618,'iron',m.high)
            frame(m,-.58,.59,.25,2.31,.316,'iron',False)
            # Offset single door leaf and an unobstructed deep central reveal.
            b(-.135,-.078,1.07,1.32,.335,.387,'brass',.008)


def apartment_portal(m):
    b=m.block
    m.part('Stone reveals and cantilever canopy')
    b(-1.93,1.93,.067,2.951,.017,.106,'plaster')
    b(-.85,.83,.078,2.691,.103,.149,'interior')
    b(-1.77,1.77,0,.211,.049,.928,'limestone',.036)
    b(-1.61,1.61,.19,.284,.06,.729,'tile',.016)
    for a in [-1.27,.934]:
        b(a,a+.34,.184,2.632,.099,.534,'limestone',.022)
        if m.high:
            b(a+.075,a+.243,.28,2.51,.522,.575,'brick',.014)
    b(-.795,.785,.252,2.33,.132,.205,'teak')
    for x in [-.732,.02]:
        b(x,x+.696,.287,2.303,.204,.236,'teal',.023)
        b(x+.046,x+.65,1.475,2.201,.235,.248,'pane',.022)
        for h in [.361,.815]:
            b(x+.05,x+.645,h,h+.327,.233,.259,'teak',.023)
        for j in range(3 if m.high else 2):
            g=x+.118+j*.156
            b(g,g+.023,1.477,2.199,.244,.275,'iron')
    b(-.023,.021,.281,2.33,.22,.266,'iron',.01)
    b(-.093,-.055,1.092,1.21,.234,.29,'brass',.012)
    frame(m,-.801,.786,2.331,2.628,.279,'iron',True,2)
    b(-1.44,1.44,2.661,2.941,.035,1.141,'limestone',.027)
    b(-1.48,1.48,2.903,2.961,.023,1.166,'iron',.014)
    b(-1.37,1.37,2.667,2.699,.694,1.150,'interior')
    if m.high:
        for x in [-.86,.86]:
            b(x-.067,x+.067,2.65,2.675,.739,.866,'paint',.017)


def apartment_loggia(m):
    b=m.block
    plaster_field(m,'plaster')
    m.part('Deep shadow line, slab, guard and tile screen')
    b(-1.69,1.69,.212,2.714,.048,.085,'plaster')
    frame(m,-1.53,.31,.421,2.472,.109,'iron',True,1)
    frame(m,.6,1.58,.986,2.472,.105,'iron',True,1)
    b(.52,1.66,.876,.984,.042,.26,'limestone',.022)
    b(.33,.58,.408,2.742,.06,.29,'limestone',.019)
    b(-1.94,1.94,0,.227,.025,1.112,'limestone',.064)
    b(-1.92,1.92,.126,.173,.071,1.149,'iron',.019)
    b(-1.88,-1.6,.202,2.713,.066,1.105,'brick',.025)
    iron_rail(m,-1.58,1.776,.222,1.15,1.03)
    for x in [-1.57,1.74]:
        b(x-.040,x+.040,.21,1.19,.117,1.086,'iron',.018)
    b(-1.93,1.92,2.751,2.94,.019,.986,'limestone',.031)
    if m.high:
        b(1.12,1.48,.224,.562,.743,.97,'terracotta',.025)


def compound_wall(m):
    b=m.block
    m.part('Low masonry enclosure, coping and pickets')
    b(-1.97,1.97,.033,.171,-.141,.159,'limestone',.028)
    b(-1.95,1.95,.162,.741,-.12,.13,'brick',.018)
    b(-1.97,1.97,.726,.811,-.155,.171,'limestone',.023)
    for x in [-1.83,1.85]:
        b(x-.12,x+.12,0,1.272,-.155,.153,'plaster',.026)
        b(x-.143,x+.143,1.242,1.309,-.183,.177,'limestone',.027)
    for h in [.875,1.168]:
        b(-1.9,1.9,h,h+.046,-.013,.050,'iron',.011)
    for j in range(13 if m.high else 7):
        x=-1.73+j*(3.51/(12 if m.high else 6))
        b(x-.019,x+.019,.801,1.199,-.013,.039,'iron')
    if m.high:
        for x in [-1.52,1.48]:
            b(x-.098,x+.098,.355,.483,.122,.151,'limestone',.017)


def compound_gateway(m):
    b=m.block
    m.part('Open gate throat and intercom')
    for s in [-1,1]:
        x=s*1.82
        b(x-.16,x+.16,0,1.66,-.20,.192,'brick',.030)
        b(x-.193,x+.193,1.619,1.706,-.24,.22,'limestone',.025)
        b(x-.103,x+.103,1.71,1.80,-.108,.108,'iron',.021)
        b(x-.073,x+.073,1.747,1.885,-.080,.080,'pane',.018)
        if m.high:
            b(x-.089,x+.089,.94,1.12,.178,.239,'iron',.015)
            b(x-.058,x+.058,.998,1.087,.232,.245,'screen',.009)
    # Public access stays open. The sliding leaf is parked beyond the opening
    # by placement of the neighbouring wall segment, not inside the throat.


def entry_cabin(m):
    b=m.block
    m.part('Masonry guard room with glazing, sills and shadow relief')
    b(-.94,.94,0,.16,-.87,.87,'limestone',.036)
    b(-.846,.846,.159,.862,-.798,.80,'plaster',.025)
    b(-.844,.844,.827,2.17,-.80,-.738,'plaster')
    for x in [-.79,.727]:
        b(x-.052,x+.051,.853,2.14,-.80,.80,'iron',.018)
        m.face([(x,.851,-.735),(x,.851,.784),(x,2.12,.784),(x,2.12,-.735)],'pane')
    frame(m,-.737,.685,.863,2.097,.801,'iron',True,1)
    b(-.968,.965,2.085,2.261,-.943,.951,'limestone',.053)
    b(-.991,.991,2.233,2.287,-.967,.974,'iron',.022)
    b(-.852,.851,.796,.868,.794,.903,'limestone',.023)
    if m.high:
        b(.497,.656,1.14,1.32,.814,.862,'brass',.02)


def pol_eaves(m):
    b=m.block
    m.part('Timber fascia and channel-tile roof edge')
    b(-1.96,1.96,-.029,.094,.031,.48,'teak',.027)
    b(-1.99,1.98,.080,.223,.031,.571,'terracotta',.027)
    if m.high:
        for j in range(13):
            x=-1.9+j*.304
            # Alternating cover tiles retain a readable scalloped silhouette.
            m.prism([(x-.094,.18),(x-.074,.219),(x,.259),(x+.074,.231),(x+.094,.18)],
                    .13,.588,'terracotta')


families = {
    'PolEnclosed': pol_enclosed, 'PolGallery': pol_gallery, 'PolShutters': pol_shutters,
    'PolDoor': pol_door, 'PolGround': pol_ground, 'PolEaves': pol_eaves, 'PolShop': lambda m: ground_shop(m,'pol'),
    'DisplayShop': lambda m: ground_shop(m,'display'), 'SnackShop': lambda m: ground_shop(m,'snacks'),
    'ServiceShutter': lambda m: ground_shop(m,'closed'),
    'ApartmentPortal': apartment_portal, 'SteelLoggia': apartment_loggia,
    'CourtWall': compound_wall, 'CourtEntry': compound_gateway, 'CourtCabin': entry_cabin,
}
objects = []
for name, fn in families.items():
    for high in (True,False):
        m = Model(name, high)
        fn(m)
        objects.append(m.finish())

bpy.ops.export_scene.gltf(filepath=str(output), export_format='GLB', export_yup=True,
                          export_cameras=False, export_lights=False)
# Save an organised source scene. Presentation transforms are applied only
# after the export, whose origins must stay identical for runtime instances.
for obj in objects:
    i=list(families).index(obj.name.removesuffix('Mid'))
    obj.location.x=5*(i%5)
    obj.location.y=7*(i//5)+(24 if obj.name.endswith('Mid') else 0)
    obj['artwork'] = 'Original Ahmedabad reference frontage study. Reused CC0 atlas inputs.'
bpy.context.preferences.filepaths.save_version = 0
bpy.ops.wm.save_as_mainfile(filepath=str(blend), compress=True)
for obj in objects:
    print(obj.name, obj['triangles before welding'])
