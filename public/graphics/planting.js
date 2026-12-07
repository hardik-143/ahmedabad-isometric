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

// A scaffold of tapering limbs carries sprays at the terminal twigs. Each form
// is built once. The three growth habits share bark, leaf art and wind uniforms.
const treeNames = ['neem', 'banyan', 'peepal', 'gulmohar', 'palm', 'ashoka'];
const habits = [
  // spread, live crown base, vertical rise, terminal spray width
  [2.15, 1.85, 3.7, 2.05], [3.1, 1.55, 3.2, 2.25], [2.35, 2.05, 4.1, 2.0],
  [3.35, 1.9, 2.5, 2.28], [2.15, 5.5, 1.1, 1.15], [1.02, .95, 5.3, 1.25],
];
function treeForm(species, habit) {
  const g = new PlantGeometry(), r = seedStream(9681 + species * 283 + habit * 1117);
  const [span, base, rise, spray] = habits[species];
  const v = (x,y,z) => new THREE.Vector3(x,y,z);
  const lean = (habit - 1) * .53 + .12, thick = [.20,.31,.22,.21,.20,.14][species];
  const fork = v(lean*.35, base*(.87+.22*r()), .13*r()-.07);
  const knee = v(-lean*.2, fork.y*.44, .1);
  g.branch(v(0,0,0),knee,thick*1.3,thick*.92,8);
  g.branch(knee,fork,thick*.92,thick*.69,7);
  if (species===4) {
    for (let i=0;i<14;i++) {
      const a=i*2.4+r()*.35, reach=span*(.72+r()*.51);
      g.card(fork.x+Math.cos(a)*reach*.51, fork.y+r()*.4, fork.z+Math.sin(a)*reach*.51,
        reach*1.9,1.05,a,.23,4,1,-.55-r()*.95);
    }
    return g.finish();
  }
  const layers=species===5?10:7+habit;
  for(let i=0;i<layers;i++) {
    const t=i/(layers-1), a=i*2.399+r()*.43, dx=Math.cos(a), dz=Math.sin(a);
    const s=span*(.80+.34*r())*(1-.59*t)*(1+.16*dx*(habit-1));
    const origin=v(fork.x+lean*t,fork.y+rise*t*.77,fork.z+.17*t);
    if(i===0) g.branch(fork,v(fork.x+lean,fork.y+rise*.82,fork.z+.17),thick*.68,.032,6);
    const elbow=v(origin.x+dx*s*.43,origin.y+(.37+.49*r()),origin.z+dz*s*.43);
    const shoulder=v(origin.x+dx*s,origin.y+rise*(.23+.13*r()),origin.z+dz*s);
    g.branch(origin,elbow,thick*(.48-.18*t),.057,5);
    g.branch(elbow,shoulder,.062,.028,5);
    for(const sign of [-1,1]) {
      const fan=a+sign*(.41+r()*.58), forkLength=spray*(.26+r()*.22);
      const tip=v(shoulder.x+Math.cos(fan)*forkLength, shoulder.y+.18+r()*.68,shoulder.z+Math.sin(fan)*forkLength);
      g.branch(shoulder,tip,.034,.011,4);
      const w=spray*(.9+.33*r()), h=w*(species===5?1.36:species===3?.70:.95);
      if(sign<0 && i%2===0) {
        g.card(elbow.x*.44+tip.x*.56,shoulder.y-h*.29,elbow.z*.44+tip.z*.56,w*.86,h*.91,fan+.62,.21,species===5?2:species,1);
      }
      g.card(tip.x,tip.y-h*.24,tip.z,w,h,fan,r()*.46,species===5?2:species,1,sign*w*.12);
      g.card(tip.x,tip.y-h*.16,tip.z,w*.91,h*.94,fan+1.47,-.22,species===5?2:species,1);
    }
    if(species===1 && i<3) {
      const toe=v(shoulder.x*.91,.02,shoulder.z*.91);
      g.branch(toe,shoulder,.048,.032,5);
      g.branch(v(shoulder.x*.79,shoulder.y*.38,shoulder.z*.83),shoulder,.017,.022,4);
    }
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
        vMapUv.x += floor(instanceColor.r + .5) * .125; vMapUv.y -= floor(instanceColor.b + .5) * .75;`)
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
  const forms = Array.from({length:treeNames.length*3}, (_,i)=>treeForm(i%treeNames.length, Math.floor(i/treeNames.length)));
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
    const rows=forms.map(()=>[]);
    for (const ch of chunks) {
      if (!ch.treeTypes || !ch.trees?.[0]?.visible || Math.abs(ch.ox-x)>500+radius || Math.abs(ch.oz-z)>500+radius) continue;
      const data=ch.tcol;
      for (let i=0; i<ch.treeTypes.length; i++) {
        const o=i*4, dx=data[o]-x, dz=data[o+1]-z;
        if (data[o+3]===0 || dx*dx+dz*dz>=radius*radius) continue;
        rows[ch.treeTypes[i] + (ch.treeYaw[i] % 3)*treeNames.length].push(ch,i);
      }
    }
    near.value.set(x,z,radius);
    rows.forEach((rows,k)=>{
      const count=rows.length/2;
      let im=pools[k];
      if (!count && !im) return;
      if (!im || im.instanceMatrix.count<count) {
        if (im) { group.remove(im); im.dispose(); }
        im=new THREE.InstancedMesh(forms[k],regular,Math.max(16, 2**Math.ceil(Math.log2(Math.max(1,count)))));
        im.name='Near '+treeNames[k%treeNames.length]+' '+Math.floor(k/treeNames.length);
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
