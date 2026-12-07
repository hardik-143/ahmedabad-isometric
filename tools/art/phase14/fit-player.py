"""Fit MakeHuman body, garments and facial targets in the Ch12 motion rig's bind space.

Run in Blender 4.5 LTS or its bpy distribution. The source scene contains the new
sculpt-compatible meshes on the existing rig. The uncompressed GLB is passed to
pack-player.mjs to preserve the original runtime rig and animation identifiers.
"""
from collections import defaultdict
import io
import json
from pathlib import Path
import sys
import zipfile

import bpy
from mathutils import Vector
import numpy as np

args = sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else sys.argv[1:]
source, archive, rig_file, bind_file, work = map(Path, args[:5])
resident = len(args) == 6 and args[-1] == 'resident'
female = len(args) == 6 and args[-1] == 'female'
mesh_prefix = 'Ch21_' if female else 'Ch12_'
work.mkdir(parents=True, exist_ok=True)
pack = zipfile.ZipFile(archive)
rig = {k: np.array(v) for k, v in json.loads(rig_file.read_text()).items()}


def read_obj(text):
    vertices, uvs, faces, face_groups = [], [], [], []
    group = 'default'
    for ln in text.splitlines():
        f = ln.split()
        if not f:
            continue
        if f[0] == 'v':
            vertices.append([float(x) for x in f[1:4]])
        elif f[0] == 'vt':
            uvs.append([float(x) for x in f[1:3]])
        elif f[0] == 'g':
            group = f[1]
        elif f[0] == 'f':
            faces.append([tuple(int(k)-1 for k in x.split('/')[:2]) for x in f[1:]])
            face_groups.append(group)
    return np.array(vertices), uvs, faces, face_groups


def read_target(name, count):
    result = np.zeros((count, 3))
    for line in (source/name).read_text().splitlines():
        if line and line[0].isdigit():
            i, *delta = line.split()
            result[int(i)] = delta
    return result


points, skin_uv, skin_faces, groups = read_obj((source/'base.obj').read_text())
shape = read_target('female.target' if female else 'male.target', len(points))
if resident:
    shape = shape*.63 + read_target('male-old.target',len(points))*.37
native = points + shape
blink = read_target('eye-left-closure.target', len(points)) + read_target('eye-right-closure.target', len(points))
marker_ids = defaultdict(set)
for face, group in zip(skin_faces, groups):
    if group.startswith('joint-'):
        marker_ids[group.removeprefix('joint-')].update(i for i, _ in face)
markers = {k: native[sorted(v)].mean(0) for k, v in marker_ids.items()}
skin_faces = [f for f, g in zip(skin_faces, groups) if g == 'body']
matches = {}
warps = {}


def segment(name, marker_a, marker_b, to_a, to_b, twist=None):
    a, b = markers[marker_a], markers[marker_b]
    c, d = rig[to_a], rig[to_b]
    origin = b-a
    destination = d-c
    axis = origin / np.linalg.norm(origin)
    rotate = Vector(origin.tolist()).rotation_difference(Vector(destination.tolist()))
    if twist is not None:
        moved = twist @ Vector(origin.tolist())
        rotate = moved.rotation_difference(Vector(destination.tolist())) @ twist.to_quaternion()
    ratio = np.linalg.norm(destination) / np.linalg.norm(origin)
    linear = np.array(rotate.to_matrix()) @ (np.eye(3)*.100 + np.outer(axis,axis)*(ratio-.100))
    warps[name] = (linear, c-linear@a)


def map_warp(name, bone, warp=None):
    matches[name] = bone, warp or bone


for letter, side in [('l', 'Left'), ('r', 'Right')]:
    first = f'{letter}-'
    def limb(bone, a, b, target_end):
        segment(side+bone, first+a, first+b, side+bone, side+target_end)
    limb('Arm', 'shoulder', 'elbow', 'ForeArm')
    limb('ForeArm', 'elbow', 'hand', 'Hand')
    limb('UpLeg', 'upper-leg', 'knee', 'Leg')
    limb('Leg', 'knee', 'ankle', 'Foot')

    # Construct the palm's roll from the across-knuckles line as well as the
    # wrist-to-knuckle axis. A shortest-arc swing alone twists the fingers.
    def frame(forward, cross):
        f = forward / np.linalg.norm(forward)
        n = np.cross(f, cross)
        n /= np.linalg.norm(n)
        return np.column_stack([f, np.cross(n, f), n])
    a, b = markers[first+'hand'], markers[first+'finger-3-1']
    cross = markers[first+'finger-2-1']-markers[first+'finger-5-1']
    c, d = rig[side+'Hand'], rig[side+'HandMiddle1']
    across = rig[side+'HandIndex1']-rig[side+'HandPinky1']
    hand_frame = frame(d-c, across) @ frame(b-a, cross).T
    hand_axis = (b-a) / np.linalg.norm(b-a)
    hand_scale = np.linalg.norm(d-c) / np.linalg.norm(b-a)
    hand_matrix = hand_frame @ (np.eye(3)*.098 + np.outer(hand_axis,hand_axis)*(hand_scale-.098))
    warps[side+'Hand'] = hand_matrix, c-hand_matrix@a
    for number, finger in enumerate(['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'], 1):
        for joint in range(1, 4):
            bone = side+'Hand'+finger+str(joint)
            a0 = first+f'finger-{number}-{joint}'
            b0 = first+f'finger-{number}-{joint+1}'
            from mathutils import Matrix
            segment(bone, a0, b0, bone, side+'Hand'+finger+str(joint+1), Matrix(hand_frame.tolist()))
            map_warp(f'finger{number}-{joint}.{letter.upper()}', bone)
    for obj in ('wrist', 'metacarpal1', 'metacarpal2', 'metacarpal3', 'metacarpal4'):
        map_warp(obj+'.'+letter.upper(), side+'Hand')
    for obj in ('foot', *[f'toe{i}-{j}' for i in range(1,6) for j in range(1,4)]):
        map_warp(obj+'.'+letter.upper(), side+('Foot' if obj=='foot' else 'ToeBase'), side+'Sole')
    ankle = markers[first+'ankle']
    matrix = np.diag([.10,.104,.105])
    floor = native[[i for ring in skin_faces for i,_ in ring], 1].min()
    foot = rig[side+'Foot']
    warps[side+'Sole'] = matrix, np.array([foot[0]-.10*ankle[0], -.104*floor, foot[2]-.105*ankle[2]])
    for prefix, bone in [('upperarm','Arm'),('lowerarm','ForeArm'),('upperleg','UpLeg'),('lowerleg','Leg')]:
        for level in ('01','02'):
            map_warp(prefix+level+'.'+letter.upper(), side+bone)
    for obj in ('clavicle','shoulder01'):
        map_warp(obj+'.'+letter.upper(), side+'Shoulder', 'Torso')
    map_warp('breast.'+letter.upper(), 'Spine2','Torso')
    map_warp('pelvis.'+letter.upper(), 'Hips','Torso')
for name, bone in [('root','Hips'),('spine05','Hips'),('spine04','Spine'),('spine03','Spine1'),('spine02','Spine2'),('spine01','Spine2')]:
    map_warp(name, bone,'Torso')
for name in ('neck01','neck02','neck03'):
    map_warp(name,'Neck','Neck')
warps['Head'] = np.diag([.102,.103,.104]), np.array([0,.893,.050])
warps['Neck'] = np.diag([.102,.102,.104]), np.array([0,.889,-.007])
warps['Torso'] = np.diag([.100,.101,.115]), np.array([0,.939,.017])
if female:
    # Fit the independently sculpted female to the existing Ch21 bind coordinates.
    warps['Head'] = np.diag([.102,.105,.104]), np.array([0,.974,.002])
    warps['Neck'] = np.diag([.102,.105,.104]), np.array([0,.988,.008])
    warps['Torso'] = np.diag([.106,.109,.111]), np.array([0,.998,-.015])
raw = json.loads((source/'default_weights.mhw').read_text())['weights']
native_weights = [defaultdict(float) for _ in points]
for name, entries in raw.items():
    for i, weight in entries:
        native_weights[i][matches.get(name, ('Head','Head'))] += weight


def clean_weights(entries):
    norm = sum(entries.values())
    if norm <= 1e-6:
        return {('Hips','Torso'):1.}
    return {k:w/norm for k,w in entries.items() if w>0}


def fit(point, weights):
    return sum((warps[warp][0]@point + warps[warp][1])*w for (_,warp),w in clean_weights(weights).items())


def bind_weights(weights):
    rigid = defaultdict(float)
    for (bone, _), value in weights.items():
        rigid[bone] += value
    top = sorted(rigid.items(), key=lambda kv:-kv[1])[:4] or [('Hips',1.0)]
    norm = sum(w for _,w in top)
    return [(k,w/norm) for k,w in top]


def read_proxy(folder, name):
    data = pack.read(f'{folder}/{name}.mhclo').decode().splitlines()
    ref, coefficients, offsets = [], [], []
    removed = set()
    scale = np.ones(3)
    section = ''
    for ln in data:
        a = ln.split()
        if not a or a[0].startswith('#'):
            continue
        if a[0] in ('x_scale','y_scale','z_scale'):
            axis = 'xyz'.index(a[0][0])
            i, j = map(int,a[1:3])
            scale[axis]=abs(native[i,axis]-native[j,axis])/float(a[3])
        if a[0] in ('verts','delete_verts'):
            section=a[0]
            continue
        if not a[0].isdigit():
            continue
        if section == 'verts':
            if len(a) == 1:
                ref.append([int(a[0])]*3)
                coefficients.append([1,0,0])
                offsets.append([0,0,0])
            elif len(a)==9:
                ref.append(list(map(int,a[:3])))
                coefficients.append(list(map(float,a[3:6])))
                offsets.append(list(map(float,a[6:])))
            else:
                raise ValueError(f'Unexpected proxy: {name} / {ln}')
        if section == 'delete_verts':
            i=0
            while i<len(a):
                if i+2<len(a) and a[i+1]=='-':
                    removed.update(range(int(a[i]),int(a[i+2])+1))
                    i+=3
                else:
                    removed.add(int(a[i]))
                    i+=1
    _, uv, faces, _ = read_obj(pack.read(f'{folder}/{name}.obj').decode())
    coefficients=np.array(coefficients)
    pos=np.einsum('ni,nij->nj',coefficients,native[ref])+np.array(offsets)*scale
    weights=[]
    for ids, c in zip(ref,coefficients):
        w=defaultdict(float)
        for i,k in zip(ids,c):
            for bone, value in native_weights[i].items():
                w[bone] += max(0,k)*value
        weights.append(w)
    return pos,uv,faces,weights,removed


def blender_point(v):
    return v[0], -v[2], v[1]


def color_image(name, entry, resolution, mode='RGB', color=(1,1,1)):
    from PIL import Image
    im = Image.open(io.BytesIO(pack.read(entry))).convert(mode)
    im.thumbnail((resolution,resolution),Image.Resampling.LANCZOS)
    if color!=(1,1,1):
        rgb=np.asarray(im).copy()
        rgb[:,:,:3]=np.uint8(np.clip(rgb[:,:,:3]*np.array(color),0,255))
        im=Image.fromarray(rgb,mode)
    target=work/(name+('.png' if mode=='RGBA' or name.endswith('Normal') else '.jpg'))
    if target.suffix=='.png':
        im.save(target,optimize=True)
    else:
        im.save(target,quality=89,optimize=True)
    return bpy.data.images.load(str(target))


def material(name, base, rough, normal=None, cutout=False):
    item = bpy.data.materials.new(name)
    item.use_nodes = True
    nt = item.node_tree
    pbr = nt.nodes.get('Principled BSDF')
    pbr.inputs['Roughness'].default_value=rough
    tex=nt.nodes.new('ShaderNodeTexImage')
    tex.image=base
    nt.links.new(tex.outputs['Color'],pbr.inputs['Base Color'])
    if cutout:
        item.surface_render_method='DITHERED'
        item.use_backface_culling=False
        # A math comparison here exports as glTF alpha MASK.
        cutoff=nt.nodes.new('ShaderNodeMath')
        cutoff.operation='GREATER_THAN'
        cutoff.inputs[1].default_value=.35
        nt.links.new(tex.outputs['Alpha'],cutoff.inputs[0])
        nt.links.new(cutoff.outputs[0],pbr.inputs['Alpha'])
    if normal:
        normal.colorspace_settings.name='Non-Color'
        tex_n=nt.nodes.new('ShaderNodeTexImage')
        tex_n.image=normal
        tangent=nt.nodes.new('ShaderNodeNormalMap')
        tangent.inputs['Strength'].default_value=.48
        nt.links.new(tex_n.outputs['Color'],tangent.inputs['Color'])
        nt.links.new(tangent.outputs['Normal'],pbr.inputs['Normal'])
    return item


def make_mesh(name, pos, uv, faces, weights, item, morph=None):
    used = sorted({i for face in faces for i,_ in face})
    index = {v:i for i,v in enumerate(used)}
    mesh=bpy.data.meshes.new(name)
    mesh.from_pydata([blender_point(pos[i]) for i in used], [],
                     [[index[i] for i,_ in face] for face in faces])
    mesh.update()
    layer=mesh.uv_layers.new(name='UVMap')
    uv_flat=[uv[t] for ring in faces for _,t in ring]
    layer.data.foreach_set('uv',np.array(uv_flat,dtype=np.float32).ravel())
    obj=bpy.data.objects.new(name,mesh)
    bpy.context.collection.objects.link(obj)
    mesh.materials.append(item)
    for poly in mesh.polygons:
        poly.use_smooth=True
    obj.parent=armature
    obj.matrix_parent_inverse=armature.matrix_world.inverted()
    mod=obj.modifiers.new('Shared motion rig','ARMATURE')
    mod.object=armature
    for i,v in enumerate(used):
        for bone,value in bind_weights(weights[v]):
            key='mixamorig:'+bone
            group=obj.vertex_groups.get(key) or obj.vertex_groups.new(name=key)
            group.add([i],value,'REPLACE')
    if morph is not None:
        basis=obj.shape_key_add(name='Neutral')
        key=obj.shape_key_add(name='Blink')
        for i,v in enumerate(used):
            key.data[i].co=basis.data[i].co+Vector(blender_point(morph[v]))
    tri=sum(len(f)-2 for f in faces)
    print(name, len(used), tri)
    return obj


bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=str(bind_file), merge_vertices=False)
armature=next(o for o in bpy.context.scene.objects if o.type=='ARMATURE')
for ob in tuple(bpy.context.scene.objects):
    if ob.type=='MESH':
        bpy.data.objects.remove(ob,do_unlink=True)
for action in tuple(bpy.data.actions):
    bpy.data.actions.remove(action)
if not any(b.name=='mixamorig:Head' for b in armature.data.bones):
    raise ValueError('Motion rig bone names changed')

suit_id = 'female_casualsuit01' if female else 'male_casualsuit05' if resident else 'male_casualsuit03'
shoe_id = 'shoes04' if female else 'shoes01' if resident else 'shoes05'
hair_id = 'braid01' if female else 'short02' if resident else 'short01'
eye_id = 'low-poly' if resident else 'high-poly'
suit=read_proxy('clothes/'+suit_id,suit_id)
shoes=read_proxy('clothes/'+shoe_id,shoe_id)
hair=read_proxy('hair/'+hair_id,hair_id)
eyes=read_proxy('eyes/'+eye_id,eye_id)

# Base body uses anatomically authored hands, wrist creases, eyelids and neck.
# Clothing masks remove the hidden underwear, torso and legs before export.
removed=suit[4]|shoes[4]
exposed=[f for f in skin_faces if not all(i in removed for i,_ in f)]
body_p=np.array([fit(p,w) for p,w in zip(native,native_weights)])
body_blink=np.array([fit(p+d,w)-q for p,d,w,q in zip(native,blink,native_weights,body_p)])
skin_image = ('middleage_asian_male/middleage_lightskinned_male_diffuse2.png' if resident
              else 'young_asian_male/young_lightskinned_male_diffuse3.png')
if female:
    skin_image = 'young_asian_female/young_lightskinned_female_diffuse3.png'
m=material('Skin · satin',color_image('Body','skins/'+skin_image,640 if resident else 1536,color=(.84,.75,.70)),.73)
make_mesh(mesh_prefix+'Body',body_p,skin_uv,exposed,native_weights,m,None if resident else body_blink)

# Two contiguous components use one UV set and normal map, with separate tint
# controls in the game. The current project supports per-part saved colors.
p,uv,faces,weights,_=suit
warp=np.array([fit(v,w) for v,w in zip(p,weights)])
components = {}
for i,ring in enumerate(faces):
    for vid,_ in ring:
        components.setdefault(vid,[]).append(i)
parts = []
remaining = set(range(len(faces)))
while remaining:
    pending = [min(remaining)]
    patch = []
    while pending:
        i = pending.pop()
        if i not in remaining:
            continue
        remaining.remove(i)
        patch.append(i)
        for vid,_ in faces[i]:
            pending.extend(components[vid])
    parts.append(patch)
patches = {'Shirt':[], 'Pants':[]}
for patch in parts:
    layer = 'Shirt' if np.mean([warp[v][1] for f in patch for v,_ in faces[f]]) > 1.08 else 'Pants'
    patches[layer].extend(faces[i] for i in sorted(patch))
base=color_image('Suit',f'clothes/{suit_id}/{suit_id}_diffuse.png',640 if resident else 1024)
normal=None if resident else color_image('SuitNormal',f'clothes/{suit_id}/{suit_id}_normal.png',768)
if female:
    # Give the original knit surface a local, unbranded woven motif while
    # preserving shading of the fitted garment and leaving its denim islands alone.
    import importlib.util
    art_path = Path(__file__).resolve().parents[2] / 'asset-studio/character/textile.py'
    spec = importlib.util.spec_from_file_location('textile', art_path)
    textile = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(textile)
    textile.rework(base.filepath, normal.filepath, uv, patches['Shirt'])
    base.reload()
    normal.reload()
for name,polys in patches.items():
    if not polys:
        raise ValueError(f'{name} has no independent garment surfaces')
    cut = warp
    if female and name=='Shirt':
        # Side ease and slightly lower back hem for a woven blouse cut,
        # without pulling the sleeve seams or changing the shoulder width.
        cut = warp.copy()
        low = np.clip((1.26-cut[:,1])/.21,0,1)
        cut[:,0] *= 1+.092*low
        cut[:,2] += np.where(cut[:,2] < .023,-.008,.006)*low
        cut[:,1] -= .020*low*low
    make_mesh(mesh_prefix+name,cut,uv,polys,weights,material('Woven '+name,base,.83 if name=='Shirt' else .91,normal))

for name,data,source_tex,res,rough in [
    ('Shoes',shoes,f'clothes/{shoe_id}/{shoe_id}_diffuse.png',256 if resident else 512,.86),
    ('Hair',hair,f'hair/{hair_id}/{hair_id}_diffuse.png',256 if resident else 512,.72),
    ('Eyes',eyes,'eyes/materials/brown_eye.png',256,.27),
]:
    p,uv,faces,weights,_=data
    if name in ('Hair','Eyes'):
        weights=[{('Head','Head'):1.} for _ in p]
    if female and name=='Hair':
        # The front scalp follows the head. The lower braid settles along the back.
        for i, (_, y, _) in enumerate(p):
            neck = float(.55*np.clip((5.15-y)/1.35,0,1))
            weights[i] = {('Head','Head'):1-neck,('Neck','Head'):neck}
    if name=='Shoes':
        # A low sneaker has a stable outsole. Only the ball of the foot
        # enters the toe-bend joint and the weight tapers over 30 mm.
        for i, (x,y,z) in enumerate(p):
            side='Left' if x >= 0 else 'Right'
            t=float(np.clip((z-1.42)/.42,0,1))
            weights[i]={(side+'Foot',side+'Sole'):1-t,(side+'ToeBase',side+'Sole'):t}
    warped=np.array([fit(v,w) for v,w in zip(p,weights)])
    if name=='Shoes':
        warped[:,1]-=warped[:,1].min()
    elif female and name=='Hair':
        # Draw the asymmetric fringe clear of the eyelids without changing
        # the scalp part or the silhouette of the braid.
        hx,hy,hz = warped.T.copy()
        fringe = np.exp(-((hy-1.572)/.055)**2) * np.clip((hz-.070)/.039,0,1)
        warped[:,1] += .056*fringe
        warped[:,0] += np.sign(hx)*.008*fringe
    elif name=='Eyes':
        # The high-resolution proxy's UV layout differs from the supplied
        # low-resolution brown portrait. Project its sclera and iris from the
        # front of the fitted eyes, with a 5.5 mm iris radius in bind space.
        portrait_y = warped[:,1].mean()-.0008 if resident or female else 1.6155
        uv = [
            (.707 + np.clip((x - (.0325 if x > 0 else -.0325)) * 21, -.235, .235),
             .707 + np.clip((y - portrait_y) * 21, -.235, .235))
            for x, y, _ in warped
        ]
        faces = [[(v, v) for v, _ in ring] for ring in faces]
        warped[:,2] -= .0028
    image=color_image(name,source_tex,res,'RGBA' if name=='Hair' else 'RGB')
    obj = make_mesh(mesh_prefix+name,warped,uv,faces,weights,material(name,image,rough,cutout=name=='Hair'))
    if female and name=='Hair':
        reducer = obj.modifiers.new('Crown and braid silhouette','DECIMATE')
        reducer.ratio=.62
        obj.modifiers.move(len(obj.modifiers)-1,0)
        bpy.context.view_layer.objects.active=obj
        bpy.ops.object.modifier_apply(modifier=reducer.name)

if resident:
    near = {'Body':.24,'Shirt':.59,'Pants':.65,'Shoes':.42,'Hair':.42,'Eyes':1.0}
    far = {'Body':.08,'Shirt':.21,'Pants':.21,'Shoes':.15,'Hair':.20,'Eyes':.50}
    parts = [obj for obj in bpy.context.scene.objects if obj.type == 'MESH']
    for obj in parts:
        key = obj.name.split('_')[-1]
        reduced = obj.copy()
        reduced.name = obj.name+'_L1'
        reduced.data = obj.data.copy()
        bpy.context.collection.objects.link(reduced)
        for layer, ratio in [(obj,near[key]),(reduced,far[key])]:
            decimator = layer.modifiers.new('Attenuated street LOD', 'DECIMATE')
            decimator.ratio = ratio
            layer.modifiers.move(len(layer.modifiers)-1,0)
            bpy.context.view_layer.objects.active = layer
            bpy.ops.object.modifier_apply(modifier=decimator.name)
            print(layer.name, sum(len(f.vertices)-2 for f in layer.data.polygons))

bpy.ops.file.pack_all()
bpy.context.scene.render.fps=60
bpy.context.preferences.filepaths.save_version=0
scene_name = 'female-studio' if female else 'resident-studio' if resident else 'player-studio'
bpy.ops.wm.save_as_mainfile(filepath=str(work/(scene_name+'.blend')),compress=True)
bpy.ops.export_scene.gltf(filepath=str(work/'fitted.glb'),export_format='GLB',export_animations=False,
                        export_morph=True,export_morph_normal=False,export_yup=True,export_influence_nb=4)
