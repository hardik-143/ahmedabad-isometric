// A stationary water mesh keeps the surveyed banks and bathing steps aligned.
// Only the surface normal moves. Two drifting sets of capillary waves are filtered by mip level.
import * as THREE from 'three';
import { skyProjection, skyImage, skyReady } from './sky.js';

function waveTexture() {
  const n = 128, data = new Uint8Array(n*n*4);
  // Integer frequencies make all four texture edges periodic.
  const waves = [[5,2,.28,.4],[3,-3,.25,1.5],[9,4,.19,2.8],[8,-2,.15,5.6],[13,5,.08,1.2],[2,7,.10,0]];
  for (let y=0; y<n; y++) for (let x=0; x<n; x++) {
    let sx=0, sy=0;
    for (const [kx,ky,a,p] of waves) {
      const h=a*Math.cos(2*Math.PI*(kx*x+ky*y)/n+p)/Math.hypot(kx,ky);
      sx+=kx*h; sy+=ky*h;
    }
    const i=(y*n+x)*4;
    data[i]=Math.round(127.5+sx*105); data[i+1]=Math.round(127.5+sy*105);
    data[i+2]=128; data[i+3]=255;
  }
  const tx=new THREE.DataTexture(data,n,n);
  tx.wrapS=tx.wrapT=THREE.RepeatWrapping; tx.generateMipmaps=true;
  tx.minFilter=THREE.LinearMipmapLinearFilter; tx.magFilter=THREE.LinearFilter; tx.needsUpdate=true;
  return tx;
}

function bankTexture(river) {
  const points=river.water.v;
  let x0=Infinity, z0=Infinity, x1=-Infinity, z1=-Infinity;
  for(let i=0;i<points.length;i+=2) {
    x0=Math.min(x0,points[i]); z0=Math.min(z0,points[i+1]);
    x1=Math.max(x1,points[i]); z1=Math.max(z1,points[i+1]);
  }
  const cv=document.createElement('canvas'); cv.width=512; cv.height=1024;
  const ctx=cv.getContext('2d'), kx=cv.width/(x1-x0), kz=cv.height/(z1-z0);
  ctx.fillStyle='#000'; ctx.fillRect(0,0,cv.width,cv.height);
  ctx.lineJoin='round'; ctx.lineCap='round';
  // Nested strokes feather the bed into deep water over the first twenty metres.
  for(const [width,gray] of [[39,36],[25,86],[14,157],[7,238]]) {
    ctx.lineWidth=width*kx; ctx.strokeStyle='rgb('+[gray,gray,gray].join(',')+')';
    ctx.beginPath();
    for(const edge of river.edges) {
      ctx.moveTo((edge[0]-x0)*kx,(z1-edge[1])*kz);
      for(let j=2;j<edge.length;j+=2) ctx.lineTo((edge[j]-x0)*kx,(z1-edge[j+1])*kz);
    }
    ctx.stroke();
  }
  const texture=new THREE.CanvasTexture(cv);
  return {texture, bounds:new THREE.Vector4(x0,z0,1/(x1-x0),1/(z1-z0))};
}

// Reduce each surveyed pair of carriageways to a deck and two rows of piers.
// The water rays intersect these bounded silhouettes without another scene render.
function reflectedCrossings(piers, riverY) {
  const spans=new Map();
  for(const [x,z,ux,uz,top,half,chain,base=0] of piers) {
    if(base>=riverY) continue;
    let span=spans.get(chain);
    if(!span) { span={x,z,ux,uz,top,amin:0,amax:0,bmin:0,bmax:0,half}; spans.set(chain,span); }
    const dx=x-span.x,dz=z-span.z,a=dx*span.ux+dz*span.uz,b=-dx*span.uz+dz*span.ux;
    span.amin=Math.min(span.amin,a);span.amax=Math.max(span.amax,a);
    span.bmin=Math.min(span.bmin,b);span.bmax=Math.max(span.bmax,b);
  }
  return [...spans.values()].map(s=>{
    const a=(s.amin+s.amax)*.5, b=(s.bmin+s.bmax)*.5;
    return {axis:new THREE.Vector4(s.x+s.ux*a-s.uz*b,s.z+s.uz*a+s.ux*b,s.ux,s.uz),
      size:new THREE.Vector4((s.amax-s.amin)*.5+24,(s.bmax-s.bmin)*.5+s.half,s.top-1.3,(s.bmax-s.bmin)*.5)};
  });
}

export function riverWater(hook, scene, tier, reflectionTier, sun, river, piers) {
  const bank=bankTexture(river), spans=reflectedCrossings(piers,river.wy);
  const axis={value:[new THREE.Vector4(),new THREE.Vector4()]}, size={value:[new THREE.Vector4(),new THREE.Vector4()]};
  const material=hook(new THREE.MeshStandardMaterial({
    color:0xffffff, roughness:.27, metalness:.02, envMapIntensity:.20, side:THREE.DoubleSide,
  }),{
    uniforms:{
      photoSky:skyImage, photoReady:skyReady, bridgeAxis:axis, bridgeSize:size, riverWaves:{value:waveTexture()}, riverBank:{value:bank.texture}, riverBounds:{value:bank.bounds},
      riverSun:{value:sun}, riverSky:{value:scene.background},
    },
    fHead:`
      uniform sampler2D riverWaves, riverBank, photoSky; uniform float photoReady;
      ${skyProjection}
      uniform vec4 riverBounds;
      uniform vec3 riverSun, riverSky;
      uniform vec4 bridgeAxis[2], bridgeSize[2];
      float reflectedBridge(vec3 p, vec3 ray, vec4 axis, vec4 size) {
        vec2 across=vec2(-axis.w,axis.z), rel=p.xz-axis.xy;
        vec2 local=vec2(dot(rel,axis.zw),dot(rel,across));
        vec2 dir=vec2(dot(ray.xz,axis.zw),dot(ray.xz,across));
        float t=(size.z-p.y)/max(ray.y,.018);
        vec2 deck=abs(local+t*dir)-size.xy;
        float hit=(1.-smoothstep(-1.,2.,max(deck.x,deck.y)))*smoothstep(.014,.04,ray.y);
        if(abs(dir.y)>.015){
          for(int j=0;j<2;j++){
            float s=((j==0?-size.w:size.w)-local.y)/dir.y;
            float u=local.x+s*dir.x;
            float post=abs(mod(u+size.x-24.+14.,28.)-14.);
            float y=p.y+s*ray.y;
            if(s>=0. && abs(u)<size.x && y>=p.y && y<size.z){
              hit=max(hit,1.-smoothstep(.53,1.35+min(.7,s*.002),post));
            }
          }
        }
        return hit;
      }
      vec3 waterNormal(vec2 p, float t) {
        vec2 s=texture2D(riverWaves, p/14.0+vec2(.010,-.003)*t).rg-.5;
        ${tier>0 ? 's += .66*(texture2D(riverWaves, vec2(p.y,-p.x)/6.75+vec2(-.017,.010)*t).gr-.5);' : ''}
        ${tier>1 ? 's += .24*(texture2D(riverWaves, p/2.70+vec2(.014,.009)*t).rg-.5);' : ''}
        return normalize(vec3(s.x*.24,1.0,s.y*.24));
      }`,
    fColor:`
      vec3 wNormal=waterNormal(vWPos.xz,uTime);
      vec3 wEye=normalize(cameraPosition-vWPos);
      vec3 wRefl=reflect(-wEye,wNormal);
      vec2 wUV=(vWPos.xz-riverBounds.xy)*riverBounds.zw;
      float bank=texture2D(riverBank,wUV).r * step(abs(vWPos.y+${Math.abs(river.wy).toFixed(3)}),.10);
      float sediments=.5+.5*sin(vWPos.x*.026+vWPos.z*.013);
      diffuseColor.rgb=mix(vec3(.018,.071,.061),vec3(.052,.098,.073),bank*.80+sediments*.10);
      float facing=clamp(dot(wNormal,wEye),0.,1.);
      float fresnel=.028+.49*pow(1.-facing,4.0);
      vec3 reflected=mix(riverSky,vec3(.135,.275,.415)*(1.-.9*uNight),1.-exp(-3.8*max(0.,wRefl.y)));
      ${reflectionTier>0 ? 'reflected *= mix(.40,1.,smoothstep(-.03,.075,wRefl.y));' : 'fresnel = 0.;'}
      ${reflectionTier>1 ? 'reflected += .09*uSunCol*uDay*pow(max(0.,dot(wRefl,riverSun)),12.);' : ''}
      ${reflectionTier>1 ? `float blocked=0.;
        for(int j=0;j<2;j++) blocked=max(blocked,reflectedBridge(vWPos,wRefl,bridgeAxis[j],bridgeSize[j]));
        reflected=mix(reflected,vec3(.075,.077,.071)*(.30+.70*uDay),blocked*.90);` : ''}
      ${reflectionTier>1 ? `reflected=mix(reflected,texture2D(photoSky,photoDirection(wRefl,riverSun)).rgb,
        photoReady*uDay*(1.-blocked)*.67*smoothstep(.015,.27,wRefl.y));` : ''}
      xEm += fresnel*reflected;
      diffuseColor.rgb *= 1.-fresnel;`,
  });
  const compile=material.onBeforeCompile;
  material.onBeforeCompile=function(shader,renderer) {
    compile.call(this,shader,renderer);
    shader.fragmentShader=shader.fragmentShader.replace('#include <normal_fragment_maps>',
      '#include <normal_fragment_maps>\nnormal=normalize(mat3(viewMatrix)*wNormal);');
  };
  if(reflectionTier>1 && spans.length) {
    let lastX=Infinity,lastZ=Infinity;
    material.onBeforeRender=(renderer,scene,camera)=>{
      const p=camera.position;
      if(Math.abs(p.x-lastX)+Math.abs(p.z-lastZ)<12) return;
      lastX=p.x;lastZ=p.z;
      const distance=s=>(s.axis.x-p.x)**2+(s.axis.y-p.z)**2;
      spans.sort((a,b)=>distance(a)-distance(b));
      for(let i=0;i<2;i++) {
        const bridge=spans[Math.min(i,spans.length-1)];
        axis.value[i].copy(bridge.axis);size.value[i].copy(bridge.size);
      }
    };
  }
  return material;
}
