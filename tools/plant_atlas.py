"""Bake the original riverfront planting atlas. Run with Python 3 and Pillow.

The top row is trees for distant rendering, the second row is individual boughs
for the branched near meshes. The third row contains bedding plants and grass.
"""
import math
import random
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

S = 256
TAU = math.tau
PALETTES = [
    (88, 120, 61), (83, 109, 69), (96, 120, 58), (105, 127, 65), (92, 119, 70)
]
FLOWERS = [(236, 142, 39), (235, 186, 63), (183, 76, 83),
           (201, 117, 153), (234, 224, 204), (139, 121, 178)]


def tint(c, f):
    return tuple(max(0, min(255, round(x * f))) for x in c)


def leaf(d, x, y, angle, length, width, color):
    u, v = math.cos(angle) * length, math.sin(angle) * length
    a, b = -math.sin(angle) * width, math.cos(angle) * width
    d.polygon([(x, y), (x + .44*u+a, y+.44*v+b), (x+u, y+v),
               (x+.56*u-a, y+.56*v-b)], fill=color)


def broadleaf(kind, full, habit=0):
    rng = random.Random(3729 + kind * 47 + int(full) * 13 + habit * 1091)
    im = Image.new('RGBA', (S, S))
    d = ImageDraw.Draw(im)
    centers = []
    def twig(x, y, a, length, depth, width):
        dx = math.cos(a) * length
        dy = math.sin(a) * length
        ex, ey = x+dx, y+dy
        mx, my = (x+ex)*.5+rng.uniform(-.055,.055)*length, (y+ey)*.5
        d.line([(x,y),(mx,my),(ex,ey)],fill=tint((85,76,59),rng.uniform(.78,1.09)),width=max(1,round(width)))
        if depth <= (2 if full else 1):
            centers.append((ex, ey, length, a))
        if depth:
            for da in (-1, 1):
                na = a + da * rng.uniform(.23,.79)
                na = .82*na+.18*(-math.pi/2) if kind != 3 else na
                twig(ex,ey,na,length*rng.uniform(.57,.83),depth-1,width*.62)
    if full:
        base = (S*.50,S*.985)
        trunk_h = [.37,.29,.34,.40][kind]*S
        for i in range(5):
            fork = (base[0]+rng.uniform(-3,3),base[1]-trunk_h*rng.uniform(.65,1.03))
            d.line([base,((base[0]+fork[0])*.5-2,(base[1]+fork[1])*.5),fork],
                   fill=tint((89,79,61),.81+i*.043),width=max(2,round((.025-i*.002)*S)))
            lean = (i-2)*[.44,.52,.37,.67][kind]-.5*math.pi
            twig(*fork,lean,[.142,.145,.157,.159][kind]*S,4,S*.017)
    else:
        for a in (-2.45,-2.0,-1.56,-1.1,-.7):
            twig(.5*S,.81*S,a,S*rng.uniform(.15,.204),3,S*.012)
    centers.sort(key=lambda c: -c[1] + rng.uniform(-.2,.2)*S)
    for cx,cy,ln,angle in centers:
        rad = (.054 if full else .081)*S*rng.uniform(.63,1.24)
        for i in range(155 if full else 136):
            a = rng.random()*TAU
            r = math.sqrt(rng.random())
            x = cx+math.cos(a)*rad*r
            y = cy+math.sin(a)*rad*r*(.62 if kind==3 else 1.12)
            sun = .68+.36*((cy-y)/rad*.67+.5)+rng.uniform(-.17,.19)
            c = PALETTES[kind]
            if kind==3 and rng.random()<.12 and (cy-y)/rad>-.05:
                c = (196,100+rng.randrange(34),60)
            leaf(d,x,y,angle+rng.uniform(-1.65,1.65),
                 S*(rng.uniform(.005,.014) if full else rng.uniform(.017,.050)),
                 S*(rng.uniform(.0015,.006) if full else rng.uniform(.003,.010)), tint(c,sun))
    if full and kind==1:
        for i in range(15):
            x,y,_,_ = rng.choice(centers)
            if S*.22 < x < S*.78 and y < S*.56:
                d.line([(x,y),(x+1,y+S*.09),(x-2,y+S*rng.uniform(.11,.26))],fill=(76,73,52),width=1)
    return frame(im, full)


def frame(im, ground):
    box = im.getbbox()
    if not box:
        return im
    cut = im.crop(box)
    cut.thumbnail((int(S*.96),int(S*.95)), Image.Resampling.LANCZOS)
    out = Image.new('RGBA',(S,S))
    out.paste(cut,((S-cut.width)//2,S-4-cut.height if ground else (S-cut.height)//2))
    return out


def palm(full):
    rng = random.Random(931)
    im = Image.new('RGBA',(S,S))
    d = ImageDraw.Draw(im)
    def frond(x,y,dx,dy,amp,dark):
        pts = [(x+t/40*dx,y+t/40*dy-amp*math.sin(t/40*math.pi)) for t in range(41)]
        d.line(pts, fill=tint((127,132,76),dark), width=max(1,round(S*.007)))
        for j in range(2,40):
            t = j/40
            xx,yy = pts[j]
            for side in [-1,1]:
                w = math.sin(t*math.pi)**.6*S*(.056 if full else .137)
                leaf(d,xx,yy,math.atan2(dy/S+.61+side*.85, dx/S*.81+side*.5), w*rng.uniform(.7,1.3), w*.052,
                     tint((101,130,67),dark*rng.uniform(.76,1.17)))
    if full:
        d.polygon([(.46*S,S),(.51*S,S),(.523*S,.397*S),(.50*S,.397*S)],fill=(103,94,73))
        for j in range(31):
            y = .41*S+j*.019*S
            d.line([(.496*S-(j*.0008*S),y+1),(.523*S-j*.0004*S,y-2)],fill=(129,117,89),width=2)
        for j in range(17):
            a=j*TAU/17; dx=math.cos(a)*S*rng.uniform(.31,.48)
            frond(.512*S,.408*S,dx,(.08+.17*math.sin(a))*S,S*rng.uniform(.09,.21),.84+.13*math.sin(a))
    else:
        frond(.05*S,.54*S,.9*S,.09*S,.21*S,1.0)
    return frame(im,full)


def bedding(kind):
    rng = random.Random(1043+kind*32)
    im = Image.new('RGBA',(S,S))
    d=ImageDraw.Draw(im)
    for i in range(145 if kind != 6 else 330):
        x = S*(.10+.80*rng.random())
        u = (x/S-.5)*2
        base = S*rng.uniform(.89,.98)
        h = S*(.28+.45*math.sqrt(max(.01,1-u*u)))*rng.uniform(.55,1.08)
        dx = S*(rng.uniform(-.13,.13)+u*.13)
        ex,ey=x+dx,base-h
        shade=rng.uniform(.6,1.1)
        if kind==6:
            d.polygon([(x-2,base),(x+dx*.24-1,base-h*.62),(ex,ey),(x+dx*.33+1,base-h*.49),(x+2,base)],fill=tint((114,135,69),shade))
            continue
        d.line([(x,base),(x+dx*.25,base-.56*h),(ex,ey)],fill=tint((91,118,54),shade),width=2)
        for j in range(7):
            t=rng.uniform(.16,.91); side=rng.choice([-1,1])
            leaf(d,x+t*dx,base-t*h, -math.pi*.5 + side*rng.uniform(.48,1.29),S*rng.uniform(.025,.075),S*.010,tint((98,130,69),shade*rng.uniform(.83,1.2)))
        if rng.random()<(.35 if kind in (2,5) else .44):
            f=FLOWERS[kind]
            if kind in (2,5):
                for j in range(8):
                    rr=S*(.009-j*.00063); a=j*2.399
                    px,py=ex+math.cos(a)*rr,ey-j*S*.006
                    d.ellipse((px-rr,py-rr,px+rr,py+rr),fill=tint(f,shade*(1+j*.035)))
            else:
                rr=S*rng.uniform(.011,.019)
                d.ellipse((ex-rr*1.15,ey-rr*.61,ex+rr*1.15,ey+rr),fill=tint(f,shade*.80))
                for j in range(8):
                    a=j*TAU/8
                    px,py=ex+math.cos(a)*rr*.66,ey+math.sin(a)*rr*.56
                    d.ellipse((px-rr*.48,py-rr*.40,px+rr*.48,py+rr*.40),fill=tint(f,shade*rng.uniform(1,1.2)))
                d.ellipse((ex-rr*.28,ey-rr*.23,ex+rr*.28,ey+rr*.24),fill=tint((231,183,76),shade))
    return frame(im,True)


def bake(path):
    atlas = Image.new('RGBA',(S*8,S*4))
    for i in range(5):
        for row in range(2):
            sprite = palm(row==0) if i==4 else broadleaf(i,row==0)
            atlas.paste(sprite,(i*S,row*S))
    # Second row of whole-tree portraits for the far crossed cards. A narrow,
    # low-branched ashoka has its own silhouette at both distances.
    for habit,row in [(0,0),(1,3)]:
        for i in range(6):
            if i==4:
                sprite=palm(True)
                if habit: sprite=sprite.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
            elif i==5:
                sprite=Image.new('RGBA',(S,S))
                for j in range(4):
                    span=round(S*(.63-j*.106))
                    part=broadleaf(2,True,j+habit).resize((span,round(S*(.72-j*.07))),Image.Resampling.LANCZOS)
                    sprite.alpha_composite(part,((S-span)//2,round(S*(.28-j*.095))))
            else:
                sprite=broadleaf(i,True,habit)
            atlas.paste(sprite,(i*S,row*S))
    bark=Image.new('RGBA',(S,S),(97,87,67,255))
    d=ImageDraw.Draw(bark)
    rng=random.Random(201)
    for j in range(3600):
        x,y=rng.uniform(-2,S+2),rng.uniform(-20,S)
        h=rng.uniform(2,38)
        d.line([(x,y),(x+1,y+h*.4),(x+rng.uniform(-2,2),y+h)],fill=tint((103,92,72),rng.uniform(.62,1.35)),width=rng.randrange(1,4))
    atlas.paste(bark,(7*S,0))
    for i in range(7):
        atlas.paste(bedding(i),(i*S,2*S))
    # Extrude edge RGB into transparent pixels so trilinear filtering introduces no black outlines.
    alpha=atlas.getchannel('A')
    rgb = atlas.convert('RGB')
    for _ in range(3):
        rgb = Image.composite(rgb,rgb.filter(ImageFilter.MaxFilter(3)),alpha)
    rgb.putalpha(alpha)
    rgb.save(path,format='WEBP',quality=92,method=6,alpha_quality=99,exact=True)


def turf(path):
    rng=random.Random(689)
    n=256
    img=Image.new('RGB',(n,n))
    draw=ImageDraw.Draw(img)
    for y in range(n):
        for x in range(n):
            k=.81+.12*math.sin(x*TAU/n+1.7*math.cos(y*TAU/n))+.12*rng.random()
            draw.point((x,y),fill=tint((102,112,74),k))
    for _ in range(49000):
        x,y=rng.randrange(n),rng.randrange(n)
        a=rng.uniform(-2.7,-.23)+.45*math.sin(y*TAU/n)
        length=rng.uniform(1,6.2)
        color=tint(rng.choice([(121,136,81),(98,112,68),(137,142,91),(124,119,79)]),rng.uniform(.72,1.11))
        end=(x+length*math.cos(a),y+length*math.sin(a))
        draw.line([(x,y),end],fill=color)
        if min(x,y)<8 or max(x,y)>n-8:
            for dx,dy in ((n,0),(-n,0),(0,n),(0,-n)):
                draw.line([(x+dx,y+dy),(end[0]+dx,end[1]+dy)],fill=color)
    img.save(path,quality=91,method=6)


if __name__=='__main__':
    target=Path(sys.argv[1]) if len(sys.argv)>1 else Path(__file__).resolve().parents[1]/'public/graphics/planting.webp'
    bake(target)
    turf(target.with_name('turf.webp'))
