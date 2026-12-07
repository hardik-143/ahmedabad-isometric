"""Fit the CC0 hm08 head and attachments to the existing Ch12 bind pose.

Input OBJ files and texture names are listed in the Phase 1.3 asset register.
Run before player-portrait.mjs. Only the head portion of the public basemesh
is used. Normal smoothing crosses UV seams and excludes modelling helpers.
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

source, dest = map(Path, sys.argv[1:3])
dest.mkdir(parents=True, exist_ok=True)
parts = [
    ('Face', 'base', 'young_lightskinned_male_diffuse3', 1024),
    ('Hair', 'short04', 'short04_diffuse', 512),
    ('Eyes', 'low-poly', 'brown_eye', 256),
]
base_lines=(source/'base.obj').read_text().splitlines()
base=np.array([list(map(float,l.split()[1:4])) for l in base_lines if l.startswith('v ')])
target=np.zeros_like(base)
for line in (source/'adult.target').read_text().splitlines():
    if line and line[0].isdigit():
        index,*delta=line.split()
        target[int(index)]=delta
face_lines=base_lines[base_lines.index('g body')+1:]
ids=sorted({int(t.split('/')[0])-1 for line in face_lines[:next(i for i,l in enumerate(face_lines) if l.startswith('g '))] if line.startswith('f ') for t in line.split()[1:]})
fitting=np.array([i for i in ids if base[i,1]>5.50 and abs(base[i,0])<1.1])
for name, model, texture, size in parts:
    points, texcoords, faces = [], [], []
    group = None
    for line in (source / (model+'.obj')).read_text().splitlines():
        values = line.split()
        if not values:
            continue
        if values[0] == 'v':
            points.append(list(map(float, values[1:4])))
        elif values[0] == 'vt':
            texcoords.append(list(map(float, values[1:3])))
        elif values[0] == 'g':
            group = values[1]
        elif values[0] == 'f' and (name != 'Face' or group == 'body'):
            ring = [tuple(int(n)-1 for n in s.split('/')[:2]) for s in values[1:]]
            if name == 'Face' and any(points[i][1] < 5.54 or abs(points[i][0]) > 1.04 for i,_ in ring):
                continue
            for j in range(1,len(ring)-1):
                faces.append([ring[0],ring[j],ring[j+1]])
    xyz = np.array(points)
    if name=='Face':
        xyz+=.92*target
    else:
        # Transfer head shape to accessory vertices before the common rig fit.
        for i,p in enumerate(xyz):
            d=np.sum((base[fitting]-p)**2,axis=1)
            near=np.argpartition(d,4)[:4]
            weights=1/np.maximum(.00001,d[near])
            xyz[i]+=.92*np.average(target[fitting[near]],weights=weights,axis=0)
    xyz[:,1]+=.246
    xyz[:,2]+=.066
    x,y,z = xyz.T.copy()
    # Keep the eyelid, brow and eye fittings in the same coordinate system.
    # Broader jaw at the ramus, narrower temples and slight malar asymmetry.
    jaw = np.exp(-((y-6.60)/.43)**2)
    cheek = np.exp(-((y-7.06)/.24)**2-((np.abs(x)-.46)/.26)**2)
    xyz[:,0] = x*(.103 + .010*jaw) + .0018*cheek
    xyz[:,1] = 1.644 + (y-7.285)*.094
    xyz[:,2] = .120 + (z-1.39)*.101 + .003*cheek + .004*jaw
    if name=='Face':
        # Under the shirt collar the neck must meet the existing shoulder socket.
        blend=np.clip((6.15-y)/.50,0,1)
        xyz[:,0]*=1.-.35*blend
        xyz[:,2]+=.004*blend
    # Pitch the sightline towards the street. The socket, scalp and pinnae
    # follow the same rigid head motion. The low neck remains in the shirt.
    pitch=np.clip((xyz[:,1]-1.515)/.06,0,1)*.106
    dy,dz=xyz[:,1]-1.535,xyz[:,2]-.023
    xyz[:,1]=1.535+dy*np.cos(pitch)-dz*np.sin(pitch)
    xyz[:,2]=.023+dy*np.sin(pitch)+dz*np.cos(pitch)
    if name=='Eyes':
        # The brown eye portrait includes a forward pupil. Align it with the
        # neutral standing gaze using the centre of each eyeball.
        for sign in [-1,1]:
            side=xyz[:,0]*sign>0
            center=(xyz[side].max(0)+xyz[side].min(0))*.5
            dy,dz=xyz[side,1]-center[1],xyz[side,2]-center[2]
            xyz[side,1]=center[1]+dy*np.cos(.16)-dz*np.sin(.16)
            xyz[side,2]=center[2]+dy*np.sin(.16)+dz*np.cos(.16)
    normals=np.zeros_like(xyz)
    for face in faces:
        a,b,c=[k[0] for k in face]
        normal=np.cross(xyz[b]-xyz[a],xyz[c]-xyz[a])
        for k in (a,b,c):
            normals[k]+=normal
    normals/=np.maximum(1e-12,np.linalg.norm(normals,axis=1))[:,None]
    corner_ids = {}
    vertices,uv,ns,indices=[],[],[],[]
    for face in faces:
        for i,t in face:
            if (i,t) not in corner_ids:
                corner_ids[i,t]=len(vertices)
                vertices.append(xyz[i].tolist())
                ns.append(normals[i].tolist())
                u,v=texcoords[t]
                uv.append([u,1-v])
            indices.append(corner_ids[i,t])
    if name=='Face':
        # Cut a continuous horizontal neck opening. Extrude its intersection
        # edges underneath the shirt, without a second head or coplanar skin.
        y_seam=1.519
        new_pos=[]; new_normal=[]; new_uv=[]; new_indices=[]; unique={}
        def emit(c):
            key=tuple(np.round(np.r_[c[0],c[2]],7))
            if key not in unique:
                unique[key]=len(new_pos)
                new_pos.append(c[0].tolist());new_normal.append(c[1].tolist());new_uv.append(c[2].tolist())
            return unique[key]
        for j in range(0,len(indices),3):
            poly=[(np.array(vertices[i]),np.array(ns[i]),np.array(uv[i])) for i in indices[j:j+3]]
            keep=[]; cuts=[]
            for n,v in enumerate(poly):
                last=poly[n-1]
                if (last[0][1]>=y_seam)!=(v[0][1]>=y_seam):
                    t=(y_seam-last[0][1])/(v[0][1]-last[0][1])
                    edge=tuple(a+(b-a)*t for a,b in zip(last,v))
                    keep.append(edge);cuts.append(edge)
                if v[0][1]>=y_seam:keep.append(v)
            for i in range(1,len(keep)-1):
                new_indices.extend(emit(q) for q in [keep[0],keep[i],keep[i+1]])
            if len(cuts)==2:
                # Follow the clipped polygon winding so that normals face out.
                a,b=cuts
                if np.cross(b[0]-a[0],[0,-1,0]) @ ((b[1]+a[1])*.5)<0:a,b=b,a
                def ring(v,dy,scale):
                    p,n,st=v
                    return (np.array([p[0]*scale,y_seam-dy,.006+(p[2]-.006)*scale]),n,st)
                prev_a,prev_b=a,b
                for dy,scale in [(.006,.96),(.014,.88),(.022,.76)]:
                    low_a,low_b=ring(a,dy,scale),ring(b,dy,scale)
                    new_indices.extend(emit(q) for q in [prev_a,prev_b,low_b,prev_a,low_b,low_a])
                    prev_a,prev_b=low_a,low_b
        vertices,ns,uv,indices=new_pos,new_normal,new_uv,new_indices
    # Retain the texel density around the lips, eyelids and ear folds.
    im=Image.open(source/(texture+'.png')).convert('RGBA')
    if name=='Face':
        # Paint a nearly shaven jaw and upper lip in UV space. The region is
        # defined on the mesh; the edges stay soft across UV islands.
        mask=Image.new('L',im.size)
        brush=ImageDraw.Draw(mask)
        for face in faces:
            cx,cy,cz=np.mean([xyz[i] for i,_ in face],axis=0)
            if cz<.022:continue
            jaw=.38*np.exp(-((cy-1.542)/.024)**2)*min(1,(abs(cx)+.012)/.05)
            lip=.32*np.exp(-((cy-1.587)/.0065)**2-(cx/.030)**4)
            along=(abs(cx)-.012)/.041
            brow=0
            if 0<along<1:
                ridge=1.651+.005*np.sin(np.pi*along)-.002*along
                brow=.84*np.exp(-((cy-ridge)/.0032)**2)*np.sin(np.pi*along)**.48
            density=min(.88,jaw+lip+brow)
            if density<.008: continue
            brush.polygon([(round(texcoords[t][0]*im.width),round((1-texcoords[t][1])*im.height)) for _,t in face],fill=round(density*255))
        grain=np.random.default_rng(191).uniform(.55,1.35,im.size[::-1])
        mask=np.asarray(mask.filter(ImageFilter.GaussianBlur(1.3)))*grain/255
        rgb=np.asarray(im.convert('RGB'))*(1-mask[:,:,None]*np.array([.68,.60,.51]))
        im=Image.fromarray(np.uint8(np.clip(rgb,0,255)))
        uv=np.array(uv)
        origin=np.maximum(0,np.floor(uv.min(axis=0)*im.size)-4)
        end=np.minimum(im.size,np.ceil(uv.max(axis=0)*im.size)+4)
        uv=((uv*np.array(im.size)-origin)/(end-origin)).tolist()
        im=im.crop(tuple(map(int,[*origin,*end]))).convert('RGB')
        im=Image.fromarray(np.uint8(np.clip(np.asarray(im)*[.87,.78,.74],0,255)))
    im.thumbnail((size,size),Image.Resampling.LANCZOS)
    ext='jpg' if name in ('Face','Eyes') else 'png'
    if ext=='jpg': im=im.convert('RGB')
    im.save(dest/(name+'.'+ext),quality=92,optimize=True)
    data=dict(position=vertices,normal=ns,uv=uv,indices=indices,texture=name+'.'+ext)
    (dest/(name+'.json')).write_text(json.dumps(data,separators=(',',':')))
    print(name,len(vertices),len(indices)//3,im.size)
