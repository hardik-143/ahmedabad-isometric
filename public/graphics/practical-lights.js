import * as THREE from 'three';

// Fixture coordinates are registered when their permanent world geometry is built.
// Only the nearest two (four on Ultra) illuminate nearby meshes and skinned actors.
export function createPracticalLights(scene, tier) {
  const cells = new Map(), span = 32;
  const pool = Array.from({ length: [0,0,2,4][tier] }, () => {
    const lamp = new THREE.PointLight(0xffffff,0,18,2);
    lamp.visible = false; scene.add(lamp); return lamp;
  });
  const beam = new THREE.SpotLight(0xffe8bd,0,32,.40,.65,2);
  beam.visible = false;
  if (pool.length) scene.add(beam,beam.target);
  let next = 0, prevX = Infinity, prevZ = Infinity, near = [];
  const cell = (x,z) => Math.floor(x/span)+','+Math.floor(z/span);
  return {
    variantLights(variant) {
      return variant === 2 ? [...pool, beam] : variant === 1 ? pool : [];
    },
    add(x,y,z,color,power,range) {
      if (!pool.length) return;
      const k = cell(x,z);
      if (!cells.has(k)) cells.set(k,[]);
      cells.get(k).push({x,y,z,color,power,range}); next = 0;
    },
    update(now,walk,night,elevation,preparation) {
      if (!pool.length) return;
      const amount = Math.max(night,THREE.MathUtils.clamp((17-elevation)/8,0,.45));
      const active = walk.on && amount>.015;
      const p = walk.P, beamOn = active && !walk.ride && (walk.mode==='scooter'||walk.mode==='auto');
      const variant = preparation.select(beamOn ? 2 : active ? 1 : 0, now);
      beam.visible = variant === 2;
      beam.intensity = beamOn ? 130*amount : 0;
      if (beamOn) {
        const dx=Math.cos(p.th), dz=Math.sin(p.th);
        beam.position.set(p.x+dx*.82,p.y+1.02,p.z+dz*.82);
        beam.target.position.set(p.x+dx*17,p.y+.14,p.z+dz*17);
      }
      if (!active || variant === 0) {
        for (const lamp of pool) { lamp.visible=variant>0; lamp.intensity=0; }
        return;
      }
      if (now>=next||Math.abs(p.x-prevX)+Math.abs(p.z-prevZ)>4) {
        next=now+320; prevX=p.x; prevZ=p.z; near=[];
        for(let dx=-1;dx<=1;dx++)for(let dz=-1;dz<=1;dz++){
          const entries = cells.get(cell(p.x+dx*span,p.z+dz*span));
          if(entries) near.push(...entries);
        }
        const dist = a => (p.x-a.x)**2+(p.z-a.z)**2+(p.y+1.2-a.y)**2;
        near=near.filter(a=>dist(a)<36**2).sort((a,b)=>dist(a)-dist(b));
      }
      // Keep the count stable across neighbouring streets. Empty slots cost no scene mutations.
      pool.forEach((lamp,i) => {
        lamp.visible=true; const f=near[i];
        if(!f){lamp.intensity=0;return;}
        lamp.position.set(f.x,f.y,f.z); lamp.color.setHex(f.color);
        lamp.intensity=amount*f.power; lamp.distance=f.range;
      });
    }
  };
}
