// Repeated riverside bays follow chainage on the surveyed retaining wall.
// Each 192 m stretch shares unit geometry and can be culled independently.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

function bayModel(type) {
  const parts=[], paint=new THREE.Color();
  function piece(geometry,color,x,y,z) {
    const g=geometry.index ? geometry.toNonIndexed() : geometry;
    if(g!==geometry) geometry.dispose();
    g.deleteAttribute('uv');g.translate(x,y,z);paint.set(color);
    const colors=new Float32Array(g.attributes.position.count*3);
    for(let i=0;i<colors.length;i+=3)paint.toArray(colors,i);
    g.setAttribute('color',new THREE.BufferAttribute(colors,3));parts.push(g);
  }
  const box=(x,y,z,w,h,d,c)=>piece(new THREE.BoxGeometry(w,h,d),c,x,y,z);
  const stone='#af9981',edge='#d0bfa4',metal='#395257',wood='#785a41';
  if(type==='seat') {
    for(const x of [-1.28,1.28])box(x,.23,.47,.32,.46,.72,stone);
    for(let j=0;j<5;j++)box(0,.5,.21+j*.135,3.52,.095,.115,wood);
    for(let j=0;j<3;j++)box(0,.72+j*.12,.15,3.52,.092,.09,wood);
    for(const x of [-1.28,1.28])box(x,.62,.12,.07,.81,.12,metal);
  } else if(type==='shade') {
    for(const x of [-2.24,2.24]) {
      box(x,1.43,.28,.16,2.86,.22,metal);
      const brace=new THREE.BoxGeometry(.095,.095,1.40);brace.rotateX(-.42);piece(brace,metal,x,2.54,.76);
    }
    for(let i=0;i<11;i++)box(0,2.91,.13+i*.139,5.05,.105,.083,wood);
    for(const x of [-2.24,2.24])box(x,2.8,.85,.14,.12,1.79,metal);
  } else if(type==='planter') {
    box(0,.25,.43,3.91,.5,.88,stone);box(0,.52,.43,4.04,.07,.98,edge);
    box(0,.566,.43,3.78,.035,.76,'#594b36');
    // Folded strap leaves form discrete rosettes with an arched midrib.
    const points=[];
    for(let clump=0;clump<9;clump++) for(let j=0;j<15;j++) {
      const a=j*2.399+clump, len=.25+.19*(1+Math.cos(j*8+clump))*.5;
      const cx=-1.68+clump*.422, cz=.43+.11*Math.sin(clump*4.3);
      const point=(dist,h,w)=>[cx+Math.cos(a)*dist-Math.sin(a)*w,h,cz+Math.sin(a)*dist+Math.cos(a)*w];
      const root=point(0,.56,0),l=point(len*.49,.80,.047),r=point(len*.49,.80,-.047),rib=point(len*.46,.83,0),tip=point(len,.77+.17*Math.cos(j*.63),0);
      for(const tri of [[root,l,rib],[root,rib,r],[l,tip,rib],[rib,tip,r]])points.push(...tri.flat());
    }
    const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(points,3));g.computeVertexNormals();
    piece(g,'#75835b',0,0,0);
  } else { // a cast pilaster, a bronze drain grille and a shielded downlight
    box(0,2.23,.057,.42,4.46,.19,stone);box(0,.43,.19,.67,.87,.26,stone);
    box(0,4.33,.14,.76,.27,.31,edge);
    box(0,.54,.343,.34,.39,.043,metal);
    for(let j=0;j<5;j++)box(0,.40+j*.062,.372,.29,.025,.055,'#918a79');
    box(0,2.88,.20,.52,.18,.31,metal);box(0,2.783,.235,.42,.028,.19,'#e6d9ac');
  }
  const g=mergeGeometries(parts);parts.forEach(p=>p.dispose());return g;
}
export function promenadeBays(R, {onPath, underBridge, nearSupport, addLight, addBox}) {
  const types=['seat','shade','planter','pilaster'];
  const geometry=Object.fromEntries(types.map(t=>[t,bayModel(t)]));
  const mat=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.81,side:THREE.DoubleSide});
  const groups=new Map(), out=[];
  for(const wall of R.walls) {
    let travelled=0,next=6, bay=0;
    for(let i=0;i+3<wall.length;i+=2) {
      const dx=wall[i+2]-wall[i],dz=wall[i+3]-wall[i+1],len=Math.hypot(dx,dz);if(!len)continue;
      const ux=dx/len,uz=dz/len;
      while(next<travelled+len) {
        const t=next-travelled,x=wall[i]+ux*t,z=wall[i+1]+uz*t; next+=11;bay++;
        let nx=-uz,nz=ux;if(!onPath(x+nx*2,z+nz*2)){nx=-nx;nz=-nz;}
        if(!onPath(x+nx*2,z+nz*2)||nearSupport(x,z,3)||
           R.stairs.some(p=>Math.hypot(x-p[0],z-p[1])<11))continue;
        const key=Math.floor(x/192)+','+Math.floor(z/192);
        if(!groups.has(key))groups.set(key,new Map());
        const add=(type)=>{
          const row=groups.get(key);if(!row.has(type))row.set(type,[]);
          const m=new THREE.Matrix4().makeRotationY(Math.atan2(nx,nz));
          m.setPosition(x,R.py,z);row.get(type).push(m);
        };
        add('pilaster');
        if(bay%3===0) addLight(x+nx*.4,R.py+2.77,z+nz*.4,0xffddaa,11,7.5);
        if(bay%3!==1 || !onPath(x+nx*4.2,z+nz*4.2)) continue;
        const seat=bay%2===0;add(seat?'seat':'planter');
        addBox([x+nx*.45,z+nz*.45,ux,uz,seat?1.77:2.02,.48,R.py+(seat?1.01:.55),R.py]);
        if(seat&&bay%4===0&&!underBridge(x,z,3))add('shade');
      }
      travelled+=len;
    }
  }
  for(const row of groups.values())for(const [type,matrices] of row) {
    const mesh=new THREE.InstancedMesh(geometry[type],mat,matrices.length);
    matrices.forEach((m,i)=>mesh.setMatrixAt(i,m));mesh.computeBoundingSphere();
    mesh.name='Lower promenade '+type;mesh.renderOrder=10;mesh.receiveShadow=true;mesh.castShadow=true;out.push(mesh);
  }
  return out;
}
