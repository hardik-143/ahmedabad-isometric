import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { catalogue, polygonContains, readPlan, segmentCrosses, worldCorners } from './layout.mjs';

const area = (ring) => ring.reduce((sum,p,i) => {
  const q=ring[(i+1)%ring.length];return sum+p[0]*q[1]-p[1]*q[0];
},0);
const pad = .015;
const distance2ToEdge = (x,z,a,b) => {
  const dx=b[0]-a[0],dz=b[1]-a[1];
  const t=Math.max(0,Math.min(1,((x-a[0])*dx+(z-a[1])*dz)/(dx*dx+dz*dz||1)));
  return (x-a[0]-dx*t)**2+(z-a[1]-dz*t)**2;
};

function footprintKey(ring) {
  const sorted=ring.map(([x,z])=>`${Math.round(x*10)},${Math.round(z*10)}`).sort();
  let key=2166136261;
  for (const v of sorted.join(';')) key=Math.imul(key^v.charCodeAt(0),16777619);
  return 'amd-'+(key>>>0).toString(16).padStart(8,'0');
}

function streetBuildings(AMD,site,reach=108) {
  const result=new Map();
  for(const chunk of AMD.STR.grid.values()){
    if (!chunk.wS || Math.abs(chunk.ox-site.x)>620 || Math.abs(chunk.oz-site.z)>620) continue;
    const {b,c}=chunk.wS;
    for (const data of [b,c]) {
      if(!data) continue;
      let vertex=0,ringIndex=0;
      for(let i=0;i<data.n;i++) {
        const ring=[];
        const vertices=data.rl[ringIndex];
        if (!(data===b && c && data.kind[i]===1) && data.bes?.[i]!==255) {
          const x0=chunk.ox+data.abs[vertex*2]*.1, z0=chunk.oz+data.abs[vertex*2+1]*.1;
          if(Math.abs(x0-site.x)<reach+35 && Math.abs(z0-site.z)<reach+35){
            for(let k=0;k<vertices;k++) {
              const a=(vertex+k)*2;
              ring.push([+(chunk.ox+data.abs[a]*.1).toFixed(2),+(chunk.oz+data.abs[a+1]*.1).toFixed(2)]);
            }
            const x=ring.reduce((s,p)=>s+p[0],0)/vertices, z=ring.reduce((s,p)=>s+p[1],0)/vertices;
            const distance=Math.hypot(x-site.x,z-site.z);
            if (distance<reach && vertices>=3) {
              const id=footprintKey(ring);
              result.set(id,{id,ring,x,z,distance,storeys:data.floors[i],height:data.floors[i]*3.1+.50,
                provenance:'Surveyed',pol:!!data.polT[i],streetEdge:data.face[i]<vertices?data.face[i]:null,clockwise:area(ring)<0});
            }
          }
        }
        for (let k=0;k<data.rc[i];k++) vertex+=data.rl[ringIndex++];
      }
    }
  }
  return [...result.values()].sort((a,b)=>a.distance-b.distance);
}

function keepOriginalKit(kit, filteredRows) {
  const all=new Map(kit.cells);
  const set=kit.set.bind(kit),remove=kit.remove.bind(kit);
  const apply=(key,rows)=>{
    const shown=filteredRows(rows);
    if(shown.length)set(key,shown);
    else remove(key);
  };
  kit.set=(key,rows)=>{
    all.set(key,rows);
    apply(key,rows);
  };
  kit.remove=(key)=>{
    all.delete(key);
    remove(key);
  };
  return () => {
    for (const [key,rows] of all) apply(key,rows);
  };
}

function paverMaterial(THREE) {
  const loader=new THREE.TextureLoader();
  const material=new THREE.MeshStandardMaterial({color:0xa79f90,roughness:.90});
  for (const [field,file] of [['map','color'],['normalMap','normal'],['roughnessMap','roughness']]) {
    loader.load('/assets/external/pavers/'+file+'.webp',(tex)=>{
      tex.wrapS=tex.wrapT=THREE.RepeatWrapping;
      if(field==='map')tex.colorSpace=THREE.SRGBColorSpace;
      material[field]=tex;
      if(field==='map')material.color.set(0xb4ad9e);
      material.needsUpdate=true;
    },undefined,()=>{});
  }
  return material;
}

export async function installStreetStudio({THREE,AMD,camera,scene,groundAt,roadAt,roadClearance,waterAt,promAt,reservedGround,nearProp}) {
  const canvas=AMD.renderer.domElement;
  const overlay=new THREE.Group(), guides=new THREE.Group();
  overlay.name='Asset Studio street composition';
  guides.name='Asset Studio clearance preview';
  scene.add(overlay,guides);
  const pavers=paverMaterial(THREE);
  const verge=new THREE.MeshStandardMaterial({color:0x65594b,roughness:1});
  const leaves=new THREE.MeshStandardMaterial({color:0x556648,roughness:.94,flatShading:true});
  const curb=new THREE.MeshStandardMaterial({color:0x97938a,roughness:.78});
  const stripes=new THREE.MeshStandardMaterial({color:0xd1c7a7,roughness:.94});
  const raycaster=new THREE.Raycaster();
  let plan, candidate=true, showClearance=false, selected='', survey=[], occupancy=[], mode='', kit, replay=()=>{};
  let frameMaterials=[], bench, benchError;
  let lastConflicts=[];
  const listeners=new Set();
  const emit=(event)=>{for(const f of listeners) f(event);};
  const boot=new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
    .loadAsync('/assets/external/painted-wooden-bench.glb').then(g=>{
      bench=g.scene;bench.updateMatrixWorld(true);render();
      emit({type:'asset',name:'PaintedBench'});
    }).catch(e=>{benchError=e.message;emit({type:'asset',name:'PaintedBench',error:benchError});});

  function waitFor(condition,timeout=15000) {
    return new Promise((resolve,reject)=>{
      const started=performance.now();
      function poll(){
        if(condition()){resolve();return;}
        if(performance.now()-started>=timeout){reject(new Error('The streamed street did not finish loading. Try the location again.'));return;}
        setTimeout(poll,120);
      }
      poll();
    });
  }
  function lines(points, colour, object=guides, closed=true) {
    const poly=closed?[...points,points[0]]:points;
    const geom=new THREE.BufferGeometry().setFromPoints(poly.map(p=>new THREE.Vector3(...p)));
    const mat=new THREE.LineBasicMaterial({color:colour,depthTest:false});
    frameMaterials.push(mat);
    const line=new THREE.Line(geom,mat);
    line.userData.owned=true;
    line.renderOrder=99;
    object.add(line);
  }
  function mesh(parent,geometry,material,x,y,z) {
    const object=new THREE.Mesh(geometry,material);
    object.position.set(x,y,z);
    object.userData.owned=true;
    object.renderOrder=10;
    object.receiveShadow=true;
    parent.add(object);
    return object;
  }
  function paving(parent,item) {
    const spec=catalogue[item.asset], w=spec.width, d=spec.depth;
    if (item.asset==='PlantingBed') {
      mesh(parent,new THREE.BoxGeometry(w,.075,d),verge,0,.01,0);
      for(const side of [-1,1]) {
        mesh(parent,new THREE.BoxGeometry(w,.10,.11),curb,0,.045,side*d*.5);
      }
      for(const side of [-1,1]) {
        mesh(parent,new THREE.BoxGeometry(.11,.10,d),curb,side*w*.5,.045,0);
      }
      for(const [x,z,scale] of [[-.83,.16,.77],[-.44,-.28,.6],[.05,.1,.93],[.55,-.2,.65],[.94,.12,.72]]) {
        const plant=mesh(parent,new THREE.IcosahedronGeometry(.30,1),leaves,x,.18*scale,z);
        plant.scale.set(scale*1.18,scale*.8,scale);plant.castShadow=true;
      }
      return;
    }
    const surf=new THREE.PlaneGeometry(w,d).rotateX(-Math.PI*.5);
    const uv=surf.getAttribute('uv');
    const tileSize=1.15;
    for(let i=0;i<uv.count;i++)uv.setXY(i,uv.getX(i)*w*item.width/tileSize,uv.getY(i)*d*item.depth/tileSize);
    mesh(parent,surf,pavers,0,.008,0);
    if(item.asset==='ParkingPair') {
      for(const x of [-w*.46,0,w*.46]) mesh(parent,new THREE.BoxGeometry(.043,.009,d*.82),stripes,x,.015,0);
      mesh(parent,new THREE.BoxGeometry(w*.922,.009,.049),stripes,0,.015,-d*.41);
    }
  }
  function makeModel(item,parent) {
    if(catalogue[item.asset].width) {
      paving(parent,item);return;
    }
    if(item.asset==='PaintedBench') {
      if(bench) {
        const piece=bench.clone(true);
        piece.traverse(node=>{if(node.isMesh){node.castShadow=true;node.receiveShadow=true;node.renderOrder=10;}});
        parent.add(piece);
      }
      return;
    }
    const pool=kit?.pools.get(item.asset);
    if(!pool)return;
    const instance=new THREE.Mesh(pool.mesh.geometry,pool.mesh.material);
    instance.matrixAutoUpdate=false;
    instance.matrix.copy(pool.decode);
    instance.renderOrder=10;
    instance.castShadow=!['TreePit','WalkPavers'].includes(item.asset);
    instance.receiveShadow=true;
    parent.add(instance);
  }
  const boundsMemo=new Map();
  function size(asset) {
    if(boundsMemo.has(asset))return boundsMemo.get(asset);
    const spec=catalogue[asset], pool=kit?.pools.get(asset);
    let out;
    if(spec.width)out={minX:-spec.width/2,maxX:spec.width/2,minZ:-spec.depth/2,maxZ:spec.depth/2,maxY:.12};
    else if(asset==='PaintedBench' && bench) {
      const box=new THREE.Box3().setFromObject(bench);
      out={minX:box.min.x,maxX:box.max.x,minZ:box.min.z,maxZ:box.max.z,maxY:box.max.y};
    } else if(pool) {
      const geo=pool.mesh.geometry;
      if(!geo.boundingBox)geo.computeBoundingBox();
      const box=geo.boundingBox.clone().applyMatrix4(pool.decode);
      out={minX:box.min.x,maxX:box.max.x,minZ:box.min.z,maxZ:box.max.z,maxY:box.max.y};
    }
    if(out)boundsMemo.set(asset,out);
    return out;
  }
  function replacements(rows) {
    if(!candidate||!plan)return rows;
    const edits=plan.items.filter(p=>p.replaces && survey.some(b=>b.id===p.anchor?.building));
    if(!edits.length)return rows;
    return rows.filter(row=>!edits.some(edit=>{
      if(Math.abs(row.y-edit.y)>.60)return false;
      const angle=edit.yaw*Math.PI/180, ux=Math.cos(angle),uz=Math.sin(angle);
      if(row.ux*ux+row.uz*uz<.68)return false;
      const dx=row.x-edit.x,dz=row.z-edit.z;
      return Math.abs(dx*ux+dz*uz) < edit.width*2.08 && Math.abs(-dx*uz+dz*ux)<1.5;
    }));
  }
  function conflictFor(item, corners, boxes) {
    const spec=catalogue[item.asset], flags=[];
    if(item.anchor && !survey.some(b=>b.id===item.anchor.building)) flags.push('Surveyed anchor outside the currently loaded footprints');
    let road=false, restricted=false, props=false, building=false;
    const centre=corners[0].map((v,k)=>(v+corners[2][k])*.5);
    for(const [x,z] of [...corners,centre]) {
      const i=AMD.nearestRoad(x,z), sidewalk=i>=0 ? AMD.ROADS.sw[i]*.1 : 0;
      if(i>=0 && roadClearance(x,z)<((spec.role==='surface')?.02:Math.max(.12,sidewalk-.10)))road=true;
      if(waterAt(x,z)||promAt(x,z)||reservedGround(x,z))restricted=true;
      if(item.y<1.55 && spec.role!=='surface' && nearProp(x,z,.14))props=true;
      if(!survey.some(b=>b.id!==item.anchor?.building && polygonContains(b.ring,x,z)))continue;
      building=true;
    }
    if(road)flags.push('Road or pedestrian clearance');
    if(restricted)flags.push('Protected space or water');
    if(props)flags.push('Fixed prop nearby');
    if(item.y<1.4 && AMD.WCOL.T) {
      const t=AMD.WCOL.T;
      for(let i=0;i<t.length;i+=4){
        if(Math.hypot(centre[0]-t[i],centre[1]-t[i+1])>20)continue;
        const hit=polygonContains(corners,t[i],t[i+1]) ||
          corners.some((a,k)=>distance2ToEdge(t[i],t[i+1],a,corners[(k+1)%4])<t[i+2]**2);
        if(hit){flags.push('Existing tree trunk or circular obstacle');break;}
      }
    }
    if(building || occupancy.some(({a,b,kind,minY,maxY})=>kind===0 && item.y<maxY && item.y+size(item.asset).maxY>minY &&
      corners.some((v,i)=>segmentCrosses(v,corners[(i+1)%4],a,b))))flags.push('Existing building fabric');
    if(spec.role==='solid' && boxes.some(peer=>peer.item!==item && catalogue[peer.item.asset].role==='solid' &&
      (peer.corners.some(p=>polygonContains(corners,...p)) || corners.some(p=>polygonContains(peer.corners,...p)) ||
       peer.corners.some((a,i)=>corners.some((c,j)=>segmentCrosses(a,peer.corners[(i+1)%4],c,corners[(j+1)%4])))))) {
      flags.push('Intersects another proposed solid');
    }
    return [...new Set(flags)];
  }
  function removeChildren(folder) {
    for(const obj of [...folder.children]) {
      obj.traverse(o=>{if(o.userData.owned)o.geometry?.dispose();});
      folder.remove(obj);
    }
  }
  function drawContext() {
    const base=survey.find(b=>b.id===selected);
    if(base)lines(base.ring.map(([x,z])=>[x,.08,z]),0x89e7e2,guides);
    if(!showClearance)return;
    const here=plan?.view;
    if(!here)return;
    const ranges=[...occupancy.filter(s=>Math.hypot((s.a[0]+s.b[0])*.5-here.x,(s.a[1]+s.b[1])*.5-here.z)<36)];
    for (const row of ranges) {
      const {a,b,kind}=row;
      lines([[a[0],.073,a[1]],[b[0],.073,b[1]]],kind>=2?0xca9a62:0x9cadbb,guides,false);
    }
    for (const i of roadsNear(here,24)) {
      const r=AMD.ROADS, w=r.hw[i]*.1, lengths=r.L[i], n=Math.max(1,Math.ceil(lengths/8));
      if(n>40)continue;
      for (const side of [-1,1]) {
        const pts=[];
        for(let j=0;j<=n;j++) {
          const p=roadAt(i,j*lengths/n,1,side*w,{});
          pts.push([p.x,p.y+.107,p.z]);
        }
        lines(pts,0xe8ae66,guides,false);
      }
    }
  }
  function roadsNear(p,radius) {
    const r=AMD.ROADS, result=[];
    if(!r)return result;
    for(let i=0;i<r.n;i++) {
      if(r.br[i]||r.ghost[i])continue;
      const start=r.start[i], length=r.lens[i];
      for(let q=1;q<length;q++){
        const a=(start+q-1)*2,b=a+2;
        if(distance2ToEdge(p.x,p.z,[r.xy[a]*.5,r.xy[a+1]*.5],[r.xy[b]*.5,r.xy[b+1]*.5])<=radius*radius){
          result.push(i);break;
        }
      }
    }
    return result;
  }
  function render() {
    removeChildren(overlay);
    removeChildren(guides);
    for(const mat of frameMaterials)mat.dispose();
    frameMaterials=[];
    overlay.visible=candidate;
    lastConflicts=[];
    if(!plan || !kit)return;
    const boxes=plan.items.filter(p=>size(p.asset)).map(item=>({item,corners:worldCorners(item,size(item.asset))}));
    for(const item of plan.items) {
      const info=boxes.find(b=>b.item===item);
      if(!info) {
        lastConflicts.push({id:item.id,flags:[benchError&&item.asset==='PaintedBench'?'Bench asset unavailable':'Waiting for asset geometry']});
        continue;
      }
      const group=new THREE.Group();
      group.position.set(item.x,item.y+pad,item.z);
      group.rotation.y=-item.yaw*Math.PI/180;
      group.scale.set(item.width,1,item.depth);
      makeModel(item,group);
      overlay.add(group);
      const flags=conflictFor(item,info.corners,boxes);
      lastConflicts.push({id:item.id,flags});
      if(showClearance && candidate) {
        const h=Math.max(.10,item.y+.05), colour=flags.length?0xf57b6d:0x87d5b4;
        if(catalogue[item.asset].role==='gate') {
          const s=size(item.asset);
          for(const side of [-1,1]) {
            const p={...item}, a=p.yaw*Math.PI/180;
            p.x+=side*1.82*p.width*Math.cos(a);p.z+=side*1.82*p.width*Math.sin(a);
            const post=worldCorners(p,{minX:-.19,maxX:.19,minZ:s.minZ,maxZ:s.maxZ});
            lines(post.map(([x,z])=>[x,h,z]),colour);
          }
        } else lines(info.corners.map(([x,z])=>[x,h,z]),colour);
      }
    }
    drawContext();
    AMD.poke();
  }
  function surveyNow() {
    survey=streetBuildings(AMD,plan.view);
    occupancy=[];
    const e=AMD.WCOL.E||[];
    for(let i=0;i<e.length;i+=7) {
      const ax=e[i],az=e[i+1],bx=e[i+2],bz=e[i+3];
      if(distance2ToEdge(plan.view.x,plan.view.z,[ax,az],[bx,bz])<145**2) {
        occupancy.push({a:[ax,az],b:[bx,bz],minY:e[i+4],maxY:e[i+5],kind:e[i+6]});
      }
    }
  }
  async function load(input) {
    plan=readPlan(input);
    selected='';
    await waitFor(()=>window.AMD?.WALK.on && AMD.WALK.av?.mixer && AMD.DRESS.frontage?.authored);
    if(!kit) {
      kit=AMD.DRESS.frontage;
      replay=keepOriginalKit(kit,replacements);
    }
    AMD.travelTo({ ...plan.view, name:plan.name });
    AMD.WALK.pitch=AMD.WALK.pitchEff=plan.view.pitch;
    await new Promise(r=>setTimeout(r,650));
    await waitFor(()=>!AMD.STR.busy && !AMD.STR.pend.length && AMD.queue===0 &&
      AMD.DRESS.cells.size>=5);
    AMD.colBuild(AMD.WALK.P.x,AMD.WALK.P.z);
    surveyNow();
    replay();kit.update(AMD.WALK.P.x,AMD.WALK.P.z,true);render();
    return api.state();
  }
  function snap({building,edge,along,y,width,depth,asset}) {
    const b=survey.find(o=>o.id===building);
    if(!b||edge<0||edge>=b.ring.length)throw new Error('Select an edge from a loaded surveyed building.');
    const a=b.ring[edge],q=b.ring[(edge+1)%b.ring.length], dx=q[0]-a[0],dz=q[1]-a[1];
    // Matches the application's original outward edge convention.
    const len=Math.hypot(dx,dz), offset=.045;
    return {x:+(a[0]+dx*along-dz/len*offset).toFixed(3),z:+(a[1]+dz*along+dx/len*offset).toFixed(3),
      y,yaw:+(Math.atan2(dz,dx)*180/Math.PI).toFixed(2),width,depth,asset,
      anchor:{building:b.id,edge:[...a,...q],along},replaces:true};
  }
  function pickBuilding() {
    const v=new THREE.Vector3(),a=new THREE.Vector3(),b=new THREE.Vector3(),c=new THREE.Vector3();
    let closest=Infinity,result;
    for(const building of survey)for(let i=0;i<building.ring.length;i++) {
      const p=building.ring[i],q=building.ring[(i+1)%building.ring.length];
      const h=building.height;
      const ap=a.set(p[0],0,p[1]),bq=b.set(q[0],0,q[1]),cq=c.set(q[0],h,q[1]);
      let hit=raycaster.ray.intersectTriangle(ap,bq,cq,false,v);
      if(!hit)hit=raycaster.ray.intersectTriangle(ap,cq,b.set(p[0],h,p[1]),false,v);
      const d=hit?hit.distanceToSquared(camera.position):Infinity;
      if(d<closest){closest=d;result={building:building.id,edge:i};}
    }
    return result;
  }
  function pointer(event) {
    if(!mode||event.button!==0||event.target!==canvas)return;
    event.stopImmediatePropagation();
    event.preventDefault();
    const action=mode;
    mode='';
    const box=canvas.getBoundingClientRect();
    raycaster.setFromCamera({x:(event.clientX-box.x)/box.width*2-1,y:1-(event.clientY-box.y)/box.height*2},camera);
    if(action==='building') {
      const b=pickBuilding();
      if(b)selected=b.building;
      render();emit({type:'pick-building',...b});
    } else {
      const hit=raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0,1,0),0),new THREE.Vector3());
      if(!hit||Math.hypot(hit.x-AMD.WALK.P.x,hit.z-AMD.WALK.P.z)>140) {emit({type:'pick-position'});return;}
      emit({type:'pick-position',x:+hit.x.toFixed(2),z:+hit.z.toFixed(2),y:+groundAt(hit.x,hit.z,0).toFixed(3)});
    }
  }
  window.addEventListener('pointerdown',pointer,true);
  const api={
    load, snap,
    whenReady:()=>boot,
    listen(fn){listeners.add(fn);return()=>listeners.delete(fn);},
    state:()=>({candidate,showClearance,selected,survey,conflicts:lastConflicts,plan,bench:!!bench}),
    camera:()=>({position:camera.position.toArray(),quaternion:camera.quaternion.toArray(),fov:camera.fov}),
    pick(action){mode=action;},
    select(id){selected=id;emit({type:'changed'});render();},
    baseline(on){candidate=!on;replay();if(kit)kit.update(AMD.WALK.P.x,AMD.WALK.P.z,true);render();},
    clearance(show){showClearance=show;render();},
    apply(value){plan=readPlan(value);replay();if(kit)kit.update(AMD.WALK.P.x,AMD.WALK.P.z,true);render();return api.state();},
  };
  window.assetStreet=api;
}
