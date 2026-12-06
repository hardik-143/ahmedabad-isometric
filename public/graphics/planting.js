// Original leaf sprays, impostors and bedding plants share one cutout atlas.
// tools/plant_atlas.py bakes the colour and silhouette of every cell.
import * as THREE from 'three';
import { loadPlantTexture } from './plant-texture.js';

const up = new THREE.Vector3(0, 1, 0);
const TAU = Math.PI * 2;

function seedStream(seed) {
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
}

// Vertices use the central 99% of each cell to keep adjacent atlas sprites out of mipmaps.
class PlantGeometry {
  constructor() {
    this.positions = [];
    this.normals = [];
    this.uv = [];
    this.indices = [];
  }

  vertex(x, y, z, nx, ny, nz, col, row, u, v) {
    this.positions.push(x, y, z);
    this.normals.push(nx, ny, nz);
    this.uv.push((col + .004 + .992 * u) / 8, 1 - (row + .996 - .992 * v) / 4);
  }

  // Atlas boughs have rounded lighting normals. Crossing a card must not reverse its sunlight.
  card(x, y, z, width, height, angle, tilt, col, row, bend = 0) {
    const i = this.positions.length / 3;
    const cx = Math.cos(angle), cz = Math.sin(angle), nx = -cz, nz = cx;
    for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const side = (u - .5) * width, out = v * tilt;
      this.vertex(x + cx * side + nx * out, y + height * v + bend * (u - .5), z + cz * side + nz * out,
        .38 * cx * (u - .5) + nx * .12, .88, .38 * cz * (u - .5) + nz * .12, col, row, u, v);
    }
    this.indices.push(i, i+2, i+1, i+2, i+3, i+1);
  }

  branch(start, end, base, tip, sides) {
    const first = this.positions.length / 3;
    const tangent = new THREE.Vector3().subVectors(end, start).normalize();
    const axis = new THREE.Vector3(1,0,0).cross(tangent).normalize();
    const bitangent = new THREE.Vector3().crossVectors(tangent, axis);
    for (let i = 0; i <= sides; i++) {
      const a = i * TAU / sides, nx = axis.x * Math.cos(a) + bitangent.x * Math.sin(a);
      const ny = axis.y * Math.cos(a) + bitangent.y * Math.sin(a), nz = axis.z * Math.cos(a) + bitangent.z * Math.sin(a);
      for (const [p, r, v] of [[start, base, 0], [end, tip, 1]]) {
        this.vertex(p.x+nx*r, p.y+ny*r, p.z+nz*r, nx, ny, nz, 7, 0, i/sides, v);
      }
      if (i < sides) {
        const k=first+i*2;
        this.indices.push(k,k+2,k+1,k+2,k+3,k+1);
      }
    }
  }

  finish() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.indices);
    g.computeBoundingSphere();
    return g;
  }
}

function treeForm(species) {
  const g = new PlantGeometry(), r = seedStream(993 + 89 * species);
  const v = (x,y,z) => new THREE.Vector3(x,y,z);
  const isPalm = species === 4;
  const fork = v(.1, isPalm ? 5.75 : 2.35 + r() * .4, -.12);
  const trunkWidth = [.23,.34,.26,.24,.23][species];
  const mid = v(-.07, fork.y * .48, .08);
  g.branch(v(0,0,0), mid, trunkWidth * 1.19, trunkWidth*.82, 7);
  g.branch(mid, fork, trunkWidth*.82, trunkWidth*.57, 7);
  if (isPalm) {
    for (let i=0; i<15; i++) {
      const a = i*2.399, radius=1.9+.7*r(), dx=Math.cos(a), dz=Math.sin(a);
      // The card's long axis runs radially out of the crown. The dip varies round the whorl.
      g.card(fork.x+dx*radius*.5, fork.y-.19+r()*.4, fork.z+dz*radius*.5, radius*2, 1.12, a, .28, 4, 1, -1.4);
    }
  } else {
    const span = [2.35,2.7,2.12,2.93][species];
    for (let i=0; i<8; i++) {
      const a = i*2.399 + r()*.52;
      const dx=Math.cos(a), dz=Math.sin(a), radius=span*(.55+.45*r());
      const high = (i%3===0 ? .95 : 0) + r()*.55;
      const joint = v(dx*radius*.46, fork.y+.9+high, dz*radius*.46);
      const tip = v(dx*radius, fork.y+1.8+high, dz*radius);
      g.branch(fork, joint, trunkWidth*.60, .082, 5);
      g.branch(joint, tip, .087, .033, 5);
      const w = [3.15,3.35,2.8,3.35][species] * (.89 + r()*.23);
      for (let j=0; j<3; j++) {
        g.card(tip.x,tip.y-.85,tip.z,w,2.35+r()*.34,a+j*Math.PI/3,r()*.52-.26,species,1);
      }
      if (species===1 && i%2===0) {
        g.branch(v(tip.x-.18,1.05+r(),tip.z+.09),tip,.019,.028,4);
      }
    }
    g.card(.06,fork.y+2.45,-.1,3.1,2.62,0,.32,species,1);
    g.card(.06,fork.y+2.45,-.1,3.1,2.62,1.57,-.22,species,1);
  }
  return g.finish();
}

function bouquet(kind, rich) {
  const g = new PlantGeometry(), r = seedStream(431 + kind);
  for (let i=0; i<(rich ? 9 : 5); i++) {
    const a=i*2.399+.3*r(), radial=Math.sqrt((i+.25)/(rich ? 9 : 5))*.82;
    const x=Math.cos(a)*radial, z=Math.sin(a)*radial, h=(.31+.13*r())*(kind===2 ? 1.20 : 1);
    for (let j=0; j<2; j++) g.card(x,0,z,.44+.24*r(),h, a+j*1.57, .10*(r()-.5),kind,2);
  }
  return g.finish();
}

function plantMaterial(atlas, clock, near, mode) {
  const mat = new THREE.MeshLambertMaterial({map:atlas, alphaTest:.28, side:THREE.DoubleSide});
  mat.shadowSide = THREE.DoubleSide;
  const previous = mat.onBeforeCompile;
  const dist = mode==='far', wind = mode!=='far';
  mat.onBeforeCompile = function(sh, renderer) {
    previous.call(this,sh,renderer);
    sh.uniforms.plantTime = clock;
    sh.uniforms.plantNear = near;
    sh.vertexShader = sh.vertexShader.replace('#include <common>',
      '#include <common>\nuniform float plantTime; uniform vec3 plantNear;');
    if (dist) {
      sh.vertexShader = sh.vertexShader.replace('#include <uv_vertex>', `#include <uv_vertex>
        vMapUv.x += floor(instanceColor.r + .5) * .125;`)
        .replace('#include <color_vertex>', '#include <color_vertex>\nvColor = vec3(instanceColor.g);');
    }
    sh.vertexShader = sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      vec3 root = (modelMatrix * instanceMatrix[3]).xyz;
      ${wind ? 'float sway = smoothstep(.18, 4.5, position.y) * .075 + min(.5,position.y)*.025; transformed.x += sway*(sin(plantTime*.89 + root.z*.15 + position.z*.57) + .33*sin(plantTime*1.75 + root.x*.12));' : ''}
      ${dist ? 'if (plantNear.z > 0.0 && distance(root.xz, plantNear.xy) < plantNear.z) transformed = vec3(0.0);' : ''}`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_maps>',
      '#include <normal_fragment_maps>\nnormal *= gl_FrontFacing ? 1.0 : -1.0;');
  };
  mat.customProgramCacheKey = () => 'botanical-'+mode;
  return mat;
}

export function createPlantLibrary(tier, anisotropy, clock, renderer) {
  const turf = new THREE.TextureLoader().load(new URL('./turf.webp', import.meta.url).href);
  turf.colorSpace=THREE.SRGBColorSpace; turf.wrapS=turf.wrapT=THREE.RepeatWrapping; turf.anisotropy=anisotropy;
  const near={value:new THREE.Vector3(0,0,-1)};
  const regular=plantMaterial(null,clock,near,'near');
  const far=plantMaterial(null,clock,near,'far');
  const ready = loadPlantTexture(renderer, anisotropy).then((atlas) => {
    regular.map = far.map = atlas;
    regular.needsUpdate = far.needsUpdate = true;
  });
  const distant = new PlantGeometry();
  distant.card(0,0,0,8.5,7.95,0,0,0,0);
  distant.card(0,0,0,8.5,7.95,Math.PI*.5,0,0,0);
  const forms = Array.from({length:5}, (_,i)=>treeForm(i));
  const beds = Array.from({length:7}, (_,i)=>bouquet(i,tier>1));
  const radius = [32,55,76,96][tier];
  const ranges = [300,460,650,820];
  const pools = [], matrix=new THREE.Matrix4(), tr=new THREE.Vector3();
  const rot=new THREE.Quaternion(), scale=new THREE.Vector3(), color=new THREE.Color();
  let lastX=Infinity, lastZ=Infinity, lastStamp=-1;
  function update(chunks, group, x, z, stamp) {
    if (Math.hypot(x-lastX,z-lastZ)<4 && stamp===lastStamp && near.value.z>0) return;
    lastX=x; lastZ=z; lastStamp=stamp;
    // One compact near batch per species across chunk seams. All live collider trees in
    // range are included, even when the distant instance count has been reduced.
    const rows=[[],[],[],[],[]];
    for (const ch of chunks) {
      if (!ch.treeTypes || !ch.trees?.[0]?.visible || Math.abs(ch.ox-x)>500+radius || Math.abs(ch.oz-z)>500+radius) continue;
      const data=ch.tcol;
      for (let i=0; i<ch.treeTypes.length; i++) {
        const o=i*4, dx=data[o]-x, dz=data[o+1]-z;
        if (data[o+3]===0 || dx*dx+dz*dz>=radius*radius) continue;
        rows[ch.treeTypes[i]].push(ch,i);
      }
    }
    near.value.set(x,z,radius);
    rows.forEach((rows,k)=>{
      const count=rows.length/2;
      let im=pools[k];
      if (!im || im.instanceMatrix.count<count) {
        if (im) { group.remove(im); im.dispose(); }
        im=new THREE.InstancedMesh(forms[k],regular,Math.max(16, 2**Math.ceil(Math.log2(Math.max(1,count)))));
        im.name='Near '+['neem','banyan','peepal','gulmohar','palm'][k];
        im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        im.castShadow=true; im.receiveShadow=true; im.renderOrder=10;
        pools[k]=im; group.add(im);
      }
      im.count=count; im.visible=count>0;
      for(let j=0; j<count; j++) {
        const ch=rows[j*2], i=rows[j*2+1], o=i*4, d=ch.tcol, sx=(d[o+2]-.04)/.3;
        tr.set(d[o],0,d[o+1]); rot.setFromAxisAngle(up,ch.treeYaw[i]/255*TAU);
        scale.set(sx,d[o+3]/3.4,sx); im.setMatrixAt(j,matrix.compose(tr,rot,scale));
        im.setColorAt(j,color.setScalar(.89+.21*ch.treeYaw[i]/255));
      }
      im.instanceMatrix.needsUpdate=true;
      if(im.instanceColor) im.instanceColor.needsUpdate=true;
      if(count) im.computeBoundingSphere();
    });
  }
  return {ready, forms, beds, turf, regular, far, distant:distant.finish(), range:ranges[tier], update,
    reset(){near.value.z=-1; for(const im of pools) if(im) im.visible=false;}};
}
