"""Original tileable Kota-style paving and tangent normal; usage: python tools/district_stone.py.
Dependencies: NumPy and Pillow. The 4.8 m square covers twelve courses with variable-length stones.
"""
from pathlib import Path
import numpy as np
from PIL import Image

N=768
Y,X=np.mgrid[:N,:N]
rng=np.random.default_rng(4148)
noise=rng.normal(0,1,(N,N))
def field(cells):
    a=rng.normal(0,1,(cells,cells))
    x=X*cells/N; y=Y*cells/N
    ix=x.astype(int); iy=y.astype(int); fx=x-ix; fy=y-iy
    fx=fx*fx*(3-2*fx); fy=fy*fy*(3-2*fy)
    return (a[iy,ix]*(1-fx)+a[iy,(ix+1)%cells]*fx)*(1-fy)+(a[(iy+1)%cells,ix]*(1-fx)+a[(iy+1)%cells,(ix+1)%cells]*fx)*fy
large=field(6); medium=field(24);fine=field(98)
tone=np.zeros_like(X,dtype=float);hue=tone.copy();joint=tone.copy()
for row in range(12):
    offset=rng.integers(0,N)
    widths=rng.choice([2,3,3,4],6)
    ends=np.r_[0,np.cumsum(widths)/sum(widths)*N]
    xx=(X+offset+1.02*fine)%N
    yy=(Y+1.12*medium)%N
    for j,(lo,hi) in enumerate(zip(ends,ends[1:])):
        use=((yy//64)==row)&(xx>=lo)&(xx<hi)
        tone[use]=rng.normal(0,4.1);hue[use]=rng.normal(0,2.9)
        joint[use]=np.minimum(np.minimum(xx[use]-lo,hi-xx[use]),np.minimum(yy[use]%64,64-yy[use]%64))
step=np.clip((joint-.7)/2.4,0,1)
grit=np.minimum(10,np.maximum(0,noise-1.6)*12)
vein=3*np.exp(-np.abs(.72*medium+.52*large+.25*fine)*24)
light=tone+3.8*large+2.9*medium+1.8*fine+noise*1.9+vein-grit
skin=np.stack([125+light+1.0*hue,124+light+.34*hue,112+light-.5*hue],axis=2)
mortar=np.stack([92+2*noise,87+2*noise,77+2*noise],axis=2)
rgb=mortar*(1-step[:,:,None])+skin*step[:,:,None]
height=step*.65+.03*medium+.036*fine+.024*noise
nx=-1.6*(np.roll(height,-1,1)-np.roll(height,1,1));ny=1.6*(np.roll(height,-1,0)-np.roll(height,1,0))
out=np.stack([nx,ny,np.ones_like(nx)],axis=2)
out/=np.linalg.norm(out,axis=2,keepdims=True)
dst=Path(__file__).resolve().parents[1]/'public'/'graphics'
Image.fromarray(np.uint8(rgb.clip(0,255))).save(dst/'district-stone.webp',quality=87,method=6)
Image.fromarray(np.uint8(((out+1)*127.5).clip(0,255))).save(dst/'district-stone-normal.webp',quality=89,method=6)
