import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const imageLoader = new THREE.TextureLoader();
const availableMaps = ['map','normalMap','roughnessMap','metalnessMap','aoMap','emissiveMap','alphaMap'];
const roles = {map:'Base color',normalMap:'Normal',roughnessMap:'Roughness',metalnessMap:'Metalness',aoMap:'Occlusion',emissiveMap:'Emissive',alphaMap:'Alpha'};

export async function loadAsset(variant,material) {
  if (!material) return loader.loadAsync(variant.url);
  const [map,normalMap,roughnessMap]=await Promise.all(
    ['color','normal','roughness'].map(name=>imageLoader.loadAsync(material+name+'.webp'))
  );
  map.colorSpace=THREE.SRGBColorSpace;
  const plane=new THREE.Mesh(new THREE.BoxGeometry(1.15,.06,1.15),new THREE.MeshStandardMaterial({map,normalMap,roughnessMap}));
  plane.name='Paving sample';
  const scene=new THREE.Group();
  scene.add(plane);
  return {scene,animations:[]};
}

export function meshes(root) {
  const found=[];
  root.traverse(node=>{if(node.isMesh)found.push(node);});
  return found;
}

export function mountAsset(root,entry,part,lod) {
  const suffix=entry.split;
  const list=meshes(root);
  const low = node=>suffix && node.name.endsWith(suffix);
  for (const mesh of list) {
    if (entry.id==='player' || entry.id==='resident' || entry.id==='female') {
      const optional=/_GKnee|_Waistcoat|_GCalf/i.test(mesh.name);
      mesh.visible=!optional && (!suffix || !!low(mesh)===(lod==='medium'));
    } else if (part) mesh.visible=mesh.name===(part+(lod==='medium' ? suffix : ''));
    else mesh.visible=!low(mesh);
    mesh.castShadow=true;
    mesh.receiveShadow=true;
  }
}

export function assetMetrics(root) {
  let triangles=0,vertices=0,meshCount=0;
  const maps=new Map();
  for (const item of meshes(root).filter(m=>m.visible)) {
    const {index,attributes:{position}}=item.geometry;
    triangles+=(index?.count||position.count)/3;
    vertices+=position.count;
    meshCount++;
    for (const material of [].concat(item.material)) {
      for (const key of availableMaps) {
        const texture=material[key];
        if (!texture?.image) continue;
        let row=maps.get(texture);
        if (!row) {
          const {width,height}=texture.image;
          const bytes=texture.isCompressedTexture
            ?texture.mipmaps.reduce((sum,m)=>sum+m.data.byteLength,0)
            :width*height*4*(texture.generateMipmaps?4/3:1);
          row={texture,width,height,bytes,roles:[]};
          maps.set(texture,row);
        }
        if (!row.roles.includes(roles[key])) row.roles.push(roles[key]);
      }
    }
  }
  return {triangles,vertices,meshCount,maps:[...maps.values()]};
}

export function surfaceVariants(root) {
  const originals=new Map(meshes(root).map(mesh=>[mesh,mesh.material]));
  const finishes=new Map();
  const clay=new THREE.MeshStandardMaterial({color:0xd1bba0,roughness:.76});
  const wire=new THREE.MeshBasicMaterial({color:0x285448,wireframe:true});
  function apply(mode) {
    for(const [mesh,original] of originals) {
      if(mode==='original')mesh.material=original;
      else if(mode==='clay'||mode==='wire')mesh.material=mode==='clay'?clay:wire;
      else {
        const materials=Array.isArray(original)?original:[original];
        const copies=materials.map(material=>{
          if(!material.isMeshStandardMaterial)return material;
          if(!finishes.has(material))finishes.set(material,material.clone());
          const finish=finishes.get(material);
          finish.roughness=mode==='matte'?.95:.35;
          return finish;
        });
        mesh.material=Array.isArray(original)?copies:copies[0];
      }
    }
  }
  function dispose(){
    apply('original');
    for(const material of finishes.values())material.dispose();
    clay.dispose();
    wire.dispose();
  }
  return {apply,dispose};
}

export function disposeAsset(root) {
  const disposed=new Set();
  const bitmaps=new Set();
  function dispose(item){if(item&&!disposed.has(item)){disposed.add(item);item.dispose();}}
  for (const object of meshes(root)) {
    dispose(object.geometry);
    for (const material of [].concat(object.material)) {
      for (const key of availableMaps) {
        const texture=material[key];
        if(typeof ImageBitmap!=='undefined' && texture?.image instanceof ImageBitmap)bitmaps.add(texture.image);
        dispose(texture);
      }
      dispose(material);
    }
  }
  for(const bitmap of bitmaps)bitmap.close();
}
