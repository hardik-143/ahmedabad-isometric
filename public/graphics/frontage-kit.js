// A small, bounded pool per authored module is shared across all loaded dress cells.
// Cells own placement records. Eviction never frees geometry still in another cell.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { referenceFrontages } from './street-composition.js';

const capacities = {
  SocietyGate:30, SplitBalcony:90, TowerBalcony:95, OfficeFins:95, InstitutionPorch:48,
  MillBay:72, BungalowBay:80, BazaarArch:40, StairScreen:75, RetailDisplay:48, EavesProxy:250, BladeProxy:190,
  Loggia: 90, BrickBay: 70, Sunbreak: 95, TimberOriel: 56,
  OtlaDoor: 46, ArcadeShop: 40, KiranaShop: 40, CanvasShutter: 52, Condenser: 36, CivicSeat: 16, WalkPavers: 150, TreePit: 40,
};

export async function loadFrontages(group, detail, anisotropy) {
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const original = loader.loadAsync(new URL('../models/frontages.glb', import.meta.url).href);
  const artwork = loader.loadAsync(new URL('../models/reference-frontages.glb', import.meta.url).href)
    .catch(e => { console.warn('Reference frontages unavailable', e); return null; });
  const [asset, reference] = await Promise.all([original, artwork]);
  const pools = new Map(), cells = new Map(), matrix = new THREE.Matrix4(), tint = new THREE.Color();
  let sharedMaterial;
  const maps = ['map','roughnessMap','metalnessMap'];
  const attach = (node, authored) => {
    if (!node.isMesh) return;
    const family = authored ? node.name.replace(/Mid$/, '') : node.name;
    const capacity = (authored ? referenceFrontages : capacities)[family];
    if (!capacity) return;
    const material = authored ? sharedMaterial : node.material;
    sharedMaterial ??= material;
    for (const key of maps) if (material[key]) material[key].anisotropy = anisotropy;
    const limit = Math.round(capacity * [0,.42,1,1.65][detail]);
    const mesh = new THREE.InstancedMesh(node.geometry, material, limit);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.name = 'Street – ' + node.name;
    mesh.count = 0;
    mesh.renderOrder = 10;
    mesh.receiveShadow = true;
    mesh.castShadow = !['WalkPavers','TreePit'].includes(node.name) &&
      !(authored && /Mid$|^Court/.test(node.name));
    if (authored) mesh.userData.referenceFrontage = family;
    mesh.setColorAt(0, tint.setRGB(1,1,1));
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    pools.set(node.name,{mesh, limit, decode:node.matrixWorld.clone(), authored});
  };
  asset.scene.updateMatrixWorld(true);
  asset.scene.traverse(node => attach(node,false));
  if (pools.size !== Object.keys(capacities).length) throw new Error('Incomplete street frontage kit');
  if (reference) {
    const redundant = new Set();
    reference.scene.updateMatrixWorld(true);
    reference.scene.traverse(node => {
      if (node.isMesh) redundant.add(node.material);
      attach(node,true);
    });
    // Both GLBs embed the same atlas for reusability outside the game.
    // At runtime retain the original GPU texture objects and sampling state.
    const textures = new Set();
    for (const material of redundant) {
      for (const key of maps) if (material[key]) textures.add(material[key]);
      material.dispose();
    }
    for (const texture of textures) {
      texture.dispose();
      texture.image?.close?.();
    }
  }
  for (const {mesh} of pools.values()) group.add(mesh);
  const reach = [0,51,80,112][detail];
  const middle = [0,94,150,195][detail];
  const nearby=[];
  let changed = true, lastX = Infinity, lastZ = Infinity, lastUpdate = -Infinity;
  return {
    cells, pools,
    authored: !!reference && Object.keys(referenceFrontages).every(name => pools.has(name) && pools.has(name + 'Mid')),
    set(key,placements) { if (placements.length) { cells.set(key,placements); changed=true; } },
    remove(key) { if(cells.delete(key)) changed=true; },
    update(x,z,force=false) {
      const distanceMoved=(x-lastX)**2+(z-lastZ)**2, now=performance.now();
      if (!force && distanceMoved<49 && (!changed || now-lastUpdate<80)) return;
      lastUpdate=now;
      changed=false; lastX=x; lastZ=z;
      for(const {mesh} of pools.values()) mesh.count=0;
      // Sort by surface centre, so a capped busy market never crowds out the player's street.
      nearby.length=0;
      for(const records of cells.values()) for(const p of records) {
        const d=(x-p.x)**2+(z-p.z)**2;
        if(d<middle*middle && (d<reach*reach || p.proxy)) {p.distance=d;nearby.push(p);}
      }
      nearby.sort((a,b)=>a.distance-b.distance);
      for(const p of nearby) {
        const distance=Math.sqrt(p.distance), proxy=distance>=reach;
        const pool=pools.get(proxy ? p.proxy : p.kind);
        if (!pool) continue;
        const mesh=pool.mesh;
        // Retreat the projection over several metres into the baked elevation.
        const end = pool.authored ? middle : proxy ? middle : reach;
        const fade = THREE.MathUtils.smoothstep(end-distance,0,proxy?24:14);
        const depth = p.depth * (.07 + .93 * fade);
        if(mesh.count>=pool.limit) continue;
        matrix.set(p.ux*p.scaleX,0,-p.uz*depth,p.x, 0,p.scaleY || 1,0,p.y, p.uz*p.scaleX,0,p.ux*depth,p.z, 0,0,0,1);
        matrix.multiply(pool.decode);
        const i=mesh.count++; mesh.setMatrixAt(i,matrix);
        const v=p.tint;
        if (p.finish) tint.setRGB(...p.finish);
        else tint.setRGB(.95+v*.07,.91+v*.095,.85+v*.15);
        mesh.setColorAt(i,tint);
      }
      for(const {mesh} of pools.values()) {
        mesh.visible=mesh.count>0; if(!mesh.visible) continue;
        mesh.instanceMatrix.needsUpdate=true; mesh.instanceColor.needsUpdate=true;
        mesh.computeBoundingSphere();
      }
    },
  };
}
