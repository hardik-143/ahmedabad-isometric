import * as THREE from 'three';
import { graphics } from './quality.js';

let weave;
function clothWeave() {
  if (weave) return weave;
  const s = 32, values = new Uint8Array(s*s*4);
  for (let y=0; y<s; y++) for (let x=0; x<s; x++) {
    const over = ((x >> 2) + (y >> 2)) % 2 === 0;
    const thread = Math.cos((over ? x : y) * Math.PI / 2);
    const v = 180 + Math.round(24*thread + 8*Math.sin((x+y)*Math.PI/4));
    values.set([v,v,v,255], (y*s+x)*4);
  }
  weave = new THREE.DataTexture(values,s,s);
  weave.wrapS = weave.wrapT = THREE.RepeatWrapping; weave.repeat.set(22,22);
  weave.generateMipmaps = true; weave.minFilter = THREE.LinearMipmapLinearFilter;
  weave.magFilter = THREE.LinearFilter; weave.needsUpdate = true;
  return weave;
}
export function actorMaterial(role, options = {}) {
  const m = new THREE.MeshStandardMaterial(options);
  const hair = /hair|bun|eyebrow/i.test(role), skin = /skin|body/i.test(role);
  const cloth = /top|inner|bot|pants|shirt|jacket|suit|garb|knee|saree|dupatta|pallu/i.test(role);
  m.roughness = hair ? .57 : skin ? .60 : cloth ? .94 : .75;
  m.envMapIntensity = skin ? .38 : .28;
  if (cloth && graphics.texture >= 2 && options.map) {
    m.roughnessMap = clothWeave();
    m.bumpMap = m.roughnessMap; m.bumpScale = .00055;
  }
  return m;
}

// Boards fitted in tools/vehicles_blender.py. Parallel rows give each sign its own mip border.
export function vehicleLettering(anisotropy) {
  const c = document.createElement('canvas'); c.width = 1024; c.height = 512;
  const ctx = c.getContext('2d');
  const panels = [
    ['#ecece5','#242829','GJ 01  •  2946', 'bold 63px sans-serif'],
    ['#edbd40','#1c2625','GJ 01  •  6482', 'bold 63px sans-serif'],
    ['#edbd40','#1c2625','GJ 01  •  7316', 'bold 63px sans-serif'],
    ['#efede2','#184d78','જનમાર્ગ   JANMARG', 'bold 65px "Noto Sans Gujarati", sans-serif'],
    ['#141d20','#f2ae53','અમદાવાદ   AHMEDABAD', 'bold 56px "Noto Sans Gujarati", sans-serif'],
  ];
  panels.forEach(([paper, ink, title, font], i) => {
    ctx.fillStyle=paper; ctx.fillRect(0,i*100,1024,100);
    ctx.fillStyle=ink; ctx.font=font; ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.fillText(title,512,i*100+52,930);
  });
  const texture = new THREE.CanvasTexture(c); texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = anisotropy;
  return texture;
}

export const letteringShader = `
  if (lk >= 5. && lk <= 9.) {
    float u, v;
    if (lk == 8.) { u = .5 + vLocal.x*sign(vSide)/1.70; v = (vLocal.y-1.13)/.24; }
    else if (lk == 9.) { u = .5-vLocal.z/1.76; v = (vLocal.y-2.64)/.25; }
    else {
      float width = lk == 5. ? .210 : lk == 6. ? .31 : .54;
      float base = lk == 5. ? .424 : lk == 6. ? .57 : .61;
      float height = lk == 5. ? .069 : lk == 6. ? .11 : .16;
      u = .5 + vLocal.z/width; v = (vLocal.y-base)/height;
    }
    vec2 uv = vec2(clamp(u,.003,.997), 1.-((lk-5.)*100.+(1.-clamp(v,.02,.98))*100.)/512.);
    diffuseColor.rgb = texture2D(vehicleInk,uv).rgb;
    if (lk == 9.) xEm = diffuseColor.rgb*(.34+1.5*uNight);
  }`;
