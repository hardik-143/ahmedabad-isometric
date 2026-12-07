import * as THREE from 'three';

// One alpha batch for short-range indirect darkening below moving objects. The sun
// still casts their directional shadows. Depth testing keeps the patch below shoes.
export function createContacts(scene) {
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d'), ramp = ctx.createRadialGradient(32,32,0,32,32,32);
  ramp.addColorStop(0,'rgba(31,25,22,.50)'); ramp.addColorStop(.38,'rgba(32,27,24,.32)');
  ramp.addColorStop(.77,'rgba(33,29,27,.10)'); ramp.addColorStop(1,'rgba(33,29,27,0)');
  ctx.fillStyle = ramp; ctx.fillRect(0,0,64,64);
  const map = new THREE.CanvasTexture(canvas); map.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.MeshBasicMaterial({map,transparent:true,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1});
  const geometry = new THREE.PlaneGeometry(1,1).rotateX(-Math.PI/2);
  const im = new THREE.InstancedMesh(geometry,mat,96), dummy = new THREE.Object3D();
  im.name = 'Contact shadows'; im.count = 0; im.frustumCulled = false;
  im.renderOrder = 10; im.instanceMatrix.setUsage(THREE.DynamicDrawUsage); scene.add(im);
  function add(x,y,z,angle,length,width) {
    if (im.count === im.instanceMatrix.count) return;
    dummy.position.set(x,y+.025,z); dummy.rotation.y = -angle; dummy.scale.set(length,1,width);
    dummy.updateMatrix(); im.setMatrixAt(im.count++,dummy.matrix);
  }
  const shoe = new THREE.Vector3();
  return (walk, people, buses, ground) => {
    im.count = 0; im.visible = walk.on;
    if (!walk.on) return;
    const p = walk.P;
    if (walk.holder?.visible && !walk.seat) {
      const foot = walk.mode === 'walk', y = ground(p.x,p.z,p.y);
      if (foot && walk.av?.feet && Math.abs(p.y-y)<.30) {
        for (const bone of walk.av.feet) {
          bone.getWorldPosition(shoe);
          if (shoe.y-y < .21) add(shoe.x,y+.004,shoe.z,p.th,.39,.22);
        }
      }
      if (Math.abs(p.y-y) < .8) add(p.x,y,p.z,p.th,foot ? .9 : walk.mode === 'auto' ? 3.3 : 2.2,foot ? .95 : walk.mode === 'auto' ? 1.8 : .75);
    }
    for (const actor of people.list) {
      const n = actor.ped;
      if (n && actor.root.visible) add(n.x,n.y,n.z,actor.face || 0,.86,.88);
    }
    const active = buses?.act;
    if (active) for (let i=0;i<active.length;i+=5) {
      const x = active[i+1], z = active[i+2];
      if ((x-p.x)**2+(z-p.z)**2 < 95**2) add(x,ground(x,z,p.y),z,Math.atan2(active[i+4],active[i+3]),12.7,3.1);
    }
    im.instanceMatrix.needsUpdate = true;
  };
}
