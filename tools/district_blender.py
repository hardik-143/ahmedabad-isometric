"""Build the original Ahmedabad district kit in Blender 4.5 (Python 3.11 + bpy).
python tools/district_blender.py /tmp/district.glb
node tools/bus_pack.mjs /tmp/district.glb public/models/district.glb
Coordinates are metres. Blender X is the front of a cart or shop, Z is up.
All surfaces, profiles and palette variations are authored here.
"""
import math
import random
import sys
import bpy
from mathutils import Vector

bpy.ops.wm.read_factory_settings(use_empty=True)
TAU = 2 * math.pi
random.seed(1884)


def linear(value):
    v = value / 255
    return v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4


def rgba(hex_value):
    return tuple(linear(int(hex_value[i:i + 2], 16)) for i in (0, 2, 4)) + (1,)


def material(name, rough, metal):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    m.use_backface_culling = True
    tree = m.node_tree
    bs = tree.nodes.get('Principled BSDF')
    bs.inputs['Roughness'].default_value = rough
    bs.inputs['Metallic'].default_value = metal
    col = tree.nodes.new('ShaderNodeVertexColor')
    col.layer_name = 'Pigment'
    tree.links.new(col.outputs['Color'], bs.inputs['Base Color'])
    return m


materials = [material('Mineral and timber', .75, .0), material('Brushed alloy', .36, .56),
             material('Cotton canvas', .88, .0), material('Enamel', .41, .12)]
STONE, METAL, FABRIC, PAINT = range(4)
steel, tin, dark, timber, brass = '616c6a', 'b2b4a7', '343b38', '895d3b', 'bd9760'
linen, clay, teal, bark = 'dbccae', 'ab7054', '477976', '624331'


class Model:
    def __init__(self):
        self.verts, self.faces, self.face_info = [], [], []

    def patch(self, coords, faces, color, mat=STONE, smooth=False):
        offset = len(self.verts)
        self.verts.extend(coords)
        for f in faces:
            self.faces.append(tuple(offset + i for i in f))
            self.face_info.append((mat, rgba(color), smooth))

    def quad(self, a, b, c, d, color, mat=STONE):
        self.patch([a, b, c, d], [(0, 1, 2, 3)], color, mat)

    def box(self, x, y, z, dx, dy, dz, color, mat=STONE):
        p = [(x + i*dx/2, y + j*dy/2, z + k*dz/2)
             for k in (-1, 1) for j in (-1, 1) for i in (-1, 1)]
        self.patch(p, [(0,2,3,1),(4,5,7,6),(0,1,5,4),(1,3,7,5),(3,2,6,7),(2,0,4,6)], color, mat)

    def tube(self, start, end, r, color, mat=METAL, sides=8, r2=None):
        a, b = Vector(start), Vector(end)
        n = (b-a).normalized()
        u = n.cross(Vector((0,1,0)) if abs(n.y) < .9 else Vector((0,0,1))).normalized()
        v = n.cross(u)
        pts = [tuple(p + (u*math.cos(TAU*i/sides) + v*math.sin(TAU*i/sides))*rr)
               for p, rr in ((a, r), (b, r if r2 is None else r2)) for i in range(sides)]
        faces = [(i,(i+1)%sides,(i+1)%sides+sides,i+sides) for i in range(sides)]
        self.patch(pts, faces, color, mat, True)
        self.patch(pts, [tuple(reversed(range(sides))),tuple(range(sides,sides*2))], color, mat)

    def lathe(self, x, y, profile, color, mat, sides=20):
        pts = [(x+r*math.cos(TAU*i/sides),y+r*math.sin(TAU*i/sides),z) for z,r in profile for i in range(sides)]
        fs = [(k*sides+i,k*sides+(i+1)%sides,(k+1)*sides+(i+1)%sides,(k+1)*sides+i)
              for k in range(len(profile)-1) for i in range(sides)]
        self.patch(pts, fs, color, mat, True)

    def finish(self, name):
        me = bpy.data.meshes.new(name)
        me.from_pydata(self.verts, [], self.faces)
        me.update()
        for m in materials:
            me.materials.append(m)
        attr = me.color_attributes.new(name='Pigment', type='BYTE_COLOR', domain='CORNER')
        for poly, (mat, col, smooth) in zip(me.polygons, self.face_info):
            poly.material_index, poly.use_smooth = mat, smooth
            for k in poly.loop_indices:
                attr.data[k].color = col
        ob = bpy.data.objects.new(name, me)
        bpy.context.collection.objects.link(ob)


def wheel(m, x, y, z, r):
    count = 20
    for radius, width, color, mat in [(r,.032,'343836',STONE),(r-.035,.013,tin,METAL)]:
        pts=[]
        for i in range(count):
            a=TAU*i/count
            for k in range(5):
                b=TAU*k/5
                rr=radius+width*math.cos(b)
                pts.append((x+width*math.sin(b), y+rr*math.cos(a), z+rr*math.sin(a)))
        fs=[(i*5+k,((i+1)%count)*5+k,((i+1)%count)*5+(k+1)%5,i*5+(k+1)%5)
            for i in range(count) for k in range(5)]
        m.patch(pts,fs,color,mat,True)
    for i in range(10):
        a=TAU*i/10+.09
        m.tube((x+.017,y,z),(x,y+(r-.042)*math.cos(a),z+(r-.042)*math.sin(a)),.007,steel,METAL,4)
    m.tube((x-.08,y,z),(x+.064,y,z),.06,steel)


def shade(m, color, arch):
    # An awning cut from alternating sewn panels. Raised central ridge, tension
    # folds and a scalloped valance at both service faces, with visible underside.
    span=1.68
    def p(i,j):
        t=i/18;u=j/6
        return -1.19+u*2.60,-span+2*span*t,2.59+arch*math.sin(u*math.pi)-.07*math.sin(t*math.pi)+.024*math.cos(t*TAU*9)
    for i in range(18):
        col=color if i % 3 else linen
        for j in range(6):
            a,b,c,d=p(i,j),p(i,j+1),p(i+1,j+1),p(i+1,j)
            m.quad(a,b,c,d,col,FABRIC)
            m.quad(d,c,b,a,'b7a78a' if i%3==0 else color,FABRIC)
        for j in (0,6):
            a,b=p(i,j),p(i+1,j)
            a1=(a[0],a[1],a[2]-.10)
            b1=(b[0],b[1],b[2]-.10)
            mid=((a[0]+b[0])/2,(a[1]+b[1])/2,(a[2]+b[2])/2-.17)
            pts=[a,b,b1,mid,a1]
            m.patch(pts,[tuple(range(5))],col,FABRIC)
            m.patch(list(reversed(pts)),[tuple(range(5))],col,FABRIC)
    for y in (-1.45,1.45):
        for x in (-.78,.86):
            m.tube((x,y,.82),(x,y,2.69),.028,steel)
            m.tube((x,y,2.18),(x+(.36 if x>0 else -.24),y,2.60),.016,tin)
        for j in range(6):
            a,b=p(0,j),p(0,j+1)
            m.tube((a[0],y,a[2]-.05),(b[0],y,b[2]-.05),.02,steel)


def kettle(m, x, y, z, r):
    m.lathe(x,y,[(z, r*.68),(z+.04,r*.92),(z+.20,r),(z+.26,r*.8),(z+.28,r*.6),
                 (z+.30,r*.64),(z+.31,.02)],tin,METAL)
    m.tube((x+r*.78,y,z+.09),(x+r*1.5,y,z+.24),r*.30,tin,r2=r*.18)
    for k in range(10):
        def pt(j):
            a=math.pi*j/10
            return x-r*.08,y+math.cos(a)*r*.85,z+.25+.15*math.sin(a)
        m.tube(pt(k),pt(k+1),.014,dark)


def cart(name, kind, stripe):
    m=Model()
    for y in (-1.06,1.06):
        m.tube((-.7,y,.39),(.98,y,.39),.024,steel)
        for x in (-.70,.98):
            wheel(m,x,y,.39,.355)
    for x in (-.68,.91):
        m.box(x,0,.66,.075,2.85,.10,timber)
        m.box(x,0,.80,.09,2.97,.07,dark)
    # Service counter is narrow enough for the animated cook at x=.2.
    m.box(.74,0,.81,.53,2.90,.10,dark)
    m.box(.80,0,.97,.51,2.90,.34,stripe,PAINT)
    m.box(.80,0,1.19,.62,3.03,.10,tin,METAL)
    m.box(.87,0,1.21,.55,2.89,.03,'bbc0b6',METAL)
    for y in (-1.27,-.74,-.19,.37,.94,1.31):
        m.box(1.067,y,.97,.018,.025,.33,brass,METAL)
    m.box(-.7,0,.92,.35,2.8,.50,timber)
    for i in range(12):
        m.box(-.886,-1.32+i*.24,.92,.02,.22,.48,[timber,'94714e','9b7652'][i%3])
    m.box(-.70,0,1.20,.45,2.96,.06,tin,METAL)
    for y in (-1.32,1.32):
        m.tube((-.72,y,1.21),(-.72,y,2.07),.024,steel)
        m.tube((-.7,y,1.56),(-.45,y,1.74),.017,steel)
    m.box(-.68,0,1.73,.38,2.78,.045,timber)
    for i in range(9):
        y=-1.12+i*.28
        col=['9a4833','b38d53','697141','80543c'][i%4]
        m.lathe(-.66,y,[(1.76,.083),(1.78,.095),(1.95,.095),(1.97,.08),(1.98,.0)],col,PAINT,12)
        m.lathe(-.66,y,[(1.96,.097),(1.985,.097),(1.99,0)],tin,METAL,12)
    if kind=='tawa':
        m.lathe(.77,-.45,[(1.24,.28),(1.29,.31),(1.31,.31),(1.34,.59),(1.365,.6),(1.35,0)],'41433d',METAL,28)
        for i in range(6):
            a=i*TAU/6
            x=.78+math.cos(a)*.24; y=-.47+math.sin(a)*.14
            m.lathe(x,y,[(1.365,.11),(1.385,.12),(1.42,.10),(1.43,.03)],'b67842',STONE,12)
    elif kind=='ice':
        m.box(.77,-.42,1.43,.43,1.00,.37,'d2caba',PAINT)
        for side in (-1,1):m.box(.77,-.42+side*.25,1.63,.48,.49,.035,teal,PAINT)
        for y in (.50,.94):m.lathe(.75,y,[(1.24,.15),(1.28,.17),(1.55,.15),(1.59,.09),(1.63,0)],'b88c67',STONE,14)
    else:
        kettle(m,.76,-.72,1.24,.17)
        m.lathe(.76,-.13,[(1.24,.18),(1.3,.2),(1.62,.2),(1.65,.17),(1.68,0)],tin,METAL)
    for j in range(4):
        y=.40+j*.19
        m.lathe(-.57,y,[(1.23,.053),(1.39,.064),(1.405,.068),(1.407,.046),(1.385,.043)],'bd9d73',STONE,10)
    # Hand-painted framed sign hangs between two poles; lettering goes on as a shared in-game atlas.
    for x in (-.90,1.02):
        m.box(x,0,2.31,.055,2.83,.43,timber)
        m.box(x,0,2.09,.09,2.91,.035,brass,METAL)
    shade(m,stripe,.23 if kind=='ice' else .43)
    m.finish(name)


def shop():
    m=Model()
    # Carved pol-house oriel, above an existing solid wall; X=outward.
    m.box(.17,0,.05,.51,3.10,.19,'816447')
    for y in (-1.18,-.48,.48,1.18):
        a=(.02,y,-.63); b=(.49,y,-.01)
        m.tube(a,b,.077,bark,STONE,8,r2=.10)
        m.box(.13,y,-.40,.30,.21,.12,timber)
    m.box(.20,0,.25,.50,2.86,.40,timber)
    m.box(.35,0,.58,.25,2.88,.24,'79563f')
    for y in (-1.36,-.51,.51,1.36):
        # Turned uprights with brass-colored collars and a flared capital.
        p=[(.09,.092),(.23,.12),(.32,.081),(.45,.11),(.51,.075),(1.48,.052),(1.65,.10),(1.74,.15)]
        m.lathe(.43,y,p,'a57b51',STONE,10)
    for y in (-.92,0,.92):
        m.box(.060,y,1.02,.10,.80,1.43,'3d4641')
        for k in range(9):
            m.box(.122,y, .53+k*.123,.035,.73,.072,'7b8a79',PAINT)
    for i in range(13):
        y=-1.30+i*.214
        m.box(.481,y,.32,.055,.08,.31,'b28760')
    for z,width,height in [(1.72,2.95,.10),(1.85,3.11,.12),(1.98,3.34,.12)]:
        m.box(.25,0,z,.76,width,height,timber)
    for i in range(15):
        m.box(.601,-1.52+i*.215,1.81,.08,.09,.091,'b69a76')
    for i in range(12):
        y=-1.70+i*.288
        a,b,c,d=(.04,y,2.22),(.87,y,1.97),(.87,y+.29,1.97),(.04,y+.29,2.22)
        m.quad(a,b,c,d, ['8b5b47','9f7055','93644e'][i%3])
    m.finish('Oriel')


def chair():
    m=Model()
    # Molded monobloc with a bowed, open slat back and splayed tapered legs.
    m.box(.015,0,.424,.42,.43,.052,'ffffff',PAINT)
    for x in (-.16,.17):
        for y in (-.174,.174):
            m.tube((x*1.32,y*1.17,.019),(x,y,.423),.024,'e0e0dd',PAINT,6,r2=.035)
    for y in (-.202,.202):
        m.tube((-.176,y,.40),(-.250,y,.844),.025,'ffffff',PAINT,7)
        m.tube((.088,y,.428),(.088,y,.592),.020,'ffffff',PAINT,7)
        m.tube((.089,y,.593),(-.201,y,.611),.025,'ffffff',PAINT,7)
    for i in range(7):
        y=-.172+i*.057
        bow=.023*(1-(y/.18)**2)
        m.tube((-.164-bow,y,.436),(-.251-bow,y,.836),.018,'ffffff',PAINT,6,r2=.023)
    for k in range(8):
        def pt(j):
            y=-.202+j*.0505
            return -.248-.028*(1-(y/.202)**2),y,.825+.024*(1-(y/.202)**2)
        m.tube(pt(k),pt(k+1),.030,'ffffff',PAINT)
    m.finish('DiningChair')


def fan():
    m=Model()
    for stem in range(3):
        theta=TAU*stem/3
        base=Vector((.10*math.cos(theta),.10*math.sin(theta),0))
        end=base+Vector((.08*math.cos(theta),.08*math.sin(theta), .66+stem*.14))
        m.tube(base,end,.057,'7f7752',STONE,8,r2=.036)
        for k in range(5):
            a=theta+TAU*k/5
            axis=Vector((math.cos(a),math.sin(a),.21+.14*(k%3)))
            side=Vector((-math.sin(a),math.cos(a),0))
            center=end+axis*.32
            m.tube(end,center,.014,'788246',STONE,5)
            for j in range(12):
                t0=-1.1+2.2*j/12;t1=t0+2.2/12;tm=(t0+t1)/2
                def leaf(t,r,h):
                    return center+(axis*math.cos(t)+side*math.sin(t))*r+Vector((0,0,h))
                reach=.35+.09*math.cos(tm)+.015*math.sin(4*j)
                valley=leaf(t0,reach*.71,.16);tip=leaf(tm,reach,.18+.08*math.cos(tm))
                fold=leaf(tm,.25,.21);nextval=leaf(t1,reach*.71,.16)
                pts=[center,valley,tip,fold,nextval]
                for indices,col in [((0,1,3),'778847'),((1,2,3),'869453'),((0,3,4),'637a48'),((3,2,4),'72874c')]:
                    m.patch([pts[q] for q in indices],[(0,1,2)],col)
                    m.patch([pts[q] for q in reversed(indices)],[(0,1,2)],col)
    m.finish('FanPalm')
    
def goldsmith():
    # Retained shopfront on the closed bullion-market elevations. Width 3.3 m.
    m=Model()
    m.box(.13,0,1.44,.25,3.18,2.84,'a28b6b')
    m.box(.26,0,1.36,.08,2.79,2.59,'626e69',PAINT)
    for k in range(26):
        z=.16+k*.093
        m.quad((.313,-1.36,z),(.313,1.36,z),(.327,1.36,z+.033),(.327,-1.36,z+.033),'869084',METAL)
        m.quad((.327,-1.36,z+.033),(.327,1.36,z+.033),(.312,1.36,z+.064),(.312,-1.36,z+.064),'6c786e',METAL)
    for y in (-1.46,1.46):
        m.box(.27,y,1.55,.24,.18,3.02,'966d4a')
        for z in (.33,2.42,2.51):
            m.box(.295,y,z,.25,.26,.065,'bf9468')
    m.box(.285,0,2.87,.26,3.22,.46,'62543f')
    m.box(.303,0,3.16,.46,3.45,.11,'a99271')
    m.box(.315,0,.064,.55,3.38,.128,'9d9381')
    m.box(.34,0,.85,.046,.32,.12,'424943',METAL)
    m.finish('GoldsmithFront')


def plume():
    # Frangipani bears succulent branch tips and individual elongated,
    # rounded leaves grouped at each fork. Small white flowers have five petals.
    m=Model()
    rnd=random.Random(417)
    tips=[]
    def fork(p,d,r,stage):
        q=p+d
        m.tube(p,q,r,'998776',STONE,8,r2=r*.68)
        if stage:
            turn=math.atan2(d.y,d.x)
            for sign in (-1,1):
                a=turn+sign*rnd.uniform(.38,1.14)
                v=Vector((math.cos(a)*rnd.uniform(.20,.30),math.sin(a)*rnd.uniform(.20,.30),rnd.uniform(.19,.36)))
                fork(q,v,r*.61,stage-1)
        else:tips.append(q)
    for i in range(4):
        a=i*TAU/4+.31
        fork(Vector((.06*math.cos(a),.06*math.sin(a),0)),Vector((.26*math.cos(a),.26*math.sin(a),.55+i*.075)),.048,2)
    colors=['627b46','71894d','7e9154','526e44','76884d']
    for k,tip in enumerate(tips):
        for j in range(8):
            a=TAU*j/8+rnd.uniform(-.26,.26)
            front=Vector((math.cos(a),math.sin(a),0)); side=Vector((-math.sin(a),math.cos(a),0))
            length=rnd.uniform(.23,.42); width=.048+rnd.random()*.015; dip=rnd.uniform(.06,.17)
            line=[tip+front*(length*t)+Vector((0,0,.11*math.sin(math.pi*t)-dip*t)) for t in (0,.32,.76,1)]
            pts=[line[0],line[1]+side*width,line[2]+side*width*.72,line[3],line[2]-side*width*.72,line[1]-side*width,
                 line[1]+Vector((0,0,.016)),line[2]+Vector((0,0,.013))]
            faces=[(0,6,1),(1,6,7,2),(2,7,3),(0,5,6),(5,4,7,6),(4,3,7)]
            m.patch(pts,faces,colors[(k+j)%len(colors)])
            m.patch(list(pts),[tuple(reversed(f)) for f in faces],colors[(k+j+2)%len(colors)])
        if k%3==0:
            for j in range(5):
                a=TAU*j/5
                f=Vector((math.cos(a),math.sin(a),.22)); side=Vector((-f.y,f.x,0))
                center=tip+Vector((0,0,.065))
                m.patch([center,center+f*.056-side*.020,center+f*.08,center+f*.054+side*.021],[(0,1,2,3)],'e8ddbc')
    m.finish('Frangipani')


def court_bay(name, variant):
    # 1:1 module for a 44.32 m six-storey surveyed south elevation near Patang.
    # The frame stands proud of recessed glazing with actual jambs and sunshades.
    m=Model();w=math.hypot(44.2,3.3)/8
    for floor in range(6):
        z=floor*3.1
        m.box(.055,0,z+1.53,.11,w-.008,3.08,['c3b89e','beae95'][variant])
        m.box(.18,w/2-.22,z+1.54,.33,.43,3.08,'cfc5b0')
        m.box(.12,-w/2+.08,z+1.54,.23,.15,3.08,'b6a58d')
        m.box(.23,0,z+.10,.44,w,.20,'a19380')
        if not floor:
            m.box(.117,0,z+1.52,.09,w-.68,2.70,'44574e')
            for j in range(4):
                y=-w/2+.61+j*(w-1.08)/3
                m.box(.173,y,1.47,.055,.047,2.65,'63665c',METAL)
            m.box(.188,0,2.47,.068,w-.73,.085,'77796e',METAL)
            m.box(.28,0,2.86,.21,w-.50,.47,'816d55')
            m.box(.29,0,.11,.47,w-.48,.18,'adac97')
            for y in (-1.52,1.52):
                m.box(.21,y,.92,.07,.035,.42,brass,METAL)
            continue
        m.box(.124,0,z+1.66,.10,w-.78,1.88,'50686a',PAINT)
        for j in range(4):
            y=-w*.5+.59+j*(w-1.18)/3
            m.box(.197,y,z+1.64,.08,.05,1.9,'4b5855',METAL)
        m.box(.19,0,z+2.25,.072,w-.74,.045,'535b55',METAL)
        m.box(.37,0,z+.64,.70,w-.65,.13,'ac947b')
        m.box(.38,0,z+2.75,.75,w-.47,.13,'d0c1a9')
        if variant and floor in (1,2,4,5):
            for j in range(7):
                y=-w*.5+.59+j*.199
                m.box(.38,y,z+1.66,.31,.064,1.97,'9c7256')
        else:
            for y in (-w*.5+.60,w*.5-.61):
                m.box(.28,y,z+1.66,.34,.11,2.0,'b7a58d')
        # Row of terracotta ventilating blocks in the sill, under the deep chajja.
        if floor%2==variant:
            for j in range(13):
                m.box(.115,-w*.40+j*(w*.80)/12,z+.39,.022,.23,.105,'937c66')
    m.box(.40,0,3.20,.76,w,.15,'8a8776')
    m.box(.59,0,3.37,1.04,w,.18,'cec1a5')
    m.box(.31,0,18.58,.56,w,.13,'cfc5b2')
    m.finish(name)


cart('TeaLari','tea',teal)
cart('TawaLari','tawa','99543e')
cart('KulfiLari','ice','917543')
court_bay('CourtBay',0)
court_bay('CourtScreen',1)
shop()
goldsmith()
chair()
fan()
plume()
bpy.ops.export_scene.gltf(filepath=sys.argv[-1],export_format='GLB',export_animations=False,
                          export_yup=True,export_extras=False)
