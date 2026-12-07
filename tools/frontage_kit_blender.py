"""Build the original street-scale Ahmedabad frontage kit with Blender, Pillow and NumPy.

    python tools/frontage_kit_blender.py plastered_wall_02_diff_1k.jpg worn_concrete_floor_diff_1k.jpg frontage-raw.glb
    node tools/bus_pack.mjs frontage-raw.glb public/models/frontages.glb

Input photographs: Poly Haven, Plastered Wall 02 and Worn Concrete Floor (CC0), 1K diffuse. All models and
other material artwork are authored here. Dimensions are metres. The common face
is four metres wide; +X runs along the wall, +Z in the exported GLB faces the road.
"""
import math
import sys
import tempfile
from pathlib import Path

import bpy
import numpy as np
from PIL import Image

source, floor_source, output = map(Path, sys.argv[-3:])
bpy.ops.wm.read_factory_settings(use_empty=True)
work = tempfile.TemporaryDirectory()
n = 256
rng = np.random.default_rng(72041)
y, x = np.mgrid[0:n, 0:n] / n
photo = np.asarray(Image.open(source).convert('L').resize((n,n)), dtype=float)
grain = photo / photo.mean() - 1
floor_texture = np.asarray(Image.open(floor_source).convert('L').resize((n,n)),dtype=float)
stone = floor_texture / floor_texture.mean() - 1
# Original neutral PBR atlas. Repeated trims use individual UV islands with a gutter.
styles = [
    ('plaster', (196,181,155), .89, 0), ('limestone', (202,198,179), .82, 0),
    ('brick', (151,104,78), .91, 0), ('teak', (110,67,39), .64, 0),
    ('iron', (76,82,77), .55, .44), ('brass', (161,145,112), .42, .48),
    ('pane', (93,125,131), .27, .18), ('interior', (67,62,52), .82, 0),
    ('paint', (221,217,198), .67, .09), ('blind', (156,169,152), .59, .08),
    ('canvas', (168,100,67), .91, 0), ('tile', (147,142,129), .79, 0),
    ('terracotta', (147,76,50), .83, 0), ('pavement', (158,151,135), .86, 0),
    ('teal', (70,108,98), .66, .08), ('screen', (135,141,132), .63, .26),
]
ids = {a[0]:i for i,a in enumerate(styles)}
albedo = Image.new('RGB',(n*4,n*4)); orm = Image.new('RGB',albedo.size)
for i, (kind, col, rough, metal) in enumerate(styles):
    fine = rng.normal(0,.016,(n,n))
    run = (np.sin(x*68+np.sin(x*23)*4)*.5+.5)**12 * (.25+.75*y)
    if kind in ('plaster','limestone','tile','terracotta'):
        value = 1 + .87*grain + fine - .14*run
    elif kind == 'pavement':
        value = .96 + .18*np.clip(stone,-.65,.65) + .17*grain + fine*.65
    elif kind == 'brick':
        row = np.floor(y*9)
        v = np.minimum(np.mod(y*9,1),1-np.mod(y*9,1))
        u = np.minimum(np.mod(x*3+.5*(row%2),1),1-np.mod(x*3+.5*(row%2),1))
        joint = (v<.047)|(u<.016)
        value = 1+grain+fine + .15*joint + .08*np.sin(row*8+np.floor(x*3+.5*(row%2))*14)
    elif kind == 'teak':
        value = 1+.11*np.sin(x*147+np.sin(y*6+x*4)*4)+.062*np.sin(x*462+y*6)+grain*.53
    elif kind == 'pane':
        # Spatial variation in a coated pane, with a shaded interior and reflected sky.
        value = .64 + .64*(1-y)+.12*np.tanh((x*.62-y+.10)*8) + grain*.13
    elif kind == 'blind':
        value = .90+.14*np.cos(y*math.tau*26)+grain*.38-.10*run
    elif kind == 'canvas':
        value = 1+.055*np.cos(x*math.tau*44)+.035*np.sin(y*math.tau*68)+grain*.3
    elif kind == 'screen':
        hole = ((np.mod(x*27,1)-.5)**2 + (np.mod(y*27,1)-.5)**2)<.13
        value = 1-.68*hole+grain*.24
    else:
        value = 1+grain*.34+fine-.10*run
    rgb = np.clip(np.array(col)*value[:,:,None],0,255).astype('uint8')
    roughness = np.clip(rough*255+grain*24,30,252)
    orm_tile = np.stack([np.full_like(y,255),roughness,np.full_like(y,metal*255)],axis=2)
    origin = (i%4*n,i//4*n)
    albedo.paste(Image.fromarray(rgb),origin)
    orm.paste(Image.fromarray(orm_tile.astype('uint8')),origin)
def texture(name, picture, color=True):
    p = Path(work.name)/(name+'.jpg')
    picture.save(p,quality=87,subsampling=0)
    img = bpy.data.images.load(str(p)); img.name = name
    if not color: img.colorspace_settings.name = 'Non-Color'
    img.pack()
    node=mat.node_tree.nodes.new('ShaderNodeTexImage'); node.image=img
    return node
mat=bpy.data.materials.new('Frontage masonry, glazing and joinery')
mat.use_nodes=True
bs=mat.node_tree.nodes['Principled BSDF']; nodes=mat.node_tree.nodes; link=mat.node_tree.links.new
link(texture('Street finishes',albedo).outputs['Color'],bs.inputs['Base Color'])
separate=nodes.new('ShaderNodeSeparateColor')
link(texture('Street microsurface',orm,False).outputs['Color'],separate.inputs['Color'])
link(separate.outputs['Green'],bs.inputs['Roughness']); link(separate.outputs['Blue'],bs.inputs['Metallic'])

authored = {}

class Module:
    def __init__(self,name):
        self.name=name; self.points=[]; self.faces=[]; self.uv=[]; self.materials=[]
        authored[name]=self
    def face(self,points,material):
        self.materials.append(material)
        offset=len(self.points); self.points.extend((a,-c,b) for a,b,c in points)
        self.faces.append(tuple(range(offset,offset+len(points))))
        # Project along the most perpendicular axis, preserving the surface aspect ratio.
        p=np.asarray(points,dtype=float)
        normal=np.abs(np.cross(p[1]-p[0],p[2]-p[0]))
        axes=[(2,1),(0,2),(0,1)][int(np.argmax(normal))]
        uv=p[:,axes]; uv=uv-uv.min(0)
        span=np.maximum(uv.max(0),.001)
        # Long frame trims sample a strip; complete panes fill the tile.
        uv=uv/(span if material in ('pane','blind','screen') else max(span.max(),.36))
        if material=='pavement':
            # Individual setts are cut from different parts of the source scan.
            start=np.mod(np.abs(np.sin(p[0,0]*18 + p[0,2]*47 + np.array([2,7]))*4179),1)
            uv=uv*.43 + start*.54
        j=ids[material]; uv=(uv*.92+.04)/4
        self.uv.extend((j%4/4+a,1-(j//4+1)/4+b) for a,b in uv)
    def box(self,x0,x1,y0,y1,z0,z1,material):
        points=[(a,b,c) for c in (z0,z1) for b in (y0,y1) for a in (x0,x1)]
        for f in [(0,2,3,1),(4,5,7,6),(0,4,6,2),(1,3,7,5),(2,6,7,3),(0,1,5,4)]:
            self.face([points[i] for i in f],material)
    def solid(self,outline,front,back,material):
        # CCW outline in XY, as viewed from the road.
        a=[(x,y,front) for x,y in outline]; b=[(x,y,back) for x,y in outline]
        self.face(a,material); self.face(b[::-1],material)
        for j in range(len(a)):
            i=(j+1)%len(a); self.face([a[j],b[j],b[i],a[i]],material)
    def jar(self,x,y,z,r,h,body,lid):
        # Straight-sided glass or metal canister with an overhanging screw lid.
        for bottom,top,radius,material in [(y,y+h,r,body),(y+h,y+h+.035,r*1.065,lid)]:
            rim=[(x+radius*math.cos(i*math.tau/8),z+radius*math.sin(i*math.tau/8)) for i in range(8)]
            self.face([(a,top,c) for a,c in rim[::-1]],material)
            for j,(a,c) in enumerate(rim):
                aa,cc=rim[(j+1)%len(rim)]
                self.face([(a,bottom,c),(a,top,c),(aa,top,cc),(aa,bottom,cc)],material)
    def finish(self):
        mesh=bpy.data.meshes.new(self.name); mesh.from_pydata(self.points,[],self.faces)
        mesh.materials.append(mat); mesh.update()
        layer=mesh.uv_layers.new(name='Material islands')
        values=np.asarray(self.uv,dtype='float32').ravel()
        layer.data.foreach_set('uv',values)
        obj=bpy.data.objects.new(self.name,mesh); bpy.context.collection.objects.link(obj)

def sash(m,x0,x1,y0,y1,depth,wood=False):
    b=m.box; w=.057 if wood else .042; metal='teak' if wood else 'iron'
    b(x0,x1,y0,y1,depth,depth+.03,'pane')
    for x in [x0,(x0+x1)/2,x1-w]:
        b(x,x+w,y0,y1,depth+.028,depth+.085,metal)
    for h in [y0,y0+(y1-y0)*.72,y1-w]:
        b(x0,x1,h,h+w,depth+.03,depth+.092,metal)

def gallery(kind):
    m=Module(kind); b=m.box
    b(-2,2,.03,3.08,.015,.095,'plaster' if kind=='Loggia' else 'brick')
    sash(m,-1.68,1.64,.19,2.68,.104)
    b(-1.91,-1.68,.04,2.90,.092,.55,'limestone')
    b(1.64,1.9,.04,2.90,.092,.55,'limestone')
    b(-1.92,1.91,2.68,2.98,.092,.6,'limestone')
    if kind=='Loggia':
        # Chamfering the outer corners softens the cast balcony slab silhouette.
        a=[(-2,.03),(2,.03),(2,.92),(1.75,1.22),(-1.75,1.22),(-2,.92)]
        for yy0,yy1,matl in [(0,.15,'limestone'),(.15,.21,'tile')]:
            pts=[(i,yy1,j) for i,j in a]
            m.face(pts[::-1],matl)
            for k,(ax,az) in enumerate(a):
                bx,bz=a[(k+1)%len(a)];m.face([(ax,yy0,az),(ax,yy1,az),(bx,yy1,bz),(bx,yy0,bz)],matl)
        b(-1.74,1.74,.2,.57,1.09,1.215,'plaster')
        for yy in [.65,1.02]: b(-1.77,1.77,yy,yy+.052,1.12,1.18,'iron')
        for x in np.linspace(-1.72,1.72,10): b(x-.017,x+.017,.52,1.05,1.13,1.17,'iron')
        for x in [-1.72,1.72]:
            b(x-.035,x+.035,.99,1.05,.1,1.17,'iron')
        b(-2,2,2.98,3.07,.01,.9,'limestone')
    else:
        # Fixed brick side cheek and naturally shaded vertical screens.
        b(-2,2,.02,.22,.05,.62,'limestone')
        b(-1.94,-1.7,.18,2.86,.11,.71,'brick')
        for x in [1.02,1.35,1.68]: b(x,x+.105,.21,2.84,.13,.78,'terracotta')
        b(-2,2,2.89,3.06,.01,.83,'limestone')
    m.finish()

def ribbon():
    m=Module('Sunbreak');b=m.box
    b(-2,2,0,3.08,.01,.14,'limestone');sash(m,-1.87,1.87,.37,2.85,.15)
    b(-2,2,-.02,.30,.10,.62,'limestone')
    b(-2,2,.28,.33,.13,.64,'iron')
    for x in [-1.94,1.78]: b(x,x+.14,.30,2.99,.08,.72,'limestone')
    for h in [2.42,2.64,2.86]: b(-1.88,1.86,h,h+.061,.14,.67,'brass')
    m.finish()

def oriel():
    m=Module('TimberOriel');b=m.box
    # Stepped bracket consoles, turned timber pilasters and panelled shutters.
    for x in [-1.43,-.46,.46,1.43]:
        for j in range(3):
            w=.12+.035*j
            b(x-w,x+w,-.37+j*.13,-.22+j*.13,.05,.38+j*.19,'teak')
    b(-1.82,1.82,.015,.22,.06,.97,'teak')
    b(-1.91,1.91,.19,.29,.07,1.04,'brass')
    b(-1.77,1.77,.28,2.43,.12,.88,'teak')
    for x in [-1.14,0,1.14]:
        sash(m,x-.46,x+.46,.86,2.15,.89,True)
        b(x-.44,x+.44,.38,.77,.88,.938,'teal')
        b(x-.32,x+.32,.46,.68,.935,.965,'teak')
        # Pointed frame cut from two tapered scrolls.
        for side in [-1,1]:
            outline=[(x+side*a,y) for a,y in [(0,2.14),(.46,1.91),(.46,2.35),(0,2.35)]]
            m.solid(outline if side==1 else outline[::-1],1.025,.932,'teak')
    for x in [-1.72,-.57,.57,1.72]:
        for y0,y1,w in [(.27,.47,.105),(.47,1.87,.068),(1.87,2.05,.093),(2.05,2.23,.14),(2.23,2.39,.20)]:
            b(x-w,x+w,y0,y1,.89,1.04,'teak')
    b(-1.88,1.88,2.40,2.53,.05,1.07,'teak')
    for j in range(3):
        b(-1.9-j*.04,1.9+j*.04,2.49+j*.08,2.59+j*.08,.04,1.12+j*.09,'terracotta')
    m.finish()

def entrance():
    m=Module('OtlaDoor');b=m.box
    b(-1.79,1.79,.02,.23,.015,.52,'tile')
    b(-1.68,1.68,.23,.42,.015,.31,'limestone')
    b(-1.24,1.24,.41,2.76,.018,.07,'teak')
    for x in [-.56,.56]:
        b(x-.50,x+.50,.46,2.47,.075,.111,'teal')
        for h in [.60,1.47]:
            b(x-.38,x+.38,h,h+.65,.11,.145,'teak')
            b(x-.29,x+.29,h+.08,h+.56,.141,.158,'teal')
    for x in [-1.22,1.22]:
        b(x-.1,x+.1,.39,2.58,.07,.31,'teak')
        b(x-.18,x+.18,2.56,2.74,.05,.39,'teak')
    b(-1.42,1.42,2.74,2.93,.04,.41,'teak');m.finish()

def shop(name, shutter):
    m=Module(name);b=m.box
    b(-1.98,1.98,.035,3.08,.015,.10,'interior')
    for x in [-1.96,1.76]: b(x,x+.19,.035,3.05,.10,.48,'brick' if shutter else 'limestone')
    b(-1.98,1.98,.023,.095,.018,.53,'tile')
    if shutter:
        b(-1.72,1.73,.11,2.53,.105,.16,'blind')
        for x in [-1.75,1.69]: b(x,x+.067,.11,2.53,.145,.22,'iron')
        b(-1.76,1.76,.11,.17,.15,.21,'iron')
        # Sloping canvas with individual panels and a folded scalloped valance.
        for i in range(8):
            l=-2+i*.5; r=l+.5; canvas='canvas' if i%4 else 'paint'
            m.face([(l,2.76,.18),(l,2.43,1.15),(r,2.43,1.15),(r,2.76,.18)],canvas)
            m.solid([(l,2.44),(l,2.30),(l+.13,2.25),(r-.13,2.25),(r,2.30),(r,2.44)],1.16,1.13,canvas)
    else:
        # Cabinet display in front of a dark back wall; separate glazed door.
        sash(m,.62,1.72,.12,2.45,.19)
        for x in [-1.7,.44]: b(x,x+.06,.12,2.42,.33,.39,'brass')
        # An Ahmedabad textile counter: folded bolts on shelves, and three hanging
        # kurta silhouettes. Different selvedges and piled folds read from the street.
        for row,h in enumerate([.19,.73,1.27]):
            b(-1.64,-.38,h,h+.05,.14,.40,'teak')
            for j in range(3):
                left=-1.62+.405*j
                for layer in range(3):
                    yy=h+.052+.064*layer; shift=.015*((j+layer)%2)
                    colour=['teal','canvas','brick','paint','brass'][(row*5+j*7+layer)%5]
                    b(left+shift,left+.36+shift,yy,yy+.058,.16,.36+shift,colour)
                    b(left+.050,left+.066,yy+.004,yy+.054,.358+shift,.363+shift,'paint')
        for j in range(2):
            cx=-.13+j*.40; top=2.25-j*.085
            outline=[(cx-.16,top-.94),(cx+.16,top-.94),(cx+.105,top-.34),
                     (cx+.18,top-.31),(cx+.12,top-.10),(cx+.048,top-.04),
                     (cx,top-.10),(cx-.05,top-.04),(cx-.12,top-.1),
                     (cx-.18,top-.31),(cx-.105,top-.34)]
            m.solid(outline,.325,.28,'canvas' if j else 'teal')
            b(cx-.012,cx+.012,top-.25,top-.10,.326,.332,'brass')
        b(-.36,.5,2.31,2.34,.24,.32,'iron')
        b(.77,.81,.91,1.36,.265,.325,'brass')
        b(-1.95,1.96,2.46,2.60,.08,.91,'iron')
        b(-1.95,1.96,2.59,2.65,.08,.95,'brass')
    b(-1.96,1.96,2.48,3.11,.07,.26,'iron')
    m.finish()

def provisions():
    m=Module('KiranaShop');b=m.box
    b(-1.97,1.97,.015,3.08,.015,.09,'interior')
    for x in [-1.95,1.73]: b(x,x+.21,0,3.05,.09,.38,'plaster')
    b(-1.94,1.94,.016,.10,.1,.51,'tile')
    b(-1.63,.54,.10,.81,.10,.40,'teal')
    b(-1.68,.60,.81,.87,.09,.48,'limestone')
    for j in range(5):
        x=-1.45+j*.402
        m.jar(x,.867,.29,.138,.27+(j%2)*.08,['brass','terracotta','blind','teak','paint'][j],'iron')
    for row,h in enumerate([1.28,1.82]):
        b(-1.71,.51,h,h+.048,.09,.31,'teak')
        for j in range(8):
            x=-1.66+j*.265; top=h+.27+(j%3)*.053; colour=['teal','canvas','paint','brass','terracotta'][(j+row*3)%5]
            b(x,x+.210,h+.048,top,.13,.26,colour)
            b(x+.026,x+.187,h+.15,h+.20,.259,.265,'paint')
    sash(m,.68,1.70,.11,2.46,.18)
    b(-1.94,1.94,2.47,3.10,.06,.26,'teal')
    b(-1.95,1.95,2.41,2.49,.12,.78,'teal'); m.finish()

def condenser():
    m=Module('Condenser'); b=m.box
    b(-.46,.46,0,.57,.045,.43,'paint')
    b(-.385,.20,.064,.507,.431,.457,'screen')
    b(.245,.406,.13,.46,.431,.444,'blind')
    for x in [-.31,.31]: b(x-.032,x+.032,-.09,0,.012,.45,'iron')
    b(.47,.51,-.6,.39,.014,.072,'iron');m.finish()

def civic_seat():
    m=Module('CivicSeat'); b=m.box
    # The two chamfered cast-stone feet are wider at pavement level.
    for x in [-.71,.71]:
        m.solid([(x-.18,.016),(x+.18,.016),(x+.14,.35),(x+.09,.43),(x-.10,.43),(x-.16,.35)],.25,-.25,'limestone')
    for j in range(4):
        d=-.26+j*.141
        b(-1,1,.425,.49,d,d+.126,'teak')
    for x in [-.70,.70]: b(x-.03,x+.03,.43,.91,-.23,-.16,'iron')
    for h in [.66,.80]: b(-.99,.99,h,h+.105,-.235,-.15,'teak')
    m.finish()

def terrace():
    m=Module('WalkPavers')
    # An individual paver panel at four metres by two metres. Variations come
    # from the measured plaster grain and eight cut stone patterns in local UVs.
    m.face([(-2,0,1),(2,0,1),(2,0,-1),(-2,0,-1)],'tile')
    for row in range(6):
        start=-2-(.40 if row%2 else 0)
        while start<1.999:
            lo=max(-2,start)+.009; hi=min(2,start+.80)-.009
            z=-1+row/3
            if hi>lo:
                m.face([(lo,.009,z+.325),(hi,.009,z+.325),(hi,.009,z+.009),(lo,.009,z+.009)],
                       'pavement' if (row+round(start*5))%4 else 'tile')
            start+=.8
    m.finish()

def tree_pit():
    m=Module('TreePit')
    slices=24
    def ring(r,h,j):
        a=math.tau*j/slices
        return (r*math.sin(a),h,r*math.cos(a))
    # Slotted cast-iron sectors over an exposed soil well, flush with the pavers.
    m.face([ring(.78,0,j) for j in range(slices)],'interior')
    for i in range(slices):
        for r0,r1 in [(.36,.40),(.56,.60),(.73,.79)]:
            m.face([ring(r0,.015,i),ring(r0,.015,i+1),ring(r1,.015,i+1),ring(r1,.015,i)],'iron')
        m.face([ring(.39,.015,i),ring(.39,.015,i+.18),ring(.75,.015,i+.18),ring(.75,.015,i)],'iron')
    m.finish()

def neighbourhood_kit():
    """Build four-metre modules. Ground-floor frames stay on the wall line."""
    for name in ['SocietyGate','SplitBalcony','TowerBalcony','OfficeFins','InstitutionPorch',
                 'MillBay','BungalowBay','BazaarArch','StairScreen','RetailDisplay']:
        m=Module(name); b=m.box
        b(-1.98,1.98,.02,3.08,.012,.07,'brick' if name in ('MillBay','BazaarArch') else 'plaster')
        if name in ('SplitBalcony','TowerBalcony'):
            sash(m,-1.78,1.68,.24,2.78,.078)
            short=name=='SplitBalcony'; edge=.64 if short else 1.91
            b(-1.95,edge,.04,.19,.07,.96,'limestone')
            for h in [.39,.65,1.05]: b(-1.91,edge,h,h+.035,.89,.936,'iron')
            for j in range(6): 
                x=-1.9+(edge+1.87)*j/5; b(x,x+.035,.16,1.08,.86,.95,'iron')
            # Return both guards to the wall; the slab nose has a thin drip edge.
            for x in [-1.90,edge-.035]:
                for h in [.40,.67,1.05]: b(x,x+.033,h,h+.036,.19,.905,'iron')
                b(x,x+.04,.17,1.08,.23,.27,'iron')
            b(-1.94,edge,.08,.12,.953,.98,'plaster')
            if short:
                for j in range(7):
                    x=.74+j*.17;b(x,x+.081,.16,2.71,.15,.55,'terracotta')
            else:
                b(-2,2,2.85,3.05,.07,.92,'paint')
                b(-1.95,-1.72,.15,2.86,.06,.92,'limestone')
        elif name=='OfficeFins':
            sash(m,-1.94,1.94,.18,2.84,.10)
            for x in [-1.94,-.66,.64,1.91]:
                b(x,x+.065,.10,3.06,.14,.58,'iron')
            b(-2,2,2.87,3.01,.09,.35,'tile')
            b(-1.93,1.92,.77,.81,.105,.138,'iron')
            for x in [-1.92,1.84]:
                b(x,x+.07,2.51,2.78,.11,.41,'iron')
        elif name=='BungalowBay':
            for x in [-1.63,.27]:
                sash(m,x,x+1.37,.82,2.42,.13,True)
                for k in range(6):b(x+.08+k*.23,x+.103+k*.23,.82,2.37,.24,.26,'iron')
                b(x-.12,x+1.49,2.47,2.60,.06,.65,'terracotta')
            b(-1.98,1.98,0,.34,.07,.20,'limestone')
        elif name in ('InstitutionPorch','BazaarArch'):
            sash(m,-1.57,1.57,.14,2.69,.09,name=='BazaarArch')
            for x in [-1.83,1.53]:
                b(x,x+.30,.03,2.86,.10,.62,'limestone')
                b(x-.09,x+.39,2.48,2.65,.1,.72,'terracotta')
            if name=='BazaarArch':
                outline=[(-1.76,2.98),(1.76,2.98),(1.76,1.79)]+[(1.74*math.cos(a*math.pi/14),1.79+.92*math.sin(a*math.pi/14)) for a in range(15)]+[(-1.76,1.79)]
                m.solid(outline,.49,.18,'limestone')
            else:
                b(-1.98,1.98,2.78,3.04,.05,1.12,'limestone')
                for i in range(3):b(-1.54,1.54,0,.08*(i+1),.08,.64-i*.17,'pavement')
        elif name=='MillBay':
            b(-1.83,1.25,.10,2.37,.09,.16,'screen')
            for h in np.arange(.16,2.36,.16):b(-1.82,1.24,h,h+.032,.15,.20,'iron')
            for x in [-1.89,1.28]:b(x,x+.09,0,2.88,.14,.3,'iron')
            sash(m,-1.78,1.78,2.57,2.96,.11)
        elif name=='StairScreen':
            sash(m,-1.79,1.79,.26,2.77,.09)
            for j in range(8):
                h=.32+j*.28;b(-1.83,1.83,h,h+.11,.14,.53,'terracotta')
        elif name=='SocietyGate':
            b(-1.5,1.5,.02,2.64,.09,.16,'interior')
            for j in range(14):
                x=-1.38+j*.21;b(x,x+.038,.12,1.88,.18,.23,'iron')
            for h in [.18,1.64]:b(-1.45,1.45,h,h+.07,.18,.25,'iron')
            b(-2,2,2.62,2.83,.08,.75,'tile')
            for x in [-1.73,1.50]:b(x,x+.23,.02,2.63,.08,.51,'brick')
        else:
            sash(m,-1.88,1.88,.13,2.67,.12)
            for j in range(6):
                x=-1.7+j*.46;b(x,x+.32,.3,.48+.18*(j%3),.20,.34,'teak' if j%2 else 'canvas')
            b(-1.99,1.99,2.70,3.05,.07,.53,'teal')
        m.finish()
    # The two low-poly proxies keep the projecting cornice at medium distances.
    for name in ['EavesProxy','BladeProxy']:
        m=Module(name);m.box(-1.98,1.98,2.83,3.01,.04,.64,'limestone')
        if name=='BladeProxy':m.box(-1.91,-1.77,.08,2.83,.04,.59,'iron')
        m.finish()

def bake_elevations(file):
    # Orthographic colour and recess shadows derived from the actual authored kit.
    from PIL import ImageDraw
    models=['BungalowBay','Loggia','RetailDisplay','OfficeFins','ArcadeShop','TimberOriel','TowerBalcony','SplitBalcony',
            'MillBay','KiranaShop','InstitutionPorch','BrickBay','BazaarArch','StairScreen','CanvasShutter','SocietyGate']
    sheet=Image.new('RGB',(1024,1024))
    for tile,name in enumerate(models):
        module=authored[name]; pix=Image.new('RGB',(240,240),(189,176,154)); draw=ImageDraw.Draw(pix)
        def xyz(i):
            x,z,y=module.points[i];return x,y,-z
        for idx,face in sorted(enumerate(module.faces),key=lambda item:sum(xyz(i)[2] for i in item[1])/len(item[1])):
            pts=[xyz(i) for i in face];depth=sum(p[2] for p in pts)/len(pts)
            coords=[((x+2)*60,(3.1-y)*240/3.1) for x,y,z in pts]
            code=module.materials[idx]; color=styles[ids[code]][1]
            if depth>.28:
                draw.polygon([(x+depth*3,y+depth*8) for x,y in coords],fill=(112,107,99))
            draw.polygon(coords,fill=tuple(round(c*(.91+.06*min(1,depth))) for c in color))
        # Extend edge texels into the eight-pixel mip gutters.
        padded=np.pad(np.asarray(pix),((8,8),(8,8),(0,0)),mode='edge')
        sheet.paste(Image.fromarray(padded),((tile%4)*256,(tile//4)*256))
    sheet.save(file,quality=92,method=6)

gallery('Loggia'); gallery('BrickBay'); ribbon(); oriel(); entrance()
shop('ArcadeShop',False); shop('CanvasShutter',True); provisions(); condenser(); civic_seat(); terrace(); tree_pit()
neighbourhood_kit()
bake_elevations(output.with_name("elevations.webp"))
bpy.ops.export_scene.gltf(filepath=str(output.absolute()),export_format='GLB',
                         export_yup=True,export_texcoords=True,export_normals=True)
