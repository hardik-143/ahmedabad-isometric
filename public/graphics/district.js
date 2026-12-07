// Local meshes authored in tools/district_blender.py. Each primitive is instanced
// within its own landmark so the renderer can cull the two districts independently.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

let library;
export function districtKit() {
  if (!library) library = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
    .loadAsync('models/district.glb').then(({scene}) => {
      scene.updateMatrixWorld(true);
      return scene;
    }).catch(error => { library = null; throw error; });
  return library;
}

export function siteMatrix(x, y, z, yaw, scale = 1) {
  return new THREE.Matrix4().makeRotationY(yaw)
    .scale(new THREE.Vector3(scale, scale, scale)).setPosition(x,y,z);
}

export function districtInstances(kit, name, sites, add, surface, tint) {
  if (!sites.length) return;
  const node = kit.getObjectByName(name), matrix = new THREE.Matrix4();
  node.traverse(part => {
    if (!part.isMesh) return;
    const mesh = new THREE.InstancedMesh(part.geometry,
      surface ? surface(part.material) : part.material, sites.length);
    sites.forEach((site,i) => {
      mesh.setMatrixAt(i, matrix.multiplyMatrices(site, part.matrixWorld));
      if (tint) mesh.setColorAt(i,tint(i));
    });
    mesh.castShadow = true; mesh.receiveShadow = true; mesh.renderOrder = 10;
    mesh.computeBoundingSphere(); mesh.name = name + ' · ' + part.material.name;
    add(mesh);
  });
}

export const cartKind = kit => ({ tawa:'TawaLari', grill:'TawaLari', ice:'KulfiLari' })[kit] || 'TeaLari';

// Pigment on both timber fascia boards. Rows share one texture and mesh at each site.
export function cartBoards(stalls, paint, filtering, add, kind, emit) {
  if (!stalls.length) return;
  const specs={
    cart:{sides:[-1,1],width:2.72,height:.373,front:1.050,y:2.310},
    shop:{sides:[1],width:2.98,height:.398,front:.422,y:2.87},
    court:{sides:[1],width:4.64,height:.398,front:.389,y:2.87},
  };
  const spec=specs[kind];
  const columns=4, width=512, height=128, rows=2**Math.ceil(Math.log2(Math.ceil(stalls.length/columns)));
  const atlas=document.createElement('canvas'); atlas.width=columns*width; atlas.height=rows*height;
  const ctx=atlas.getContext('2d'), faces=[];
  for (const [i,stall] of stalls.entries()) {
    const [gu,en,ink] = stall.label;
    const source=paint(gu,en,ink);
    const col=i%columns, row=Math.floor(i/columns);
    ctx.drawImage(source.image,col*width,row*height,width,height); source.dispose();
    for (const side of spec.sides) {
      const g=new THREE.PlaneGeometry(spec.width,spec.height), uv=g.attributes.uv;
      for (let j=0;j<uv.count;j++) {
        uv.setXY(j,(col+.005+.99*uv.getX(j))/columns,(rows-1-row+.012+.976*uv.getY(j))/rows);
      }
      g.rotateY(side*Math.PI/2); g.translate(side>0?spec.front:-.930,spec.y,0);
      g.applyMatrix4(stall.matrix); faces.push(g);
    }
  }
  const texture=new THREE.CanvasTexture(atlas); texture.colorSpace=THREE.SRGBColorSpace; texture.anisotropy=filtering;
  const material=new THREE.MeshStandardMaterial({map:texture, roughness:.63,
    emissiveMap:texture, emissive:0xffffff, emissiveIntensity:.12});
  if(emit) emit(material);
  const merged=mergeGeometries(faces); faces.forEach(g=>g.dispose());
  const mesh=new THREE.Mesh(merged,material); mesh.name=kind==='cart'?'Painted food stall fascias':'Shop fascias';
  mesh.receiveShadow=true; mesh.renderOrder=10; add(mesh);
}

// These outer-ring edges are in metres in the shipped 1_-2 cells layer. An oriel
// faces the market aisle and projects from its first storey, above head height.
const marketEdges = [
  [1403.8,1249,1404.3,1266.9,4], [1416.5,1283.7,1415.7,1291.1,4],
  [1379.2,1276.6,1379.5,1271.8,2], [1364.1,1286.6,1365.1,1268.6,2],
  [1415,1290.3,1414.8,1294.5,3], [1414.8,1294.5,1414.6,1298.6,3],
];
// The district scenery and the city-wide frontage pool must not dress the same wall.
export function hasMarketElevation(ax,az,bx,bz) {
  if(ax<1360 || ax>1420 || az<1240 || az>1305) return false;
  const matches=(x,z,tx,tz)=>Math.abs(x-tx)<.12 && Math.abs(z-tz)<.12;
  return marketEdges.some(([x0,z0,x1,z1])=>
    (matches(ax,az,x0,z0) && matches(bx,bz,x1,z1)) ||
    (matches(ax,az,x1,z1) && matches(bx,bz,x0,z0)));
}

export function marketBays(kit,add,surface,paint,filtering,emit) {
  const sites=[], shops=[], boards=[];
  const trades=[
    ['સોની બજાર','SILVER ORNAMENTS','#3e635a'],['ઝવેરી પેઢી','JEWELLERY WORKS','#803f35'],
    ['ચાંદી કામ','SILVERSMITH','#58536a'],['સોનાની દુકાન','GOLDSMITH','#86652e'],
  ];
  for(const [ax,az,bx,bz,floors] of marketEdges){
    const dx=bx-ax,dz=bz-az,L=Math.hypot(dx,dz),nx=-dz/L,nz=dx/L;
    const count=Math.max(1,Math.floor(L/4.05));
    for(let j=0;j<count;j++) {
      const t=(j+.5)/count,x=ax+dx*t+.10*nx,z=az+dz*t+.10*nz;
      const yaw=Math.atan2(-nz,nx);
      const ground=siteMatrix(x,.03,z,yaw);
      sites.push(siteMatrix(x,3.45,z,yaw)); shops.push(ground);
      boards.push({label:trades[(sites.length+j)%trades.length],matrix:ground});
      if(floors>2 && count>1) sites.push(siteMatrix(x,6.57,z,Math.atan2(-nz,nx)));
    }
  }
  districtInstances(kit,'Oriel',sites,add,surface);
  districtInstances(kit,'GoldsmithFront',shops,add,surface);
  cartBoards(boards,paint,filtering,add,'shop',emit);
}

// A representative mixed-use elevation, mounted on the surveyed south wall
// of six-storey building 272 in the -1_-2 buildings layer by the restaurant.
export function patangCourt(kit,paint,filter,emit) {
  const ax=-312.3,az=1036.1,dx=44.2,dz=3.3,L=Math.hypot(dx,dz),nx=-dz/L,nz=dx/L;
  const yaw=Math.atan2(-nz,nx),sites=[[],[]],boards=[];
  const group=new THREE.Group(); const add=m=>group.add(m);
  const trades=[
    ['ચા ઘર','TEA HOUSE','#536761'],['કાપડ ભંડાર','COTTON TEXTILES','#7b5049'],
    ['પુસ્તક ઘર','BOOKS & STATIONERY','#855e3f'],['હસ્તકલા','HANDCRAFTS','#525e64'],
  ];
  for(let k=0;k<8;k++){
    const t=(k+.5)/8, x=ax+dx*t+.025*nx,z=az+dz*t+.025*nz;
    const m=siteMatrix(x,0,z,yaw);
    const screened=(k<2||k===4||k===7)?1:0;sites[screened].push(m);
    boards.push({matrix:m,label:trades[k%4]});
  }
  districtInstances(kit,'CourtBay',sites[0],add);
  districtInstances(kit,'CourtScreen',sites[1],add);
  cartBoards(boards,paint,filter,add,'court',emit);
  // Keep the decoration close to the streamed footprint. At greater distances
  // the city's ordinary survey mesh already draws the entire building.
  const lod=new THREE.LOD(); lod.name='Patang district · surveyed commercial frontage';
  lod.position.set(ax+dx*.5,0,az+dz*.5);group.position.copy(lod.position).negate();
  lod.addLevel(group,0);lod.addLevel(new THREE.Object3D(),220);
  return lod;
}

let stone;
export function districtPaving(filtering) {
  if(!stone){
    const load=name=>{
      const map=new THREE.TextureLoader().load('graphics/'+name);
      map.wrapS=map.wrapT=THREE.RepeatWrapping; map.anisotropy=filtering; return map;
    };
    const map=load('district-stone.webp');map.colorSpace=THREE.SRGBColorSpace;
    stone={map,normalMap:load('district-stone-normal.webp'),roughness:.82};
  }
  return new THREE.MeshStandardMaterial({...stone,normalScale:new THREE.Vector2(.70,.70)});
}

// Visible service court between the surveyed south wall and the next public
// road. The six tree wells are on the tree coordinates in this chunk's data.
export function courtPaving(clearance,filtering) {
  const ax=-312.3,az=1036.1,L=Math.hypot(44.2,3.3),ux=44.2/L,uz=3.3/L;
  const trees=[[-274.8,1083.2],[-289.9,1067.2],[-272.9,1068.7],[-268.5,1055.6],[-308.5,1047.1],[-262.8,1042.3]];
  const pp=[],uv=[],col=[],ix=[], material=districtPaving(filtering);
  material.vertexColors=true;
  const wp=(a,b)=>[ax+ux*a-uz*b,az+uz*a+ux*b];
  for(let a=0;a<L;a+=.8)for(let b=.1;b<47;b+=.8){
    const [cx,cz]=wp(a+.4,b+.4);
    if(clearance(cx,cz)<1.4) continue;
    const bed=trees.find(([x,z])=>Math.hypot(cx-x,cz-z)<1.38);
    if(bed)continue;
    const base=pp.length/3;
    const border=a<1.6||a>L-1.6||b>45||b>4&&b<4.9||b>40&&b<40.9;
    const tint=border?[.72,.70,.64]:[1,1,1];
    for(const [aa,bb] of [[a,b],[a,b+.8],[Math.min(a+.8,L),b+.8],[Math.min(a+.8,L),b]]){
      const [x,z]=wp(aa,bb);
      pp.push(x,.012,z); uv.push(aa/4.8,bb/4.8); col.push(...tint);
    }
    ix.push(base,base+1,base+2,base,base+2,base+3);
  }
  const geom=new THREE.BufferGeometry();geom.setAttribute('position',new THREE.Float32BufferAttribute(pp,3));
  geom.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));geom.setAttribute('color',new THREE.Float32BufferAttribute(col,3));
  geom.setIndex(ix);geom.computeVertexNormals();
  const mesh=new THREE.Mesh(geom,material);mesh.receiveShadow=true;mesh.renderOrder=9;mesh.name='Patang district · paved court';
  return mesh;
}
