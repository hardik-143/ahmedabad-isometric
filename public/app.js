// Ahmedabad · Isometric City — real footprints, real roads, rendered as a GTA-style isometric map.
import * as THREE from 'three';
import { graphics, shadowMapSize, shadowReach, viewDistance, resolutionLimit, bindGraphicsMenu } from './graphics/quality.js';
import { actorMaterial, vehicleLettering, letteringShader } from './graphics/actors.js';
import { promenadeBays } from './graphics/promenade.js';
import { upperBay, groundBay } from './graphics/neighbourhood.js';
import { frontageProfile, frontageComposition, shopFront } from './graphics/street-composition.js';
import { createPracticalLights } from './graphics/practical-lights.js';
import { prepareLighting } from './graphics/prepare-lighting.js';
import { createContacts } from './graphics/contact.js';
import { riverWater } from './graphics/river.js';
import { districtKit, districtInstances, siteMatrix, cartKind, cartBoards, marketBays, hasMarketElevation, patangCourt, districtPaving, courtPaving } from './graphics/district.js';
import { createPlantLibrary } from './graphics/planting.js';
import { createSky, updateEnvironment } from './graphics/sky.js';
import { installWebGL1Skinning } from './graphics/webgl1.js';
import { Building, buildingProfile, loadUrbanAtlas, SURFACE_GLSL, ROAD_GLSL, FACADE_GLSL, paintShopPanels } from './graphics/urban.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import earcut from 'https://cdn.jsdelivr.net/npm/earcut@3.0.1/src/earcut.js';

const $ = (id) => document.getElementById(id);
const errBox = $('err');
function showErr(m) { errBox.style.display = 'block'; errBox.textContent = m; }
window.addEventListener('error', (e) => showErr('Error: ' + (e.message || e)));
window.addEventListener('unhandledrejection', (e) => showErr('Error: ' + (e.reason && e.reason.message || e.reason)));

// ---------------------------------------------------------------- feature switches
// main ships the base map (roads, river and bridges, metro, BRTS, Patang); branch full-city has every layer on.
// Flip a switch to bring a layer back.
const CFG = {
  buildings: true,           // footprints, rooftop tanks and stair-rooms, pol gates, darwajas, construction sites
  landmarks: ['patang'],     // bespoke 3D landmarks kept: any of 'patang', 'iskcon', 'taj' (Ellis and Atal bridges always stay)
  trees: true,
  industry: false,           // GIDC factories' stacks, tanks, ponds, smoke and smog
  weather: false,            // weather presets and the R key; the sky stays clear
  times: ['morning', 'noon', 'golden', 'night'],// time-of-day buttons offered (of morning, noon, golden, night)
  walk: true,                // explore on foot (third person, animated people, enter autos with F)
  vehicles: [],              // road traffic kept: any of hatch, sedan, suv, auto, scooter, bike, tempo, truck (buses and metro always run)
  start: 'patang',           // open straight on foot at the foot of this landmark, with no map view to go back to (null: the map)
  ride: true,                // C: your own cycle / scooter / rickshaw (F also gets on traffic autos and scooters, when there is traffic)
  // on foot, the playable area, in parts (circles, or capsules from x,z to x1,z1), with haze and a soft wall at its edge;
  // null: the whole city, with the map (M) to jump anywhere and a soft wall at the edge of the city data
  zone: null,
};
// the zone's parts as capsules a-b with a radius, and how far a point is outside them (negative inside), with the
// nearest point on the nearest part's spine
const ZONE = CFG.zone ? [].concat(CFG.zone).map((p) => ({ ax: p.x, az: p.z, bx: p.x1 ?? p.x, bz: p.z1 ?? p.z, r: p.r })) : null;
function zoneDist(x, z) {
  let best = [Infinity, 0, 0, null];
  for (const Q of ZONE) {
    const dx = Q.bx - Q.ax, dz = Q.bz - Q.az, l2 = dx * dx + dz * dz, t = l2 ? Math.max(0, Math.min(1, ((x - Q.ax) * dx + (z - Q.az) * dz) / l2)) : 0;
    const qx = Q.ax + dx * t, qz = Q.az + dz * t, d = Math.hypot(x - qx, z - qz) - Q.r;
    if (d < best[0]) best = [d, qx, qz, Q];
  }
  return best;
}
// on foot, everything outside the playable zone fades into the sky colour, however close you stand to the edge:
// a fog measured from the zone's parts (world space), added to the ordinary distance fog (and only while the distance fog is on)
if (ZONE) {
  const SC = THREE.ShaderChunk, f = (v) => v.toFixed(1);
  const parts = ZONE.map((Q) => `{ vec2 a = vec2( ${f(Q.ax)}, ${f(Q.az)} ), ab = vec2( ${f(Q.bx - Q.ax)}, ${f(Q.bz - Q.az)} );
			float t = clamp( dot( vZoneW - a, ab ) / max( dot( ab, ab ), 1e-3 ), 0.0, 1.0 ); zd = min( zd, length( vZoneW - a - ab * t ) - ${f(Q.r)} ); }`).join('\n\t\t\t');
  SC.fog_pars_vertex = SC.fog_pars_vertex.replace('varying float vFogDepth;', 'varying float vFogDepth;\n\tvarying vec2 vZoneW;');
  SC.fog_vertex = SC.fog_vertex.replace('vFogDepth = - mvPosition.z;', `vFogDepth = - mvPosition.z;
  #if __VERSION__ >= 300
	vZoneW = ( inverse( viewMatrix ) * vec4( mvPosition.xyz, 1.0 ) ).xz;
  #else
    // A camera view is rigid: undo translation and multiply the rotation as a row vector.
    vZoneW = ((mvPosition.xyz - viewMatrix[3].xyz) * mat3(viewMatrix)).xz;
  #endif`);   // interpolate world position across large ground triangles
  SC.fog_pars_fragment = SC.fog_pars_fragment.replace('varying float vFogDepth;', 'varying float vFogDepth;\n\tvarying vec2 vZoneW;');
  SC.fog_fragment = SC.fog_fragment.replace('gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );', `#ifndef FOG_EXP2
		if ( fogNear < 1e6 ) {
			float zd = 1e9;
			${parts}
			fogFactor = max( fogFactor, 0.94 * smoothstep( -20.0, 180.0, zd ) );
		}
	#endif
	gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );`);
}
// the live game starts on foot (CFG.start): no city-map controls there (search, zoom, rotate, time of day), so it gets its own tips
const TIPS = CFG.start ? [
  'Tap <b>Ride</b> (or press <b>C</b>) for a cycle, a scooter or your own rickshaw.',
  'Open the <b>Map</b> (<b>M</b>) to see the whole city and go straight to <b>I ❤ Amdavad</b>, <b>Manek Chowk</b>, <b>Sidi Saiyyed ni Jali</b>, <b>Kankaria Lake</b>, <b>Narendra Modi Stadium</b> or <b>Adalaj Stepwell</b>.',
  'Bump into someone and they will tell you off. Amdavadi style.',
] : [
  CFG.buildings && 'Every building footprint and height comes from <b>VEDAS / ISRO-SAC</b> survey data — about 137,000 of them.',
  CFG.times.includes('night') && 'Try <b>Night</b> — 1.3 million lit windows and sodium street-lamps along every major road.',
  'Search <b>Ashram Road</b>, <b>Kankaria</b> or <b>SG Highway</b> to fly straight there.',
  CFG.buildings && 'Zoom in on the walled city: water tanks on the rooftops, trees in the courtyards.',
  !CFG.buildings && 'Follow the red <b>Janmarg BRTS</b> lanes or the <b>metro</b> viaduct across the Sabarmati.',
  !CFG.buildings && 'Zoom in on the riverfront: Ellis Bridge, Atal Bridge and the Patang Hotel by Ashram Road.',
].filter(Boolean);
$('ltip').innerHTML = 'TIP: ' + TIPS[Math.floor(Math.random() * TIPS.length)];

// ---------------------------------------------------------------- helpers
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
function hash1(i) { let x = (i | 0) * 2654435761; x ^= x >>> 15; x = Math.imul(x, 2246822519); x ^= x >>> 13; return ((x >>> 0) % 10000) / 10000; }
function srgbToLin(c) { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
function hexLin8(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => Math.round(srgbToLin(c) * 255));
}

class Reader {
  constructor(buf, off = 0) { this.buf = buf; this.p = off; this.dv = new DataView(buf); }
  align(n) { this.p = Math.ceil(this.p / n) * n; }
  u32() { this.align(4); const v = this.dv.getUint32(this.p, true); this.p += 4; return v; }
  arr(T, n) { this.align(T.BYTES_PER_ELEMENT); const a = new T(this.buf, this.p, n); this.p += n * T.BYTES_PER_ELEMENT; return a; }
}

async function fetchBin(name, total, onProgress) {
  const v = META && META.build ? `?v=${META.build}` : '';
  let res = await fetch(`data/${name}.bin${v}`), b64 = false;
  if (!res.ok) { res = await fetch(`data/${name}.txt${v}`); b64 = true; }
  if (!res.ok) throw new Error(`Could not load ${name} (${res.status})`);
  let bytes;
  if (res.body && res.body.getReader) {
    const reader = res.body.getReader(); const parts = []; let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value); got += value.length; onProgress && onProgress(Math.min(1, got / total));
    }
    bytes = new Uint8Array(got); let o = 0; for (const p of parts) { bytes.set(p, o); o += p.length; }
  } else bytes = new Uint8Array(await res.arrayBuffer());
  if (b64) bytes = b64decode(bytes);
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const ds = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return await new Response(ds).arrayBuffer();
  }
  return bytes.buffer;
}
const tick = () => new Promise((r) => setTimeout(r, 0));
// compile the shaders an object will need without stopping the game (the GPU builds them in the background where it can;
// otherwise once, here, rather than in the middle of a frame); never waits more than ms
// otherwise once, here, rather than in the middle of a frame); never waits more than ms. Hidden parts are included (people
// in the pool, night-only and market things): three compiles only what is visible, and a hidden thing compiled the first
// time it shows is a hitch (a first-time dupatta or hair bun on a passer-by, the market's lights)
function warmUp(obj, ms = 15000) {
  if (!renderer.compileAsync) return Promise.resolve();
  const off = []; obj.traverse((o) => { if (!o.visible) { off.push(o); o.visible = true; } });
  let p; try { p = renderer.compileAsync(obj, pcam, scene).catch(() => {}); } finally { for (const o of off) o.visible = false; }   // compile() has collected them by now
  return Promise.race([p, new Promise((r) => setTimeout(r, ms))]);
}
const B64 = new Uint8Array(256).fill(255);
'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.split('').forEach((c, i) => (B64[c.charCodeAt(0)] = i));
function b64decode(src) {
  // src: ASCII bytes of a base64 string (whitespace tolerated)
  const out = new Uint8Array(Math.floor(src.length * 3 / 4)); let o = 0, acc = 0, bits = 0;
  for (let i = 0; i < src.length; i++) {
    const v = B64[src[i]]; if (v === 255) continue;
    acc = (acc << 6) | v; bits += 6;
    if (bits >= 8) { bits -= 8; out[o++] = (acc >> bits) & 255; }
  }
  return out.subarray(0, o);
}

// ---------------------------------------------------------------- renderer
// the game's viewport: on a phone held upright the page is turned a quarter turn (index.html), so width and height swap
const VW = () => (window.ROT && ROT.on ? window.innerHeight : window.innerWidth), VH = () => (window.ROT && ROT.on ? window.innerWidth : window.innerHeight);
// phones and tablets: a lighter profile (smaller shadow map, shorter view, fewer people, no bloom) and a render scale that
// follows the frame rate. ?hq forces the full profile, ?lq the light one.
const LITE = graphics.view <= 1;
const canvas = $('gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !!graphics.aa, powerPreference: 'high-performance', stencil: false });
installWebGL1Skinning(THREE, renderer);
const textureFiltering = Math.min(1 << graphics.texture, renderer.capabilities.getMaxAnisotropy());
const basePR = resolutionLimit(window.devicePixelRatio || 1);
renderer.setPixelRatio(basePR);
renderer.setSize(VW(), VH(), false);
// Shader diagnostics are explicit in local QA. On a live frame they can wait
// on an unfinished program, including when the game is served on localhost.
renderer.debug.checkShaderErrors = new URLSearchParams(location.search).has('shader-debug');
renderer.shadowMap.enabled = !!shadowMapSize;
renderer.shadowMap.type = LITE ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate = false;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.outputColorSpace = THREE.SRGBColorSpace;
// a phone that runs out of graphics memory loses the WebGL context: say so plainly, with a way back in
canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault(); if ($('gfxLost')) return;
  const d = document.createElement('div'); d.id = 'gfxLost';
  d.innerHTML = '<div><b>The graphics stopped</b><p>Your phone ran short of memory. Close a few other apps or tabs, then start again: your look and cash are saved.</p><button type="button">Start again</button></div>';
  d.querySelector('button').onclick = () => location.reload(); document.body.appendChild(d);
}, false);

const scene = new THREE.Scene();
scene.background = new THREE.Color('#c9d8e6');
scene.fog = new THREE.Fog(0xc9d8e6, 1e7, 2e7);   // only near in walk mode; always on the scene so every material compiles with fog
const EL = Math.PI / 6;                       // 2:1 isometric camera (30° elevation)
const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 100, 160000);
const view = { tx: 0, tz: 0, mpp: 1.6, az: Math.PI / 4 };
let dirty = true, lastInteract = performance.now();

const hemi = new THREE.HemisphereLight(0xcfe3ff, 0xb59a74, 1.0);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffffff, 2.6);
sun.castShadow = true;
const SHADOW_SIZE = Math.max(1, Math.min(shadowMapSize, renderer.capabilities.maxTextureSize));
sun.shadow.mapSize.set(SHADOW_SIZE, SHADOW_SIZE);
sun.shadow.bias = -0.00025;
scene.add(sun); scene.add(sun.target);

const WALK_FOG = [viewDistance * .13, viewDistance];
const pcam = new THREE.PerspectiveCamera(55, VW() / VH(), 0.16, viewDistance + 30);
// Allocate HDR and bloom targets only when a time of day actually requires them.
let composer, renderPass, bloom;
function renderWorld(camera) {
  if (!graphics.post || U.uNight.value < .04 || !renderer.capabilities.isWebGL2 ||
      !renderer.extensions.has('EXT_color_buffer_float')) {
    renderer.render(scene, camera);
    return;
  }
  if (!composer) {
    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: graphics.aa ? Math.min(2, renderer.capabilities.maxSamples) : 0 });
    composer = new EffectComposer(renderer, target);
    renderPass = new RenderPass(scene, camera);
    bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), .24, .35, 1.25);
    composer.addPass(renderPass); composer.addPass(bloom); composer.addPass(new OutputPass());
    composer.setSize(VW(), VH()); composer.setPixelRatio(renderer.getPixelRatio());
  }
  renderPass.camera = camera;
  bloom.strength = .26 * U.uNight.value;
  composer.render();
}

// shared uniforms
const U = {
  uTime: { value: 0 }, uNight: { value: 0 }, uDay: { value: 1 },
  uSunCol: { value: new THREE.Color(1, 1, 1) }, uHover: { value: -1 }, uFlow: { value: 0 }, uMpp: { value: 26 },
  uWind: { value: new THREE.Vector2(0.6, -0.8) },   // smoke drifts north-east, on the prevailing south-westerly
};
const practicalLights = createPracticalLights(scene, [0,2,3][graphics.fixtures]);
const lightPreparation = prepareLighting(renderer, scene, pcam, [sun, hemi], practicalLights,
  !!graphics.fixtures && !graphics.post && typeof requestIdleCallback === 'function');
const atmosphere = createSky(scene, U.uTime, graphics.reflections);
const updateContacts = graphics.ao ? createContacts(scene) : null;
const WALK = { parked: [], area: null, walkT: false, landT: 0, rideCol: null, on: false, mode: 'walk', P: { x: 0, z: 0, y: 0, vy: 0, v: 0, ph: 0, th: 0 }, yaw: 0, pitch: 0.3, dist: 4.6, dcur: 4.6, ride: null, holder: null, av: null,
  rideMesh: null, panel: false, joy: null, runT: false, jumpQ: false, drag: null, locked: false, lookT: 0, saveT: 0, sunAz: 0, prevAz: 0 };
// ---------------------------------------------------------------- weather: shared uniforms + shader library
// rain falls only under a few storm cells drifting south-west -> north-east (the monsoon's direction); the ground
// stays dark and wet along each cell's track and dries behind it; clouds cast moving shadows; fog / heat haze is a
// height fog (thick at street level, thinning with height, so towers stand out of it)
Object.assign(U, {
  uWxOn: { value: 0 }, uWxCover: { value: 0 }, uWxCloudA: { value: 0 }, uWxCloudC: { value: new THREE.Color(1, 1, 1) },
  uWxFog: { value: new THREE.Vector4(0.8, 0.82, 0.85, 0) }, uWxFogH: { value: 80 }, uWxFogL: { value: 1.5 }, uWxHeat: { value: 0 },
  uWxRain: { value: 0 }, uWxCell: { value: [0, 1, 2, 3, 4, 5].map(() => new THREE.Vector4(0, 0, 1, 0)) }, uWxVel: { value: new THREE.Vector2(10.8, -14.4) },
  uWxSunDir: { value: new THREE.Vector3(0, 1, 0) }, uWxT: { value: 0 }, uWxFlash: { value: 0 }, uWxDry: { value: 240 }, uWxDay: U.uDay,
});
const WX_LIB = `
uniform float uWxOn; uniform float uWxCover; uniform float uWxFogH; uniform float uWxFogL; uniform float uWxHeat; uniform float uWxRain;
uniform float uWxT; uniform float uWxFlash; uniform float uWxDry; uniform float uWxDay;
uniform vec3 uWxCloudC; uniform vec3 uWxSunDir; uniform vec4 uWxFog; uniform vec4 uWxCell[6]; uniform vec2 uWxVel;
float wxH(vec2 p){ p = fract(p * vec2(127.1, 311.7)); p += dot(p, p + 19.19); return fract(p.x * p.y); }
float wxN(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(wxH(i), wxH(i + vec2(1.0, 0.0)), u.x), mix(wxH(i + vec2(0.0, 1.0)), wxH(i + vec2(1.0, 1.0)), u.x), u.y); }
float wxRain(vec2 p){
  float r = 0.0;
  for (int i = 0; i < 6; i++) { vec4 c = uWxCell[i]; if (c.w <= 0.0) continue; r = max(r, c.w * (1.0 - smoothstep(0.2, 1.0, length(p - c.xy) / c.z))); }
  if (r <= 0.0) return 0.0;
  vec2 q = (p - uWxVel * uWxT) * 0.0011;   // ragged showers, carried along with the cells
  return uWxRain * r * clamp(0.35 + 1.3 * wxN(q) * wxN(q * 2.7 + 5.1) * 1.4, 0.0, 1.25);
}
float wxWet(vec2 p){
  float sp = max(1.0, length(uWxVel)); vec2 vh = uWxVel / sp, pe = vec2(-vh.y, vh.x); float w = 0.0;
  for (int i = 0; i < 6; i++) { vec4 c = uWxCell[i]; if (c.w <= 0.0) continue;
    vec2 rl = p - c.xy; float al = dot(rl, -vh), cr = abs(dot(rl, pe)); if (al < -0.8 * c.z) continue;
    float core = 1.0 - smoothstep(0.5 * c.z, 0.95 * c.z, cr), since = max(0.0, al - 0.3 * c.z) / sp;
    w = max(w, core * c.w * exp(-since / uWxDry)); }
  return w * uWxRain;
}
float wxCloud(vec2 q){
  vec2 s = q * 0.0005 + uWxVel * uWxT * 0.00035;
  float n = wxN(s) * 0.55 + wxN(s * 2.17 + 7.3) * 0.3 + wxN(s * 4.9 + 2.1) * 0.15;
  float d = smoothstep(1.0 - uWxCover - 0.05, 1.0 - uWxCover + 0.22, n);
  for (int i = 0; i < 6; i++) { vec4 c = uWxCell[i]; if (c.w <= 0.0) continue; d = max(d, uWxRain * c.w * (1.0 - smoothstep(0.6, 1.7, length(q - c.xy) / c.z))); }
  return d;
}`;
const wxPost = (lit) => `
if (uWxOn > 0.5) {
  vec3 wP = vWxP; float wR = wxRain(wP.xz);
  ${lit ? `vec3 wUp = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz); float wu = clamp(dot(normal, wUp), 0.0, 1.0);
  float wW = max(wxWet(wP.xz), wR) * (wP.y < 3.0 ? 1.0 : 0.75);
  outgoingLight *= 1.0 - wW * (0.2 + 0.32 * wu);
  outgoingLight += wW * wu * wu * 0.08 * uWxFog.rgb * uWxFogL;` : ''}
  float wl = dot(outgoingLight, vec3(0.299, 0.587, 0.114));
  outgoingLight = mix(outgoingLight, wl * vec3(1.14, 1.0, 0.78), 0.28 * uWxHeat);
  float wf = uWxFog.w * (1.0 - exp(-max(0.0, uWxFogH - wP.y) / (uWxFogH * 0.45))) + 0.17 * wR * (1.0 - exp(-max(0.0, 200.0 - wP.y) / 90.0));
  outgoingLight = mix(outgoingLight, uWxFog.rgb * uWxFogL, clamp(wf, 0.0, 0.93));
  outgoingLight += uWxFlash * vec3(0.5, 0.55, 0.72);
}`;
function wxPatch(sh) {
  const v = sh.vertexShader, f = sh.fragmentShader;
  if (!v.includes('#include <project_vertex>') || !f.includes('#include <opaque_fragment>')) return;
  for (const k in U) if (k.startsWith('uWx')) sh.uniforms[k] = U[k];
  sh.vertexShader = v.replace('#include <common>', '#include <common>\nvarying vec3 vWxP;')
    .replace('#include <project_vertex>', `#include <project_vertex>\nvWxP = ${renderer.capabilities.isWebGL2 ? 'transpose' : 'transposeMat3'}(mat3(viewMatrix)) * (mvPosition.xyz - viewMatrix[3].xyz);`);
  const lit = f.includes('#include <lights_fragment_end>');
  let ff = f.replace('#include <common>', '#include <common>\nvarying vec3 vWxP;\n' + WX_LIB);
  if (lit) ff = ff.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
    if (uWxOn > 0.5) { float wt = 1.0 - 0.75 * wxCloud(vWxP.xz + uWxSunDir.xz / max(0.2, uWxSunDir.y) * (900.0 - vWxP.y)); reflectedLight.directDiffuse *= wt; reflectedLight.directSpecular *= wt; }`);
  sh.fragmentShader = ff.replace('#include <opaque_fragment>', wxPost(lit) + '\n#include <opaque_fragment>');
}
THREE.Material.prototype.onBeforeCompile = function (sh) { wxPatch(sh); };   // every built-in material the app doesn't hook itself

// ---------------------------------------------------------------- shaders
const NOISE = `
float h21(vec2 p){ p = fract(p*vec2(123.34,456.21)); p += dot(p,p+45.32); return fract(p.x*p.y); }
float vnoise(vec2 p){ vec2 i=floor(p), f=fract(p); vec2 u=f*f*(3.-2.*f);
  return mix(mix(h21(i),h21(i+vec2(1,0)),u.x), mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),u.x), u.y); }
float fbm(vec2 p){ float s=0., a=.5; for(int i=0;i<4;i++){ s+=a*vnoise(p); p=p*2.03+17.1; a*=.5;} return s; }
uniform float uTime; uniform float uNight; uniform float uDay; uniform vec3 uSunCol; uniform float uHover;
`;

let hookId = 0;
function hook(mat, { vHead = '', vBody = '', fHead = '', fColor = '', fEmissive = '', fRoughness = '', fNormal = '', surface = '', flatGround = false, uniforms = {} }) {
  const key = 'h' + (hookId++);
  mat.extensions = { derivatives: true };
  mat.customProgramCacheKey = () => key;
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;\n' + vHead)
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWPos = (modelMatrix * vec4(transformed,1.0)).xyz;\n' + vBody);
    if (flatGround) {
      // the ground layers draw first with no depth test, as a backdrop. Seen from below (the camera down on the lower riverfront
      // promenade or a ghat) they would hang over you in place of the sky, so from underneath they are left out: the underside
      // of the ground is never something you can see
      sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>',
        'float faceDirection = 1.0;\nvec3 normal = normalize( vNormal );\nvec3 nonPerturbedNormal = normal;')
        .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\nif (!isOrthographic && cameraPosition.y < vWPos.y - 0.05) discard;');
      sh.vertexShader = sh.vertexShader
        .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0.0,1.0,0.0);')
        .replace('#include <begin_vertex>', 'vec3 transformed = vec3(position.x, 0.0, position.y);');
    }
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;\n' + NOISE + fHead)
      .replace('#include <color_fragment>', '#include <color_fragment>\nvec3 xEm = vec3(0.0);\n' + fColor)
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n' + fEmissive + '\ntotalEmissiveRadiance += xEm;');
    if (fRoughness) sh.fragmentShader = sh.fragmentShader.replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n' + fRoughness);
    if (fNormal) sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + fNormal);
    if (surface) sh.fragmentShader = sh.fragmentShader.replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\n' + surface);
    wxPatch(sh);
  };
  return mat;
}

// --- streamed architecture and streets share one original material response atlas.
const cityUniforms = loadUrbanAtlas(THREE, renderer, graphics.texture);
const roughSurface = 'roughnessFactor = clamp(citySample.g, .18, 1.);';
const cityRelief = graphics.texture > 0 ? `vec2 xyBump = citySample.ba * 2. - 1.;
  normal = normalize(normal + mat3(viewMatrix) * (xyBump.x * cityTangent + xyBump.y * cityBitangent) * .45);` : '';
const cityPlane = 'vec3 cityTangent = vec3(1.,0.,0.), cityBitangent = vec3(0.,0.,1.);';
function urbanContextAt(x, z) {
  const i = nearestRoad(x, z), name = (roadNameOf(i) || '').toLowerCase();
  const corridor = /ashram road|sarkhej|gandhinagar|mall|commerce|c g road|chimanlal|chimanlal girdharlal/.test(name);
  const major = i >= 0 && (ROADS.cls[i] >= 5 || corridor);
  return { major, commercial: corridor || (i >= 0 && ROADS.cls[i] >= 7),
    campus: /campus|university|institute|vidyapith|college/.test(name) };
}
const bldMat = hook(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .88 }), {
  uniforms: cityUniforms, fRoughness: roughSurface, fNormal: cityRelief,
  vHead: 'attribute vec4 aInfo; varying vec4 vInfo; varying vec3 vWN;',
  vBody: 'vInfo = aInfo; vWN = normal;',
  fHead: SURFACE_GLSL + 'uniform sampler2D uElevation; varying vec4 vInfo; varying vec3 vWN;',
  fColor: `
  float ws = vInfo.x; float fl = vInfo.y; int W = int(ws + 0.5);
  vec3 wn = normalize(vWN);
  float isWall = 1.0 - step(0.6, abs(wn.y));
  int arch = W >= 16 ? W - 16 : 0;
  if (arch > 0) W = arch == 9 ? 10 : (arch == 6 ? 3 : (arch == 4 || arch == 5 ? 2 : 1));
  vec4 citySample = vec4(.5, .9, .5, .5);
  vec3 cityTangent = vec3(1.,0.,0.), cityBitangent = vec3(0.,0.,1.);
  float topH = fl*3.1 + 0.5;
  float litW = 0.0, glowW = 0.0;
  if (W != 8) {
    // contact darkening at the base of walls, parapet band at the top
    diffuseColor.rgb *= mix(1.0, mix(0.70, 1.0, smoothstep(0.0, 4.5, vWPos.y)), isWall);
    if (W < 4) diffuseColor.rgb *= mix(1.0, 1.0 - 0.10*step(topH-0.55, vWPos.y), isWall);
    if (W != 6) diffuseColor.rgb *= mix(1.0, 0.94 + 0.10*vnoise(mod(vWPos.xz*0.9, 1024.0)), 1.0-isWall);
  }
  float distanceToWall = length(cameraPosition - vWPos);
  vec3 bakedFacade=vec3(0.); float bakedWeight=0., bakedWindows=0.;
  if (isWall > .5 && arch > 0 && distanceToWall > 65.) {
    vec2 tangent = vec2(-wn.z,wn.x);
    float span = max(.5,vInfo.w*.5);
    float u = vInfo.w < 255. ? vInfo.z*.5 : dot(vWPos.xz,tangent);
    float bayWidth=span/max(1.,floor(span/4.15+.5));
    vec2 uv=vec2(u/bayWidth,vWPos.y/3.1);
    float id=float(arch-1);
    float variant=h21(vec2(floor(dot(vWPos.xz,wn.xz)*.45+.5),fl));
    if(arch==2 && variant>.59) id=11.;
    if(arch==6 && variant>.60) id=12.;
    if(arch==3 && mod(floor(uv.x),4.)==0.) id=13.;
    vec2 tile=vec2(mod(id,4.),3.-floor(id*.25));
    vec2 at=(tile+(fract(uv)*.9375+.03125))*.25;
    #if __VERSION__ >= 300
    vec3 elevation=textureGrad(uElevation,at,dFdx(uv)*.234375,dFdy(uv)*.234375).rgb;
    #else
    vec3 elevation=texture2D(uElevation,at).rgb;
    #endif
    // Wide skyline view retains the survey silhouette and broad floor spacing.
    float skyline=smoothstep(410.,680.,distanceToWall);
    vec3 tint=mix(vec3(.78),diffuseColor.rgb,.30);
    vec3 structure=elevation*tint*1.70;
    structure=mix(structure, mix(diffuseColor.rgb,structure,.74),skyline);
    bakedWindows=step(.68,h21(floor(uv)+vec2(variant*17.,fl)))*step(.25,fract(uv.y))*step(fract(uv.y),.76)*step(.19,fract(uv.x))*step(fract(uv.x),.80);
    bakedFacade=structure; bakedWeight=smoothstep(65.,103.,distanceToWall);
  }
  if(bakedWeight>=1.) { diffuseColor.rgb=bakedFacade; litW=bakedWindows; } else if (isWall > 0.5 && W >= 1 && W <= 3) {
${FACADE_GLSL}
  } else if (isWall > 0.5 && W == 10) {
    vec2 t = normalize(vec2(-wn.z, wn.x));
    float u = dot(vWPos.xz, t); float y = vWPos.y;
    float px = fwidth(u); float det = 1.0 - smoothstep(0.3, 0.9, px);
    vec3 c = diffuseColor.rgb * (0.92 + 0.08 * step(0.5, fract(u / 0.9)));
    float clere = step(topH - 1.7, y) * step(y, topH - 0.7) * step(0.12, fract(u / 1.6));
    c = mix(c, pow(vec3(0.26, 0.32, 0.38), vec3(2.2)), clere * det);
    float bay = floor(u / 14.0); float bx = fract(u / 14.0) * 14.0;
    float shut = step(5.0, bx) * step(bx, 9.0) * step(y, 4.4) * step(h21(vec2(bay, floor(dot(vWPos.xz, wn.xz)))), 0.6);
    c = mix(c, pow(vec3(0.50, 0.52, 0.54), vec3(2.2)) * (0.8 + 0.2 * step(0.5, fract(y * 5.0))), shut * det);
    float pdoor = step(1.5, bx) * step(bx, 2.5) * step(y, 2.2) * (1.0 - shut);
    c = mix(c, pow(vec3(0.20, 0.22, 0.25), vec3(2.2)), pdoor * det);
    cityTangent = vec3(t.x,0.,t.y); cityBitangent = vec3(0.,1.,0.);
    citySample = citySurface(vec2(u, y), 10., 1.15);
    diffuseColor.rgb = c * (.76 + .43*citySample.r);
    litW = clere * det * step(0.6, h21(vec2(floor(u / 1.6), 3.0)));
  } else if (isWall < .5 && W == 0) {
    citySample = citySurface(vWPos.xz, 2., 2.1);
    diffuseColor.rgb *= .78 + .43 * citySample.r;
  } else if (W == 6) {
    // Mangalore-tile roof: courses down the slope, staggered rolls across, grime, darker ridge cap
    vec2 sd = normalize(wn.xz + vec2(1e-5, 0.0));
    vec2 td = vec2(-sd.y, sd.x);
    float s = dot(vWPos.xz, sd), tt = dot(vWPos.xz, td);
    float course = s / 0.33; float ci = floor(course); float cf = fract(course);
    float tcol = tt / 0.24 + 0.5*mod(ci, 2.0); float ti = floor(tcol); float tf = fract(tcol);
    float det = 1.0 - smoothstep(0.22, 0.55, max(fwidth(course), fwidth(tcol)));
    float roll = 0.80 + 0.26*sin(tf*6.2832);
    float lip = 1.0 - 0.38*smoothstep(0.80, 1.0, cf);
    float tv = 0.86 + 0.28*h21(vec2(ti, ci));
    vec3 c = diffuseColor.rgb * mix(0.95, roll*lip*tv, det);
    c *= 0.74 + 0.34*fbm(mod(vWPos.xz*0.45, 512.0));
    float ridgeY = topH + vInfo.z*0.1;
    c = mix(c, c*0.62, step(ridgeY - 0.14, vWPos.y));
    // the odd house has patched the tiles with a tin sheet
    float hs = h21(floor(vWPos.xz / 4.0) + 0.5);
    float tin = step(0.93, hs) * step(0.3, fract(tt*0.11 + hs*5.0));
    c = mix(c, pow(vec3(0.55,0.58,0.60), vec3(2.2)) * (0.85 + 0.15*step(0.5, fract(tt/0.12))), tin);
    diffuseColor.rgb = c;
  } else if (isWall > 0.5 && (W == 4 || W == 5 || W == 7 || W == 9)) {
    // ---------------- pol house walls
    vec2 t = normalize(vec2(-wn.z, wn.x));
    float L = vInfo.w * 0.1; float uL = vInfo.z * 0.1;
    float uW = dot(vWPos.xz, t);
    if (L < 0.05) { L = 4.0; uL = mod(uW, 4.0); }
    float y = vWPos.y;
    float seed = h21(floor((vWPos.xz + t*uL) * 2.0) + vec2(0.37, 0.71));
    float seed2 = fract(seed * 13.7), seed3 = fract(seed * 71.3);
    float pxu = fwidth(uL) + 1e-4;
    float det = 1.0 - smoothstep(0.22, 0.5, pxu);
    vec3 base = diffuseColor.rgb;
    vec3 wood = pow(vec3(0.38, 0.24, 0.13), vec3(2.2));
    vec3 teakW = pow(vec3(0.55, 0.37, 0.20), vec3(2.2));
    vec3 frameL = pow(vec3(0.86, 0.74, 0.52), vec3(2.2));
    vec3 woodD = pow(vec3(0.20, 0.12, 0.07), vec3(2.2));
    bool teak = seed < 0.30;
    vec3 c = base;
    // lime-wash weathering: soft vertical rain streaks, greyer near the ground
    c *= 0.84 + 0.16*smoothstep(0.15, 0.85, fbm(mod(vec2(uW*1.4, y*0.22), 512.0)));
    c *= mix(0.82, 1.0, smoothstep(0.2, 1.4, y));
    if (W == 4) {
      float nb = max(1.0, floor(L / 1.9 + 0.5)); float bw = L / nb;
      float bx = fract(uL / bw); float bi = floor(uL / bw);
      float fy = (y - 3.1) / 3.1; float row = floor(fy); float yv = fract(fy) * 3.1;
      if (teak) c = teakW * (0.82 + 0.28*vnoise(mod(vec2(uL*5.0, y*14.0), 1024.0)));
      // carved floor beam with dentils, pilasters between bays
      float beam = step(yv, 0.34);
      float dent = step(0.5, fract(uL / 0.21)) * step(yv, 0.15);
      c = mix(c, teak ? mix(frameL, wood, dent) : mix(wood, woodD, dent), beam * det + beam * (1.0 - det) * 0.6);
      float pil = 1.0 - smoothstep(0.06, 0.09, min(bx, 1.0 - bx) * bw);
      c = mix(c, teak ? wood : c * 0.86, pil * (1.0 - beam) * det);
      // window per bay: carved frame, arched head on some houses, louvred shutters in the house colour
      float dxm = abs(bx * bw - bw * 0.5);
      float ww = min(1.05, bw * 0.56);
      bool arch = seed3 < 0.45;
      float r1 = ww * 0.5, r2 = ww * 0.5 + 0.09;
      float topIn = arch ? 1.95 + sqrt(max(0.0, r1*r1 - dxm*dxm)) : 2.3;
      float topFr = arch ? 1.95 + sqrt(max(0.0, r2*r2 - dxm*dxm)) : 2.39;
      float inW = step(dxm, r1) * step(0.64, yv) * step(yv, topIn);
      float frame = step(dxm, r2) * step(0.55, yv) * step(yv, topFr) * (1.0 - inW);
      vec3 sh = seed2 < 0.25 ? vec3(0.12,0.40,0.38) : seed2 < 0.45 ? vec3(0.15,0.29,0.52) : seed2 < 0.62 ? vec3(0.20,0.43,0.22) : seed2 < 0.82 ? vec3(0.40,0.25,0.13) : vec3(0.46,0.14,0.12);
      if (teak && seed2 >= 0.62 && seed2 < 0.82) sh = vec3(0.10, 0.42, 0.45);   // no brown shutters on a brown wall
      sh = pow(sh, vec3(2.2));
      float open = step(h21(vec2(bi * 3.1 + seed * 91.0, row * 1.7 + fl)), 0.38);
      vec3 shut = sh * (0.80 + 0.20*step(0.5, fract(yv * 7.5))) * (1.0 - 0.45*(1.0 - smoothstep(0.015, 0.035, dxm)));
      vec3 dark = pow(vec3(0.08, 0.07, 0.07), vec3(2.2));
      vec3 win = mix(shut, dark, open);
      c = mix(c, teak ? frameL : wood, frame * det);
      c = mix(c, win, inW * det);
      // little sunshade (chhajja) shadow over each window
      c *= 1.0 - 0.25 * step(topFr, yv) * step(yv, topFr + 0.12) * step(dxm, r2 + 0.1) * det;
      // dark fascia board under the eaves
      c = mix(c, woodD, step(topH - 0.30, y));
      c = mix(c, c * 0.78, (1.0 - det) * 0.55);
      litW = inW * open * step(h21(vec2(bi + seed * 17.0, row)), 0.65) * det;
      glowW = 0.07 * (1.0 - det) * step(3.1, y) * step(y, topH - 0.4);
    } else if (W == 7) {
      // recessed ground floor behind the otla: carved door in the middle, barred windows either side
      float mid = abs(uL - L * 0.5);
      float door = step(mid, 0.56) * step(y, 2.25);
      float dfr = step(mid, 0.72) * step(y, 2.42) * (1.0 - door);
      vec3 dc = wood * (0.80 + 0.30*step(0.5, fract(y * 2.4))) * (0.85 + 0.25*step(0.06, abs(uL - L * 0.5)));
      dc = mix(dc, pow(vec3(0.72, 0.58, 0.30), vec3(2.2)), step(0.82, fract(y * 4.0)) * step(0.82, fract(uL * 4.0)));
      float wdx = abs(mid - 1.45);
      float sw = step(3.4, L) * step(wdx, 0.40) * step(0.9, y) * step(y, 2.0);
      float bars = step(0.5, fract(uL / 0.12));
      c = mix(c, woodD, dfr * det);
      c = mix(c, dc, door * det);
      c = mix(c, mix(pow(vec3(0.07), vec3(2.2)), wood, bars), sw * det);
      c *= mix(0.86, 1.0, step(0.55, y));
      litW = sw * (1.0 - bars) * step(seed2, 0.6) * det;
    } else if (W == 9) {
      // jharokha railing: carved balusters between two rails (cut through)
      float ry = y - 3.2;
      float rail = step(ry, 0.12) + step(0.82, ry);
      if (rail < 0.5 && fract(uL / 0.15) > 0.55 && det > 0.5) discard;
      c = wood * (0.8 + 0.3*vnoise(mod(vec2(uL * 9.0, y * 9.0), 1024.0)));
    } else {
      // side / rear wall: lime plaster with plain shuttered windows (party walls hide in the seam anyway)
      float bw = 2.3; float bi = floor(uW / bw); float bx = fract(uW / bw);
      float fi = floor(y / 3.1); float yv = y - fi * 3.1;
      float dxm = abs(bx - 0.5) * bw;
      float has = step(0.25, h21(vec2(bi + seed * 37.0, fi * 1.3)));
      float inW = step(dxm, 0.40) * step(0.95, yv) * step(yv, 2.15) * step(y, topH - 0.4) * has;
      float fr = step(dxm, 0.48) * step(0.87, yv) * step(yv, 2.25) * step(y, topH - 0.32) * has * (1.0 - inW);
      vec3 sh = seed2 < 0.3 ? vec3(0.12,0.40,0.38) : seed2 < 0.55 ? vec3(0.15,0.29,0.52) : seed2 < 0.8 ? vec3(0.40,0.25,0.13) : vec3(0.20,0.43,0.22);
      sh = pow(sh, vec3(2.2));
      float open = step(h21(vec2(bi * 1.7 + seed * 11.0, fi)), 0.35);
      vec3 win = mix(sh * (0.80 + 0.20*step(0.5, fract(yv * 7.5))) * (1.0 - 0.45*(1.0 - smoothstep(0.015, 0.035, dxm))), pow(vec3(0.08), vec3(2.2)), open);
      c = mix(c, wood, fr * det);
      c = mix(c, win, inW * det);
      c *= 1.0 - 0.22 * step(2.25, yv) * step(yv, 2.37) * step(dxm, 0.55) * has * det * step(y, topH - 0.3);
      c = mix(c, c * 0.84, step(topH - 0.22, y) * step(y, topH + 0.02));
      litW = inW * open * step(h21(vec2(bi + 3.0, fi + seed)), 0.6) * det;
    }
    cityTangent = vec3(t.x,0.,t.y); cityBitangent = vec3(0.,1.,0.);
    citySample = citySurface(vec2(uW,y), W == 9 || (W == 4 && teak) ? 7. : 1., 1.4);
    diffuseColor.rgb = c * (.76 + .45*citySample.r);
  }
  if (W == 8) diffuseColor.rgb *= 0.9 + 0.12*vnoise(mod(vWPos.xz*4.0 + vWPos.y*3.0, 1024.0));
  vec3 warm = mix(vec3(1.0, 0.72, 0.38), vec3(0.85, 0.92, 1.0), step(0.85, h21(floor(vWPos.xz*0.7) + floor(vWPos.y/3.1))));
  diffuseColor.rgb=mix(diffuseColor.rgb,bakedFacade,bakedWeight);
  litW=mix(litW,bakedWindows,bakedWeight);
  xEm = (litW + glowW) * warm * 1.55 * uNight;`,
});


// --- ground layers (vec2 positions)
function groundMat(fColor, fEmissive = '', extra = {}) {
  const m = new THREE.MeshLambertMaterial({ color: 0xffffff });
  m.depthWrite = false; m.depthTest = false; m.side = THREE.DoubleSide;
  return hook(m, { flatGround: true, fColor, fEmissive, ...extra });
}
const LAND = groundMat(`
  vec2 p = vWPos.xz;
  float n1 = fbm(mod(p*0.0011, 512.0)); float n2 = vnoise(mod(p*0.06, 1024.0)); float n3 = fbm(mod(p*0.008, 512.0));
  vec3 c = mix(vec3(0.71,0.63,0.50), vec3(0.79,0.71,0.57), n1);
  c = mix(c, vec3(0.60,0.60,0.42), smoothstep(0.55, 0.8, n3)*0.35);
  c *= 0.94 + 0.10*n2;
  // close up: grit and pebbles, trodden darker patches and wisps of dry grass (fading out where a pixel covers a lot of ground)
  float gdet = 1.0 - smoothstep(0.05, 0.6, length(fwidth(p)));
  float g1 = vnoise(mod(p*1.3, 1024.0)), g2 = vnoise(mod(p*4.7, 1024.0)), g3 = vnoise(mod(p*0.33, 1024.0)), g4 = vnoise(mod(p*11.0, 1024.0));
  // Sparse cover on dry undeveloped ground varies at patch and street scale.
  float cover=smoothstep(.43,.67,n3*.46+n2*.34+g3*.20);
  c=mix(c,vec3(.456,.476,.323),cover*(.48+.24*g1));
  c=mix(c,vec3(.625,.585,.506),.26);
  // Packed, surveyed-material scans use metre-scaled grains in compacted earth and gravel.
  float compact=citySurface(p,8.,1.30).r;
  float aggregate=citySurface(p,15.,2.).r;
  c=mix(c,vec3(.535,.515,.464),smoothstep(.35,.71,g3)*.47);
  c *= 1.0 + gdet * (.10*(g1-.5) + .80*(mix(compact,aggregate,smoothstep(.31,.65,g3))-.49));
  c = mix(c, vec3(0.56,0.55,0.36), gdet * smoothstep(0.6, 0.78, g3) * smoothstep(0.45, 0.75, g1) * 0.4);
  c = mix(c, c*0.84, gdet * smoothstep(0.68, 0.85, vnoise(mod(p*0.11, 1024.0))) * 0.55);
  float d = length(p);
  c = mix(c, vec3(0.66,0.62,0.53), smoothstep(17000.0, 34000.0, d));
  diffuseColor.rgb = pow(c, vec3(2.2));`, '', {fHead:SURFACE_GLSL,uniforms:cityUniforms});
const PARK = groundMat(`
  vec2 p = vWPos.xz;
  vec3 c = mix(vec3(0.30,0.45,0.16), vec3(0.42,0.55,0.20), fbm(mod(p*0.02, 512.0)));
  c *= 0.88 + 0.18*vnoise(mod(p*0.7, 1024.0));
  // close up: blade-grain streaks, clover-dark and sun-dried patches
  float gdet = 1.0 - smoothstep(0.05, 0.6, length(fwidth(p)));
  float b1 = vnoise(mod(vec2(p.x*8.0 + p.y*2.3, p.y*1.9), 1024.0)), b2 = vnoise(mod(p*3.1, 1024.0)), cl = vnoise(mod(p*0.27, 1024.0));
  c *= 1.0 + gdet * (0.18*(b1 - 0.5) + 0.12*(b2 - 0.5));
  c = mix(c, c*vec3(1.12,1.04,0.7), gdet * smoothstep(0.62, 0.82, cl) * 0.55);
  c = mix(c, c*vec3(0.8,0.9,0.8), gdet * smoothstep(0.7, 0.9, vnoise(mod(p*0.6 + 31.0, 1024.0))) * 0.5);
  c *= .88 + .22*citySurface(p,9.,1.2).r;
  diffuseColor.rgb = pow(c, vec3(2.2));`, '', {fHead:SURFACE_GLSL,uniforms:cityUniforms});
const WATER_FC = `
  vec2 p = vWPos.xz;
  float n = fbm(mod(p*0.004 + vec2(uTime*0.004, uTime*0.002), 512.0));
  vec3 c = mix(vec3(0.13,0.38,0.50), vec3(0.22,0.52,0.60), n);
  float r = vnoise(mod(p*0.33 + vec2(uTime*0.55, uTime*0.31), 1024.0)) * vnoise(mod(p*0.47 - vec2(uTime*0.4, -uTime*0.2), 1024.0));
  c += 0.06*r;
  diffuseColor.rgb = pow(c, vec3(2.2));
  float wdet = 1.0 - smoothstep(0.5, 2.5, length(fwidth(p)));
  xEm = (pow(r, 7.0) * 1.0 * uSunCol * uDay + vec3(0.9,0.55,0.25)*pow(r,4.0)*0.14*uNight) * wdet + vec3(0.025,0.05,0.065)*uDay;`;
const WATER = groundMat(WATER_FC);
const FIELD = groundMat(`
  vec2 p = vWPos.xz;
  float st = step(0.5, fract((p.x + p.y) / 10.0));
  vec3 c = mix(vec3(0.33,0.56,0.20), vec3(0.40,0.64,0.25), st);
  c *= 0.95 + 0.08*vnoise(mod(p*0.8, 1024.0));
  diffuseColor.rgb = pow(c, vec3(2.2));`);
const PITCH = groundMat(`
  vec3 c = vec3(0.80,0.69,0.50) * (0.94 + 0.1*vnoise(mod(vWPos.xz*2.0, 1024.0)));
  diffuseColor.rgb = pow(c, vec3(2.2));`);
const RAIL = new THREE.MeshLambertMaterial({ color: 0xffffff });
RAIL.depthWrite = false; RAIL.depthTest = false; RAIL.side = THREE.DoubleSide;
hook(RAIL, {
  flatGround: true,
  vHead: 'attribute vec2 aR; varying vec2 vR;', vBody: 'vR = aR;', fHead: 'varying vec2 vR;',
  fColor: `
  float a = abs(vR.x); float s = vR.y;
  vec3 c = vec3(0.47,0.43,0.38) * (0.9 + 0.2*vnoise(mod(vWPos.xz*2.0, 1024.0)));
  float px = fwidth(s); float det = 1.0 - smoothstep(0.08, 0.25, px);
  float sl = step(fract(s/0.65), 0.35) * step(a, 1.25);
  c = mix(c, vec3(0.33,0.26,0.20), sl*det);
  float rail = (1.0 - smoothstep(0.06, 0.12, abs(a-0.72)));
  c = mix(c, vec3(0.72,0.73,0.75), rail*max(det, 0.5));
  c *= mix(1.0, 0.8, smoothstep(1.7, 2.2, a));
  diffuseColor.rgb = pow(c, vec3(2.2));`,
});

// --- roads (two passes over the same ribbons: kerb/sidewalk, then asphalt + markings)
const ASPH = ['#998e7e', '#777670', '#6d6c68', '#62625f', '#636461', '#60615f', '#565955', '#8c4a3f', '#646669', '#5f6165']
  .map((h) => new THREE.Color(h));
// GLSL ES 1.00 fragment shaders require constant indices on strict drivers.
function asphaltColor(index) {
  if (renderer.capabilities.isWebGL2) return `uAsph[${index}]`;
  const entries = ASPH.slice(0, -1).map((_, i) => `${index} == ${i} ? uAsph[${i}] : `);
  return '(' + entries.join('') + `uAsph[${ASPH.length - 1}])`;
}
function roadMat(pass) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: .9 });
  m.depthWrite = false; m.depthTest = false; m.side = THREE.DoubleSide;
  return hook(m, {
    flatGround: true,
    vHead: 'attribute vec4 aR; attribute float aM; varying vec4 vR; varying float vM;', vBody: 'vR = aR; vM = aM;',
    fHead: SURFACE_GLSL + ROAD_GLSL + `varying vec4 vR; varying float vM; uniform vec3 uAsph[10]; uniform float uFlow;`,
    uniforms: { ...cityUniforms, uAsph: { value: ASPH } }, fRoughness: roughSurface, fNormal: cityRelief,
    fColor: pass === 0 ? `
      float a = abs(vR.x); float hw = vR.z; float cls = mod(vR.w, 16.0); float br = step(15.5, mod(vR.w, 32.0));
      ${cityPlane}
      vec4 citySample = citySurface(vWPos.xz, 2., 1.28);
      vec3 c = citySidewalk(vR.x, vR.y, hw, vWPos.xz, citySample);
      diffuseColor.rgb = pow(c, vec3(2.2));` : `
      float a = abs(vR.x); float s = vR.y; float hw = vR.z; float cls = mod(vR.w, 16.0); float br = step(15.5, mod(vR.w, 32.0));
      if (a > hw) discard;
      int ci = int(cls + 0.5);
      ${cityPlane}
      vec4 citySample = citySurface(vWPos.xz, 0., 1.65);
      vec3 c = cityAsphalt(pow(${asphaltColor('ci')}, vec3(1.0/2.2)), vWPos.xz, vR.x, s, hw, cls, citySample);
      float px = fwidth(s);
      // Preserve map readability at city scale. Walking-distance haze is applied by scene fog.
      if (isOrthographic) c = mix(c, vec3(.77,.77,.75), smoothstep(2.,9.,length(fwidth(vWPos.xz)))*.56);
      float det = (1.0 - smoothstep(0.18, 0.55, px)) * step(0.0, s) * (1.0 - smoothstep(0.15, 0.6, vM));   // no paint on another carriageway
      if (det > 0.0) {
        float aw = fwidth(a) + 0.02;
        float paint = det * (.67 + .29*smoothstep(.27,.68,citySample.r));
        bool twoWayMajor = cls > 5.5 && cls < 9.5 && cls != 7.0 && hw > 5.8;
        // centre: dashed line, or landscaped median on big two-way roads
        if (twoWayMajor) {
          float med = 1.0 - smoothstep(0.85, 0.85+aw, a);
          c = mix(c, vec3(0.78,0.76,0.70), med*det);
          c = mix(c, vec3(0.30,0.45,0.18), (1.0 - smoothstep(0.55, 0.55+aw, a))*det*step(7.5, cls));
          float lane = (1.0 - smoothstep(0.07, 0.07+aw, abs(a - (hw+0.85)*0.5))) * step(fract(s/9.0), 0.45);
          c = mix(c, vec3(0.93), lane*paint*.94);
        } else if (cls > 2.5 && cls != 4.0) {
          float cl = (1.0 - smoothstep(0.08, 0.08+aw, a)) * step(fract(s/9.0), 0.45);
          c = mix(c, vec3(0.94,0.92,0.85), cl*paint*.94);
        }
        if (cls > 4.5) {
          float ed = 1.0 - smoothstep(0.07, 0.07+aw, abs(a - (hw - 0.45)));
          c = mix(c, vec3(0.93), ed*det*0.85);
        }
      }
      float flw = 0.0, fhd = 0.0, ftl = 0.0; vec3 fcol = vec3(0.0);
      if (uFlow > 0.002 && cls > 2.5 && cls != 7.0 && s >= 0.0 && vM < 0.5) {
        float ow = step(31.5, vR.w);
        float inner = ow > 0.5 ? 0.0 : (cls > 5.5 && hw > 5.8 ? 1.0 : 0.3);
        float span = ow > 0.5 ? 2.0 * hw - 0.8 : hw - 0.4 - inner;
        float u = ow > 0.5 ? (vR.x + hw - 0.4) / span : (a - inner) / span;
        float dirv = ow > 0.5 ? -1.0 : (vR.x < 0.0 ? 1.0 : -1.0);   // ribbon +x is right of the drawn direction
        if (span > 1.4 && u > 0.0 && u < 1.0) {
          float nl = max(1.0, floor(span / 3.2)), lu = u * nl, li = floor(lu), lc = abs(fract(lu) - 0.5) * span / nl;
          // dashes keep a few pixels of size however far out (a streak of traffic rather than individual cars)
          float pxs = fwidth(s), pxa = fwidth(a);
          float Lc = max(4.4, pxs * 6.0), hwd = min(span / nl * 0.42, max(0.8, pxa * 1.1));
          float spd = 6.0 + cls * 1.3, spc = max(36.0 - cls * 2.0, Lc * 3.2);
          float q = (s - dirv * uTime * spd) / spc + li * 0.37 + dirv * 0.25;
          float cell = floor(q), f = fract(q) * spc, rk = h21(vec2(cell, li * 3.1 + dirv + hw * 1.7));
          float keep = step(rk, 0.4 + cls * 0.05); Lc *= 1.0 + 0.6 * step(0.93, rk);
          float fs = pxs * 0.6 + 0.05, fa = pxa * 0.6 + 0.03;
          flw = keep * (1.0 - smoothstep(hwd - fa, hwd + fa, lc)) * (smoothstep(-fs, fs, f) - smoothstep(Lc - fs, Lc + fs, f)) * uFlow;
          float fr = (dirv > 0.0 ? f : Lc - f) / Lc;   // 0 at the tail end .. 1 at the nose
          fhd = flw * smoothstep(0.55, 0.75, fr); ftl = flw * (1.0 - smoothstep(0.25, 0.45, fr));
          float ck = fract(rk * 13.7);
          fcol = ck < 0.38 ? vec3(0.93) : ck < 0.58 ? vec3(0.66, 0.68, 0.70) : ck < 0.7 ? vec3(0.65, 0.12, 0.10) : ck < 0.8 ? vec3(0.13, 0.25, 0.52) : ck < 0.92 ? vec3(0.95, 0.78, 0.10) : vec3(0.12);
          c = mix(c, mix(fcol, vec3(0.08), uNight * 0.85), flw);
        }
      }
      diffuseColor.rgb = pow(c, vec3(2.2));`,
    fEmissive: pass === 0 ? '' : `
      xEm += (vec3(1.0, 0.93, 0.78) * 2.6 * fhd + vec3(1.0, 0.08, 0.04) * 1.8 * ftl) * uNight;
      if (cls > 2.5 && s >= 0.0) {
        float da = mod(s + 16.0*step(0.0, vR.x), 32.0) - 16.0;
        float dx = hw - a;
        float pool = exp(-(da*da + dx*dx) / (2.0*6.0*6.0));
        xEm += vec3(1.0, 0.58, 0.22) * (0.035 + 0.5*pool) * uNight * (cls > 5.5 ? 1.0 : 0.7);
      } else {
        xEm += vec3(1.0, 0.6, 0.25) * 0.05 * uNight;
      }`,
  });
}
const ROAD0 = roadMat(0), ROAD1 = roadMat(1);

const planting = createPlantLibrary(graphics.vegetation, textureFiltering, U.uTime, renderer);
const treeMat = planting.regular;
let treeRevision = 0;
const tankMat = hook(new THREE.MeshLambertMaterial({ vertexColors: true }), {
  vHead: 'varying vec3 vLN;', vBody: 'vLN = normal;', fHead: 'varying vec3 vLN;',
  fColor: `float top = step(0.7, normalize(vLN).y);
  float ribs = 0.80 + 0.20*smoothstep(0.35, 0.5, abs(fract(vWPos.y * 4.2) - 0.5) * 2.0);
  diffuseColor.rgb *= mix(ribs, 1.3, top);`,
});
const TANK_COLS = ['#1f2124', '#1f2124', '#1f2124', '#26292d', '#e8e4da', '#3a6fb0'].map((h) => new THREE.Color(h));
const mumtyMat = hook(new THREE.MeshLambertMaterial({ vertexColors: true }), {
  fColor: 'diffuseColor.rgb *= 0.9 + 0.1*vnoise(mod(vWPos.xz*3.0,1024.0));',
});

// ---------------------------------------------------------------- data
let META, PAL;
const chunks = [];
const group = { ground: new THREE.Group(), bld: new THREE.Group(), near: new THREE.Group() };
scene.add(group.ground, group.bld, group.near);
let BUF = {};

function setProgress(p, msg) { $('lbar').style.width = (p * 100).toFixed(1) + '%'; if (msg) $('lstatus').textContent = msg; }

function decodeBld(buf, off) {
  const r = new Reader(buf, off);
  const n = r.u32(), nR = r.u32(), nP = r.u32();
  const floors = r.arr(Uint8Array, n), style = r.arr(Uint8Array, n), kind = r.arr(Uint8Array, n), rc = r.arr(Uint8Array, n);
  const polT = r.arr(Uint8Array, n), face = r.arr(Uint8Array, n).slice(), face2 = r.arr(Uint8Array, n).slice();
  const rA = r.arr(Uint8Array, n).slice(), rB = r.arr(Uint8Array, n).slice(), rise = r.arr(Uint8Array, n);
  const rl = r.arr(Uint16Array, nR); const co = r.arr(Int16Array, nP * 2);
  // absolute coords per ring
  const abs = new Int16Array(nP * 2);
  let p = 0;
  for (let k = 0; k < nR; k++) {
    let x = 0, z = 0;
    for (let j = 0; j < rl[k]; j++, p++) { x += co[p * 2]; z += co[p * 2 + 1]; abs[p * 2] = x; abs[p * 2 + 1] = z; }
  }
  // every outline is wound one way round (negative signed area); one cut by a geometry operation can come out the other way,
  // and then its walls face inwards and the building looks hollow (Chinubhai Centre, trimmed round the Patang shaft).
  // Turn any such outline (and its courtyards) round, and the edge / corner indices that point into it.
  let rr = 0, pp = 0;
  for (let b = 0; b < n; b++) {
    const m0 = rl[rr]; let A = 0;
    for (let j = 0; j < m0; j++) { const a = (pp + j) * 2, c = (pp + (j + 1) % m0) * 2; A += abs[a] * abs[c + 1] - abs[c] * abs[a + 1]; }
    let q = pp;
    for (let k = 0; k < rc[b]; k++) {
      const m = rl[rr + k];
      if (A > 0) for (let i = 0, j = m - 1; i < j; i++, j--) {
        const a = (q + i) * 2, c = (q + j) * 2, x = abs[a], z = abs[a + 1];
        abs[a] = abs[c]; abs[a + 1] = abs[c + 1]; abs[c] = x; abs[c + 1] = z;
      }
      q += m;
    }
    if (A > 0) {
      if (face[b] < m0) face[b] = (2 * m0 - 2 - face[b]) % m0;      // edge e (corner e to e+1) is now edge m-2-e
      if (face2[b] < m0) face2[b] = (2 * m0 - 2 - face2[b]) % m0;
      if (rA[b] < m0) rA[b] = m0 - 1 - rA[b];                         // corner v is now corner m-1-v
      if (rB[b] < m0) rB[b] = m0 - 1 - rB[b];
    }
    pp = q; rr += rc[b];
  }
  return { n, nR, nP, floors, style, kind, rc, rl, abs, polT, face, face2, rA, rB, rise };
}

// Ahmedabad paint: most ordinary blocks are painted, not left in the survey's pale tints - raspberry, coral, peach, cream,
// mustard, teal, sky, lilac, pink, mint, brick; picked per building so the street dress can match its parapets
const PAINTS = ['#b98775', '#c9a28e', '#d3b590', '#dbd0b4', '#cdb888', '#9cada1', '#90a5a1', '#abb9bd', '#c2b0ad', '#d2b7ad', '#aab8a5', '#d4cdbd', '#b1866a', '#ca9a8c', '#dac5a5']
  .map(hexLin8);
function bldPaint(b, ox, oz, pal) {
  if (pal.ws !== 1 && pal.ws !== 3) return null;
  const h = hash1(b * 7919 + ox * 3 + oz * 7 + 11); if (h > 0.72) return null;
  return PAINTS[Math.floor(hash1(b * 104729 + ox + oz * 5) * PAINTS.length)];
}
const flat = new Float64Array(2 * 70000);
const yScratch = new Float64Array(4096), dScratch = new Float64Array(4096);
const STATS = { v: 0, t: 0 };
let farLod = null;
function setFarLod(on) {
  if (on === farLod) return; farLod = on;
  for (const ch of chunks) for (const m of ch.reg.concat(ch.blk)) {
    // Purpose-built landmarks share these lists but have no alternate index range.
    const count=on ? m.userData.far : m.userData.all;
    if (Number.isFinite(count)) m.geometry.setDrawRange(0,count);
  }
}
// colours for the wooden / stone parts of pol houses (sRGB 0-255)
const TEAK = [96, 62, 36], TEAK_D = [64, 40, 24], OTLA = [[206, 196, 178], [168, 84, 60], [190, 186, 176], [214, 205, 186]];

function buildingMeshes(S, ox, oz, filter, noWindows, out, canvasCtx, b0 = 0, b1 = -1) {
  const { n, floors, style, kind, rc, rl, abs, polT, face, face2, rA, rB, rise } = S;
  if (!S.offsets) {
    const rings = new Uint32Array(n + 1), points = new Uint32Array(n + 1);
    let rr = 0, pp = 0;
    for (let i = 0; i < n; i++) { rings[i] = rr; points[i] = pp; for (let k = 0; k < rc[i]; k++) pp += rl[rr++]; }
    rings[n] = rr; points[n] = pp; S.offsets = { ringStart: rings, ptStart: points };
  }
  const { ringStart, ptStart } = S.offsets;
  const est = (j) => {
    const np = ptStart[j + 1] - ptStart[j];
    return polT[j] ? [6 * np + 420, 12 * np + 760] : [5 * np, 6 * np + 3 * (np + 2 * (rc[j] - 1))];
  };
  if (b1 < 0) b1 = n;
  let i = b0;
  while (i < b1) {
    let vc = 0, ic = 0, j = i;
    for (; j < b1; j++) {
      if (!filter(kind[j])) continue;
      const [nv, ni] = est(j);
      if (vc + nv > 65000 && vc > 0) break;
      vc += nv; ic += ni;
    }
    if (vc === 0) { i = j; continue; }
    const pos = new Int16Array(vc * 3), nor = new Int8Array(vc * 3), col = new Uint8ClampedArray(vc * 3), info = new Uint8Array(vc * 4);
    const idxR = new Uint16Array(ic), idxT = new Uint16Array(ic), idxS = new Uint16Array(ic);
    let v = 0, qr = 0, qt = 0, qs = 0;
    const V = (x, y, z, nx, ny, nz, c, i0, i1, i2, i3) => {
      pos[v * 3] = x; pos[v * 3 + 1] = y; pos[v * 3 + 2] = z;
      nor[v * 3] = nx; nor[v * 3 + 1] = ny; nor[v * 3 + 2] = nz;
      col[v * 3] = c[0]; col[v * 3 + 1] = c[1]; col[v * 3 + 2] = c[2];
      info[v * 4] = i0; info[v * 4 + 1] = i1; info[v * 4 + 2] = i2; info[v * 4 + 3] = i3;
      return v++;
    };
    // quad into the small-building wall list; corners in order around the face, normal given (Int8 units)
    const Q = (ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz, nx, ny, nz, c, ws, fl, ua, ub, L) => {
      const vb = v;
      V(ax, ay, az, nx, ny, nz, c, ws, fl, ua, L); V(bx, by, bz, nx, ny, nz, c, ws, fl, ub, L);
      V(cx, cy, cz, nx, ny, nz, c, ws, fl, ub, L); V(dx, dy, dz, nx, ny, nz, c, ws, fl, ua, L);
      // winding: make the geometric normal agree with the given one
      const e1x = bx - ax, e1y = by - ay, e1z = bz - az, e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
      const gx = e1y * e2z - e1z * e2y, gy = e1z * e2x - e1x * e2z, gz = e1x * e2y - e1y * e2x;
      if (gx * nx + gy * ny + gz * nz >= 0) { idxS[qs++] = vb; idxS[qs++] = vb + 1; idxS[qs++] = vb + 2; idxS[qs++] = vb; idxS[qs++] = vb + 2; idxS[qs++] = vb + 3; }
      else { idxS[qs++] = vb; idxS[qs++] = vb + 2; idxS[qs++] = vb + 1; idxS[qs++] = vb; idxS[qs++] = vb + 3; idxS[qs++] = vb + 2; }
    };
    const vbox = (cx, cz, ux, uz, ha, hc, y0, y1, c) => {   // vertical box (sides only)
      const vx = -uz, vz = ux, P = (sa, sc) => [cx + ux * ha * sa + vx * hc * sc, cz + uz * ha * sa + vz * hc * sc];
      const s = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
      for (let k = 0; k < 4; k++) {
        const [a1, c1] = s[k], [a2, c2] = s[(k + 1) % 4];
        const p = P(a1, c1), q = P(a2, c2);
        const mx = (a1 + a2) / 2, mc = (c1 + c2) / 2;
        const nx = Math.round((ux * mx + vx * mc) * 127), nz = Math.round((uz * mx + vz * mc) * 127);
        Q(p[0], y0, p[1], q[0], y0, q[1], q[0], y1, q[1], p[0], y1, p[1], nx, 0, nz, c, 8, 1, 0, 0, 0);
      }
    };
    for (let b = i; b < j; b++) {
      if (!filter(kind[b]) || (S.bes && S.bes[b])) continue;   // modelled on its own (BESPOKE_BLD)
      const fl = floors[b];
      const H = fl * 31 + 5;
      const pal = PAL[style[b]];
      const jit = 0.93 + 0.12 * hash1(b * 7919 + ox);
      const paint = polT[b] ? null : bldPaint(b, ox, oz, pal), w0 = paint || pal.w;
      const wc = [w0[0] * jit, w0[1] * jit, w0[2] * jit];
      const r0 = ringStart[b], r1 = ringStart[b + 1];
      const p0 = ptStart[b], np = ptStart[b + 1] - p0;
      if (polT[b]) {
        // ------------------------------------------------ pol house
        const T = polT[b], m = rl[r0];
        const gable = T === 2 && r1 - r0 === 1;
        const f = face[b] < m ? face[b] : -1, f2 = face2[b] < m ? face2[b] : -1;
        const X = (k) => abs[(p0 + k) * 2], Z = (k) => abs[(p0 + k) * 2 + 1];
        const RISE = rise[b];
        let ia = 0, ib = 0, nrx = 0, nrz = 0, dA = 1, dB = 1, front = 0;
        if (gable) {
          ia = rA[b]; ib = rB[b];
          const wx = X(ib) - X(ia), wz = Z(ib) - Z(ia), wl = Math.hypot(wx, wz) || 1;
          nrx = -wz / wl; nrz = wx / wl;
          dA = 1e-3; dB = 1e-3;
          for (let k = 0; k < m; k++) {
            const d = (X(k) - X(ia)) * nrx + (Z(k) - Z(ia)) * nrz; dScratch[k] = d;
            if (d > 0) dA = Math.max(dA, d); else dB = Math.max(dB, -d);
          }
          for (let k = 0; k < m; k++) { const d = dScratch[k]; yScratch[k] = H + RISE * (1 - Math.abs(d) / (d > 0 ? dA : dB)); }
          if (f >= 0) { const fm = ((X(f) + X((f + 1) % m)) / 2 - X(ia)) * nrx + ((Z(f) + Z((f + 1) % m)) / 2 - Z(ia)) * nrz; front = fm > 0 ? 1 : -1; }
        } else for (let k = 0; k < m; k++) yScratch[k] = H;
        // walls (all rings; only the outer ring has a gable profile / facade)
        let pt = p0;
        for (let k = r0; k < r1; k++) {
          const mm = rl[k], outer = k === r0;
          for (let e = 0; e < mm; e++) {
            const a = (pt + e) * 2, c2 = (pt + ((e + 1) % mm)) * 2;
            const ax = abs[a], az = abs[a + 1], bx = abs[c2], bz = abs[c2 + 1];
            const dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz) || 1;
            const onx = -dz / L, onz = dx / L, nx = Math.round(onx * 127), nz = Math.round(onz * 127);
            const ya = outer ? yScratch[e] : H, yb = outer ? yScratch[(e + 1) % mm] : H;
            const Lq = L <= 255 ? Math.round(L) : 0;
            if (outer && e === f) {
              // street facade: recessed ground floor behind an otla, upper floors carried on wooden posts
              let depth = 0;
              for (let k2 = 0; k2 < mm; k2++) depth = Math.max(depth, -((abs[(pt + k2) * 2] - ax) * onx + (abs[(pt + k2) * 2 + 1] - az) * onz));
              const G = 31;
              if (fl >= 2 && depth >= 45 && L >= 22) {
                const D = Math.max(7, Math.min(11, depth * 0.22));
                const ix = -onx * D, iz = -onz * D;
                Q(ax, G, az, bx, G, bz, bx, yb, bz, ax, ya, az, nx, 0, nz, wc, 4, fl, 0, Lq, Lq);                       // upper facade
                Q(ax + ix, 0, az + iz, bx + ix, 0, bz + iz, bx + ix, G, bz + iz, ax + ix, G, az + iz, nx, 0, nz, wc, 7, fl, 0, Lq, Lq); // recessed ground wall
                Q(ax, G, az, bx, G, bz, bx + ix, G, bz + iz, ax + ix, G, az + iz, 0, -127, 0, TEAK_D, 8, fl, 0, 0, 0);        // soffit
                const oc = OTLA[(b * 13 + 5) % OTLA.length], OT = 5, ox2 = onx * 2, oz2 = onz * 2;
                Q(ax + ix, OT, az + iz, bx + ix, OT, bz + iz, bx + ox2, OT, bz + oz2, ax + ox2, OT, az + oz2, 0, 127, 0, oc, 8, fl, 0, 0, 0); // otla top
                Q(ax + ox2, 0, az + oz2, bx + ox2, 0, bz + oz2, bx + ox2, OT, bz + oz2, ax + ox2, OT, az + oz2, nx, 0, nz, [oc[0] * 0.8, oc[1] * 0.8, oc[2] * 0.8], 8, fl, 0, 0, 0);
                const ncol = Math.max(2, Math.min(7, Math.round(L / 24) + 1)), ux = dx / L, uz = dz / L;
                for (let c = 0; c < ncol; c++) {
                  const t = 0.07 + 0.86 * c / (ncol - 1);
                  const px = ax + dx * t - onx * 1.6, pz = az + dz * t - onz * 1.6;
                  vbox(px, pz, ux, uz, 1.1, 1.1, OT, G - 3, TEAK);
                  vbox(px, pz, ux, uz, 1.7, 1.7, G - 3, G, TEAK_D);   // carved capital / bracket block
                }
                if (hash1(b * 31 + 7) < 0.4 && L >= 30) {   // jharokha: projecting wooden balcony on the first floor
                  const bw = Math.min(40, Math.max(16, L * 0.45)) / 2, t0 = 0.5 - bw / L, t1 = 0.5 + bw / L, BD = 6, y0 = G + 1, y1 = G + 11;
                  const qa = [ax + dx * t0, az + dz * t0], qb = [ax + dx * t1, az + dz * t1];
                  const fa = [qa[0] + onx * BD, qa[1] + onz * BD], fb = [qb[0] + onx * BD, qb[1] + onz * BD];
                  const bl = Math.round(bw * 2);
                  Q(fa[0], y0, fa[1], fb[0], y0, fb[1], fb[0], y1, fb[1], fa[0], y1, fa[1], nx, 0, nz, TEAK, 9, fl, 0, bl, bl);
                  const sx = Math.round(dx / L * 127), sz = Math.round(dz / L * 127);
                  Q(qb[0], y0, qb[1], fb[0], y0, fb[1], fb[0], y1, fb[1], qb[0], y1, qb[1], sx, 0, sz, TEAK, 9, fl, 0, BD, BD);
                  Q(fa[0], y0, fa[1], qa[0], y0, qa[1], qa[0], y1, qa[1], fa[0], y1, fa[1], -sx, 0, -sz, TEAK, 9, fl, 0, BD, BD);
                  Q(qa[0], y0, qa[1], qb[0], y0, qb[1], fb[0], y0, fb[1], fa[0], y0, fa[1], 0, -127, 0, TEAK_D, 8, fl, 0, 0, 0);
                  Q(qa[0], y0 + 1, qa[1], qb[0], y0 + 1, qb[1], fb[0], y0 + 1, fb[1], fa[0], y0 + 1, fa[1], 0, 127, 0, TEAK_D, 8, fl, 0, 0, 0);
                }
                continue;
              }
              Q(ax, 0, az, bx, 0, bz, bx, yb, bz, ax, ya, az, nx, 0, nz, wc, fl >= 2 ? 4 : 7, fl, 0, Lq, Lq);
              continue;
            }
            Q(ax, 0, az, bx, 0, bz, bx, yb, bz, ax, ya, az, nx, 0, nz, wc, outer && e === f2 ? 3 : 5, fl, 0, Lq, Lq);
          }
          pt += mm;
        }
        // roof
        const rcol = [pal.r[0] * jit, pal.r[1] * jit, pal.r[2] * jit];
        if (gable) {
          for (const side of [1, -1]) {
            // vertices of this half: from one ridge vertex round to the other
            const s0 = side === 1 ? (dScratch[(ia + 1) % m] > 0 ? ia : ib) : (dScratch[(ia + 1) % m] > 0 ? ib : ia);
            const s1 = s0 === ia ? ib : ia;
            const idx = []; for (let k = s0; ; k = (k + 1) % m) { idx.push(k); if (k === s1) break; if (idx.length > m) break; }
            const dmax = side === 1 ? dA : dB, ov = side === front ? 5 : 0;
            const sl = RISE / dmax, nl = Math.hypot(sl, 1);
            const rnx = Math.round(side * sl * nrx / nl * 127), rny = Math.round(127 / nl), rnz = Math.round(side * sl * nrz / nl * 127);
            const fv = flat.subarray(0, idx.length * 2);
            const vb = v;
            idx.forEach((k, t) => {
              const ad = Math.abs(dScratch[k]), g = ov * ad / dmax;
              const x = X(k) + nrx * side * g, z = Z(k) + nrz * side * g, y = H + RISE * (1 - (ad + g) / dmax);
              fv[t * 2] = x; fv[t * 2 + 1] = z;
              V(Math.round(x), Math.round(y), Math.round(z), rnx, rny, rnz, rcol, 6, fl, RISE, 0);
            });
            const tri = earcut(fv, null, 2);
            for (let t = 0; t < tri.length; t += 3) {
              const A = tri[t], B = tri[t + 1], C = tri[t + 2];
              const cr = (fv[B * 2] - fv[A * 2]) * (fv[C * 2 + 1] - fv[A * 2 + 1]) - (fv[B * 2 + 1] - fv[A * 2 + 1]) * (fv[C * 2] - fv[A * 2]);
              if (cr > 0) { idxR[qr++] = vb + A; idxR[qr++] = vb + C; idxR[qr++] = vb + B; }
              else { idxR[qr++] = vb + A; idxR[qr++] = vb + B; idxR[qr++] = vb + C; }
            }
          }
        } else {
          const agasi = [(pal.w[0] * 0.5 + 196 * 0.5) * jit, (pal.w[1] * 0.5 + 180 * 0.5) * jit, (pal.w[2] * 0.5 + 160 * 0.5) * jit];
          const holes = []; let acc = 0;
          for (let k = r0; k < r1; k++) { if (k > r0) holes.push(acc); acc += rl[k]; }
          const fv = flat.subarray(0, np * 2);
          for (let t = 0; t < np * 2; t++) fv[t] = abs[p0 * 2 + t];
          const tri = earcut(fv, holes.length ? holes : null, 2);
          const vb = v;
          for (let t = 0; t < np; t++) V(fv[t * 2], H, fv[t * 2 + 1], 0, 127, 0, agasi, 0, fl, 0, 0);
          for (let t = 0; t < tri.length; t += 3) {
            const A = tri[t], B = tri[t + 1], C = tri[t + 2];
            const cr = (fv[B * 2] - fv[A * 2]) * (fv[C * 2 + 1] - fv[A * 2 + 1]) - (fv[B * 2 + 1] - fv[A * 2 + 1]) * (fv[C * 2] - fv[A * 2]);
            if (cr > 0) { idxR[qr++] = vb + A; idxR[qr++] = vb + C; idxR[qr++] = vb + B; }
            else { idxR[qr++] = vb + A; idxR[qr++] = vb + B; idxR[qr++] = vb + C; }
          }
        }
        if (canvasCtx) drawFootprint(canvasCtx, abs, r0, r1, rl, p0, ox, oz);
        continue;
      }
      // ------------------------------------------------ ordinary building
      const profile = noWindows || !pal.ws ? 0 : buildingProfile(S, b, p0, rl[r0], ox, oz, pal.ws, urbanContextAt);
      const ws = profile ? 16 + profile : 0;
      let pt = p0;
      const tall = fl >= 5;
      const W = tall ? idxT : idxS;
      let q = tall ? qt : qs;
      for (let k = r0; k < r1; k++) {
        const m = rl[k];
        for (let e = 0; e < m; e++) {
          const a = (pt + e) * 2, c = (pt + ((e + 1) % m)) * 2;
          const ax = abs[a], az = abs[a + 1], bx = abs[c], bz = abs[c + 1];
          const dx = bx - ax, dz = bz - az; const L = Math.hypot(dx, dz) || 1;
          const nx = Math.round((-dz / L) * 127), nz = Math.round((dx / L) * 127);
          const vb = v;
          const span = Math.min(255, Math.max(1,Math.round(L * .2))); // half metres, using existing vertex bytes
          V(ax, 0, az, nx, 0, nz, wc, ws, fl, 0, span); V(bx, 0, bz, nx, 0, nz, wc, ws, fl, span, span);
          V(bx, H, bz, nx, 0, nz, wc, ws, fl, span, span); V(ax, H, az, nx, 0, nz, wc, ws, fl, 0, span);
          W[q++] = vb; W[q++] = vb + 1; W[q++] = vb + 2; W[q++] = vb; W[q++] = vb + 2; W[q++] = vb + 3;
        }
        pt += m;
      }
      if (tall) qt = q; else qs = q;
      const holes = [];
      let acc = 0;
      for (let k = r0; k < r1; k++) { if (k > r0) holes.push(acc); acc += rl[k]; }
      const fv = flat.subarray(0, np * 2);
      for (let t = 0; t < np * 2; t++) fv[t] = abs[p0 * 2 + t];
      const tri = earcut(fv, holes.length ? holes : null, 2);
      const vb = v;
      const rcol = [pal.r[0] * jit, pal.r[1] * jit, pal.r[2] * jit];
      for (let t = 0; t < np; t++) V(abs[(p0 + t) * 2], H, abs[(p0 + t) * 2 + 1], 0, 127, 0, rcol, 0, fl, 0, 0);
      for (let t = 0; t < tri.length; t += 3) {
        const A = tri[t], B = tri[t + 1], C = tri[t + 2];
        const cr = (fv[B * 2] - fv[A * 2]) * (fv[C * 2 + 1] - fv[A * 2 + 1]) - (fv[B * 2 + 1] - fv[A * 2 + 1]) * (fv[C * 2] - fv[A * 2]);
        if (cr > 0) { idxR[qr++] = vb + A; idxR[qr++] = vb + C; idxR[qr++] = vb + B; }
        else { idxR[qr++] = vb + A; idxR[qr++] = vb + B; idxR[qr++] = vb + C; }
      }
      if (canvasCtx) drawFootprint(canvasCtx, abs, r0, r1, rl, p0, ox, oz);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos.subarray(0, v * 3), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor.subarray(0, v * 3), 3, true));
    g.setAttribute('color', new THREE.BufferAttribute(col.subarray(0, v * 3), 3, true));
    g.setAttribute('aInfo', new THREE.BufferAttribute(info.subarray(0, v * 4), 4));
    const idx = new Uint16Array(qr + qt + qs);
    idx.set(idxR.subarray(0, qr), 0); idx.set(idxT.subarray(0, qt), qr); idx.set(idxS.subarray(0, qs), qr + qt);
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeBoundingSphere();
    const mesh = new THREE.Mesh(g, bldMat);
    mesh.userData.far = qr + qt; mesh.userData.all = qr + qt + qs;
    STATS.v += v; STATS.t += (qr + qt + qs) / 3;
    mesh.scale.setScalar(0.1);
    mesh.position.set(ox, 0, oz);
    mesh.castShadow = true; mesh.receiveShadow = true;
    mesh.renderOrder = 10;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    out.push(mesh);
    i = j;
  }
}

// ---------------------------------------------------------------- map canvas (radar + big map)
const MS = 16; // metres per map pixel
let mapCanvas, mapCtx, MB;
function mapXY(x, z) { return [(x - MB.minX) / MS, (z - MB.minZ) / MS]; }
// the big map, opened zoomed in, needs a sharper copy: everything drawn on the map is drawn on both at once (the copy at
// 8 m a pixel, 10.7 on phones), the 16 m one stays for the radar
const MAP_HI = LITE ? 1 : 2;
let mapHi = null;
function initMapCanvas() {
  MB = META.bounds;
  mapCanvas = document.createElement('canvas');
  mapCanvas.width = Math.ceil((MB.maxX - MB.minX) / MS); mapCanvas.height = Math.ceil((MB.maxZ - MB.minZ) / MS);
  const lo = mapCanvas.getContext('2d');
  mapHi = MAP_HI > 1 ? document.createElement('canvas') : null;
  if (mapHi) { mapHi.width = Math.ceil(mapCanvas.width * MAP_HI); mapHi.height = Math.ceil(mapCanvas.height * MAP_HI); }
  const hc = mapHi && mapHi.getContext('2d');
  if (!hc) { mapHi = null; mapCtx = lo; }
  else {
    hc.setTransform(MAP_HI, 0, 0, MAP_HI, 0, 0);
    const fn = {};
    mapCtx = new Proxy(lo, {
      get(t, k) { const v = t[k]; if (typeof v !== 'function') return v; return fn[k] || (fn[k] = function (...a) { while (a.length && a[a.length - 1] === undefined) a.pop(); hc[k](...a); return lo[k](...a); }); },
      set(t, k, v) { t[k] = v; hc[k] = v; return true; },
    });
  }
  mapCtx.fillStyle = '#353a42'; mapCtx.fillRect(0, 0, mapCanvas.width, mapCanvas.height);
}
function drawFootprint(ctx, abs, r0, r1, rl, p0, ox, oz) {
  ctx.beginPath();
  let pt = p0;
  for (let k = r0; k < r1; k++) {
    for (let e = 0; e < rl[k]; e++) {
      const x = (ox + abs[(pt + e) * 2] * 0.1 - MB.minX) / MS, z = (oz + abs[(pt + e) * 2 + 1] * 0.1 - MB.minZ) / MS;
      if (e === 0) ctx.moveTo(x, z); else ctx.lineTo(x, z);
    }
    ctx.closePath(); pt += rl[k];
  }
  ctx.fill();
}

// ---------------------------------------------------------------- ground builders
function triMeshes(V, I, mat, order) {
  const pos = new Float32Array(V.length);
  for (let i = 0; i < V.length; i++) pos[i] = V[i] * 0.5;
  return flatTiles(pos, {}, I, [[mat, order]]);
}
function triMesh(V, I, mat, order) {
  const pos = new Float32Array(V.length);
  for (let i = 0; i < V.length; i++) pos[i] = V[i] * 0.5;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 2));
  g.setIndex(new THREE.BufferAttribute(I, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
  const m = new THREE.Mesh(g, mat); m.renderOrder = order; m.receiveShadow = true; m.frustumCulled = false;
  return m;
}

function buildGround() {
  const r = new Reader(BUF.ground);
  const out = [];
  // land
  const S = 70000;
  const land = triMesh(new Float32Array([-S, -S, S, -S, S, S, -S, S].map((v) => v * 2)), new Uint32Array([0, 2, 1, 0, 3, 2]), LAND, 0);
  out.push(land);
  for (const [mat, order, color] of [[WATER, 2, '#2c5f87'], [PARK, 1, '#3f5a3a']]) {
    const nv = r.u32(), ni = r.u32();
    const V = r.arr(Int16Array, nv * 2); const I = r.arr(Uint32Array, ni);
    if (mat === WATER) WATER_GEO = { V, I }; else PARK_GEO = { V, I };   // the parkland is kept for the Flower Park
    out.push(...triMeshes(V, I, mat, order));
    // map canvas
    mapCtx.fillStyle = color; mapCtx.beginPath();
    for (let t = 0; t < ni; t += 3) {
      for (let k = 0; k < 3; k++) { const [x, z] = mapXY(V[I[t + k] * 2] * 0.5, V[I[t + k] * 2 + 1] * 0.5); k ? mapCtx.lineTo(x, z) : mapCtx.moveTo(x, z); }
      mapCtx.closePath();
    }
    mapCtx.fill();
  }
  // rail
  const nl = r.u32(), np = r.u32();
  const lens = r.arr(Uint16Array, nl); const xy = r.arr(Int16Array, np * 2);
  const RW = 2.2;
  let nv = 0, ni = 0; for (let k = 0; k < nl; k++) { nv += lens[k] * 2; ni += (lens[k] - 1) * 6; }
  const pos = new Float32Array(nv * 2), aR = new Float32Array(nv * 2), idx = new Uint32Array(ni);
  let v = 0, q = 0, p = 0;
  mapCtx.strokeStyle = '#7d8189'; mapCtx.lineWidth = 1.2; mapCtx.setLineDash([3, 2]);
  for (let k = 0; k < nl; k++) {
    const n = lens[k]; let s = 0;
    mapCtx.beginPath();
    for (let j = 0; j < n; j++) {
      const x = xy[(p + j) * 2] * 0.5, z = xy[(p + j) * 2 + 1] * 0.5;
      const [mx, mz] = mapXY(x, z); j ? mapCtx.lineTo(mx, mz) : mapCtx.moveTo(mx, mz);
      const [nx, nz, ml] = miter(xy, p, n, j, 0.5);
      if (j > 0) s += Math.hypot(x - xy[(p + j - 1) * 2] * 0.5, z - xy[(p + j - 1) * 2 + 1] * 0.5);
      pos[v * 2] = x + nx * RW * ml; pos[v * 2 + 1] = z + nz * RW * ml; aR[v * 2] = RW; aR[v * 2 + 1] = s; v++;
      pos[v * 2] = x - nx * RW * ml; pos[v * 2 + 1] = z - nz * RW * ml; aR[v * 2] = -RW; aR[v * 2 + 1] = s; v++;
      if (j > 0) { const b = v - 4; idx[q++] = b; idx[q++] = b + 1; idx[q++] = b + 2; idx[q++] = b + 1; idx[q++] = b + 3; idx[q++] = b + 2; }
    }
    mapCtx.stroke();
    p += n;
  }
  mapCtx.setLineDash([]);
  for (const [mat, order, color] of [[FIELD, 1.4, '#4f8a3a'], [PITCH, 1.6, '#b49a6c']]) {
    if (r.p >= BUF.ground.byteLength) break;
    const fv = r.u32(), fi = r.u32(); if (!fv) continue;
    const V = r.arr(Int16Array, fv * 2); const I = r.arr(Uint32Array, fi);
    protectedGround.push({V,I});
    out.push(...triMeshes(V, I, mat, order));
    mapCtx.fillStyle = color; mapCtx.beginPath();
    for (let t = 0; t < fi; t += 3) { for (let k = 0; k < 3; k++) { const [x, z] = mapXY(V[I[t + k] * 2] * 0.5, V[I[t + k] * 2 + 1] * 0.5); k ? mapCtx.lineTo(x, z) : mapCtx.moveTo(x, z); } mapCtx.closePath(); }
    mapCtx.fill();
  }
  out.push(...flatTiles(pos, { aR: new THREE.BufferAttribute(aR, 2) }, idx, [[RAIL, 3]]));
  for (const m of out) group.ground.add(m);
}

// returns unit normal (left) and miter length factor at point j of a polyline stored in xy (int16, scale sc)
function miter(xy, p, n, j, sc) {
  const X = (k) => xy[(p + k) * 2] * sc, Z = (k) => xy[(p + k) * 2 + 1] * sc;
  let dx0, dz0, dx1, dz1;
  if (j > 0) { dx0 = X(j) - X(j - 1); dz0 = Z(j) - Z(j - 1); const l = Math.hypot(dx0, dz0) || 1; dx0 /= l; dz0 /= l; }
  if (j < n - 1) { dx1 = X(j + 1) - X(j); dz1 = Z(j + 1) - Z(j); const l = Math.hypot(dx1, dz1) || 1; dx1 /= l; dz1 /= l; }
  if (j === 0) { dx0 = dx1; dz0 = dz1; }
  if (j === n - 1) { dx1 = dx0; dz1 = dz0; }
  let mx = -(dz0 + dz1), mz = dx0 + dx1; const ml = Math.hypot(mx, mz);
  if (ml < 1e-3) return [-dz1, dx1, 1];
  mx /= ml; mz /= ml;
  const dot = mx * -dz1 + mz * dx1;
  return [mx, mz, Math.min(1 / Math.max(dot, 0.25), 3)];
}

// ---------------------------------------------------------------- elevated roads: flyovers & river bridges
const SEE_THROUGH = '';   // (hover see-through on flyovers removed)
const DECK = hook(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: .9 }), {
  fRoughness: roughSurface, fNormal: cityRelief,
  vHead: 'attribute vec4 aR; attribute float aId; varying vec4 vR; varying float vId;', vBody: 'vR = aR; vId = aId;',
  fHead: SURFACE_GLSL + ROAD_GLSL + 'varying vec4 vR; varying float vId; uniform vec3 uAsph[10];', uniforms: { ...cityUniforms, uAsph: { value: ASPH } },
  fColor: SEE_THROUGH + `
    float a = abs(vR.x); float s = vR.y; float hw = vR.z; float cls = vR.w;
    ${cityPlane}
    vec4 citySample = citySurface(vWPos.xz, a > hw ? 2. : 0., 1.65);
    vec3 c;
    if (a > hw) {
      c = citySidewalk(vR.x, s, hw, vWPos.xz, citySample);
    } else {
      c = cityAsphalt(pow(${asphaltColor('int(cls + .5)')}, vec3(1./2.2)), vWPos.xz, vR.x, s, hw, cls, citySample);
      float expansion = 1.0 - cityEdge(.035, max(.002,fwidth(s)), abs(mod(s + 7., 29.)-14.5));
      c *= 1.0 - .25 * expansion * (1.0-smoothstep(.15,.6,fwidth(s)));
      float px = fwidth(s); float det = 1.0 - smoothstep(0.18, 0.55, px); float aw = fwidth(a) + 0.02;
      if (cls > 2.5 && cls != 4.0) c = mix(c, vec3(0.94,0.92,0.85), (1.0 - smoothstep(0.08, 0.08+aw, a)) * step(fract(s/9.0), 0.45) * det * 0.9);
      c = mix(c, vec3(0.93), (1.0 - smoothstep(0.07, 0.07+aw, abs(a - (hw - 0.45)))) * det * 0.85);
    }
    if (isOrthographic) c = mix(c, vec3(.77,.77,.75), smoothstep(2.,9.,length(fwidth(vWPos.xz)))*.56);
    diffuseColor.rgb = pow(c, vec3(2.2));`,
  fEmissive: `
    float da = mod(s + 16.0*step(0.0, vR.x), 32.0) - 16.0; float dx = hw - a;
    xEm += vec3(1.0, 0.58, 0.22) * (0.035 + 0.5*exp(-(da*da + dx*dx) / 72.0)) * uNight * step(a, hw);`,
});
const CONCRETE = hook(new THREE.MeshLambertMaterial({ color: '#cdc8bd', side: THREE.DoubleSide }), {
  fColor: 'diffuseColor.rgb *= 0.9 + 0.12*vnoise(mod(vWPos.xz*0.7 + vWPos.y*0.3, 1024.0));',
});
const DECKWALL = hook(new THREE.MeshLambertMaterial({ color: '#cfcac0', side: THREE.DoubleSide }), {
  vHead: 'attribute float aId; varying float vId;', vBody: 'vId = aId;', fHead: 'varying float vId;',
  fColor: SEE_THROUGH + 'diffuseColor.rgb *= 0.9 + 0.12*vnoise(mod(vWPos.xz*0.7 + vWPos.y*0.3, 1024.0));',
});
const KITE = hook(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }), {
  fColor: 'xEm = diffuseColor.rgb * 0.9 * uNight;',
});

class Geo {
  constructor(extra, withId) { this.p = []; this.n = []; this.i = []; this.x = extra ? [] : null; this.c = []; this.ids = withId ? [] : null; this.cur = 0; }
  v(x, y, z, nx, ny, nz, e, col) { this.p.push(x, y, z); this.n.push(nx, ny, nz); if (this.x) this.x.push(...e); if (col) this.c.push(...col); if (this.ids) this.ids.push(this.cur); return this.p.length / 3 - 1; }
  q(a, b, c, d) { this.i.push(a, b, c, a, c, d); }
  quad(p0, p1, p2, p3, n, col) {
    const ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2], bx = p2[0] - p0[0], by = p2[1] - p0[1], bz = p2[2] - p0[2];
    if ((ay * bz - az * by) * n[0] + (az * bx - ax * bz) * n[1] + (ax * by - ay * bx) * n[2] < 0) { const t = p1; p1 = p3; p3 = t; }
    const a = this.v(...p0, ...n, null, col), b = this.v(...p1, ...n, null, col), c = this.v(...p2, ...n, null, col), d = this.v(...p3, ...n, null, col); this.q(a, b, c, d); }
  box(cx, cz, ux, uz, ha, hc, y0, y1) { // vertical box: along (ux,uz) half ha, across half hc
    const vx = -uz, vz = ux, P = (sa, sc, y) => [cx + ux * ha * sa + vx * hc * sc, y, cz + uz * ha * sa + vz * hc * sc];
    this.quad(P(-1, -1, y0), P(1, -1, y0), P(1, -1, y1), P(-1, -1, y1), [-vx, 0, -vz]);
    this.quad(P(1, 1, y0), P(-1, 1, y0), P(-1, 1, y1), P(1, 1, y1), [vx, 0, vz]);
    this.quad(P(1, -1, y0), P(1, 1, y0), P(1, 1, y1), P(1, -1, y1), [ux, 0, uz]);
    this.quad(P(-1, 1, y0), P(-1, -1, y0), P(-1, -1, y1), P(-1, 1, y1), [-ux, 0, -uz]);
    this.quad(P(-1, -1, y1), P(1, -1, y1), P(1, 1, y1), P(-1, 1, y1), [0, 1, 0]);
  }
  mesh(mat, opts = {}) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    if (this.x) g.setAttribute('aR', new THREE.Float32BufferAttribute(this.x, 4));
    if (this.c.length) g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    if (this.ids) g.setAttribute('aId', new THREE.Float32BufferAttribute(this.ids, 1));
    g.setIndex(this.p.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(this.i, 1) : new THREE.Uint16BufferAttribute(this.i, 1));
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, mat); m.castShadow = true; m.receiveShadow = true; m.renderOrder = 10;
    return m;
  }
}

// ---------------------------------------------------------------- tiles: split big ground meshes so off-screen parts are culled
const TILE = 1500;
function tileSplit(attrs, index, X, Z, yr, make) {
  const B = new Map();
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t], b = index[t + 1], c = index[t + 2];
    const cx = (X(a) + X(b) + X(c)) / 3, cz = (Z(a) + Z(b) + Z(c)) / 3;
    const k = (Math.floor(cx / TILE) + 2048) * 4096 + (Math.floor(cz / TILE) + 2048);
    let e = B.get(k);
    if (!e) B.set(k, (e = { i: [], x0: 1e9, x1: -1e9, z0: 1e9, z1: -1e9, mx: 0 }));
    e.i.push(a, b, c);
    for (const q of [a, b, c]) { const x = X(q), z = Z(q); if (x < e.x0) e.x0 = x; if (x > e.x1) e.x1 = x; if (z < e.z0) e.z0 = z; if (z > e.z1) e.z1 = z; if (q > e.mx) e.mx = q; }
  }
  const outM = [];
  for (const e of B.values()) {
    const g = new THREE.BufferGeometry();
    for (const [n, a] of Object.entries(attrs)) g.setAttribute(n, a);
    g.setIndex(new THREE.BufferAttribute(e.mx > 65535 ? new Uint32Array(e.i) : new Uint16Array(e.i), 1));
    const cx = (e.x0 + e.x1) / 2, cz = (e.z0 + e.z1) / 2;
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(cx, (yr[0] + yr[1]) / 2, cz), Math.hypot(e.x1 - e.x0, e.z1 - e.z0, yr[1] - yr[0]) / 2 + 1);
    g.boundingBox = new THREE.Box3(new THREE.Vector3(e.x0, yr[0], e.z0), new THREE.Vector3(e.x1, yr[1], e.z1));
    outM.push(...make(g));
  }
  return outM;
}
// flat ground layer (vec2 positions) split into culled tiles
function flatTiles(pos2, extra, index, mats) {
  const attrs = { position: new THREE.BufferAttribute(pos2, 2), ...extra };
  return tileSplit(attrs, index, (i) => pos2[i * 2], (i) => pos2[i * 2 + 1], [0, 0], (g) => mats.map(([mat, ord]) => {
    const m = new THREE.Mesh(g, mat); m.renderOrder = ord; m.receiveShadow = true; m.matrixAutoUpdate = false; return m;
  }));
}

// ---------------------------------------------------------------- walled city: pol gates and chabutros
const POLX = hook(new THREE.MeshLambertMaterial({ vertexColors: true }), {
  fColor: 'diffuseColor.rgb *= 0.9 + 0.12*vnoise(mod(vWPos.xz*3.0 + vWPos.y*2.0, 1024.0));',
});
function cbox(G, cx, cz, ux, uz, ha, hc, y0, y1, col, top = true) {
  const vx = -uz, vz = ux, P = (sa, sc, y) => [cx + ux * ha * sa + vx * hc * sc, y, cz + uz * ha * sa + vz * hc * sc];
  G.quad(P(-1, -1, y0), P(1, -1, y0), P(1, -1, y1), P(-1, -1, y1), [-vx, 0, -vz], col);
  G.quad(P(1, 1, y0), P(-1, 1, y0), P(-1, 1, y1), P(1, 1, y1), [vx, 0, vz], col);
  G.quad(P(1, -1, y0), P(1, 1, y0), P(1, 1, y1), P(1, -1, y1), [ux, 0, uz], col);
  G.quad(P(-1, 1, y0), P(-1, -1, y0), P(-1, -1, y1), P(-1, 1, y1), [-ux, 0, -uz], col);
  if (top) G.quad(P(-1, -1, y1), P(1, -1, y1), P(1, 1, y1), P(-1, 1, y1), [0, 1, 0], col);
}
function pyramid(G, cx, cz, ux, uz, h, y0, y1, col) {
  const vx = -uz, vz = ux, A = [cx, y1, cz];
  const P = (sa, sc) => [cx + (ux * sa + vx * sc) * h, y0, cz + (uz * sa + vz * sc) * h];
  const c = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  for (let k = 0; k < 4; k++) {
    const p = P(...c[k]), q = P(...c[(k + 1) % 4]);
    const mx = (p[0] + q[0]) / 2 - cx, mz = (p[2] + q[2]) / 2 - cz, ml = Math.hypot(mx, mz) || 1, s = h / (y1 - y0);
    const n = [mx / ml, s, mz / ml]; const nl = Math.hypot(...n);
    G.quad(p, q, A, A, n.map((x) => x / nl), col);
  }
}
const C255 = (r, g, b) => [srgbToLin(r), srgbToLin(g), srgbToLin(b)];
function buildPolExtras() {
  const G = new Geo(false);
  const lime = C255(236, 229, 212), teak = C255(96, 62, 36), dark = C255(40, 30, 24), tile = C255(165, 82, 47);
  const pastel = [C255(233, 217, 166), C255(184, 207, 227), C255(207, 224, 207), C255(235, 195, 174), C255(241, 232, 214)];
  for (const [x, z, ux, uz, w] of META.gates || []) {
    const vx = -uz, vz = ux, k = Math.abs(Math.round(x * 7 + z * 13)) % pastel.length, col = pastel[k];
    const half = w + 0.9;
    for (const sg of [1, -1]) cbox(G, x + vx * (w + 0.45) * sg, z + vz * (w + 0.45) * sg, ux, uz, 1.6, 0.45, 0, 3.6, lime, false);
    cbox(G, x, z, ux, uz, 1.7, half, 3.6, 6.6, col);                       // guard room over the gateway (chowki)
    cbox(G, x, z, ux, uz, 1.75, half + 0.05, 3.35, 3.6, teak);              // carved wooden lintel beam
    G.quad([x - vx * w + ux * 1.6, 3.35, z - vz * w + uz * 1.6], [x + vx * w + ux * 1.6, 3.35, z + vz * w + uz * 1.6],
      [x + vx * w - ux * 1.6, 3.35, z + vz * w - uz * 1.6], [x - vx * w - ux * 1.6, 3.35, z - vz * w - uz * 1.6], [0, -1, 0], dark);
    for (const sg of [1, -1]) for (const o of [-0.45, 0.45]) {   // little windows of the guard room, both street faces
      const cx = x + ux * 1.72 * sg + vx * o * half, cz = z + uz * 1.72 * sg + vz * o * half, hw = 0.38;
      G.quad([cx - vx * hw, 4.4, cz - vz * hw], [cx + vx * hw, 4.4, cz + vz * hw], [cx + vx * hw, 5.6, cz + vz * hw], [cx - vx * hw, 5.6, cz - vz * hw], [ux * sg, 0, uz * sg], teak);
    }
    // tiled gable roof, ridge across the lane
    const RO = 0.35, ER = 6.6, RR = 7.7;
    for (const sg of [1, -1]) {
      const e0 = [x + ux * (1.7 + RO) * sg - vx * (half + RO), ER - 0.15, z + uz * (1.7 + RO) * sg - vz * (half + RO)];
      const e1 = [x + ux * (1.7 + RO) * sg + vx * (half + RO), ER - 0.15, z + uz * (1.7 + RO) * sg + vz * (half + RO)];
      const r1 = [x + vx * (half + RO), RR, z + vz * (half + RO)], r0 = [x - vx * (half + RO), RR, z - vz * (half + RO)];
      const s = (RR - ER) / 1.7, nl = Math.hypot(s, 1);
      G.quad(e0, e1, r1, r0, [ux * sg * s / nl, 1 / nl, uz * sg * s / nl], tile);
    }
    for (const sg of [1, -1]) {   // gable triangles
      const a = [x + vx * half * sg + ux * 1.7, 6.6, z + vz * half * sg + uz * 1.7], b = [x + vx * half * sg - ux * 1.7, 6.6, z + vz * half * sg - uz * 1.7], t = [x + vx * half * sg, 7.6, z + vz * half * sg];
      G.quad(a, b, t, t, [vx * sg, 0, vz * sg], col);
    }
  }
  const birds = [C255(86, 168, 92), C255(92, 150, 205), C255(238, 236, 226), C255(232, 190, 82), C255(222, 132, 150), C255(70, 160, 160)];
  for (const [x, z] of META.chabutros || []) {
    const k = Math.abs(Math.round(x * 3 + z * 5)), col = birds[k % birds.length], trim = birds[(k + 3) % birds.length];
    const a = (k % 90) * Math.PI / 180, ux = Math.cos(a), uz = Math.sin(a);
    cbox(G, x, z, ux, uz, 1.1, 1.1, 0, 0.5, C255(205, 196, 178));             // stone plinth
    cbox(G, x, z, ux, uz, 0.75, 0.75, 0.5, 0.85, C255(190, 180, 160));
    cbox(G, x, z, ux, uz, 0.2, 0.2, 0.85, 4.4, col, false);                    // pillar
    cbox(G, x, z, ux, uz, 0.32, 0.32, 3.9, 4.4, trim, false);
    cbox(G, x, z, ux, uz, 1.05, 1.05, 4.4, 4.6, trim);                         // feeding platform
    for (const [sa, sc] of [[-0.85, -0.85], [0.85, -0.85], [0.85, 0.85], [-0.85, 0.85]])
      cbox(G, x + (ux * sa - uz * sc), z + (uz * sa + ux * sc), ux, uz, 0.07, 0.07, 4.6, 5.6, col, false);
    cbox(G, x, z, ux, uz, 0.55, 0.55, 4.6, 5.5, col);                          // the little bird house
    cbox(G, x, z, ux, uz, 1.15, 1.15, 5.6, 5.75, trim);
    pyramid(G, x, z, ux, uz, 1.15, 5.75, 6.7, col);                            // canopy
    cbox(G, x, z, ux, uz, 0.07, 0.07, 6.7, 7.1, trim);                         // finial
  }
  if (!G.p.length) return;
  const m = G.mesh(POLX); m.renderOrder = 10; group.ground.add(m); POLMESH = m;
}
let POLMESH = null;

// ---------------------------------------------------------------- SVPI airport: runway 05/23, taxiways, apron, parked aircraft
const AIRFIELD = (() => {
  const m = new THREE.MeshLambertMaterial({ color: 0xffffff });
  m.depthWrite = false; m.depthTest = false; m.side = THREE.DoubleSide;
  return hook(m, {
    flatGround: true,
    vHead: 'attribute vec4 aR; varying vec4 vR;', vBody: 'vR = aR;',
    fHead: `varying vec4 vR;
    float seg7(int d, vec2 q) {
      if (q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) return 0.0;
      float t = 0.19;
      float A = step(1.0 - t, q.y), D = step(q.y, t), Gm = step(abs(q.y - 0.5), t * 0.5);
      float Lf = step(q.x, t), Rt = step(1.0 - t, q.x), up = step(0.5, q.y), lo = 1.0 - up;
      float a = A, b = Rt * up, c = Rt * lo, dd = D, e = Lf * lo, f = Lf * up, g = Gm;
      if (d == 0) return max(max(max(a, b), max(c, dd)), max(e, f));
      if (d == 2) return max(max(max(a, b), max(g, e)), dd);
      if (d == 3) return max(max(max(a, b), max(g, c)), dd);
      if (d == 5) return max(max(max(a, f), max(g, c)), dd);
      return 0.0;
    }`,
    fColor: `
    float a = vR.x, s = vR.y; int ty = int(vR.z + 0.5); float P = vR.w;
    vec2 p = vWPos.xz;
    float pxs = length(fwidth(p)); float det = 1.0 - smoothstep(2.5, 6.0, pxs);
    float lw = max(0.0, pxs * 0.35 - 0.3);   // thin lines widen a little when zoomed out instead of vanishing
    float aa = abs(a);
    vec3 c; float white = 0.0, yel = 0.0;
    if (ty == 0) {
      float hw = 22.5; float se = min(s, P - s);
      float conc = clamp(step(s, 330.0) + step(P - 330.0, s), 0.0, 1.0);
      c = mix(vec3(0.29, 0.29, 0.30), vec3(0.60, 0.59, 0.56), conc) * (0.93 + 0.1*vnoise(mod(p*0.5, 1024.0)));
      float tdz = smoothstep(260.0, 420.0, se) * (1.0 - smoothstep(650.0, 1000.0, se));
      c *= 1.0 - 0.45*tdz*(1.0 - smoothstep(2.0, 7.5, abs(aa - 4.5)))*vnoise(mod(vec2(s*0.04, a*1.5), 1024.0));
      if (aa > hw) c = vec3(0.50, 0.48, 0.44) * (0.9 + 0.1*vnoise(mod(p*0.7, 1024.0)));
      if (s < 0.0 || s > P) {
        float sd = s < 0.0 ? -s : s - P;
        c = vec3(0.33, 0.33, 0.33);
        yel += step(fract((sd + aa * 0.7) / 14.0), 0.22) * step(aa, hw);
      } else {
        white += step(6.0, se) * step(se, 36.0) * step(1.5, aa) * step(aa, hw - 2.0) * step(fract((aa - 1.5) / 3.6), 0.5);
        white += step(aa, 0.45 + lw) * step(80.0, se) * step(fract(s / 50.0), 0.6);
        white += step(abs(aa - (hw - 0.6)), 0.45 + lw);
        white += step(abs(se - 422.0), 22.5) * step(abs(aa - 10.5), 3.0);
        for (int k = 0; k < 5; k++) {
          float st = k == 0 ? 150.0 : k == 1 ? 300.0 : k == 2 ? 600.0 : k == 3 ? 750.0 : 900.0;
          float nb = k < 2 ? 3.0 : k < 4 ? 2.0 : 1.0;
          white += step(abs(se - st - 11.25), 11.25) * step(3.0, aa) * step(aa, 3.0 + nb * 2.4) * step(fract((aa - 3.0) / 2.4), 0.62);
        }
        // runway designators: "05" read by aircraft landing towards 23, "23" by those landing towards 05
        float dy0 = (s - 46.0) / 9.0, dy1 = ((P - s) - 46.0) / 9.0;
        white += seg7(0, vec2((3.9 - a) / 3.0, dy0)) + seg7(5, vec2((-0.9 - a) / 3.0, dy0));
        white += seg7(2, vec2((a + 3.9) / 3.0, dy1)) + seg7(3, vec2((a - 0.9) / 3.0, dy1));
      }
    } else if (ty == 1) {
      c = vec3(0.33, 0.33, 0.34) * (0.92 + 0.1*vnoise(mod(p*0.6, 1024.0)) + 0.04*vnoise(mod(p*4.0, 1024.0)));
    } else if (ty == 3) {
      c = vec3(0.47, 0.46, 0.43) * (0.9 + 0.1*vnoise(mod(p*0.7, 1024.0)));
    } else if (ty >= 4) {
      float on = step(aa, P + lw);
      if (ty == 5) on *= step(fract(s / 2.0), 0.5);
      if (on < 0.5) discard;
      c = vec3(0.90, 0.72, 0.16);
      c = mix(vec3(0.33, 0.33, 0.34), c, clamp(det + 0.35, 0.0, 1.0));
    } else {
      c = vec3(0.62, 0.61, 0.58) * (0.9 + 0.12*vnoise(mod(p*0.25, 1024.0)) + 0.05*vnoise(mod(p*3.0, 1024.0)));
      vec2 j = abs(fract(p / 7.5) - 0.5);
      c *= 1.0 - 0.10 * (1.0 - smoothstep(0.47, 0.49, max(j.x, j.y))) * det;
      c *= 1.0 - 0.18 * smoothstep(0.55, 0.9, fbm(mod(p * 0.05, 512.0)));
    }
    c = mix(c, vec3(0.93), clamp(white, 0.0, 1.0) * det);
    c = mix(c, vec3(0.90, 0.72, 0.16), clamp(yel, 0.0, 1.0) * det);
    diffuseColor.rgb = pow(c, vec3(2.2));`,
    fEmissive: `
    if (ty == 0) {
      float edge = step(abs(aa - 22.0), 0.6) * step(fract(s / 60.0), 0.06);
      float cl = step(aa, 0.4) * step(fract(s / 15.0), 0.12);
      xEm += (vec3(1.0, 0.95, 0.8) * edge + vec3(0.9, 0.95, 1.0) * cl * 0.7) * 2.0 * uNight;
    } else if (ty == 4) {
      xEm += vec3(0.2, 0.9, 0.3) * step(0.12, P) * step(fract(s / 15.0), 0.12) * 1.8 * uNight;
    } else if (ty == 1 || ty == 3) {
      xEm += vec3(0.0);
    } else {
      xEm += vec3(1.0, 0.75, 0.45) * 0.10 * uNight;
    }`,
  });
})();
function buildAirport() {
  const A = META.airport; if (!A) return;
  const P = [], R = [], I = [];
  const addTri = (T, ty) => { const b = P.length / 2; for (let k = 0; k < T.v.length; k += 2) { P.push(T.v[k], T.v[k + 1]); R.push(0, 0, ty, 0); } for (const t of T.i) I.push(b + t); };
  // apron (concrete), then shoulders, then filleted taxiway pavement
  { const fv = A.apron.flat(); const tri = earcut(fv, null, 2); const b = P.length / 2;
    for (const [x, z] of A.apron) { P.push(x, z); R.push(0, 0, 2, 0); } for (const t of tri) I.push(b + t); }
  if (A.shoulder) addTri(A.shoulder, 3);
  if (A.pave) addTri(A.pave, 1);
  const quad = (pts, rs) => { const b = P.length / 2; for (let k = 0; k < 4; k++) { P.push(pts[k][0], pts[k][1]); R.push(...rs[k]); } I.push(b, b + 1, b + 2, b, b + 2, b + 3); };
  {
    const [x0, z0, x1, z1, w] = A.rwy, L = Math.hypot(x1 - x0, z1 - z0), ux = (x1 - x0) / L, uz = (z1 - z0) / L, vx = -uz, vz = ux, O = w / 2 + 7.5, E = 60;
    // across coordinate a is positive on the aircraft's left when landing towards 23
    quad([[x0 - ux * E + vx * O, z0 - uz * E + vz * O], [x1 + ux * E + vx * O, z1 + uz * E + vz * O], [x1 + ux * E - vx * O, z1 + uz * E - vz * O], [x0 - ux * E - vx * O, z0 - uz * E - vz * O]],
      [[-O, -E, 0, L], [-O, L + E, 0, L], [O, L + E, 0, L], [O, -E, 0, L]]);
  }
  // markings: ribbons along each polyline (kind 4 solid yellow, 5 dashed yellow), drawn last
  for (const [kind, w, pts] of A.lines || []) {
    const n = pts.length / 2; if (n < 2) continue;
    const hw = w / 2 + 0.9, b = P.length / 2; let s = 0;
    for (let j = 0; j < n; j++) {
      const x = pts[j * 2], z = pts[j * 2 + 1];
      const j0 = Math.max(0, j - 1), j1 = Math.min(n - 1, j + 1);
      let dx = pts[j1 * 2] - pts[j0 * 2], dz = pts[j1 * 2 + 1] - pts[j0 * 2 + 1]; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
      if (j > 0) s += Math.hypot(x - pts[j * 2 - 2], z - pts[j * 2 - 1]);
      P.push(x - dz * hw, z + dx * hw); R.push(hw, s, kind, w / 2);
      P.push(x + dz * hw, z - dx * hw); R.push(-hw, s, kind, w / 2);
      if (j > 0) { const q = b + (j - 1) * 2; I.push(q, q + 1, q + 2, q + 1, q + 3, q + 2); }
    }
  }
  const pos = new Float32Array(P), aR = new Float32Array(R);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 2)); g.setAttribute('aR', new THREE.BufferAttribute(aR, 4));
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(I), 1));
  let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; for (let k = 0; k < P.length; k += 2) { x0 = Math.min(x0, P[k]); x1 = Math.max(x1, P[k]); z0 = Math.min(z0, P[k + 1]); z1 = Math.max(z1, P[k + 1]); }
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3((x0 + x1) / 2, 0, (z0 + z1) / 2), Math.hypot(x1 - x0, z1 - z0) / 2);
  const m = new THREE.Mesh(g, AIRFIELD); m.renderOrder = 3.6; m.receiveShadow = true; group.ground.add(m);
  buildAircraft(A);
  buildAirportWall(A);
}
// perimeter wall: 3 m rendered wall with pilasters, an anti-climb coil along the top and watch towers at intervals
function buildAirportWall(A) {
  if (!A.wall || !A.wall.length) return;
  const G = new Geo(false);
  const wallC = C255(214, 206, 190), pilC = C255(196, 188, 172), coil = C255(78, 80, 84), armC = C255(110, 112, 116), twrC = C255(226, 222, 212), glass = C255(40, 52, 62);
  const H = 3.0, T = 0.15;
  let acc = 0, tacc = 400;
  for (const pts of A.wall) {
    const n = pts.length / 2;
    for (let j = 0; j < n - 1; j++) {
      const x0 = pts[j * 2], z0 = pts[j * 2 + 1], x1 = pts[j * 2 + 2], z1 = pts[j * 2 + 3];
      const L = Math.hypot(x1 - x0, z1 - z0); if (L < 0.05) continue;
      const ux = (x1 - x0) / L, uz = (z1 - z0) / L, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
      cbox(G, cx, cz, ux, uz, L / 2 + T, T, 0, H, wallC);
      cbox(G, cx, cz, ux, uz, L / 2, 0.06, H, H + 0.55, armC, false);               // mesh panel of the anti-climb topping
      cbox(G, cx, cz, ux, uz, L / 2, 0.24, H + 0.55, H + 0.95, coil);              // concertina coil
      for (let s = (6 - acc % 6) % 6; s < L; s += 6) {                               // pilasters every 6 m
        const px = x0 + ux * s, pz = z0 + uz * s;
        cbox(G, px, pz, ux, uz, 0.22, 0.26, 0, H + 0.12, pilC);
      }
      for (let s = 0; s < L; s += 1) {
        if ((tacc += 1) < 750) continue;
        tacc = 0;
        const px = x0 + ux * s, pz = z0 + uz * s, vx = -uz, vz = ux, ox = px + vx * 3.2, oz = pz + vz * 3.2;   // inside the fence line
        for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) cbox(G, ox + ux * a * 1.1 + vx * b * 1.1, oz + uz * a * 1.1 + vz * b * 1.1, ux, uz, 0.15, 0.15, 0, 6.2, twrC);
        cbox(G, ox, oz, ux, uz, 1.6, 1.6, 6.2, 6.5, twrC);
        cbox(G, ox, oz, ux, uz, 1.5, 1.5, 6.5, 8.0, glass);
        cbox(G, ox, oz, ux, uz, 1.8, 1.8, 8.0, 8.3, twrC);
      }
      acc += L;
    }
  }
  // gates for VIP / service entries: pillars, a striped boom barrier, guard booth inside, barricades outside
  const red = C255(200, 40, 36), wht = C255(238, 238, 236), booth = C255(222, 216, 204), bglass = C255(46, 60, 72);
  for (const [gx, gz, ux, uz] of A.gates || []) {
    const vx = -uz, vz = ux;
    for (const sg of [-1, 1]) { cbox(G, gx + ux * 4.7 * sg, gz + uz * 4.7 * sg, ux, uz, 0.45, 0.45, 0, 3.6, pilC); cbox(G, gx + ux * 4.7 * sg, gz + uz * 4.7 * sg, ux, uz, 0.6, 0.6, 3.6, 3.9, wallC); }
    for (let k = 0; k < 8; k++) cbox(G, gx + ux * (-3.9 + k * 1.0), gz + uz * (-3.9 + k * 1.0), ux, uz, 0.5, 0.06, 1.0, 1.12, k % 2 ? wht : red);   // boom
    cbox(G, gx + ux * 6.6 + vx * 3.2, gz + uz * 6.6 + vz * 3.2, ux, uz, 1.2, 1.2, 0, 2.5, booth);
    cbox(G, gx + ux * 6.6 + vx * 3.2, gz + uz * 6.6 + vz * 3.2, ux, uz, 1.22, 1.22, 1.2, 2.2, bglass, false);
    cbox(G, gx + ux * 6.6 + vx * 3.2, gz + uz * 6.6 + vz * 3.2, ux, uz, 1.5, 1.5, 2.5, 2.7, wallC);
    for (const t of [-3, 0, 3]) for (let k = 0; k < 2; k++) cbox(G, gx + ux * (t + (k - 0.5) * 0.7) - vx * 7, gz + uz * (t + (k - 0.5) * 0.7) - vz * 7, ux, uz, 0.35, 0.15, 0.2, 1.0, k ? wht : red);
  }
  const m = G.mesh(POLX); m.receiveShadow = true; group.ground.add(m);
}
// parked narrow-bodies (and the odd ATR) nose-in on the apron stands
function buildAircraft(A) {
  const G = new Geo(false);
  const white = C255(240, 241, 243), grey = C255(150, 155, 162), glass = C255(30, 36, 44);
  const tails = [C255(16, 36, 110), C255(16, 36, 110), C255(200, 30, 45), C255(240, 110, 40), C255(16, 36, 110), C255(210, 25, 30), C255(120, 30, 120)];
  (A.stands || []).forEach(([cx, cz, fx, fz, atr], k) => {
    const sx = -fz, sz = fx, tail = tails[k % tails.length], S = atr ? 0.62 : 1.0;
    cbox(G, cx, cz, fx, fz, 18.5 * S, 1.95 * S, 1.6 * S, 5.4 * S, white);
    cbox(G, cx + fx * 17.2 * S, cz + fz * 17.2 * S, fx, fz, 1.4 * S, 1.5 * S, 2.2 * S, 4.8 * S, white);
    G.quad([cx + fx * 17.6 * S - sx * 1.0 * S, 4.3 * S, cz + fz * 17.6 * S - sz * 1.0 * S], [cx + fx * 17.6 * S + sx * 1.0 * S, 4.3 * S, cz + fz * 17.6 * S + sz * 1.0 * S],
      [cx + fx * 18.6 * S + sx * 0.9 * S, 4.85 * S, cz + fz * 18.6 * S + sz * 0.9 * S], [cx + fx * 18.6 * S - sx * 0.9 * S, 4.85 * S, cz + fz * 18.6 * S - sz * 0.9 * S], [fx * 0.5, 0.86, fz * 0.5], glass);
    for (const sg of [1, -1]) {
      const r0 = [cx + fx * 3 * S + sx * 2 * S * sg, 2.6 * S, cz + fz * 3 * S + sz * 2 * S * sg], r1 = [cx - fx * 3 * S + sx * 2 * S * sg, 2.6 * S, cz - fz * 3 * S + sz * 2 * S * sg];
      const t1 = [cx - fx * 9 * S + sx * 17 * S * sg, 3.3 * S, cz - fz * 9 * S + sz * 17 * S * sg], t0 = [cx - fx * 6 * S + sx * 17 * S * sg, 3.3 * S, cz - fz * 6 * S + sz * 17 * S * sg];
      G.quad(r0, t0, t1, r1, [0, 1, 0], grey);
      if (!atr) cbox(G, cx + fx * 1.5 + sx * 5.8 * sg, cz + fz * 1.5 + sz * 5.8 * sg, fx, fz, 2.2, 0.95, 0.9, 2.7, grey);
      else cbox(G, cx + fx * 2.5 * S + sx * 4.2 * S * sg, cz + fz * 2.5 * S + sz * 4.2 * S * sg, fx, fz, 1.9, 0.6, 2.4 * S, 3.6 * S, white);
      const h0 = [cx - fx * 15 * S + sx * 1.2 * sg, 5.0 * S, cz - fz * 15 * S + sz * 1.2 * sg], h1 = [cx - fx * 18 * S + sx * 1.2 * sg, 5.0 * S, cz - fz * 18 * S + sz * 1.2 * sg];
      const h2 = [cx - fx * 19 * S + sx * 6.2 * S * sg, 5.2 * S, cz - fz * 19 * S + sz * 6.2 * S * sg], h3 = [cx - fx * 17 * S + sx * 6.2 * S * sg, 5.2 * S, cz - fz * 17 * S + sz * 6.2 * S * sg];
      G.quad(h0, h3, h2, h1, [0, 1, 0], white);
    }
    const b0 = [cx - fx * 12 * S, 5.4 * S, cz - fz * 12 * S], b1 = [cx - fx * 18.5 * S, 5.4 * S, cz - fz * 18.5 * S];
    const tp1 = [cx - fx * 20 * S, 11.5 * S, cz - fz * 20 * S], tp0 = [cx - fx * 16.5 * S, 11.5 * S, cz - fz * 16.5 * S];
    G.quad(b0, b1, tp1, tp0, [sx, 0, sz], tail); G.quad(b1, b0, tp0, tp1, [-sx, 0, -sz], tail);
  });
  if (!G.p.length) return;
  group.ground.add(G.mesh(POLX));
}

// ---------------------------------------------------------------- bespoke landmarks (Patang, ISKCON, Taj Skyline, Ellis Bridge)
// aR.x = surface kind: 0 concrete / render, 1 glass behind white box frames, 2 curtain wall, 3 carved sandstone,
// 4 revolving-restaurant glazing (aR.y = angle), 5 lamp ring, 6 steel, 7 floodlit concrete. aR.z = floor-line origin.
const LMK = hook(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .83 }), {
  uniforms: cityUniforms, fRoughness: roughSurface, fNormal: cityRelief,
  vHead: 'attribute vec4 aR; varying vec4 vK; varying vec3 vWN;', vBody: 'vK = aR; vWN = normalize(mat3(modelMatrix) * normal);',
  fHead: SURFACE_GLSL + 'varying vec4 vK; varying vec3 vWN;',
  fColor: `
  vec3 n = normalize(vWN);
  float wall = 1.0 - step(0.6, abs(n.y));
  vec2 t = normalize(vec2(-n.z, n.x) + 1e-5);
  float u = dot(vWPos.xz, t), v = vWPos.y;
  float px = fwidth(u) + fwidth(v);
  float det = 1.0 - smoothstep(0.15, 0.9, px);
  float k = floor(vK.x + 0.5);
  vec3 cityTangent = wall > .5 ? vec3(t.x,0.,t.y) : vec3(1.,0.,0.);
  vec3 cityBitangent = wall > .5 ? vec3(0.,1.,0.) : vec3(0.,0.,1.);
  float tile = k == 3. ? 3. : (k == 6. || k == 12. ? 10. : (k == 14. ? ${graphics.texture>=2?'14.':'6.'} : (k == 15. ? 5. : 2.)));
  vec4 citySample = citySurface(wall > .5 ? vec2(u,v) : vWPos.xz, tile, k == 14. ? 2.0 : 1.55);
  diffuseColor.rgb *= .78 + .43*citySample.r;
  if (k == 12. && wall > .5) {
    // Condenser grille with a fan behind closely spaced stamped-metal slats.
    float fan = 1.0 - smoothstep(.18,.235,length(vec2(u-vK.y, v-vK.z)));
    float louvre = (1.-smoothstep(.18,.4,px)) * (1.-smoothstep(.19,.33,abs(fract(v*29.)-.5)));
    diffuseColor.rgb *= 1.-fan*(.36+.45*louvre);
  } else if (k == 1.0 && wall > 0.5) {
    float fl = 3.4, y = v - vK.z;
    float fx = fract(u / 9.6), fy = fract(y / (fl * 3.0));
    float fr = max(1.0 - smoothstep(0.0, 0.05 + px * 0.05, min(fx, 1.0 - fx)), 1.0 - smoothstep(0.0, 0.06 + px * 0.03, min(fy, 1.0 - fy)));
    float mul = 1.0 - smoothstep(0.0, 0.08, min(fract(u / 1.6), 1.0 - fract(u / 1.6)));
    float slab = 1.0 - smoothstep(0.0, 0.1, min(fract(y / fl), 1.0 - fract(y / fl)));
    vec2 cell = floor(vec2(u / 1.6, y / fl));
    vec3 glass = vec3(0.17, 0.24, 0.30) * (0.85 + 0.3 * h21(cell)) + vec3(0.10, 0.14, 0.18) * uDay * smoothstep(0.0, 70.0, v);
    vec3 col = mix(glass, vec3(0.30, 0.34, 0.37), max(mul, slab) * 0.7 * det);
    diffuseColor.rgb = mix(col, vec3(0.73, 0.72, 0.68), fr); citySample.g = mix(.27, .78, fr);
    xEm = vec3(1.0, 0.8, 0.55) * 0.6 * step(0.5, h21(cell + 3.1)) * (1.0 - fr) * (1.0 - slab) * uNight;
  } else if (k == 2.0 && wall > 0.5) {
    float fl = 3.6, y = v - vK.z;
    float mul = 1.0 - smoothstep(0.0, 0.06, min(fract(u / 1.5), 1.0 - fract(u / 1.5)));
    float spd = smoothstep(0.80, 0.84, fract(y / fl));
    vec2 cell = floor(vec2(u / 1.5, y / fl));
    vec3 col = mix(vec3(0.14, 0.25, 0.34) * (0.85 + 0.3 * h21(cell)) + vec3(0.10, 0.16, 0.22) * uDay, vec3(0.12, 0.18, 0.24), spd);
    diffuseColor.rgb = mix(col, vec3(0.50, 0.53, 0.55), mul * det); citySample.g = .27;
    xEm = vec3(0.95, 0.9, 0.8) * 0.55 * step(0.45, h21(cell + 1.7)) * (1.0 - spd) * (1.0 - mul) * uNight;
  } else if (k == 3.0) {
    float band = 1.0 - smoothstep(0.0, 0.06, min(fract(v / 0.9), 1.0 - fract(v / 0.9)));
    diffuseColor.rgb *= (1.0 - 0.18 * band * det * wall) * (0.9 + 0.14 * vnoise(mod(vec2(u * 2.0, v * 4.0), 1024.0)));
    xEm = diffuseColor.rgb * vec3(1.0, 0.8, 0.6) * 0.32 * uNight * smoothstep(1.0, 12.0, v);
  } else if (k == 4.0) {
    float m = fract(vK.y / 0.1309);
    float mull = 1.0 - smoothstep(0.0, 0.07, min(m, 1.0 - m));
    diffuseColor.rgb = mix(vec3(.082,.127,.162) + vec3(.07,.10,.12) * uDay, vec3(.60,.61,.57), mull); citySample.g = .23;
    xEm = vec3(1.0, 0.78, 0.5) * 1.3 * uNight * (1.0 - mull);
  } else if (k == 5.0) {
    xEm = vec3(1.0, 0.86, 0.6) * 1.8 * uNight;
  } else if (k == 6.0) {
    diffuseColor.rgb *= 0.85 + 0.2 * vnoise(mod(vWPos.xz * 1.3 + vWPos.y, 1024.0));
    xEm = diffuseColor.rgb * 0.18 * uNight;
  } else {
    diffuseColor.rgb *= 0.9 + 0.12 * vnoise(mod(vWPos.xz * 0.9 + vWPos.y * 0.5, 1024.0));
    if (k == 7.0) xEm = diffuseColor.rgb * vec3(1.0, 0.85, 0.7) * 0.28 * uNight;
  }`,
});
// quad with explicit extra attribute; winding flipped to face n
function lq(G, p0, p1, p2, p3, n, e, col) {
  const ax = p2[0] - p0[0], ay = p2[1] - p0[1], az = p2[2] - p0[2], bx = p3[0] - p1[0], by = p3[1] - p1[1], bz = p3[2] - p1[2];
  const a = G.v(...p0, ...n, e, col), b = G.v(...p1, ...n, e, col), c = G.v(...p2, ...n, e, col), d = G.v(...p3, ...n, e, col);
  if ((ay * bz - az * by) * n[0] + (az * bx - ax * bz) * n[1] + (ax * by - ay * bx) * n[2] < 0) G.q(a, d, c, b); else G.q(a, b, c, d);
}
// surface of revolution around (cx, cz); prof = [[r, y], ...] traced up the outside
function lathe(G, cx, cz, prof, seg, col, kind, ez = 0) {
  for (let j = 0; j < prof.length - 1; j++) {
    const [r0, y0] = prof[j], [r1, y1] = prof[j + 1];
    let nr = y1 - y0, ny = -(r1 - r0); const nl = Math.hypot(nr, ny) || 1; nr /= nl; ny /= nl;
    for (let i = 0; i < seg; i++) {
      const A = (i / seg) * Math.PI * 2, B = ((i + 1) / seg) * Math.PI * 2, cA = Math.cos(A), sA = Math.sin(A), cB = Math.cos(B), sB = Math.sin(B);
      const p00 = [cx + r0 * cA, y0, cz + r0 * sA], p01 = [cx + r0 * cB, y0, cz + r0 * sB], p11 = [cx + r1 * cB, y1, cz + r1 * sB], p10 = [cx + r1 * cA, y1, cz + r1 * sA];
      const a = G.v(...p00, nr * cA, ny, nr * sA, [kind, A, ez, 0], col), b = G.v(...p01, nr * cB, ny, nr * sB, [kind, B, ez, 0], col);
      const c = G.v(...p11, nr * cB, ny, nr * sB, [kind, B, ez, 0], col), d = G.v(...p10, nr * cA, ny, nr * sA, [kind, A, ez, 0], col);
      const ax = p11[0] - p00[0], ay = p11[1] - p00[1], az = p11[2] - p00[2], bx = p10[0] - p01[0], by = p10[1] - p01[1], bz = p10[2] - p01[2];
      const fx = ay * bz - az * by, fy = az * bx - ax * bz, fz = ax * by - ay * bx, mc = (cA + cB) / 2, ms = (sA + sB) / 2;
      if (fx * nr * mc + fy * ny + fz * nr * ms < 0) G.q(a, d, c, b); else G.q(a, b, c, d);
    }
  }
}
// rectangular member from a to b: w across (along sd projected off the axis), h in the remaining direction
function beam(G, a, b, w, h, col, kind, sd = null) {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], L = Math.hypot(dx, dy, dz) || 1, t = [dx / L, dy / L, dz / L];
  let s = sd ? [...sd] : [-t[2], 0, t[0]];
  const st = s[0] * t[0] + s[1] * t[1] + s[2] * t[2]; s = [s[0] - t[0] * st, s[1] - t[1] * st, s[2] - t[2] * st];
  let sl = Math.hypot(...s); if (sl < 1e-4) { s = [1, 0, 0]; sl = 1; } s = s.map((q) => q / sl);
  const up = [t[1] * s[2] - t[2] * s[1], t[2] * s[0] - t[0] * s[2], t[0] * s[1] - t[1] * s[0]];
  const P = (p, i, j) => [p[0] + s[0] * w / 2 * i + up[0] * h / 2 * j, p[1] + s[1] * w / 2 * i + up[1] * h / 2 * j, p[2] + s[2] * w / 2 * i + up[2] * h / 2 * j];
  const e = [kind, 0, 0, 0], ng = (q) => q.map((x) => -x);
  lq(G, P(a, 1, -1), P(b, 1, -1), P(b, 1, 1), P(a, 1, 1), s, e, col);
  lq(G, P(a, -1, -1), P(b, -1, -1), P(b, -1, 1), P(a, -1, 1), ng(s), e, col);
  lq(G, P(a, -1, 1), P(b, -1, 1), P(b, 1, 1), P(a, 1, 1), up, e, col);
  lq(G, P(a, -1, -1), P(b, -1, -1), P(b, 1, -1), P(a, 1, -1), ng(up), e, col);
}
// box in a landmark frame F: a along u (a0..a1), b along v (b0..b1), y0..y1
function fbox(G, F, a0, a1, b0, b1, y0, y1, col, kind, ez = 0, top = true) {
  const p = (a, b, y) => F(a, b, y), e = [kind, 0, ez, 0], U = [F.ux, 0, F.uz], V = [F.vx, 0, F.vz], ng = (q) => q.map((x) => -x);
  lq(G, p(a1, b0, y0), p(a1, b1, y0), p(a1, b1, y1), p(a1, b0, y1), U, e, col);
  lq(G, p(a0, b0, y0), p(a0, b1, y0), p(a0, b1, y1), p(a0, b0, y1), ng(U), e, col);
  lq(G, p(a0, b1, y0), p(a1, b1, y0), p(a1, b1, y1), p(a0, b1, y1), V, e, col);
  lq(G, p(a0, b0, y0), p(a1, b0, y0), p(a1, b0, y1), p(a0, b0, y1), ng(V), e, col);
  if (top) lq(G, p(a0, b0, y1), p(a1, b0, y1), p(a1, b1, y1), p(a0, b1, y1), [0, 1, 0], e, col);
}
function lmFrame(o) {
  const ux = o.ux, uz = o.uz, vx = o.uz, vz = -o.ux;   // v = 90 deg left of u in map terms (north for an east-facing u)
  const F = (a, b, y) => [o.x + ux * a + vx * b, y, o.z + uz * a + vz * b];
  Object.assign(F, { ux, uz, vx, vz });
  return F;
}
// Nagara shikhara: curvilinear spire on a stepped square plan, amalaka and kalash on top
function shikhara(G, F, a, b, y0, R, top, col, gold) {
  const c = F(a, b, 0), N = 14, M = 32, rings = [];
  for (let j = 0; j <= N; j++) {
    const t = j / N, y = y0 + t * (top - 4.2 - y0), r = R * (1 - 0.8 * Math.pow(t, 1.6));
    const ring = [];
    for (let i = 0; i <= M; i++) {
      const th = (i / M) * Math.PI * 2, cq = Math.cos(th), sq = Math.sin(th);
      const sqr = 1 / Math.max(Math.abs(cq), Math.abs(sq));                                    // square plan...
      const off = 1 - 0.07 * (Math.abs(Math.sin(th * 4)) > 0.7 ? 1 : 0);                         // ...with offset projections
      const rr = r * Math.min(sqr, 1.32) * off * (1 - 0.04 * (j % 2));                          // horizontal tiers
      ring.push([c[0] + (F.ux * cq + F.vx * sq) * rr, y, c[2] + (F.uz * cq + F.vz * sq) * rr]);
    }
    rings.push(ring);
  }
  for (let j = 0; j < N; j++) for (let i = 0; i < M; i++) {
    const p00 = rings[j][i], p01 = rings[j][i + 1], p11 = rings[j + 1][i + 1], p10 = rings[j + 1][i];
    const ax = p11[0] - p00[0], ay = p11[1] - p00[1], az = p11[2] - p00[2], bx = p10[0] - p01[0], by = p10[1] - p01[1], bz = p10[2] - p01[2];
    let n = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx]; const nl = Math.hypot(...n) || 1; n = n.map((q) => q / nl);
    const mx = (p00[0] + p01[0]) / 2 - c[0], mz = (p00[2] + p01[2]) / 2 - c[2]; if (n[0] * mx + n[2] * mz < 0) n = n.map((q) => -q);
    lq(G, p00, p01, p11, p10, n, [3, 0, 0, 0], col);
  }
  const ya = top - 4.2;
  lathe(G, c[0], c[2], [[R * 0.2, ya], [R * 0.34, ya + 0.5], [R * 0.36, ya + 1.0], [R * 0.3, ya + 1.5], [R * 0.12, ya + 1.7]], 20, col, 3);   // amalaka
  lathe(G, c[0], c[2], [[R * 0.12, ya + 1.7], [0.75, ya + 2.1], [0.85, ya + 2.7], [0.4, ya + 3.3], [0.22, ya + 3.6], [0.0, top]], 12, gold, 0);   // kalash
}
function buildIskcon(o) {
  const G = new Geo(true), F = lmFrame(o);
  const plinth = C255(214, 176, 148), hall = C255(240, 228, 208), pink = C255(228, 182, 150), trim = C255(205, 150, 120), gold = C255(222, 178, 70), flag = C255(242, 122, 32);
  fbox(G, F, -62, 50, -30, 30, 0, 1.6, plinth, 3);                                                     // stone platform
  for (let k = 0; k < 4; k++) fbox(G, F, 50, 56 - k * 1.5, -12, 12, 0, 1.6 - k * 0.4, plinth, 3);   // front steps
  fbox(G, F, -30, 40, -26, 26, 1.6, 13, hall, 3);                                                      // temple hall
  fbox(G, F, -31, 41, -27, 27, 13, 13.8, trim, 3);                                                     // cornice
  fbox(G, F, 40, 46, -10, 10, 1.6, 11, hall, 3);                                                       // entrance porch
  fbox(G, F, 39.5, 46.5, -10.5, 10.5, 11, 11.7, trim, 3);
  for (const [a, b] of [[-29, -25], [-29, 25], [39, -25], [39, 25]]) {                                 // corner chhatris
    for (const [da, db] of [[-1.2, -1.2], [1.2, -1.2], [1.2, 1.2], [-1.2, 1.2]]) fbox(G, F, a + da - 0.2, a + da + 0.2, b + db - 0.2, b + db + 0.2, 13.8, 16.2, hall, 3);
    const c = F(a, b, 0); lathe(G, c[0], c[2], [[1.9, 16.2], [1.9, 16.6], [1.6, 17.8], [0.9, 18.6], [0.2, 19.1], [0, 19.6]], 10, pink, 3);
  }
  for (const a of [26, 4]) {                                                                           // mandapa domes over the hall
    const c = F(a, 0, 0);
    lathe(G, c[0], c[2], [[7.2, 13.8], [7.2, 15.8], [6.8, 15.8], [6.6, 18.0], [5.6, 20.4], [3.8, 21.9], [1.8, 22.8], [0.5, 23.2], [0.0, 23.4]], 16, pink, 3);
    lathe(G, c[0], c[2], [[0.5, 23.2], [0.6, 23.8], [0.25, 24.6], [0, 25.2]], 8, gold, 0);
  }
  fbox(G, F, -58, -30, -26, 26, 1.6, 16, hall, 3);                                                     // sanctum block under the spires
  fbox(G, F, -59, -29, -27, 27, 16, 16.8, trim, 3);
  for (const [b, R, top] of [[-17, 6.9, 33], [0, 7.6, 37], [17, 6.9, 33]]) {                           // the three 50 ft shikharas
    shikhara(G, F, -44, b, 16.8, R, top, pink, gold);
    for (const [da, db] of [[-5.6, -5.6], [5.6, -5.6], [5.6, 5.6], [-5.6, 5.6]]) shikhara(G, F, -44 + da, b + db * 0.85, 16.8, 2.1, 25.5, pink, gold);   // urushringas
  }
  const fp = F(-44, 0, 0);                                                                             // flag on the central spire
  beam(G, [fp[0], 36.6, fp[2]], [fp[0], 40.5, fp[2]], 0.08, 0.08, C255(90, 80, 70), 0);
  lq(G, [fp[0], 40.4, fp[2]], [fp[0] + F.vx * 2.6, 39.9, fp[2] + F.vz * 2.6], [fp[0] + F.vx * 2.6, 39.9, fp[2] + F.vz * 2.6], [fp[0], 39.0, fp[2]], [F.ux, 0, F.uz], [0, 0, 0, 0], flag);
  lq(G, [fp[0], 40.4, fp[2]], [fp[0] + F.vx * 2.6, 39.9, fp[2] + F.vz * 2.6], [fp[0] + F.vx * 2.6, 39.9, fp[2] + F.vz * 2.6], [fp[0], 39.0, fp[2]], [-F.ux, 0, -F.uz], [0, 0, 0, 0], flag);
  group.ground.add(G.mesh(LMK));
}
// Patang (Hasmukh Patel, 1980-84): slim white shaft with a column of slot windows, a smooth bowl flaring out to the
// 62 ft revolving ring (white soffit band, a thin lower window row, balcony line, the main glazing band, white
// parapet), an open roof terrace with railing, and the core rising ~10 m above it with a red rim and a mast.
function buildPatang(o) {
  const G = new Geo(true), { x, z } = o;
  const white = C255(238, 236, 230), whiteD = C255(214, 212, 206), glass = C255(40, 56, 70), red = C255(178, 52, 40), steel = C255(150, 156, 162), dark = C255(52, 62, 72);
  const RS = 2.7, RR = 9.75;
  lathe(G, x, z, [[4.2, -0.2], [4.2, 1.0], [RS, 1.0]], 32, whiteD, 0);                                   // base
  lathe(G, x, z, [[RS, 1.0], [RS, 54.2]], 40, white, 7);                                                 // shaft
  lathe(G, x, z, [[RS, 54.2], [3.6, 56.2], [5.6, 58.2], [7.8, 59.4], [RR, 60.0]], 48, white, 7);        // bowl underside
  lathe(G, x, z, [[RR - 0.6, 59.75], [RR - 0.6, 59.85]], 64, white, 5);                                 // underside light ring
  lathe(G, x, z, [[RR, 60.0], [RR, 61.0]], 96, white, 0);                                                // soffit band
  lathe(G, x, z, [[RR - 0.05, 61.0], [RR - 0.05, 61.8]], 96, glass, 4);                                 // lower window row
  lathe(G, x, z, [[RR - 0.05, 61.8], [RR + 0.25, 61.8], [RR + 0.25, 62.55], [RR - 0.2, 62.6]], 96, white, 0);   // balcony line
  lathe(G, x, z, [[RR - 0.2, 62.6], [RR - 0.2, 65.8]], 96, glass, 4);                                   // revolving restaurant glazing
  lathe(G, x, z, [[RR - 0.2, 65.8], [RR, 65.9], [RR, 67.2], [RR - 0.3, 67.2], [2.75, 67.2]], 96, white, 0);    // parapet band + terrace
  // The restaurant has a circular ribbon of recessed bays; real mullions and an
  // open roof rail leave gaps against the sky, including in the south street view.
  const at = (angle,r,h)=>[x+r*Math.cos(angle),h,z+r*Math.sin(angle)];
  for(let k=0;k<36;k++){
    const a=k*Math.PI/18,b=(k+1)*Math.PI/18, t=[-Math.sin(a),0,Math.cos(a)];
    beam(G,at(a,RR-.14,62.56),at(a,RR-.14,65.89),.085,.13,steel,6,t);
    beam(G,at(a,RR-.235,67.21),at(a,RR-.235,68.29),.053,.053,steel,6);
    for(const h of [67.66,68.27]) beam(G,at(a,RR-.235,h),at(b,RR-.235,h),.058,.058,dark,6);
    if(k%3===0){
      beam(G,at(a,3.51,55.78),at(a,RR-.37,59.9),.11,.13,whiteD,0,t);
      beam(G,at(a,RR-.51,61.78),at(a,RR+.24,62.10),.105,.19,whiteD,0,t);
    }
  }
  lathe(G,x,z,[[RR-.18,64.88],[RR-.08,64.88],[RR-.08,64.96],[RR-.18,64.96]],72,steel,6);
  lathe(G,x,z,[[RR-.22,59.93],[RR+.025,59.94],[RR+.025,60.09]],96,whiteD,0);
  lathe(G,x,z,[[RR,66.70],[RR+.14,66.73],[RR+.14,66.85],[RR,66.86]],96,whiteD,0);
  lathe(G, x, z, [[2.75, 67.2], [2.75, 77.2]], 40, white, 7);                                            // core above the terrace
  lathe(G, x, z, [[2.8, 77.2], [2.8, 77.65], [0.0, 77.65]], 40, red, 0);                                 // red rim / cap
  beam(G, [x, 77.6, z], [x, 81.0, z], 0.12, 0.12, steel, 0);                                             // mast
  for (const a of [0.35, 0.35 + Math.PI]) {                                                              // slot windows up the shaft and core
    const c = Math.cos(a), sn = Math.sin(a), tg = [-sn, 0, c];
    for (let y = 4; y < 52; y += 3.0) beam(G, [x + c * (RS + 0.02), y, z + sn * (RS + 0.02)], [x + c * (RS + 0.02), y + 1.7, z + sn * (RS + 0.02)], 0.75, 0.06, dark, 0, tg);
    for (let y = 69; y < 76; y += 2.4) beam(G, [x + c * 2.77, y, z + sn * 2.77], [x + c * 2.77, y + 1.4, z + sn * 2.77], 0.35, 0.05, dark, 0, tg);
  }
  for (let k = 0; k < 10; k++) {                                                                         // plant units round the core
    const a = (k / 10) * Math.PI * 2, c = Math.cos(a), sn = Math.sin(a);
    beam(G, [x + c * 3.5, 67.2, z + sn * 3.5], [x + c * 3.5, 68.0, z + sn * 3.5], 1.1, 0.7, whiteD, 0, [-sn, 0, c]);
  }
  // Weather-cap and the narrow band of windows at the top of the lift core.
  lathe(G,x,z,[[2.76,75.57],[2.76,76.71]],48,glass,4);
  lathe(G,x,z,[[2.76,76.71],[2.97,76.82],[2.97,77.02],[2.76,77.02]],48,whiteD,0);
  for(let k=0;k<16;k++){
    const a=k*Math.PI/8; beam(G,at(a,2.79,75.56),at(a,2.79,76.72),.068,.07,steel,6);
  }
  const tower=G.mesh(LMK);tower.name='Patang revolving restaurant';group.ground.add(tower);
  group.ground.add(courtPaving(roadClearance,textureFiltering));
  districtKit().then(kit=>group.ground.add(patangCourt(kit,stallSign,textureFiltering,foodBoardLight)))
    .catch(e=>console.warn('Patang district',e));
}
function buildTaj(o) {
  const G = new Geo(true), F = lmFrame(o);
  const white = C255(236, 234, 228), stone = C255(206, 198, 184);
  fbox(G, F, -58, 58, -23, 48, 0, 15, stone, 2, 0);                                     // podium (banquets, lobby)
  fbox(G, F, -59, 59, -24, 49, 15, 15.6, white, 0);
  for (const [a0, a1, b0, b1] of [[-56.5, -25.5, -19.5, 21.5], [-69.7, 6.3, 27.6, 47.6]]) {   // the two towers
    fbox(G, F, a0, a1, b0, b1, 15.6, 68, white, 1, 15.6);
    fbox(G, F, a0 - 0.4, a1 + 0.4, b0 - 0.4, b1 + 0.4, 68, 68.8, white, 0);
    const T = 0.5;                                                                        // open crown frame above the roof
    fbox(G, F, a0 - 0.4, a0 + T, b0 - 0.4, b1 + 0.4, 68.8, 74, white, 0);
    fbox(G, F, a1 - T, a1 + 0.4, b0 - 0.4, b1 + 0.4, 68.8, 74, white, 0);
    fbox(G, F, a0 - 0.4, a1 + 0.4, b0 - 0.4, b0 + T, 72.8, 74, white, 0);
    fbox(G, F, a0 - 0.4, a1 + 0.4, b1 - T, b1 + 0.4, 72.8, 74, white, 0);
    fbox(G, F, (a0 + a1) / 2 - 5, (a0 + a1) / 2 + 5, (b0 + b1) / 2 - 4, (b0 + b1) / 2 + 4, 68.8, 72, stone, 0);   // lift / plant room
  }
  group.ground.add(G.mesh(LMK));
}
let PATANG = null;
function buildLandmarks3D() {
  for (const o of META.lm3d || []) {
    if (!CFG.landmarks.includes(o.kind)) continue;
    if (o.kind === 'patang') { buildPatang(o); PATANG = { x: o.x, z: o.z }; }
    else if (o.kind === 'iskcon') buildIskcon(o);
    else if (o.kind === 'taj') buildTaj(o);
  }
  if (META.ellis) buildEllis(META.ellis);
}
// Ellis Bridge (1892): 14 bowstring lattice-truss spans, 433 m, between the concrete wings of Swami Vivekananda Bridge
function buildEllis(E) {
  const G = new Geo(true);
  const steel = C255(122, 132, 140), steelD = C255(88, 96, 104), deckC = C255(98, 90, 80), pierC = C255(132, 128, 120);
  const L = Math.hypot(E.x1 - E.x0, E.z1 - E.z0), ux = (E.x1 - E.x0) / L, uz = (E.z1 - E.z0) / L, vx = -uz, vz = ux;
  const SP = L / E.n, H = E.h, RISE = 4.8, HW = 3.4, NP = 8, wy = E.wy != null ? E.wy : -5.6;
  const P = (s, b, y) => [E.x0 + ux * s + vx * b, y, E.z0 + uz * s + vz * b], V = [vx, 0, vz], U = [ux, 0, uz];
  for (let k = 0; k < E.n; k++) {
    const s0 = k * SP + 0.35, s1 = (k + 1) * SP - 0.35;
    const arch = (t) => H + 0.35 + RISE * (1 - Math.pow(2 * t - 1, 2));
    for (const b of [-HW, HW]) {
      beam(G, P(s0, b, H), P(s1, b, H), 0.45, 0.75, steelD, 6, V);
      for (let i = 0; i < NP; i++) {
        const ta = i / NP, tb = (i + 1) / NP, sa = s0 + (s1 - s0) * ta, sb = s0 + (s1 - s0) * tb;
        beam(G, P(sa, b, arch(ta)), P(sb, b, arch(tb)), 0.5, 0.55, steel, 6, V);
        if (i > 0) beam(G, P(sa, b, H), P(sa, b, arch(ta)), 0.26, 0.3, steel, 6, V);
        beam(G, P(sa, b, H + 0.3), P(sb, b, arch(tb) - 0.2), 0.16, 0.2, steel, 6, V);
        beam(G, P(sb, b, H + 0.3), P(sa, b, arch(ta) - 0.2), 0.16, 0.2, steel, 6, V);
      }
    }
    for (let i = 2; i <= NP - 2; i++) { const t = i / NP, s = s0 + (s1 - s0) * t; beam(G, P(s, -HW, arch(t)), P(s, HW, arch(t)), 0.24, 0.28, steel, 6, U); }
    for (let i = 2; i < NP - 2; i++) {                    // top wind bracing
      const ta = i / NP, tb = (i + 1) / NP, sa = s0 + (s1 - s0) * ta, sb = s0 + (s1 - s0) * tb;
      beam(G, P(sa, -HW, arch(ta)), P(sb, HW, arch(tb)), 0.12, 0.12, steel, 6, U);
      beam(G, P(sa, HW, arch(ta)), P(sb, -HW, arch(tb)), 0.12, 0.12, steel, 6, U);
    }
    // deck plate and cross girders
    lq(G, P(s0, -HW, H + 0.36), P(s1, -HW, H + 0.36), P(s1, HW, H + 0.36), P(s0, HW, H + 0.36), [0, 1, 0], [0, 0, 0, 0], deckC);
    lq(G, P(s0, -HW, H - 0.3), P(s1, -HW, H - 0.3), P(s1, HW, H - 0.3), P(s0, HW, H - 0.3), [0, -1, 0], [6, 0, 0, 0], steelD);
    for (let i = 0; i <= NP; i++) { const s = s0 + (s1 - s0) * i / NP; beam(G, P(s, -HW, H - 0.05), P(s, HW, H - 0.05), 0.3, 0.6, steelD, 6, U); }
  }
  for (let k = 0; k <= E.n; k++) {                        // paired cylindrical piers on every support line
    const s = k * SP;
    for (const b of [-HW, HW]) {
      const c = P(s, b, 0);
      lathe(G, c[0], c[2], [[1.05, wy - 0.6], [1.05, H - 1.1], [1.25, H - 1.1], [1.25, H - 0.75], [0.0, H - 0.75]], 14, pierC, 0);
    }
    beam(G, P(s, -HW - 0.6, H - 0.55), P(s, HW + 0.6, H - 0.55), 0.9, 0.4, steelD, 6, U);
  }
  const m = G.mesh(LMK); m.receiveShadow = true; group.ground.add(m);
}

// ---------------------------------------------------------------- the historic darwajas (city gates)
const STONE = hook(new THREE.MeshLambertMaterial({ vertexColors: true }), {
  vHead: 'varying vec3 vWN;', vBody: 'vWN = normal;', fHead: 'varying vec3 vWN;',
  fColor: `
  vec3 n = normalize(vWN);
  float wall = 1.0 - step(0.7, abs(n.y));
  vec2 t = normalize(vec2(-n.z, n.x) + 1e-5);
  float u = wall > 0.5 ? dot(vWPos.xz, t) : vWPos.x;
  float v = wall > 0.5 ? vWPos.y : vWPos.z;
  float row = floor(v / 0.42);
  float jx = fract(u / 0.85 + 0.5 * mod(row, 2.0)), jy = fract(v / 0.42);
  float px = fwidth(u) + fwidth(v);
  float det = 1.0 - smoothstep(0.05, 0.2, px);
  float joint = (1.0 - smoothstep(0.0, 0.05, min(jx, 1.0 - jx) * 0.85)) + (1.0 - smoothstep(0.0, 0.05, min(jy, 1.0 - jy) * 0.42));
  diffuseColor.rgb *= 1.0 - 0.22 * clamp(joint, 0.0, 1.0) * det;
  diffuseColor.rgb *= 0.88 + 0.16 * h21(vec2(floor(u / 0.85 + 0.5 * mod(row, 2.0)), row));
  diffuseColor.rgb *= 0.78 + 0.28 * fbm(mod(vec2(u * 0.6, v * 0.35), 512.0));
  diffuseColor.rgb *= mix(0.72, 1.0, smoothstep(0.0, 2.5, vWPos.y));`,
});
function buildDarwajas() {
  const G = new Geo(false);
  const stone = C255(205, 176, 128), stoneD = C255(150, 124, 88), iron = C255(70, 52, 36), dark = C255(52, 42, 34);
  for (const d of META.darwajas || []) {
    const ux = d.uz === undefined ? 1 : d.ux, uz = d.uz;           // along the street (through the arches)
    const vx = -uz, vz = ux;                                          // across the street (gate width)
    const nArch = 3, widths = [d.sw, d.cw, d.sw], heights = [d.sh, d.ch, d.sh];
    const pier = d.pr, W = d.cw + 2 * d.sw + 4 * pier, D = d.dp, Htop = d.ch + 2.6;
    const at = (x, y, z) => [d.x + vx * x + ux * z, y, d.z + vz * x + uz * z];   // local: x across, z along
    // facade outline (x, y) with pointed-arch notches cut up from the ground
    const outline = [[-W / 2, 0]];
    const arches = [];
    let cx = -W / 2 + pier;
    for (let k = 0; k < nArch; k++) {
      const w = widths[k], h = heights[k], rise = 0.55 * w, hs = h - rise, r = (rise * rise + w * w / 4) / w;
      const xl = cx, xr = cx + w, prof = [[xl, 0], [xl, hs]];
      const N = 10;
      const aL = Math.acos((r - w / 2) / r);   // sweep of each arc up to the apex
      for (let s = 1; s <= N; s++) { const a = Math.PI - aL * s / N; prof.push([xl + r + r * Math.cos(a), hs + r * Math.sin(a)]); }
      for (let s = N - 1; s >= 0; s--) { const a = aL * s / N; prof.push([xr - r + r * Math.cos(a), hs + r * Math.sin(a)]); }
      prof.push([xr, hs], [xr, 0]);
      arches.push(prof); outline.push(...prof);
      cx = xr + pier;
    }
    outline.push([W / 2, 0], [W / 2, Htop], [-W / 2, Htop]);
    const fv = outline.flat(); const tri = earcut(fv, null, 2);
    for (const side of [1, -1]) {   // front and back faces
      const base = G.p.length / 3;
      for (const [x, y] of outline) G.v(...at(x, y, side * D / 2), ux * side, 0, uz * side, null, stone);
      for (let t = 0; t < tri.length; t += 3) {
        const A0 = tri[t], B0 = tri[t + 1], C0 = tri[t + 2];
        const ax = fv[A0 * 2], ay = fv[A0 * 2 + 1], bx = fv[B0 * 2], by = fv[B0 * 2 + 1], cx2 = fv[C0 * 2], cy = fv[C0 * 2 + 1];
        const cr = (bx - ax) * (cy - ay) - (by - ay) * (cx2 - ax);
        // local (x right, y up) seen from +z: counter-clockwise faces +z; flip for the back face
        if ((cr > 0) === (side > 0)) G.i.push(base + A0, base + C0, base + B0); else G.i.push(base + A0, base + B0, base + C0);
      }
    }
    // arch soffits / jambs (the inside of each passage), iron-plated doors folded back against the jambs
    for (const prof of arches) {
      for (let k = 0; k < prof.length - 1; k++) {
        const [x0, y0] = prof[k], [x1, y1] = prof[k + 1];
        const ex = x1 - x0, ey = y1 - y0, el = Math.hypot(ex, ey) || 1;
        const nx = ey / el, ny = -ex / el;                 // normal pointing into the opening
        const n = [vx * nx, ny, vz * nx];
        G.quad(at(x0, y0, -D / 2), at(x1, y1, -D / 2), at(x1, y1, D / 2), at(x0, y0, D / 2), n, k < 2 || k > prof.length - 3 ? stoneD : stone);
      }
      const xl = prof[0][0], xr = prof[prof.length - 1][0], hs = prof[1][1];
      for (const [xx, sg] of [[xl, 1], [xr, -1]]) {
        const p0 = at(xx + sg * 0.12, 0, D / 2 - 0.3), p1 = at(xx + sg * 0.12, 0, D / 2 - 0.3 - Math.min(2.2, (xr - xl) / 2));
        G.quad(p0, p1, [p1[0], hs * 0.95, p1[2]], [p0[0], hs * 0.95, p0[2]], [vx * sg, 0, vz * sg], iron);
      }
    }
    // outer ends and the top
    G.quad(at(-W / 2, 0, D / 2), at(-W / 2, 0, -D / 2), at(-W / 2, Htop, -D / 2), at(-W / 2, Htop, D / 2), [-vx, 0, -vz], stone);
    G.quad(at(W / 2, 0, -D / 2), at(W / 2, 0, D / 2), at(W / 2, Htop, D / 2), at(W / 2, Htop, -D / 2), [vx, 0, vz], stone);
    G.quad(at(-W / 2, Htop, -D / 2), at(W / 2, Htop, -D / 2), at(W / 2, Htop, D / 2), at(-W / 2, Htop, D / 2), [0, 1, 0], stone);
    // cornice band and buttresses on the pier faces
    for (const side of [1, -1]) {
      cbox(G, ...[at(0, 0, side * (D / 2 + 0.15))].map((p) => [p[0], p[2]])[0], vx, vz, W / 2 + 0.15, 0.2, Htop - 0.9, Htop - 0.5, stoneD);
      let px = -W / 2 + pier / 2;
      for (let k = 0; k <= nArch; k++) {
        const p = at(px, 0, side * (D / 2 + 0.35));
        cbox(G, p[0], p[2], vx, vz, pier * 0.32, 0.35, 0, heights[Math.min(k, nArch - 1)] * 0.92, stone);
        cbox(G, p[0], p[2], vx, vz, pier * 0.38, 0.42, heights[Math.min(k, nArch - 1)] * 0.92, heights[Math.min(k, nArch - 1)] * 0.92 + 0.5, stoneD);
        if (k < nArch) px += pier + widths[k];
      }
    }
    // the roofed gun platform (or Teen Darwaza's open terrace) with a crenellated parapet
    let top = Htop;
    if (d.plat) {
      const [pw, pd] = d.plat, PH = 3.4;
      const c = at(0, 0, 0);
      cbox(G, c[0], c[2], vx, vz, pw / 2, Math.min(pd, D) / 2, Htop, Htop + PH, stone);
      for (const side of [1, -1]) for (const o of [-0.3, 0, 0.3]) {   // gun loops
        const q = at(o * pw, 0, side * (Math.min(pd, D) / 2 + 0.02));
        G.quad([q[0] - vx * 0.35, Htop + 1.2, q[2] - vz * 0.35], [q[0] + vx * 0.35, Htop + 1.2, q[2] + vz * 0.35], [q[0] + vx * 0.35, Htop + 2.2, q[2] + vz * 0.35], [q[0] - vx * 0.35, Htop + 2.2, q[2] - vz * 0.35], [ux * side, 0, uz * side], dark);
      }
      cbox(G, c[0], c[2], vx, vz, pw / 2 + 0.25, Math.min(pd, D) / 2 + 0.25, Htop + PH, Htop + PH + 0.3, stoneD);
      top = Htop;
    }
    const merl = (x0, x1, z) => { for (let x = x0 + 0.4; x < x1 - 0.2; x += 1.3) { const p = at(x, 0, z); cbox(G, p[0], p[2], vx, vz, 0.35, 0.3, top, top + 0.9, stone); } };
    merl(-W / 2, W / 2, D / 2 - 0.3); merl(-W / 2, W / 2, -D / 2 + 0.3);
  }
  if (!G.p.length) return;
  const m = G.mesh(STONE); m.renderOrder = 10; group.ground.add(m);
}

function geoTiles(G, mat, yr) {
  if (!G.p.length) return [];
  const pos = new Float32Array(G.p);
  const attrs = { position: new THREE.BufferAttribute(pos, 3), normal: new THREE.Float32BufferAttribute(G.n, 3) };
  if (G.x) attrs.aR = new THREE.Float32BufferAttribute(G.x, 4);
  if (G.c.length) attrs.color = new THREE.Float32BufferAttribute(G.c, 3);
  if (G.ids) attrs.aId = new THREE.Float32BufferAttribute(G.ids, 1);
  return tileSplit(attrs, G.i, (i) => pos[i * 3], (i) => pos[i * 3 + 2], yr, (g) => {
    const m = new THREE.Mesh(g, mat); m.castShadow = true; m.receiveShadow = true; m.renderOrder = 10; return [m];
  });
}
let DECKIDX = null;
function buildDecks(decks, xy) {
  const D = new Geo(true, true), W = new Geo(false, true);
  const chainOf = META.deckChain || [];
  // pass 1: centre points, normals, heights and half-widths of every deck piece
  const DK = decks.map((d) => {
    const { p, L, H, z } = d, O = H + Math.max(d.O - H, 0.6), P = [];
    let s = 0;
    for (let j = 0; j < L; j++) {
      const x = xy[(p + j) * 2] * 0.5, zz = xy[(p + j) * 2 + 1] * 0.5, h = z[j] + 0.05;
      if (j > 0) s += Math.hypot(x - P[j - 1].x, zz - P[j - 1].z);
      const [nx, nz, ml] = miter(xy, p, L, j, 0.5);
      P.push({ x, z: zz, h, nx, nz, ml, s, tx: nz, tz: -nx });
    }
    return { P, O, wl: new Float32Array(L).fill(O), wr: new Float32Array(L).fill(O) };
  });
  // pass 2: twin carriageways mapped as two overlapping decks are trimmed so they meet along a shared median
  // instead of overlapping (overlapping decks z-fight and shadow each other into hatching)
  const CS = 32, grid = new Map(), key = (i, j) => i * 100003 + j;
  DK.forEach((k, ki) => { for (let j = 0; j < k.P.length - 1; j++) {
    const a = k.P[j], b = k.P[j + 1];
    for (let gx = Math.floor(Math.min(a.x, b.x) / CS); gx <= Math.floor(Math.max(a.x, b.x) / CS); gx++)
      for (let gz = Math.floor(Math.min(a.z, b.z) / CS); gz <= Math.floor(Math.max(a.z, b.z) / CS); gz++) {
        const g = key(gx, gz); let arr = grid.get(g); if (!arr) grid.set(g, (arr = [])); arr.push(ki, j);
      }
  } });
  DK.forEach((k, ki) => {
    for (let j = 0; j < k.P.length; j++) {
      const p = k.P[j], R = k.O + 14, seen = new Set();
      for (let gx = Math.floor((p.x - R) / CS); gx <= Math.floor((p.x + R) / CS); gx++)
        for (let gz = Math.floor((p.z - R) / CS); gz <= Math.floor((p.z + R) / CS); gz++) {
          const arr = grid.get(key(gx, gz)); if (!arr) continue;
          for (let q = 0; q < arr.length; q += 2) {
            const k2 = arr[q], j2 = arr[q + 1]; if (k2 === ki || seen.has(k2 * 4096 + j2)) continue; seen.add(k2 * 4096 + j2);
            const o = DK[k2], A = o.P[j2], B = o.P[j2 + 1];
            const ex = B.x - A.x, ez = B.z - A.z, el = ex * ex + ez * ez || 1;
            const t = Math.max(0, Math.min(1, ((p.x - A.x) * ex + (p.z - A.z) * ez) / el));
            const qx = A.x + ex * t, qz = A.z + ez * t, qh = A.h + (B.h - A.h) * t;
            if (Math.abs(qh - p.h) > 1.0) continue;                                   // a deck crossing above / below
            const dx = qx - p.x, dz = qz - p.z, lat = dx * p.nx + dz * p.nz, along = dx * p.tx + dz * p.tz;
            if (Math.abs(lat) >= k.O + o.O + 0.1 || Math.abs(along) > Math.abs(lat) + 1.5) continue;
            const ln = Math.sqrt(el); if (Math.abs((ex * p.tx + ez * p.tz) / ln) < 0.8) continue;   // not running alongside
            if (Math.abs(lat) < 1.2) { if (k2 < ki) { k.wl[j] = Math.min(k.wl[j], 0.05); k.wr[j] = Math.min(k.wr[j], 0.05); } continue; }
            const share = Math.max(0.8, Math.abs(lat) * k.O / (k.O + o.O) - 0.12);
            if (lat > 0) k.wl[j] = Math.min(k.wl[j], share); else k.wr[j] = Math.min(k.wr[j], share);
          }
        }
    }
    // smooth the trimmed edges so they never zig-zag
    for (const w of [k.wl, k.wr]) {
      const m = Float32Array.from(w);
      for (let j = 0; j < w.length; j++) m[j] = Math.min(w[j], w[Math.max(0, j - 1)], w[Math.min(w.length - 1, j + 1)]);
      for (let j = 0; j < w.length; j++) w[j] = (m[Math.max(0, j - 1)] + 2 * m[j] + m[Math.min(w.length - 1, j + 1)]) / 4;
    }
  });
  // pass 3: geometry
  decks.forEach((d, di) => {
    const { L, c, H } = d, k = DK[di], pts = k.P;
    const cid = chainOf[di] != null ? chainOf[di] : di; D.cur = cid; W.cur = cid;
    for (let j = 0; j < L; j++) {
      const { x, z: zz, h, nx, nz, ml, s } = pts[j], wl = k.wl[j], wr = k.wr[j];
      D.v(x + nx * wl * ml, h, zz + nz * wl * ml, 0, 1, 0, [wl, s, H, c]);
      D.v(x - nx * wr * ml, h, zz - nz * wr * ml, 0, 1, 0, [-wr, s, H, c]);
      if (j > 0) { const b = D.p.length / 3 - 4; D.i.push(b, b + 2, b + 1, b + 1, b + 2, b + 3); }
    }
    for (let j = 0; j < L - 1; j++) {
      const A = pts[j], B = pts[j + 1];
      if (A.h < 0.35 && B.h < 0.35) continue;
      // the deck's underside, a soffit at the girders' depth: from below a flyover or bridge is solid (it used to show
      // the sky straight through, the road surface being one-sided)
      const ya = A.h - 1.3, yb = B.h - 1.3;
      if (ya > 0.05 || yb > 0.05) {
        const e = (P, w, sg) => [P.x + P.nx * w * P.ml * sg, Math.max(0.02, P.h - 1.3), P.z + P.nz * w * P.ml * sg];
        W.quad(e(A, k.wl[j], 1), e(B, k.wl[j + 1], 1), e(B, k.wr[j + 1], -1), e(A, k.wr[j], -1), [0, -1, 0]);
      }
      for (const sg of [1, -1]) {
        const wa = sg > 0 ? k.wl[j] : k.wr[j], wb = sg > 0 ? k.wl[j + 1] : k.wr[j + 1];
        if (wa < 0.2 && wb < 0.2) continue;
        const ax = A.x + A.nx * wa * A.ml * sg, az = A.z + A.nz * wa * A.ml * sg, bx = B.x + B.nx * wb * B.ml * sg, bz = B.z + B.nz * wb * B.ml * sg;
        const n = [A.nx * sg, 0, A.nz * sg];
        W.quad([ax, Math.max(0, A.h - 1.3), az], [bx, Math.max(0, B.h - 1.3), bz], [bx, B.h + 0.85, bz], [ax, A.h + 0.85, az], n);
      }
    }
  });
  // piers: square column + hammerhead cap, positions aligned across twin carriageways (from the data build)
  for (const [x, zz, ux, uz, h, hc, cid, base = 0] of META.piers || []) {
    W.cur = cid;
    W.box(x, zz, ux, uz, 0.75, 0.85, base, h - 2.1);   // river piers stand on the bed of the sunken channel
    W.box(x, zz, ux, uz, 0.95, hc, h - 2.1, h - 1.3);
  }
  for (const m of geoTiles(D, DECK, [0, 14])) group.ground.add(m);
  for (const m of geoTiles(W, DECKWALL, [0, 14])) group.ground.add(m);
  buildAtal();
}

// Atal Bridge: a 300 m footbridge across the Sabarmati, a tubular steel truss whose cross-section is a rhombus like a kite,
// wider and deeper in the middle (10 m wide at the ends, 14 m mid-river: from above it looks like a fish), its upper half
// hung with kite-coloured fabric. Glass railings, glass floor panels, seating planters, two food kiosks, a kite sculpture
// for selfies, and colour-changing LEDs along the steel after dark. You walk onto it from the upper promenade up a short
// ramp at each end; its deck is a surface you can walk on (ATAL_COL, added to the walk collision in colBuild).
const ATAL_COL = { decks: [], walls: [] };
let ATAL = null;
function buildAtal() {
  const A = META.atal; if (!A) return;
  const dx = A.x1 - A.x0, dz = A.z1 - A.z0, Lb = Math.hypot(dx, dz), ux = dx / Lb, uz = dz / Lb, vx = -uz, vz = ux;
  const P = (s, c, y) => [A.x0 + ux * s + vx * c, y, A.z0 + uz * s + vz * c];
  const RV = TR && TR.river, wy = RV ? RV.wy : -5.6;
  // where the upper promenade ends on each bank (the lower promenade or the water begins): the truss spans between,
  // landing 5 m onto the upper promenade; the deck sits 2.2 m up (clear of the promenade railing), reached by 1:7 ramps
  const low = (s) => { const [x, , z] = P(s, 0, 0); return promAt(x, z) || waterAt(x, z); };
  let e0 = 0; while (e0 < Lb / 2 && !low(e0)) e0 += 0.5;
  let e1 = Lb; while (e1 > Lb / 2 && !low(e1)) e1 -= 0.5;
  const DY = 2.2, sA = Math.max(16, e0 - 5), sB = Math.min(Lb - 16, e1 + 5), r0 = sA - 15.4, r1 = sB + 15.4;
  const deckY = (s) => (s < sA ? DY * clamp((s - r0) / (sA - r0), 0, 1) : s > sB ? DY * clamp((r1 - s) / (r1 - sB), 0, 1) : DY) + 0.05;
  const uOf = (s) => clamp((s - sA) / (sB - sA), 0, 1), bulge = (s) => Math.pow(Math.sin(Math.PI * uOf(s)), 0.7);
  const HW = (s) => (s < sA || s > sB ? 2.6 : 5 + 2 * bulge(s));      // half the walkway: 10 m at the ends, 14 m mid-river; the ramps 5.2 m
  const Ht = (s) => 5.2 + 2.4 * bulge(s), Hb = (s) => 0.9 + 2.6 * bulge(s);
  // the rhombus, rounded: eight points round each station (deck edge, upper shoulder, ridge, ..., keel)
  const prof = (s) => {
    const w = HW(s) + 0.45, t = Ht(s), b = Hb(s), y = DY;
    return [[-w, y + 0.15], [-0.56 * w, y + 0.64 * t], [0, y + t], [0.56 * w, y + 0.64 * t], [w, y + 0.15], [0.5 * w, y - 0.58 * b], [0, y - b], [-0.5 * w, y - 0.58 * b]];
  };
  const ST = []; for (let s = sA; s < sB + 0.01; s += (sB - sA) / Math.round((sB - sA) / 5.2)) ST.push(s);
  const steel = new Geo(false), fab = new Geo(false), deck = new Geo(false), glass = new Geo(false), conc = new Geo(false), green = new Geo(false);
  // a steel tube between two points: a six-sided prism
  const tube = (G, a, b, r, col) => {
    const ax = b[0] - a[0], ay = b[1] - a[1], az = b[2] - a[2], l = Math.hypot(ax, ay, az) || 1, d = [ax / l, ay / l, az / l];
    const t0 = Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    let p = [d[1] * t0[2] - d[2] * t0[1], d[2] * t0[0] - d[0] * t0[2], d[0] * t0[1] - d[1] * t0[0]]; const pl = Math.hypot(...p); p = p.map((v) => v / pl);
    const q = [d[1] * p[2] - d[2] * p[1], d[2] * p[0] - d[0] * p[2], d[0] * p[1] - d[1] * p[0]];
    const ring = [0, 1, 2, 3, 4, 5].map((k) => { const an = (k / 6) * Math.PI * 2, c = Math.cos(an), s = Math.sin(an); return [p[0] * c + q[0] * s, p[1] * c + q[1] * s, p[2] * c + q[2] * s]; });
    for (let k = 0; k < 6; k++) {
      const n0 = ring[k], n1 = ring[(k + 1) % 6], nm = [(n0[0] + n1[0]) / 2, (n0[1] + n1[1]) / 2, (n0[2] + n1[2]) / 2];
      const o = (pt, n) => [pt[0] + n[0] * r, pt[1] + n[1] * r, pt[2] + n[2] * r];
      G.quad(o(a, n0), o(b, n0), o(b, n1), o(a, n1), nm, col);
    }
  };
  const W3 = (s, pt) => P(s, pt[0], pt[1]);
  const KC = ['#e63946', '#f4a261', '#2a9d8f', '#e9c46a', '#7b5ce0', '#f06292', '#3fb6e8', '#ff7b25'].map((h) => { const c = new THREE.Color(h); return [c.r, c.g, c.b]; });
  const WHITE = [0.93, 0.94, 0.95];
  for (let i = 0; i < ST.length; i++) {
    const s = ST[i], pr = prof(s);
    for (let k = 0; k < 8; k++) tube(steel, W3(s, pr[k]), W3(s, pr[(k + 1) % 8]), 0.1, WHITE);   // the ring
    if (i === ST.length - 1) break;
    const s2 = ST[i + 1], p2 = prof(s2);
    for (let k = 0; k < 8; k++) {
      tube(steel, W3(s, pr[k]), W3(s2, p2[k]), k % 2 === 0 ? 0.2 : 0.14, WHITE);                      // chords
      const kk = (k + 1) % 8, dg = (i + k) % 2;                                                        // a diagonal across each face
      tube(steel, W3(dg ? s : s2, pr[k]), W3(dg ? s2 : s, p2[kk]), 0.07, WHITE);
    }
    // fabric: a kite (the face's edge midpoints joined) on each of the four upper faces, colours running in diagonal bands
    for (let k = 0; k < 4; k++) {
      if ((i * 3 + k * 5) % 7 === 3) continue;                                                         // a few faces left open
      const kk = k + 1, out = 0.06, c = KC[(i + k * 2) % KC.length];
      const m = (pa, pb) => [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2];
      const a = W3(s, m(pr[k], pr[kk])), b = W3((s + s2) / 2, m(pr[kk], p2[kk])), cc = W3(s2, m(p2[k], p2[kk])), d = W3((s + s2) / 2, m(pr[k], p2[k]));
      const ex = (pt) => { const mid = [(a[0] + cc[0]) / 2, DY - 1, (a[2] + cc[2]) / 2], l = Math.hypot(pt[0] - mid[0], pt[1] - mid[1], pt[2] - mid[2]) || 1; return [pt[0] + (pt[0] - mid[0]) / l * out, pt[1] + (pt[1] - mid[1]) / l * out, pt[2] + (pt[2] - mid[2]) / l * out]; };
      const ctr = [(a[0] + cc[0]) / 2, (a[1] + b[1] + cc[1] + d[1]) / 4, (a[2] + cc[2]) / 2], ax0 = P((s + s2) / 2, 0, DY - 1), nn = [ctr[0] - ax0[0], ctr[1] - ax0[1], ctr[2] - ax0[2]], nl = Math.hypot(...nn);
      fab.quad(ex(a), ex(b), ex(cc), ex(d), nn.map((v) => v / nl), c);
    }
  }
  // the walkway: paving, cut round the four glass panels mid-river; glass railings on steel posts with a handrail
  const mid = (sA + sB) / 2, GLS = [[mid - 34, -2.2], [mid - 12, 2.2], [mid + 12, -2.2], [mid + 34, 2.2]];   // glass floor: 6 x 4 m each
  const inGlass = (s, c) => GLS.some(([gs, gc]) => Math.abs(s - gs) < 3 && Math.abs(c - gc) < 2);
  const PAVE = [0.62, 0.64, 0.66], PAVE2 = [0.55, 0.57, 0.6];
  const SS = []; for (let s = r0; s < r1 - 0.01; s += 1.5) SS.push(s); SS.push(r1);
  for (let i = 0; i < SS.length - 1; i++) {
    const s = SS[i], s2 = SS[i + 1], h = HW(s), h2 = HW(s2), y = deckY(s), y2 = deckY(s2);
    for (let c = -7; c < 7; c += 1) {
      const c0 = Math.max(c, -h), c1 = Math.min(c + 1, h), c0b = Math.max(c, -h2), c1b = Math.min(c + 1, h2);
      if (c1 <= c0 || c1b <= c0b) continue;
      if (inGlass(s + 0.75, c + 0.5)) continue;
      deck.quad(P(s, c0, y), P(s2, c0b, y2), P(s2, c1b, y2), P(s, c1, y), [0, 1, 0], ((Math.floor(s / 3) + c) & 1) ? PAVE : PAVE2);
    }
    for (const sd of [-1, 1]) {   // the deck's edge and underside skin, and the railing
      deck.quad(P(s, sd * h, y), P(s2, sd * h2, y2), P(s2, sd * h2, y2 - 0.5), P(s, sd * h, y - 0.5), [vx * sd, 0, vz * sd], [0.8, 0.8, 0.82]);
      glass.quad(P(s, sd * (h - 0.05), y), P(s2, sd * (h2 - 0.05), y2), P(s2, sd * (h2 - 0.05), y2 + 1.15), P(s, sd * (h - 0.05), y + 1.15), [vx * sd, 0, vz * sd], [0.75, 0.9, 0.95]);
      tube(steel, P(s, sd * (h - 0.05), y + 1.15), P(s2, sd * (h2 - 0.05), y2 + 1.15), 0.04, WHITE);
      if (i % 2 === 0) tube(steel, P(s, sd * (h - 0.05), y), P(s, sd * (h - 0.05), y + 1.15), 0.035, WHITE);
    }
    deck.quad(P(s, -h, y - 0.5), P(s2, -h2, y2 - 0.5), P(s2, h2, y2 - 0.5), P(s, h, y - 0.5), [0, -1, 0], [0.7, 0.7, 0.72]);
  }
  for (const [gs, gc] of GLS) {   // glass floor panels, framed in steel
    glass.quad(P(gs - 3, gc - 2, DY + 0.03), P(gs + 3, gc - 2, DY + 0.03), P(gs + 3, gc + 2, DY + 0.03), P(gs - 3, gc + 2, DY + 0.03), [0, 1, 0], [0.55, 0.8, 0.9]);
    for (const [a, b] of [[[-3, -2], [3, -2]], [[3, -2], [3, 2]], [[3, 2], [-3, 2]], [[-3, 2], [-3, -2]]]) tube(steel, P(gs + a[0], gc + a[1], DY + 0.05), P(gs + b[0], gc + b[1], DY + 0.05), 0.06, WHITE);
  }
  // seating planters down the middle, and the two food kiosks
  const box = (G, s, c, hl, hw, y0, y1, col) => {
    const q = (a, b, y) => P(s + a, c + b, y);
    G.quad(q(-hl, -hw, y1), q(hl, -hw, y1), q(hl, hw, y1), q(-hl, hw, y1), [0, 1, 0], col);
    for (const [a0, b0, a1, b1, n] of [[-hl, -hw, hl, -hw, [-vx, 0, -vz]], [hl, hw, -hl, hw, [vx, 0, vz]], [hl, -hw, hl, hw, [ux, 0, uz]], [-hl, hw, -hl, -hw, [-ux, 0, -uz]]])
      G.quad(q(a0, b0, y0), q(a1, b1, y0), q(a1, b1, y1), q(a0, b0, y1), n, col);
  };
  const plant = [];
  for (let k = 0; k < 14; k++) {
    const s = mid + (k - 6.5) * 11.5, c = (k % 2 ? 1 : -1) * 0.9; if (GLS.some(([gs]) => Math.abs(gs - s) < 4.5)) continue;
    plant.push([s, c]);
    box(conc, s, c, 1.4, 0.65, DY, DY + 0.55, [0.85, 0.83, 0.79]);
    box(green, s, c, 1.2, 0.48, DY + 0.55, DY + 0.95, [0.24, 0.45, 0.2]);
  }
  const KIOSK = [[mid - 60, -HW(mid - 60) + 1.6], [mid + 60, HW(mid + 60) - 1.6]];
  for (const [s, c] of KIOSK) {
    box(conc, s, c, 1.6, 1.1, DY, DY + 2.5, [0.96, 0.93, 0.86]);
    box(fab, s, c, 1.9, 1.4, DY + 2.5, DY + 2.75, KC[(Math.round(s) & 7)]);
  }
  // concrete: abutments under each end of the truss, two river piers carrying it, the ramps' solid sides
  for (const se of [sA, sB]) box(conc, se, 0, 2.2, HW(se) * 0.6, -0.2, DY - 0.5, [0.8, 0.79, 0.76]);
  for (const f of [1 / 3, 2 / 3]) { const s = sA + (sB - sA) * f; box(conc, s, 0, 1.2, 2.4, wy - 0.6, DY - Hb(s) + 0.2, [0.78, 0.77, 0.74]); }
  for (const [a, b] of [[r0, sA], [sB, r1]]) for (const sd of [-1, 1]) {
    const y0 = deckY(a), y1 = deckY(b), h = 2.6;
    conc.quad(P(a, sd * h, -0.1), P(b, sd * h, -0.1), P(b, sd * h, y1 - 0.05), P(a, sd * h, y0 - 0.05), [vx * sd, 0, vz * sd], [0.82, 0.81, 0.78]);
  }
  // the kite sculpture mid-river (selfies): a big diamond frame with a tail, turning slowly
  const kite = new Geo(false), kc = P(mid, 0, DY), kh = 4.2;
  const kp = [[0, kh + 3.4], [1.4, kh + 1.6], [0, kh], [-1.4, kh + 1.6]];
  for (let k = 0; k < 4; k++) tube(kite, [kp[k][0], kp[k][1], 0], [kp[(k + 1) % 4][0], kp[(k + 1) % 4][1], 0], 0.08, [1, 0.85, 0.2]);
  tube(kite, [0, kh, 0], [0, kh + 3.4, 0], 0.05, [1, 0.85, 0.2]); tube(kite, [-1.4, kh + 1.6, 0], [1.4, kh + 1.6, 0], 0.05, [1, 0.85, 0.2]);
  for (let k = 0; k < 4; k++) kite.quad([kp[k][0], kp[k][1], 0.02], [kp[(k + 1) % 4][0], kp[(k + 1) % 4][1], 0.02], [0, kh + 1.6, 0.02], [0, kh + 1.6, 0.02], [0, 0, 1], KC[k * 2]);
  tube(kite, [0, 0, 0], [0, kh, 0], 0.09, WHITE);
  for (let k = 0; k < 5; k++) kite.quad([-0.25 + k * 0.12, kh - 0.4 - k * 0.6, 0], [0.25 + k * 0.12, kh - 0.4 - k * 0.6, 0], [0.12 + k * 0.12, kh - 0.9 - k * 0.6, 0], [-0.12 + k * 0.12, kh - 0.9 - k * 0.6, 0], [0, 0, 1], KC[(k * 3) % 8]);
  // materials: white steel with LED strips that cycle through the kite colours after dark; fabric glowing a little,
  // lit from below; glass
  const STEEL = new THREE.MeshLambertMaterial({ vertexColors: true });
  const UA = { uAx: { value: new THREE.Vector3(ux, 0, uz) }, uA0: { value: new THREE.Vector3(A.x0, 0, A.z0) }, uLed: { value: 0 } };   // uLed: the colours' phase, kept in double precision here
  STEEL.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, UA, { uNight: U.uNight });
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying float vAlong;\nuniform vec3 uAx; uniform vec3 uA0;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvAlong = dot( ( modelMatrix * vec4( transformed, 1.0 ) ).xyz - uA0, uAx );');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vAlong;\nuniform float uLed; uniform float uNight;')
      .replace('vec3 totalEmissiveRadiance = emissive;', `vec3 hue = clamp( abs( mod( fract( vAlong * 0.006 - uLed ) * 6.0 + vec3( 0.0, 4.0, 2.0 ), 6.0 ) - 3.0 ) - 1.0, 0.0, 1.0 );
        vec3 totalEmissiveRadiance = emissive + hue * 0.95 * uNight;`);
  };
  STEEL.customProgramCacheKey = () => 'atalsteel';
  const FAB = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, emissive: 0xffffff, emissiveIntensity: 0 });
  FAB.userData.glow = 0.22; NIGHT_GLOW.push(FAB);
  FAB.onBeforeCompile = (sh) => { sh.fragmentShader = sh.fragmentShader.replace('vec3 totalEmissiveRadiance = emissive;', 'vec3 totalEmissiveRadiance = emissive * vColor + vColor * 0.32;'); };
  FAB.customProgramCacheKey = () => 'atalfab';
  FAB.emissiveIntensity = FAB.userData.glow * (tod.night || 0);
  const GLASS = new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.32, side: THREE.DoubleSide, depthWrite: false });
  const PLAIN = new THREE.MeshLambertMaterial({ vertexColors: true });
  for (const [G, M, ord] of [[steel, STEEL, 10], [fab, FAB, 10], [deck, PLAIN, 10], [conc, PLAIN, 10], [green, PLAIN, 10], [glass, GLASS, 13]]) {
    const m = G.mesh(M); m.renderOrder = ord; if (G === glass) m.castShadow = false; group.ground.add(m);
    if (G === steel) m.onBeforeRender = () => { UA.uLed.value = (U.uTime.value * 0.07) % 1; };
  }
  const km = kite.mesh(FAB); km.position.set(kc[0], kc[1], kc[2]); group.ground.add(km);
  km.onBeforeRender = () => { km.rotation.y = (U.uTime.value * 0.3) % (Math.PI * 2); km.updateMatrixWorld(); };   // turning slowly in the breeze
  ATAL = { kite: km, s0: r0, s1: r1, P, HW, deckY };
  // walking on it: deck strips down the middle (height eased along each), the railings as walls, planters and kiosks too
  for (let i = 0; i < SS.length - 1; i++) {
    const s = SS[i], s2 = SS[i + 1], [ax, , az] = P(s, 0, 0), [bx, , bz] = P(s2, 0, 0);
    ATAL_COL.decks.push([ax, az, bx, bz, deckY(s), deckY(s2), Math.min(HW(s), HW(s2)) - 0.3]);
    for (const sd of [-1, 1]) {
      const [cx, , cz] = P(s, sd * (HW(s) - 0.1), 0), [ex, , ez] = P(s2, sd * (HW(s2) - 0.1), 0);
      ATAL_COL.walls.push([cx, cz, ex, ez, Math.min(deckY(s), deckY(s2)) - 0.4, Math.max(deckY(s), deckY(s2)) + 1.2]);
    }
  }
  const boxWalls = (s, c, hl, hw, y0, y1) => { const q = [[-hl, -hw], [hl, -hw], [hl, hw], [-hl, hw]].map(([a, b]) => P(s + a, c + b, 0)); for (let k = 0; k < 4; k++) ATAL_COL.walls.push([q[k][0], q[k][2], q[(k + 1) % 4][0], q[(k + 1) % 4][2], y0, y1]); };
  for (const [s, c] of plant) boxWalls(s, c, 1.4, 0.65, DY, DY + 0.95);
  for (const [s, c] of KIOSK) boxWalls(s, c, 1.6, 1.1, DY, DY + 2.5);
  boxWalls(mid, 0, 0.3, 0.3, DY, DY + 4);
  PLACES.push({ name: 'Atal Bridge', test: (x, z, y) => { const rx = x - A.x0, rz = z - A.z0, s = rx * ux + rz * uz, c = rx * vx + rz * vz; return s > sA && s < sB && Math.abs(c) < HW(s) + 0.5 && (y || 0) > 1; } });
}

// Riverfront Flower Park: the parkland on the west bank at Atal Bridge's west end. A winding main walk with cross paths,
// flower beds massed in colour bands (the "flower valley"), a lotus pond with a rose garden round it, flower arches over
// the walk, glowing flower lamps that come on after dark (the park's glow garden), and the gate on the road side
let PARK_GEO = null;
function buildFlowerPark() {
  const A = META.atal; if (!A || !PARK_GEO) return;
  const wx = A.x1, wz = A.z1, { V, I } = PARK_GEO;
  // the park: triangles of parkland from the bridge's west end 280 m north (towards Ellis Bridge)
  const T = [];
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 2, b = I[t + 1] * 2, c = I[t + 2] * 2, p = [V[a] * 0.5, V[a + 1] * 0.5, V[b] * 0.5, V[b + 1] * 0.5, V[c] * 0.5, V[c + 1] * 0.5];
    const cx = (p[0] + p[2] + p[4]) / 3, cz = (p[1] + p[3] + p[5]) / 3;
    if (cx > wx - 110 && cx < wx + 40 && cz > wz - 285 && cz < wz + 35) T.push(p);
  }
  if (!T.length) return;
  const inT = (x, z) => T.some((p) => { const d1 = (x - p[2]) * (p[1] - p[3]) - (p[0] - p[2]) * (z - p[3]), d2 = (x - p[4]) * (p[3] - p[5]) - (p[2] - p[4]) * (z - p[5]), d3 = (x - p[0]) * (p[5] - p[1]) - (p[4] - p[0]) * (z - p[1]); return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0)); });
  let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; for (const p of T) for (let k = 0; k < 6; k += 2) { x0 = Math.min(x0, p[k]); x1 = Math.max(x1, p[k]); z0 = Math.min(z0, p[k + 1]); z1 = Math.max(z1, p[k + 1]); }
  z0 = Math.max(z0, wz - 290); z1 = Math.min(z1, wz + 35);   // big parkland triangles reach far up the bank: the park is the 290 m by the bridge
  const inside = (x, z) => x > x0 && x < x1 && z > z0 && z < z1 && inT(x, z) && !waterAt(x, z) && !promAt(x, z);
  // the walk's centre line: the middle of the park at each z, swinging side to side
  const midX = new Map(); for (let z = Math.floor(z0); z <= z1; z += 2) { let a = 1e9, b = -1e9; for (let x = x0; x <= x1; x += 1.5) if (inside(x, z)) { a = Math.min(a, x); b = Math.max(b, x); } if (b > a) midX.set(z, [a, b]); }
  const zb = Math.floor(z0), span = (z) => midX.get(zb + Math.round((z - zb) / 2) * 2) || null;
  const walkX = (z) => { const s = span(z); if (!s) return null; const w = s[1] - s[0]; return (s[0] + s[1]) / 2 + Math.sin(z / 23) * Math.min(9, w * 0.22); };
  const crossZ = []; for (let z = z0 + 30; z < z1 - 20; z += 46) crossZ.push(z);
  const pondZ = (z0 + z1) / 2 + 10, pw = walkX(pondZ), pond = pw == null ? null : { x: pw + ((span(pondZ)[1] - pw) > (pw - span(pondZ)[0]) ? 15 : -15), z: pondZ, a: 11, b: 6.5 };
  const onPath = (x, z) => {
    const w = walkX(z); if (w != null && Math.abs(x - w) < 1.8) return true;
    return crossZ.some((cz) => Math.abs(z - cz) < 1.3);
  };
  const inPond = (x, z, g = 0) => pond && ((x - pond.x) / (pond.a + g)) ** 2 + ((z - pond.z) / (pond.b + g)) ** 2 < 1;
  const G = new Geo(false), paving = [0.78, 0.74, 0.66], lawn = [0.3, 0.5, 0.22];
  const cbox = (x, z, ux, uz, ha, hc, y0, y1, col) => {   // Geo.box, coloured
    const vx = -uz, vz = ux, Q = (sa, sc, y) => [x + ux * ha * sa + vx * hc * sc, y, z + uz * ha * sa + vz * hc * sc];
    G.quad(Q(-1, -1, y0), Q(1, -1, y0), Q(1, -1, y1), Q(-1, -1, y1), [-vx, 0, -vz], col); G.quad(Q(1, 1, y0), Q(-1, 1, y0), Q(-1, 1, y1), Q(1, 1, y1), [vx, 0, vz], col);
    G.quad(Q(1, -1, y0), Q(1, 1, y0), Q(1, 1, y1), Q(1, -1, y1), [ux, 0, uz], col); G.quad(Q(-1, 1, y0), Q(-1, -1, y0), Q(-1, -1, y1), Q(-1, 1, y1), [-ux, 0, -uz], col);
    G.quad(Q(-1, -1, y1), Q(1, -1, y1), Q(1, 1, y1), Q(-1, 1, y1), [0, 1, 0], col);
  };
  // paths and lawn: a 2 m mosaic over the park, slightly above the parkland so it reads over the ground layer
  const beds = [];
  for (let z = z0; z < z1; z += 2) for (let x = x0; x < x1; x += 2) {
    const cx = x + 1, cz = z + 1; if (!inside(cx, cz)) continue;
    const path = onPath(cx, cz);
    if (inPond(cx, cz, 1.6)) continue;
    G.quad([x, 0.04, z], [x + 2, 0.04, z], [x + 2, 0.04, z + 2], [x, 0.04, z + 2], [0, 1, 0], path ? paving : lawn);
    if (!path && !onPath(cx, cz + 1.2) && !onPath(cx, cz - 1.2) && !onPath(cx + 1.2, cz) && !onPath(cx - 1.2, cz)) beds.push([cx, cz]);
  }
  // flower beds: bands of colour running across the park (marigold, zinnia, petunia, salvia, rose...), a rose garden by the
  // pond, lawn left open here and there
  const FL = ['#f7b500', '#ff6f1a', '#e6194b', '#f032a5', '#9b5de5', '#ffffff', '#ffd166', '#ff4d6d', '#c77dff', '#ff9f1c'].map((h) => new THREE.Color(h));
  const plantRows=Array.from({length:7},()=>[]);
  for (const [x,z] of beds) {
    const strip=(x*.55+z+2.4*Math.sin(z*.054))/9;
    if (strip-Math.floor(strip)>.68) {
      if (graphics.vegetation>0 && hash1(x*43+z*71)<.32) plantRows[6].push([x,z]);
    } else {
      const k=pond && inPond(x,z,9) ? 2 : ((Math.floor(strip)%6)+6)%6;
      plantRows[k].push([x,z]);
    }
  }
  plantBedGroups(plantRows,1,0);
  // the lotus pond: a stone rim, water, lotus leaves with pink flowers
  if (pond) {
    const N = 40, rim = [0.8, 0.77, 0.7];
    for (let k = 0; k < N; k++) {
      const a0 = (k / N) * Math.PI * 2, a1 = ((k + 1) / N) * Math.PI * 2, e = (a, g) => [pond.x + Math.cos(a) * (pond.a + g), pond.z + Math.sin(a) * (pond.b + g)];
      const [p0, p1, p2, p3] = [e(a0, 0), e(a1, 0), e(a1, 1.2), e(a0, 1.2)];
      G.quad([p0[0], 0.45, p0[1]], [p1[0], 0.45, p1[1]], [p2[0], 0.45, p2[1]], [p3[0], 0.45, p3[1]], [0, 1, 0], rim);
      G.quad([p3[0], 0.02, p3[1]], [p2[0], 0.02, p2[1]], [p2[0], 0.45, p2[1]], [p3[0], 0.45, p3[1]], [Math.cos((a0 + a1) / 2), 0, Math.sin((a0 + a1) / 2)], rim);
      G.quad([p0[0], 0.1, p0[1]], [p1[0], 0.1, p1[1]], [p1[0], 0.45, p1[1]], [p0[0], 0.45, p0[1]], [-Math.cos((a0 + a1) / 2), 0, -Math.sin((a0 + a1) / 2)], rim);
      const c0 = [pond.x, 0.12, pond.z];
      G.quad(c0, [p0[0], 0.12, p0[1]], [p1[0], 0.12, p1[1]], c0, [0, 1, 0], [0.16, 0.36, 0.42]);
      FP_COL.push([p0[0], p0[1], p1[0], p1[1], 0, 0.9]);
    }
    for (let k = 0; k < 18; k++) {
      const a = k * 2.4, r = 0.25 + ((k * 0.37) % 0.7), x = pond.x + Math.cos(a) * pond.a * r, z = pond.z + Math.sin(a) * pond.b * r, s = 0.55 + (k % 3) * 0.15;
      G.quad([x - s, 0.14, z - s], [x + s, 0.14, z - s], [x + s, 0.14, z + s], [x - s, 0.14, z + s], [0, 1, 0], [0.22, 0.5, 0.2]);
      if (k % 3 === 0) cbox(x, z, 1, 0, 0.14, 0.14, 0.14, 0.4, [0.95, 0.45, 0.65]);   // a lotus flower
    }
  }
  // flower arches over the walk, and the gate on the road side with the park's name
  const glow = new Geo(false), steel = [0.25, 0.27, 0.3];
  const tube = (a, b, r, col, Gg = G) => { const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l = Math.hypot(...d) || 1, n = Math.abs(d[1] / l) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    const p = [d[1] * n[2] - d[2] * n[1], d[2] * n[0] - d[0] * n[2], d[0] * n[1] - d[1] * n[0]], pl = Math.hypot(...p), u = p.map((v) => v / pl * r), w = [(d[1] * u[2] - d[2] * u[1]) / l, (d[2] * u[0] - d[0] * u[2]) / l, (d[0] * u[1] - d[1] * u[0]) / l];
    for (let k = 0; k < 4; k++) { const s0 = [[1, 0], [0, 1], [-1, 0], [0, -1]][k], s1 = [[1, 0], [0, 1], [-1, 0], [0, -1]][(k + 1) % 4], o = (pt, s) => [pt[0] + u[0] * s[0] + w[0] * s[1], pt[1] + u[1] * s[0] + w[1] * s[1], pt[2] + u[2] * s[0] + w[2] * s[1]];
      Gg.quad(o(a, s0), o(b, s0), o(b, s1), o(a, s1), [u[0] * (s0[0] + s1[0]) + w[0] * (s0[1] + s1[1]), u[1] * (s0[0] + s1[0]) + w[1] * (s0[1] + s1[1]), u[2] * (s0[0] + s1[0]) + w[2] * (s0[1] + s1[1])], col); } };
  const bloom = (x, y, z, r, col, Gg = glow) => { const k = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
    for (const [a, b, c] of [[0, 2, 4], [2, 1, 4], [1, 3, 4], [3, 0, 4], [2, 0, 5], [1, 2, 5], [3, 1, 5], [0, 3, 5]]) { const P3 = (i) => [x + k[i][0] * r, y + k[i][1] * r, z + k[i][2] * r];
      const n = [(k[a][0] + k[b][0] + k[c][0]), (k[a][1] + k[b][1] + k[c][1]), (k[a][2] + k[b][2] + k[c][2])]; Gg.quad(P3(a), P3(b), P3(c), P3(c), n, col); } };
  for (const az of [z0 + 52, (z0 + z1) / 2 - 40, z1 - 55]) {
    const w = walkX(az); if (w == null) continue;
    for (let k = 0; k <= 12; k++) {
      const a = (k / 12) * Math.PI, x = w + Math.cos(a) * 2.4, y = Math.sin(a) * 3.4;
      if (k < 12) { const a2 = ((k + 1) / 12) * Math.PI; tube([x, y, az], [w + Math.cos(a2) * 2.4, Math.sin(a2) * 3.4, az], 0.06, steel); }
      bloom(x, y, az, 0.28, FL[(k + Math.round(az)) % FL.length].toArray());
    }
    for (const sd of [-1, 1]) PROP_COL.circ.push([w + sd * 2.4, az, 0.14, 3.4]);
  }
  // glowing flower lamps along the walk: a stem and a flower head that lights up after dark
  for (let z = z0 + 8; z < z1 - 6; z += 8) {
    const w = walkX(z); if (w == null) continue;
    for (const sd of [-1, 1]) { const x = w + sd * 2.4; if (!inside(x, z)) continue; PROP_COL.circ.push([x, z, 0.16, 1.9]); tube([x, 0, z], [x, 1.5, z], 0.04, [0.2, 0.45, 0.2]); bloom(x, 1.72, z, 0.34, FL[(Math.round(z / 8) + (sd > 0 ? 3 : 0)) % FL.length].toArray()); }
  }
  // the walk's edges lit with a warm strip, end to end
  for (let z = z0 + 2; z < z1 - 2; z += 2) {
    const w0 = walkX(z), w1 = walkX(z + 2); if (w0 == null || w1 == null || !inside(w0, z) || !inside(w1, z + 2)) continue;
    for (const sd of [-1, 1]) {
      const a = w0 + sd * 1.85, b = w1 + sd * 1.85;
      glow.quad([a - 0.11, 0.08, z], [b - 0.11, 0.08, z + 2], [b + 0.11, 0.08, z + 2], [a + 0.11, 0.08, z], [0, 1, 0], [1, 0.72, 0.38]);
    }
  }
  // a big lotus in the middle of the pond: two rings of pink petals round a golden heart
  if (pond) for (const [n, r, tilt, h, col] of [[8, 1.5, 0.55, 0.55, [1, 0.45, 0.7]], [8, 0.9, 0.95, 0.75, [1, 0.62, 0.82]]]) for (let k = 0; k < n; k++) {
    const a = (k + (r < 1 ? 0.5 : 0)) / n * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a), px = -sa, pz = ca, w = r * 0.32;
    const base = [pond.x + ca * 0.25, 0.2, pond.z + sa * 0.25], tip = [pond.x + ca * r, 0.2 + h + Math.sin(tilt) * 0.2, pond.z + sa * r];
    const midp = [pond.x + ca * r * 0.55, 0.2 + h * 0.5, pond.z + sa * r * 0.55];
    glow.quad(base, [midp[0] + px * w, midp[1], midp[2] + pz * w], tip, [midp[0] - px * w, midp[1], midp[2] - pz * w], [ca * 0.4, 0.9, sa * 0.4], col);
  }
  if (pond) bloom(pond.x, 0.45, pond.z, 0.35, [1, 0.8, 0.25]);
  // the gate: two pillars and a lintel on the road side, the name in Gujarati and English
  const gz = (z0 + z1) / 2 - 70, gs = span(gz);
  let gate = null;
  if (gs) {
    const gx = gs[0] + 1.5;
    for (const sd of [-1, 1]) cbox(gx, gz + sd * 3.2, 1, 0, 0.45, 0.45, 0, 4.2, [0.86, 0.8, 0.68]);
    cbox(gx, gz, 0, 1, 3.8, 0.4, 3.5, 4.4, [0.86, 0.8, 0.68]);
    for (const sd of [-1, 1]) FP_COL.push([gx - 0.45, gz + sd * 3.2 - 0.45, gx + 0.45, gz + sd * 3.2 - 0.45, 0, 4], [gx - 0.45, gz + sd * 3.2 + 0.45, gx + 0.45, gz + sd * 3.2 + 0.45, 0, 4]);
    const c = document.createElement('canvas'); c.width = 1024; c.height = 160; const g2 = c.getContext('2d');
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    const draw = () => {
      g2.fillStyle = '#1f6b3a'; g2.fillRect(0, 0, 1024, 160); g2.fillStyle = '#ffd166'; g2.textAlign = 'center';
      g2.font = '800 62px "Noto Sans Gujarati", sans-serif'; g2.fillText('રિવરફ્રન્ટ ફ્લાવર પાર્ક', 512, 70, 980);
      g2.font = '700 44px "Barlow Condensed", Arial, sans-serif'; g2.fillStyle = '#ffffff'; g2.fillText('RIVERFRONT FLOWER PARK', 512, 134, 980);
      t.needsUpdate = true;
    };
    draw(); document.fonts.load('800 62px "Noto Sans Gujarati"').then(draw).catch(() => {});
    for (const sd of [-1, 1]) {
      const pl = new THREE.Mesh(new THREE.PlaneGeometry(7.2, 1.12), new THREE.MeshBasicMaterial({ map: t, toneMapped: false }));
      pl.position.set(gx + sd * 0.42, 3.95, gz); pl.rotation.y = sd < 0 ? -Math.PI / 2 : Math.PI / 2; pl.renderOrder = 10; group.ground.add(pl);
    }
    gate = [gx, gz];
  }
  const GM = new THREE.MeshLambertMaterial({ vertexColors: true });
  const m = G.mesh(GM); m.renderOrder = 10; group.ground.add(m);
  const LM = new THREE.MeshLambertMaterial({ vertexColors: true, emissive: 0xffffff, emissiveIntensity: 0, side: THREE.DoubleSide });
  LM.userData.glow = 1.7; NIGHT_GLOW.push(LM);
  LM.onBeforeCompile = (sh) => { sh.fragmentShader = sh.fragmentShader.replace('vec3 totalEmissiveRadiance = emissive;', 'vec3 totalEmissiveRadiance = emissive * vColor;'); };
  LM.customProgramCacheKey = () => 'parkglow';
  LM.emissiveIntensity = LM.userData.glow * (tod.night || 0);
  const lm = glow.mesh(LM); lm.renderOrder = 10; lm.castShadow = false; group.ground.add(lm);
  PLACES.push({ name: 'Riverfront Flower Park', test: (x, z, y) => Math.abs(y || 0) < 1 && x > x0 && x < x1 && z > z0 && z < z1 && inT(x, z) && !promAt(x, z) });
  FLOWER = { x0, x1, z0, z1, pond, gate, walkX };
}
let FLOWER = null;
const FP_COL = [];   // walls: the pond's rim, the gate's pillars

// roads
let ROADS; // decoded road data for lookup
// flyover and bridge decks: the data gives a height every ~7 m to the nearest 10 cm, so a ramp's slope jumped between about
// 3% and 8% every few metres and went flat in one step at the top: riding or running over one was a string of small bumps
// and a jolt at the crest. Each deck, followed through the pieces it is mapped in, is smoothed once (a 20 m running mean,
// the ends held where they meet the road or another deck), and everything uses the smoothed heights: the deck you see,
// what you walk and ride on, and the traffic
function smoothDecks(n, br, lens, start, xy, zp) {
  const key = (k) => Math.round(xy[k * 2] * 4) + ',' + Math.round(xy[k * 2 + 1] * 4), ends = new Map();
  for (let i = 0; i < n; i++) if (br[i] && lens[i] > 1) for (const e of [0, 1]) {
    const k = key(e ? start[i] + lens[i] - 1 : start[i]); let L = ends.get(k); if (!L) ends.set(k, (L = [])); L.push([i, e]);
  }
  const next = (i, e) => { const L = ends.get(key(e ? start[i] + lens[i] - 1 : start[i])); return L && L.length === 2 ? L.find(([j]) => j !== i) : null; };
  const done = new Uint8Array(n), W = 8;
  for (let i0 = 0; i0 < n; i0++) {
    if (!br[i0] || lens[i0] < 2 || done[i0]) continue;
    // walk back to the start of this chain, then forward through it
    let [i, e] = [i0, 0], guard = 0;
    for (let q = next(i, e); q && !done[q[0]] && q[0] !== i0 && guard++ < 500; q = next(i, e)) { i = q[0]; e = 1 - q[1]; }
    const idx = [], chain = []; let ci = i, fwd = e === 0; guard = 0;
    for (;;) {
      done[ci] = 1; chain.push(ci);
      const a = start[ci], c = lens[ci];
      for (let j = 0; j < c; j++) { const k = fwd ? a + j : a + c - 1 - j; if (idx.length && j === 0) continue; idx.push(k); }
      const q = next(ci, fwd ? 1 : 0); if (!q || done[q[0]] || guard++ > 500) break;
      ci = q[0]; fwd = q[1] === 0;
      // the shared point: written to both pieces below
    }
    const m = idx.length; if (m < 3) continue;
    const S = new Float64Array(m), H = new Float64Array(m);
    for (let t = 0; t < m; t++) { H[t] = zp[idx[t]]; if (t) S[t] = S[t - 1] + Math.hypot(xy[idx[t] * 2] - xy[idx[t - 1] * 2], xy[idx[t] * 2 + 1] - xy[idx[t - 1] * 2 + 1]) * 0.5; }
    const Lt = S[m - 1], Wb = 14; if (Lt < 3 * Wb) continue;
    // the profile sampled every metre (held level past the ends), a running mean over 2W + 1 m taken twice, read back at each point
    const pad = 2 * W, ns = Math.ceil(Lt) + 2 * pad + 1, sam = new Float64Array(ns);
    for (let k = 0, t = 0; k < ns; k++) {
      const u = clamp(k - pad, 0, Lt); while (t < m - 2 && S[t + 1] < u) t++;
      const f = S[t + 1] > S[t] ? clamp((u - S[t]) / (S[t + 1] - S[t]), 0, 1) : 0; sam[k] = H[t] + (H[t + 1] - H[t]) * f;
    }
    const box = (A) => { const pre = new Float64Array(ns + 1), B = new Float64Array(ns); for (let k = 0; k < ns; k++) pre[k + 1] = pre[k] + A[k];
      for (let k = 0; k < ns; k++) { const k0 = Math.max(0, k - W), k1 = Math.min(ns - 1, k + W); B[k] = (pre[k1 + 1] - pre[k0]) / (k1 - k0 + 1); } return B; };
    const sm = box(box(sam)), f = (u) => { const x = clamp(u + pad, 0, ns - 1), k = Math.min(ns - 2, Math.floor(x)); return sm[k] + (sm[k + 1] - sm[k]) * (x - k); };
    const fd = (u) => f(u + 0.5) - f(u - 0.5);
    // the ends: back to the height they meet, and where that is the road (at grade), level there; a cubic blend over Wb metres
    const h00 = (t) => 2 * t * t * t - 3 * t * t + 1, h10 = (t) => t * t * t - 2 * t * t + t;
    const d0 = H[0] - f(0), q0 = H[0] < 0.3 ? -fd(0) : 0, d1 = H[m - 1] - f(Lt), q1 = H[m - 1] < 0.3 ? fd(Lt) : 0;
    for (let t = 0; t < m; t++) {
      const u = S[t]; let v = f(u);
      if (u < Wb) { const x = u / Wb; v += d0 * h00(x) + q0 * Wb * h10(x); }
      if (Lt - u < Wb) { const x = (Lt - u) / Wb; v += d1 * h00(x) + q1 * Wb * h10(x); }
      zp[idx[t]] = Math.max(0, v);
    }
    // a point two pieces share is stored once per piece: copy the chain's value to the other piece's copy
    for (let c = 0; c + 1 < chain.length; c++) {
      const A = chain[c], B = chain[c + 1];
      for (const ea of [start[A], start[A] + lens[A] - 1]) for (const eb of [start[B], start[B] + lens[B] - 1]) if (key(ea) === key(eb)) zp[eb] = zp[ea];
    }
  }
}
function buildRoads() {
  const r = new Reader(BUF.roads);
  const n = r.u32(), np = r.u32(), nj = r.u32();
  const cls = r.arr(Uint8Array, n), br = r.arr(Uint8Array, n), hw = r.arr(Uint8Array, n), sw = r.arr(Uint8Array, n);
  const name = r.arr(Uint16Array, n), lens = r.arr(Uint16Array, n);
  const xyi = r.arr(Int32Array, np * 2);
  const xy = new Float32Array(np * 2); for (let k = 0; k < np * 2; k++) xy[k] = xyi[k] / 10;   // half-metre units, 5 cm precision
  const jxy = r.arr(Int16Array, nj * 2), jr = r.arr(Uint8Array, nj), jhw = r.arr(Uint8Array, nj), jcls = r.arr(Uint8Array, nj);
  const start = new Uint32Array(n + 1); for (let i = 0; i < n; i++) start[i + 1] = start[i] + lens[i];
  let nz = 0; for (let i = 0; i < n; i++) if (br[i]) nz += lens[i];
  const zz = r.arr(Uint8Array, nz);
  const pmask = r.arr(Uint8Array, np * 2);
  const rflag = r.arr(Uint8Array, n), bclr = r.arr(Uint8Array, n);
  const zp = new Float32Array(np); { let zo2 = 0; for (let i = 0; i < n; i++) if (br[i]) { for (let j = 0; j < lens[i]; j++) zp[start[i] + j] = zz[zo2 + j] / 10; zo2 += lens[i]; } }
  smoothDecks(n, br, lens, start, xy, zp);
  ROADS = { n, cls, br, hw, sw, name, lens, xy, start, flag: rflag, bclr, zp, pmask };
  const SEG = 12;
  let nv = np * 2 + nj * (SEG + 1), ni = 0;
  for (let i = 0; i < n; i++) ni += (lens[i] - 1) * 6;
  ni += nj * SEG * 3;
  const pos = new Float32Array(nv * 2), aR = new Float32Array(nv * 4), aM = new Float32Array(nv), idx = new Uint32Array(ni);
  let v = 0, q = 0;
  // junction discs first (so ribbons draw over them in the same pass)
  for (let k = 0; k < nj; k++) {
    const x = jxy[k * 2] * 0.5, z = jxy[k * 2 + 1] * 0.5, R = jr[k] / 10, H = jhw[k] / 10, c = jcls[k];
    const vb = v;
    pos[v * 2] = x; pos[v * 2 + 1] = z; aR.set([0, -1000, H, c], v * 4); v++;
    for (let s = 0; s < SEG; s++) {
      const a = (s / SEG) * Math.PI * 2;
      pos[v * 2] = x + Math.cos(a) * R; pos[v * 2 + 1] = z + Math.sin(a) * R; aR.set([R, -1000, H, c], v * 4); v++;
    }
    for (let s = 0; s < SEG; s++) { idx[q++] = vb; idx[q++] = vb + 1 + ((s + 1) % SEG); idx[q++] = vb + 1 + s; }
  }
  const qDisc = q;
  // map canvas: roads by class
  const mapW = [0.7, 0.9, 1.0, 1.6, 1.4, 2.0, 2.4, 1.6, 3.0, 3.4];
  const mapC = ['#6c7179', '#7d828a', '#868b93', '#a9adb3', '#b3b6bb', '#c4c7cc', '#d6d8db', '#c4c7cc', '#e9c46a', '#f0a94b'];
  const decks = []; let zo = 0;
  for (let i = 0; i < n; i++) {
    const L = lens[i], p = start[i], c = cls[i];
    const H = hw[i] / 10, mappedEdge = H + sw[i] / 10;
    if (br[i]) { decks.push({ p, L, c, H, O: mappedEdge, z: zp.subarray(p, p + L) }); zo += L; continue; }
    // Older road files carry narrow inferred sidewalks. Continue paving into the outer
    // furnishing strip on urban streets. Lanes, signals, traffic and collision use the original width.
    const O = H + Math.max(sw[i] / 10, c >= 5 ? 3.05 : c === 3 ? 1.85 : 0);
    const vb = v; let s = 0;
    for (let j = 0; j < L; j++) {
      const x = xy[(p + j) * 2] * 0.5, z = xy[(p + j) * 2 + 1] * 0.5;
      if (j > 0) s += Math.hypot(x - xy[(p + j - 1) * 2] * 0.5, z - xy[(p + j - 1) * 2 + 1] * 0.5);
      const [nx, nz, ml] = miter(xy, p, L, j, 0.5);
      const w = c + (br[i] ? 16 : 0) + (rflag[i] & 1 ? 32 : 0);
      pos[v * 2] = x + nx * O * ml; pos[v * 2 + 1] = z + nz * O * ml; aR[v * 4] = O; aR[v * 4 + 1] = s; aR[v * 4 + 2] = H; aR[v * 4 + 3] = w; aM[v] = pmask[(p + j) * 2] & 1; v++;
      pos[v * 2] = x - nx * O * ml; pos[v * 2 + 1] = z - nz * O * ml; aR[v * 4] = -O; aR[v * 4 + 1] = s; aR[v * 4 + 2] = H; aR[v * 4 + 3] = w; aM[v] = pmask[(p + j) * 2 + 1] & 1; v++;
    }
    for (let j = 0; j < L - 1; j++) { const b = vb + j * 2; idx[q++] = b; idx[q++] = b + 1; idx[q++] = b + 2; idx[q++] = b + 1; idx[q++] = b + 3; idx[q++] = b + 2; }
  }
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < n; i++) {
      const c = cls[i]; if ((pass === 0) !== (c < 3)) continue;
      const L = lens[i], p = start[i];
      mapCtx.strokeStyle = mapC[c]; mapCtx.lineWidth = mapW[c]; mapCtx.lineCap = 'round'; mapCtx.lineJoin = 'round';
      mapCtx.beginPath();
      for (let j = 0; j < L; j++) { const [mx, mz] = mapXY(xy[(p + j) * 2] * 0.5, xy[(p + j) * 2 + 1] * 0.5); j ? mapCtx.lineTo(mx, mz) : mapCtx.moveTo(mx, mz); }
      mapCtx.stroke();
    }
  }
  // culled tiles: junction discs first, then the ribbons, for each of the two passes (kerb, then asphalt + markings)
  const P2 = pos.subarray(0, v * 2), RA = { aR: new THREE.BufferAttribute(aR.subarray(0, v * 4), 4), aM: new THREE.BufferAttribute(aM.subarray(0, v), 1) };
  for (const m of flatTiles(P2, RA, idx.subarray(0, qDisc), [[ROAD0, 4], [ROAD1, 5]])) group.ground.add(m);
  for (const m of flatTiles(P2, RA, idx.subarray(qDisc, q), [[ROAD0, 4.1], [ROAD1, 5.1]])) group.ground.add(m);
  buildDecks(decks, xy);
  buildRoadIndex();
}

function deckUnder(sx, sy) {
  if (!DECKIDX) return -1;
  ndc.set((sx / VW()) * 2 - 1, -(sy / VH()) * 2 + 1);
  raycaster.setFromCamera(ndc, cam);
  const o = raycaster.ray.origin, d = raycaster.ray.direction; const t = (6.5 - o.y) / d.y;
  const x = o.x + d.x * t, z = o.z + d.z * t;
  const ca = Math.floor(x / 40), cb = Math.floor(z / 40); let best = 1e9, id = -1;
  for (let a = ca - 1; a <= ca + 1; a++) for (let b = cb - 1; b <= cb + 1; b++) {
    const arr = DECKIDX.get(a * 100003 + b); if (!arr) continue;
    for (let k = 0; k < arr.length; k += 6) {
      const x0 = arr[k], z0 = arr[k + 1], x1 = arr[k + 2], z1 = arr[k + 3], O = arr[k + 4];
      const dx = x1 - x0, dz = z1 - z0, L2 = dx * dx + dz * dz || 1, u = clamp(((x - x0) * dx + (z - z0) * dz) / L2, 0, 1);
      const dd = Math.hypot(x - (x0 + u * dx), z - (z0 + u * dz)) - O;
      if (dd < 1.5 && dd < best) { best = dd; id = arr[k + 5]; }
    }
  }
  return id;
}

// spatial index for "which street am I on"
const RCELL = 80; let rIndex;
function buildRoadIndex() {
  rIndex = new Map();
  const { n, xy, start } = ROADS;
  for (let i = 0; i < n; i++) {
    for (let j = start[i]; j < start[i + 1] - 1; j++) {
      const x0 = xy[j * 2] * 0.5, z0 = xy[j * 2 + 1] * 0.5, x1 = xy[j * 2 + 2] * 0.5, z1 = xy[j * 2 + 3] * 0.5;
      const cx0 = Math.floor(Math.min(x0, x1) / RCELL), cx1 = Math.floor(Math.max(x0, x1) / RCELL);
      const cz0 = Math.floor(Math.min(z0, z1) / RCELL), cz1 = Math.floor(Math.max(z0, z1) / RCELL);
      for (let a = cx0; a <= cx1; a++) for (let b = cz0; b <= cz1; b++) {
        const key = a * 100003 + b; let arr = rIndex.get(key); if (!arr) rIndex.set(key, (arr = [])); arr.push(i, j);
      }
    }
  }
}
// how far (x, z) stands from the edge of the nearest road surface, any road (negative: on it). skip: a road to leave out;
// brPad: flyovers and bridges count that much wider (a tall thing must not come up through a deck)
function roadClearance(x, z, skip = -1, brPad = 0) {
  if (!rIndex) return 1e9;
  const { xy, hw, br } = ROADS; let best = 1e9;
  const ca = Math.floor(x / RCELL), cb = Math.floor(z / RCELL);
  for (let a = ca - 1; a <= ca + 1; a++) for (let b = cb - 1; b <= cb + 1; b++) {
    const arr = rIndex.get(a * 100003 + b); if (!arr) continue;
    for (let t = 0; t < arr.length; t += 2) {
      const i = arr[t], j = arr[t + 1]; if (i === skip) continue;
      const x0 = xy[j * 2] * 0.5, z0 = xy[j * 2 + 1] * 0.5, dx = xy[j * 2 + 2] * 0.5 - x0, dz = xy[j * 2 + 3] * 0.5 - z0, L2 = dx * dx + dz * dz || 1;
      const u = clamp(((x - x0) * dx + (z - z0) * dz) / L2, 0, 1), d = Math.hypot(x - x0 - u * dx, z - z0 - u * dz) - hw[i] / 10 - (br[i] ? brPad : 0);
      if (d < best) best = d;
    }
  }
  return best;
}
function nearestRoad(x, z) {
  const { xy, hw, name, cls } = ROADS; let best = 1e9, bi = -1;
  const ca = Math.floor(x / RCELL), cb = Math.floor(z / RCELL);
  for (let a = ca - 1; a <= ca + 1; a++) for (let b = cb - 1; b <= cb + 1; b++) {
    const arr = rIndex.get(a * 100003 + b); if (!arr) continue;
    for (let t = 0; t < arr.length; t += 2) {
      const i = arr[t], j = arr[t + 1];
      const x0 = xy[j * 2] * 0.5, z0 = xy[j * 2 + 1] * 0.5, x1 = xy[j * 2 + 2] * 0.5, z1 = xy[j * 2 + 3] * 0.5;
      const dx = x1 - x0, dz = z1 - z0; const L2 = dx * dx + dz * dz || 1;
      const u = clamp(((x - x0) * dx + (z - z0) * dz) / L2, 0, 1);
      let d = Math.hypot(x - (x0 + u * dx), z - (z0 + u * dz)) - hw[i] / 10;
      if (name[i] === 65535) d += 12; // prefer named roads nearby
      if (d < best) { best = d; bi = i; }
    }
  }
  return best < 45 ? bi : -1;
}

// ---------------------------------------------------------------- chunks
function chunkOrigin(cx, cy) { return [(cx + 0.5) * META.chunk, -(cy + 0.5) * META.chunk]; }

// ---------------------------------------------------------------- streaming (on foot): only the chunks round you
// GTA-style: on foot nothing city-wide is downloaded for buildings, cell houses, rooftop props or trees. Each 1 km chunk
// within ~1.6 km of you is fetched from its own small file (data/s/<cx>_<cy>.bin, ~15 KB on average), meshed one
// chunk a frame, and dropped again once you are ~2.6 km away; fog closes the view before the edge.
const STREAM = !!(CFG.walk && CFG.start);
const LAYER_AT = { bld: ['bo', 'bl'], cells: ['co', 'cl'], props: ['po', 'pl'], trees: ['to', 'tl'] };
function chBuf(ch, k) {   // [buffer, offset] of a chunk's slice of a layer, or null
  const [o, l] = LAYER_AT[k]; if (!ch[l]) return null;
  if (STREAM) return ch.sd && ch.sd[k] ? [ch.sd[k], 0] : null;
  return BUF[k] ? [BUF[k], ch[o]] : null;
}
const STR = { grid: new Map(), resident: new Set(), busy: 0, want: viewDistance + 530, drop: viewDistance + 1150, pend: [] };
const PERF = { blocks: 0, dress: 0, col: 0, cells: 0 };   // slowest of each (ms), for tuning
async function loadChunk(ch) {
  ch.sdLoading = true; STR.busy++;
  try {
    const v = META.build ? `?v=${META.build}` : '';
    const res = await fetch(`data/s/${ch.cx}_${ch.cy}.bin${v}`); if (!res.ok) throw new Error(res.status);
    let ab = await res.arrayBuffer(); const u8 = new Uint8Array(ab);
    if (u8[0] === 0x1f && u8[1] === 0x8b) ab = await new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    const dv = new DataView(ab), sd = {}; let o = 16;
    ['bld', 'cells', 'props', 'trees'].forEach((k, i) => { const L = dv.getUint32(i * 4, true); sd[k] = L ? ab.slice(o, o + L) : null; o += L; });
    ch.sd = sd; ch.sdFail = 0; STR.resident.add(ch); ch.wS = null; STR.pend.push(ch); dirty = true;
    if (Math.abs(ch.ox - WCOL.cx) < 500 + WCOL.R && Math.abs(ch.oz - WCOL.cz) < 500 + WCOL.R) WCOL.soon = true;   // its walls go in on the next rebuild (a few frames)
  } catch (e) {
    ch.sdFail = (ch.sdFail || 0) + 1;
    ch.retryAfter = performance.now() + Math.min(60000, 1000 * 2 ** Math.min(ch.sdFail, 6));
  }
  finally { ch.sdLoading = false; STR.busy--; }
}
function unloadChunk(ch) {
  for (const m of ch.reg.concat(ch.blk)) { group.bld.remove(m); m.geometry.dispose(); }
  ch.reg = []; ch.blk = []; ch.blocks = false; ch.blkJob = null; disposeNear(ch);
  STR.resident.delete(ch); ch.sd = null; ch.wS = null; ch.tcol = null;
  // the collision grid only needs redoing if the chunk was within its reach (far chunks drop out all the time as you move,
  // and each forced a full rebuild there and then)
  if (Math.abs(ch.ox - WCOL.cx) < 500 + WCOL.R && Math.abs(ch.oz - WCOL.cz) < 500 + WCOL.R) WCOL.stale = true;
}
// ---- buildings modelled on their own instead of as survey blocks. The survey footprint stays solid (collision); only
// its drawing (walls, parapet, street dress) is replaced by the model, built on the same footprint.
const BESPOKE_BLD = [
  // Chinubhai Centre (Hasmukh C. Patel, 1980-84), at the foot of the Patang tower: showrooms below, offices above, and
  // the river (east) side stepped back floor by floor into shaded terrace gardens
  { x: -312, z: 957, r: 22, minFl: 8, need: 'patang', build: buildChinubhai },
  { x:-178.8, z:946.15, r:.85, minFl:1, need:'patang', cell:true, build:buildRiverPavilion },
];
// open squares carved out of the survey: a building whose middle (or most of its outline) falls inside one is neither
// drawn nor solid (S.bes[b] = 255). Manek Chowk's night food market fills one.
const CLEAR_AREAS = [];
function markBespoke(S, ox, oz) {   // S.bes[b] = 1 + index into BESPOKE_BLD; S.besRing[b] = the outline in metres
  if (S.bes !== undefined) return S;
  S.bes = null;
  const list = BESPOKE_BLD.filter((o) => CFG.landmarks.includes(o.need) && Math.abs(o.x - ox) < 600 + o.r && Math.abs(o.z - oz) < 600 + o.r);
  const clr = CLEAR_AREAS.filter((o) => Math.abs(o.x - ox) < 600 + o.r && Math.abs(o.z - oz) < 600 + o.r);
  if (!list.length && !clr.length) return S;
  let rr = 0, pp = 0;
  for (let b = 0; b < S.n; b++) {
    const m = S.rl[rr]; let cx = 0, cz = 0;
    for (let j = 0; j < m; j++) { cx += S.abs[(pp + j) * 2]; cz += S.abs[(pp + j) * 2 + 1]; }
    cx = ox + cx / m * 0.1; cz = oz + cz / m * 0.1;
    if (clr.length) {
      let hit = clr.some((o) => o.inside(cx, cz));
      // or any corner, or the middle of any wall, reaching into it (a building half in the square would stand in the stalls)
      for (let j = 0; j < m && !hit; j++) {
        const ax = ox + S.abs[(pp + j) * 2] * 0.1, az = oz + S.abs[(pp + j) * 2 + 1] * 0.1, k2 = (j + 1) % m, bx = ox + S.abs[(pp + k2) * 2] * 0.1, bz = oz + S.abs[(pp + k2) * 2 + 1] * 0.1;
        hit = clr.some((o) => o.inside(ax, az) || o.inside((ax + bx) / 2, (az + bz) / 2));
      }
      if (hit) { if (!S.bes) { S.bes = new Uint8Array(S.n); S.besRing = {}; } S.bes[b] = 255; for (let k2 = 0; k2 < S.rc[b]; k2++) pp += S.rl[rr++]; continue; }
    }
    const k = list.findIndex((o) => Math.hypot(cx - o.x, cz - o.z) < o.r && S.floors[b] >= o.minFl);
    if (k >= 0) {
      if (!S.bes) { S.bes = new Uint8Array(S.n); S.besRing = {}; }
      S.bes[b] = BESPOKE_BLD.indexOf(list[k]) + 1;
      S.besRing[b] = Array.from({ length: m }, (_, j) => [ox + S.abs[(pp + j) * 2] * 0.1, oz + S.abs[(pp + j) * 2 + 1] * 0.1]);
    }
    for (let k2 = 0; k2 < S.rc[b]; k2++) pp += S.rl[rr++];
  }
  return S;
}
function clipHalf(poly, ax, az, c) {   // the part of a polygon where x * ax + z * az <= c (Sutherland-Hodgman, one plane)
  const out = [], d = (p) => p[0] * ax + p[1] * az - c;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], da = d(a), db = d(b);
    if (da <= 0) out.push(a);
    if ((da < 0) !== (db < 0) && da !== db) { const t = da / (da - db); out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
  }
  return out;
}
// Small representative visitor pavilion on the one-storey survey footprint beside the food court.
let pavilionMaterial;
function buildRiverPavilion(ring, floors) {
  const G=new Geo(false), ux0=ring[1][0]-ring[0][0], uz0=ring[1][1]-ring[0][1], l=Math.hypot(ux0,uz0);
  const ux=ux0/l, uz=uz0/l, cx=ring.reduce((v,p)=>v+p[0],0)/ring.length, cz=ring.reduce((v,p)=>v+p[1],0)/ring.length;
  const a=Math.max(...ring.map(([x,z])=>Math.abs((x-cx)*ux+(z-cz)*uz))), b=Math.max(...ring.map(([x,z])=>Math.abs(-(x-cx)*uz+(z-cz)*ux)));
  const height=floors*3.1+.5, buff=C255(194,178,145), stone=C255(118,111,96), teal=C255(48,78,72), wood=C255(146,105,67);
  cbox(G,cx,cz,ux,uz,a,b,0,.29,stone);
  cbox(G,cx,cz,ux,uz,Math.max(.15,a-.37),Math.max(.15,b-.37),.29,height-.18,C255(85,86,71));
  // Edge piers carry a floating roof. The glazed walls sit back under its shade.
  const roofPoint=(u,v,h)=>[cx+u*ux-v*uz,h,cz+u*uz+v*ux];
  for(const i of [-1,1])for(const j of [-1,1]){
    const p=roofPoint(i*(a-.13),j*(b-.13),0);
    cbox(G,p[0],p[2],ux,uz,.14,.14,.28,height-.19,buff);
  }
  const nr=6,run=b+.51, gutters=C255(83,96,88), rafters=C255(121,90,61);
  const roofH=(v)=>height+.10+.44*(Math.abs(v)/run);
  for(const side of [-1,1]){
    for(let i=0;i<nr;i++){
      const u0=-(a+.55)+(a+.55)*2*i/nr,u1=-(a+.55)+(a+.55)*2*(i+1)/nr;
      const v0=side*.11,v1=side*run;
      const pt=(u,v,off)=>roofPoint(u,v,roofH(v)+off);
      G.quad(pt(u0,v0,0),pt(u1,v0,0),pt(u1,v1,0),pt(u0,v1,0),[0,1,0],i%2?C255(155,157,134):C255(163,164,139));
      G.quad(pt(u0,v0,-.085),pt(u1,v0,-.085),pt(u1,v1,-.085),pt(u0,v1,-.085),[0,-1,0],rafters);
      G.quad(pt(u0,v1,-.085),pt(u1,v1,-.085),pt(u1,v1,0),pt(u0,v1,0),[-uz*side,0,ux*side],gutters);
      for(const uu of i===0?[u0,u1]:[u1]){
        const p=roofPoint(uu,side*(b-.12),0);
        cbox(G,p[0],p[2],ux,uz,.051,.07,height-.03,roofH(b-.12)-.07,rafters);
        G.quad(pt(uu,v0,-.085),pt(uu,v0,0),pt(uu,v1,0),pt(uu,v1,-.085),[ux,0,uz],rafters);
      }
    }
  }
  cbox(G,cx,cz,ux,uz,a+.22,b+.22,height-.23,height-.14,teal);
  cbox(G,cx,cz,ux,uz,a+.26,b+.26,height-.14,height,C255(166,157,133));
  const labels=[];
  for(let j=0;j<ring.length;j++){
    const p=ring[j], q=ring[(j+1)%ring.length], x=(p[0]+q[0])*.5, z=(p[1]+q[1])*.5;
    const dx=q[0]-p[0], dz=q[1]-p[1], width=Math.hypot(dx,dz), u=dx/width, w=dz/width;
    let nx=-w,nz=u; if((x-cx)*nx+(z-cz)*nz<0){nx=-nx;nz=-nz;}
    // The sign face's local X is screen-right to a person standing outside.
    const rx=nz,rz=-nx;
    const box=(off,depth,hw,hd,y0,y1,col)=>cbox(G,x+rx*off+nx*depth,z+rz*off+nz*depth,rx,rz,hw,hd,y0,y1,col);
    const glass=C255(69,101,103), edge=C255(75,79,66);
    const extent=width*.40;
    box(0,-.23,extent,.05,.36,2.54,teal);
    box(0,-.169,extent-.055,.012,.44,2.44,glass);
    box(0,-.03,extent+.13,.20,.38,.47,stone);
    box(0,.21,extent+.23,.49,2.49,2.59,teal);
    for(let i=-1;i<=1;i++) box(i*(extent-.03),-.145,.035,.035,.44,2.44,edge);
    box(0,-.19,extent+.14,.045,2.47,height-.20,buff);
    for(const side of [-1,1]) box(side*(extent+.10),.018,.10,.14,.29,height-.20,buff);
    box(0,-.139,extent,.032,2.08,2.14,teal);
    if(nx>0 || nz>0){
      // Slatted solar screen on the two bright elevations.
      for(let k=-extent+.12;k<extent;k+=.23) box(k,.078,.027,.092,.49,2.44,wood);
    } else {
      const y0=2.72,y1=3.20;
      box(0,.045,extent+.06,.055,y0-.04,y1+.04,teal);
      const pt=(s,y)=>[x+rx*s+nx*.107,y,z+rz*s+nz*.107];
      const start=G.p.length/3;
      G.quad(pt(-extent,y0),pt(extent,y0),pt(extent,y1),pt(-extent,y1),[nx,0,nz],[1,1,1]);
      labels.push(start);
    }
    box(-extent-.10,.022,.064,.035,.29,2.61,wood); box(extent+.10,.022,.064,.035,.29,2.61,wood);
    for(let f=.42;f<.75;f+=.125) box(0,.013,extent,.012,f,f+.012,C255(160,143,113));
  }
  if(!pavilionMaterial){
    const cv=document.createElement('canvas'); cv.width=1024; cv.height=256;
    const c=cv.getContext('2d'); c.fillStyle='#fff';c.fillRect(0,0,1024,256);c.fillStyle='#385c57';c.fillRect(4,4,1016,222);
    c.fillStyle='#ecddb9';c.textAlign='center';c.textBaseline='middle';c.font='600 71px "Noto Sans Gujarati","Gujarati Sangam MN",sans-serif';c.fillText('માહિતી કેન્દ્ર',512,84,964);
    c.font='600 43px sans-serif';c.fillText('RIVERFRONT  INFORMATION',512,168,950);
    const map=new THREE.CanvasTexture(cv);map.colorSpace=THREE.SRGBColorSpace;map.anisotropy=textureFiltering;
    pavilionMaterial=new THREE.MeshStandardMaterial({map,vertexColors:true,roughness:.71});
  }
  const m=G.mesh(pavilionMaterial),uv=new Float32Array(m.geometry.attributes.position.count*2);
  for(let i=0;i<uv.length;i+=2){uv[i]=.5;uv[i+1]=.025;}
  for(const t of labels) uv.set([.008,.13,.992,.13,.992,.98,.008,.98],2*t);
  m.geometry.setAttribute('uv',new THREE.BufferAttribute(uv,2));m.name='Riverfront visitor pavilion';m.castShadow=true;m.receiveShadow=true;m.renderOrder=10; return m;
}

function buildChinubhai(ring, fl) {
  const G = new Geo(true), e0 = [0, 0, 0, 0], FH = 3.1, conc = C255(198, 192, 180), concD = C255(168, 162, 150), green = C255(74, 122, 52), soil = C255(96, 72, 52);
  const area = (P) => { let a = 0; for (let i = 0; i < P.length; i++) { const p = P[i], q = P[(i + 1) % P.length]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; };
  const walls = (P, y0, y1, col, kind, out = 0) => {   // a band of wall round polygon P, pushed out by 'out' metres
    const cw = area(P) < 0;
    for (let i = 0; i < P.length; i++) {
      const a = P[i], b = P[(i + 1) % P.length], dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz); if (L < 0.05) continue;
      const nx = (cw ? -dz : dz) / L, nz = (cw ? dx : -dx) / L, ox = nx * out, oz = nz * out;
      lq(G, [a[0] + ox, y0, a[1] + oz], [b[0] + ox, y0, b[1] + oz], [b[0] + ox, y1, b[1] + oz], [a[0] + ox, y1, a[1] + oz], [nx, 0, nz], kind ? [kind, 0, y0, 0] : e0, col);
      if (out > 0) {   // the projecting slab's soffit and top
        lq(G, [a[0], y0, a[1]], [b[0], y0, b[1]], [b[0] + ox, y0, b[1] + oz], [a[0] + ox, y0, a[1] + oz], [0, -1, 0], e0, concD);
        lq(G, [a[0], y1, a[1]], [b[0], y1, b[1]], [b[0] + ox, y1, b[1] + oz], [a[0] + ox, y1, a[1] + oz], [0, 1, 0], e0, conc);
      }
    }
  };
  const cap = (P, y, col) => {   // a flat roof / terrace floor over polygon P
    const flat = P.flat(), tri = earcut(flat), base = G.p.length / 3;
    for (const [x, z] of P) G.v(x, y, z, 0, 1, 0, e0, col);
    for (let t = 0; t < tri.length; t += 3) {   // wound to face up
      const [a, b, c] = [tri[t], tri[t + 1], tri[t + 2]], A = P[a], B = P[b], C = P[c];
      const up = (B[1] - A[1]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[1] - A[1]) > 0;
      G.i.push(base + a, up ? base + b : base + c, up ? base + c : base + b);
    }
  };
  let xE = -1e9; for (const [x] of ring) xE = Math.max(xE, x);
  const setback = (f) => Math.max(0, f - 2) * 2.6;   // from the third floor up, each floor steps back from the river
  const floorPoly = (f) => clipHalf(ring, 1, 0, xE - setback(f));
  for (let f = 0; f < fl; f++) {
    const P = floorPoly(f); if (P.length < 3) break;
    const y0 = f * FH;
    if (f === 0) { walls(P, 0, 0.35, concD, 0); walls(P, 0.35, FH - 0.35, C255(60, 80, 96), 2); }   // showroom glass
    else { walls(P, y0, y0 + 1.0, conc, 3); walls(P, y0 + 1.0, y0 + FH - 0.35, C255(60, 80, 96), 2); }   // concrete sill band, ribbon window
    walls(P, y0 + FH - 0.35, y0 + FH, conc, 0, 0.35);   // floor slab, projecting
    cap(P, y0 + FH, conc);
    // a terrace garden where the floor above steps back: planters along its river edge
    const Pn = floorPoly(f + 1);
    if (f + 1 < fl && setback(f + 1) > setback(f) && Pn.length >= 3) {
      const xc = xE - setback(f) - 0.45, cut = clipHalf(clipHalf(P, 1, 0, xc + 0.3), -1, 0, -(xc - 0.3));
      let z0 = 1e9, z1 = -1e9; for (const [, z] of cut) { z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
      if (z1 - z0 > 1) {
        const box = [[xc - 0.35, z0 + 0.3], [xc + 0.35, z0 + 0.3], [xc + 0.35, z1 - 0.3], [xc - 0.35, z1 - 0.3]];
        walls(box, y0 + FH, y0 + FH + 0.7, concD, 0); cap(box, y0 + FH + 0.65, soil);
        for (let z = z0 + 0.8; z < z1 - 0.6; z += 1.1) {   // shrubs
          const h = 0.5 + 0.35 * hash1(z * 7.3 + f), r = 0.38;
          walls([[xc - r, z - r], [xc + r, z - r], [xc + r, z + r], [xc - r, z + r]], y0 + FH + 0.65, y0 + FH + 0.65 + h, green, 0);
          cap([[xc - r, z - r], [xc + r, z - r], [xc + r, z + r], [xc - r, z + r]], y0 + FH + 0.65 + h, green);
        }
      }
    }
  }
  // the roof: parapet and the lift / stair room
  const top = floorPoly(fl - 1), yR = fl * FH;
  if (top.length >= 3) {
    walls(top, yR, yR + 1.0, conc, 0); cap(top, yR + 1.0 - 0.02, concD);
    let mx = 1e9; for (const [x] of top) mx = Math.min(mx, x);
    let zs = 0; for (const [, z] of top) zs += z; zs /= top.length;
    const room = [[mx + 2, zs - 3], [mx + 8, zs - 3], [mx + 8, zs + 3], [mx + 2, zs + 3]];
    walls(room, yR, yR + 3.2, concD, 0); cap(room, yR + 3.2, conc);
  }
  return G.mesh(LMK);
}
// Lift overruns and screened service roofs remain part of the streamed skyline.
// A circle wholly inside the ring bounds every projection, including on concave lots.
function addRoofscape(S, ch) {
  if (!S.offsets) return;
  const G = new Geo(true), {ringStart,ptStart}=S.offsets;
  for (let b=0; b<S.n; b++) {
    if (S.kind[b] || S.rc[b]!==1 || S.polT[b] || S.bes?.[b] || S.floors[b]<5) continue;
    const start=ptStart[b], count=S.rl[ringStart[b]];
    let cx=0,cz=0;
    for(let j=0;j<count;j++) {const i=(start+j)*2;cx+=S.abs[i]*.1;cz+=S.abs[i+1]*.1;}
    cx/=count;cz/=count;
    let radius=Infinity,inside=false,ux=1,uz=0,longest=0;
    for(let j=0;j<count;j++) {
      const i=(start+j)*2, k=(start+(j+1)%count)*2;
      const x=S.abs[i]*.1,z=S.abs[i+1]*.1,dx=S.abs[k]*.1-x,dz=S.abs[k+1]*.1-z,len=Math.hypot(dx,dz);
      if(!len)continue;
      const t=clamp(((cx-x)*dx+(cz-z)*dz)/(len*len),0,1);
      radius=Math.min(radius,Math.hypot(cx-x-t*dx,cz-z-t*dz));
      if((z>cz)!==(z+dz>cz) && cx<x+(cz-z)*dx/dz) inside=!inside;
      if(len>longest){longest=len;ux=dx/len;uz=dz/len;}
    }
    if(!inside || radius<3.2)continue;
    const F=lmFrame({x:cx+ch.ox,z:cz+ch.oz,ux,uz}),base=S.floors[b]*3.1+.5;
    const seed=hash1(b*163+ch.ox),a=Math.min(radius*.55,1.9+seed*2.6),d=Math.min(radius*.42,1.6),h=1.45+seed;
    const stone=C255(160+seed*30,152+seed*26,135+seed*26);
    fbox(G,F,-a,a,-d,d,base,base+h,stone,0);
    fbox(G,F,-a-.13,a+.13,-d-.13,d+.13,base+h,base+h+.18,C255(121,119,111),0);
    if(seed>.49)fbox(G,F,-a*.68,a*.12,-d*.7,d*.7,base+h+.18,base+h+1.05,C255(104,109,105),0);
  }
  if(G.i.length) {const mesh=G.mesh(LMK);mesh.name='Roof service rooms';mesh.castShadow=false;ch.reg.push(mesh);}
}
function chunkBlocks(ch) {   // the chunk's buildings (blocks of cell houses are drawn until the cells replace them), in three
  // steps a call (read them, the buildings, the blocks) so a dense chunk never stalls one frame with all of it; shown together
  // at the end; true when done
  const J = ch.blkJob || (ch.blkJob = { k: 0 });
  if (J.k === 0) {
    const cb = chBuf(ch, 'bld'); if (!cb) { ch.blocks = true; ch.blkJob = null; return true; }
    J.S = markBespoke(decodeBld(cb[0], cb[1]), ch.ox, ch.oz); J.k = 1; return false;
  }
  const S = J.S;
  if (J.k === 1) { buildingMeshes(S, ch.ox, ch.oz, (kd) => kd === 0, false, ch.reg, STREAM ? null : mapCtx); J.k = 2; return false; }
  buildingMeshes(S, ch.ox, ch.oz, (kd) => kd === 1, true, ch.blk, STREAM ? null : mapCtx);
  addRoofscape(S,ch);
  if (S.bes) for (let b = 0; b < S.n; b++) if (S.bes[b] && S.bes[b] !== 255) ch.reg.push(BESPOKE_BLD[S.bes[b] - 1].build(S.besRing[b], S.floors[b]));
  for (const m of ch.reg) group.bld.add(m);
  for (const m of ch.blk) { group.bld.add(m); m.visible = !(ch.cells && ch.cells.length); }
  ch.blocks = true; ch.blkJob = null; return true;
}
function stepStream() {
  if (!STREAM || !chunks.length) return false;
  const F = WALK.on ? walkFocus() : { x: view.tx, z: view.tz };
  const want = [], r = STR.want, size = META.chunk, now = performance.now();
  // Chunk coordinates in the packed survey increase north; game z increases south.
  for (let x = Math.floor((F.x-r)/size); x <= Math.floor((F.x+r)/size); x++) {
    for (let y = Math.floor((-F.z-r)/size); y <= Math.floor((-F.z+r)/size); y++) {
      const ch = STR.grid.get(colKey(x,y));
      if (!ch || ch.sd || ch.sdLoading || ch.retryAfter > now) continue;
      const d2 = (ch.ox-F.x)**2 + (ch.oz-F.z)**2;
      if (d2 < r*r) want.push([d2,ch]);
    }
  }
  for (const ch of STR.resident) if ((ch.ox-F.x)**2 + (ch.oz-F.z)**2 > STR.drop**2) unloadChunk(ch);
  want.sort((a, b) => a[0] - b[0]);
  for (const [, ch] of want) { if (STR.busy >= 4) break; loadChunk(ch); }
  // mesh one arrived chunk a frame, nearest first
  if (STR.pend.length) {
    STR.pend.sort((a, b) => Math.hypot(a.ox - F.x, a.oz - F.z) - Math.hypot(b.ox - F.x, b.oz - F.z));
    const ch = STR.pend.shift(); if (ch.sd && !ch.blocks) { const t0 = performance.now(); if (!chunkBlocks(ch)) STR.pend.unshift(ch); PERF.blocks = Math.max(PERF.blocks, performance.now() - t0); return true; }
  }
  return false;
}
async function buildFarBuildings(progressBase, progressSpan) {
  const total = META.chunks.length; let t0 = performance.now();
  mapCtx.fillStyle = '#4a505a';
  for (let k = 0; k < total; k++) {
    const [cx, cy, bo, bl, co, cl, po, pl, to, tl] = META.chunks[k];
    const [ox, oz] = chunkOrigin(cx, cy);
    const ch = { cx, cy, ox, oz, bo, bl, co, cl, po, pl, to, tl, reg: [], blk: [], cells: null, trees: null, props: null, near: false, lastUsed: 0, blocks: false };
    if (!STREAM) chunkBlocks(ch);   // on foot, chunks are fetched and built as you approach them
    chunks.push(ch);
    if (STREAM && (bl || cl || pl || tl)) STR.grid.set(colKey(cx, cy), ch);
    if (performance.now() - t0 > 40) { setProgress(progressBase + progressSpan * (k / total), BUF.bld ? `Raising ${META.counts.buildings.toLocaleString()} buildings… ${Math.round(k / total * 100)}%` : 'Preparing the map…'); await tick(); t0 = performance.now(); }
  }
}

// near detail (lazy)
let treeGeo, tankGeo, mumtyGeo, solarGeo;
const solarMat = hook(new THREE.MeshLambertMaterial({ vertexColors: true }), {
  vHead: 'varying vec3 vLN;', vBody: 'vLN = normal;', fHead: 'varying vec3 vLN;',
  fColor: `vec3 n = normalize(vLN);
  if (n.y > 0.6 && diffuseColor.r > 0.8) {
    vec2 q = vWPos.xz * vec2(6.0, 6.0);
    float grid = step(0.88, max(fract(q.x), fract(q.y * 0.6)));
    diffuseColor.rgb = mix(pow(vec3(0.10, 0.16, 0.30), vec3(2.2)), pow(vec3(0.75, 0.78, 0.82), vec3(2.2)), grid * 0.6);
  }`,
});
function initDetailGeos() {
  const paint = (g, c) => { const n = g.attributes.position.count; const a = new Float32Array(n * 3); for (let i = 0; i < n; i++) a.set(c, i * 3); g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g.index ? g.toNonIndexed() : g; };
  treeGeo = planting.forms[0];
  // Sintex-style water tank: ribbed body, conical lid with a cap, on a small steel stand
  const body = new THREE.CylinderGeometry(0.62, 0.6, 1.2, LITE ? 8 : 16, 1, true); body.translate(0, 0.32 + 0.6, 0);
  const TS = LITE ? 8 : 16, lid = new THREE.CylinderGeometry(0.2, 0.63, 0.24, TS); lid.translate(0, 0.32 + 1.2 + 0.12, 0);
  const cap = new THREE.CylinderGeometry(0.17, 0.17, 0.1, LITE ? 6 : 10); cap.translate(0, 0.32 + 1.2 + 0.24 + 0.05, 0);
  const bottom = new THREE.CylinderGeometry(0.6, 0.6, 0.04, TS); bottom.translate(0, 0.33, 0);
  const stand = new THREE.BoxGeometry(1.45, 0.3, 1.45); stand.translate(0, 0.15, 0);
  tankGeo = mergeGeometries([paint(body, [1, 1, 1]), paint(lid, [1.08, 1.08, 1.08]), paint(cap, [0.75, 0.75, 0.75]), paint(bottom, [1, 1, 1]), paint(stand, [0.45, 0.45, 0.47])]);
  // rooftop solar array: three tilted rows of panels on steel legs
  const parts = [];
  for (let r = 0; r < 3; r++) {
    const pnl = new THREE.BoxGeometry(6.4, 0.05, 1.15); pnl.rotateX(-0.38); pnl.translate(0, 0.75, -1.9 + r * 1.9);
    parts.push(paint(pnl, [1, 1, 1]));
    for (const lx of [-2.9, 0, 2.9]) { const leg = new THREE.BoxGeometry(0.06, 0.9, 0.06); leg.translate(lx, 0.45, -1.9 + r * 1.9 - 0.3); parts.push(paint(leg, [0.35, 0.36, 0.38])); }
  }
  solarGeo = mergeGeometries(parts);
  // stair room (mumty): the door onto the terrace faces local +x (the washing line side), under a small chajja,
  // with a step out and a vent window on one side
  const bx = (w, h, d, x, y, z, c) => { const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); return paint(g, c); };
  mumtyGeo = mergeGeometries([
    bx(3.4, 2.7, 3.4, 0, 1.35, 0, C255(216, 209, 195)),                 // walls and roof slab
    bx(0.05, 2.2, 1.16, 1.715, 1.1, 0, C255(176, 168, 154)),            // door frame
    bx(0.06, 2.06, 0.92, 1.73, 1.05, 0, C255(60, 106, 116)),            // painted steel door
    bx(0.07, 0.05, 0.8, 1.74, 1.45, 0, C255(104, 146, 152)),            // its rail
    bx(0.45, 0.09, 1.5, 1.92, 2.3, 0, C255(205, 198, 184)),             // chajja over the door
    bx(0.36, 0.12, 1.2, 1.88, 0.06, 0, C255(168, 162, 152)),            // step
    bx(0.62, 0.48, 0.05, 0.4, 1.95, 1.715, C255(58, 62, 66)),           // vent window
  ]);
}
const TREE_COLS = [0.88, 1.02, 0.95, 1.07, 0.91].map((v) => new THREE.Color().setScalar(v));
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3(), _e = new THREE.Euler();

function buildCells(ch) {   // a slice of ~400 cell houses a call, so a dense chunk never stalls a frame; true when done
  if (!ch.cellsJob) {
    ch.cells = []; const cb = chBuf(ch, 'cells');
    if (!cb) { ch.cellsDone = true; return true; }
    ch.cellsJob = { S: markBespoke(decodeBld(cb[0], cb[1]), ch.ox, ch.oz), i: 0 };
  }
  const J = ch.cellsJob, n = J.S.n, k0 = ch.cells.length, i1 = Math.min(n, J.i + (LITE ? 140 : 400));
  buildingMeshes(J.S, ch.ox, ch.oz, () => true, false, ch.cells, null, J.i, i1);
  if (J.S.bes) for (let i=J.i; i<i1; i++) {
    const landmark = BESPOKE_BLD[J.S.bes[i]-1];
    if (landmark?.cell) ch.cells.push(landmark.build(J.S.besRing[i],J.S.floors[i]));
  }
  for (let k = k0; k < ch.cells.length; k++) { ch.cells[k].visible = false; group.near.add(ch.cells[k]); }   // shown once complete
  J.i = i1; if (J.i < n) return false;
  ch.cellsJob = null; ch.cellsDone = true; return true;
}
function buildTrees(ch) {
  ch.trees = []; ch.tcol = null;
  const tb = chBuf(ch, 'trees'); if (!tb) return;
  const r = new Reader(tb[0], tb[1]); const n = r.u32();
  const X = r.arr(Int16Array, n), Z = r.arr(Int16Array, n), SC = r.arr(Uint8Array, n), VR = r.arr(Uint8Array, n);
  const im = new THREE.InstancedMesh(planting.distant, planting.far, n), tc = (ch.tcol = new Float32Array(n * 4));   // trunks: x, z, radius, height
  const slot = new Uint32Array(n); for (let i = 0; i < n; i++) slot[i] = i;
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(hash1(i * 7.13 + ch.cx * 3 + ch.cy * 5) * (i + 1)); const t = slot[i]; slot[i] = slot[j]; slot[j] = t; }
  im.userData.n = n; ch.treeTypes = new Uint8Array(VR); ch.treeYaw = new Uint8Array(n); treeRevision++;
  for (let i = 0; i < n; i++) {
    const s = SC[i] / 64;
    _p.set(X[i] * 0.1, 0, Z[i] * 0.1);
    ch.treeYaw[i] = Math.floor(hash1(i + ch.cx * 131 + ch.cy * 977) * 255);
    const habit=ch.treeYaw[i];
    // The tree layer classifies form, not individual botanical specimens. Keep
    // landmark palms and banyans in place. Use slender ashoka in some mixed rows.
    const vr=ch.treeTypes[i]=VR[i]===2 && habit%4===1 ? 5 : VR[i];
    _e.set(0, ch.treeYaw[i] / 255 * 6.283, 0); _q.setFromEuler(_e);
    if (vr === 4) _s.set(s * 0.55, s * 1.5, s * 0.55); else _s.set(s, s * (0.9 + 0.2 * hash1(i * 3)), s);
    if (CLEAR_AREAS.length && CLEAR_AREAS.some((o) => o.inside(ch.ox + _p.x, ch.oz + _p.z))) _s.set(0, 0, 0);   // no trees in an open square
    else if (ROADS && underDeck(ch.ox + _p.x, ch.oz + _p.z, 1.5 * s, false)) _s.set(0, 0, 0);   // nor under a bridge or flyover
    _m.compose(_p, _q, _s); im.setMatrixAt(slot[i], _m);
    tc[i * 4] = ch.ox + _p.x; tc[i * 4 + 1] = ch.oz + _p.z; tc[i * 4 + 2] = 0.3 * _s.x + 0.04; tc[i * 4 + 3] = 3.4 * _s.y;
    im.setColorAt(slot[i], _tmpC.setRGB(vr, .83 + .20*habit/255, habit % 2));
  }
  im.position.set(ch.ox, 0, ch.oz); im.castShadow = false; im.receiveShadow = true; im.renderOrder = 10;
  im.computeBoundingSphere();
  ch.trees.push(im); group.near.add(im);
  if (WALK.on && Math.abs(ch.ox - WCOL.cx) < WCOL.R + 500 && Math.abs(ch.oz - WCOL.cz) < WCOL.R + 500) WCOL.soon = true;   // new trunks to walk round (next rebuild)
}
const _tmpC = new THREE.Color();
// ---------------------------------------------------------------- terrace parapets: waist-high walls round every flat roof
// three kinds: plastered solid wall with a light coping, a cement jali with two rows of openings, and an MS railing
// on a low upstand. aPar = (metres along the edge x10, 0 at the roof / 1 at the top, kind, railing paint)
const PAR_CUT = `
float parCut(vec4 P, out float det, out float open) {
  float u = P.x * 0.1, v = P.y; int K = int(P.z + 0.5);
  det = 1.0 - smoothstep(0.05, 0.10, fwidth(u)); open = 0.0;
  if (K == 1) {
    float ru = fract(u / 0.28), rv = fract((v - 0.30) / 0.28);
    open = step(0.30, v) * step(v, 0.86) * step(0.2, ru) * step(ru, 0.8) * step(0.18, rv) * step(rv, 0.82);
  } else if (K == 2 && v > 0.34) {
    float solid = step(fract(u / 1.8), 0.04) + step(0.93, v) + step(0.60, v) * step(v, 0.65) + step(fract(u / 0.3), 0.3);
    open = 1.0 - min(solid, 1.0);
  }
  return open * step(0.5, det);
}`;
const parMat = hook(new THREE.MeshLambertMaterial({ vertexColors: true }), {
  vHead: 'attribute vec4 aPar; varying vec4 vPar;', vBody: 'vPar = aPar;', fHead: 'varying vec4 vPar;' + PAR_CUT,
  fColor: `float pDet, pOpen; if (parCut(vPar, pDet, pOpen) > 0.5) discard;
  int PK = int(vPar.z + 0.5), PC = int(vPar.w + 0.5);
  if (PK == 2 && vPar.y > 0.34) {
    vec3 steel = PC == 0 ? vec3(0.030, 0.032, 0.036) : PC == 1 ? vec3(0.035, 0.085, 0.060) : vec3(0.045, 0.075, 0.120);
    diffuseColor.rgb = mix(mix(diffuseColor.rgb * 0.55, steel, 0.6), steel, pDet);
  } else diffuseColor.rgb *= 1.0 - 0.3 * pOpen * (1.0 - pDet);`,
});
const parDepth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
parDepth.extensions = { derivatives: true }; // PAR_CUT uses fwidth in the shadow pass too.
parDepth.onBeforeCompile = (sh) => {
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec4 aPar; varying vec4 vPar;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPar = aPar;');
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec4 vPar;' + PAR_CUT)
    .replace('void main() {', 'void main() {\n  float pDet, pOpen; if (parCut(vPar, pDet, pOpen) > 0.5) discard;');
};
function parapetMesh(S, ox, oz) {
  const { n, floors, style, kind, rc, rl, abs, polT } = S;
  // which buildings: flat roofs only (no tiled pol roofs, sheds, special structures), at least one floor
  const ringStart = new Uint32Array(n + 1), ptStart = new Uint32Array(n + 1);
  let rr = 0, pp = 0, ne = 0;
  const ok = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    ringStart[i] = rr; ptStart[i] = pp;
    const r0 = rr; for (let k = 0; k < rc[i]; k++) pp += rl[rr++];
    const ws = PAL[style[i]].ws;
    if (kind[i] !== 0 || floors[i] < 1 || ws === 0 || ws === 10 || (polT[i] === 2 && rc[i] === 1) || (S.bes && S.bes[i])) continue;
    ok[i] = 1; ne += pp - ptStart[i];
  }
  ringStart[n] = rr; ptStart[n] = pp;
  if (!ne) return null;
  const NV = ne * 12;
  const pos = new Int16Array(NV * 3), nor = new Int8Array(NV * 3), col = new Uint8ClampedArray(NV * 3), par = new Int16Array(NV * 4), idx = new Uint32Array(ne * 18);
  let v = 0, q = 0;
  const V = (x, y, z, nx, ny, nz, c, u, h, K, C) => {
    pos[v * 3] = x; pos[v * 3 + 1] = y; pos[v * 3 + 2] = z; nor[v * 3] = nx; nor[v * 3 + 1] = ny; nor[v * 3 + 2] = nz;
    col[v * 3] = c[0]; col[v * 3 + 1] = c[1]; col[v * 3 + 2] = c[2];
    par[v * 4] = u; par[v * 4 + 1] = h; par[v * 4 + 2] = K; par[v * 4 + 3] = C; return v++;
  };
  const quad = (a, b, c, d) => { idx[q++] = a; idx[q++] = b; idx[q++] = c; idx[q++] = a; idx[q++] = c; idx[q++] = d; };
  const IX = new Float64Array(4096), IZ = new Float64Array(4096), NX = new Float64Array(4096), NZ = new Float64Array(4096);
  for (let b = 0; b < n; b++) {
    if (!ok[b]) continue;
    const fl = floors[b], H = fl * 31 + 5, pal = PAL[style[b]], h1 = hash1(b * 4271 + ox * 3 + oz);
    const jit = 0.93 + 0.12 * hash1(b * 7919 + ox);                               // same wall colour as the building
    const wc = [pal.w[0] * jit, pal.w[1] * jit, pal.w[2] * jit];
    // kind by building type: towers solid or railing, pol houses solid or jali, ordinary houses any of the three
    const K = polT[b] ? (h1 < 0.55 ? 0 : 1) : fl >= 5 || pal.ws === 2 ? (h1 < 0.65 ? 0 : 2) : (h1 < 0.5 ? 0 : h1 < 0.75 ? 1 : 2);
    const C = Math.floor(hash1(b * 37 + 11) * 3), T = K === 2 ? 0.8 : 2.2, PH = 10;   // dm: wall thickness, height
    const cap = K === 2 ? wc : [wc[0] * 0.75 + 60, wc[1] * 0.75 + 60, wc[2] * 0.75 + 60];
    const inC = [wc[0] * 0.9, wc[1] * 0.9, wc[2] * 0.9];
    let pt = ptStart[b];
    for (let k = ringStart[b]; k < ringStart[b + 1]; k++) {
      const m = rl[k]; if (m < 3 || m > 4000) { pt += m; continue; }
      for (let e = 0; e < m; e++) {   // outward edge normals
        const a = (pt + e) * 2, c2 = (pt + (e + 1) % m) * 2, dx = abs[c2] - abs[a], dz = abs[c2 + 1] - abs[a + 1], L = Math.hypot(dx, dz) || 1;
        NX[e] = -dz / L; NZ[e] = dx / L;
      }
      for (let e = 0; e < m; e++) {   // inner edge of the wall: mitred offset, capped at 3x on sharp corners
        const p = (e + m - 1) % m; let mx = NX[p] + NX[e], mz = NZ[p] + NZ[e]; const ml = Math.hypot(mx, mz);
        if (ml < 1e-3) { mx = NX[e]; mz = NZ[e]; } else { mx /= ml; mz /= ml; }
        const d = Math.min(3 * T, T / Math.max(0.33, mx * NX[e] + mz * NZ[e]));
        IX[e] = abs[(pt + e) * 2] - mx * d; IZ[e] = abs[(pt + e) * 2 + 1] - mz * d;
      }
      for (let e = 0; e < m; e++) {
        const f = (e + 1) % m, ax = abs[(pt + e) * 2], az = abs[(pt + e) * 2 + 1], bx = abs[(pt + f) * 2], bz = abs[(pt + f) * 2 + 1];
        const L = Math.min(32000, Math.round(Math.hypot(bx - ax, bz - az)));
        const nx = Math.round(NX[e] * 127), nz = Math.round(NZ[e] * 127);
        const iax = Math.round(IX[e]), iaz = Math.round(IZ[e]), ibx = Math.round(IX[f]), ibz = Math.round(IZ[f]);
        let o = v;   // outer face
        V(ax, H, az, nx, 0, nz, wc, 0, 0, K, C); V(bx, H, bz, nx, 0, nz, wc, L, 0, K, C); V(bx, H + PH, bz, nx, 0, nz, wc, L, 1, K, C); V(ax, H + PH, az, nx, 0, nz, wc, 0, 1, K, C);
        quad(o, o + 1, o + 2, o + 3);
        o = v;       // inner face (facing the terrace)
        V(ibx, H, ibz, -nx, 0, -nz, inC, L, 0, K, C); V(iax, H, iaz, -nx, 0, -nz, inC, 0, 0, K, C); V(iax, H + PH, iaz, -nx, 0, -nz, inC, 0, 1, K, C); V(ibx, H + PH, ibz, -nx, 0, -nz, inC, L, 1, K, C);
        quad(o, o + 1, o + 2, o + 3);
        o = v;       // coping
        V(ax, H + PH, az, 0, 127, 0, cap, 0, 1, K, C); V(bx, H + PH, bz, 0, 127, 0, cap, L, 1, K, C); V(ibx, H + PH, ibz, 0, 127, 0, cap, L, 1, K, C); V(iax, H + PH, iaz, 0, 127, 0, cap, 0, 1, K, C);
        quad(o, o + 1, o + 2, o + 3);
      }
      pt += m;
    }
  }
  if (!v) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos.subarray(0, v * 3), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor.subarray(0, v * 3), 3, true));
  g.setAttribute('color', new THREE.BufferAttribute(col.subarray(0, v * 3), 3, true));
  g.setAttribute('aPar', new THREE.BufferAttribute(par.subarray(0, v * 4), 4));
  g.setIndex(new THREE.BufferAttribute(idx.subarray(0, q), 1));
  g.computeBoundingSphere();
  const mesh = new THREE.Mesh(g, parMat);
  mesh.customDepthMaterial = parDepth;
  mesh.scale.setScalar(0.1); mesh.position.set(ox, 0, oz); mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  mesh.castShadow = true; mesh.receiveShadow = true; mesh.renderOrder = 10;
  mesh.dispose = () => g.dispose();
  return mesh;
}
function buildProps(ch) {   // one step a call (the buildings' parapets, the cell houses', then the rooftop things), so a dense
  // chunk never stalls a frame with all three at once; true when done
  if (!ch.props) { ch.props = []; ch.propStep = 0; }
  const step = ch.propStep++;
  if (step < 2) {   // parapets on buildings, then on cell houses
    const cb = chBuf(ch, step === 0 ? 'bld' : 'cells');
    if (cb) { const pm = parapetMesh(markBespoke(decodeBld(cb[0], cb[1]), ch.ox, ch.oz), ch.ox, ch.oz); if (pm) { group.near.add(pm); ch.props.push(pm); } }
    return false;
  }
  ch.propsDone = true;
  const pb = chBuf(ch, 'props'); if (!pb) return true;
  const r = new Reader(pb[0], pb[1]); let n = r.u32();
  let X = r.arr(Int16Array, n), Z = r.arr(Int16Array, n), Y = r.arr(Uint16Array, n), T = r.arr(Uint8Array, n), RO = r.arr(Uint8Array, n), SC = r.arr(Uint8Array, n);
  // nothing is left on the roofs of buildings a place has cleared away (no tank hanging in the air over Manek Chowk's stalls)
  const clr = CLEAR_AREAS.filter((o) => Math.abs(o.x - ch.ox) < 600 + o.r && Math.abs(o.z - ch.oz) < 600 + o.r);
  if (clr.length) {
    const keep = []; for (let i = 0; i < n; i++) { const x = ch.ox + X[i] * 0.1, z = ch.oz + Z[i] * 0.1; if (!clr.some((o) => o.inside(x, z))) keep.push(i); }
    if (keep.length < n) { [X, Z, Y, T, RO, SC] = [X, Z, Y, T, RO, SC].map((A) => A.constructor.from(keep, (i) => A[i])); n = keep.length; }
  }
  let nt = 0, nm = 0, ns = 0; for (let i = 0; i < n; i++) T[i] === 0 ? nt++ : T[i] === 2 ? ns++ : nm++;   // 1 and 3: stair rooms
  const tanks = new THREE.InstancedMesh(tankGeo, tankMat, Math.max(nt, 1)); tanks.count = nt;
  const mum = new THREE.InstancedMesh(mumtyGeo, mumtyMat, Math.max(nm, 1)); mum.count = nm;
  const sol = new THREE.InstancedMesh(solarGeo, solarMat, Math.max(ns, 1)); sol.count = ns;
  let a = 0, b = 0, c = 0;
  for (let i = 0; i < n; i++) {
    _p.set(X[i] * 0.1, Y[i] * 0.1, Z[i] * 0.1);
    const s = SC[i] / 20;
    if (T[i] === 0) { _q.identity(); _s.set(s, s, s); _m.compose(_p, _q, _s); tanks.setColorAt(a, TANK_COLS[Math.floor(hash1(i * 13 + ch.cx * 7 + ch.cy * 3) * TANK_COLS.length)]); tanks.setMatrixAt(a++, _m); }
    else if (T[i] !== 2) { _e.set(0, (RO[i] / 255) * Math.PI, 0); _q.setFromEuler(_e); _s.set(s, s > 1.2 ? 1.3 : 1, s); _m.compose(_p, _q, _s); mum.setMatrixAt(b++, _m); }
    else { _e.set(0, (RO[i] / 255) * Math.PI, 0); _q.setFromEuler(_e); _s.set(1, 1, 1); _m.compose(_p, _q, _s); sol.setMatrixAt(c++, _m); }
  }
  for (const im of [tanks, mum, sol]) { im.position.set(ch.ox, 0, ch.oz); im.castShadow = true; im.receiveShadow = true; im.renderOrder = 10; im.computeBoundingSphere(); group.near.add(im); ch.props.push(im); }
  const life = rooftopLife(ch, X, Z, Y, T, RO, SC, n);   // washing lines, people and chairs on some terraces
  if (life) { life.dispose = () => life.geometry.dispose(); group.near.add(life); ch.props.push(life); }
  return true;
}
function disposeNear(ch) {
  if (ch.treeTypes) { ch.treeTypes = null; ch.treeYaw = null; treeRevision++; }
  for (const k of ['cells', 'trees', 'props']) {
    if (!ch[k]) continue;
    for (const m of ch[k]) { group.near.remove(m); if (k === 'cells') m.geometry.dispose(); else if (m.dispose) m.dispose(); }
    ch[k] = null;
  }
  ch.cellsDone = false; ch.cellsJob = null; ch.propsDone = false;
}

// ---------------------------------------------------------------- camera / view math
const raycaster = new THREE.Raycaster(); const ndc = new THREE.Vector2();
function updateCamera() {
  const w = VW(), h = VH(), m = view.mpp;
  cam.left = -w / 2 * m; cam.right = w / 2 * m; cam.top = h / 2 * m; cam.bottom = -h / 2 * m;
  const D = 60000, ce = Math.cos(EL), se = Math.sin(EL);
  cam.position.set(view.tx + D * ce * Math.sin(view.az), D * se, view.tz + D * ce * Math.cos(view.az));
  cam.up.set(0, 1, 0); cam.lookAt(view.tx, 0, view.tz);
  cam.updateProjectionMatrix(); cam.updateMatrixWorld();
}
function screenToGround(sx, sy) {
  ndc.set((sx / VW()) * 2 - 1, -(sy / VH()) * 2 + 1);
  raycaster.setFromCamera(ndc, cam);
  const o = raycaster.ray.origin, d = raycaster.ray.direction; const t = -o.y / d.y;
  return [o.x + d.x * t, o.z + d.z * t];
}
const _v = new THREE.Vector3();
function worldToScreen(x, y, z) { _v.set(x, y, z).project(cam); return [(_v.x + 1) / 2 * VW(), (1 - _v.y) / 2 * VH(), _v.z]; }
function visibleQuad() { return [screenToGround(0, 0), screenToGround(VW(), 0), screenToGround(VW(), VH()), screenToGround(0, VH())]; }
function quadContains(Q, x, z, pad) {
  let ar = 0; for (let i = 0; i < 4; i++) { const [ax, az] = Q[i], [bx, bz] = Q[(i + 1) % 4]; ar += ax * bz - bx * az; }
  const sg = ar > 0 ? 1 : -1;
  for (let i = 0; i < 4; i++) {
    const [ax, az] = Q[i], [bx, bz] = Q[(i + 1) % 4];
    const ex = bx - ax, ez = bz - az, L = Math.hypot(ex, ez);
    const cross = sg * (ex * (z - az) - ez * (x - ax)) / L;
    if (cross < -pad) return false;
  }
  return true;
}
function clampView() {
  const b = META.bounds;
  view.tx = clamp(view.tx, b.minX, b.maxX); view.tz = clamp(view.tz, b.minZ, b.maxZ);
  view.mpp = clamp(view.mpp, 0.06, 45);
}

// ---------------------------------------------------------------- lighting / time of day
// Bearing is clockwise from geographic north in the survey frame (+x east, -z north).
const TIMES = {
  morning: { bear: 100, elev: 26, sun: '#ffe0bc', si: 2.7, sky: '#cee0f4', gnd: '#bda994', hi: 1.06, bg: '#d9d9d0', night: 0, exp: 1.02 },
  noon: { bear: 151, elev: 52, sun: '#fff0da', si: 2.8, sky: '#c9dff5', gnd: '#b4a297', hi: 1.04, bg: '#c6d7de', night: 0, exp: 1.02 },
  golden: { bear: 254, elev: 13, sun: '#ffbc85', si: 2.48, sky: '#bbccde', gnd: '#ad8a73', hi: .88, bg: '#e8c7ac', night: 0, exp: 1.04 },
  night: { bear: 215, elev: 41, sun: '#b4c2df', si: .39, sky: '#657ca3', gnd: '#38343a', hi: .68, bg: '#293548', night: 1, exp: 1.05 },
};
let tod = { ...TIMES.noon }, todFrom = null, todTo = null, todT = 1, todName = 'noon';
const sunDir = new THREE.Vector3();
let reflectionTime = '';
function updateSunDir() {
  const e = THREE.MathUtils.degToRad(tod.elev), a = THREE.MathUtils.degToRad(tod.bear);
  sunDir.set(Math.sin(a)*Math.cos(e), Math.sin(e), -Math.cos(a)*Math.cos(e));
}
function applyTod(p) {
  updateSunDir();
  sun.color.set(p.sunC || p.sun); sun.intensity = p.si;
  hemi.color.set(p.skyC || p.sky); hemi.groundColor.set(p.gndC || p.gnd); hemi.intensity = p.hi;
  scene.background.set(p.bgC || p.bg);
  const warmWindows = Math.max(p.night,.25*(1-THREE.MathUtils.smoothstep(p.elev,10,21)));
  U.uNight.value = warmWindows; U.uDay.value = 1 - p.night; U.uSunCol.value.copy(sun.color);
  for (const m of NIGHT_GLOW) m.emissiveIntensity = m.userData.glow * warmWindows;   // stalls lit from inside after dark
  renderer.toneMappingExposure = p.exp;
  document.body.classList.toggle('night', p.night > 0.5);
  wxApplyLight(p);
  atmosphere.update(sunDir, sun.color, p.elev, p.night);
  U.uWxSunDir.value.copy(sunDir);
  if (todT === 1 && reflectionTime !== todName) {
    reflectionTime = todName;
    if (renderer.capabilities.isWebGL2 && renderer.extensions.has('EXT_color_buffer_float')) {
      updateEnvironment(scene, graphics.reflections, sunDir, sun.color, p.night);
    }
  }
}
function setTime(name) {
  todName = name;
  todFrom = { ...tod }; todTo = TIMES[name]; todT = 0;
  document.querySelectorAll('#timebar button').forEach((b) => b.classList.toggle('on', b.dataset.t === name));
  dirty = true;
}
function stepTod(dt) {
  if (todT >= 1) return false;
  todT = Math.min(1, todT + dt / 1.4); const t = ease(todT);
  const c1 = new THREE.Color(), c2 = new THREE.Color();
  const mix = (k) => { c1.set(todFrom[k + 'C'] || todFrom[k]); c2.set(todTo[k]); return '#' + c1.lerp(c2, t).getHexString(); };
  let db = todTo.bear - todFrom.bear; if (db > 180) db -= 360; if (db < -180) db += 360;
  tod = { bear: todFrom.bear + db * t, elev: lerp(todFrom.elev, todTo.elev, t), si: lerp(todFrom.si, todTo.si, t), hi: lerp(todFrom.hi, todTo.hi, t),
    night: lerp(todFrom.night, todTo.night, t), exp: lerp(todFrom.exp, todTo.exp, t),
    sunC: mix('sun'), skyC: mix('sky'), gndC: mix('gnd'), bgC: mix('bg') };
  applyTod(tod);
  return true;
}

// ---------------------------------------------------------------- shadows
const _lc = new THREE.Vector3();
function fitShadow(Q) {
  const on = !!shadowMapSize && settings.shadows && view.mpp < 7;
  sun.castShadow = on;
  sun.position.set(view.tx + sunDir.x * 6000, sunDir.y * 6000, view.tz + sunDir.z * 6000);
  sun.target.position.set(view.tx, 0, view.tz);
  sun.updateMatrixWorld(); sun.target.updateMatrixWorld();
  if (!on) return;
  const sc = sun.shadow.camera;
  sc.position.copy(sun.position); sc.lookAt(sun.target.position); sc.updateMatrixWorld();
  if (WALK.on) {
    // Stabilize in *world* light space. Snapping local frustum dimensions alone still
    // lets a crawling camera drag the shadow-map grid over the pavements.
    const reach = shadowReach, texel = 2 * reach / SHADOW_SIZE;
    const e = sc.matrixWorld.elements, y = walkFocus().y || 0;
    const cx = view.tx - Math.sin(WALK.yaw)*reach*.20, cz = view.tz - Math.cos(WALK.yaw)*reach*.20;
    const hx = cx*e[0] + y*e[1] + cz*e[2], hy = cx*e[4] + y*e[5] + cz*e[6];
    const sx = Math.round(hx/texel)*texel - view.tx*e[0] - view.tz*e[2];
    const sy = Math.round(hy/texel)*texel - view.tx*e[4] - view.tz*e[6];
    sc.left = sx-reach; sc.right = sx+reach; sc.bottom = sy-reach; sc.top = sy+reach;
    sc.near = 5530; sc.far = 6340; sc.updateProjectionMatrix();
    sun.shadow.normalBias = texel*.56; sun.shadow.bias = -.000055; return;
  }
  const inv = sc.matrixWorldInverse;
  let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9, z0 = 1e9, z1 = -1e9;
  for (const [x, z] of Q) for (const y of [0, 140]) {
    _lc.set(x, y, z).applyMatrix4(inv);
    x0 = Math.min(x0, _lc.x); x1 = Math.max(x1, _lc.x); y0 = Math.min(y0, _lc.y); y1 = Math.max(y1, _lc.y); z0 = Math.min(z0, _lc.z); z1 = Math.max(z1, _lc.z);
  }
  const pad = WALK.on ? 8 : 60; x0 -= pad; x1 += pad; y0 -= pad; y1 += pad;
  const texel = Math.max(x1 - x0, y1 - y0) / SHADOW_SIZE;
  x0 = Math.floor(x0 / texel) * texel; x1 = Math.ceil(x1 / texel) * texel; y0 = Math.floor(y0 / texel) * texel; y1 = Math.ceil(y1 / texel) * texel;
  sc.left = x0; sc.right = x1; sc.bottom = y0; sc.top = y1; sc.near = Math.max(1, -z1 - 400); sc.far = -z0 + 400;
  sc.updateProjectionMatrix();
  sun.shadow.normalBias = clamp(texel * 0.9, 0.05, 4);
  sun.shadow.bias = -0.00002 * (1 + texel);
}

// ---------------------------------------------------------------- LOD / detail scheduling
const settings = { shadows: true, trees: true, labels: true, retro: false };
const NEAR_MPP = 2.6, TREE_MPP = 1.6, PROP_MPP = 1.05;
let queue = [];
function updateLOD(Q) {
  setFarLod(view.mpp > 6.5);
  if (POLMESH) POLMESH.visible = view.mpp < 3.2;
  for (const m of RIVER_FINE) m.visible = view.mpp < 2.6;
  U.uMpp.value = view.mpp;
  if (IND) { IND.stacks.visible = view.mpp < 12; IND.tanks.visible = view.mpp < 3; for (const m of IND.ponds) m.visible = view.mpp < 2.2; IND.smoke.visible = settings.smoke !== false; }
  for (const m of BRTS_FINE) m.visible = view.mpp < 2.6;
  const showRoutes = view.mpp > 2.2 && settings.labels;
  for (const m of ROUTE_MESHES) m.visible = showRoutes;
  ROUTE_U.uW.value = clamp(view.mpp * 1.9, 4, 90);
  const near = view.mpp < NEAR_MPP;
  const [cx, cz] = [view.tx, view.tz];
  queue = [];
  let visibleNear = 0;
  for (const ch of STREAM ? STR.resident : chunks) {
    const inView = quadContains(Q, ch.ox, ch.oz, LITE && WALK.on ? 520 : 900);   // a phone details fewer chunks round you
    const wantNear = near && inView;
    ch.near = wantNear;
    const showCells = wantNear && ch.cellsDone && ch.cells && ch.cells.length;
    for (const m of ch.blk) m.visible = !showCells;
    if (ch.cells) for (const m of ch.cells) m.visible = wantNear && !!ch.cellsDone;
    const showTrees = wantNear && settings.trees && view.mpp < TREE_MPP;
    const showProps = wantNear && settings.trees && view.mpp < PROP_MPP;
    if (ch.trees) for (const m of ch.trees) m.visible = showTrees;
    if (ch.props) for (const m of ch.props) m.visible = showProps;
    if (wantNear) {
      visibleNear++; ch.lastUsed = performance.now();
      const d = Math.hypot(ch.ox - cx, ch.oz - cz);
      if (!ch.cellsDone && chBuf(ch, 'cells')) queue.push([d, ch, 'cells']);
      if (showTrees && !ch.trees && chBuf(ch, 'trees')) queue.push([d + 200, ch, 'trees']);
      if (showProps && !ch.propsDone && (chBuf(ch, 'props') || chBuf(ch, 'bld'))) queue.push([d + 400, ch, 'props']);
    }
  }
  queue.sort((a, b) => a[0] - b[0]);
  // evict old detail
  const built = STREAM ? [] : chunks.filter((c) => (c.cells || c.trees) && !c.near);
  if (built.length > 70) { built.sort((a, b) => a.lastUsed - b.lastUsed); for (const c of built.slice(0, built.length - 70)) disposeNear(c); }
}
function runQueue(budget) {
  const t0 = performance.now(); let did = false;
  while (queue.length && performance.now() - t0 < budget) {
    const [, ch, kind] = queue.shift();
    if (!ch.near) continue;
    if (kind === 'cells' && !ch.cellsDone) { const t0 = performance.now(); buildCells(ch); PERF.cells = Math.max(PERF.cells, performance.now() - t0); if (!ch.cellsDone) { did = true; continue; } for (const m of ch.cells) m.visible = true; for (const m of ch.blk) m.visible = !(ch.cells.length); dirty = true; }   // swap at once: the blocks must never hide before the houses show
    if (kind === 'trees' && !ch.trees) { const t0 = performance.now(); buildTrees(ch); PERF.trees = Math.max(PERF.trees || 0, performance.now() - t0); }
    if (kind === 'props' && !ch.propsDone) { const t0 = performance.now(); buildProps(ch); PERF.props = Math.max(PERF.props || 0, performance.now() - t0); }
    did = true;
  }
  return did;
}

// ---------------------------------------------------------------- labels
const labelsEl = $('labels');
let LBL = { dist: [], poi: [], road: [] };
function initLabels() {
  const mk = (cls, html) => { const d = document.createElement('div'); d.className = 'lbl ' + cls; d.innerHTML = html; labelsEl.appendChild(d); return d; };
  for (const w of META.wards) LBL.dist.push({ el: mk('district', w.name), x: w.x, z: w.z, area: w.area, name: w.name });
  for (const w of EXTRA_AREAS) LBL.dist.push({ el: mk('district', w.name), x: w.x, z: w.z, area: 9e6, name: w.name });
  const icon = { lake: '~', river: '~', monument: '★', stadium: '◎', airport: '✈', campus: '◆', park: '♣', gate: '∩', tower: '▲', industry: '⚙︎' };
  const keepPoi = (l) => CFG.buildings || ['lake', 'river', 'airport', 'park'].includes(l.kind) || (CFG.landmarks.includes('patang') && /patang/i.test(l.name)) || (CFG.industry && l.kind === 'industry');
  for (const l of META.landmarks.filter(keepPoi)) LBL.poi.push({ el: mk('poi ' + l.kind, `<span class="pin">${icon[l.kind] || '★'}</span>${l.name}`), x: l.x, z: l.z, min: l.kind === 'gate' ? 5 : 14 });
  for (const s of META.stations) LBL.poi.push({ el: mk('poi station', `<span class="pin">🚆︎</span>${s.name}`), x: s.x, z: s.z, min: 6 });
  if (TR) for (const s of TR.metro.stations) {
    if (s.corr === 'red' && s.id === 'GMRCL_OLD_HIGH_COURT') continue;
    const dots = s.lines.map((l) => `<i style="background:${COLS[l]}"></i>`).join('');
    LBL.poi.push({ el: mk('poi metro', `<span class="pin">M</span>${s.n}<span class="ml">${dots}</span>`), x: s.x, z: s.z, y: s.ug ? 4 : s.rl + 9, min: 7 });
  }
  if (TR && TR.brts) for (const s of TR.brts.stations) LBL.poi.push({ el: mk('poi brts', `<span class="pin">B</span>${s.n}`), x: s.x, z: s.z, y: 6, min: 3.2 });
  for (let i = 0; i < 90; i++) { const d = mk('road', ''); d.style.display = 'none'; LBL.road.push(d); }
  for (const r of META.roadLabels) r.len = META.roadNames[r[0]].length;
}
function hideAll(arr) { for (const o of arr) o.el.style.display = 'none'; }
function updateLabels() {
  if (!settings.labels) { hideAll(LBL.dist); hideAll(LBL.poi); for (const d of LBL.road) d.style.display = 'none'; return; }
  const W = VW(), H = VH(), m = view.mpp;
  const placed = [];
  const free = (x0, y0, x1, y1) => { for (const r of placed) if (x0 < r[2] && x1 > r[0] && y0 < r[3] && y1 > r[1]) return false; placed.push([x0, y0, x1, y1]); return true; };
  // POIs
  for (const o of LBL.poi) {
    if (m > o.min) { o.el.style.display = 'none'; continue; }
    const [sx, sy] = worldToScreen(o.x, o.y || 0, o.z);
    if (sx < -100 || sx > W + 100 || sy < -40 || sy > H + 40 || !free(sx - 12, sy - 12, sx + 150, sy + 12)) { o.el.style.display = 'none'; continue; }
    o.el.style.display = ''; o.el.style.transform = `translate(${sx - 10}px,${sy - 10}px)`;
  }
  // districts
  for (const o of LBL.dist) {
    const sz = clamp(Math.sqrt(o.area) / m * 0.055, 12, 34);
    if (m < 0.55 || (m > 26 && o.area < 4e6)) { o.el.style.display = 'none'; continue; }
    const [sx, sy] = worldToScreen(o.x, 0, o.z);
    const wpx = o.name.length * sz * 0.62;
    if (sx < -wpx || sx > W + wpx || sy < -40 || sy > H + 40 || !free(sx - wpx / 2, sy - sz / 2, sx + wpx / 2, sy + sz / 2)) { o.el.style.display = 'none'; continue; }
    o.el.style.display = ''; o.el.style.fontSize = sz + 'px';
    o.el.style.opacity = m < 0.9 ? (m - 0.55) / 0.35 : 1;
    o.el.style.transform = `translate(${sx - wpx / 2}px,${sy - sz / 2}px)`;
  }
  // roads
  let used = 0;
  if (m < 1.5) {
    for (const r of META.roadLabels) {
      if (used >= LBL.road.length) break;
      const [ni, x, z, ang] = r;
      const [sx, sy] = worldToScreen(x, 0, z);
      if (sx < 0 || sx > W || sy < 0 || sy > H) continue;
      const [ex, ey] = worldToScreen(x + Math.cos(ang) * 30, 0, z + Math.sin(ang) * 30);
      let a = Math.atan2(ey - sy, ex - sx); if (a > Math.PI / 2) a -= Math.PI; if (a < -Math.PI / 2) a += Math.PI;
      const w = r.len * 6.4 + 8;
      const hx = Math.abs(Math.cos(a)) * w / 2 + 8, hy = Math.abs(Math.sin(a)) * w / 2 + 8;
      if (!free(sx - hx, sy - hy, sx + hx, sy + hy)) continue;
      const d = LBL.road[used++];
      d.textContent = META.roadNames[ni]; d.style.display = '';
      d.style.transform = `translate(${sx}px,${sy}px) rotate(${a}rad) translate(-50%,-50%)`;
    }
  }
  for (let i = used; i < LBL.road.length; i++) LBL.road[i].style.display = 'none';
}
const EXTRA_AREAS = [];
const PLACES = [];   // named places you walk into (Atal Bridge, the Flower Park): { name, test(x, z, y) }, before the wards

// ---------------------------------------------------------------- radar + big map
const radar = $('radar'), rctx = radar.getContext('2d');
function drawRadar(Q) {
  const R = radar.width; rctx.save(); rctx.clearRect(0, 0, R, R);
  rctx.fillStyle = '#2b3036'; rctx.fillRect(0, 0, R, R);
  const s = 3.1; // radar px per map px
  rctx.translate(R / 2, R / 2); rctx.rotate(view.az); rctx.scale(s, s);
  const [px, pz] = mapXY(view.tx, view.tz);
  rctx.imageSmoothingEnabled = true;
  rctx.drawImage(mapCanvas, -px, -pz);
  // view footprint
  rctx.beginPath();
  Q.forEach(([x, z], i) => { const [a, b] = mapXY(x, z); i ? rctx.lineTo(a - px, b - pz) : rctx.moveTo(a - px, b - pz); });
  rctx.closePath(); rctx.fillStyle = 'rgba(255,255,255,0.08)'; rctx.fill(); rctx.lineWidth = 1.6 / s; rctx.strokeStyle = 'rgba(255,255,255,0.75)'; rctx.stroke();
  if (ZONE && WALK.on) {   // the playable zone: everything outside it dimmed, the edge of its parts' union in orange
    // drawn on a layer of its own: dim everywhere, the parts cut out of it; an orange band = the parts widened, less the parts
    const L = drawRadar.zl || (drawRadar.zl = [document.createElement('canvas'), document.createElement('canvas')]);
    const caps = (c, grow) => { for (const Q of ZONE) {
      const [ax, az] = mapXY(Q.ax, Q.az), [bx, bz] = mapXY(Q.bx, Q.bz), r = Math.abs(mapXY(Q.ax + Q.r, Q.az)[0] - ax) + grow;
      c.beginPath(); c.arc(ax - px, az - pz, r, 0, Math.PI * 2); c.fill();
      if (ax !== bx || az !== bz) { c.beginPath(); c.arc(bx - px, bz - pz, r, 0, Math.PI * 2); c.fill(); c.lineWidth = 2 * r; c.lineCap = 'butt'; c.beginPath(); c.moveTo(ax - px, az - pz); c.lineTo(bx - px, bz - pz); c.stroke(); }
    } };
    const [A, B] = L.map((cv) => { cv.width = R; cv.height = R; const c = cv.getContext('2d'); c.setTransform(rctx.getTransform()); return c; });
    A.fillStyle = 'rgba(10,12,16,0.62)'; A.fillRect(-px - 4000, -pz - 4000, 8000 + mapCanvas.width, 8000 + mapCanvas.height);
    A.globalCompositeOperation = 'destination-out'; A.fillStyle = A.strokeStyle = '#000'; caps(A, 0); A.globalCompositeOperation = 'source-over';
    B.fillStyle = B.strokeStyle = '#ff9d2e'; caps(B, 2.4 / s); B.globalCompositeOperation = 'destination-out'; B.fillStyle = B.strokeStyle = '#000'; caps(B, 0);
    rctx.save(); rctx.setTransform(1, 0, 0, 1, 0, 0); rctx.drawImage(L[0], 0, 0); rctx.drawImage(L[1], 0, 0); rctx.restore();
  }
  rctx.restore();
  // a delivery's destination (or the stall to collect it from): a yellow dot, held on the rim when it is further away
  const JT = WALK.on && jobTarget();
  if (JT) {
    const [ax, az] = mapXY(JT.x, JT.z), ca = Math.cos(view.az), sa = Math.sin(view.az), ux = (ax - px) * s, uz = (az - pz) * s;
    let rx = ux * ca - uz * sa, ry = ux * sa + uz * ca; const l = Math.hypot(rx, ry), lim = R / 2 - 12; if (l > lim) { rx *= lim / l; ry *= lim / l; }
    rctx.beginPath(); rctx.arc(R / 2 + rx, R / 2 + ry, 9, 0, Math.PI * 2); rctx.fillStyle = '#ffc53d'; rctx.fill(); rctx.lineWidth = 3; rctx.strokeStyle = '#1b1206'; rctx.stroke();
  }
  // player marker
  rctx.save(); rctx.translate(R / 2, R / 2);
  rctx.beginPath(); rctx.moveTo(0, -15); rctx.lineTo(11, 12); rctx.lineTo(0, 6); rctx.lineTo(-11, 12); rctx.closePath();
  rctx.fillStyle = '#fff'; rctx.shadowColor = 'rgba(0,0,0,.6)'; rctx.shadowBlur = 6; rctx.fill(); rctx.restore();
  // north
  const nx = Math.sin(view.az), nz = -Math.cos(view.az), rr = R / 2 - 26;
  rctx.save(); rctx.translate(R / 2 + nx * rr, R / 2 + nz * rr);
  rctx.beginPath(); rctx.arc(0, 0, 17, 0, Math.PI * 2); rctx.fillStyle = '#111'; rctx.fill(); rctx.lineWidth = 3; rctx.strokeStyle = '#fff'; rctx.stroke();
  rctx.fillStyle = '#fff'; rctx.font = '800 20px "Barlow Condensed"'; rctx.textAlign = 'center'; rctx.textBaseline = 'middle'; rctx.fillText('N', 0, 1);
  rctx.restore();
  // edge shading
  const g = rctx.createRadialGradient(R / 2, R / 2, R * 0.3, R / 2, R / 2, R * 0.72);
  g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,0.45)'); rctx.fillStyle = g; rctx.fillRect(0, 0, R, R);
}
const bigmap = $('bigmap'), bmc = $('bigmapCanvas'), bml = $('bigmapLabels');
// The big map fills the screen and opens zoomed in round you (about 4 km across); drag to move, scroll / pinch / +- to
// zoom. District names shrink as you zoom out and the ones that would overlap are left out. On foot: tap anywhere to go
// there, or pick a place in the column on the right; from the air: tap to fly there.
const BM = { s: 0.1, cx: 0, cz: 0, raf: 0 };
function bmArea() {   // the free part of the screen (left of the column, or above the strip when upright): [w, h, sideW, stripH]
  const W = bigmap.clientWidth || VW(), H = bigmap.clientHeight || VH(), side = $('bigmapSide'), port = H > W;
  const sw = !port && side ? side.offsetWidth * 0.8 : 0, sh = port && side ? side.offsetHeight : 0;
  return [W - sw, H - sh, sw, sh];
}
function bmLimits() { const [w, h] = bmArea(), fit = Math.min(w / (MB.maxX - MB.minX), h / (MB.maxZ - MB.minZ)); return [fit * 0.9, 0.3]; }
function bmClamp() {
  const [lo, hi] = bmLimits(); BM.s = clamp(BM.s, lo, hi);
  BM.cx = clamp(BM.cx, MB.minX, MB.maxX); BM.cz = clamp(BM.cz, MB.minZ, MB.maxZ);
}
// screen (css px) <-> world: the view centre sits in the middle of the free area
function bmToScreen(x, z) { const [w, h] = bmArea(); return [w / 2 + (x - BM.cx) * BM.s, h / 2 + (z - BM.cz) * BM.s]; }
function bmToWorld(px, py) { const [w, h] = bmArea(); return [BM.cx + (px - w / 2) / BM.s, BM.cz + (py - h / 2) / BM.s]; }
function bmRedraw() { if (!BM.raf) BM.raf = requestAnimationFrame(() => { BM.raf = 0; bmDraw(); }); }
function bmDraw() {
  if (!bigmap.classList.contains('show')) return;
  const dpr = Math.min(devicePixelRatio || 1, 2.5), W = bigmap.clientWidth, H = bigmap.clientHeight;
  if (bmc.width !== Math.round(W * dpr) || bmc.height !== Math.round(H * dpr)) { bmc.width = Math.round(W * dpr); bmc.height = Math.round(H * dpr); }
  const c = bmc.getContext('2d'); c.setTransform(1, 0, 0, 1, 0, 0); c.fillStyle = '#2a2e35'; c.fillRect(0, 0, bmc.width, bmc.height);
  c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'high';
  // the part of the map image on screen (clipped to the image: some browsers draw nothing for a source rect beyond it)
  const src = mapHi || mapCanvas, k = src.width / mapCanvas.width, [x0, z0] = bmToWorld(0, 0), [x1, z1] = bmToWorld(W, H);
  let sx0 = (x0 - MB.minX) / MS * k, sz0 = (z0 - MB.minZ) / MS * k, sx1 = (x1 - MB.minX) / MS * k, sz1 = (z1 - MB.minZ) / MS * k;
  const fx = (v) => (v / k * MS + MB.minX), fz = (v) => (v / k * MS + MB.minZ);
  const cx0 = clamp(sx0, 0, src.width), cz0 = clamp(sz0, 0, src.height), cx1 = clamp(sx1, 0, src.width), cz1 = clamp(sz1, 0, src.height);
  if (cx1 > cx0 && cz1 > cz0) {
    const [dx0, dy0] = bmToScreen(fx(cx0), fz(cz0)), [dx1, dy1] = bmToScreen(fx(cx1), fz(cz1));
    c.drawImage(src, cx0, cz0, cx1 - cx0, cz1 - cz0, dx0 * dpr, dy0 * dpr, (dx1 - dx0) * dpr, (dy1 - dy0) * dpr);
  }
  const foot = WALK.on;
  if (foot) {   // you: an arrow the way you face
    const P = WALK.P, [a, b] = bmToScreen(P.x, P.z), r = 9 * dpr;
    c.save(); c.translate(a * dpr, b * dpr); c.beginPath(); c.arc(0, 0, r * 1.9, 0, Math.PI * 2); c.fillStyle = 'rgba(255,157,46,.25)'; c.fill();
    c.rotate(Math.atan2(Math.sin(P.th), Math.cos(P.th)) + Math.PI / 2); c.beginPath(); c.moveTo(0, -r * 1.3); c.lineTo(r, r); c.lineTo(0, r * 0.45); c.lineTo(-r, r); c.closePath();
    c.fillStyle = '#ff9d2e'; c.fill(); c.lineWidth = 2 * dpr; c.strokeStyle = '#1b1206'; c.stroke(); c.restore();
  } else {   // what the camera sees now
    const Q = visibleQuad(); c.beginPath(); Q.forEach(([x, z], i) => { const [a, b] = bmToScreen(x, z); i ? c.lineTo(a * dpr, b * dpr) : c.moveTo(a * dpr, b * dpr); }); c.closePath();
    c.lineWidth = 2 * dpr; c.strokeStyle = '#ff9d2e'; c.stroke(); c.fillStyle = 'rgba(255,157,46,.15)'; c.fill();
  }
  // district names: smaller the further out you zoom (9 px for the whole city, 15 px close in); bigger districts first,
  // and a name that would overlap one already placed (or the pins) is left out
  bml.innerHTML = '';
  const fs = clamp(11 + 2.2 * Math.log2(BM.s / 0.05), 9, 15), boxes = [];
  const hit = (b) => boxes.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]);
  if (foot) for (const T of travelPlaces()) {
    const [a, b] = bmToScreen(T.x, T.z), d = document.createElement('button'); d.className = 'pin'; d.innerHTML = `<i></i>${T.name}`;
    d.style.left = a + 'px'; d.style.top = b + 'px'; d.onclick = (e) => { e.stopPropagation(); bmGo(T); };
    bml.appendChild(d); const w = T.name.length * 8 + 34; boxes.push([a - w / 2, b - 34, a + w / 2, b + 4]);
  }
  const names = [...META.wards.map((w) => [w, w.area || 0]), ...EXTRA_AREAS.map((w) => [w, 0])].sort((p, q) => q[1] - p[1]);
  for (const [w] of names) {
    const [a, b] = bmToScreen(w.x, w.z); if (a < -60 || b < -20 || a > W + 60 || b > H + 20) continue;
    const hw = (w.name.length * fs * 0.62 + w.name.length * fs * 0.12) / 2 + 3, hh = fs * 0.7, box = [a - hw, b - hh, a + hw, b + hh];
    if (hit(box)) continue; boxes.push(box);
    const d = document.createElement('div'); d.textContent = w.name; d.style.left = a + 'px'; d.style.top = b + 'px'; d.style.fontSize = fs.toFixed(1) + 'px';
    bml.appendChild(d);
  }
}
function openBigMap() {
  if (CFG.start && !WALK.on) return;
  const foot = WALK.on, F = foot ? walkFocus() : { x: view.tx, z: view.tz };
  const lock = foot && eatBusy();
  bigmap.classList.toggle('foot', foot); bigmap.classList.toggle('eatlock', lock);
  $('bigmapTitle').querySelector('small').textContent = lock ? 'Finish eating to go somewhere · drag to look round' : foot ? 'Tap anywhere to go there · drag to move · pinch to zoom' : 'Tap anywhere to fly there · drag to move';
  const G = $('bigmapGo'); G.innerHTML = '';
  if (foot) for (const T of travelPlaces()) { const b = document.createElement('button'); b.innerHTML = `<b>${T.name}</b><small>${T.sub}</small>`; b.onclick = () => bmGo(T); G.appendChild(b); }
  bigmap.classList.add('show');
  if (document.pointerLockElement) document.exitPointerLock();
  const [w] = bmArea(); BM.cx = F.x; BM.cz = F.z; BM.s = w / 4000; bmClamp(); bmDraw();
}
function bmClose() { bigmap.classList.remove('show'); }
function bmGo(T) { if (eatHold()) { eatBlock(true); return; } if (JOB.cur) { toast('Finish the delivery first, or cancel it (✕ on the banner)'); return; } bmClose(); travelTo(T); }   // eating: the map stays open, you stay put
function bmZoom(f, px, py) {   // zoom by f about a screen point (css px), keeping the world point under it in place
  const [wx, wz] = px == null ? [BM.cx, BM.cz] : bmToWorld(px, py);
  BM.s *= f; bmClamp();
  if (px != null) { const [ax, az] = bmToWorld(px, py); BM.cx += wx - ax; BM.cz += wz - az; bmClamp(); }
  bmRedraw();
}
// ---- going somewhere on foot: the places made to visit, or anywhere you tap on the map (the footpath of the nearest road)
function travelPlaces() {
  const out = [];
  if (LOVE_AT) out.push({ id: 'love', name: 'I ❤ Amdavad', sub: 'Riverfront', x: LOVE_AT.x + LOVE_AT.nx * 13, z: LOVE_AT.z + LOVE_AT.nz * 13, face: [LOVE_AT.x, LOVE_AT.z] });
  if (MANEK) out.push({ id: 'manek', name: 'Manek Chowk', sub: 'Night food market', x: MANEK.spawn[0], z: MANEK.spawn[1], face: MANEK.face });
  if (SIDI.meshes) { const p = SIDI.F(19.5, -7.75), f = SIDI.F(4, 0); out.push({ id: 'sidi', name: 'Sidi Saiyyed Mosque', sub: 'Sidi Saiyyed ni Jali', x: p[0], z: p[2], face: [f[0], f[2]] }); }
  if (KNK.meshes) out.push({ id: 'kankaria', name: 'Kankaria Lake', sub: 'Nagina Wadi, toy train, balloon', x: (KNK.BR.x0 + KNK.BR.x1) / 2, z: KNK.BR.z1 + 6, face: [(KNK.BR.x0 + KNK.BR.x1) / 2, KNK.C[1]] });
  if (NMS.meshes) { const p = NMS.P(NMS.R.stair + 12, NMS.TUN), f = NMS.C; out.push({ id: 'stadium', name: 'Narendra Modi Stadium', sub: 'Motera · world\'s largest cricket ground', x: p[0], z: p[2], face: [f[0], f[1]] }); }
  if (ADJ.meshes) { const p = ADJ.F(-8, 0), f = ADJ.F(10, 0); out.push({ id: 'adalaj', name: 'Adalaj Stepwell', sub: 'Rudabai ni Vav · 1499', x: p[0], z: p[2], face: [f[0], f[2]] }); }
  return out;
}
function travelTo(T) {
  const W = WALK; if (!W.on) return;
  if (eatHold()) { eatBlock(true); return; }   // eating, or carrying a plate: finish first (the map stays open to look round)
  if (JOB.cur) { toast('Finish the delivery first, or cancel it (✕ on the banner)'); return; }
  if (W.ride) W.ride = null;
  if (W.panel) closeAvatar();
  const [sx, sz] = T.face ? [T.x, T.z] : findSpawn(T.x, T.z), P = W.P;
  Object.assign(P, { x: sx, z: sz, y: groundAt(sx, sz, 0), v: 0, vy: 0 });
  if (T.face) P.th = Math.atan2(T.face[1] - sz, T.face[0] - sx);
  W.yaw = Math.atan2(-Math.cos(P.th), -Math.sin(P.th)); W.pitch = 0.1; W.dist = W.mode === 'walk' ? 5.2 : 6; W.tgtS = null; W.mv = null;
  W.holder.visible = true; W.spawnFix = T.face ? 0 : 6; WCOL.stale = true; dirty = true;
  walkUI(); hudPop(T.name || 'Amdavad', 'area'); toast(T.name ? `Welcome to ${T.name}` : 'Loading the streets round you…');
}
// drag to move, two fingers to pinch, the wheel to zoom; a tap (no drag) goes / flies there
{
  const inner = $('bigmapInner'), pts = new Map(); let tap = null, pinch = null;
  inner.addEventListener('pointerdown', (e) => {
    try { inner.setPointerCapture(e.pointerId); } catch (_) {} pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size === 1) tap = { x: e.clientX, y: e.clientY, t: performance.now(), moved: false };
    else { tap = null; const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), s: BM.s }; }
  });
  inner.addEventListener('pointermove', (e) => {
    const was = pts.get(e.pointerId); if (!was) return;
    const now = [e.clientX, e.clientY]; pts.set(e.pointerId, now);
    if (pts.size === 2 && pinch) {
      const [a, b] = [...pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]), r = bigmap.getBoundingClientRect();
      const mx = (a[0] + b[0]) / 2 - r.left, my = (a[1] + b[1]) / 2 - r.top;
      bmZoom(pinch.s * d / pinch.d / BM.s, mx, my);
      return;
    }
    if (tap && Math.hypot(now[0] - tap.x, now[1] - tap.y) > 6) { tap.moved = true; inner.classList.add('drag'); }
    if (tap && tap.moved) { BM.cx -= (now[0] - was[0]) / BM.s; BM.cz -= (now[1] - was[1]) / BM.s; bmClamp(); bmRedraw(); }
  });
  const up = (e) => {
    if (!pts.has(e.pointerId)) return; pts.delete(e.pointerId); inner.classList.remove('drag');
    if (pts.size < 2) pinch = null;
    if (tap && !tap.moved && pts.size === 0 && performance.now() - tap.t < 600 && e.type === 'pointerup') {
      const r = bigmap.getBoundingClientRect(), [x, z] = bmToWorld(e.clientX - r.left, e.clientY - r.top);
      if (WALK.on) { const b = META.bounds; bmGo({ x: clamp(x, b.minX + 300, b.maxX - 300), z: clamp(z, b.minZ + 300, b.maxZ - 300) }); } else { bmClose(); flyTo(x, z, 1.4); }
    }
    if (pts.size === 0) tap = null;
  };
  inner.addEventListener('pointerup', up); inner.addEventListener('pointercancel', up);
  inner.addEventListener('wheel', (e) => { e.preventDefault(); const r = bigmap.getBoundingClientRect(); bmZoom(Math.exp(-clamp(e.deltaY, -150, 150) * 0.0025), e.clientX - r.left, e.clientY - r.top); }, { passive: false });
  for (const b of document.querySelectorAll('#bigmapZoom button')) b.onclick = (e) => { e.stopPropagation(); bmZoom(b.dataset.z === 'in' ? 1.6 : 1 / 1.6); };
  $('bigmapClose').onclick = (e) => { e.stopPropagation(); bmClose(); };
  addEventListener('resize', () => { if (bigmap.classList.contains('show')) { bmClamp(); bmRedraw(); } });
}
$('radarWrap').addEventListener('click', openBigMap);
$('bMap').addEventListener('click', openBigMap);

// ---------------------------------------------------------------- location readout
const wD = $('wD'), wR = $('wR'), wM = $('wM');
function pip(rings, x, z) {
  let inside = false;
  for (const ring of rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], zi = ring[i][1], xj = ring[j][0], zj = ring[j][1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
let lastWhere = '';
function updateWhere(x, z) {
  let d = null;
  for (const p of PLACES) if (p.test(x, z, WALK.on ? WALK.P.y : 0)) { d = p.name; break; }
  if (!d) for (const w of META.wards) { if (pip(w.rings, x, z)) { d = w.name; break; } }
  if (!d) { let best = 1e9; for (const a of EXTRA_AREAS) { const dd = Math.hypot(a.x - x, a.z - z); if (dd < best && dd < 3500) { best = dd; d = a.name; } } }
  if (!d) d = 'Ahmedabad Outskirts';
  const ri = ROADS ? nearestRoad(x, z) : -1;
  const road = ri >= 0 ? (ROADS.name[ri] !== 65535 ? META.roadNames[ROADS.name[ri]] : ['Lane', 'Residential street', 'Street', 'Road', 'Slip road', 'Road', 'Main road', 'BRTS corridor', 'Highway', 'Expressway'][ROADS.cls[ri]]) : '';
  const o = META.origin; const lon = x / o.kx + o.lon, lat = -z / o.ky + o.lat;
  const key = d + '|' + road;
  if (key !== lastWhere) { wD.textContent = d; wR.textContent = road; lastWhere = key; }
  if (WALK.on && d !== WALK.area) { WALK.area = d; hudPop(d, 'area'); }
  wM.textContent = `${lat.toFixed(4)}° N · ${lon.toFixed(4)}° E`;
}

// ---------------------------------------------------------------- search
let SEARCH = [];
function initSearch() {
  for (const w of META.wards) SEARCH.push({ t: w.name, k: 'district', x: w.x, z: w.z, m: 3.2 });
  for (const w of EXTRA_AREAS) SEARCH.push({ t: w.name, k: 'area', x: w.x, z: w.z, m: 3.2 });
  for (const l of META.landmarks) SEARCH.push({ t: l.name, k: 'landmark', x: l.x, z: l.z, m: 0.9 });
  for (const s of META.stations) SEARCH.push({ t: s.name + ' Station', k: 'station', x: s.x, z: s.z, m: 0.9 });
  if (TR) for (const s of TR.metro.stations) if (!(s.corr === 'red' && s.id === 'GMRCL_OLD_HIGH_COURT')) SEARCH.push({ t: s.n + ' Metro', k: 'station', x: s.x, z: s.z, m: 0.7 });
  if (TR && TR.brts) for (const s of TR.brts.stations) SEARCH.push({ t: s.n + ' BRTS', k: 'station', x: s.x, z: s.z, m: 0.6 });
  for (const [ni, x, z, L] of META.searchRoads) SEARCH.push({ t: META.roadNames[ni], k: 'road', x, z, m: 1.1, L });
}
const qEl = $('q'), resEl = $('results'); let resItems = [], resSel = 0;
function doSearch() {
  const q = qEl.value.trim().toLowerCase();
  resEl.innerHTML = ''; resItems = [];
  if (!q) { resEl.style.display = 'none'; return; }
  const ll = q.match(/^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/);
  if (ll) {
    const lat = +ll[1], lon = +ll[2], o = META.origin;
    resItems.push({ t: `${lat}, ${lon}`, k: 'coords', x: (lon - o.lon) * o.kx, z: -(lat - o.lat) * o.ky, m: 0.8 });
  }
  const scored = [];
  for (const it of SEARCH) {
    const t = it.t.toLowerCase(); const i = t.indexOf(q);
    if (i < 0) continue;
    scored.push([(i === 0 ? 0 : 1) + (it.k === 'road' ? 0.5 : 0) - (it.L || 0) / 1e6, it]);
  }
  scored.sort((a, b) => a[0] - b[0]);
  for (const [, it] of scored.slice(0, 8)) resItems.push(it);
  resItems.forEach((it, i) => {
    const d = document.createElement('div'); d.innerHTML = `${it.t}<span>${it.k}</span>`; if (i === resSel) d.classList.add('sel');
    d.addEventListener('mousedown', (e) => { e.preventDefault(); pick(it); }); resEl.appendChild(d);
  });
  resEl.style.display = resItems.length ? 'block' : 'none';
}
function pick(it) { qEl.value = it.t; resEl.style.display = 'none'; qEl.blur(); flyTo(it.x, it.z, it.m); }
qEl.addEventListener('input', () => { resSel = 0; doSearch(); });
qEl.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { resSel = Math.min(resSel + 1, resItems.length - 1); doSearch(); e.preventDefault(); }
  else if (e.key === 'ArrowUp') { resSel = Math.max(resSel - 1, 0); doSearch(); e.preventDefault(); }
  else if (e.key === 'Enter' && resItems[resSel]) pick(resItems[resSel]);
  else if (e.key === 'Escape') { qEl.blur(); resEl.style.display = 'none'; }
  e.stopPropagation();
});
qEl.addEventListener('blur', () => setTimeout(() => (resEl.style.display = 'none'), 150));

// ---------------------------------------------------------------- animation: fly & rotate
let fly = null, rot = null;
function flyTo(x, z, mpp, dur) {
  const d = Math.hypot(x - view.tx, z - view.tz);
  fly = { t: 0, dur: dur || clamp(0.9 + d / 9000, 1.0, 2.6), x0: view.tx, z0: view.tz, x1: x, z1: z, m0: view.mpp, m1: mpp, mm: Math.max(view.mpp, mpp, d / 1400) };
  lastInteract = performance.now();
}
function rotateBy(delta) {
  const target = (rot ? rot.a1 : view.az) + delta;
  rot = { t: 0, a0: view.az, a1: target }; lastInteract = performance.now();
}
function stepAnims(dt) {
  let moved = false;
  if (fly) {
    fly.t = Math.min(1, fly.t + dt / fly.dur); const t = ease(fly.t);
    view.tx = lerp(fly.x0, fly.x1, t); view.tz = lerp(fly.z0, fly.z1, t);
    const lm0 = Math.log(fly.m0), lm1 = Math.log(fly.m1), lmm = Math.log(fly.mm);
    view.mpp = Math.exp(t < 0.5 ? lerp(lm0, lmm, ease(t * 2)) : lerp(lmm, lm1, ease((t - 0.5) * 2)));
    if (fly.t >= 1) fly = null; moved = true;
  }
  if (rot) {
    rot.t = Math.min(1, rot.t + dt / 0.65); view.az = lerp(rot.a0, rot.a1, ease(rot.t));
    if (rot.t >= 1) rot = null; moved = true;
  }
  return moved;
}

// ---------------------------------------------------------------- input
let drag = null; const pointers = new Map();
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('pointerdown', (e) => {
  try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
  if (WALK.on) { walkPointerDown(e); return; } pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  fly = null;
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    drag = { pinch: true, d: Math.hypot(a.x - b.x, a.y - b.y), ang: Math.atan2(b.y - a.y, b.x - a.x), mpp: view.mpp, az: view.az };
  } else drag = { x: e.clientX, y: e.clientY, rot: e.button === 2 || e.shiftKey || e.ctrlKey };
  canvas.classList.add('dragging');
});
canvas.addEventListener('pointermove', (e) => {
  if (WALK.on) { walkPointerMove(e); return; }
  mouse.x = e.clientX; mouse.y = e.clientY; mouse.in = true;
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (!drag) { whereDirty = true; return; }
  lastInteract = performance.now();
  if (drag.pinch && pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y), ang = Math.atan2(b.y - a.y, b.x - a.x);
    view.mpp = clamp(drag.mpp * drag.d / d, 0.06, 45); view.az = drag.az - (ang - drag.ang); dirty = true; return;
  }
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y; drag.x = e.clientX; drag.y = e.clientY;
  if (drag.rot) { view.az -= dx * 0.006; rot = null; }
  else {
    const m = view.mpp, ca = Math.cos(view.az), sa = Math.sin(view.az);
    view.tx -= ca * dx * m; view.tz -= -sa * dx * m;
    const k = dy * m / Math.sin(EL);
    view.tx += -sa * k; view.tz += -ca * k;
  }
  clampView(); dirty = true;
});
const endDrag = (e) => { if (WALK.on) { WALK.drag = null; pointers.clear(); drag = null; return; } pointers.delete(e.pointerId); if (pointers.size === 0) { drag = null; canvas.classList.remove('dragging'); } else if (pointers.size === 1) { const [p] = pointers.values(); drag = { x: p.x, y: p.y }; } };
canvas.addEventListener('pointerup', endDrag); canvas.addEventListener('pointercancel', endDrag);
canvas.addEventListener('pointerleave', () => { mouse.in = false; whereDirty = true; });
canvas.addEventListener('wheel', (e) => {
  e.preventDefault(); fly = null;
  if (WALK.on) { walkWheel(e); return; }
  const f = Math.exp(clamp(e.deltaY, -120, 120) * (e.ctrlKey ? 0.01 : 0.0022));
  zoomAt(e.clientX, e.clientY, f);
}, { passive: false });
function zoomAt(sx, sy, f) {
  updateCamera(); const [ax, az] = screenToGround(sx, sy);
  view.mpp = clamp(view.mpp * f, 0.06, 45); updateCamera();
  const [bx, bz] = screenToGround(sx, sy);
  view.tx += ax - bx; view.tz += az - bz; clampView(); dirty = true; lastInteract = performance.now();
}
const mouse = { x: 0, y: 0, in: false }; let whereDirty = true;
const keys = new Set();
window.addEventListener('keydown', (e) => {
  if (e.target === qEl) return;
  const k = e.key.toLowerCase();
  if (WALK.on && walkKey(e, k)) return;
  if (k === 'f' && CFG.walk && !WALK.on && e.target.tagName !== 'INPUT') { enterWalk(); return; }
  if (k === 'q') rotateBy(Math.PI / 2);
  else if (k === 'e') rotateBy(-Math.PI / 2);
  else if (k === 'n' && CFG.times.includes('night')) setTime(todName === 'night' ? 'noon' : 'night');
  else if (k === 't') { const o = CFG.times; setTime(o[(o.indexOf(todName) + 1) % o.length]); }
  else if (k === 'r' && CFG.weather) { const o = Object.keys(WXK); setWeather(o[(o.indexOf(wxName) + 1) % o.length]); }
  else if (k === 'm') bigmap.classList.contains('show') ? bigmap.classList.remove('show') : openBigMap();
  else if (k === 'escape') bigmap.classList.remove('show');
  else if (k === '/') { e.preventDefault(); qEl.focus(); }
  else if (k === '+' || k === '=') zoomAt(VW() / 2, VH() / 2, 0.7);
  else if (k === '-' || k === '_') zoomAt(VW() / 2, VH() / 2, 1.4);
  else keys.add(k);
});
window.addEventListener('keyup', (e) => {
  keys.delete(e.key.toLowerCase());
  if (WALK.on && !WALK.menu && e.key === ' ' && e.target && e.target.tagName === 'BUTTON') e.preventDefault();   // browsers click a focused button on Space's release
});
function stepKeys(dt) {
  if (WALK.on) return false;
  let dx = 0, dy = 0;
  if (keys.has('w') || keys.has('arrowup')) dy += 1; if (keys.has('s') || keys.has('arrowdown')) dy -= 1;
  if (keys.has('a') || keys.has('arrowleft')) dx -= 1; if (keys.has('d') || keys.has('arrowright')) dx += 1;
  if (!dx && !dy) return false;
  const sp = 700 * view.mpp * dt, ca = Math.cos(view.az), sa = Math.sin(view.az);
  view.tx += ca * dx * sp - sa * dy * sp / Math.sin(EL) * 0.5; view.tz += -sa * dx * sp - ca * dy * sp / Math.sin(EL) * 0.5;
  clampView(); lastInteract = performance.now(); return true;
}
$('bRotL').onclick = () => rotateBy(Math.PI / 2);
$('bRotR').onclick = () => rotateBy(-Math.PI / 2);
$('bIn').onclick = () => zoomAt(VW() / 2, VH() / 2, 0.6);
$('bOut').onclick = () => zoomAt(VW() / 2, VH() / 2, 1.65);
const toggle = (id, key, after) => { $(id).onclick = () => { settings[key] = !settings[key]; $(id).classList.toggle('on', settings[key]); after && after(); dirty = true; }; };
toggle('bShadow', 'shadows'); toggle('bTrees', 'trees'); toggle('bLabels', 'labels');
toggle('bRetro', 'retro', () => {
  const pr = settings.retro ? 0.34 : basePR; renderer.setPixelRatio(pr); composer?.setPixelRatio(pr);
  renderer.setSize(VW(), VH(), false); composer?.setSize(VW(), VH()); canvas.classList.toggle('retro', settings.retro);
});
document.querySelectorAll('#timebar button').forEach((b) => (b.onclick = () => setTime(b.dataset.t)));
window.addEventListener('resize', () => {
  pcam.aspect = VW() / VH(); pcam.updateProjectionMatrix();
  renderer.setSize(VW(), VH(), false); composer?.setSize(VW(), VH()); dirty = true;
});

// ---------------------------------------------------------------- transit geometry helpers
// TGeo: positions, normals, vertex colours and a vec4 'aK' (kind, across-offset, chainage, spare) for the
// metro and riverfront shaders; meshes are split into the same culled tiles as the ground layers.
let TR = null;
class TGeo {
  constructor() { this.p = []; this.n = []; this.c = []; this.k = []; this.i = []; }
  v(x, y, z, nx, ny, nz, col, k) {
    this.p.push(x, y, z); this.n.push(nx, ny, nz); this.c.push(col[0], col[1], col[2]); this.k.push(k[0], k[1], k[2], k[3] || 0);
    return this.p.length / 3 - 1;
  }
  quad(p0, p1, p2, p3, n, col, k = [0, 0, 0, 0]) {
    const ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2], bx = p2[0] - p0[0], by = p2[1] - p0[1], bz = p2[2] - p0[2];
    if ((ay * bz - az * by) * n[0] + (az * bx - ax * bz) * n[1] + (ax * by - ay * bx) * n[2] < 0) { const t = p1; p1 = p3; p3 = t; }
    const a = this.v(...p0, ...n, col, k), b = this.v(...p1, ...n, col, k), c = this.v(...p2, ...n, col, k), d = this.v(...p3, ...n, col, k);
    this.i.push(a, b, c, a, c, d);
  }
  // box in a local frame: centre (cx,cz), along (ux,uz) half ha, across half hc, y0..y1
  box(cx, cz, ux, uz, ha, hc, y0, y1, col, k, faces = 31) {
    const vx = -uz, vz = ux, P = (sa, sc, y) => [cx + ux * ha * sa + vx * hc * sc, y, cz + uz * ha * sa + vz * hc * sc];
    if (faces & 1) this.quad(P(-1, -1, y0), P(1, -1, y0), P(1, -1, y1), P(-1, -1, y1), [-vx, 0, -vz], col, k);
    if (faces & 2) this.quad(P(1, 1, y0), P(-1, 1, y0), P(-1, 1, y1), P(1, 1, y1), [vx, 0, vz], col, k);
    if (faces & 4) this.quad(P(1, -1, y0), P(1, 1, y0), P(1, 1, y1), P(1, -1, y1), [ux, 0, uz], col, k);
    if (faces & 8) this.quad(P(-1, 1, y0), P(-1, -1, y0), P(-1, -1, y1), P(-1, 1, y1), [-ux, 0, -uz], col, k);
    if (faces & 16) this.quad(P(-1, -1, y1), P(1, -1, y1), P(1, 1, y1), P(-1, 1, y1), [0, 1, 0], col, k);
    if (faces & 32) this.quad(P(-1, -1, y0), P(1, -1, y0), P(1, 1, y0), P(-1, 1, y0), [0, -1, 0], col, k);
  }
  // vertical prism from a convex polygon given in a local (along, across) frame
  prism(cx, cz, ux, uz, poly, y0, y1, col, k, top = true) {
    const vx = -uz, vz = ux, W = poly.map(([a, c]) => [cx + ux * a + vx * c, cz + uz * a + vz * c]);
    for (let i = 0; i < W.length; i++) {
      const A = W[i], B = W[(i + 1) % W.length], ex = B[0] - A[0], ez = B[1] - A[1], l = Math.hypot(ex, ez) || 1;
      const mx = (A[0] + B[0]) / 2 - cx, mz = (A[1] + B[1]) / 2 - cz;
      let nx = ez / l, nz = -ex / l; if (nx * mx + nz * mz < 0) { nx = -nx; nz = -nz; }
      this.quad([A[0], y0, A[1]], [B[0], y0, B[1]], [B[0], y1, B[1]], [A[0], y1, A[1]], [nx, 0, nz], col, k);
    }
    if (top) for (let i = 1; i < W.length - 1; i++) {
      const a = this.v(W[0][0], y1, W[0][1], 0, 1, 0, col, k), b = this.v(W[i][0], y1, W[i][1], 0, 1, 0, col, k), c = this.v(W[i + 1][0], y1, W[i + 1][1], 0, 1, 0, col, k);
      this.i.push(a, c, b);
    }
  }
  tiles(mat, yr, { shadow = true, order = 10 } = {}) {
    if (!this.p.length) return [];
    const pos = new Float32Array(this.p);
    const attrs = { position: new THREE.BufferAttribute(pos, 3), normal: new THREE.Float32BufferAttribute(this.n, 3),
      color: new THREE.Float32BufferAttribute(this.c, 3), aK: new THREE.Float32BufferAttribute(this.k, 4) };
    return tileSplit(attrs, this.i, (i) => pos[i * 3], (i) => pos[i * 3 + 2], yr, (g) => {
      const m = new THREE.Mesh(g, mat); m.castShadow = shadow; m.receiveShadow = true; m.renderOrder = order; m.matrixAutoUpdate = false; return [m];
    });
  }
}
const lin = (h) => { const c = new THREE.Color(h); return [c.r, c.g, c.b]; };
// left normals (miter) of a flat [x,z,...] polyline, as in roads
function lnormals(P) {
  const n = P.length / 2, N = new Float32Array(n * 2), M = new Float32Array(n);
  for (let j = 0; j < n; j++) {
    let dx0, dz0, dx1, dz1;
    if (j > 0) { dx0 = P[j * 2] - P[j * 2 - 2]; dz0 = P[j * 2 + 1] - P[j * 2 - 1]; const l = Math.hypot(dx0, dz0) || 1; dx0 /= l; dz0 /= l; }
    if (j < n - 1) { dx1 = P[j * 2 + 2] - P[j * 2]; dz1 = P[j * 2 + 3] - P[j * 2 + 1]; const l = Math.hypot(dx1, dz1) || 1; dx1 /= l; dz1 /= l; }
    if (j === 0) { dx0 = dx1; dz0 = dz1; } if (j === n - 1) { dx1 = dx0; dz1 = dz0; }
    // 'map-left' of travel in three.js coordinates (z = -north) is (dz, -dx)
    let mx = dz0 + dz1, mz = -(dx0 + dx1); const ml = Math.hypot(mx, mz);
    if (ml < 1e-6) { mx = dz1; mz = -dx1; } else { mx /= ml; mz /= ml; }
    const dot = mx * dz1 + mz * -dx1;
    N[j * 2] = mx; N[j * 2 + 1] = mz; M[j] = Math.min(1 / Math.max(dot, 0.3), 3);
  }
  return [N, M];
}

const TR_SHADE = `
  vec3 wn = normalize(vLN);
  float kind = vK.x;`;
// metro concrete, rails on the trough floor, station glass / roof / platforms (aK.x = kind, aK.y = across offset, aK.z = chainage)
const MET = hook(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }), {
  vHead: 'attribute vec4 aK; varying vec4 vK; varying vec3 vLN;', vBody: 'vK = aK; vLN = normal;',
  fHead: 'varying vec4 vK; varying vec3 vLN;',
  fColor: TR_SHADE + `
  vec3 c = diffuseColor.rgb;
  float px = length(fwidth(vWPos.xz)); float det = 1.0 - smoothstep(0.06, 0.22, px);
  if (kind > 3.5 && kind < 4.5) {          // trough / track floor: plinths, running rails, third rail
    float v = vK.y; float at = abs(v); float tv = abs(at - 2.35);
    vec3 b = vec3(0.56,0.55,0.52) * (0.9 + 0.12*vnoise(mod(vWPos.xz*2.0, 1024.0)));
    float plinth = 1.0 - step(0.95, tv);
    b = mix(b, vec3(0.64,0.63,0.60), plinth);
    float fast = step(fract(vK.z / 0.65), 0.18) * plinth;
    b = mix(b, vec3(0.30,0.30,0.30), fast * det);
    float rail = 1.0 - smoothstep(0.035, 0.07, abs(tv - 0.7175));
    b = mix(b, vec3(0.80,0.80,0.82), rail * max(det, 0.6));
    float third = (1.0 - smoothstep(0.04, 0.08, abs(at - 3.85))) ;
    b = mix(b, vec3(0.62,0.58,0.40), third * det);
    c = pow(b, vec3(2.2));
  } else if (kind > 0.5 && kind < 1.5) {   // glass with mullions + warm interior at night
    vec2 t = normalize(vec2(-wn.z, wn.x)); float u = dot(vWPos.xz, t);
    float m = max(1.0 - smoothstep(0.03, 0.06, abs(fract(u / 1.8) - 0.5) * 1.8 - 0.84), 1.0 - smoothstep(0.03, 0.06, abs(fract(vWPos.y / 2.0) - 0.5) * 2.0 - 0.94));
    vec3 g = mix(vec3(0.20,0.29,0.34), vec3(0.42,0.55,0.62), smoothstep(0.0, 1.0, fract(vWPos.y / 2.0)));
    c = pow(mix(g, vec3(0.78,0.79,0.80), m * det), vec3(2.2));
    xEm = vec3(1.0, 0.86, 0.62) * 1.1 * uNight * (1.0 - m);
  } else if (kind > 1.5 && kind < 2.5) {   // roof sheeting: standing seams along the station
    float seam = 1.0 - smoothstep(0.02, 0.05, abs(fract(vK.y / 0.6) - 0.5) * 0.6 - 0.25);
    c *= 0.92 + 0.08 * seam * det + 0.06*vnoise(mod(vWPos.xz*0.3, 1024.0));
    float sky = step(abs(vK.y), 1.3);
    c = mix(c, pow(vec3(0.55,0.68,0.76), vec3(2.2)), sky);
  } else if (kind > 2.5 && kind < 3.5) {   // platform: granite + yellow tactile edge strip
    float e = abs(vK.y);
    c = pow(vec3(0.74,0.72,0.69) * (0.94 + 0.08*vnoise(mod(vWPos.xz*3.0, 1024.0))), vec3(2.2));
    c = mix(c, pow(vec3(0.95,0.78,0.10), vec3(2.2)), step(e, 4.55) * step(4.0, e));
    xEm = vec3(1.0,0.92,0.78) * 0.6 * uNight;
  } else if (kind > 4.5 && kind < 5.5) {   // tunnel mouth
    c = vec3(0.01);
  } else {
    c *= 0.9 + 0.12*vnoise(mod(vWPos.xz*0.6 + vWPos.y*0.4, 1024.0));
    c *= mix(0.86, 1.0, smoothstep(0.0, 3.0, vWPos.y));
  }
  diffuseColor.rgb = c;`,
});
// cars: white body, dark window band, line-colour stripe (instanceColor), cab glazing on the end faces
const TRAINMAT = hook(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: .43, metalness: .28, envMapIntensity: .58 }), {
  vHead: 'attribute vec4 finish; varying vec3 vLN; varying float vFinish;', vBody: 'vLN = normal; vFinish=finish.x;', fHead: 'varying vec3 vLN; varying float vFinish;',
  surface: 'roughnessFactor = mix(.48,.16,max(win, endf * step(1.9,y)*step(y,3.)));',
  fColor: `
  vec3 lc = diffuseColor.rgb; vec3 n = normalize(vLN); float y = vWPos.y; float x = vWPos.x;
  vec3 c = vec3(0.86,0.87,0.88);
  float side = step(0.6, abs(n.z)); float endf = step(0.6, abs(n.x));
  float win = step(1.75, y) * step(y, 2.85) * side * step(0.18, abs(fract(x / 2.75) - 0.5));
  float door = side * step(abs(fract((x + 0.4) / 5.45) - 0.5), 0.12) * step(0.95, y) * step(y, 3.05);
  c = mix(c, vec3(0.70,0.72,0.74), door);
  c = mix(c, vec3(0.10,0.13,0.16), max(win, door * step(1.75, y) * step(y, 2.85)));
  c = mix(c, pow(lc, vec3(1.0/2.2)), step(1.38, y) * step(y, 1.62) * side);
  c = mix(c, vec3(0.08,0.10,0.12), endf * step(1.9, y) * step(y, 3.0));
  c = mix(c, vec3(0.25,0.26,0.27), step(y, 0.95));
  c = mix(c, vec3(0.72,0.73,0.74), step(0.9, n.y));
  float seam = 1.0-smoothstep(.014,.035,abs(fract((x+.4)/5.45)-.5)*5.45);
  c *= 1.0-.36*seam*door;
  float glass = max(win,door * step(1.75,y)*step(y,2.85));
  c = mix(c, mix(vec3(.14,.21,.24),vec3(.32,.41,.43),smoothstep(1.75,2.85,y)), glass*.77);
  if(vFinish>.5) {
    c = vFinish<1.5 ? vec3(.20,.205,.201) : vFinish<2.5 ? vec3(.50,.53,.53) : vec3(.30,.34,.37);
    win=0.; endf=0.;
  }
  diffuseColor.rgb = pow(c, vec3(2.2));
  xEm = vec3(1.0,0.92,0.75) * 0.9 * uNight * max(win, endf * step(1.9, y) * step(y, 3.0) * 0.6);`,
});
// riverfront: retaining walls (formwork panels, coping, water staining), promenade paving, steps
const RIVER_UWY = { value: -5.6 }, RIVER_UPY = { value: -4.5 };
const RIVERMAT = hook(new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: .87, metalness: 0 }), {
  vHead: 'attribute vec4 aK; varying vec4 vK; varying vec3 vLN;', vBody: 'vK = aK; vLN = normal;',
  fHead: SURFACE_GLSL + 'varying vec4 vK; varying vec3 vLN; uniform float uWY; uniform float uPY;', uniforms: { ...cityUniforms, uWY: RIVER_UWY, uPY: RIVER_UPY },
  fColor: TR_SHADE + `
  vec3 c = diffuseColor.rgb; float y = vWPos.y;
  float px = length(fwidth(vWPos.xz)) + fwidth(y); float det = 1.0 - smoothstep(0.08, 0.3, px);
  float wall = 1.0 - step(0.6, abs(wn.y));
  vec2 plane=wall>.5 ? vec2(dot(vWPos.xz, normalize(vec2(-wn.z,wn.x))),y) : vWPos.xz;
  vec4 stoneScan=citySurface(plane,2.,2.);
  c*=.78+.45*stoneScan.r;
  if (kind > 0.5 && kind < 1.5) {          // promenade floor: running-bond pavers
    vec2 q = vWPos.xz / vec2(0.9, 0.45); q.x += 0.5 * step(1.0, mod(floor(q.y), 2.0));
    vec2 f = abs(fract(q) - 0.5);
    float j = max(smoothstep(0.43, 0.5, f.x), smoothstep(0.38, 0.5, f.y));
    ${graphics.texture>=2 ? 'stoneScan=citySurface(plane,14.,2.24); c*=.61+.75*stoneScan.r; j*=.24;' : ''}
    c *= 0.94 + 0.10 * h21(floor(q));
    c = mix(c, c * 0.72, j * det);
    c *= 0.92 + 0.1*vnoise(mod(vWPos.xz*0.5, 1024.0));
    xEm = c * vec3(1.0, 0.85, 0.62) * .10 * uNight;                        // spill from wall-mounted lights
  } else if (wall > 0.5) {
    vec2 t = normalize(vec2(-wn.z, wn.x)); float u = dot(vWPos.xz, t);
    // Two courses of darker plinth stone, lime-dressed masonry above, and sloped coping.
    float dado=1.-smoothstep(uPY+1.03,uPY+1.06,y);
    c*=mix(vec3(.86,.76,.65),vec3(.56,.51,.44),dado);
    float belt=1.-smoothstep(.035,.085,abs(y-uPY-1.08));
    c=mix(c,vec3(.48,.365,.24),belt);
    float seep=pow(.5+.5*sin(u*.71+sin(u*.23)*2.9),10.) * exp(-abs(y-uPY-1.2)*.7);
    c*=1.-.17*seep;
    float jy = 1.0 - smoothstep(0.015, 0.04, min(fract(y / 1.2), 1.0 - fract(y / 1.2)) * 1.2);
    float jx = 1.0 - smoothstep(0.015, 0.04, min(fract(u / 2.4), 1.0 - fract(u / 2.4)) * 2.4);
    c *= 0.95 + 0.07 * h21(vec2(floor(u / 2.4), floor(y / 1.2)));
    c = mix(c, c * 0.8, max(jx, jy) * det * 0.8);
    c = mix(c, c * 1.12, step(-0.35, y) * step(y, 0.02));                      // coping
    c *= mix(0.62, 1.0, smoothstep(uWY + 0.1, uWY + 1.3, y));                   // wet line / algae
    c *= 0.94 + 0.08*vnoise(mod(vec2(u * 0.4, y * 2.0), 1024.0));
    // Practicals on the cast pilasters supply the wall light at their real world positions.
  } else {
    c *= 0.93 + 0.1*vnoise(mod(vWPos.xz*0.8, 1024.0));
  }
  diffuseColor.rgb = c;`,
  fRoughness: 'roughnessFactor=clamp(.44+.50*stoneScan.g,.40,.96);',
  fNormal: `vec3 along=wall>.5 ? vec3(-wn.z,0.,wn.x) : vec3(1.,0.,0.);
    vec3 across=wall>.5 ? vec3(0.,1.,0.) : vec3(0.,0.,1.);
    normal=normalize(normal + mat3(viewMatrix)*(along*(stoneScan.b-.5)+across*(stoneScan.a-.5))*.32);`,
});
const RWATER = hook(new THREE.MeshLambertMaterial({ color: 0xffffff, side: THREE.DoubleSide }), { fColor: WATER_FC });
// railings: a vertical ribbon, the shader cuts posts and rails out of it (aK.y = height 0..1, aK.z = chainage)
const RAILING = hook(new THREE.MeshStandardMaterial({ color: '#738589', metalness: .49, roughness: .37, side: THREE.DoubleSide }), {
  vHead: 'attribute vec4 aK; varying vec4 vK;', vBody: 'vK = aK;', fHead: 'varying vec4 vK;',
  fColor: `
  float h = vK.y; float s = vK.z;
  float fs = fract(s / 2.2); float post = 1.0 - step(0.04, min(fs, 1.0 - fs) * 2.2);
  float bar = step(0.92, h) + (1.0 - step(0.03, abs(h - 0.5))) + (1.0 - step(0.03, abs(h - 0.12)));
  if (post + bar < 0.5 && fwidth(s) < 0.25) discard;
  if (fwidth(s) >= 0.25 && h < 0.85) discard;`,
});
const UPPERMAT = groundMat(`
  vec2 p = vWPos.xz;
  vec2 q = p / vec2(0.6, 0.3); q.x += 0.5 * step(1.0, mod(floor(q.y), 2.0));
  vec2 f = abs(fract(q) - 0.5); float px = length(fwidth(p)); float det = 1.0 - smoothstep(0.05, 0.2, px);
  vec3 c = mix(vec3(0.70,0.55,0.47), vec3(0.76,0.66,0.58), step(0.5, h21(floor(q / vec2(6.0, 12.0)))));
  vec4 aggregate=citySurface(p,2.,2.);
  c *= (.93+.1*h21(floor(q)))*(.84+.30*aggregate.r);
  c = mix(c, c * 0.8, max(smoothstep(0.42, 0.5, f.x), smoothstep(0.36, 0.5, f.y)) * det);
  c = mix(c, vec3(0.86,0.84,0.80), smoothstep(2.0, 9.0, length(fwidth(vWPos.xz))) * 0.5);
  diffuseColor.rgb = pow(c, vec3(2.2));
  xEm = diffuseColor.rgb * vec3(1.0, 0.86, 0.62) * .10 * uNight;`, '', { fHead:SURFACE_GLSL, uniforms:cityUniforms });
const LIDMAT = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
const LAMPMAT = hook(new THREE.MeshLambertMaterial({ color: '#5d6266' }), {
  fEmissive: 'xEm += step(4.9, vWPos.y) * vec3(1.0,0.82,0.52) * 6.0 * uNight;',
});

function triVZ(t, y) {   // {v:[x,z,...], i:[...]} -> 3D positions at height y
  const n = t.v.length / 2, pos = new Float32Array(n * 3);
  for (let k = 0; k < n; k++) { pos[k * 3] = t.v[k * 2]; pos[k * 3 + 1] = y; pos[k * 3 + 2] = t.v[k * 2 + 1]; }
  return pos;
}
function flatMeshTiles(t, y, mat, order, extra = {}) {
  if (!t || !t.v.length) return [];
  const pos = triVZ(t, y), n = pos.length / 3, nor = new Float32Array(n * 3), col = new Float32Array(n * 3).fill(1), k = new Float32Array(n * 4);
  for (let q = 0; q < n; q++) { nor[q * 3 + 1] = 1; k[q * 4] = extra.kind || 0; }
  if (extra.col) for (let q = 0; q < n; q++) { col[q * 3] = extra.col[0]; col[q * 3 + 1] = extra.col[1]; col[q * 3 + 2] = extra.col[2]; }
  const attrs = { position: new THREE.BufferAttribute(pos, 3), normal: new THREE.BufferAttribute(nor, 3), color: new THREE.BufferAttribute(col, 3), aK: new THREE.BufferAttribute(k, 4) };
  return tileSplit(attrs, new Uint32Array(t.i), (i) => pos[i * 3], (i) => pos[i * 3 + 2], [y, y], (g) => {
    const m = new THREE.Mesh(g, mat); m.renderOrder = order; m.receiveShadow = true; m.castShadow = false; m.matrixAutoUpdate = false; return [m];
  });
}
// vertical ribbon along a polyline (flat [x,z]); y0/y1 absolute; normal on the 'inside' (map-left) when side > 0
function wallStrip(T, P, y0, y1, col, kind, side = 1) {
  const n = P.length / 2;
  for (let j = 0; j < n - 1; j++) {
    const ax = P[j * 2], az = P[j * 2 + 1], bx = P[j * 2 + 2], bz = P[j * 2 + 3];
    const dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz); if (l < 0.05) continue;
    const nx = dz / l * side, nz = -dx / l * side;
    T.quad([ax, y0, az], [bx, y0, bz], [bx, y1, bz], [ax, y1, az], [nx, 0, nz], col, [kind, 0, 0, 0]);
  }
}
function densify(P, step) {
  const out = [P[0], P[1]];
  for (let j = 1; j < P.length / 2; j++) {
    const ax = P[j * 2 - 2], az = P[j * 2 - 1], bx = P[j * 2], bz = P[j * 2 + 1], n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / step));
    for (let q = 1; q <= n; q++) out.push(ax + (bx - ax) * q / n, az + (bz - az) * q / n);
  }
  return out;
}
function railStrip(T, P, y0, h, off = 0, skip = null) {
  const n = P.length / 2; let s = 0;
  const [N] = off ? lnormals(P) : [null];
  let pa = null;
  for (let j = 0; j < n; j++) {
    const x = P[j * 2] + (off ? N[j * 2] * off : 0), z = P[j * 2 + 1] + (off ? N[j * 2 + 1] * off : 0);
    if (skip && skip(x, z)) { if (pa) s += Math.hypot(x - pa[0], z - pa[1]); pa = null; continue; }
    if (pa) s += Math.hypot(x - pa[0], z - pa[1]);
    const yb = typeof y0 === 'function' ? y0(j) : y0;
    T.v(x, yb, z, 0, 0, 1, [1, 1, 1], [0, 0, s, 0]); T.v(x, yb + h, z, 0, 0, 1, [1, 1, 1], [0, 1, s, 0]);
    if (pa) { const b = T.p.length / 3 - 4; T.i.push(b, b + 2, b + 1, b + 1, b + 2, b + 3); }
    pa = [x, z];
  }
}

// ---------------------------------------------------------------- Sabarmati Riverfront
// The river runs in a 275 m channel between retaining walls: water ~1 m below a lower promenade, which sits
// ~4.5 m below the upper promenade / riverfront road. A depth-only 'lid' around the channel lets the land in
// front of the near bank hide the sunken parts, so the ground layers can stay flat and depth-free.
function buildRiverfront() {
  const R = TR && TR.river; if (!R) return;
  const wy = R.wy, py = R.py; RIVER_UWY.value = wy; RIVER_UPY.value = py;
  const out = [];
  // the depth-only lid covers ALL the land, with one hole: the channel inside the retaining walls. (It used to be a band
  // along the banks, and from further off the sunken far wall and lower promenade showed through the land beyond it.)
  // 12 cm down so road paint and paving just above the ground never fight it for depth at a distance
  {
    const P = R.walls[0], ring = [];
    for (let j = 0; j + 1 < P.length; j += 2) { const v = new THREE.Vector2(P[j], P[j + 1]); if (!ring.length || ring[ring.length - 1].distanceTo(v) > 0.01) ring.push(v); }
    if (ring.length > 3 && ring[0].distanceTo(ring[ring.length - 1]) < 0.01) ring.pop();
    const S = 140000, outer = [new THREE.Vector2(-S, -S), new THREE.Vector2(S, -S), new THREE.Vector2(S, S), new THREE.Vector2(-S, S)];
    const extra = LID_HOLES.map((h) => h.map(([x, z]) => new THREE.Vector2(x, z)));   // the stepwell's trench (and anything else sunk)
    const all = outer.concat(ring, ...extra), faces = THREE.ShapeUtils.triangulateShape(outer, [ring, ...extra]);
    const pos = new Float32Array(all.length * 3); all.forEach((v, k) => { pos[k * 3] = v.x; pos[k * 3 + 1] = -0.12; pos[k * 3 + 2] = v.y; });
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setIndex(faces.flat());
    const lid = new THREE.Mesh(g, LIDMAT); lid.renderOrder = 5.5; lid.frustumCulled = false; lid.receiveShadow = false; out.push(lid);
  }
  const riverSurface = riverWater(hook, scene, graphics.water, graphics.reflections, sunDir, R, META.piers || []);
  out.push(...flatMeshTiles(R.water, wy, riverSurface, 6));
  out.push(...flatMeshTiles(R.prom, py, RIVERMAT, 6, { kind: 1, col: lin('#afa796') }));
  // upper promenade paving: a flat ground layer between parks and roads
  if (R.upper && R.upper.v.length) {
    const V = new Float32Array(R.upper.v);
    out.push(...flatTiles(V, {}, new Uint32Array(R.upper.i), [[UPPERMAT, 1.2]]));
  }
  const W = new TGeo(), wallCol = lin('#c4beb3');
  const onBarrage = (x, z) => R.barrages.some((b) => {
    const dx = b.b[0] - b.a[0], dz = b.b[1] - b.a[1], L = Math.hypot(dx, dz), t = ((x - b.a[0]) * dx + (z - b.a[1]) * dz) / (L * L);
    return t > -0.05 && t < 1.05 && Math.abs((x - b.a[0]) * dz - (z - b.a[1]) * dx) / L < 2.5;
  });
  for (const P of R.walls) {
    // retaining wall face from below the waterline up to city level; skip the stretches closed by the barrages
    const n = P.length / 2;
    for (let j = 0; j < n - 1; j++) {
      const ax = P[j * 2], az = P[j * 2 + 1], bx = P[j * 2 + 2], bz = P[j * 2 + 3];
      if (onBarrage(ax, az) && onBarrage(bx, bz)) continue;
      const dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz); if (l < 0.05) continue;
      W.quad([ax, wy - 0.3, az], [bx, wy - 0.3, bz], [bx, 0.0, bz], [ax, 0.0, az], [dz / l, 0, -dx / l], wallCol, [0, 0, 0, 0]);
    }
  }
  for (const P of R.edges) wallStrip(W, P, wy - 0.3, py, lin('#bab3a6'), 0, 1);
  // stairs between the upper and lower promenades, as built on the riverfront: a solid concrete flight cast against
  // the retaining wall, entered from a landing flush with the upper promenade through an opening in the wall-top
  // railing, with steel handrails on the open side, landing on the lower promenade with a last step
  const stairCol = lin('#cfc8bb'), stairSide = lin('#c2bbae');
  const STAIR = { run: 9.6, land: 3.2, c0: -0.3, c1: 2.9, N: 26 };
  const RLs = new TGeo();
  for (const [x, z, ux, uz] of R.stairs) {
    const nx = uz, nz = -ux, { run, land, c0, c1, N } = STAIR, a00 = -run / 2;
    const P = (a, c, y) => [x + ux * a + nx * c, y, z + uz * a + nz * c];
    const ty = (k) => (py * (k + 1)) / (N + 1);   // tread k; the last tread is one riser above the promenade
    // landing: solid from the lower promenade up to city level
    W.quad(P(a00 - land, c0, 0), P(a00, c0, 0), P(a00, c1, 0), P(a00 - land, c1, 0), [0, 1, 0], stairCol);
    W.quad(P(a00 - land, c1, py), P(a00, c1, py), P(a00, c1, 0), P(a00 - land, c1, 0), [nx, 0, nz], stairSide);
    W.quad(P(a00 - land, c0, py), P(a00 - land, c1, py), P(a00 - land, c1, 0), P(a00 - land, c0, 0), [-ux, 0, -uz], stairSide);
    let yp = 0;
    for (let k = 0; k < N; k++) {
      const a0 = a00 + (run * k) / N, a1 = a0 + run / N, yt = ty(k);
      W.quad(P(a0, c0, yt), P(a1, c0, yt), P(a1, c1, yt), P(a0, c1, yt), [0, 1, 0], stairCol);          // tread
      W.quad(P(a0, c0, yt), P(a0, c1, yt), P(a0, c1, yp), P(a0, c0, yp), [ux, 0, uz], stairCol);        // riser
      W.quad(P(a0, c1, py), P(a1, c1, py), P(a1, c1, yt), P(a0, c1, yt), [nx, 0, nz], stairSide);      // solid side
      yp = yt;
    }
    W.quad(P(-a00, c0, yp), P(-a00, c1, yp), P(-a00, c1, py), P(-a00, c0, py), [ux, 0, uz], stairCol);   // last step down
    // handrail: round the landing's open end and side, then down the flight
    const rail = [P(a00 - land, c0 + 0.15, 0), P(a00 - land, c1 - 0.06, 0), P(a00, c1 - 0.06, 0), P(-a00, c1 - 0.06, yp)];
    railStrip(RLs, rail.flatMap((q) => [q[0], q[2]]), (j) => rail[j][1], 1.0, 0);
  }
  const inStairGap = (px, pz) => R.stairs.some(([x, z, ux, uz]) => {
    const dx = px - x, dz = pz - z, a = dx * ux + dz * uz;
    return Math.abs(dx * uz - dz * ux) < 1.6 && a > -STAIR.run / 2 - STAIR.land + 0.1 && a < -STAIR.run / 2 - 0.05;
  });
  const inGhatGap = (px, pz) => R.ghats.some(([x, z, ux, uz, w]) => {
    const dx = px - x, dz = pz - z;
    return Math.abs(dx * uz - dz * ux) < 1.6 && Math.abs(dx * ux + dz * uz) < w / 2 - 1.0;
  });
  // ghats: broad steps from the lower promenade down into the water
  const ghatCol = lin('#d6cfc1');
  for (const [x, z, ux, uz, w] of R.ghats) {
    const nx = uz, nz = -ux;   // towards the water
    const N = 4, dep = 0.9, drop = (py - (wy - 0.35)) / N;
    for (let k = 0; k < N; k++) {
      const c0 = k * dep, c1 = (k + 1) * dep, yt = py - drop * (k + 1);
      W.box(x + nx * (c0 + c1) / 2, z + nz * (c0 + c1) / 2, ux, uz, w / 2 - k * 0.8, dep / 2, wy - 0.4, yt, ghatCol, [0, 0, 0, 0], 1 | 2 | 4 | 8 | 16);
    }
  }
  out.push(...W.tiles(RIVERMAT, [wy - 1, 1]));
  // railings: along the wall top (upper promenade) and the lower promenade's water edge
  const RL = new TGeo();
  // the wall-top railing opens onto each stair landing, the water-edge railing onto each ghat
  for (const P of R.walls) railStrip(RL, densify(P, 0.8), 0.0, 1.05, -0.15, inStairGap);
  for (const P of R.edges) railStrip(RL, densify(P, 0.8), py, 1.0, -0.25, inGhatGap);
  RL.p.push(...RLs.p); RL.n.push(...RLs.n); RL.c.push(...RLs.c); RL.k.push(...RLs.k);
  { const off = RL.p.length / 3 - RLs.p.length / 3; for (const i of RLs.i) RL.i.push(i + off); }
  const rails = RL.tiles(RAILING, [wy, 1.5], { shadow: false });
  out.push(...rails); RIVER_FINE.push(...rails);
  // lamp posts on the upper promenade (none where a road crosses it, or under a bridge)
  R.lamps = R.lamps.filter(([x, z]) => roadClearance(x, z, -1, 1.5) > 0.3 && !underDeck(x, z, 1.5) && !nearPier(x, z, 1));
  for (const [x,z] of R.lamps) practicalLights.add(x,4.53,z,0xffdfa9,66,17);
  if (R.lamps.length) {
    const g = globeLampGeo(), im = new THREE.InstancedMesh(g, VEHMAT, R.lamps.length), m4 = new THREE.Matrix4();
    R.lamps.forEach(([x, z], i) => { m4.makeTranslation(x, 0, z); im.setMatrixAt(i, m4); });
    im.computeBoundingSphere(); im.castShadow = true; im.renderOrder = 10; out.push(im); RIVER_FINE.push(im);
  }
  const bays=promenadeBays(R,{onPath:promAt,underBridge:underDeck,nearSupport:nearPier,
    addLight:(...args)=>practicalLights.add(...args),addBox:box=>PROP_COL.box.push(box)});
  out.push(...bays);RIVER_FINE.push(...bays);
  buildBarrages(R, out);
  for (const m of out) group.ground.add(m);
  // minimap: the channel walls
  mapCtx.strokeStyle = '#8b8174'; mapCtx.lineWidth = 0.8;
  for (const P of R.walls) { mapCtx.beginPath(); for (let j = 0; j < P.length / 2; j++) { const [mx, mz] = mapXY(P[j * 2], P[j * 2 + 1]); j ? mapCtx.lineTo(mx, mz) : mapCtx.moveTo(mx, mz); } mapCtx.stroke(); }
}
const RIVER_FINE = [];
// ---------------------------------------------------------------- riverfront street furniture
// globe lamps, benches facing the river, green bins, corn carts (makai lari) and an "I love Amdavad" sign; all solid
const PROP_COL = { box: [], circ: [] };   // box: [cx, cz, ux, uz, half-length, half-depth, height]; circ: [x, z, r, h]
function ball(G, cx, cy, cz, r, col, lamp = 0, seg = 8) {
  for (let a = 0; a < seg / 2; a++) for (let b = 0; b < seg; b++) {
    const t0 = (a / (seg / 2)) * Math.PI, t1 = ((a + 1) / (seg / 2)) * Math.PI, p0 = (b / seg) * Math.PI * 2, p1 = ((b + 1) / seg) * Math.PI * 2;
    const P = (t, p) => [cx + r * Math.sin(t) * Math.cos(p), cy + r * Math.cos(t), cz + r * Math.sin(t) * Math.sin(p)];
    const tm = (t0 + t1) / 2, pm = (p0 + p1) / 2;
    lq(G, P(t0, p0), P(t0, p1), P(t1, p1), P(t1, p0), [Math.sin(tm) * Math.cos(pm), Math.cos(tm), Math.sin(tm) * Math.sin(pm)], [lamp, 0, 0, 0], col);
  }
}
function globeLampGeo() {
  const G=new Geo(true), iron=C255(55,65,62), rim=C255(129,119,92);
  lathe(G,0,0,[[.145,0],[.145,.08],[.115,.10],[.107,.44],[.079,.52],[.050,.57],
    [.047,3.98],[.067,4.02],[.066,4.11],[.09,4.14],[.076,4.23]],8,iron,0);
  lathe(G,0,0,[[.075,4.18],[.20,4.28],[.205,4.34],[.12,4.36]],12,rim,0);
  lathe(G,0,0,[[.15,4.34],[.245,4.43],[.235,4.66],[.15,4.77]],12,C255(239,227,190),1);
  lathe(G,0,0,[[.17,4.72],[.276,4.73],[.279,4.78],[.17,4.82],[.09,4.91],[.031,4.94],[0,4.99]],12,iron,0);
  return G.mesh(VEHMAT).geometry;
}
function benchGeo() { // timber slats on two curved cast supports; faces local +Z
  const G=new Geo(true), iron=C255(64,75,70), woods=[C255(137,102,71),C255(152,111,76),C255(143,105,70)];
  for(let i=0;i<5;i++){
    const z=-.18+i*.087,y=.416+.027*(z/.22)**2;
    vbox(G,-.90,.90,y,y+.037,z-.037,z+.037,woods[i%3]);
  }
  for(let i=0;i<3;i++){
    const y=.55+i*.123,z=-.21-i*.023;
    vbox(G,-.90,.90,y,y+.072,z-.023,z+.023,woods[i%3]);
  }
  for(const x of [-.68,.68]){
    const path=[[-.25,.045],[-.19,.18],[-.16,.35],[-.11,.417],[.17,.417],[.19,.34],[.24,.10],[.27,.046]];
    for(let k=1;k<path.length;k++) beam(G,[x,path[k-1][1],path[k-1][0]],[x,path[k][1],path[k][0]],.054,.055,iron,0,[1,0,0]);
    beam(G,[x,.18,-.19],[x,.89,-.27],.05,.05,iron,0,[1,0,0]);
    const arm=[[-.223,.58],[-.17,.65],[.073,.65],[.15,.62],[.17,.57],[.17,.44]];
    for(let k=1;k<arm.length;k++) beam(G,[x,arm[k-1][1],arm[k-1][0]],[x,arm[k][1],arm[k][0]],.045,.035,iron,0,[1,0,0]);
    for(const z of [-.25,.27])vbox(G,x-.073,x+.073,0,.044,z-.07,z+.07,iron);
  }
  return G.mesh(VEHMAT).geometry;
}
function binGeo() {
  const G = new Geo(true), green = C255(38, 120, 62), dark = C255(25, 70, 40);
  const n = 10; for (let k = 0; k < n; k++) {
    const a0 = (k / n) * Math.PI * 2, a1 = ((k + 1) / n) * Math.PI * 2, r = 0.26, P = (a, y, rr = r) => [Math.cos(a) * rr, y, Math.sin(a) * rr], am = (a0 + a1) / 2;
    lq(G, P(a0, 0), P(a1, 0), P(a1, 0.85), P(a0, 0.85), [Math.cos(am), 0, Math.sin(am)], [0, 0, 0, 0], green);
    lq(G, P(a0, 0.85), P(a1, 0.85), P(a1, 0.92, 0.29), P(a0, 0.92, 0.29), [Math.cos(am), 0.3, Math.sin(am)], [0, 0, 0, 0], dark);
    lq(G, P(a0, 0.92, 0.29), P(a1, 0.92, 0.29), [0, 0.95, 0], [0, 0.95, 0], [0, 1, 0], [0, 0, 0, 0], dark);
  }
  return G.mesh(VEHMAT).geometry;
}
function cartGeo() {   // makai lari: a wooden hand cart with a coal brazier, corn heaped beside it and a big umbrella; along x
  const G = new Geo(true), wood = C255(132, 82, 44), dark = C255(40, 34, 30), corn = C255(236, 196, 70), husk = C255(120, 160, 70), coal = C255(200, 70, 30);
  vbox(G, -0.9, 0.9, 0.72, 0.8, -0.5, 0.5, wood);                                   // deck
  for (const z of [-0.5, 0.5]) vbox(G, -0.9, 0.9, 0.8, 0.95, z - 0.03, z + 0.03, wood);   // sides
  vbox(G, -1.6, -0.9, 0.74, 0.8, -0.04, 0.04, wood);                                // handle
  for (const z of [-0.56, 0.56]) { for (let k = 0; k < 8; k++) { const a = k / 8 * Math.PI * 2, b = (k + 1) / 8 * Math.PI * 2; beam(G, [Math.cos(a) * 0.38, 0.4 + Math.sin(a) * 0.38, z], [Math.cos(b) * 0.38, 0.4 + Math.sin(b) * 0.38, z], 0.06, 0.06, dark, 0); } }
  vbox(G, -0.05, 0.05, 0.36, 0.44, -0.6, 0.6, dark);                                // axle
  vbox(G, 0.2, 0.75, 0.8, 1.0, -0.3, 0.3, dark); vbox(G, 0.25, 0.7, 1.0, 1.04, -0.25, 0.25, coal, 2);   // brazier, glowing coals
  for (let k = 0; k < 9; k++) { const x = -0.75 + (k % 3) * 0.22, z = -0.35 + Math.floor(k / 3) * 0.25; vbox(G, x - 0.09, x + 0.09, 0.8, 0.88, z - 0.04, z + 0.04, k % 2 ? corn : husk); }
  vbox(G, -0.03, 0.03, 0.8, 2.3, -0.03, 0.03, dark);                                // umbrella pole
  const cols = [C255(230, 60, 50), C255(250, 220, 60), C255(40, 120, 200), C255(250, 250, 245)];
  for (let k = 0; k < 8; k++) { const a = k / 8 * Math.PI * 2, b = (k + 1) / 8 * Math.PI * 2, R = 1.1;
    lq(G, [0, 2.45, 0], [0, 2.45, 0], [Math.cos(b) * R, 2.1, Math.sin(b) * R], [Math.cos(a) * R, 2.1, Math.sin(a) * R], [Math.cos((a + b) / 2) * 0.3, 1, Math.sin((a + b) / 2) * 0.3], [0, 0, 0, 0], cols[k % 4]); }
  return G.mesh(VEHMAT).geometry;
}
function roadLightGeo() {   // the riverfront road's lights: a 9 m galvanised pole, a curved arm over the road (+z), an LED head
  const G = new Geo(true), steel = C255(150, 156, 162), dark = C255(70, 74, 78), led = C255(255, 248, 232);
  vbox(G, -0.2, 0.2, 0, 0.35, -0.2, 0.2, C255(190, 186, 178));                                   // footing
  const n = 8;
  for (let k = 0; k < n; k++) {   // tapered octagonal pole
    const a0 = (k / n) * Math.PI * 2, a1 = ((k + 1) / n) * Math.PI * 2, am = (a0 + a1) / 2, r0 = 0.12, r1 = 0.065, y0 = 0.35, y1 = 8.6;
    lq(G, [Math.cos(a0) * r0, y0, Math.sin(a0) * r0], [Math.cos(a1) * r0, y0, Math.sin(a1) * r0], [Math.cos(a1) * r1, y1, Math.sin(a1) * r1], [Math.cos(a0) * r1, y1, Math.sin(a0) * r1], [Math.cos(am), 0.01, Math.sin(am)], [0, 0, 0, 0], steel);
  }
  const arm = [[0, 8.45, 0], [0, 8.85, 0.45], [0, 9.0, 1.1], [0, 9.02, 1.9]];
  for (let k = 0; k < arm.length - 1; k++) beam(G, arm[k], arm[k + 1], 0.08, 0.08, steel, 0);
  beam(G, [0, 7.9, 0], [0, 8.6, 0.9], 0.04, 0.04, steel, 0);                                     // stay
  vbox(G, -0.17, 0.17, 8.92, 9.06, 1.6, 2.35, dark);                                            // luminaire housing
  vbox(G, -0.13, 0.13, 8.9, 8.92, 1.66, 2.29, led, 1);                                           // LED panel, glows at night
  vbox(G, -0.09, 0.09, 2.6, 3.4, 0.07, 0.11, C255(30, 90, 160));                                 // pole banner
  return G.mesh(VEHMAT).geometry;
}
function buildRiverProps() {
  const R = TR && TR.river; if (!R || !R.lamps.length) return;
  const Wl = R.walls[0], segs = [];
  for (let j = 0; j + 3 < Wl.length; j += 2) segs.push([Wl[j], Wl[j + 1], Wl[j + 2], Wl[j + 3]]);
  const nearWall = (x, z) => {   // nearest point on the channel wall, and the way to the land side
    let bd = 1e18, q = null;
    for (const [ax, az, bx, bz] of segs) { const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1, t = clamp(((x - ax) * dx + (z - az) * dz) / l2, 0, 1), qx = ax + dx * t, qz = az + dz * t, d = (qx - x) ** 2 + (qz - z) ** 2;
      if (d < bd) { bd = d; const l = Math.sqrt(l2); q = { x: qx, z: qz, ux: dx / l, uz: dz / l, d: Math.sqrt(d) }; } }
    let nx = -q.uz, nz = q.ux; if (promAt(q.x + nx * 3, q.z + nz * 3)) { nx = -nx; nz = -nz; }
    q.nx = nx; q.nz = nz; return q;
  };
  const onRoad = (x, z) => roadClearance(x, z) < 1.2;   // on, or within 1.2 m of, any road (a split road's other half too)
  const benches = [], bins = [], carts = [];
  R.lamps.forEach(([x, z], i) => {
    PROP_COL.circ.push([x, z, 0.12, 5]);
    const q = nearWall(x, z); if (q.d > 25) return;
    const h = hash1(i * 7 + 3);
    // a bench facing the river halfway to the next lamp, a bin beside every third lamp, now and then a corn cart
    const along = 7 + 3 * h, bx = x + q.ux * along, bz = z + q.uz * along, bq = nearWall(bx, bz);
    const px = bq.x + bq.nx * 2.2, pz = bq.z + bq.nz * 2.2;
    if (h < 0.7 && !onRoad(px, pz) && !waterAt(px, pz) && !nearPier(px, pz, 1.4)) { benches.push([px, pz, -bq.nx, -bq.nz]); PROP_COL.box.push([px, pz, bq.ux, bq.uz, 0.92, 0.3, 0.95]); }
    if (i % 3 === 0) { const sx = x + q.ux * 0.9, sz = z + q.uz * 0.9; if (!onRoad(sx, sz) && !nearPier(sx, sz, 0.8)) { bins.push([sx, sz, 1, 0]); PROP_COL.circ.push([sx, sz, 0.3, 1]); } }
    if (i % 14 === 7) { const cx = x - q.ux * 6 + q.nx * 4.5, cz = z - q.uz * 6 + q.nz * 4.5; if (!onRoad(cx, cz) && !waterAt(cx, cz) && !promAt(cx, cz) && !nearPier(cx, cz, 1.8)) { carts.push([cx, cz, q.ux, q.uz]); PROP_COL.box.push([cx, cz, q.ux, q.uz, 1.2, 0.65, 1.0]); } }
  });
  const inst = (geo, L) => {
    const im = new THREE.InstancedMesh(geo, VEHMAT, L.length), m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), one = new THREE.Vector3(1, 1, 1), p = new THREE.Vector3();
    L.forEach(([x, z, fx, fz], k) => { e.set(0, Math.atan2(fx, fz), 0); q.setFromEuler(e); m4.compose(p.set(x, 0, z), q, one); im.setMatrixAt(k, m4); });   // local +z turned to face (fx, fz)
    im.computeBoundingSphere(); im.castShadow = true; im.receiveShadow = true; im.renderOrder = 10; group.ground.add(im); RIVER_FINE.push(im); return im;
  };
  inst(benchGeo(), benches); inst(binGeo(), bins);
  // potted shrubs: a concrete pot with a clipped bush, between every other pair of lamps a few metres in from the railing
  const pots = [];
  R.lamps.forEach(([x, z], i) => {
    if (i % 2) return; const q = nearWall(x, z); if (q.d > 25) return;
    const px = x + q.ux * 15 + q.nx * 4.2, pz = z + q.uz * 15 + q.nz * 4.2;
    if (onRoad(px, pz) || waterAt(px, pz) || nearPier(px, pz, 1.2) || PROP_COL.box.some(([bx, bz]) => Math.hypot(bx - px, bz - pz) < 2.5)) return;
    pots.push([px, pz, 1, 0]); PROP_COL.circ.push([px, pz, 0.62, 1.3]);
  });
  if (pots.length) {
    const pg = new THREE.CylinderGeometry(0.58, 0.46, 0.62, 8); pg.translate(0, 0.31, 0);
    const pc = new Float32Array(pg.attributes.position.count * 3); for (let k = 0; k < pc.length; k += 3) { pc[k] = 0.62; pc[k + 1] = 0.6; pc[k + 2] = 0.56; } pg.setAttribute('color', new THREE.BufferAttribute(pc, 3));
    inst(pg, pots);
    const bush = new THREE.InstancedMesh(treeGeo, treeMat, pots.length), m4 = new THREE.Matrix4(), qq = new THREE.Quaternion(), sc = new THREE.Vector3(0.24, 0.2, 0.24), pp = new THREE.Vector3();   // a 1.7 m bush on its stem
    pots.forEach(([x, z], k) => { qq.setFromAxisAngle(_vy, hash1(k * 31) * 6.28); m4.compose(pp.set(x, 0.25, z), qq, sc); bush.setMatrixAt(k, m4); bush.setColorAt(k, TREE_COLS[1 + (k % 2)]); });
    bush.computeBoundingSphere(); bush.castShadow = true; bush.receiveShadow = true; bush.renderOrder = 10; group.ground.add(bush); RIVER_FINE.push(bush);
  }
  // the riverfront road: tall single-arm LED lights on its river-side kerb every ~32 m, arms over the carriageway
  const lights = [], taken = new Set(), Rd = ROADS;
  let bx0 = 1e9, bx1 = -1e9, bz0 = 1e9, bz1 = -1e9; for (const [ax, az] of segs) { bx0 = Math.min(bx0, ax); bx1 = Math.max(bx1, ax); bz0 = Math.min(bz0, az); bz1 = Math.max(bz1, az); }
  for (let i = 0; i < Rd.n; i++) {
    if (Rd.br[i] || Rd.cls[i] > 6 || Rd.hw[i] < 30) continue;
    const p0 = Rd.start[i], c = Rd.lens[i];
    const fx = Rd.xy[p0 * 2] * 0.5, fz = Rd.xy[p0 * 2 + 1] * 0.5; if (fx < bx0 - 400 || fx > bx1 + 400 || fz < bz0 - 400 || fz > bz1 + 400) continue;
    let acc = 16;
    for (let j = 0; j < c - 1; j++) {
      const ax = Rd.xy[(p0 + j) * 2] * 0.5, az = Rd.xy[(p0 + j) * 2 + 1] * 0.5, dx = Rd.xy[(p0 + j + 1) * 2] * 0.5 - ax, dz = Rd.xy[(p0 + j + 1) * 2 + 1] * 0.5 - az, L = Math.hypot(dx, dz); if (L < 0.01) continue;
      const ux = dx / L, uz = dz / L;
      for (let t = acc; t < L; t += 32) {
        const qx = ax + ux * t, qz = az + uz * t, w = nearWall(qx, qz);
        if (w.d < 8 || w.d > 70 || Math.abs(ux * w.ux + uz * w.uz) < 0.8) continue;      // a road running along the river
        let nx = -uz, nz = ux; if ((w.x - qx) * nx + (w.z - qz) * nz < 0) { nx = -nx; nz = -nz; }
        const off = Rd.hw[i] / 10 + 0.7, px = qx + nx * off, pz = qz + nz * off;
        const key = colKey(Math.floor(px / 14), Math.floor(pz / 14)); if (taken.has(key) || promAt(px, pz) || waterAt(px, pz)) continue;
        // never on another road (the other half of a split road, a slip road) or under a flyover, nor in the gap between the
        // two halves of a split road: only on the kerb of this road, with no other road within 2 m
        if (roadClearance(px, pz, -1, 2) < 0.45 || roadClearance(px, pz, i, 2) < 2) continue;
        if (underDeck(px, pz, 2.5) || nearPier(px, pz, 1.5)) continue;   // a 9 m light under a bridge would come up through it
        taken.add(key); lights.push([px, pz, -nx, -nz]); PROP_COL.circ.push([px, pz, 0.16, 9]);
      }
      acc = ((acc - L) % 32 + 32) % 32;
    }
  }
  for (const [x,z] of lights) practicalLights.add(x,8.7,z,0xffeaca,155,25);
  if (lights.length) inst(roadLightGeo(), lights);
  inst(cartGeo(), carts.map(([x, z, ux, uz]) => [x, z, -uz, ux]));   // the cart's length (x) along the wall
  // "I love Amdavad": on the upper promenade nearest the Patang Hotel, reading towards the city
  const lm = (META.lm3d || []).find((o) => o.kind === 'patang') || { x: 0, z: 0 };
  const q = nearWall(lm.x, lm.z), sx = q.x + q.nx * 7, sz = q.z + q.nz * 7;
  loveSign(sx, sz, q.nx, q.nz, q.ux, q.uz); LOVE_AT = { x: sx, z: sz, nx: q.nx, nz: q.nz };
  riverPlaza(sx, sz, q.nx, q.nz, onRoad);
  riverStalls(sx, sz, q.nx, q.nz);
  riverGarden(sx, sz, q.nx, q.nz, onRoad, nearWall, inst);
}
// ---- the riverfront flower garden: the open ground either side of the food court, from the walkway along the railing back to
// the road. A paved walk runs through it along the river with cross paths to the road, flower beds between (each kind of flower
// its own painted texture: marigold, yellow marigold, salvia, petunia, white periwinkle, purple verbena), lawns, clipped
// shrubs at the corners, benches along the walk and globe lamps. Beds, lamps, benches and shrubs are solid; you walk the paths
const FLOWER_COLORS = ['#e99835','#e7bd49','#af4f57','#cd7c9c','#e6dcca','#9982b1'].map(h => new THREE.Color(h));
function plantBedGroups(rows, ux, uz) {
  rows.forEach((sites, kind) => {
    if (!sites.length) return;
    const mesh = new THREE.InstancedMesh(planting.beds[kind], treeMat, sites.length);
    mesh.name = kind === 6 ? 'Riverfront grasses' : 'Riverfront flowering perennials';
    mesh.userData.plantRange = [52, 76, 110, 150][graphics.vegetation];
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), scale = new THREE.Vector3(), p = new THREE.Vector3(), tint = new THREE.Color();
    sites.forEach(([x, z], i) => {
      const r = hash1(Math.round(x*31+z*83));
      q.setFromAxisAngle(_vy, r * Math.PI * 2);
      const h = kind===6 ? .49+.28*r : .78+.30*r;
      scale.set(.91+.10*r,h,.92+.07*r);
      mesh.setMatrixAt(i,m.compose(p.set(x,.045,z),q,scale));
      mesh.setColorAt(i,tint.setScalar(.89+.21*r));
      if (kind < 6) gardenAddBed(x,z,ux,uz,.38*h,FLOWER_COLORS[kind],mesh,i);
      else GARDEN.items.push({x,z,im:mesh,i});
    });
    mesh.computeBoundingSphere(); mesh.receiveShadow = true; mesh.renderOrder = 10;
    group.ground.add(mesh); RIVER_FINE.push(mesh);
  });
}
// ---- keeping things clear of each other on the ground: bridge decks overhead, bridge and metro piers (built once, lazily)
let CLEAR = null;
function clearIdx() {
  if (CLEAR) return CLEAR;
  const C = 40, D = [], P = [], gd = new Map(), gp = new Map(), RD = ROADS;
  if (!RD) return { C, D, P, gd, gp };   // too early: asked again once the roads are in
  const put = (M, id, x0, z0, x1, z1) => { for (let a = Math.floor(x0 / C); a <= Math.floor(x1 / C); a++) for (let b = Math.floor(z0 / C); b <= Math.floor(z1 / C); b++) { const k = colKey(a, b); let L = M.get(k); if (!L) M.set(k, (L = [])); L.push(id); } };
  if (RD) for (let i = 0; i < RD.n; i++) {
    if (!RD.br[i]) continue;
    const p0 = RD.start[i], L = RD.lens[i], hw = RD.hw[i] / 10;
    for (let j = 0; j < L - 1; j++) {
      if (Math.max(RD.zp[p0 + j], RD.zp[p0 + j + 1]) < 0.25) continue;   // at grade: that is road, not a deck over you
      // the whole deck: roadway, its footpaths and the parapet (measuring the roadway alone let a lamp stand under a footpath)
      const w = hw + Math.max(RD.sw[i] / 10, 0.6) + 0.3;
      const ax = RD.xy[(p0 + j) * 2] * 0.5, az = RD.xy[(p0 + j) * 2 + 1] * 0.5, bx = RD.xy[(p0 + j + 1) * 2] * 0.5, bz = RD.xy[(p0 + j + 1) * 2 + 1] * 0.5, m = w + 6;
      put(gd, D.length / 6, Math.min(ax, bx) - m, Math.min(az, bz) - m, Math.max(ax, bx) + m, Math.max(az, bz) + m); D.push(ax, az, bx, bz, w, 0);
    }
  }
  // the elevated metro: its viaduct is a deck too (marked 1, so a tree, which stays below it, can leave it out)
  if (TR && TR.metro) for (const M of TR.metro.corr || []) {
    const Pm = M.pts, n = Pm.length / 2;
    for (let j = 0; j < n - 1; j++) {
      if (M.ug[j] || M.ug[j + 1] || Math.max(M.rl[j], M.rl[j + 1]) < 3) continue;
      const ax = Pm[j * 2], az = Pm[j * 2 + 1], bx = Pm[j * 2 + 2], bz = Pm[j * 2 + 3], w = 5.2, m = w + 6;
      put(gd, D.length / 6, Math.min(ax, bx) - m, Math.min(az, bz) - m, Math.max(ax, bx) + m, Math.max(az, bz) + m); D.push(ax, az, bx, bz, w, 1);
    }
  }
  for (const [px, pz] of META.piers || []) { put(gp, P.length / 3, px - 6, pz - 6, px + 6, pz + 6); P.push(px, pz, 1.25); }
  if (TR && TR.metro) for (const [px, pz] of TR.metro.piers) { put(gp, P.length / 3, px - 6, pz - 6, px + 6, pz + 6); P.push(px, pz, 1.45); }
  return (CLEAR = { C, D, P, gd, gp });
}
// under a bridge, flyover or metro deck (within pad metres of its edge); metro: false leaves the metro viaduct out
function underDeck(x, z, pad = 0, metro = true) {
  const Q = clearIdx(), L = Q.gd.get(colKey(Math.floor(x / Q.C), Math.floor(z / Q.C))); if (!L) return false;
  for (const id of L) {
    const o = id * 6; if (!metro && Q.D[o + 5]) continue;
    const ax = Q.D[o], az = Q.D[o + 1], dx = Q.D[o + 2] - ax, dz = Q.D[o + 3] - az, l2 = dx * dx + dz * dz || 1e-6;
    const t = clamp(((x - ax) * dx + (z - az) * dz) / l2, 0, 1);
    if (Math.hypot(x - ax - dx * t, z - az - dz * t) < Q.D[o + 4] + pad) return true;
  }
  return false;
}
function nearPier(x, z, r = 0) {
  const Q = clearIdx(), L = Q.gp.get(colKey(Math.floor(x / Q.C), Math.floor(z / Q.C))); if (!L) return false;
  for (const id of L) if (Math.hypot(x - Q.P[id * 3], z - Q.P[id * 3 + 1]) < Q.P[id * 3 + 2] + r) return true;
  return false;
}
function nearProp(x, z, r = 0) {   // any placed prop (round or boxed) within r of its edge
  for (const [qx, qz, rr] of PROP_COL.circ) if (Math.abs(qx - x) < rr + r + 0.5 && Math.hypot(qx - x, qz - z) < rr + r) return true;
  for (const [qx, qz, ux, uz, a, b] of PROP_COL.box) {
    const dx = x - qx, dz = z - qz; if (Math.abs(dx) > a + b + r + 1 || Math.abs(dz) > a + b + r + 1) continue;
    if (Math.abs(dx * ux + dz * uz) < a + r && Math.abs(-dx * uz + dz * ux) < b + r) return true;
  }
  return false;
}

// ---- flower beds you walk through: every bed by 2 m cell, a rustle of leaves and petals round your feet and a swish
// with each stride while you wade through them; beds and garden things that land inside a building are hidden once the
// building's outline has loaded
const GARDEN = { cells: new Map(), items: [], tiles: new Set(), fx: null, step: 0, cullT: 0, rings: new Map() };
function gardenAddBed(x, z, ux, uz, h, col, im, i) {
  const k = colKey(Math.floor(x / 2), Math.floor(z / 2)); let L = GARDEN.cells.get(k); if (!L) GARDEN.cells.set(k, (L = []));
  const e = { x, z, ux, uz, h, col, im, i, off: false }; L.push(e); GARDEN.items.push(e); return e;
}
function gardenBedAt(x, z) {
  const a0 = Math.floor(x / 2), b0 = Math.floor(z / 2);
  for (let a = a0 - 1; a <= a0 + 1; a++) for (let b = b0 - 1; b <= b0 + 1; b++) {
    const L = GARDEN.cells.get(colKey(a, b)); if (!L) continue;
    for (const e of L) { if (e.off) continue; const dx = x - e.x, dz = z - e.z; if (Math.abs(dx * e.ux + dz * e.uz) < 1.02 && Math.abs(-dx * e.uz + dz * e.ux) < 1.02) return e; }
  }
  return null;
}
const _g0 = new THREE.Matrix4().makeScale(0, 0, 0);
function gardenHide(e) { if (e.off) return; e.off = true; if (e.im) { e.im.setMatrixAt(e.i, _g0); e.im.instanceMatrix.needsUpdate = true; } }
// a bed under a bench, a lamp or any other prop goes, so nothing stands in the flowers (run once everything is placed)
function gardenClearProps() {
  const hit = (x, z, r) => {
    for (let a = Math.floor((x - r - 1.5) / 2); a <= Math.floor((x + r + 1.5) / 2); a++) for (let b = Math.floor((z - r - 1.5) / 2); b <= Math.floor((z + r + 1.5) / 2); b++) {
      const L = GARDEN.cells.get(colKey(a, b)); if (!L) continue;
      for (const e of L) {
        if (e.off) continue;
        const dx = x - e.x, dz = z - e.z, u = Math.max(0, Math.abs(dx * e.ux + dz * e.uz) - 1), v = Math.max(0, Math.abs(-dx * e.uz + dz * e.ux) - 1);
        if (Math.hypot(u, v) < r - 0.02) gardenHide(e);
      }
    }
  };
  for (const [x, z, r] of PROP_COL.circ) hit(x, z, r + 0.1);
  for (const [x, z, ux, uz, a, b] of PROP_COL.box) { const l = Math.max(0, a - b); for (const f of [-1, 0, 1]) hit(x + ux * l * f, z + uz * l * f, b + 0.1); }
}
// what a chunk has standing on the ground, for the garden: building outlines as edges in 4 m bands of z (an inside test
// by ray parity) and tree trunks in 4 m cells; null until the chunk's layers have loaded
function chunkRings(ch) {
  let R = GARDEN.rings.get(ch); if (R) return R;
  const bb = ch.bl ? chBuf(ch, 'bld') : null, tb = ch.tl ? chBuf(ch, 'trees') : null;
  if ((ch.bl && !bb) || (ch.tl && !tb)) return null;
  const B = new Map(), TG = new Map(); B.trees = TG;
  if (tb) {
    const r = new Reader(tb[0], tb[1]), n = r.u32(), X = r.arr(Int16Array, n), Z = r.arr(Int16Array, n), SC = r.arr(Uint8Array, n);
    for (let i = 0; i < n; i++) { const x = ch.ox + X[i] * 0.1, z = ch.oz + Z[i] * 0.1, k = colKey(Math.floor(x / 4), Math.floor(z / 4)); let L = TG.get(k); if (!L) TG.set(k, (L = [])); L.push(x, z, 0.3 * SC[i] / 64 + 0.04); }
  }
  if (!bb) { GARDEN.rings.set(ch, B); return B; }
  const S = decodeBld(bb[0], bb[1]), { n, floors, rc, rl, abs } = S; let rr = 0, pp = 0;
  for (let b = 0; b < n; b++) for (let k = 0; k < rc[b]; k++) {
    const m = rl[rr++];
    if (floors[b] * 3.1 + 0.5 > 1.5) for (let e = 0; e < m; e++) {
      const a = (pp + e) * 2, c = (pp + (e + 1) % m) * 2, ax = ch.ox + abs[a] * 0.1, az = ch.oz + abs[a + 1] * 0.1, bx = ch.ox + abs[c] * 0.1, bz = ch.oz + abs[c + 1] * 0.1;
      for (let q = Math.floor(Math.min(az, bz) / 4); q <= Math.floor(Math.max(az, bz) / 4); q++) { let L = B.get(q); if (!L) B.set(q, (L = [])); L.push(ax, az, bx, bz); }
    }
    pp += m;
  }
  GARDEN.rings.set(ch, B); return B;
}
let CHUNK_AT = null;
function gardenCull() {   // hide what stands inside a building or on a tree trunk, chunk by chunk as their data arrives
  if (!GARDEN.items.length || !chunks.length) return;
  if (!CHUNK_AT) { CHUNK_AT = new Map(); for (const ch of chunks) CHUNK_AT.set(colKey(ch.cx, ch.cy), ch); }
  const S = META.chunk; let left = 0;
  for (const e of GARDEN.items) {
    if (e.off || e.chk) continue;
    const cx = Math.floor(e.x / S), cy = Math.floor(-e.z / S); let ready = true, inside = 0, trunk = false;
    for (let a = cx - 1; a <= cx + 1 && ready; a++) for (let b = cy - 1; b <= cy + 1; b++) {
      const ch = CHUNK_AT.get(colKey(a, b)); if (!ch || !(ch.bl || ch.tl)) continue;
      const [ox, oz] = [ch.ox, ch.oz]; if (Math.abs(e.x - ox) > S / 2 + 80 || Math.abs(e.z - oz) > S / 2 + 80) continue;
      const B = chunkRings(ch); if (!B) { ready = false; break; }
      for (let a2 = Math.floor(e.x / 4) - 1; a2 <= Math.floor(e.x / 4) + 1; a2++) for (let b2 = Math.floor(e.z / 4) - 1; b2 <= Math.floor(e.z / 4) + 1; b2++) {   // a trunk in a bed, or at a bench or lamp
        const TL = B.trees.get(colKey(a2, b2)); if (!TL) continue;
        for (let o = 0; o < TL.length; o += 3) {
          const dx = TL[o] - e.x, dz = TL[o + 1] - e.z, r = TL[o + 2] + 0.15;
          if (e.ux != null ? Math.hypot(Math.max(0, Math.abs(dx * e.ux + dz * e.uz) - 1), Math.max(0, Math.abs(-dx * e.uz + dz * e.ux) - 1)) < r : Math.hypot(dx, dz) < r + 1.1) trunk = true;
        }
      }
      const L = B.get(Math.floor(e.z / 4)); if (!L) continue;
      for (let o = 0; o < L.length; o += 4) { const az = L[o + 1], bz = L[o + 3]; if ((az > e.z) !== (bz > e.z) && e.x < L[o] + (e.z - az) * (L[o + 2] - L[o]) / (bz - az)) inside++; }
    }
    if (!ready) { left++; continue; }
    e.chk = true; if (trunk || inside % 2 === 1) gardenHide(e);
  }
  GARDEN.cullDone = left === 0;
}
function gardenFx(dt) {
  const W = WALK, P = W.P;
  let F = GARDEN.fx;
  if (!F) {
    const N = 420, g = new THREE.BufferGeometry();
    F = GARDEN.fx = { N, p: new Float32Array(N * 3), v: new Float32Array(N * 3), c: new Float32Array(N * 3), la: new Float32Array(N * 2), life: new Float32Array(N), k: 0, live: 0, acc: 0 };
    g.setAttribute('position', new THREE.BufferAttribute(F.p, 3)); g.setAttribute('color', new THREE.BufferAttribute(F.c, 3)); g.setAttribute('la', new THREE.BufferAttribute(F.la, 2));
    F.mat = new THREE.ShaderMaterial({
      uniforms: { uScale: { value: 500 }, uLight: { value: 1 } },
      vertexShader: `attribute vec3 color; attribute vec2 la; uniform float uScale; varying vec3 vC; varying float vA;
        void main() { vC = color; vA = la.x; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_PointSize = la.x > 0.0 ? la.y * uScale * projectionMatrix[1][1] / -mv.z : 0.0; gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform float uLight; varying vec3 vC; varying float vA;
        void main() { vec2 q = gl_PointCoord - 0.5; if (dot(q, q) > 0.25 || vA <= 0.0) discard; gl_FragColor = vec4(vC * uLight, min(1.0, vA * 2.5));
        #include <colorspace_fragment>
        }`,
      transparent: true, depthWrite: false,
    });
    F.pts = new THREE.Points(g, F.mat); F.pts.frustumCulled = false; F.pts.renderOrder = 12; scene.add(F.pts);
    F.leaf = ['#2f6b25', '#3f8a2e', '#5aa13a', '#27531d'].map((h) => new THREE.Color(h));
  }
  // the bits already in the air: a light toss, air drag, settle back into the bed
  if (F.live > 0) {
    let live = 0;
    for (let i = 0; i < F.N; i++) {
      if (F.life[i] <= 0) continue;
      F.life[i] -= dt; const o = i * 3;
      if (F.life[i] <= 0) { F.la[i * 2] = 0; continue; }
      live++;
      F.v[o + 1] -= 5.5 * dt; const dr = Math.exp(-2.2 * dt); F.v[o] *= dr; F.v[o + 2] *= dr;
      F.p[o] += F.v[o] * dt; F.p[o + 1] = Math.max(F.p[o + 1] + F.v[o + 1] * dt, 0.02); F.p[o + 2] += F.v[o + 2] * dt;
      F.la[i * 2] = Math.min(1, F.life[i] / 0.35);
    }
    F.live = live;
    F.pts.geometry.attributes.position.needsUpdate = true; F.pts.geometry.attributes.la.needsUpdate = true;
  }
  F.mat.uniforms.uScale.value = VH() * renderer.getPixelRatio() / 2; F.mat.uniforms.uLight.value = 1 - 0.72 * U.uNight.value;
  if (W.mode !== 'walk' || W.ride || W.inJump) return;
  const sp = Math.abs(P.v), bed = sp > 0.3 ? gardenBedAt(P.x, P.z) : null; if (!bed) { GARDEN.step = 0; return; }
  const run = sp > 4.5, rate = run ? 70 : sp > 2.5 ? 44 : 20, hx = Math.cos(P.th), hz = Math.sin(P.th);
  F.acc += rate * dt;
  while (F.acc >= 1) {
    F.acc -= 1;
    const i = F.k; F.k = (F.k + 1) % F.N; const o = i * 3, side = Math.random() < 0.5 ? -1 : 1;
    F.p[o] = P.x - hz * side * 0.14 + (Math.random() - 0.5) * 0.35; F.p[o + 1] = bed.h * (0.75 + Math.random() * 0.3); F.p[o + 2] = P.z + hx * side * 0.14 + (Math.random() - 0.5) * 0.35;
    const up = (run ? 1.9 : 1.1) + Math.random() * (run ? 1.8 : 1.2), sw = 0.6 + sp * 0.14;
    F.v[o] = (Math.random() - 0.5) * sw - hx * sp * 0.12; F.v[o + 1] = up; F.v[o + 2] = (Math.random() - 0.5) * sw - hz * sp * 0.12;
    const c = Math.random() < 0.55 ? F.leaf[(Math.random() * 4) | 0] : bed.col; const j = 0.85 + Math.random() * 0.3;
    F.c[o] = c.r * j; F.c[o + 1] = c.g * j; F.c[o + 2] = c.b * j;
    F.life[i] = 0.6 + Math.random() * (run ? 0.7 : 0.5); F.la[i * 2] = 1; F.la[i * 2 + 1] = 0.06 + Math.random() * 0.07;
    F.live = Math.max(F.live, 1);
  }
  F.pts.geometry.attributes.color.needsUpdate = true;
  // a swish of leaves at every stride
  GARDEN.step += sp * dt;
  if (GARDEN.step > (run ? 1.5 : 0.85)) { GARDEN.step = 0; gardenSwish(run ? 1 : sp > 2.5 ? 0.75 : 0.45); }
}
function gardenSwish(k) {
  const c = SND.ctx; if (!c || c.state !== 'running') return;
  if (!SND.noise) {   // half a second of soft (one-pole filtered) noise, made once
    const n = c.sampleRate >> 1, b = c.createBuffer(1, n, c.sampleRate), d = b.getChannelData(0); let l = 0;
    for (let i = 0; i < n; i++) { l = l * 0.55 + (Math.random() * 2 - 1) * 0.45; d[i] = l; }
    SND.noise = b;
  }
  const s = c.createBufferSource(), f = c.createBiquadFilter(), h = c.createBiquadFilter(), g = c.createGain(), t = c.currentTime, dur = 0.16 + 0.12 * (1 - k);
  s.buffer = SND.noise; s.playbackRate.value = 0.8 + Math.random() * 0.5;
  f.type = 'bandpass'; f.frequency.value = 1900 + Math.random() * 1700; f.Q.value = 0.8; h.type = 'highpass'; h.frequency.value = 700;
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.05 + 0.13 * k, t + 0.025); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(f); f.connect(h); h.connect(g); g.connect(c.destination); s.start(t, Math.random() * 0.3, dur + 0.05);
}

// The riverfront flower garden: beds, lawn and a paved walk on the land between the railing walkway and the road, on either
// side of the food court only (the Flower Park mid-riverfront has its own beds). A 2 m grid in the frame of the sign
// (s along the bank, d inland), the walk at a set distance from the railing so it follows the river round its bends.
const GARDEN_AREA = [{ x: -110, z: 930, r: 420 }, { x: -165, z: 1300, x1: -140, z1: 1780, r: 110 }, { x: 60, z: 2000, r: 330 }];
function riverPlaza(x,z,nx,nz,onRoad) {
  const ax=nz, az=-nx, pos=[], uv=[], ix=[];
  const P=(s,d)=>[x+ax*s+nx*d,z+az*s+nz*d];
  for (let s=-17; s<44; s++) for(let d=-4;d<17;d++){
    const [px,pz]=P(s+.5,d+.5);
    if(onRoad(px,pz)||promAt(px,pz)||waterAt(px,pz)) continue;
    const base=pos.length/3;
    for(const [a,b] of [[s,d],[s+1,d],[s+1,d+1],[s,d+1]]){const [xx,zz]=P(a,b);pos.push(xx,.032,zz);uv.push(a,b);}
    ix.push(base,base+2,base+1,base,base+3,base+2);
  }
  const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
  g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2)); g.setAttribute('normal',new THREE.Float32BufferAttribute(pos.map((_,i)=>i%3===1?1:0),3)); g.setIndex(ix);
  const material=hook(new THREE.MeshStandardMaterial({roughness:.81,side:THREE.DoubleSide}),{
    vHead:'varying vec2 vPlaza;',vBody:'vPlaza=uv;',fHead:'varying vec2 vPlaza;',
    fColor:`
      vec2 p=vPlaza; float wave=.55*sin(p.x/6.4);
      float band=abs(mod(p.y+wave+.46,4.8)-2.4);
      vec2 tile=p/vec2(.85,.47); tile.x+=.5*mod(floor(tile.y),2.);
      vec2 gap=(.5-abs(fract(tile)-.5))*vec2(.85,.47);
      float aa=min(.10,length(fwidth(p)));
      vec3 c=mix(vec3(.275,.257,.218),vec3(.414,.397,.346),h21(floor(tile)));
      c=mix(c,vec3(.161,.194,.182),1.-smoothstep(.16-aa,.16+aa,band));
      float joint=smoothstep(.001-aa*.25,.010+aa*.25,min(gap.x,gap.y));
      c*=mix(.59,1.,joint); c*=.94+.09*vnoise(mod(p*41.,1024.))+.04*vnoise(mod(p*3.4,1024.));
      diffuseColor.rgb=c;`,
  });
  const mesh=new THREE.Mesh(g,material); mesh.renderOrder=10; mesh.receiveShadow=true; group.ground.add(mesh); RIVER_FINE.push(mesh);
}

function riverGarden(x, z, nx, nz, onRoad, nearWall, inst) {
  const ax = nz, az = -nx, P = (s, d) => [x + ax * s + nx * d, z + az * s + nz * d], T = 2;
  const parts = ZONE || GARDEN_AREA.map((p) => ({ ax: p.x, az: p.z, bx: p.x1 ?? p.x, bz: p.z1 ?? p.z, r: p.r }));
  const inArea = (px, pz) => parts.some((Q) => { const dx = Q.bx - Q.ax, dz = Q.bz - Q.az, l2 = dx * dx + dz * dz, t = l2 ? clamp(((px - Q.ax) * dx + (pz - Q.az) * dz) / l2, 0, 1) : 0; return Math.hypot(px - Q.ax - dx * t, pz - Q.az - dz * t) < Q.r - 6; });
  const A = META.atal, inAtal = (px, pz) => {
    if (!A) return false;
    if (px > A.x1 - 116 && px < A.x1 + 46 && pz > A.z1 - 296 && pz < A.z1 + 41) return true;   // the Flower Park has its own beds
    const dx = A.x1 - A.x0, dz = A.z1 - A.z0, l2 = dx * dx + dz * dz || 1, t = clamp(((px - A.x0) * dx + (pz - A.z0) * dz) / l2, 0, 1.15);
    return Math.hypot(px - A.x0 - dx * t, pz - A.z0 - dz * t) < 14;
  };
  // the stretch of the area's bank: s from the sign, scanned 2 m at a time
  let s0 = Infinity, s1 = -Infinity;
  for (const Q of parts) for (const [qx, qz] of [[Q.ax, Q.az], [Q.bx, Q.bz]]) { const s = (qx - x) * ax + (qz - z) * az; s0 = Math.min(s0, s - Q.r); s1 = Math.max(s1, s + Q.r); }
  // only beside the food court: about 55 m of beds either side of the sign and the stalls (the Flower Park keeps its own beds);
  // the rest of the bank stays plain ground
  s0 = Math.max(s0, -72); s1 = Math.min(s1, 100);
  s0 = Math.floor(s0 / T) * T; s1 = Math.ceil(s1 / T) * T;
  const walkD = (s) => 9.6 + Math.sin(s / 11) * 1.5, isCross = (cs) => { const m = ((cs - 8) % 16 + 16) % 16; return m < 1.1 || m > 14.9; };
  const cols = [];
  for (let s = s0; s < s1; s += T) {
    const cs = s + T / 2, col = []; let land = false;
    for (let d = -90; d < 270; d += T) {
      const cd = d + T / 2, [px, pz] = P(cs, cd);
      if (!inArea(px, pz)) { if (land) break; continue; }
      if (cs > -17 && cs < 44 && cd < 17) continue;                                   // the sign and the food court
      if (waterAt(px, pz) || promAt(px, pz)) continue;
      const q = nearWall(px, pz);
      if (q.nx * nx + q.nz * nz < 0.5 || (px - q.x) * q.nx + (pz - q.z) * q.nz < 0) continue;   // this bank, the land side
      if (q.d < 6.2) continue;                                                         // the railing walkway stays clear
      if (q.d > 52) { if (land) break; continue; }                                     // no further inland than the riverfront road
      if (onRoad(px, pz)) { if (land) break; continue; }                               // the garden ends at the road
      land = true;
      if (underDeck(px, pz, 1.5) || nearPier(px, pz, 1.6) || inAtal(px, pz)) continue;
      col.push({ cs, cd, px, pz, dw: q.d, qnx: q.nx, qnz: q.nz, k: 1 });
    }
    cols.push(col);
  }
  // paths: the walk along the river at walkD from the railing, cross paths every 16 m back to the road; tiles round any
  // prop already standing there are paved
  for (const col of cols) for (const t of col) {
    const w = walkD(t.cs);
    if (Math.abs(t.dw - w) < 1.4 || (t.dw > w && isCross(t.cs)) || nearProp(t.px, t.pz, 1.1)) t.k = 0;
  }
  // lamps and benches beside the walk every 14 m (a paved bay each), clipped shrubs on lawn at the cross paths
  const lamps = [], benches = [], shrubs = [];
  const pick = (col, want, cond) => { let b = null, bd = 1.3; for (const t of col) if (cond(t) && Math.abs(t.dw - want) < bd) { bd = Math.abs(t.dw - want); b = t; } return b; };
  cols.forEach((col, ci) => {
    if (!col.length) return;
    const cs = col[0].cs, w = walkD(cs);
    if (ci % 7 === 3) {
      const b = pick(col, w + 2.6, (t) => t.k === 1 && !isCross(t.cs)); if (b) { b.k = 0; b.f = 1; benches.push([b.px, b.pz, -b.qnx, -b.qnz]); }
      const l = pick(col, w - 2.6, (t) => t.k === 1); if (l) { l.k = 0; l.f = 1; lamps.push([l.px, l.pz]); }
    }
    if (isCross(cs)) for (const dc of [-2, 2]) { const c2 = cols[ci + dc]; if (!c2) continue; const t = pick(c2, w + 3.6, (q) => q.k === 1); if (t) { t.k = 2; shrubs.push([t.px, t.pz]); } }
  });
  const tiles = []; for (const col of cols) for (const t of col) tiles.push(t);
  if (!tiles.length) return;
  // Local path coordinates are interpolated across each surveyed tile. The curve is
  // continuous at the original two-metre sampling grid and joins its seating bays.
  // Low dressed-sandstone kerbs define planted ribbons on the street-facing approach.
  // The central threshold and the cross paths remain open; use only tiles cleared by the site tests.
  const kerbs=new Geo(false), soilCol=C255(107,86,61), coping=C255(167,155,128), edgeCol=C255(132,119,96);
  const lined=new Set(), palmSites=[], frontage=Array.from({length:7},()=>[]);
  function ribbon(s) { return 18.65+.65*Math.sin((s-3)/6.75)+.28*Math.sin(s/3.4); }
  function face(a,b,c,d,color,n=[0,1,0]) {kerbs.quad(a,b,c,d,n,color);}
  function strip(s0,s1,left0,right0,left1,right1,y,col) {
    const point=(s,d)=>{const [px,pz]=P(s,d);return [px,y,pz];};
    face(point(s0,left0),point(s1,left1),point(s1,right1),point(s0,right0),col);
  }
  for(let i=0;i<cols.length;i++){
    const col=cols[i]; if(!col.length) continue;
    const s=col[0].cs; if(s < -15 || s>42 || Math.abs(s)<3.4 || isCross(s)) continue;
    const d=ribbon(s), site=col.find(t=>t.k===1 && Math.abs(t.cd-d)<1.05);
    if(!site || nearProp(site.px,site.pz,1.05)) continue;
    if(insideBuilding(site.px,site.pz)) continue;
    lined.add(site);
    for(let j=0;j<4;j++){
      const s0=s-1+j*.5, s1=s0+.5, d0=ribbon(s0),d1=ribbon(s1),h=.11;
      const hw0=.72+.11*Math.cos(s0/4.2), hw1=.72+.11*Math.cos(s1/4.2);
      strip(s0,s1,d0-hw0,d0+hw0,d1-hw1,d1+hw1,.065,soilCol);
      for(const side of [-1,1]) {
        const e0=d0+side*hw0,e1=d1+side*hw1;
        strip(s0+.003,s1-.003,e0-.059,e0+.059,e1-.059,e1+.059,h,coping);
        const [x0,z0]=P(s0,e0+side*.059), [x1,z1]=P(s1,e1+side*.059);
        face([x0,.041,z0],[x1,.041,z1],[x1,h,z1],[x0,h,z0],edgeCol,[side*nx,0,side*nz]);
      }
    }
    if(i%3===1){
      const [px,pz]=P(s,d);
      palmSites.push(siteMatrix(px,.07,pz,hash1(s*31)*6.28,.60+.42*hash1(s*47)));
    }
    const flowerKind=s<0 ? 0 : s<16 ? 5 : s<30 ? 1 : 4;
    for(const off of [-.52,.49]) {
      const point=P(s+off,ribbon(s+off)+(off>0?.08:-.08));
      frontage[flowerKind].push(point);
    }
  }
  if(kerbs.p.length) {
    const kerb=kerbs.mesh(new THREE.MeshStandardMaterial({vertexColors:true,roughness:.88}));
    kerb.castShadow=false;group.ground.add(kerb);RIVER_FINE.push(kerb);
  }
  // Massed foliage inside the two planting beds flanking the fixed street entrance.
  const frontBeds=[[-185.2,932.2,1.18],[-184.0,940.8,1.02]];
  const flowering=[];
  for(const [px,pz,scale] of frontBeds){
    if(onRoad(px,pz)||waterAt(px,pz)||insideBuilding(px,pz)) continue;
    flowering.push(siteMatrix(px,.065,pz,hash1(pz)*6.28,scale));
    for(const side of [-1,1]) {
      const fx=px+side*.24, fz=pz+side*.69;
      if(!insideBuilding(fx,fz)) palmSites.push(siteMatrix(fx,.08,fz,hash1(fz)*6.28,scale*.58));
    }
  }
  districtKit().then(kit=>{
    const add=mesh=>{group.ground.add(mesh);RIVER_FINE.push(mesh);};
    districtInstances(kit,'FanPalm',palmSites,add);
    districtInstances(kit,'Frangipani',flowering,add);
  }).catch(e=>console.warn('Garden planting',e));
  const pos=[], uv=[], path=[], idx=[], groups=frontage;
  for (const t of tiles) {
    const b=pos.length/3;
    for (const [su,du] of [[-1,-1],[1,-1],[1,1],[-1,1]]) {
      const [px,pz]=P(t.cs+su,t.cd+du), dw=t.dw+(px-t.px)*t.qnx+(pz-t.pz)*t.qnz;
      pos.push(px,.042,pz); uv.push(t.cs+su,dw);
      path.push(t.f || (t.k===0 && nearProp(t.px,t.pz,1.1)) ? 1 : 0);
    }
    idx.push(b,b+2,b+1,b,b+3,b+2);
    GARDEN.tiles.add(colKey(Math.floor(t.px/2),Math.floor(t.pz/2)));
    if (t.k!==1 || lined.has(t) || Math.abs(t.cs-.56*Math.sin(t.dw*.21))<1.7) continue;
    const d=t.dw-walkD(t.cs);
    if (Math.abs(d)<2.25 || (d>0 && Math.abs((((t.cs-8)%16+24)%16)-8)<1.65)) continue;
    const strip=t.dw+1.55*Math.sin(t.cs*.088)-.55*Math.sin(t.cs*.21);
    const flower=strip%9.5<5.2;
    const k=flower ? ((Math.floor(t.cs/17)+Math.floor(strip/9.5)*3)%6+6)%6 : 6;
    if (k!==6 || (graphics.vegetation>0 && hash1(t.cs*33+t.cd*17)<.43)) groups[k].push([t.px,t.pz]);
  }
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
  geometry.setAttribute('normal',new THREE.Float32BufferAttribute(pos.map((_,i)=>i%3===1?1:0),3));
  geometry.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
  geometry.setAttribute('aBay',new THREE.Float32BufferAttribute(path,1)); geometry.setIndex(idx);
  const ground=hook(new THREE.MeshStandardMaterial({roughness:.91,side:THREE.DoubleSide}),{
    uniforms:{uTurf:{value:planting.turf}},
    vHead:'attribute float aBay; varying float vBay; varying vec2 vGarden;',
    vBody:'vGarden=uv; vBay=aBay;', fHead:'varying float vBay; varying vec2 vGarden; uniform sampler2D uTurf;',
    fColor:`
      vec2 p=vGarden; float dw=p.y-(9.6+sin(p.x/11.)*1.5);
      float crossPath=abs(mod(p.x-8.+8.,16.)-8.);
      float edge=min(abs(dw)-1.38, max(crossPath-1.05,-dw));
      edge=min(edge,abs(p.x-.56*sin(p.y*.21))-1.12);
      edge=mix(edge,-.2,vBay);
      float aa=.035+min(.08,length(fwidth(p)));
      vec2 stone=p/vec2(.63,.36); stone.x+=.5*mod(floor(stone.y),2.);
      vec2 j=(.5-abs(fract(stone)-.5))*vec2(.63,.36);
      float seam=smoothstep(.001-aa*.15,.009+aa*.14,min(j.x,j.y));
      float grain=vnoise(mod(p*55.,512.)), soil=fbm(mod(p*1.8,512.));
      vec3 slate=mix(vec3(.30,.266,.217),vec3(.43,.401,.332),h21(floor(stone)))*(.94+.10*grain);
      slate*=mix(.58,1.,seam);
      float strip=mod(p.y+1.55*sin(p.x*.088)-.55*sin(p.x*.21),9.5);
      vec3 earth=mix(vec3(.091,.072,.045),vec3(.136,.118,.072),soil);
      vec3 lawn=texture2D(uTurf,p*.92).rgb * (.77+.37*soil);
      lawn*=.88+.26*vnoise(mod(p*.61,512.));
      vec3 bed=mix(earth,lawn,smoothstep(4.9,5.5,strip));
      float kerb=smoothstep(-.05-aa,-.05+aa,edge)*(1.-smoothstep(.11-aa,.11+aa,edge));
      diffuseColor.rgb=mix(mix(slate,bed,smoothstep(.05-aa,.05+aa,edge)),vec3(.235,.219,.168),kerb);
    `,
  });
  const landscaped=new THREE.Mesh(geometry,ground); landscaped.receiveShadow=true; landscaped.renderOrder=10;
  group.ground.add(landscaped); RIVER_FINE.push(landscaped);
  plantBedGroups(groups,ax,az);
  if (lamps.length) {
    const g = globeLampGeo(), im = new THREE.InstancedMesh(g, VEHMAT, lamps.length), m4 = new THREE.Matrix4();
    lamps.forEach(([lx, lz], i) => { m4.makeTranslation(lx, 0, lz); im.setMatrixAt(i, m4); PROP_COL.circ.push([lx, lz, 0.14, 5]); GARDEN.items.push({ x: lx, z: lz, im, i }); });
    im.computeBoundingSphere(); im.castShadow = true; im.renderOrder = 10; group.ground.add(im); RIVER_FINE.push(im);
  }
  if (benches.length) {
    const im = inst(benchGeo(), benches);
    benches.forEach(([bx, bz, fx, fz], i) => { PROP_COL.box.push([bx, bz, -fz, fx, 0.92, 0.3, 0.95]); GARDEN.items.push({ x: bx, z: bz, im, i }); });
  }
  if (shrubs.length) {
    const im = new THREE.InstancedMesh(treeGeo, treeMat, shrubs.length), m4 = new THREE.Matrix4(), qq = new THREE.Quaternion(), sc = new THREE.Vector3(0.3, 0.24, 0.3);
    shrubs.forEach(([bx, bz], i) => { qq.setFromAxisAngle(_vy, hash1(i * 13) * 6.28); m4.compose(new THREE.Vector3(bx, -0.35, bz), qq, sc); im.setMatrixAt(i, m4); im.setColorAt(i, TREE_COLS[i % 2 ? 1 : 0]); PROP_COL.circ.push([bx, bz, 0.9, 1.5]); GARDEN.items.push({ x: bx, z: bz, im, i }); });
    im.computeBoundingSphere(); im.castShadow = true; im.receiveShadow = true; im.renderOrder = 10; group.ground.add(im); RIVER_FINE.push(im);
  }
  PLACES.push({ name: 'Riverfront Flower Garden', test: (px, pz, y) => Math.abs(y || 0) < 1 && GARDEN.tiles.has(colKey(Math.floor(px / 2), Math.floor(pz / 2))) });
  WCOL.stale = true;
}
// food stalls on the open ground in front of the sign (between it and the road), with tables and umbrellas: Blender models
// (tools/riverfront_blender.py), each stall in its own colours with its own signboard
const NIGHT_GLOW = [];   // materials given a warm emissive that comes up with the night
const STALLS = [['ચા - કોફી', 'CHAI · COFFEE', '#b8322a'], ['પાણીપુરી', 'PANI PURI', '#e58a1f'], ['દાબેલી - વડાપાઉં', 'DABELI · VADA PAV', '#2f8a4c'], ['આઇસક્રીમ - ગોલા', 'ICE CREAM · GOLA', '#2a6db5'], ['ભેળ - સેવપુરી', 'BHEL · SEV PURI', '#8a3fa0'], ['શેરડીનો રસ', 'SUGARCANE JUICE', '#5d8a1c']];
function foodBoardLight(material) {
  material.userData.glow=.58;
  material.emissiveIntensity=.58*U.uNight.value;
  NIGHT_GLOW.push(material);
}
function stallSign(gu, en, bg) {
  const cv = document.createElement('canvas'); cv.width = 1024; cv.height = 200; const c = cv.getContext('2d');
  c.fillStyle = bg; c.fillRect(0, 0, 1024, 200);
  c.strokeStyle = 'rgba(255,255,255,.85)'; c.lineWidth = 8; c.strokeRect(10, 10, 1004, 180);
  c.fillStyle = '#fff'; c.textAlign = 'center'; c.textBaseline = 'middle';
  let fs = 96; do { c.font = `800 ${fs}px "Noto Sans Gujarati", "Gujarati Sangam MN", Shruti, sans-serif`; fs -= 2; } while (c.measureText(gu).width > 900 && fs > 40);
  c.fillText(gu, 512, 86);
  c.font = '700 34px "Barlow Condensed", Arial, sans-serif'; c.fillText(en.split('').join(String.fromCharCode(8202)), 512, 160, 980);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = textureFiltering; t.flipY = false; return t;   // glTF UVs run top-down
}
async function riverStalls(x, z, nx, nz) {
  try {
    const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([import('three/addons/loaders/GLTFLoader.js'), import('three/addons/libs/meshopt_decoder.module.js')]);
    const L = new GLTFLoader(); L.setMeshoptDecoder(MeshoptDecoder);
    const [g, kit] = await Promise.all([L.loadAsync('models/riverfront.glb'), districtKit(), document.fonts.load('800 80px "Noto Sans Gujarati"').catch(() => {})]);
    const ax = nz, az = -nx;   // along the sign's letters (the wall); n points away from the river
    const put = (name, s, d, face, tint) => {
      const src = g.scene.getObjectByName(name); if (!src) return null;
      const o = new THREE.Group(), c = src.clone(true); o.add(c);   // the quantised node keeps its own transform inside the group
      const px = x + ax * s + nx * d, pz = z + az * s + nz * d;
      o.position.set(px, groundAt(px, pz, 0), pz); o.rotation.y = Math.atan2(-face[1], face[0]);
      c.traverse((m) => {
        if (!m.isMesh) return;
        const nm = m.material.name, col = m.material.color.clone();
        m.material = m.material.clone();
        m.material.color.copy(tint[nm] ? new THREE.Color(tint[nm]) : col);
        m.material.side = nm === 'Canopy' || nm.startsWith('Plastic') ? THREE.DoubleSide : THREE.FrontSide;
        m.castShadow = true; m.receiveShadow = true; m.renderOrder = 10;
      });
      group.ground.add(o); RIVER_FINE.push(o);
      return [px, pz];
    };
    const toRiver = [-nx, -nz], boardRows=[], carts=new Map();
    const add = mesh => { group.ground.add(mesh); RIVER_FINE.push(mesh); };
    for(const [s,k] of [[36,4],[-14.5,0],[-8,1],[16.5,2],[23,3],[29.5,5]]) {
      const px=x+ax*s+nx*10.5, pz=z+az*s+nz*10.5;
      if(underDeck(px,pz,2)||nearPier(px,pz,3)) continue;
      const matrix=siteMatrix(px,groundAt(px,pz,0),pz,Math.atan2(nz,-nx));
      const model=k===2?'TawaLari':k===3?'KulfiLari':'TeaLari';
      if(!carts.has(model)) carts.set(model,[]);
      carts.get(model).push(matrix); boardRows.push({matrix,label:STALLS[k]});
      PROP_COL.box.push([px+toRiver[0]*.06,pz+toRiver[1]*.06,ax,az,1.55,.6,3.3]);
    }
    for(const [model,sites] of carts) districtInstances(kit,model,sites,add);
    cartBoards(boardRows,stallSign,textureFiltering,add,'cart',foodBoardLight);
    // tables and chairs out in front of the stalls, a little askew as people leave them; an umbrella over every other one
    const PLASTIC = ['#c0392b', '#f4f1ea', '#2a6db5', '#2f8a4c', '#e5b62a'], CANOPY = ['#e58a1f', '#2a6db5', '#c0392b', '#f4f1ea'];
    [[-15.4, 6.4], [-11.2, 5.8], [-7.4, 6.6], [-13.4, 3.6], [-9.3, 3.4], [40.4, 3.2],
     [13.2, 6.2], [16.8, 6.5], [19.7, 5.8], [23.4, 6.6], [26.6, 5.2], [15.2, 3.5], [21.4, 3.4], [25.0, 2.6], [34.2, 6.3], [36.6, 3.2], [29.4, 6.0], [31.6, 3.1]].forEach(([s, d], i) => {
      { const px = x + ax * s + nx * d, pz = z + az * s + nz * d; if (underDeck(px, pz, 1.2) || nearPier(px, pz, 2.2)) return; }
      const a = hash1(i * 977 + 13) * Math.PI;
      const p = put('Table', s, d, [Math.cos(a), Math.sin(a)], { Plastic: PLASTIC[i % PLASTIC.length] }); if (p) PROP_COL.circ.push([p[0], p[1], 0.95, 0.9]);
      if (i % 2 === 0) put('Parasol', s + 0.2, d, [Math.cos(a), Math.sin(a)], { Canopy: CANOPY[(i / 2) % CANOPY.length] });
    });
    WCOL.stale = true;
  } catch (e) { console.warn('stalls', e); }
}
// ================================================================ Manek Chowk: the old city's night food market
// By day the square sells vegetables and then gold; once the jewellers' shutters come down (about 9 pm) stalls roll in
// along Manik Chowk road, plastic tables and chairs fill the street between them and people sit and eat till past
// midnight: Balan's ghotala dosa, butter pav bhaji, pineapple and chocolate cheese sandwiches, ghughra sandwiches, kulfi,
// jamun shots, paan and mukhwas. The street is carved out of the survey here (the buildings that stood in it go, through
// CLEAR_AREAS), a stone floor goes down, two rows of stalls face each other across the seating with an aisle up the
// middle, string lights hang across, and people sit at the tables eating.
const MKC = (() => {
  const P = [[1377.5, 1200.5], [1379.1, 1215.9], [1380.1, 1223.9], [1381.1, 1229.9], [1382.6, 1236.6], [1385.5, 1247.8], [1390.8, 1264.3],
    [1392.8, 1272.4], [1393.8, 1280.3], [1394.1, 1285.1], [1394.4, 1305.5]];   // the road's centre line, north to south
  const S = [0]; for (let i = 1; i < P.length; i++) S.push(S[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
  const at = (u) => {   // the point u metres along the road, its direction (t) and its side (n: +v)
    u = Math.max(0, Math.min(S[S.length - 1], u)); let i = 1; while (i < S.length - 1 && S[i] < u) i++;
    const a = P[i - 1], b = P[i], l = S[i] - S[i - 1], f = (u - S[i - 1]) / l, tx = (b[0] - a[0]) / l, tz = (b[1] - a[1]) / l;
    return { x: a[0] + (b[0] - a[0]) * f, z: a[1] + (b[1] - a[1]) * f, tx, tz, nx: -tz, nz: tx };
  };
  const uv = (x, z) => {   // [along, across] in the road's frame
    let best = 1e9, bu = 0, bv = 0;
    for (let i = 1; i < P.length; i++) {
      const a = P[i - 1], dx = P[i][0] - a[0], dz = P[i][1] - a[1], l = S[i] - S[i - 1];
      const f = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (l * l))), px = a[0] + dx * f, pz = a[1] + dz * f, d = Math.hypot(x - px, z - pz);
      if (d < best) { best = d; bu = S[i - 1] + f * l; bv = ((x - px) * -dz + (z - pz) * dx) / l; }
    }
    return [bu, bv];
  };
  const U0 = 45, U1 = 105, HW = 12.4;
  const box = (x, z) => x > 1355 && x < 1430 && z > 1225 && z < 1325;
  const inside = (x, z) => { if (!box(x, z)) return false; const [u, v] = uv(x, z); return u > U0 - 1 && u < U1 + 1 && Math.abs(v) < HW; };
  // where the tables and the stalls stand: people walking through keep to the aisle up the middle
  const busy = (x, z) => { if (!M.built || !box(x, z)) return false; const [u, v] = uv(x, z); return u > U0 && u < U1 && Math.abs(v) > 3.3 && Math.abs(v) < HW; };
  const M = { P, S, at, uv, U0, U1, HW, inside, busy, x: 1390, z: 1275, r: 75, built: false, ppl: null, seats: [], stalls: [], t: 0 };
  CLEAR_AREAS.push({ x: M.x, z: M.z, r: M.r, inside });
  return M;
})();
// what the stalls sell (Gujarati, English, the board's colour, and what stands on the counter: a griddle or a freezer)
const MK_STALLS = [
  ['ઘોટાલા ઢોસા', 'GHOTALA DOSA', '#c0392b', 'tawa'], ['પાઈનેપલ આઈસક્રીમ', 'PINEAPPLE ICE CREAM', '#e2a90f', 'ice'],
  ['પાઉંભાજી', 'BUTTER PAV BHAJI', '#d35400', 'tawa'], ['ચોકલેટ ચીઝ સેન્ડવિચ', 'CHOCOLATE CHEESE SANDWICH', '#6d3b1f', 'grill'],
  ['ઘૂઘરા સેન્ડવિચ', 'GHUGHRA SANDWICH', '#1e8449', 'grill'], ['કુલ્ફી', 'MATKA KULFI', '#2471a3', 'ice'],
  ['પાઈનેપલ ચીઝ સેન્ડવિચ', 'PINEAPPLE CHEESE SANDWICH', '#b9770e', 'grill'], ['પાણીપુરી', 'PANI PURI', '#7d3c98', 'pot'],
  ['ગ્વાલિયા ઢોસા', 'GWALIA DOSA', '#117a65', 'tawa'], ['પિઝ્ઝા', 'CHEESE PIZZA', '#a93226', 'grill'],
  ['જાંબુ શોટ્સ', 'JAMUN SHOTS', '#5b2c6f', 'ice'], ['ગોલા', 'GOLA', '#1f618d', 'ice'],
  ['પાન', 'PAAN', '#196f3d', 'pot'], ['મુખવાસ', 'MUKHWAS', '#9a7d0a', 'pot'],
];
function mkTableGeo() {
  const parts = [], bx = (x0, x1, y0, y1, z0, z1) => { const g = new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0); g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2); parts.push(g.toNonIndexed()); };
  bx(-0.4, 0.4, 0.71, 0.74, -0.4, 0.4);
  for (const x of [-0.34, 0.34]) for (const z of [-0.34, 0.34]) bx(x - 0.025, x + 0.025, 0, 0.71, z - 0.025, z + 0.025);
  const g = mergeGeometries(parts); g.deleteAttribute('uv'); return g;
}
// after dark the market is lit by the stalls' tube lights and the strings of bulbs: lit surfaces in it (the floor, the
// seating, the stalls) get light pools round every stall front and a general wash, in the shader, with no extra lights
const MKL = Array.from({ length: 16 }, () => new THREE.Vector4(0, 0, 0, 0));
// and a warm light that goes with you through it after dark, so you and the people round you are lit by the stalls too
// (made at start, at zero, so turning it up never rebuilds the shaders; not on phones)
// A bounded irradiance field bakes each counter's measured falloff once. The
// coordinates and intensity match the former per-fragment sum on every surface.
const marketLightMap = {value:null}, marketBounds = {value:new THREE.Vector4()};
function bakeMarketLight() {
  const active = MKL.filter(p => p.w);
  const xs = active.map(p=>p.x), zs = active.map(p=>p.y);
  const left = Math.min(...xs)-12, bottom = Math.min(...zs)-12;
  const width = Math.max(...xs)+12-left, height = Math.max(...zs)+12-bottom;
  marketBounds.value.set(left,bottom,1/width,1/height);
  const size=128, data=new Uint8Array(size*size*4);
  for(let y=0;y<size;y++) for(let x=0;x<size;x++) {
    const wx=left+(x+.5)*width/size, wz=bottom+(y+.5)*height/size;
    let value=0;
    for(const lamp of active) value+=Math.exp(-((wx-lamp.x)**2+(wz-lamp.y)**2)/10.5);
    const offset=(y*size+x)*4;data[offset]=Math.round(Math.min(1.2,value)*255/1.2);data[offset+3]=255;
  }
  const map=new THREE.DataTexture(data,size,size,THREE.RGBAFormat);
  map.minFilter=map.magFilter=THREE.LinearFilter;map.needsUpdate=true;marketLightMap.value=map;
}
const MK_LAMP = null;   // (was a point light over the camera: every lit material in the city paid for it; people now light themselves, chNightLit)
function mkLit(mat, inst, k = 1) {
  return hook(mat, {
    uniforms: { uMarketField:marketLightMap, uMarketBounds:marketBounds }, fHead: 'uniform sampler2D uMarketField; uniform vec4 uMarketBounds;',
    vBody: inst ? '#ifdef USE_INSTANCING\nvWPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;\n#endif' : '',
    fEmissive: `float mkG = 1.2 * texture2D(uMarketField,(vWPos.xz-uMarketBounds.xy)*uMarketBounds.zw).r;
      totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.87, 0.7) * (0.025 + 0.55 * min(mkG, 1.2)) * ${k.toFixed(2)} * uNight;`,
  });
}
async function buildManek() {
  if (MKC.built) return; MKC.built = true;
  try {
    const [kit]=await Promise.all([districtKit(),document.fonts.load('800 80px "Noto Sans Gujarati"').catch(()=>{})]);
    const { at, U0, U1, HW } = MKC, out = [], y0 = 0.025;
    const MG = new THREE.Group(); MG.visible = false; group.ground.add(MG);   // hidden until its shaders are ready
    const add = (o, ro = 10) => { o.renderOrder = ro; o.traverse((m) => { if (m.isMesh) m.renderOrder = ro; }); MG.add(o); out.push(o); return o; };
    // ---- the floor: a ribbon down the street, u metres along by v across
    {
      const pos = [], uvs = [], idx = []; let k = 0;
      for (let u = U0; u <= U1 + 1e-6; u += 1) {
        const p = at(u);
        for (const s of [-1, 1]) { pos.push(p.x + p.nx * HW * s, y0, p.z + p.nz * HW * s); uvs.push((HW * s) / 4.8, u / 4.8); }
        if (k) idx.push(k * 2 - 2, k * 2 - 1, k * 2, k * 2 - 1, k * 2 + 1, k * 2);
        k++;
      }
      const fg = new THREE.BufferGeometry(); fg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); fg.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2)); fg.setIndex(idx); fg.computeVertexNormals();
      for (let i = 1; i < pos.length; i += 3) fg.attributes.normal.setXYZ((i - 1) / 3, 0, 1, 0);
      const fm = new THREE.Mesh(fg, mkLit(districtPaving(textureFiltering),false)); fm.receiveShadow = true;
      add(fm, 9);
    }
    // ---- the stalls: two rows facing each other, their parts merged into a few meshes (one draw each for all of them)
    const N=MK_STALLS.length, half=N/2, step=(U1-U0-8)/(half-1);
    const stalls=[], rows=new Map(), surfaces=new Map();
    const surface = material => {
      if(!surfaces.has(material)) surfaces.set(material,mkLit(material.clone(),true,.78));
      return surfaces.get(material);
    };
    for(let i=0;i<N;i++) {
      const side=i<half?1:-1, j=i%half, u=U0+(side>0?4:6)+j*step;
      if(u>U1-1.5) continue;
      const p=at(u), x=p.x+p.nx*11.2*side, z=p.z+p.nz*11.2*side;
      const fx=-p.nx*side, fz=-p.nz*side, [gu,en,bg,menu]=MK_STALLS[i];
      const matrix=siteMatrix(x,y0,z,Math.atan2(-fz,fx)), model=cartKind(menu);
      stalls.push({matrix,label:[gu,en,bg]});
      if(!rows.has(model)) rows.set(model,[]);
      rows.get(model).push(matrix);
      MKC.stalls.push({x,z,fx,fz,ax:p.tx,az:p.tz,kit:menu,en});
      MKL[MKC.stalls.length-1].set(x+fx*1.9,z+fz*1.9,0,1);
      practicalLights.add(x+fx*1.65,2.39,z+fz*1.65,i%2 ? 0xffdaae : 0xffebc9,24,10);
      PROP_COL.box.push([x+fx*.06,z+fz*.06,p.tx,p.tz,1.55,1.05,3.3]);
    }
    bakeMarketLight();
    for(const [model,sites] of rows) districtInstances(kit,model,sites,add,surface);
    cartBoards(stalls,stallSign,textureFiltering,add,'cart',foodBoardLight);
    marketBays(kit,add,surface,stallSign,textureFiltering,foodBoardLight);
    // ---- seating: rows of tables either side of the aisle, two to four plastic chairs round each, a little askew
    const R = seeded(4243), tabs = [], chairs = [], CH_COL = ['#9d5548','#a55748','#9f6553','#455e68','#c4baa2','#526f61'];
    for (const side of [-1, 1]) for (const v of [4.5, 7.5]) for (let u = U0 + 3; u < U1 - 2; u += 3.3) {
      const uu = u + (v > 6 ? 1.6 : 0) + (R() - 0.5) * 0.5, p = at(uu), a = Math.atan2(p.tz, p.tx) + (R() - 0.5) * 0.25;
      const x = p.x + p.nx * v * side, z = p.z + p.nz * v * side;
      tabs.push([x, z, a]); PROP_COL.circ.push([x, z, 0.56, 0.75]);   // the 0.8 m top reaches 0.57 m at a corner
      const ca = Math.cos(a), sa = Math.sin(a), n = 2 + (R() * 3 | 0);
      const ring = [[0.66, 0], [-0.66, 0], [0, 0.66], [0, -0.66]].sort(() => R() - 0.5).slice(0, n);
      for (const [lx, lz] of ring) {
        const cx = x + lx * ca - lz * sa + (R() - 0.5) * 0.08, cz = z + lx * sa + lz * ca + (R() - 0.5) * 0.08;
        const th = Math.atan2(z - cz, x - cx) + (R() - 0.5) * 0.18;   // facing the table
        chairs.push([cx, cz, th, CH_COL[R() * CH_COL.length | 0]]);
        MKC.seats.push({ x: cx, z: cz, th, tx: x, tz: z, used: false });
        PROP_COL.circ.push([cx, cz, 0.27, 0.85]);   // the chair (and whoever sits on it) is solid: walk round, not through
      }
    }
    const inst = (geo, mat, list, colOf) => {
      const im = new THREE.InstancedMesh(geo, mat, list.length), c = new THREE.Color();
      list.forEach(([x, z, a, col], i) => { _p.set(x, y0, z); _e.set(0, -a, 0); _q.setFromEuler(_e); _s.set(1, 1, 1); _m.compose(_p, _q, _s); im.setMatrixAt(i, _m); im.setColorAt(i, c.set(colOf ? colOf(col) : col)); });
      im.castShadow = !LITE; im.receiveShadow = true; im.computeBoundingSphere(); return add(im);
    };
    inst(mkTableGeo(), mkLit(new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: .48 }), true, 0.7), tabs, () => '#e9e6df');
    const chairColor=new THREE.Color();
    districtInstances(kit,'DiningChair',chairs.map(([x,z,a])=>siteMatrix(x,y0,z,-a)),add,surface,
      i=>chairColor.set(chairs[i][3]));
    // steel plates and glasses on the tables
    {
      const plate = new THREE.CylinderGeometry(0.12, 0.1, 0.02, 14), glass = new THREE.CylinderGeometry(0.035, 0.03, 0.1, 8), pl = [], gl = [];
      for (const [x, z, a] of tabs) { const n = 1 + (R() * 3 | 0); for (let k = 0; k < n; k++) { const ang = a + k * 2.1 + R(), r = 0.18 + R() * 0.1; pl.push([x + Math.cos(ang) * r, z + Math.sin(ang) * r, 0]); if (R() < 0.5) gl.push([x + Math.cos(ang + 0.6) * 0.26, z + Math.sin(ang + 0.6) * 0.26, 0]); } }
      const put = (geo, list, col, h) => { const im = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ color: col }), list.length); list.forEach(([x, z], i) => { _m.makeTranslation(x, y0 + h, z); im.setMatrixAt(i, _m); }); im.computeBoundingSphere(); add(im); };
      put(plate, pl, '#c8ccd0', 0.75); put(glass, gl, '#d8e4ec', 0.79);
      // what is on them: a rolled dosa, a heap of bhaji with buns, toasted sandwich halves, a kulfi
      const FOOD = ['#d9a441', '#c4532a', '#8a5a2b', '#efd27a', '#e9c46a'], fg = new THREE.BoxGeometry(0.17, 0.04, 0.07), fim = new THREE.InstancedMesh(fg, mkLit(new THREE.MeshLambertMaterial({ color: '#ffffff' }), true), pl.length * 2), cc = new THREE.Color();
      pl.forEach(([x, z], i) => { for (let k = 0; k < 2; k++) { const a = R() * 6.28; _p.set(x + (k - 0.5) * 0.05, y0 + 0.78, z + (k - 0.5) * 0.04); _e.set(0, a, 0); _q.setFromEuler(_e); _s.set(1, 1 + k * 0.5, 1); _m.compose(_p, _q, _s); fim.setMatrixAt(i * 2 + k, _m); fim.setColorAt(i * 2 + k, cc.set(FOOD[(i + k * 2) % FOOD.length])); } });
      fim.computeBoundingSphere(); add(fim);
    }
    // ---- string lights across the street between the stall rows (a sagging wire, a coloured bulb every 0.7 m)
    {
      const bulbs = [], segs = [];
      for (let u = U0 + 4; u < U1 - 2; u += 7.5) {
        const a = at(u), b = at(u + 3.5), A = [a.x + a.nx * 10, a.z + a.nz * 10], B = [b.x - b.nx * 10, b.z - b.nz * 10];
        const n = Math.ceil(Math.hypot(B[0] - A[0], B[1] - A[1]) / 0.7); let prev = null;
        for (let k = 0; k <= n; k++) {
          const t = k / n, cur = [A[0] + (B[0] - A[0]) * t, y0 + 3.9 - Math.sin(t * Math.PI) * 0.9, A[1] + (B[1] - A[1]) * t];
          bulbs.push([cur[0], cur[1] - 0.06, cur[2]]); if (prev) segs.push(...prev, ...cur); prev = cur;
        }
      }
      const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(segs, 3));
      add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: '#2a2a2a' })), 10);
      const bg = new THREE.SphereGeometry(0.055, 6, 4), cols = ['#ffd27a', '#ff8a5c', '#9fe0ff', '#ffe9b0', '#b8ff9f'];
      const im = new THREE.InstancedMesh(bg, new THREE.MeshBasicMaterial({ color: '#ffffff' }), bulbs.length), c = new THREE.Color();
      bulbs.forEach(([x, y, z], i) => { _m.makeTranslation(x, y, z); im.setMatrixAt(i, _m); im.setColorAt(i, c.set(cols[i % cols.length])); });
      im.computeBoundingSphere(); add(im);
    }
    // ---- a cloth banner across each end, on two bamboo poles
    {
      const cv = document.createElement('canvas'); cv.width = 1024; cv.height = 160; const c = cv.getContext('2d');
      c.fillStyle = '#b8322a'; c.fillRect(0, 0, 1024, 160); c.fillStyle = '#f4c542'; c.fillRect(0, 0, 1024, 10); c.fillRect(0, 150, 1024, 10);
      c.fillStyle = '#fff'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.font = '800 62px "Noto Sans Gujarati", sans-serif'; c.fillText('માણેકચોક ખાણીપીણી બજાર', 512, 64, 980);
      c.font = '700 30px "Barlow Condensed", Arial, sans-serif'; c.fillText('M A N E K   C H O W K   ·   N I G H T   F O O D   M A R K E T', 512, 122, 980);
      const tx = new THREE.CanvasTexture(cv); tx.colorSpace = THREE.SRGBColorSpace; tx.anisotropy = textureFiltering;
      const mat = new THREE.MeshLambertMaterial({ map: tx, emissive: 0xffffff, emissiveMap: tx, emissiveIntensity: 0.25 });
      const pole = new THREE.MeshLambertMaterial({ color: '#a8844f' });
      for (const u of [U0 + 1.2, U1 - 1.2]) {
        const p = at(u), w = 9.2;
        for (const flip of [0, Math.PI]) {   // back to back, so it reads the right way round from either side
          const b = new THREE.Mesh(new THREE.PlaneGeometry(w, w * 160 / 1024), mat);
          b.position.set(p.x + p.tx * (flip ? 0.01 : -0.01), y0 + 4.6, p.z + p.tz * (flip ? 0.01 : -0.01)); b.rotation.y = Math.atan2(-p.nz, p.nx) + flip; add(b);
        }
        for (const s2 of [-1, 1]) { const pl2 = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 5.4, 6), pole); pl2.position.set(p.x + p.nx * (w / 2 + 0.05) * s2, y0 + 2.7, p.z + p.nz * (w / 2 + 0.05) * s2); pl2.castShadow = true; add(pl2); PROP_COL.circ.push([pl2.position.x, pl2.position.z, 0.12, 5.4]); }
      }
    }
    await warmUp(MG); MG.visible = true;
    MKC.meshes = out; WCOL.stale = true; dirty = true;
  } catch (e) { console.warn('manek', e); }
}

// ---- the people at Manek Chowk: diners at the tables (a hand going from the plate to the mouth now and then), people
// waiting at the counters, a cook behind each counter. Made as you come near, dropped once you have gone.
function mkPerson(h, female) {
  const outfit = female ? 'western' : h < 0.45 ? 'shirt' : 'tshirt';
  const list = female ? CROWD.women : CROWD.men.filter((m) => m !== 'ch33'), model = list[Math.floor(h * 7919) % list.length];
  if (!CHAR.info[model]) return null;
  const C = makeChar({ outfit, model }), tone = (k) => AV_TOP[(h * k | 0) % AV_TOP.length];
  const own = [(h * 31) % 1 < 0.35, (h * 17) % 1 < 0.3];
  chLook(C, { outfit, topC: own[0] ? null : tone(37), botC: own[1] ? null : female ? AV_BOT2[(h * 53 | 0) % AV_BOT2.length] : AV_BOT[(h * 53 | 0) % AV_BOT.length], skin: (h * 97 | 0) % 4, hairc: (h * 13) % 1 < 0.12 ? 3 : 0 });
  C.root.traverse((n) => { if (n.isMesh) n.castShadow = !LITE; });
  return C;
}
// a Mixamo body sat on a chair facing +x of its holder H (the chair's seat 0.45 m up, the table's top 0.74 m, its near
// edge 0.25 m in front): back tipped towards the table, thighs level, shins down to the floor, the left forearm on the
// table, the right hand between the plate (ph 0) and the mouth (ph 1)
const MK_SEAT = { hip: [-0.07, 0.59], foot: 0.08, lhand: [0.34, 0.8, -0.21], plate: [0.4, 0.81, 0.12] };
function seatPose(C, H, ph) {
  if (!C.rig) C.rig = {};
  const g = (n) => { if (!(n in C.rig)) { const b = chBone(C.model, n); C.rig[n] = b ? C.obj.getObjectByName(b) : null; } return C.rig[n]; };
  H.updateMatrixWorld(true);
  const toW = (x, y, z, out) => out.set(x, y, z).applyMatrix4(H.matrixWorld);
  _pl.set(0, 0, 1).transformDirection(H.matrixWorld); _pw.set(1, 0, 0).transformDirection(H.matrixWorld);
  const arm = (sd, T, grip) => {
    const up = g('UpperArm' + sd), lo = g('LowerArm' + sd), end = g('Palm' + sd); if (!up || !lo || !end) return;
    const zs = sd === 'L' ? -1 : 1;
    const pole = new THREE.Vector3().copy(_pl).multiplyScalar(zs * 0.45).addScaledVector(_pw, -0.55).addScaledVector(_by, -0.8).normalize();
    ik2(up, lo, end, T, pole);
    if (grip) gripHand(C, sd, _pw);
  };
  if (!C.seated) {
    C.seated = true;
    const ab = g('Abdomen'); if (ab) { _iq.setFromAxisAngle(_pl, -0.2); boneWorldTurn(ab, _iq); }
    const nk = g('Neck'); if (nk) { _iq.setFromAxisAngle(_pl, 0.07); boneWorldTurn(nk, _iq); }   // the head stays bowed a little, over the plate
    for (const sd of ['L', 'R']) {
      const up = g('UpperLeg' + sd), lo = g('LowerLeg' + sd), end = g('LowerLeg' + sd + '_end'); if (!up || !lo || !end) continue;
      up.getWorldPosition(_ia); lo.getWorldPosition(_ib); end.getWorldPosition(_ic);
      const tl = _ia.distanceTo(_ib), sl = _ib.distanceTo(_ic), zs = sd === 'L' ? -1 : 1, hip = H.worldToLocal(_ia.clone());
      toW(hip.x + tl * 0.97, Math.max(MK_SEAT.foot, hip.y - sl * 0.98), zs * 0.12, _pp);
      ik2(up, lo, end, _pp.clone(), new THREE.Vector3().copy(_pw).addScaledVector(_pl, zs * 0.2).addScaledVector(_by, 0.3).normalize());
    }
    arm('L', toW(...MK_SEAT.lhand, new THREE.Vector3()), true);
    C.plateW = toW(...MK_SEAT.plate, new THREE.Vector3());
  }
  // the right hand: to the mouth (in front of the face, a little below the head bone's level ... the jaw) and back
  let T = C.plateW;
  if (ph > 0) {
    const hd = g('Head'); hd.getWorldPosition(_ib); const hl = H.worldToLocal(_ib.clone());
    const M = toW(hl.x + 0.12, hl.y + 0.02, 0.05, new THREE.Vector3()), e = ph * ph * (3 - 2 * ph);
    T = new THREE.Vector3().lerpVectors(C.plateW, M, e);
  }
  arm('R', T, ph < 0.2);
}
function mkPlan() {   // who goes where: seats for the diners, a cook in each stall, people at some counters
  const R = seeded(911), nD = LITE ? 7 : 18, nC = LITE ? 3 : 6, nV = LITE ? 4 : 9, q = [];
  const seats = MKC.seats.map((s, i) => [hash1(i * 7 + 3), s]).sort((a, b) => a[0] - b[0]).slice(0, nD).map((e) => e[1]);
  for (const s of seats) { s.used = true; q.push({ k: 'eat', s, h: R(), f: R() < 0.45 }); }
  const st = MKC.stalls.map((s, i) => [hash1(i * 13 + 5), s]).sort((a, b) => a[0] - b[0]);
  for (const [, s] of st.slice(0, nV)) q.push({ k: 'cook', s, h: R(), f: R() < 0.2 });
  for (const [, s] of st.slice(0, nC)) q.push({ k: 'wait', s, h: R(), f: R() < 0.45, off: (R() - 0.5) * 1.6 });
  return q;
}
let kitchenTurner;
function mkCookSetup(e,C,H) {
  const chain=['UpperArmR','LowerArmR','PalmR'].map(n=>C.obj.getObjectByName(chBone(C.model,n)));
  if(chain.some(n=>!n)) return;
  if(!kitchenTurner){
    // +Z points down the tool from the wrist to the blade.
    const handle=new THREE.CylinderGeometry(.012,.014,.14,8);
    handle.rotateX(Math.PI/2);handle.translate(0,0,.07);
    const neck=new THREE.CylinderGeometry(.006,.007,.13,6);
    neck.rotateX(Math.PI/2);neck.translate(0,0,.20);
    const blade=new THREE.BoxGeometry(.070,.008,.10);blade.translate(0,0,.295);
    kitchenTurner={geometry:mergeGeometries([handle,neck,blade]),material:new THREE.MeshStandardMaterial({
      color:'#a4a99c',roughness:.40,metalness:.62})};
  }
  const work=e.work={chain,t:e.h*8,acc:.13,target:new THREE.Vector3(),pole:new THREE.Vector3(-.47,-.54,.73),
    direction:new THREE.Vector3(),forward:new THREE.Vector3(0,0,1),tool:new THREE.Mesh(kitchenTurner.geometry,kitchenTurner.material)};
  work.tool.renderOrder=12;H.add(work.tool);
  // Cold counters serve and scoop; the griddle turner belongs at the hot stalls.
  work.tool.visible=e.s.kit==='tawa'||e.s.kit==='grill';
}
function mkCookStep(e,dt) {
  const w=e.work;if(!w) return;
  w.acc+=dt;if(w.acc<.083) return;
  w.t+=w.acc*(.82+e.h*.3);e.C.mixer.update(w.acc);w.acc=0;
  const beat=w.t*2.4, sweep=Math.sin(beat), lift=Math.max(0,Math.sin(beat*.53));
  const y=w.tool.visible?1.41+.075*lift:1.40+.14*lift;
  const z=.22+.12*sweep;
  w.target.set(.43+.09*Math.cos(beat),y,z);
  e.H.localToWorld(w.target);
  w.direction.copy(w.pole).transformDirection(e.H.matrixWorld);
  ik2(...w.chain,w.target,w.direction);
  if(w.tool.visible){
    w.chain[2].getWorldPosition(w.target);e.H.worldToLocal(w.target);
    w.tool.position.copy(w.target);
    w.direction.set(.64+.08*Math.cos(beat),1.346+.05*lift,.30+.12*sweep).sub(w.target).normalize();
    w.tool.quaternion.setFromUnitVectors(w.forward,w.direction);
  }
}
function mkSpawn(e) {
  const C = mkPerson(e.h, e.f); if (!C) return null;
  const H = new THREE.Group(); H.add(C.root); scene.add(H);
  const I = CHAR.info[C.model], y = 0.025;
  if (e.k === 'eat') {
    H.position.set(e.s.x, y, e.s.z); H.rotation.y = -e.s.th;
    C.root.position.set(MK_SEAT.hip[0] - I.cz * I.S, MK_SEAT.hip[1] - I.hipY * I.S, 0);
    chPlay(C, 'Idle', 0); C.mixer.update(0.4); C.root.updateMatrixWorld(true);
    seatPose(C, H, -1);
    e.T = 4 + e.h * 5; e.t = e.h * e.T;
  } else {
    const s = e.s, o = e.k === 'cook' ? 0.2 : 1.75, a = e.k === 'cook' ? 0 : e.off;
    H.position.set(s.x + s.fx * o + s.ax * a, y, s.z + s.fz * o + s.az * a);
    H.rotation.y = e.k === 'cook' ? Math.atan2(-s.fz, s.fx) : Math.atan2(s.fz, -s.fx);   // the cook looks out, the customer in
    chPlay(C, 'Idle', 0); C.mixer.update(0.2 + e.h * 2);
    if(e.k==='cook') mkCookSetup(e,C,H);
  }
  e.C = C; e.H = H; return e;
}
function mkDrop() { if (!MKC.ppl) return; for (const e of MKC.ppl.list) { chDispose(e.C); e.H.removeFromParent(); } MKC.ppl = null; }
function stepManek(dt) {
  const P = WALK.P, d = Math.hypot(P.x - MKC.x, P.z - MKC.z);
  if (!MKC.built) { if (d < 800) buildManek(); return; }
  if (!MKC.meshes) return;
  if (!MKC.ppl && d < 160 && CHAR.state === 2) MKC.ppl = { list: [], q: mkPlan() };
  if (MKC.ppl && d > 240) { mkDrop(); if (MK_LAMP) MK_LAMP.intensity = 0; if (WALK.av && WALK.av.mkLit) { WALK.av.mkLit = -1; for (const n in WALK.av.mats) WALK.av.mats[n].emissiveIntensity = 0; } return; }
  if (!MKC.ppl) return;
  if (MK_LAMP && MK_LAMP.intensity > 0) MK_LAMP.position.set(pcam.position.x, Math.max(P.y + 3.4, pcam.position.y + 1.2), pcam.position.z);   // over the camera: it lights what you look at
  const L = MKC.ppl;
  for (let n = 0; n < 2 && L.q.length; n++) { const e = mkSpawn(L.q.shift()); if (e) L.list.push(e); }
  pcam.updateMatrixWorld(); _pfm.multiplyMatrices(pcam.projectionMatrix, pcam.matrixWorldInverse); _pfr.setFromProjectionMatrix(_pfm);
  for (const e of L.list) {
    _pfs.center.set(e.H.position.x, 0.9, e.H.position.z);
    const seen = _pfr.intersectsSphere(_pfs) && Math.hypot(e.H.position.x - P.x, e.H.position.z - P.z) < (LITE ? 90 : 160);
    if (e.H.visible !== seen) e.H.visible = seen;
    if (!seen) continue;
    const dd = Math.hypot(e.H.position.x - P.x, e.H.position.z - P.z), near = dd < 45;
    const lod = e.C.lod === 1 ? (dd < 18 ? 0 : 1) : dd > 22 ? 1 : 0; if (lod !== e.C.lod) { e.C.lod = lod; chVis(e.C); }   // the light copy further off
    if (e.k === 'eat') {
      if (!near) continue;
      e.t = (e.t + dt) % e.T;   // up in 0.6 s, at the mouth 0.8 s, down in 0.6 s, then busy with the plate
      const t = e.t, ph = t < 0.6 ? t / 0.6 : t < 1.4 ? 1 : t < 2 ? 1 - (t - 1.4) / 0.6 : 0;
      if (ph > 0 || e.ph > 0) seatPose(e.C, e.H, ph);
      e.ph = ph;
    } else if (e.k === 'cook' && near) mkCookStep(e,dt);
    else if (e.k === 'wait' && near) e.C.mixer.update(dt);
  }
}

// ================================================================ the streets, GTA style: fists, a wallet, food to buy
// Punch people (a click once the mouse is captured, or HIT on a phone) or run them down: a cycle knocks them over and they
// get back up; a scooter or an auto kills. The dead drop, lie a while and fade; a note (₹100 / ₹200 / ₹500) floats over
// them: walk over it to pick it up. Spend it at Manek Chowk: E at a stall buys a plate, carry it to a free chair, E to
// sit and eat. Cash is kept with your look (this device, or your account when signed in).
const CASH = [], CASH_AMT = [100, 100, 100, 200, 200, 500];
const MK_PRICE = { 'GHOTALA DOSA': 150, 'PINEAPPLE ICE CREAM': 80, 'BUTTER PAV BHAJI': 140, 'CHOCOLATE CHEESE SANDWICH': 120, 'GHUGHRA SANDWICH': 100, 'MATKA KULFI': 60,
  'PINEAPPLE CHEESE SANDWICH': 120, 'PANI PURI': 40, 'GWALIA DOSA': 130, 'CHEESE PIZZA': 180, 'JAMUN SHOTS': 50, 'GOLA': 50, 'PAAN': 30, 'MUKHWAS': 20 };
const HURT_LINES = ['Aaah! Bachao!', 'Arre, maaro nahi!', 'Police! Police!', 'Kem maare chhe?!', 'Help!', 'Aa shu kare chhe?!'];
const UP_LINES = ['Pagal chhe ke shu?!', 'Dhyaan thi chalavo!', 'Arre, cycle jo ne!', 'Oye! Aankh nathi?'];
const pickLine = (L) => L[(Math.random() * L.length) | 0];
const titleCase = (t) => t.toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase());
const fmtINR = (n) => '₹' + Math.round(n).toLocaleString('en-IN');
function cashNow() { return (ACC.pf && ACC.pf.cash) || 0; }
function addCash(n) {
  if (!ACC.pf || !n) return;
  ACC.pf.cash = Math.max(0, cashNow() + n); saveProfile(); cashHud(n);
  if (n > 0) sndChing();
}
function cashHud(delta) {
  const e = $('wkCash'); if (!e) return;
  const b = e.querySelector('b'); if (b) b.textContent = fmtINR(cashNow());
  if (delta) { const f = document.createElement('i'); f.textContent = (delta > 0 ? '+' : '−') + fmtINR(Math.abs(delta)); if (delta < 0) f.className = 'dn'; e.appendChild(f); setTimeout(() => f.remove(), 1600); }
}
// little sounds made on the spot (no files): a till's ching for cash, a thump for a hit
function sndTone(f0, f1, dur, type, vol, delay = 0) {
  const c = sndCtx(); if (!c) return; const t = c.currentTime + delay, o = c.createOscillator(), g = c.createGain();
  o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(c.destination); o.start(t); o.stop(t + dur + 0.02);
}
function sndChing() { sndTone(1320, 1300, 0.32, 'triangle', 0.16); sndTone(1760, 1740, 0.42, 'triangle', 0.14, 0.07); }
function sndThump() { sndTone(150, 48, 0.16, 'sine', 0.5); sndTone(420, 90, 0.05, 'square', 0.06); }
function sndCrash(k) { sndTone(120, 38, 0.28, 'sine', 0.35 + 0.4 * k); sndTone(340, 70, 0.14, 'sawtooth', 0.05 + 0.1 * k); sndTone(900, 300, 0.06, 'square', 0.03 + 0.05 * k, 0.01); }
function sndHorn(far) { const v = 0.09 * far; sndTone(392, 388, 0.42, 'square', v); sndTone(494, 490, 0.42, 'square', v * 0.8); }
// ---- cash on the ground: a note in the colour of the real one, turning over a pulsing ring
const CASH_TEX = new Map(); let CASH_GEO = null, CASH_RING = null;
function cashTex(amt) {
  let t = CASH_TEX.get(amt); if (t) return t;
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 128; const c = cv.getContext('2d');
  const col = amt >= 500 ? ['#9aa38e', '#5d6654'] : amt >= 200 ? ['#f3b43c', '#9c6410'] : ['#a99ad3', '#5b4b8f'];
  c.fillStyle = col[0]; c.fillRect(0, 0, 256, 128); c.strokeStyle = col[1]; c.lineWidth = 6; c.strokeRect(5, 5, 246, 118);
  c.globalAlpha = 0.25; c.fillStyle = col[1]; c.beginPath(); c.arc(194, 64, 34, 0, Math.PI * 2); c.fill(); c.globalAlpha = 1;
  c.fillStyle = '#1d1a14'; c.font = '800 58px "Barlow Condensed", Arial, sans-serif'; c.textBaseline = 'middle'; c.fillText('₹' + amt, 20, 66);
  t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = textureFiltering; CASH_TEX.set(amt, t); return t;
}
function dropCash(x, y, z) {
  const amt = CASH_AMT[(Math.random() * CASH_AMT.length) | 0];
  if (!CASH_GEO) { CASH_GEO = new THREE.PlaneGeometry(0.6, 0.3); CASH_RING = new THREE.RingGeometry(0.26, 0.42, 28); CASH_RING.rotateX(-Math.PI / 2); }
  // two one-sided faces back to back, so the amount reads the right way round from either side as it turns
  const mat = new THREE.MeshBasicMaterial({ map: cashTex(amt), transparent: true }), g = new THREE.Group(), bill = new THREE.Group();
  const back = new THREE.Mesh(CASH_GEO, mat); back.rotation.y = Math.PI; bill.add(new THREE.Mesh(CASH_GEO, mat), back);
  bill.position.y = 0.8; g.add(bill);
  const ring = new THREE.Mesh(CASH_RING, new THREE.MeshBasicMaterial({ color: '#7dff8a', transparent: true, opacity: 0.45, depthWrite: false }));
  ring.position.y = 0.05; g.add(ring);
  g.position.set(x, y || 0, z); g.traverse((o) => { o.renderOrder = 13; }); scene.add(g);
  CASH.push({ x, y: y || 0, z, amt, t: 0, g, bill, mat, ring });
}
function stepCash(dt) {
  const W = WALK, P = W.P;
  for (let i = CASH.length - 1; i >= 0; i--) {
    const c = CASH[i]; c.t += dt;
    c.bill.rotation.y += dt * 2.8; c.bill.position.y = 0.8 + Math.sin(c.t * 3) * 0.08;
    const life = 40, a = c.t > life - 3 ? Math.max(0, (life - c.t) / 3) : Math.min(1, c.t * 3);
    c.mat.opacity = a; c.ring.material.opacity = 0.45 * a * (0.65 + 0.35 * Math.sin(c.t * 5));
    const got = W.on && !W.ride && Math.hypot(P.x - c.x, P.z - c.z) < (W.mode === 'walk' ? 1.1 : 1.6) && Math.abs((P.y || 0) - c.y) < 1.6;
    if (got) addCash(c.amt);
    if (got || c.t > life) { scene.remove(c.g); c.mat.dispose(); c.ring.material.dispose(); CASH.splice(i, 1); }
  }
}
// ---- people get hurt, run, fall, and fade
function pedSay(p, text, t = 2.2) {
  const C = p.skin; if (!C) return; if (C.say) sayDrop(C);
  const host = $('npcSay'); if (!host) return;
  const e = document.createElement('div'); e.className = 'say'; e.textContent = text; host.appendChild(e); C.say = { e, t };
}
function pedScatter(x, z, r = 12) {   // everyone near a fight runs off, away from it
  if (!PEDS) return;
  for (const q of PEDS.list) {
    if (q.dead || (q.x - x) ** 2 + (q.z - z) ** 2 > r * r) continue;
    q.flee = 5 + Math.random() * 2;
    if (q.mode === 0 && q.hx * (q.x - x) + q.hz * (q.z - z) < 0) q.dir = -q.dir;
  }
}
function pedHit(p, dmg, fx, fz) {   // fx, fz: the way the blow pushes
  if (!p || p.dead) return;
  p.hp = (p.hp ?? 100) - dmg; sndThump();
  if (p.hp <= 0) { pedDown(p, 'kill', fx, fz); return; }
  pedSay(p, pickLine(HURT_LINES)); p.bumpT = 0;
  pedScatter(p.x, p.z, 10);
}
function pedDown(p, kind, fx, fz) {
  if (!p || p.dead) return;
  p.dead = { kind, t: 0, fx, fz, cash: kind === 'kill' ? 0.6 : -1 };
  p.cv = 0; p.bumpT = 0; p.flee = 0;
  if (p.skin && p.skin.say) sayDrop(p.skin);
  if (kind === 'kill') { p.hp = 0; pedSay(p, 'Aaaah!', 1.2); } else pedSay(p, 'Arre!', 1.2);
  sndThump(); pedScatter(p.x, p.z, 14);
}
function pedDeadStep(p, dt) {   // in stepPeds: true while the person is down (they do not move)
  const D = p.dead; D.t += dt; p.cv = 0;
  if (D.kind === 'kill') {
    if (D.cash > 0 && D.t >= D.cash) { D.cash = -1; dropCash(p.x, p.y, p.z); }
    if (D.t > 9.6) { p.fade = 1; p.fa = 0; }
    return true;
  }
  if (D.t < 3.4) return true;
  p.dead = null; p.flee = 4.5; p.hp = Math.max(p.hp ?? 100, 50);
  if (p.skin) { p.skin.root.rotation.set(0, p.skin.root.rotation.y, 0); pedSay(p, pickLine(UP_LINES)); }
  return false;
}
function chFade(C, a) {
  if ((C.fadeA ?? 1) === a) return; C.fadeA = a;
  const tr = a < 0.999;
  C.obj.traverse((n) => { if (!n.isMesh) return; for (const m of [].concat(n.material)) { if (m.userData.fadeTr === undefined) m.userData.fadeTr = m.transparent; const want = tr || m.userData.fadeTr; if (m.transparent !== want) { m.transparent = want; m.needsUpdate = true; } m.opacity = tr ? a : 1; m.depthWrite = !tr; } });
}
function chUpright(C) { C.root.rotation.set(0, C.root.rotation.y, 0); chFade(C, 1); }
function pedDeadPose(C, p, dt) {   // in stepPedPool: the fall (back, or forwards when hit from behind), lying, getting up
  const D = p.dead;
  if (!D.posed) {
    D.posed = true; D.face = C.face ?? Math.atan2(p.rz, p.rx);
    D.sgn = Math.cos(D.face) * D.fx + Math.sin(D.face) * D.fz > 0 ? -1 : 1;   // pushed the way they face: they go down on their front
    if (C.mixer) { chPlay(C, 'Idle', 0); C.mixer.update(0.05); }
    if (C.lod) { C.lod = 0; chVis(C); }
  }
  const e0 = clamp(D.t / 0.42, 0, 1), up = D.kind === 'knock' && D.t > 2.8 ? clamp((D.t - 2.8) / 0.55, 0, 1) : 0;
  const fall = e0 * e0 * (1 - up * up * (3 - 2 * up));
  C.root.position.set(p.x, p.y + 0.15 * fall, p.z); C.root.rotation.set(0, -D.face, D.sgn * Math.PI / 2 * fall);
  C.root.scale.setScalar(0.94 + (p.sc - 1) * 0.5); C.root.visible = true;
  chFade(C, D.kind === 'kill' ? 1 - clamp((D.t - 6.5) / 3, 0, 1) : 1);
  if (C.say) sayPlace(C, p, dt);
}
// ---- your fists
const _pt = new THREE.Vector3();
function chRig(C, n) { if (!C.rig) C.rig = {}; if (!(n in C.rig)) { const b = chBone(C.model, n); C.rig[n] = b ? C.obj.getObjectByName(b) : null; } return C.rig[n]; }
function armTo(C, H, sd, T, grip) {   // one arm's hand to world point T (the same bend as the diners' arms)
  const up = chRig(C, 'UpperArm' + sd), lo = chRig(C, 'LowerArm' + sd), end = chRig(C, 'Palm' + sd); if (!up || !lo || !end) return;
  H.updateMatrixWorld(true); _pl.set(0, 0, 1).transformDirection(H.matrixWorld); _pw.set(1, 0, 0).transformDirection(H.matrixWorld);
  const zs = sd === 'L' ? -1 : 1;
  const pole = new THREE.Vector3().copy(_pl).multiplyScalar(zs * 0.45).addScaledVector(_pw, -0.55).addScaledVector(_by, -0.8).normalize();
  ik2(up, lo, end, T, pole);
  if (grip) gripHand(C, sd, _pw);
}
const toHolder = (H, x, y, z) => _pt.set(x, y, z).applyMatrix4(H.matrixWorld).clone();
function punch() {
  const W = WALK; if (!W.on || W.ride || W.mode !== 'walk' || W.seat || W.food || W.panel || W.menu || (W.punchCd || 0) > 0) return;
  W.punchT = 0; W.punchCd = 0.42; W.punchHit = false; W.punchSide = W.punchSide === 'R' ? 'L' : 'R';
  // turn to face the nearest person just ahead (within 2.2 m and 100°)
  const P = W.P; let best = null, bd = 2.2;
  for (const C of PEDPOOL.list) {
    const p = C.ped; if (!p || p.dead || Math.abs(p.y - (P.y || 0)) > 1.2) continue;
    const dx = p.x - P.x, dz = p.z - P.z, d = Math.hypot(dx, dz); if (d > bd) continue;
    if ((Math.cos(P.th) * dx + Math.sin(P.th) * dz) / (d || 1) < -0.2) continue;
    best = p; bd = d;
  }
  if (best) P.th = Math.atan2(best.z - P.z, best.x - P.x);
}
function punchLand() {
  const W = WALK, P = W.P, hx = Math.cos(P.th), hz = Math.sin(P.th); let hit = null, bd = 1.45;
  for (const C of PEDPOOL.list) {
    const p = C.ped; if (!p || p.dead || Math.abs(p.y - (P.y || 0)) > 1.2) continue;
    const dx = p.x - P.x, dz = p.z - P.z, d = Math.hypot(dx, dz); if (d > bd) continue;
    if ((hx * dx + hz * dz) / (d || 1) < 0.45) continue;
    hit = p; bd = d;
  }
  if (hit) pedHit(hit, 34 + Math.random() * 8, hx, hz); else sndTone(300, 120, 0.08, 'sine', 0.05);
}
function stepPunch(dt) {
  const W = WALK; if (W.punchCd > 0) W.punchCd -= dt;
  if (W.punchT == null) return;
  W.punchT += dt; const t = W.punchT / 0.34;
  if (t >= 1 || W.mode !== 'walk' || W.ride) { W.punchT = null; return; }
  if (!W.punchHit && t > 0.32) { W.punchHit = true; punchLand(); }
  if (!W.av || !W.av.mixer) return;
  const e = t < 0.32 ? t / 0.32 : 1 - (t - 0.32) / 0.68, k = e * e * (3 - 2 * e), z = W.punchSide === 'L' ? -1 : 1;
  W.holder.updateMatrixWorld(true);
  armTo(W.av, W.holder, W.punchSide, toHolder(W.holder, 0.22 + 0.45 * k, 1.22 + 0.17 * k, z * (0.2 - 0.13 * k)), false);
}
// ---- Manek Chowk: buy, carry, sit, eat
function mkStallNear(P) {
  if (!MKC.meshes || !MKC.stalls.length || !MKC.inside(P.x, P.z)) return null;
  let best = null, bd = 2.0;
  for (const s of MKC.stalls) { const d = Math.hypot(P.x - (s.x + s.fx * 1.9), P.z - (s.z + s.fz * 1.9)); if (d < bd) { bd = d; best = s; } }
  return best;
}
function mkSeatNear(P) { let best = null, bd = 1.3; for (const s of MKC.seats) { if (s.used) continue; const d = Math.hypot(P.x - s.x, P.z - s.z); if (d < bd) { bd = d; best = s; } } return best; }
function mkPrompt() {
  const W = WALK, P = W.P; if (W.mode !== 'walk' || W.ride || !MKC.meshes) return '';
  if (W.seat) return W.food ? `Eating your <b>${titleCase(W.food.en)}</b>…` : '<b>E</b> stand up';
  if (W.food) { const st = mkSeatNear(P); return st ? `<b>E</b> sit and eat your <b>${titleCase(W.food.en)}</b>` : MKC.inside(P.x, P.z) ? `Find an empty chair to eat your <b>${titleCase(W.food.en)}</b>` : ''; }
  const st = mkStallNear(P); if (!st) return '';
  const pr = MK_PRICE[st.en] || 100, c = cashNow();
  return c >= pr ? `<b>E</b> buy <b>${titleCase(st.en)}</b> · ${fmtINR(pr)}` : `<b>${titleCase(st.en)}</b> · ${fmtINR(pr)}<small>Not enough cash: you have ${fmtINR(c)}</small>`;
}
function mkFoodMesh(kit) {   // a steel plate with the food on it
  const g = new THREE.Group();
  const plate = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.12, 0.02, 18), new THREE.MeshLambertMaterial({ color: '#c8ccd0' })); g.add(plate);
  const col = { tawa: '#d9a441', ice: '#f3e6b0', grill: '#c98d4b', pot: '#c4532a' }[kit] || '#d9a441';
  const food = kit === 'tawa' ? new THREE.CylinderGeometry(0.035, 0.035, 0.24, 10).rotateZ(Math.PI / 2) : kit === 'ice' ? new THREE.CylinderGeometry(0.05, 0.035, 0.09, 12) : new THREE.BoxGeometry(0.15, 0.04, 0.1);
  const fm = new THREE.Mesh(food, new THREE.MeshLambertMaterial({ color: col })); fm.position.y = kit === 'ice' ? 0.055 : 0.03; g.add(fm);
  g.traverse((o) => { o.renderOrder = 12; o.castShadow = true; }); return g;
}
function mkAct() {
  const W = WALK, P = W.P; if (W.mode !== 'walk' || W.ride || !MKC.meshes) return false;
  if (W.seat) { if (!W.food) mkStand(); return true; }
  if (W.food) { const st = mkSeatNear(P); if (!st) return false; mkSit(st); return true; }
  const st = mkStallNear(P); if (!st) return false;
  const pr = MK_PRICE[st.en] || 100;
  if (cashNow() < pr) { toast(`${titleCase(st.en)} is ${fmtINR(pr)}: not enough cash`); return true; }
  addCash(-pr);
  W.food = { en: st.en, kit: st.kit, mesh: mkFoodMesh(st.kit) }; W.holder.add(W.food.mesh); W.food.mesh.position.set(0.42, 1.05, 0);
  toast(`${titleCase(st.en)}! Find an empty chair and sit down to eat`);
  return true;
}
function mkSit(st) {
  const W = WALK, P = W.P, C = W.av; st.used = true;
  W.seat = { st, t: 0, ph: 0 };
  Object.assign(P, { x: st.x, z: st.z, v: 0, vy: 0, y: groundAt(st.x, st.z, 0) }); P.th = st.th;
  W.holder.position.set(P.x, P.y, P.z); W.holder.rotation.set(0, -P.th, 0);
  if (C && C.mixer) {
    const I = CHAR.info[C.model];
    C.root.position.set(MK_SEAT.hip[0] - I.cz * I.S, MK_SEAT.hip[1] - I.hipY * I.S, 0);
    chPlay(C, 'Idle', 0); C.mixer.update(0.4); C.root.updateMatrixWorld(true); C.seated = false;
    seatPose(C, W.holder, -1);
  }
  if (W.food) W.food.mesh.position.set(MK_SEAT.plate[0] + 0.02, 0.765, MK_SEAT.plate[2]);
}
// while you sit and eat, or walk with a plate, the ride / hit / jump buttons are greyed out, their keys do nothing and the
// map won't take you anywhere. Once the plate is empty you are still sitting: riding, going somewhere from the map or
// changing your look then just gets you up first (eatHold)
const eatBusy = () => !!WALK.food;
function eatHold() { const W = WALK; if (W.seat && !W.food) mkStand(); eatUI(); return !!W.food; }
function eatBlock(go) { toast(WALK.seat ? `Pehla jamvanu puru karo 😋 (eating, can't ${go ? 'travel' : 'ride'} now)` : 'Plate haath ma che: pehla khurshi par besi ne khai lo'); }
let EAT_CLS = null;
function eatUI() {
  const W = WALK, c = !W.on ? '' : W.food ? (W.seat ? 'eating' : 'carrying') : W.seat ? 'seated' : '';
  if (c === EAT_CLS) return; EAT_CLS = c;
  for (const k of ['eating', 'carrying', 'seated']) document.body.classList.toggle(k, c === k);
  const off = { eating: ['wkRide', 'wkHit', 'wkJump'], carrying: ['wkRide', 'wkHit'], seated: ['wkHit'] }[c] || [];
  for (const id of ['wkRide', 'wkHit', 'wkJump']) { const b = $(id); if (b) b.setAttribute('aria-disabled', String(off.includes(id))); }
}
function mkLeave() {   // going somewhere else (the map, the menu): get up and leave the plate behind
  const W = WALK; if (W.seat) mkStand();
  if (W.food) { W.holder.remove(W.food.mesh); W.food = null; }
  eatUI();
}
function mkStand() {
  const W = WALK, P = W.P, C = W.av, S = W.seat; if (!S) return;
  S.st.used = false; W.seat = null;
  let ox = S.st.x - S.st.tx, oz = S.st.z - S.st.tz; const l = Math.hypot(ox, oz) || 1; ox /= l; oz /= l;
  P.x = S.st.x + ox * 0.75; P.z = S.st.z + oz * 0.75; P.th = Math.atan2(oz, ox);
  if (C && C.mixer) { C.root.position.set(0, 0, 0); C.seated = false; chPlay(C, 'Idle', 0); }
  if (W.food) W.food.mesh.position.set(0.42, 1.05, 0);
  colPush(P, RIDE_SPEC.walk.r);
}
function stepSeat(dt) {   // seated: three bites, then the plate is empty; moving gets you up
  const W = WALK, S = W.seat, P = W.P, jq = W.jumpQ || keys.has(' '); W.jumpQ = false; keys.delete(' ');
  if (W.food) {
    S.t += dt; const T = 3, t = S.t % T;
    S.ph = t < 0.6 ? t / 0.6 : t < 1.4 ? 1 : t < 2 ? 1 - (t - 1.4) / 0.6 : 0;
    if (S.t >= T * 3) {
      W.holder.remove(W.food.mesh); W.food = null; S.ph = 0;
      toast('Waah! Pet bharaai gayu 😋'); walkUI();
    }
  }
  const [f, s] = moveInput(); if (!W.food && (jq || Math.abs(f) > 0.3 || Math.abs(s) > 0.3)) { mkStand(); eatUI(); }
  P.v = 0;
}
function carryPose() {   // both hands under the plate (or a delivery's parcel) in front of you
  const W = WALK, C = W.av; if (!(W.food || (JOB.cur && JOB.cur.phase === 'go')) || W.seat || W.mode !== 'walk' || !C || !C.mixer) return;
  W.holder.updateMatrixWorld(true);
  armTo(C, W.holder, 'L', toHolder(W.holder, 0.36, 1.03, -0.13), true);
  armTo(C, W.holder, 'R', toHolder(W.holder, 0.36, 1.03, 0.13), true);
}
// ================================================================ Sidi Saiyyed Mosque (Sidi Saiyyed ni Jali), 1572-73
// At Lal Darwaja, in the north-east corner of the old Bhadra citadel, on the island inside the Rustom Cama Marg loop. Placed
// on its survey outline (GOBI): 12.9 m deep by 23.0 m wide, the open front facing east, 1.3 deg north of due east, with the
// forecourt running on east to the gate on the footpath. Yellow Gujarat sandstone, entirely arcuate: the east front is five
// pointed arches between two octagonal minarets that stop at the roof (never finished); inside, eight pillars make fifteen
// bays (five wide, three deep) under a flat roof with fifteen small cupolas. Ten arched windows hold the stone jalis: four in
// the back (qibla) wall, the two either side of the walled-up middle arch carved as the Tree of Life (intertwined trees and a
// palm), the outer two in square geometric tracery; three more on the south side; the three on the north side were left as
// plain stone. In the forecourt: the ablution tank on the left as you come in, a few graves along the north wall and Sidi
// Saiyyed's own grave by it; behind the mosque, the municipal garden behind a wire-mesh fence.
const SIDI = (() => {
  const C = [621.22, 884.65], ux = 0.99973, uz = -0.02325, vx = -uz, vz = ux;   // u: out of the open front (east); v: along it (south)
  const F = (a, b, y = 0) => [C[0] + ux * a + vx * b, y, C[1] + uz * a + vz * b];
  const L = (x, z) => { const dx = x - C[0], dz = z - C[1]; return [dx * ux + dz * uz, dx * vx + dz * vz]; };
  const A0 = -21.5, A1 = 24.9, B0 = -17.7, B1 = 12.0;   // the compound: the garden behind (west) to the gate on the east footpath
  const inside = (x, z) => { const [a, b] = L(x, z); return a > A0 - 0.5 && a < A1 + 0.5 && b > B0 - 0.5 && b < B1 + 0.5; };
  const M = { C, ux, uz, vx, vz, F, L, A0, A1, B0, B1, inside, x: C[0] + 2, z: C[1] - 3, built: false, ppl: null, col: [], decks: [], gate: [], meshes: null };
  CLEAR_AREAS.push({ x: M.x, z: M.z, r: 40, inside });
  PLACES.push({ name: 'Sidi Saiyyed ni Jali', test: (x, z, y) => Math.abs(y || 0) < 3 && inside(x, z) });
  return M;
})();
// the hall's numbers (metres, in the u/v frame): walls 0.9 m thick, the floor on a 0.45 m plinth, the roof at 8.1 m
const SD = { aR: -6.45, aF: 5.05, bS: 9.9, t: 0.9, fl: 0.45, roof: 8.1, ceil: 7.4, par: 8.85, minA: 5.15, minB: 9.95, minR: 1.25 };
SD.pier = 0.95; SD.archW = (2 * (SD.minB - SD.minR) - 4 * SD.pier) / 5;   // five arches and four piers between the minarets
SD.piers = [0, 1, 2, 3].map((k) => -(SD.minB - SD.minR) + SD.archW + SD.pier / 2 + k * (SD.archW + SD.pier));
SD.rows = (() => { const a1 = SD.aF - SD.t, a0 = SD.aR + SD.t, d = (a1 - a0) / 3; return [a1 - d, a1 - 2 * d]; })();   // the two pillar rows
SD.bays = (() => { const i = SD.bS - SD.t, p = SD.piers; return [(-i + p[0]) / 2, (p[0] + p[1]) / 2, 0, (p[2] + p[3]) / 2, (p[3] + i) / 2]; })();
SD.deep = (() => { const a1 = SD.aF - SD.t, a0 = SD.aR + SD.t, d = (a1 - a0) / 3; return [a1 - d / 2, a1 - d * 1.5, a1 - d * 2.5]; })();

// a two-centred (pointed) arch from s0 to s0 + w, springing at hs, its apex `rise` above that: the outline from (s0, yb) up
// the left jamb, over, and down the right jamb to (s0 + w, yb)
function sdArch(s0, w, yb, hs, rise, N = 9) {
  const R = (w * w / 4 + rise * rise) / w, aL = Math.acos(Math.min(1, (R - w / 2) / R)), out = [[s0, yb], [s0, hs]];
  for (let s = 1; s <= N; s++) { const a = Math.PI - aL * s / N; out.push([s0 + R + R * Math.cos(a), hs + R * Math.sin(a)]); }
  for (let s = N - 1; s >= 0; s--) { const a = aL * s / N; out.push([s0 + w - R + R * Math.cos(a), hs + R * Math.sin(a)]); }
  out.push([s0 + w, yb]);
  return out;
}
// a flat face in a wall's plane: P(s, y) -> world point; outline and holes in (s, y); faces the way of n
function sdFace(G, P, outline, holes, n, col) {
  const flat = [], hi = [];
  for (const [s, y] of outline) flat.push(s, y);
  for (const h of holes) { hi.push(flat.length / 2); for (const [s, y] of h) flat.push(s, y); }
  const tri = earcut(flat, hi.length ? hi : null, 2), base = G.p.length / 3;
  for (let k = 0; k < flat.length; k += 2) G.v(...P(flat[k], flat[k + 1]), ...n, null, col);
  for (let t = 0; t < tri.length; t += 3) {
    const A = P(flat[tri[t] * 2], flat[tri[t] * 2 + 1]), B = P(flat[tri[t + 1] * 2], flat[tri[t + 1] * 2 + 1]), Cc = P(flat[tri[t + 2] * 2], flat[tri[t + 2] * 2 + 1]);
    const ex = B[0] - A[0], ey = B[1] - A[1], ez = B[2] - A[2], fx = Cc[0] - A[0], fy = Cc[1] - A[1], fz = Cc[2] - A[2];
    const d = (ey * fz - ez * fy) * n[0] + (ez * fx - ex * fz) * n[1] + (ex * fy - ey * fx) * n[2];
    if (d >= 0) G.i.push(base + tri[t], base + tri[t + 1], base + tri[t + 2]); else G.i.push(base + tri[t], base + tri[t + 2], base + tri[t + 1]);
  }
}
// the sides of an opening through a wall: Pd(s, y, d) with d 0 at one face and `t` at the other; prof runs round the
// opening; the normals point into it (towards its middle, sm/ym)
function sdReveal(G, Pd, prof, t, sm, ym, wn, col, closed) {
  const n = closed ? prof.length : prof.length - 1;
  for (let k = 0; k < n; k++) {
    const [s0, y0] = prof[k], [s1, y1] = prof[(k + 1) % prof.length];
    let ns = y1 - y0, ny = -(s1 - s0); const l = Math.hypot(ns, ny) || 1; ns /= l; ny /= l;
    if (ns * (sm - (s0 + s1) / 2) + ny * (ym - (y0 + y1) / 2) < 0) { ns = -ns; ny = -ny; }
    G.quad(Pd(s0, y0, 0), Pd(s1, y1, 0), Pd(s1, y1, t), Pd(s0, y0, t), [wn[0] * ns, ny, wn[1] * ns], col);
  }
}
// ---- the carving: canvases for the jalis (stone where it is opaque, light where it is cut through)
const SD_STONE = ['#d6b47c', '#8c6c40', '#f0d8a6'];   // the slab, the depth of a cut, the light on an edge
function sdRand(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
function sdArchPath(c, W, H) {   // the pointed arch filling a W x H canvas, springing at the bottom corners
  const R = (W * W / 4 + H * H) / W;
  c.beginPath(); c.moveTo(0, H);
  c.arc(R, H, R, Math.PI, Math.atan2(-H, W / 2 - R) + Math.PI * 2, false);
  c.arc(W - R, H, R, Math.atan2(-H, W / 2 - (W - R)) + Math.PI * 2, Math.PI * 2, false);
  c.closePath();
}
// The Tree of Life, drawn symmetric about the palm like the carving: the left half is grown, the right is its mirror.
// A branch bends more and more towards its tip, so every one ends in a spiral; side shoots leave it alternately
// outwards (curling down and out, the big ram's-horn scrolls along the sides) and inwards (arching over towards the palm).
function sdTreeJali(variant) {
  const W = 1024, H = 760, cv = document.createElement('canvas'); cv.width = W; cv.height = H; const c = cv.getContext('2d');
  const R = sdRand(variant ? 9157 : 4721), strokes = [], leaves = [], cxm = W / 2, base = H - 30;
  const grow = (x, y, a, n, wd, curl, depth, outward) => {
    const pts = [[x, y]];
    for (let i = 0; i < n; i++) {
      const f = i / n;
      a += curl * (0.55 + 5.5 * f * f);
      const st = 14 * (1 - 0.6 * f); x += Math.cos(a) * st; y += Math.sin(a) * st; pts.push([x, y]);
      if (i % 5 === 2 && i > 3 && f < 0.8) leaves.push([x, y, a + (i % 10 < 5 ? 1.2 : -1.2), 11 + wd * 0.35]);
      if (depth > 0 && i >= 5 && f < 0.6 && i % 5 === 0) {
        const out = ((i / 4) % 2 === 1) === outward;   // alternate sides
        const ca = out ? a - 0.75 - R() * 0.25 : a + 0.7 + R() * 0.25;
        grow(x, y, ca, Math.round(n * (0.62 + R() * 0.18)), Math.max(7, wd * 0.66), (out ? -1 : 1) * (0.045 + R() * 0.03), depth - 1, !out);
      }
    }
    strokes.push({ pts, wd });
  };
  // the left half (x < cxm): stems from the foot of the palm
  if (!variant) {
    grow(cxm - 22, base, -Math.PI / 2 - 0.12, 50, 28, -0.012, 2, true);
    grow(cxm - 40, base, -Math.PI / 2 - 0.85, 36, 24, -0.025, 2, true);
    grow(cxm - 30, base - 220, -Math.PI / 2 - 0.35, 32, 17, -0.02, 1, false);
    grow(cxm - 60, base - 330, -Math.PI / 2 - 0.6, 26, 14, -0.03, 1, true);
    grow(cxm - 330, base, -Math.PI / 2 + 0.05, 28, 17, -0.03, 1, true);
  } else {
    // one tree wound round the palm: its stem climbs in an S about the trunk, throwing branches out at each bend
    let x = cxm - 30, y = base, a = -Math.PI / 2 - 0.5; const pts = [[x, y]];
    for (let i = 0; i < 40; i++) {
      a += Math.sin(i * 0.33) * 0.09; x += Math.cos(a) * 12; y += Math.sin(a) * 12; pts.push([x, y]);
      if (i % 8 === 5) grow(x, y, a - 0.9, 30 - (i / 8 | 0) * 3, 19, -0.035, 1, true);
      if (i % 8 === 1 && i > 6) grow(x, y, a + 0.8, 20, 13, 0.045, 1, false);
    }
    strokes.push({ pts, wd: 22 });
    grow(cxm - 280, base, -Math.PI / 2 - 0.15, 24, 16, -0.055, 2, true);
    grow(cxm - 70, base - 380, -Math.PI / 2 - 0.7, 22, 13, -0.035, 1, true);
  }
  const mir = (p) => [W - p[0], p[1]];
  const all = [...strokes, ...strokes.map((s) => ({ pts: s.pts.map(mir), wd: s.wd }))];
  const lv = [...leaves, ...leaves.map(([x, y, a, l]) => [W - x, y, Math.PI - a, l])];
  // the palm in the middle: a ringed trunk, a fan of fronds
  const palmTop = H * (variant ? 0.3 : 0.27);
  all.push({ pts: [[cxm, base], [cxm, palmTop]], wd: 24, palm: true });
  for (let f = 0; f < 13; f++) {
    const a0 = -Math.PI / 2 + (f - 6) * 0.24, l = 170 - Math.abs(f - 6) * 10, pts = [[cxm, palmTop]];
    let x = cxm, y = palmTop, a = a0;
    for (let i = 0; i < 14; i++) { a += (f - 6) * 0.012; x += Math.cos(a) * l / 14; y += Math.sin(a) * l / 14; pts.push([x, y]); }
    all.push({ pts, wd: 9, frond: true });
  }
  c.save(); sdArchPath(c, W, H); c.clip();
  const draw = (col, dx, dy, k) => {
    c.strokeStyle = c.fillStyle = col; c.lineCap = c.lineJoin = 'round';
    for (const s of all) {
      c.lineWidth = s.wd * k; c.beginPath(); c.moveTo(s.pts[0][0] + dx, s.pts[0][1] + dy);
      for (let i = 1; i < s.pts.length; i++) c.lineTo(s.pts[i][0] + dx, s.pts[i][1] + dy);
      c.stroke();
      if (s.frond) for (let i = 2; i < s.pts.length - 1; i++) {
        const [x0, y0] = s.pts[i], [x1, y1] = s.pts[i + 1], a = Math.atan2(y1 - y0, x1 - x0), ll = 30 - i * 1.5;
        for (const sg of [-1, 1]) { c.lineWidth = 5 * k; c.beginPath(); c.moveTo(x0 + dx, y0 + dy); c.lineTo(x0 + dx + Math.cos(a + sg * 0.8) * ll, y0 + dy + Math.sin(a + sg * 0.8) * ll); c.stroke(); }
      }
      if (s.palm) for (let yy = palmTop + 20; yy < base - 10; yy += 26) { c.lineWidth = 30 * k; c.beginPath(); c.moveTo(cxm - 2 + dx, yy + dy); c.lineTo(cxm + 2 + dx, yy + dy); c.stroke(); }
    }
    for (const [x, y, a, l] of lv) { c.beginPath(); c.ellipse(x + dx + Math.cos(a) * l * 0.5, y + dy + Math.sin(a) * l * 0.5, l * 0.6 * k, l * 0.28 * k, a, 0, Math.PI * 2); c.fill(); }
  };
  draw(SD_STONE[1], 4, 5, 1.1); draw(SD_STONE[0], 0, 0, 1); draw(SD_STONE[2], -1.5, -2, 0.3);
  c.fillStyle = SD_STONE[0];
  for (let k = 0; k < 15; k++) { const x = 20 + k * 70; c.beginPath(); c.ellipse(x, base + 6, 30, 15, k % 2 ? 0.4 : -0.4, 0, Math.PI * 2); c.fill(); }
  c.fillRect(0, H - 18, W, 18);
  c.restore();
  c.lineWidth = 34; c.strokeStyle = SD_STONE[0]; sdArchPath(c, W, H); c.stroke();
  c.lineWidth = 6; c.strokeStyle = SD_STONE[1]; c.save(); c.translate(W * 0.024, H * 0.045); c.scale(0.952, 0.955); sdArchPath(c, W, H); c.stroke(); c.restore();
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = textureFiltering; return t;
}
// square tracery: an eight-point star cut in each square of a grid (one square per 0.16 m, repeating)
function sdGridJali() {
  const S = 128, cv = document.createElement('canvas'); cv.width = cv.height = S; const c = cv.getContext('2d');
  c.fillStyle = SD_STONE[0]; c.fillRect(0, 0, S, S);
  c.globalCompositeOperation = 'destination-out'; c.beginPath();
  for (let k = 0; k < 16; k++) { const r = k % 2 ? S * 0.17 : S * 0.38, a = k * Math.PI / 8 + Math.PI / 8; c.lineTo(S / 2 + Math.cos(a) * r, S / 2 + Math.sin(a) * r); }
  c.closePath(); c.fill();
  for (const [x, y] of [[0, 0], [S, 0], [0, S], [S, S]]) { c.beginPath(); c.arc(x, y, S * 0.09, 0, Math.PI * 2); c.fill(); }
  c.globalCompositeOperation = 'source-over'; c.strokeStyle = SD_STONE[1]; c.lineWidth = 3; c.strokeRect(1.5, 1.5, S - 3, S - 3);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = textureFiltering; return t;
}
function sdRailTex(mesh) {   // the compound's iron railing (bars), or the garden's wire mesh
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 128; const c = cv.getContext('2d');
  if (mesh) {
    c.strokeStyle = '#8d9396'; c.lineWidth = 2;
    for (let k = -8; k < 20; k++) { c.beginPath(); c.moveTo(k * 16, 0); c.lineTo(k * 16 + 128, 128); c.stroke(); c.beginPath(); c.moveTo(k * 16, 128); c.lineTo(k * 16 + 128, 0); c.stroke(); }
    c.fillStyle = '#6f7477'; c.fillRect(0, 0, 256, 5); c.fillRect(0, 123, 256, 5); c.fillRect(0, 0, 6, 128);
  } else {
    c.fillStyle = '#22272a';
    for (let k = 0; k < 16; k++) { c.fillRect(k * 16 + 6, 8, 4, 120); c.beginPath(); c.moveTo(k * 16 + 3, 10); c.lineTo(k * 16 + 8, 0); c.lineTo(k * 16 + 13, 10); c.fill(); }
    c.fillRect(0, 22, 256, 6); c.fillRect(0, 112, 256, 6);
  }
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = THREE.RepeatWrapping; t.anisotropy = textureFiltering; return t;
}
// the stone of the mosque: the darwajas' coursed ashlar, its own copy so it can be floodlit after dark
const SD_MAT = hook(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }), {
  vHead: 'varying vec3 vWN;', vBody: 'vWN = normal;', fHead: 'varying vec3 vWN;',
  fColor: `
  vec3 n = normalize(vWN);
  float wall = 1.0 - step(0.7, abs(n.y));
  vec2 t = normalize(vec2(-n.z, n.x) + 1e-5);
  float u = wall > 0.5 ? dot(vWPos.xz, t) : vWPos.x;
  float v = wall > 0.5 ? vWPos.y : vWPos.z;
  float row = floor(v / 0.38);
  float jx = fract(u / 0.78 + 0.5 * mod(row, 2.0)), jy = fract(v / 0.38);
  float px = fwidth(u) + fwidth(v);
  float det = 1.0 - smoothstep(0.05, 0.2, px);
  float joint = (1.0 - smoothstep(0.0, 0.04, min(jx, 1.0 - jx) * 0.78)) + (1.0 - smoothstep(0.0, 0.04, min(jy, 1.0 - jy) * 0.38));
  diffuseColor.rgb *= 1.0 - 0.16 * clamp(joint, 0.0, 1.0) * det;
  diffuseColor.rgb *= 0.9 + 0.13 * h21(vec2(floor(u / 0.78 + 0.5 * mod(row, 2.0)), row));
  diffuseColor.rgb *= 0.82 + 0.24 * fbm(mod(vec2(u * 0.6, v * 0.35), 512.0));
  diffuseColor.rgb *= mix(0.8, 1.0, smoothstep(0.0, 2.0, vWPos.y));`,
  fEmissive: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.82, 0.58) * 0.38 * uNight;',
});
function buildSidi() {
  if (SIDI.built) return; SIDI.built = true;
  const S = SIDI, F = S.F, G = new Geo(false), JG = { tree0: new Geo(false), tree1: new Geo(false), grid: new Geo(false), blank: [] };
  const U = [S.ux, 0, S.uz], V = [S.vx, 0, S.vz], ng = (q) => q.map((x) => -x);
  const stone = C255(214, 181, 124), stoneD = C255(184, 152, 102), inner = C255(170, 142, 98), ceil = C255(128, 106, 76), floor = C255(202, 186, 154);
  const pave = C255(190, 178, 156), lawn = C255(104, 138, 62), grave = C255(226, 222, 210), green = C255(40, 118, 64);
  const { aR, aF, bS, t, fl, roof, ceil: cY, par } = SD;
  // fbox wants a frame (a function with ux/uz/vx/vz)
  const FR = Object.assign((a, b, y) => F(a, b, y), { ux: S.ux, uz: S.uz, vx: S.vx, vz: S.vz });
  const fb = (a0, a1, b0, b1, y0, y1, col, top = true) => fbox(G, FR, a0, a1, b0, b1, y0, y1, col, 0, 0, top);
  // ---- the plinth and the two steps up to the arcade
  fb(aR - 0.3, aF + 0.6, -bS - 0.3, bS + 0.3, 0, fl, stoneD);
  fb(aF + 0.6, aF + 1.05, -(SD.minB - SD.minR) + 0.1, SD.minB - SD.minR - 0.1, 0, fl / 2, stoneD);
  // ---- the east front: five arches springing at 4.5 m between the minarets, the wall up to the roof
  const hs = 4.5, rise = 0.6 * SD.archW, bi = SD.minB - SD.minR;
  {
    const out = [[-bi, fl]], arches = [];
    for (let k = 0; k < 5; k++) { const s0 = -bi + k * (SD.archW + SD.pier); const pr = sdArch(s0, SD.archW, fl, hs, rise); arches.push(pr); out.push(...pr); }
    out.push([bi, fl], [bi, roof], [-bi, roof]);
    const Pf = (a) => (s, y) => F(a, s, y);
    sdFace(G, Pf(aF), out, [], U, stone); sdFace(G, Pf(aF - t), out, [], ng(U), inner);
    for (const pr of arches) sdReveal(G, (s, y, d) => F(aF - d, s, y), pr, t, (pr[0][0] + pr[pr.length - 1][0]) / 2, hs, [S.vx, S.vz], stoneD, false);
    // the band over the arches
    fb(aF - 0.05, aF + 0.12, -bi, bi, 6.55, 6.8, stoneD);
  }
  // ---- the back (qibla) wall: five bays, the jali windows in the four either side of the walled-up middle one
  const win = (s, w, yb, hsw, rw) => sdArch(s - w / 2, w, yb, hsw, rw);
  const wy0 = 2.5, wys = 4.5;
  {
    const holes = [], ws = [];
    for (const b of SD.bays) { if (Math.abs(b) < 0.1) continue; const pr = win(b, 2.6, wy0, wys, 1.95); holes.push(pr); ws.push([b, pr]); }
    const out = [[-bS, fl], [bS, fl], [bS, roof], [-bS, roof]], mh = sdArch(-0.75, 1.5, fl + 0.02, 3.1, 1.0);
    sdFace(G, (s, y) => F(aR, s, y), out, holes, ng(U), stone); sdFace(G, (s, y) => F(aR + t, s, y), out, [...holes, mh.slice(1, -1).concat([[0.75, fl + 0.02], [-0.75, fl + 0.02]])], U, inner);
    for (const [b, pr] of ws) {
      sdReveal(G, (s, y, d) => F(aR + d, s, y), pr, t, b, wys, [S.vx, S.vz], stoneD, true);
      const tree = Math.abs(b) < 5, lun = pr.filter(([, y]) => y >= wys - 1e-6), rect = [[b - 1.3, wy0], [b + 1.3, wy0], [b + 1.3, wys], [b - 1.3, wys]];
      JG.panels = JG.panels || []; JG.panels.push({ a: aR + t / 2, b, lun, rect, kind: tree ? (b < 0 ? 'tree0' : 'tree1') : 'grid', w: 2.6, rise: 1.95 });
    }
    // the middle bay from inside: the mihrab, a pointed niche; outside, its projection on the back wall
    sdFace(G, (s, y) => F(aR + t - 0.42, s, y), mh, [], U, ceil);
    sdReveal(G, (s, y, d) => F(aR + t - d, s, y), mh, 0.42, 0, 2.5, [S.vx, S.vz], inner, false);
    fb(aR - 0.75, aR, -1.5, 1.5, fl, 7.3, stone);
    // pilasters between the bays, outside
    for (const b of [-bS + 0.3, ...SD.piers, bS - 0.3]) fb(aR - 0.14, aR, b - 0.32, b + 0.32, fl, cY, stoneD);
  }
  // ---- the side walls: three bays each; jalis on the south side, plain stone where the north ones were never carved
  for (const sg of [-1, 1]) {
    const bo = sg * bS, holes = [], ws = [];
    for (const a of SD.deep) { const pr = win(a, 2.3, wy0 + 0.2, wys, 1.6); holes.push(pr); ws.push([a, pr]); }
    const out = [[aR, fl], [aF, fl], [aF, roof], [aR, roof]];
    sdFace(G, (s, y) => F(s, bo, y), out, holes, sg > 0 ? V : ng(V), stone); sdFace(G, (s, y) => F(s, bo - sg * t, y), out, holes, sg > 0 ? ng(V) : V, inner);
    for (const [a, pr] of ws) {
      sdReveal(G, (s, y, d) => F(s, bo - sg * d, y), pr, t, a, wys, [S.ux, S.uz], stoneD, true);
      if (sg > 0) {
        const lun = pr.filter(([, y]) => y >= wys - 1e-6), rect = [[a - 1.15, wy0 + 0.2], [a + 1.15, wy0 + 0.2], [a + 1.15, wys], [a - 1.15, wys]];
        JG.panels.push({ side: true, a, b: bo - sg * t / 2, lun, rect, kind: 'grid', w: 2.3, rise: 1.6 });
      } else sdFace(G, (s, y) => F(s, bo - sg * t / 2, y), pr, [], ng(V), stoneD);   // filled with plain stone
    }
  }
  // ---- inside: eight pillars in two rows, arches between them both ways, a ceiling of fifteen shallow domes
  for (const a of SD.rows) for (const b of SD.piers) {
    fb(a - 0.3, a + 0.3, b - 0.3, b + 0.3, fl, 4.1, inner);
    fb(a - 0.42, a + 0.42, b - 0.42, b + 0.42, 4.1, 4.4, stoneD);   // the bracket capital
  }
  const span = (pts, P, tt, n0, wn, colF) => {   // an arcade between pillars, as a wall with arch notches, up to the ceiling
    const out = [[pts[0], 4.4]], ar = [];
    for (let k = 0; k < pts.length - 1; k++) {
      const s0 = pts[k] + (k ? 0.3 : 0), s1 = pts[k + 1] - (k < pts.length - 2 ? 0.3 : 0), w = s1 - s0, pr = sdArch(s0, w, 4.4, 4.4, Math.min(1.4, 0.55 * w)).slice(1, -1);
      out.push(...pr); ar.push([pr, (s0 + s1) / 2]);
    }
    out.push([pts[pts.length - 1], 4.4], [pts[pts.length - 1], cY], [pts[0], cY]);
    sdFace(G, (s, y) => P(s, y, 0), out, [], n0, colF); sdFace(G, (s, y) => P(s, y, tt), out, [], ng(n0), colF);
    for (const [pr, sm] of ar) sdReveal(G, P, pr, tt, sm, 3.0, wn, ceil, false);
  };
  for (const a of SD.rows) span([-bS + t, ...SD.piers, bS - t], (s, y, d) => F(a - 0.25 + d, s, y), 0.5, ng(U), [S.vx, S.vz], inner);
  for (const b of SD.piers) span([aR + t, ...SD.rows.slice().reverse(), aF - t], (s, y, d) => F(s, b - 0.25 + d, y), 0.5, ng(V), [S.ux, S.uz], inner);
  // the ceiling, and the cupolas in it (seen from below) and on the roof (seen from outside)
  {
    const holes = [];
    for (const a of SD.deep) for (const b of SD.bays) { const p = F(a, b, 0); holes.push(Array.from({ length: 12 }, (_, k) => S.L(p[0] + 1.25 * Math.cos(k * Math.PI / 6), p[2] + 1.25 * Math.sin(k * Math.PI / 6)))); }
    sdFace(G, (a, b) => F(a, b, cY), [[aR + t, -bS + t], [aF - t, -bS + t], [aF - t, bS - t], [aR + t, bS - t]], holes, [0, -1, 0], ceil);
  }
  G.quad(F(aR, -bS, roof), F(aF, -bS, roof), F(aF, bS, roof), F(aR, bS, roof), [0, 1, 0], stoneD);
  for (const a of SD.deep) for (const b of SD.bays) {
    const p = F(a, b, 0);
    lathe(G, p[0], p[2], [[1.25, cY - 0.01], [1.1, cY + 0.25], [0.7, cY + 0.42], [0.0, cY + 0.5]], 12, ceil, 0);
    lathe(G, p[0], p[2], [[1.05, roof], [1.05, roof + 0.14], [0.9, roof + 0.36], [0.5, roof + 0.52], [0.0, roof + 0.58]], 10, stone, 0);
  }
  // the floor of the hall
  G.quad(F(aR + t, -bS + t, fl + 0.005), F(aF - t, -bS + t, fl + 0.005), F(aF - t, bS - t, fl + 0.005), F(aR + t, bS - t, fl + 0.005), [0, 1, 0], floor);
  // ---- the eave (chajja) round the top, and the parapet
  fb(aR - 0.5, aF + 0.5, -bS - 0.5, bS + 0.5, roof - 0.62, roof - 0.48, stoneD);
  // a plain parapet with a coping (no merlons: the roofline is straight)
  for (const [a0, a1, b0, b1] of [[aR, aF, -bS, -bS + 0.3], [aR, aF, bS - 0.3, bS], [aR, aR + 0.3, -bS, bS], [aF - 0.3, aF, -bS, bS]]) { fb(a0, a1, b0, b1, roof, par - 0.1, stone); fb(a0 - 0.06, a1 + 0.06, b0 - 0.06, b1 + 0.06, par - 0.1, par, stoneD); }
  // ---- the minarets: octagonal, banded, ending flat just above the roof (they were never carried up)
  for (const sg of [-1, 1]) {
    const p = F(SD.minA, sg * SD.minB, 0), R0 = SD.minR;
    lathe(G, p[0], p[2], [[R0 + 0.25, 0], [R0 + 0.25, 1.0], [R0, 1.15], [R0, 2.2], [R0 + 0.16, 2.3], [R0 + 0.16, 2.55], [R0, 2.65], [R0, 4.4], [R0 + 0.18, 4.5], [R0 + 0.18, 4.8], [R0, 4.9],
      [R0, 7.25], [R0 + 0.2, 7.35], [R0 + 0.2, 7.65], [R0, 7.75], [R0, 9.25], [R0 + 0.22, 9.35], [R0 + 0.22, 9.55], [0, 9.55]], 8, stone, 0);
  }
  // ---- the compound: lawn, the paved forecourt, the wall with its railing, the gate, the tank, the graves
  const { A0, A1, B0, B1 } = S;
  G.quad(F(A0, B0, 0.02), F(A1, B0, 0.02), F(A1, B1, 0.02), F(A0, B1, 0.02), [0, 1, 0], lawn);
  const FC = [[627.8, 866.9], [646.1, 867.2], [645.8, 886.0], [638.4, 885.9], [638.2, 896.6], [627.3, 896.4]].map(([x, z]) => S.L(x, z));   // the forecourt (survey outline)
  FC[0][1] = FC[1][1] = B0 + 0.35; FC[1][0] = FC[2][0] = A1 - 0.35; FC[4][1] = FC[5][1] = B1 - 0.35; FC[0][0] = FC[5][0] = aF + 0.5;
  sdFace(G, (a, b) => F(a, b, 0.05), FC.map(([a, b]) => [a, b]), [], [0, 1, 0], pave);
  // the walks round the sides of the mosque to the strip behind it
  G.quad(F(aR - 2.6, B0 + 0.35, 0.04), F(aF + 0.5, B0 + 0.35, 0.04), F(aF + 0.5, -bS - 0.3, 0.04), F(aR - 2.6, -bS - 0.3, 0.04), [0, 1, 0], pave);
  G.quad(F(aR - 2.6, bS + 0.3, 0.04), F(aF + 0.5, bS + 0.3, 0.04), F(aF + 0.5, B1 - 0.35, 0.04), F(aR - 2.6, B1 - 0.35, 0.04), [0, 1, 0], pave);
  G.quad(F(aR - 2.6, -bS - 0.3, 0.04), F(aR - 0.3, -bS - 0.3, 0.04), F(aR - 0.3, bS + 0.3, 0.04), F(aR - 2.6, bS + 0.3, 0.04), [0, 1, 0], pave);
  const gate = [-9.6, -5.9];   // the gate's opening in the east wall (b), level with the north half of the forecourt
  S.gate = [F(A1, (gate[0] + gate[1]) / 2, 0), gate];
  const wallRun = (P0, P1, rails) => {   // a stone base 0.6 m high, piers every few metres, the railing on top
    const dx = P1[0] - P0[0], db = P1[1] - P0[1], l = Math.hypot(dx, db), ta = dx / l, tb = db / l;
    const a0 = Math.min(P0[0], P1[0]), a1 = Math.max(P0[0], P1[0]), b0 = Math.min(P0[1], P1[1]), b1 = Math.max(P0[1], P1[1]);
    fb(a0 - 0.18 * Math.abs(tb), a1 + 0.18 * Math.abs(tb), b0 - 0.18 * Math.abs(ta), b1 + 0.18 * Math.abs(ta), 0, 0.6, stoneD);
    const n = Math.max(1, Math.round(l / 3.2));
    for (let k = 0; k <= n; k++) { const a = P0[0] + dx * k / n, b = P0[1] + db * k / n; fb(a - 0.25, a + 0.25, b - 0.25, b + 0.25, 0, 1.9, stone); fb(a - 0.3, a + 0.3, b - 0.3, b + 0.3, 1.9, 2.02, stoneD); }
    rails.push([P0, P1]);
    const A = F(P0[0], P0[1], 0), B = F(P1[0], P1[1], 0); S.col.push([A[0], A[2], B[0], B[2], 0, 1.95]);
  };
  const rails = [], mesh = [];
  wallRun([A0, B0], [A1, B0], rails); wallRun([A0, B1], [A1, B1], rails); wallRun([A0, B0], [A0, B1], rails);
  wallRun([A1, B0], [A1, gate[0]], rails); wallRun([A1, gate[1]], [A1, B1], rails);
  for (const b of gate) { fb(A1 - 0.4, A1 + 0.4, b - 0.4, b + 0.4, 0, 2.7, stone); fb(A1 - 0.48, A1 + 0.48, b - 0.48, b + 0.48, 2.7, 2.86, stoneD); lathe(G, ...[F(A1, b, 0)].map((p) => [p[0], p[2]])[0], [[0.34, 2.86], [0.3, 3.1], [0.0, 3.3]], 8, stone, 0); }
  // the wire-mesh fence round the garden behind the mosque
  const fa = aR - 2.6; mesh.push([[fa, B0], [fa, -bS - 0.3]], [[fa, bS + 0.3], [fa, B1]], [[fa, -bS - 0.3], [fa, bS + 0.3]]);
  for (const [P0, P1] of mesh) { const A = F(P0[0], P0[1], 0), B = F(P1[0], P1[1], 0); S.col.push([A[0], A[2], B[0], B[2], 0, 2.2]); }
  // the ablution tank on the left as you come in (south side of the forecourt), a rim to sit on, water in it
  const tk = { a: 11.2, b: 6.3, ha: 1.9, hb: 1.4 };
  for (const [a0, a1, b0, b1] of [[tk.a - tk.ha, tk.a + tk.ha, tk.b - tk.hb, tk.b - tk.hb + 0.3], [tk.a - tk.ha, tk.a + tk.ha, tk.b + tk.hb - 0.3, tk.b + tk.hb], [tk.a - tk.ha, tk.a - tk.ha + 0.3, tk.b - tk.hb, tk.b + tk.hb], [tk.a + tk.ha - 0.3, tk.a + tk.ha, tk.b - tk.hb, tk.b + tk.hb]]) fb(a0, a1, b0, b1, 0, 0.55, stone);
  S.col.push(...[[tk.a - tk.ha, tk.b - tk.hb, tk.a + tk.ha, tk.b - tk.hb], [tk.a + tk.ha, tk.b - tk.hb, tk.a + tk.ha, tk.b + tk.hb], [tk.a + tk.ha, tk.b + tk.hb, tk.a - tk.ha, tk.b + tk.hb], [tk.a - tk.ha, tk.b + tk.hb, tk.a - tk.ha, tk.b - tk.hb]]
    .map(([a0, b0, a1, b1]) => { const A = F(a0, b0, 0), B = F(a1, b1, 0); return [A[0], A[2], B[0], B[2], 0, 0.55]; }));
  // graves along the north wall of the forecourt (lying north-south), and Sidi Saiyyed's by the wall behind the mosque, under a green cloth
  const graves = [[9.6, B0 + 2.4], [12.4, B0 + 2.4], [15.2, B0 + 2.4], [18.0, B0 + 2.6]];
  for (const [a, b] of graves) { fb(a - 0.45, a + 0.45, b - 1.0, b + 1.0, 0, 0.32, grave); fb(a - 0.28, a + 0.28, b - 0.85, b + 0.85, 0.32, 0.5, grave); }
  { const a = 0.6, b = B0 + 2.6; fb(a - 1.0, a + 1.0, b - 1.6, b + 1.6, 0, 0.3, stoneD); fb(a - 0.5, a + 0.5, b - 1.15, b + 1.15, 0.3, 0.72, green); fb(a - 0.52, a + 0.52, b - 1.17, b + 1.17, 0.6, 0.66, C255(214, 170, 60)); graves.push([a, b, 1]); }
  for (const [a, b, big] of graves) { const p = F(a, b, 0); PROP_COL.box.push([p[0], p[2], S.vx, S.vz, big ? 1.6 : 1.0, big ? 1.0 : 0.45, 0.6]); }
  const mesh0 = G.mesh(SD_MAT); mesh0.castShadow = true; mesh0.receiveShadow = true;
  // ---- the water in the tank
  const wat = new THREE.Mesh(new THREE.PlaneGeometry(tk.ha * 2 - 0.6, tk.hb * 2 - 0.6).rotateX(-Math.PI / 2), new THREE.MeshLambertMaterial({ color: '#4e7d78', transparent: true, opacity: 0.85 }));
  { const p = F(tk.a, tk.b, 0.34); wat.position.set(p[0], 0.34, p[2]); wat.rotation.y = -Math.atan2(S.uz, S.ux); wat.renderOrder = 11; }
  // ---- the jali panels: one mesh per carving, the slab's outline in the window, mapped to its canvas
  const texs = { tree0: sdTreeJali(0), tree1: sdTreeJali(1), grid: sdGridJali() };
  const jmat = (k) => { const m = new THREE.MeshLambertMaterial({ map: texs[k], alphaTest: 0.45, side: THREE.DoubleSide, emissive: '#ffcf8a', emissiveMap: texs[k], emissiveIntensity: 0 }); m.userData.glow = 0.3; NIGHT_GLOW.push(m); return m; };
  const jbuf = { tree0: [], tree1: [], grid: [] };
  const panel = (list, P, poly, uvOf) => {   // a flat polygon P(s, y) with uvs from uvOf(s, y)
    const flat = poly.flat(), tri = earcut(flat, null, 2);
    for (const k of tri) { const [s, y] = poly[k]; list.push([...P(s, y), ...uvOf(s, y)]); }
  };
  for (const p of JG.panels) {
    const P = p.side ? (s, y) => F(s, p.b, y) : (s, y) => F(p.a, s, y), c0 = p.side ? p.a : p.b, w = p.w;
    const ys = p.rect[2][1];
    const g0 = (s, y) => [(s - c0) / 0.16, (y - p.rect[0][1]) / 0.16];   // the square tracery: one star every 0.16 m
    if (p.kind === 'grid') panel(jbuf.grid, P, [[c0 - w / 2, p.rect[0][1]], [c0 + w / 2, p.rect[0][1]], ...p.lun.slice().reverse()], g0);
    else { panel(jbuf.grid, P, p.rect, g0); panel(jbuf[p.kind], P, p.lun, (s, y) => [(s - (c0 - w / 2)) / w, (y - ys) / p.rise]); }
  }
  const jm = [];
  for (const k of Object.keys(jbuf)) {
    const L2 = jbuf[k]; if (!L2.length) continue;
    const g = new THREE.BufferGeometry(), pos = new Float32Array(L2.length * 3), uv = new Float32Array(L2.length * 2);
    L2.forEach((q, i) => { pos.set(q.slice(0, 3), i * 3); uv.set(q.slice(3, 5), i * 2); });
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); g.computeVertexNormals(); g.computeBoundingSphere();
    const m = new THREE.Mesh(g, jmat(k)); m.castShadow = true; m.renderOrder = 10; jm.push(m);
    m.customDepthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: texs[k], alphaTest: 0.45, side: THREE.DoubleSide });
  }
  // ---- railings and the wire mesh: textured panels
  const rt = sdRailTex(false), mt = sdRailTex(true);
  const fence = (runs, tex, y0, y1, rep) => {
    const pos = [], uv = [], idx = [];
    for (const [P0, P1] of runs) {
      const A = F(P0[0], P0[1], 0), B = F(P1[0], P1[1], 0), l = Math.hypot(B[0] - A[0], B[2] - A[2]), k = pos.length / 3;
      pos.push(A[0], y0, A[2], B[0], y0, B[2], B[0], y1, B[2], A[0], y1, A[2]); uv.push(0, 0, l / rep, 0, l / rep, 1, 0, 1); idx.push(k, k + 1, k + 2, k, k + 2, k + 3);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals(); g.computeBoundingSphere();
    const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ map: tex, alphaTest: 0.4, side: THREE.DoubleSide })); m.renderOrder = 10; m.castShadow = true; return m;
  };
  const rails3 = fence(rails, rt, 0.6, 1.75, 1.6), mesh3 = fence(mesh, mt, 0.0, 2.2, 2.4);
  // ---- trees in the garden behind, and either side of the forecourt (the island's own trees inside the wall are cleared)
  const TP = [[-19, -14], [-15.5, -8], [-19.5, -2], [-15, 3.5], [-19, 9], [-12.5, -15.5], [-12.8, 9.4], [-3, -14.6], [21, 6.5], [20.5, 10]];
  const tim = new THREE.InstancedMesh(treeGeo, treeMat, TP.length); tim.castShadow = true; tim.receiveShadow = true; tim.renderOrder = 10;
  TP.forEach(([a, b], i) => {
    const p = F(a, b, 0), s = 1.6 + 0.7 * hash1(i * 7.7 + 1);
    _p.set(p[0], 0, p[2]); _e.set(0, hash1(i * 3.1) * 6.28, 0); _q.setFromEuler(_e); _s.set(s, s * (0.9 + 0.2 * hash1(i * 5)), s); _m.compose(_p, _q, _s); tim.setMatrixAt(i, _m);
    const cc = TREE_COLS[i % 3 === 2 ? 4 : i % 2]; tim.setColorAt(i, cc);
    PROP_COL.circ.push([p[0], p[2], 0.3 * s + 0.04, 3.4 * s]);
  });
  tim.computeBoundingSphere();
  // ---- the board by the gate
  const sign = new THREE.Group();
  document.fonts.load('800 60px "Noto Sans Gujarati"').catch(() => {}).then(() => {
    const cv = document.createElement('canvas'); cv.width = 640; cv.height = 400; const c = cv.getContext('2d');
    c.fillStyle = '#1f4f8f'; c.fillRect(0, 0, 640, 400); c.strokeStyle = '#f4f4f4'; c.lineWidth = 10; c.strokeRect(14, 14, 612, 372);
    c.fillStyle = '#ffffff'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.font = '800 60px "Noto Sans Gujarati", sans-serif'; c.fillText('સીદી સૈયદની જાળી', 320, 104, 600);
    c.font = '700 54px "Barlow Condensed", Arial, sans-serif'; c.fillText('SIDI SAIYYED MOSQUE', 320, 196, 600);
    c.font = '600 30px "Barlow Condensed", Arial, sans-serif'; c.fillText('BUILT 1572–73  ·  MONUMENT OF NATIONAL IMPORTANCE', 320, 270, 600);
    c.fillText('PLEASE REMOVE FOOTWEAR BEFORE ENTERING', 320, 326, 600);
    const tx = new THREE.CanvasTexture(cv); tx.colorSpace = THREE.SRGBColorSpace; tx.anisotropy = textureFiltering;
    const p = F(A1 + 1.3, gate[0] - 2.2, 0), b = new THREE.Mesh(new THREE.PlaneGeometry(1.9, 1.19), new THREE.MeshLambertMaterial({ map: tx, side: THREE.DoubleSide }));
    b.position.set(p[0], 1.85, p[2]); b.rotation.y = Math.atan2(S.ux, S.uz); sign.add(b);
    for (const sg of [-1, 1]) {
      const q = F(A1 + 1.3, gate[0] - 2.2 + sg * 0.9, 0), pole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 2.45, 6), new THREE.MeshLambertMaterial({ color: '#3d4448' }));
      pole.position.set(q[0], 1.22, q[2]); sign.add(pole); PROP_COL.circ.push([q[0], q[2], 0.08, 2.45]);
    }
    sign.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.renderOrder = 10; } });
  });
  // ---- where you can walk: the plinth (0.45 m up, a step from the forecourt) as strips, the walls of the hall
  for (let b = -bS + 0.6; b <= bS - 0.6 + 1e-6; b += 0.9) { const A = F(aR - 0.3 + 0.9, b, 0), B = F(aF + 0.6 - 0.9, b, 0); S.decks.push([A[0], A[2], B[0], B[2], fl, 0.5]); }
  const seg = (a0, b0, a1, b1, y0, y1) => { const A = F(a0, b0, 0), B = F(a1, b1, 0); S.col.push([A[0], A[2], B[0], B[2], y0, y1]); };
  seg(aR, -bS, aR, bS, 0, par); seg(aR, -bS, aF, -bS, 0, par); seg(aR, bS, aF, bS, 0, par);       // outside: back and sides
  seg(aR + t, -bS + t, aR + t, bS - t, 0, par); seg(aR + t, -bS + t, aF - t, -bS + t, 0, par); seg(aR + t, bS - t, aF - t, bS - t, 0, par);   // inside
  seg(aR - 0.75, -1.5, aR - 0.75, 1.5, 0, 7.3);
  for (const b of SD.piers) { seg(aF - t, b - SD.pier / 2, aF, b - SD.pier / 2, 0, par); seg(aF - t, b + SD.pier / 2, aF, b + SD.pier / 2, 0, par); seg(aF, b - SD.pier / 2, aF, b + SD.pier / 2, 0, par); }
  for (const sg of [-1, 1]) { const p = F(SD.minA, sg * SD.minB, 0); PROP_COL.circ.push([p[0], p[2], SD.minR + 0.15, 9.6]); }
  for (const a of SD.rows) for (const b of SD.piers) { const p = F(a, b, 0); PROP_COL.circ.push([p[0], p[2], 0.42, 7.4]); }
  const grp = new THREE.Group(); grp.add(mesh0, wat, ...jm, rails3, mesh3, tim, sign); group.ground.add(grp);
  S.meshes = grp; WCOL.stale = true; dirty = true;
}
// ---- people at the mosque: visitors in the forecourt looking up at the arches, a few inside at the jalis, someone at the
// tank, a couple behind the mosque looking at the Tree of Life from outside. Made as you come near, dropped once you leave
const SD_PPL = [[9.5, -4.5, Math.PI, 0.2], [12.5, -1.0, Math.PI + 0.25, 0.7], [8.5, 2.5, Math.PI - 0.3, 0.45], [-3.6, -3.7, Math.PI, 0.9], [-3.9, 3.4, Math.PI, 0.33],
  [-2.8, 4.4, Math.PI - 0.5, 0.61], [11.2, 4.3, Math.PI / 2, 0.15], [-7.9, -3.6, 0, 0.77], [-7.7, 3.9, 0.15, 0.52], [19.5, -11.5, Math.PI + 0.6, 0.06]];
function stepSidi(dt) {
  const S = SIDI; if (!S.meshes) return;
  const P = WALK.P, d = Math.hypot(P.x - S.x, P.z - S.z);
  if (!S.ppl && d < 150 && CHAR.state === 2) S.ppl = { list: [], q: SD_PPL.slice(0, LITE ? 5 : SD_PPL.length) };
  if (S.ppl && d > 230) { for (const e of S.ppl.list) { chDispose(e.C); e.H.removeFromParent(); } S.ppl = null; return; }
  if (!S.ppl) return;
  const L2 = S.ppl;
  if (L2.q.length) {
    const [a, b, th, h] = L2.q.shift(), C = mkPerson(h, h > 0.55);
    if (C) {
      const H = new THREE.Group(); H.add(C.root); scene.add(H);
      const p = S.F(a, b, 0), y = a > SD.aR && a < SD.aF + 0.6 && Math.abs(b) < SD.bS ? SD.fl : 0.05;
      const dx = S.ux * Math.cos(th) + S.vx * Math.sin(th), dz = S.uz * Math.cos(th) + S.vz * Math.sin(th);
      H.position.set(p[0], y, p[2]); H.rotation.y = Math.atan2(-dz, dx);   // (as the cooks at Manek Chowk: rotation atan2(-fz, fx) faces (fx, fz))
      chPlay(C, 'Idle', 0); C.mixer.update(0.3 + h * 2);
      L2.list.push({ C, H });
    }
  }
  for (const e of L2.list) {
    const dd = Math.hypot(e.H.position.x - P.x, e.H.position.z - P.z), seen = dd < (LITE ? 90 : 150);
    if (e.H.visible !== seen) e.H.visible = seen;
    if (!seen) continue;
    const lod = e.C.lod === 1 ? (dd < 18 ? 0 : 1) : dd > 22 ? 1 : 0; if (lod !== e.C.lod) { e.C.lod = lod; chVis(e.C); }
    if (dd < 45) e.C.mixer.update(dt);
  }
}

// ================================================================ Kankaria Lake (Hauz-e-Qutub, 1451) and its lakefront
// The lake's 34-sided edge is fitted to the city's own shore line (OSM), about 595 m across, centred at (2681.5, 3195). Its
// historic stone steps go down to the water all round, under the railing of the lakefront walk; outside the walk the Atal
// Express toy train runs its loop, with its station by the south gate. In the middle, Nagina Wadi: the island garden (a
// 105 m rounded square) with paths to the corners and sides from the musical fountain, reached by the straight tree-lined
// causeway from the south bank and the short stone bridge at its end, from Gate 3 on Lala Lajpat Rai Marg. On the football
// ground by the west bank (Gate 2) the tethered balloon goes up and down. All of it from the survey's outlines.
const KNK = (() => {
  const C = [2681.5, 3195.0];
  const OUT = [[2709.3, 2895.3], [2763.3, 2907.5], [2814.8, 2927.4], [2861.1, 2957.2], [2901.6, 2994.4], [2934.7, 3038.2], [2957.7, 3088.0], [2973.2, 3140.5], [2976.9, 3195.0],
    [2971.5, 3249.2], [2957.1, 3301.7], [2933.9, 3351.3], [2902.4, 3396.4], [2862.7, 3435.0], [2815.2, 3463.5], [2763.4, 3483.0], [2709.1, 3493.3], [2653.9, 3493.0], [2600.0, 3481.5],
    [2548.7, 3461.7], [2502.5, 3432.0], [2461.1, 3396.0], [2429.0, 3351.3], [2405.7, 3301.8], [2390.6, 3249.4], [2386.2, 3195.0], [2391.1, 3140.7], [2406.8, 3088.6], [2431.4, 3040.1],
    [2463.1, 2995.9], [2503.0, 2958.7], [2549.1, 2929.1], [2599.7, 2907.6], [2654.0, 2898.1]];   // clockwise on the map (x east, z south)
  const ISL = { x0: 2631.0, x1: 2736.0, z0: 3141.5, z1: 3245.0, r: 9 };   // Nagina Wadi
  const CW = { x0: 2667.3, x1: 2698.0, z0: 3245.0, z1: 3455.0 };          // the causeway
  const BR = { x0: 2675.5, x1: 2684.0, z0: 3455.0, z1: 3493.5 };          // the bridge onto it from the south bank
  const off = (P, d) => P.map((p, i) => {   // the outline moved d metres outwards (mitred corners)
    const a = P[(i + P.length - 1) % P.length], b = P[(i + 1) % P.length];
    const n1 = [-(p[1] - a[1]), p[0] - a[0]], n2 = [-(b[1] - p[1]), b[0] - p[0]], l1 = Math.hypot(...n1), l2 = Math.hypot(...n2);
    const m = [n1[0] / l1 + n2[0] / l2, n1[1] / l1 + n2[1] / l2], ml = Math.hypot(...m), cs = (m[0] * n1[0] / l1 + m[1] * n1[1] / l1) / ml;
    return [p[0] - m[0] / ml * d / cs, p[1] - m[1] / ml * d / cs];   // (clockwise: the left normal points in)
  });
  const pip = (P, x, z) => { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const [xi, zi] = P[i], [xj, zj] = P[j]; if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) c = !c; } return c; };
  const RING = off(OUT, 17);
  const onIsland = (x, z) => (x > ISL.x0 && x < ISL.x1 && z > ISL.z0 && z < ISL.z1) || (x > CW.x0 && x < CW.x1 && z >= CW.z0 && z < CW.z1) || (x > BR.x0 && x < BR.x1 && z >= BR.z1 - 40 && z < BR.z1 + 1);
  const inside = (x, z) => Math.abs(x - C[0]) < 330 && Math.abs(z - C[1]) < 330 && pip(RING, x, z);
  const M = { C, OUT, ISL, CW, BR, off, pip, RING, onIsland, inside, x: C[0], z: C[1], built: false, col: [], decks: [], meshes: null, train: null, balloon: null, fountain: null, ppl: new Map(), pplT: 0 };
  CLEAR_AREAS.push({ x: C[0], z: C[1], r: 330, inside });
  PLACES.push({ name: 'Nagina Wadi', test: (x, z, y) => Math.abs(y || 0) < 3 && onIsland(x, z) });
  PLACES.push({ name: 'Kankaria Lakefront', test: (x, z, y) => Math.abs(y || 0) < 3 && Math.hypot(x - C[0], z - C[1]) < 470 && !pip(OUT, x, z) });
  return M;
})();
const KN_Y = { water: -1.3, step: 0.2, tread: 0.42, n: 8 };   // the steps: eight of 20 cm down to the water
function knPaveTex() {   // the lakefront's pavers: pale grey and salmon blocks in a herringbone-ish running bond
  const S = 256, cv = document.createElement('canvas'); cv.width = cv.height = S; const g = cv.getContext('2d');
  let sd = 9871; const r = () => ((sd = (sd * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  g.fillStyle = '#a79d90'; g.fillRect(0, 0, S, S);
  for (let row = 0; row < 16; row++) for (let c = -1; c < 9; c++) {
    const x = c * 32 + (row % 2) * 16, y = row * 16, red = (row + c) % 3 === 0, v = (r() - 0.5) * 14;
    g.fillStyle = red ? `rgb(${206 + v},${150 + v * 0.6},${128 + v * 0.5})` : `rgb(${214 + v},${209 + v},${198 + v})`;
    g.fillRect(x + 1, y + 1, 30, 14);
  }
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = textureFiltering; return t;
}
function knRailTex() {   // the lakefront's steel railing: posts, three rails
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 128; const c = cv.getContext('2d');
  c.fillStyle = '#b9bec2';
  for (const y of [6, 52, 96]) c.fillRect(0, y, 256, 7);
  for (const x of [0, 128]) c.fillRect(x + 2, 0, 9, 128);
  for (let x = 16; x < 256; x += 16) if (x % 128) c.fillRect(x, 58, 3, 38);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = THREE.RepeatWrapping; t.anisotropy = textureFiltering; return t;
}
function knFaceUp(g) {   // flat double-sided ground: turn every triangle face-up, or three.js shades its underside (dark)
  const P = g.attributes.position.array, I = g.index ? g.index.array : null, n = I ? I.length : P.length / 3;
  const v = (t) => (I ? I[t] : t) * 3, swap = (A, k, i, j) => { for (let q = 0; q < k; q++) { const w = A[i * k + q]; A[i * k + q] = A[j * k + q]; A[j * k + q] = w; } };
  for (let t = 0; t < n; t += 3) {
    const a = v(t), b = v(t + 1), c = v(t + 2);
    const ux = P[b] - P[a], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vz = P[c + 2] - P[a + 2];
    if (uz * vx - ux * vz >= 0) continue;
    if (I) { const k = I[t + 1]; I[t + 1] = I[t + 2]; I[t + 2] = k; }
    else for (const at of Object.values(g.attributes)) swap(at.array, at.itemSize, t + 1, t + 2);
  }
  if (I) g.index.needsUpdate = true; else for (const at of Object.values(g.attributes)) at.needsUpdate = true;
}
function knBalloonTex() {   // the envelope: coloured gores, a white band with the ride's name (twice, each sized to fit its half)
  const cv = document.createElement('canvas'); cv.width = 1024; cv.height = 512; const c = cv.getContext('2d'), t = new THREE.CanvasTexture(cv);
  const fit = (txt, wt, px, max) => { let f = px; do { c.font = `${wt} ${f}px "Barlow Condensed", Arial, sans-serif`; f -= 2; } while (c.measureText(txt).width > max && f > 16); };
  const draw = () => {
    const G = ['#d7262e', '#f2f2f2', '#1f5fae', '#f2f2f2', '#f4b41a', '#f2f2f2', '#2a9d5b', '#f2f2f2'];
    for (let k = 0; k < 16; k++) { c.fillStyle = G[k % G.length]; c.fillRect(k * 64, 0, 64, 512); }
    c.fillStyle = '#ffffff'; c.fillRect(0, 196, 1024, 120);
    c.fillStyle = '#1b2f5e'; c.textAlign = 'center'; c.textBaseline = 'middle';
    for (const cx of [0, 512, 1024]) {   // the one at the seam is drawn in two halves that meet round the back
      fit('KANKARIA', 800, 76, 280); c.fillText('KANKARIA', cx, 240, 280);
      fit('BALLOON SAFARI', 700, 40, 280); c.fillText('BALLOON SAFARI', cx, 291, 280);
    }
    t.needsUpdate = true;
  };
  draw(); if (document.fonts && document.fonts.load) document.fonts.load('800 76px "Barlow Condensed"').then(draw).catch(() => {});
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = textureFiltering; return t;
}
function knSign(lines, w, h, bg, fg) {   // a board: [text, font, y] lines on a coloured ground
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const c = cv.getContext('2d');
  c.fillStyle = bg; c.fillRect(0, 0, w, h); c.fillStyle = fg; c.textAlign = 'center'; c.textBaseline = 'middle';
  for (const [t, f, y] of lines) { c.font = f; c.fillText(t, w / 2, y, w - 24); }
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = textureFiltering; return t;
}
function buildKankaria() {
  const K = KNK; if (K.built) return; K.built = true;
  const { OUT, ISL, CW, BR, off } = K, G = new Geo(false), N = OUT.length;
  const stone = C255(198, 168, 120), stoneD = C255(160, 132, 92), cope = C255(214, 196, 164), grey = C255(150, 146, 140), lawn = C255(92, 132, 56), ballast = C255(128, 120, 110);
  const pav = knPaveTex(), grp = new THREE.Group(), out = [];
  const add = (o) => { o.traverse((m) => { if (m.isMesh) { m.renderOrder = 10; m.receiveShadow = true; } }); grp.add(o); out.push(o); return o; };
  // ---- the steps down to the water, all round: each a riser and a tread, set in from the edge
  for (let k = 0; k <= KN_Y.n; k++) {
    const A = off(OUT, -k * KN_Y.tread), B = off(OUT, -(k + 1) * KN_Y.tread), y = -k * KN_Y.step, y2 = y - KN_Y.step;
    for (let i = 0; i < N; i++) {
      const j = (i + 1) % N, a = A[i], b = A[j], c = B[j], d = B[i];
      const ex = b[0] - a[0], ez = b[1] - a[1], l = Math.hypot(ex, ez), n = [-ez / l, 0, ex / l];   // the riser faces into the lake
      if (k > 0) G.quad([a[0], y + KN_Y.step, a[1]], [b[0], y + KN_Y.step, b[1]], [b[0], y, b[1]], [a[0], y, a[1]], n, stoneD);   // riser
      if (k < KN_Y.n) G.quad([a[0], y, a[1]], [b[0], y, b[1]], [c[0], y, c[1]], [d[0], y, d[1]], [0, 1, 0], stone);              // tread
    }
  }
  // the coping along the top and the promenade outside it (8 m of pavers)
  {
    const A = OUT, B = off(OUT, 0.6), P8 = off(OUT, 8.0), pos = [], uv = [], idx = [];
    for (let i = 0; i < N; i++) { const j = (i + 1) % N; G.quad([A[i][0], 0.06, A[i][1]], [A[j][0], 0.06, A[j][1]], [B[j][0], 0.06, B[j][1]], [B[i][0], 0.06, B[i][1]], [0, 1, 0], cope); }
    for (let i = 0; i < N; i++) {
      const j = (i + 1) % N, q = [B[i], B[j], P8[j], P8[i]], k = pos.length / 3;
      for (const p of q) { pos.push(p[0], 0.045, p[1]); uv.push(p[0] / 2.2, p[1] / 2.2); }
      idx.push(k, k + 2, k + 1, k, k + 3, k + 2);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); knFaceUp(g); g.computeVertexNormals();
    for (let q = 0; q < g.attributes.normal.count; q++) g.attributes.normal.setXYZ(q, 0, 1, 0);
    g.computeBoundingSphere(); add(new THREE.Mesh(g, new THREE.MeshLambertMaterial({ map: pav, side: THREE.DoubleSide })));
  }
  // ---- Nagina Wadi and the causeway: a stone embankment wall down to the water, the coping and railing on top
  const rr = ISL.r, isl = [];
  const arc = (cx, cz, a0, a1) => { for (let s = 0; s <= 6; s++) { const a = a0 + (a1 - a0) * s / 6; isl.push([cx + rr * Math.cos(a), cz + rr * Math.sin(a)]); } };
  // the T outline, clockwise on the map: round the island from its north-west corner, down the causeway's east side, back up its west side
  arc(ISL.x0 + rr, ISL.z0 + rr, Math.PI, Math.PI * 1.5); arc(ISL.x1 - rr, ISL.z0 + rr, -Math.PI / 2, 0); arc(ISL.x1 - rr, ISL.z1 - rr, 0, Math.PI / 2);
  isl.push([CW.x1, ISL.z1], [CW.x1, CW.z1], [CW.x0, CW.z1], [CW.x0, ISL.z1]);
  arc(ISL.x0 + rr, ISL.z1 - rr, Math.PI / 2, Math.PI);
  K.isl = isl;
  for (let i = 0; i < isl.length; i++) {
    const a = isl[i], b = isl[(i + 1) % isl.length], ex = b[0] - a[0], ez = b[1] - a[1], l = Math.hypot(ex, ez); if (l < 0.01) continue;
    const n = [ez / l, 0, -ex / l];   // outwards (towards the water)
    G.quad([a[0], 0.0, a[1]], [b[0], 0.0, b[1]], [b[0], KN_Y.water - 0.4, b[1]], [a[0], KN_Y.water - 0.4, a[1]], n, stoneD);
  }
  // the water: inside the foot of the steps, round the island
  {
    const ow = off(OUT, -(KN_Y.n - 1) * KN_Y.tread), flat = [...ow.flat()], hole = flat.length / 2;   // up to the riser the water level crosses
    flat.push(...isl.flat());
    const tri = earcut(flat, [hole], 2), pos = [];
    for (let k = 0; k < flat.length; k += 2) pos.push(flat[k], KN_Y.water, flat[k + 1]);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(tri); knFaceUp(g); g.computeVertexNormals();
    for (let q = 0; q < g.attributes.normal.count; q++) g.attributes.normal.setXYZ(q, 0, 1, 0);
    g.computeBoundingSphere(); const w = new THREE.Mesh(g, RWATER); w.renderOrder = 9; grp.add(w); out.push(w);
  }
  // ---- the island: a walk round inside its edge, a round plaza with the fountain, eight paths out from it (the star the
  // island makes from above), lawn between
  const ic = [(ISL.x0 + ISL.x1) / 2, (ISL.z0 + ISL.z1) / 2];
  {
    const pos = [], uv = [], idx = [];
    const quadP = (p) => { const k = pos.length / 3; for (const q of p) { pos.push(q[0], 0.05, q[1]); uv.push(q[0] / 2.2, q[1] / 2.2); } idx.push(k, k + 2, k + 1, k, k + 3, k + 2); };
    const ring = (r0, r1, n0) => { for (let s = 0; s < n0; s++) { const a = s / n0 * Math.PI * 2, b = (s + 1) / n0 * Math.PI * 2; quadP([[ic[0] + r0 * Math.cos(a), ic[1] + r0 * Math.sin(a)], [ic[0] + r0 * Math.cos(b), ic[1] + r0 * Math.sin(b)], [ic[0] + r1 * Math.cos(b), ic[1] + r1 * Math.sin(b)], [ic[0] + r1 * Math.cos(a), ic[1] + r1 * Math.sin(a)]]); } };
    ring(11.2, 19, 40);
    for (let k = 0; k < 8; k++) {   // the paths: to the four sides and the four corners
      const a = k * Math.PI / 4 + Math.PI / 2, ux = Math.cos(a), uz = Math.sin(a), vx = -uz, vz = ux, w = k % 2 ? 2.0 : 2.6;
      const L = k % 2 ? 62 : 48, p0 = [ic[0] + ux * 18.5, ic[1] + uz * 18.5], p1 = [ic[0] + ux * L, ic[1] + uz * L];
      quadP([[p0[0] - vx * w, p0[1] - vz * w], [p1[0] - vx * w, p1[1] - vz * w], [p1[0] + vx * w, p1[1] + vz * w], [p0[0] + vx * w, p0[1] + vz * w]]);
    }
    const iw = [[ISL.x0 + 1, ISL.z0 + 1], [ISL.x1 - 1, ISL.z0 + 1], [ISL.x1 - 1, ISL.z1 - 1], [ISL.x0 + 1, ISL.z1 - 1]], ow = [[ISL.x0 + 4.5, ISL.z0 + 4.5], [ISL.x1 - 4.5, ISL.z0 + 4.5], [ISL.x1 - 4.5, ISL.z1 - 4.5], [ISL.x0 + 4.5, ISL.z1 - 4.5]];
    for (let k = 0; k < 4; k++) quadP([iw[k], iw[(k + 1) % 4], ow[(k + 1) % 4], ow[k]]);
    quadP([[ic[0] - 4.5, ISL.z1 - 4.5], [ic[0] + 4.5, ISL.z1 - 4.5], [ic[0] + 4.5, BR.z1], [ic[0] - 4.5, BR.z1]]);   // down the causeway to the bridge
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); knFaceUp(g); g.computeVertexNormals();
    for (let q = 0; q < g.attributes.normal.count; q++) g.attributes.normal.setXYZ(q, 0, 1, 0);
    g.computeBoundingSphere(); add(new THREE.Mesh(g, new THREE.MeshLambertMaterial({ map: pav, side: THREE.DoubleSide })));
    // lawn on the island and along the causeway (the parkland under it is the same green, this is a little brighter and lit)
    G.quad([ISL.x0 + 0.6, 0.025, ISL.z0 + 0.6], [ISL.x1 - 0.6, 0.025, ISL.z0 + 0.6], [ISL.x1 - 0.6, 0.025, ISL.z1 - 0.6], [ISL.x0 + 0.6, 0.025, ISL.z1 - 0.6], [0, 1, 0], lawn);
    G.quad([CW.x0 + 0.6, 0.025, CW.z0], [CW.x1 - 0.6, 0.025, CW.z0], [CW.x1 - 0.6, 0.025, CW.z1 - 0.4], [CW.x0 + 0.6, 0.025, CW.z1 - 0.4], [0, 1, 0], lawn);
  }
  // the fountain: a round pool with a stone rim, jets in a ring and one in the middle (they dance; lit in colours after dark)
  {
    lathe(G, ic[0], ic[1], [[11.2, 0], [11.2, 0.55], [10.6, 0.55], [10.6, 0.3]], 40, stone, 0);
    const wat = new THREE.Mesh(new THREE.CircleGeometry(10.6, 40).rotateX(-Math.PI / 2), RWATER); wat.position.set(ic[0], 0.32, ic[1]); add(wat);
    const n = 37, jg = new THREE.CylinderGeometry(0.07, 0.2, 1, 8, 1, true); jg.translate(0, 0.5, 0);
    const jm = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.72, depthWrite: false });
    const im = new THREE.InstancedMesh(jg, jm, n); im.renderOrder = 12; im.frustumCulled = false; im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let k = 0; k < n; k++) im.setColorAt(k, new THREE.Color('#e8f6ff'));
    grp.add(im); out.push(im);
    const bm = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.0, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
    const bg2 = new THREE.CylinderGeometry(0.12, 0.6, 1, 6, 1, true); bg2.translate(0, 0.5, 0);
    const beams = new THREE.InstancedMesh(bg2, bm, 8); beams.renderOrder = 13; beams.frustumCulled = false; beams.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let k = 0; k < 8; k++) beams.setColorAt(k, new THREE.Color().setHSL(k / 8, 1, 0.55));
    grp.add(beams); out.push(beams);
    K.fountain = { im, n, x: ic[0], z: ic[1], t: 0, beams, bm };
    for (let s = 0; s < 40; s++) { const a = s / 40 * Math.PI * 2, b = (s + 1) / 40 * Math.PI * 2; K.col.push([ic[0] + 11.2 * Math.cos(a), ic[1] + 11.2 * Math.sin(a), ic[0] + 11.2 * Math.cos(b), ic[1] + 11.2 * Math.sin(b), 0, 0.55]); }
  }
  // ---- the bridge from the south bank: five stone arches, a parapet each side
  {
    const w2 = (BR.x1 - BR.x0) / 2, cx = (BR.x0 + BR.x1) / 2, L = BR.z1 - BR.z0, nA = 5, span = L / nA;
    G.quad([BR.x0, 0.06, BR.z0], [BR.x1, 0.06, BR.z0], [BR.x1, 0.06, BR.z1], [BR.x0, 0.06, BR.z1], [0, 1, 0], cope);
    for (const sg of [-1, 1]) {
      const x = cx + sg * w2, prof = [[BR.z0, KN_Y.water - 0.3]];
      for (let k = 0; k < nA; k++) { const z0 = BR.z0 + k * span + 0.7, z1 = BR.z0 + (k + 1) * span - 0.7; prof.push(...sdArch(z0, z1 - z0, KN_Y.water - 0.3, KN_Y.water + 0.2, 0.75).map(([s, y]) => [s, y])); }
      prof.push([BR.z1, KN_Y.water - 0.3], [BR.z1, 0.95], [BR.z0, 0.95]);
      sdFace(G, (s, y) => [x, y, s], prof, [], [sg, 0, 0], stone);
      if (sg > 0) for (let k = 0; k < nA; k++) { const z0 = BR.z0 + k * span + 0.7, z1 = BR.z0 + (k + 1) * span - 0.7; sdReveal(G, (s, y, d) => [x - d, y, s], sdArch(z0, z1 - z0, KN_Y.water - 0.3, KN_Y.water + 0.2, 0.75), w2 * 2, (z0 + z1) / 2, KN_Y.water - 2, [0, 1], stoneD, false); }
      G.quad([x, 0.95, BR.z0], [x, 0.95, BR.z1], [x - sg * 0.4, 0.95, BR.z1], [x - sg * 0.4, 0.95, BR.z0], [0, 1, 0], cope);
      G.quad([x - sg * 0.4, 0.06, BR.z0], [x - sg * 0.4, 0.06, BR.z1], [x - sg * 0.4, 0.95, BR.z1], [x - sg * 0.4, 0.95, BR.z0], [-sg, 0, 0], stone);
      K.col.push([x - sg * 0.2, BR.z0, x - sg * 0.2, BR.z1, 0, 0.95]);
    }
  }
  // ---- railings: along the lake's edge, round the island and the causeway
  {
    const rt = knRailTex(), pos = [], uv = [], idx = [];
    const run = (a, b, y0, y1) => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]), k = pos.length / 3; pos.push(a[0], y0, a[1], b[0], y0, b[1], b[0], y1, b[1], a[0], y1, a[1]); uv.push(0, 0, l / 3, 0, l / 3, 1, 0, 1); idx.push(k, k + 1, k + 2, k, k + 2, k + 3); K.col.push([a[0], a[1], b[0], b[1], 0, y1]); };
    const ow = off(OUT, 0.25);
    for (let i = 0; i < N; i++) {
      const a = ow[i], b = ow[(i + 1) % N];
      if (Math.max(a[1], b[1]) > BR.z1 - 2 && Math.min(a[0], b[0]) < BR.x1 + 1 && Math.max(a[0], b[0]) > BR.x0 - 1) {   // open where the bridge lands
        const zb = (x) => a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]);
        if (a[0] < b[0]) { run(a, [BR.x0 - 0.3, zb(BR.x0 - 0.3)], 0.06, 1.05); run([BR.x1 + 0.3, zb(BR.x1 + 0.3)], b, 0.06, 1.05); }
        else { run(a, [BR.x1 + 0.3, zb(BR.x1 + 0.3)], 0.06, 1.05); run([BR.x0 - 0.3, zb(BR.x0 - 0.3)], b, 0.06, 1.05); }
        continue;
      }
      run(a, b, 0.06, 1.05);
    }
    const ii = off(isl, -0.35);   // just inside the edge, on the land
    for (let i = 0; i < ii.length; i++) {
      const a = ii[i], b = ii[(i + 1) % ii.length];
      if (Math.abs(a[1] - CW.z1 + 0.35) < 0.5 && Math.abs(b[1] - CW.z1 + 0.35) < 0.5) {   // the causeway's end: open onto the bridge
        const lo = Math.min(a[0], b[0]), hi = Math.max(a[0], b[0]);
        run([lo, a[1]], [BR.x0, a[1]], 0.06, 1.05); run([BR.x1, a[1]], [hi, a[1]], 0.06, 1.05); continue;
      }
      run(a, b, 0.06, 1.05);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals(); g.computeBoundingSphere();
    const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ map: rt, alphaTest: 0.4, side: THREE.DoubleSide })); m.castShadow = true; add(m);
  }
  // ---- lamps along the walk, the island and the causeway; benches on the walk facing the lake; trees
  const lamps = [], benches = [], trees = [];
  {
    const P75 = off(OUT, 7.4), P11 = off(OUT, 11);
    for (let i = 0; i < N; i++) {
      const a = P75[i], b = P75[(i + 1) % N], m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], ex = b[0] - a[0], ez = b[1] - a[1], l = Math.hypot(ex, ez);
      lamps.push(a, m);
      for (const t of [0.25, 0.75]) { const p = [a[0] + ex * t, a[1] + ez * t]; if (Math.hypot(p[0] - (BR.x0 + BR.x1) / 2, p[1] - BR.z1) < 12) continue; benches.push([p[0], p[1], ez / l, -ex / l]); }   // facing the lake
      const q = P11[i]; trees.push([q[0], q[1], 1.9 + hash1(i * 3.3) * 0.6]);
    }
    for (let x = ISL.x0 + 3; x <= ISL.x1 - 3; x += 13) for (const z of [ISL.z0 + 2.8, ISL.z1 - 2.8]) if (Math.abs(x - ic[0]) > 6) lamps.push([x, z]);
    for (let z = ISL.z0 + 16; z <= ISL.z1 - 16; z += 13) for (const x of [ISL.x0 + 2.8, ISL.x1 - 2.8]) lamps.push([x, z]);
    for (let z = CW.z0 + 8; z < CW.z1; z += 20) for (const x of [ic[0] - 5.4, ic[0] + 5.4]) lamps.push([x, z]);
    for (let z = CW.z0 + 6; z < CW.z1 - 2; z += 9) for (const dx of [-9.6, 9.6]) trees.push([ic[0] + dx, z, 1.7 + hash1(z * 1.3 + dx) * 0.4]);
    for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) for (const [a, b] of [[40, 30], [30, 40], [42, 42]]) trees.push([ic[0] + sx * a, ic[1] + sz * b, 1.8 + hash1(a * 7 + b + sx * 3) * 0.5]);
    for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4 + Math.PI / 8, p = [ic[0] + Math.cos(a) * 22.5, ic[1] + Math.sin(a) * 22.5]; benches.push([p[0], p[1], -Math.cos(a), -Math.sin(a)]); }
  }
  // a lamp: a black post with a curled arm and two lanterns (lit after dark)
  {
    const post = new THREE.CylinderGeometry(0.07, 0.11, 4.6, 8); post.translate(0, 2.3, 0);
    const arm = new THREE.BoxGeometry(1.3, 0.06, 0.06); arm.translate(0, 4.35, 0);
    const base = new THREE.CylinderGeometry(0.2, 0.24, 0.5, 8); base.translate(0, 0.25, 0);
    const pg = mergeGeometries([post, arm, base].map((g) => g.toNonIndexed()));
    const lg = mergeGeometries([-0.62, 0.62].map((x) => { const g = new THREE.SphereGeometry(0.2, 10, 8); g.translate(x, 4.12, 0); return g.toNonIndexed(); }));
    const pm = new THREE.InstancedMesh(pg, new THREE.MeshLambertMaterial({ color: '#2b2d30' }), lamps.length);
    const gm = new THREE.MeshLambertMaterial({ color: '#fff4dc', emissive: '#ffd27a', emissiveIntensity: 0 }); gm.userData.glow = 1.6; NIGHT_GLOW.push(gm);
    const lm = new THREE.InstancedMesh(lg, gm, lamps.length), m4 = new THREE.Matrix4(), q = new THREE.Quaternion();
    lamps.forEach(([x, z], i) => { q.setFromAxisAngle(_vy, Math.atan2(x - KNK.C[0], z - KNK.C[1])); m4.compose(new THREE.Vector3(x, 0, z), q, new THREE.Vector3(1, 1, 1)); pm.setMatrixAt(i, m4); lm.setMatrixAt(i, m4); PROP_COL.circ.push([x, z, 0.2, 4.6]); });
    pm.castShadow = true; pm.computeBoundingSphere(); lm.computeBoundingSphere(); add(pm); add(lm);
  }
  // benches: a slatted seat and back on two cast legs
  {
    const parts = [], bx = (w, h, d, x, y, z) => { const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); parts.push(g.toNonIndexed()); };
    bx(1.8, 0.06, 0.45, 0, 0.45, 0); bx(1.8, 0.4, 0.05, 0, 0.72, -0.22); for (const x of [-0.75, 0.75]) bx(0.08, 0.45, 0.45, x, 0.225, 0);
    const bg = mergeGeometries(parts), im = new THREE.InstancedMesh(bg, new THREE.MeshLambertMaterial({ color: '#7a5a3a' }), benches.length), m4 = new THREE.Matrix4(), q = new THREE.Quaternion();
    benches.forEach(([x, z, fx, fz], i) => { q.setFromAxisAngle(_vy, Math.atan2(fx, fz)); m4.compose(new THREE.Vector3(x, 0, z), q, new THREE.Vector3(1, 1, 1)); im.setMatrixAt(i, m4); PROP_COL.box.push([x, z, fz, -fx, 0.92, 0.3, 0.95]); });
    im.castShadow = true; im.computeBoundingSphere(); add(im);
  }
  {
    const im = new THREE.InstancedMesh(treeGeo, treeMat, trees.length);
    trees.forEach(([x, z, s], i) => { _p.set(x, 0, z); _e.set(0, hash1(i * 4.1) * 6.28, 0); _q.setFromEuler(_e); _s.set(s, s * (0.9 + 0.2 * hash1(i * 7)), s); _m.compose(_p, _q, _s); im.setMatrixAt(i, _m); im.setColorAt(i, TREE_COLS[i % 5 === 3 ? 4 : i % 2]); PROP_COL.circ.push([x, z, 0.3 * s + 0.04, 3.4 * s]); });
    im.castShadow = true; im.receiveShadow = true; im.computeBoundingSphere(); add(im);
  }
  // ---- the toy train's track: outside the walk, a loop of 2 ft gauge on a gravel bed; the station by Gate 3
  const TRK = off(OUT, 13.5), tx = [], tz = [], ts = [0];
  for (let i = 0; i <= N; i++) { const p = TRK[i % N]; tx.push(p[0]); tz.push(p[1]); if (i) ts.push(ts[i - 1] + Math.hypot(tx[i] - tx[i - 1], tz[i] - tz[i - 1])); }
  const TL = ts[N], tAt = (s) => { s = wmod(s, TL); let i = 1; while (i < N && ts[i] < s) i++; const f = (s - ts[i - 1]) / (ts[i] - ts[i - 1]); return [tx[i - 1] + (tx[i] - tx[i - 1]) * f, tz[i - 1] + (tz[i] - tz[i - 1]) * f]; };
  {
    const sl = [], pos = [], idx = [];
    for (let i = 0; i < N; i++) {
      const a = [tx[i], tz[i]], b = [tx[i + 1], tz[i + 1]], ex = b[0] - a[0], ez = b[1] - a[1], l = Math.hypot(ex, ez), vx = -ez / l, vz = ex / l;
      const k = pos.length / 3; for (const [p, w] of [[a, -0.85], [b, -0.85], [b, 0.85], [a, 0.85]]) pos.push(p[0] + vx * w, 0.03, p[1] + vz * w); idx.push(k, k + 2, k + 1, k, k + 3, k + 2);
      for (const g of [-0.305, 0.305]) beam(G, [a[0] + vx * g, 0.16, a[1] + vz * g], [b[0] + vx * g, 0.16, b[1] + vz * g], 0.07, 0.1, grey, 0);
      for (let s = 0.3; s < l; s += 0.6) sl.push([a[0] + ex / l * s, a[1] + ez / l * s, Math.atan2(ex, ez)]);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); knFaceUp(g); g.computeVertexNormals();
    for (let q = 0; q < g.attributes.normal.count; q++) g.attributes.normal.setXYZ(q, 0, 1, 0);
    g.computeBoundingSphere(); add(new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: '#8a8278' })));
    const sg = new THREE.BoxGeometry(1.1, 0.1, 0.2), im = new THREE.InstancedMesh(sg, new THREE.MeshLambertMaterial({ color: '#5a4636' }), sl.length);
    sl.forEach(([x, z, a], i) => { _p.set(x, 0.08, z); _e.set(0, a + Math.PI / 2, 0); _q.setFromEuler(_e); _s.set(1, 1, 1); _m.compose(_p, _q, _s); im.setMatrixAt(i, _m); });
    im.computeBoundingSphere(); add(im);
  }
  // the station: where the track passes nearest the south avenue's west side
  let sSt = 0, bd = 1e9; for (let s = 0; s < TL; s += 2) { const p = tAt(s), d = Math.hypot(p[0] - 2630, p[1] - 3510); if (d < bd) { bd = d; sSt = s; } }
  {
    const p0 = tAt(sSt - 14), p1 = tAt(sSt + 14), ux = (p1[0] - p0[0]) / 28, uz = (p1[1] - p0[1]) / 28, vx = -uz, vz = ux;
    const sd = (Math.hypot(p0[0] + vx - KNK.C[0], p0[1] + vz - KNK.C[1]) > Math.hypot(p0[0] - KNK.C[0], p0[1] - KNK.C[1])) ? 1 : -1;   // the side away from the lake
    const cx = (p0[0] + p1[0]) / 2 + vx * sd * 2.6, cz = (p0[1] + p1[1]) / 2 + vz * sd * 2.6;
    cbox(G, cx, cz, ux, uz, 14, 1.5, 0, 0.3, cope);
    for (let k = -2; k <= 2; k++) cbox(G, cx + ux * k * 6 + vx * sd * 1.1, cz + uz * k * 6 + vz * sd * 1.1, ux, uz, 0.09, 0.09, 0.3, 3.3, C255(60, 64, 70));
    cbox(G, cx + vx * sd * 0.4, cz + vz * sd * 0.4, ux, uz, 14.5, 2.3, 3.3, 3.45, C255(196, 60, 46));
    K.decks.push([cx - ux * 12.6, cz - uz * 12.6, cx + ux * 12.6, cz + uz * 12.6, 0.3, 1.1]);   // the platform: 30 cm, a step up
    const tex = knSign([['અટલ એક્સપ્રેસ', '800 54px "Noto Sans Gujarati", sans-serif', 52], ['ATAL EXPRESS · KANKARIA', '700 44px "Barlow Condensed", Arial, sans-serif', 122]], 640, 160, '#c43c2e', '#ffffff');
    for (const f of [0, Math.PI]) { const b = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 1.05), new THREE.MeshLambertMaterial({ map: tex, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.15 })); b.position.set(cx + vx * (f ? -0.02 : 0.02), 3.95, cz + vz * (f ? -0.02 : 0.02)); b.rotation.y = Math.atan2(vx, vz) + f; add(b); }
  }
  // ---- the Atal Express: a little steam engine and five open coaches
  {
    const cars = [], mk = (kind, col) => {
      const g = new THREE.Group(), body = (w, h, d, x, y, z, c) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshLambertMaterial({ color: c })); m.position.set(x, y, z); m.castShadow = true; g.add(m); return m; };
      if (kind === 'loco') {
        body(3.9, 0.35, 1.25, 0, 0.55, 0, '#222');                                    // frame
        const boil = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 2.3, 14).rotateZ(Math.PI / 2), new THREE.MeshLambertMaterial({ color: '#1f6f3c' })); boil.position.set(0.55, 1.2, 0); boil.castShadow = true; g.add(boil);
        const ch = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.22, 0.7, 10), new THREE.MeshLambertMaterial({ color: '#111' })); ch.position.set(1.35, 1.95, 0); g.add(ch);
        body(1.3, 1.5, 1.35, -1.15, 1.45, 0, '#c4302b'); body(1.45, 0.1, 1.5, -1.15, 2.25, 0, '#111');   // cab and its roof
        body(0.12, 0.6, 1.3, 1.95, 0.85, 0, '#c4302b');                                // buffer beam
        for (const sx of [-1.2, 0, 1.2]) for (const sz of [-0.62, 0.62]) { const w = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.1, 12).rotateX(Math.PI / 2), new THREE.MeshLambertMaterial({ color: '#b8932f' })); w.position.set(sx, 0.34, sz); g.add(w); }
        cars.push({ g, len: 4.1, w: 1.4 });
      } else {
        body(4.2, 0.3, 1.45, 0, 0.55, 0, '#333'); body(4.2, 0.5, 1.45, 0, 0.95, 0, col);   // floor and the low sides
        for (const x of [-1.9, -0.65, 0.65, 1.9]) for (const z of [-0.66, 0.66]) body(0.07, 1.2, 0.07, x, 1.8, z, '#e9e2d0');
        body(4.4, 0.08, 1.6, 0, 2.43, 0, '#f2efe6'); body(3.9, 0.4, 0.9, 0, 1.3, 0, '#8a5a3a');   // roof, the bench down the middle
        for (const sx of [-1.4, 1.4]) for (const sz of [-0.62, 0.62]) { const w = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.1, 10).rotateX(Math.PI / 2), new THREE.MeshLambertMaterial({ color: '#222' })); w.position.set(sx, 0.25, sz); g.add(w); }
        cars.push({ g, len: 4.4, w: 1.5 });
      }
    };
    mk('loco'); for (const c of ['#2c6fbd', '#e0b32a', '#2c9a57', '#d9572b', '#7b4fb3']) mk('coach', c);
    for (const c of cars) { c.g.traverse((m) => { if (m.isMesh) m.renderOrder = 10; }); grp.add(c.g); }
    K.train = { cars, s: sSt + 40, v: 0, vmax: 4.2, at: tAt, TL, sSt, dwell: 12, touch: 0 };
  }
  // ---- the balloon on the football ground (Gate 2): a fenced pad, the winch house, the tethered balloon
  {
    const bx = 2240, bz = 3122;
    lathe(G, bx, bz, [[13.5, 0], [13.5, 0.15], [0, 0.15]], 32, cope, 0);
    for (let s = 0; s < 32; s++) { if (s === 8 || s === 9) continue; const a = s / 32 * Math.PI * 2, b = (s + 1) / 32 * Math.PI * 2; K.col.push([bx + 13.5 * Math.cos(a), bz + 13.5 * Math.sin(a), bx + 13.5 * Math.cos(b), bz + 13.5 * Math.sin(b), 0, 1.2]);
      beam(G, [bx + 13.5 * Math.cos(a), 1.1, bz + 13.5 * Math.sin(a)], [bx + 13.5 * Math.cos(b), 1.1, bz + 13.5 * Math.sin(b)], 0.06, 0.06, grey, 0); cbox(G, bx + 13.5 * Math.cos(a), bz + 13.5 * Math.sin(a), 1, 0, 0.05, 0.05, 0, 1.15, grey); }
    cbox(G, bx - 17, bz, 1, 0, 2.2, 2.2, 0, 2.8, C255(222, 216, 204)); cbox(G, bx - 17, bz, 1, 0, 2.5, 2.5, 2.8, 3.0, C255(196, 60, 46));
    K.col.push([bx - 19.2, bz - 2.2, bx - 14.8, bz - 2.2, 0, 3], [bx - 14.8, bz - 2.2, bx - 14.8, bz + 2.2, 0, 3], [bx - 14.8, bz + 2.2, bx - 19.2, bz + 2.2, 0, 3], [bx - 19.2, bz + 2.2, bx - 19.2, bz - 2.2, 0, 3]);
    const bg = new THREE.Group(), env = new THREE.Mesh(new THREE.SphereGeometry(10.5, 32, 20), new THREE.MeshLambertMaterial({ map: knBalloonTex(), emissive: '#ffe2b0', emissiveIntensity: 0 }));
    env.material.userData.glow = 0.25; NIGHT_GLOW.push(env.material); env.position.y = 13.5; env.castShadow = true; bg.add(env);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(2.6, 0.35, 8, 28).rotateX(Math.PI / 2), new THREE.MeshLambertMaterial({ color: '#f4b41a' })); ring.position.y = 1.0; ring.castShadow = true; bg.add(ring);
    const floor = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 2.6, 0.2, 28), new THREE.MeshLambertMaterial({ color: '#555' })); floor.position.y = 0.1; bg.add(floor);
    for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4, l = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 2.6, 4), new THREE.MeshLambertMaterial({ color: '#444' })); l.position.set(Math.cos(a) * 2.6, 2.4, Math.sin(a) * 2.6); bg.add(l); }
    bg.position.set(bx, 0.2, bz); bg.traverse((m) => { if (m.isMesh) m.renderOrder = 10; }); grp.add(bg);
    const cab = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 1, 5), new THREE.MeshLambertMaterial({ color: '#333' })); cab.renderOrder = 10; grp.add(cab);
    K.balloon = { g: bg, cab, x: bx, z: bz, t: 40 };
    const tex = knSign([['બલૂન સફારી', '800 54px "Noto Sans Gujarati", sans-serif', 54], ['BALLOON SAFARI · GATE 2', '700 44px "Barlow Condensed", Arial, sans-serif', 122]], 640, 160, '#1f5fae', '#ffffff');
    const b = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 0.9), new THREE.MeshLambertMaterial({ map: tex, side: THREE.DoubleSide })); b.position.set(bx - 14.65, 2.1, bz); b.rotation.y = Math.PI / 2; add(b);
  }
  // ---- Gate 3 on Lala Lajpat Rai Marg, and the avenue from it to the lake
  {
    const gx = (BR.x0 + BR.x1) / 2, gz = 3642, half = 7.5;
    for (const sg of [-1, 1]) {
      cbox(G, gx + sg * half, gz, 1, 0, 1.2, 1.2, 0, 8.2, stone); cbox(G, gx + sg * half, gz, 1, 0, 1.45, 1.45, 8.2, 8.6, stoneD);
      for (const y of [1.0, 4.2]) cbox(G, gx + sg * half, gz, 1, 0, 1.32, 1.32, y, y + 0.3, stoneD);
      cbox(G, gx + sg * (half + 4.5), gz + 1, 1, 0, 1.8, 1.6, 0, 2.7, C255(226, 220, 206)); cbox(G, gx + sg * (half + 4.5), gz + 1, 1, 0, 2.1, 1.9, 2.7, 2.95, C255(196, 60, 46));   // ticket windows
      K.col.push(...[[-1.2, -1.2, 1.2, -1.2], [1.2, -1.2, 1.2, 1.2], [1.2, 1.2, -1.2, 1.2], [-1.2, 1.2, -1.2, -1.2]].map(([a, b, c, d]) => [gx + sg * half + a, gz + b, gx + sg * half + c, gz + d, 0, 8.6]));
      PROP_COL.box.push([gx + sg * (half + 4.5), gz + 1, 1, 0, 1.8, 1.6, 2.95]);
    }
    cbox(G, gx, gz, 1, 0, half + 1.2, 0.9, 6.4, 8.2, stoneD);
    const tex = knSign([['કાંકરિયા લેકફ્રન્ટ', '800 92px "Noto Sans Gujarati", sans-serif', 88], ['KANKARIA LAKEFRONT  ·  GATE 3', '700 62px "Barlow Condensed", Arial, sans-serif', 196]], 1280, 256, '#7a2e22', '#ffe9c2');
    for (const f of [0, Math.PI]) { const b = new THREE.Mesh(new THREE.PlaneGeometry(14.2, 1.65), new THREE.MeshLambertMaterial({ map: tex, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.2 })); b.position.set(gx, 7.3, gz + (f ? -0.92 : 0.92)); b.rotation.y = f; add(b); }
    // the avenue: pavers from the gate to the walk
    const z0 = off(OUT, 8)[16][1], pos = [], uv = [];
    for (const [x, z] of [[gx - 6, z0], [gx + 6, z0], [gx + 6, gz], [gx - 6, z0], [gx + 6, gz], [gx - 6, gz]]) { pos.push(x, 0.045, z); uv.push(x / 2.2, z / 2.2); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); knFaceUp(g); g.computeVertexNormals();
    for (let q = 0; q < g.attributes.normal.count; q++) g.attributes.normal.setXYZ(q, 0, 1, 0);
    g.computeBoundingSphere(); add(new THREE.Mesh(g, new THREE.MeshLambertMaterial({ map: pav, side: THREE.DoubleSide })));
    K.gate = [gx, gz];
  }
  const m0 = G.mesh(SD_MAT); m0.castShadow = true; m0.receiveShadow = true; add(m0);
  group.ground.add(grp); K.meshes = grp; WCOL.stale = true; dirty = true;
}
// ---- the moving parts: the fountain's jets, the train round its loop (it waits at the station and stops for you), the
// balloon going up and down; people at the railing, on the causeway, round the fountain
const KN_PPL = (() => {
  const out = [], P = KNK.off(KNK.OUT, 1.6);
  for (let i = 0; i < KNK.OUT.length; i += 2) { const a = P[i], b = P[(i + 1) % P.length], m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; out.push([m[0], m[1], Math.atan2(KNK.C[1] - m[1], KNK.C[0] - m[0]), hash1(i * 1.7)]); }
  const ic = [(KNK.ISL.x0 + KNK.ISL.x1) / 2, (KNK.ISL.z0 + KNK.ISL.z1) / 2];
  for (let k = 0; k < 7; k++) { const a = k * 0.9 + 0.3, r = 12.4; out.push([ic[0] + Math.cos(a) * r, ic[1] + Math.sin(a) * r, a + Math.PI, hash1(k * 5.3 + 2)]); }
  for (let z = KNK.CW.z0 + 25; z < KNK.CW.z1; z += 45) out.push([ic[0] + (hash1(z) - 0.5) * 6, z, Math.PI / 2 + (hash1(z * 3) < 0.5 ? 0 : Math.PI), hash1(z * 0.37)]);
  return out;
})();
function stepKankaria(dt) {
  const K = KNK; if (!K.meshes) return;
  const P = WALK.P, near = Math.hypot(P.x - K.C[0], P.z - K.C[1]) < 1200 || Math.hypot(pcam.position.x - K.C[0], pcam.position.z - K.C[1]) < 1500;
  if (!near) return;
  // fountain: each jet's height follows a slow wave round the ring; colours after dark
  const F = K.fountain; F.t += dt;
  const night = U.uNight.value, c = new THREE.Color();
  for (let k = 0; k < F.n; k++) {
    const mid = k === F.n - 1, inner = k >= 24 && !mid, a = (inner ? (k - 24) / 12 : k / 24) * Math.PI * 2, r = mid ? 0 : inner ? 3.6 : 7.6;
    const h = mid ? 7.5 + 3 * Math.sin(F.t * 0.9) : inner ? 3.5 + 2 * Math.sin(F.t * 1.3 + k) : 2.4 + 1.8 * Math.sin(F.t * 1.7 + k * 0.7) + 1.0 * Math.sin(F.t * 0.6 - a * 2);
    _p.set(F.x + Math.cos(a) * r, 0.3, F.z + Math.sin(a) * r); _q.identity(); _s.set(mid ? 2.4 : 1, Math.max(0.2, h), mid ? 2.4 : 1); _m.compose(_p, _q, _s); F.im.setMatrixAt(k, _m);
    if (night > 0.3) F.im.setColorAt(k, c.setHSL(wmod(F.t * 0.05 + k / F.n, 1), 0.9, 0.62)); else F.im.setColorAt(k, c.set('#e8f6ff'));
  }
  F.im.instanceMatrix.needsUpdate = true; if (F.im.instanceColor) F.im.instanceColor.needsUpdate = true;
  F.bm.opacity = 0.32 * clamp((night - 0.35) / 0.3, 0, 1); F.beams.visible = F.bm.opacity > 0.01;
  if (F.beams.visible) for (let k = 0; k < 8; k++) {   // the light show: beams swinging up out of the fountain
    const a = k / 8 * Math.PI * 2 + F.t * 0.25, tilt = 0.35 + 0.25 * Math.sin(F.t * 0.7 + k);
    _p.set(F.x + Math.cos(a) * 9, 0.6, F.z + Math.sin(a) * 9); _e.set(Math.sin(a) * tilt, 0, -Math.cos(a) * tilt); _q.setFromEuler(_e); _s.set(1, 70, 1); _m.compose(_p, _q, _s); F.beams.setMatrixAt(k, _m);
  }
  if (F.beams.visible) F.beams.instanceMatrix.needsUpdate = true;
  // the train: 4.2 m/s, a stop at the station each lap; it brakes for anyone on the line ahead and stands while touched
  const T = K.train, now = performance.now(), loco = T.cars[0];
  let want = T.vmax;
  if (T.dw > 0) { T.dw -= dt; want = 0; }
  else { const toSt = wmod(T.sSt - T.s, T.TL); if (toSt < 14) want = Math.min(want, Math.max(0.4, toSt * 0.35)); if (toSt < 0.5 && T.v < 0.6) { T.dw = T.dwell; T.s = T.sSt + 0.6; } }
  if (now - T.touch < 1200) want = 0;
  if (loco.x !== undefined && WALK.mode && Math.abs(P.y || 0) < 2) {   // someone on the track just ahead
    const ax = P.x - loco.x, az = P.z - loco.z, al = ax * loco.hx + az * loco.hz, lat = Math.abs(-ax * loco.hz + az * loco.hx);
    if (al > 1.5 && al < 9 && lat < 1.4) want = 0;
  }
  T.v += clamp(want - T.v, -2.5 * dt, 0.9 * dt); T.s = wmod(T.s + T.v * dt, T.TL);
  let s = T.s;
  for (const car of T.cars) {
    const a = T.at(s + car.len / 2), b = T.at(s - car.len / 2), hx = a[0] - b[0], hz = a[1] - b[1], l = Math.hypot(hx, hz) || 1;
    car.x = (a[0] + b[0]) / 2; car.z = (a[1] + b[1]) / 2; car.hx = hx / l; car.hz = hz / l; car.vx = car.hx * T.v; car.vz = car.hz * T.v;
    car.g.position.set(car.x, 0.18, car.z); car.g.rotation.y = Math.atan2(-car.hz, car.hx);
    s -= car.len + 0.5;
  }
  // the balloon: on the pad 40 s, up over 100 s to 105 m, 60 s at the top, down over 100 s
  const B = K.balloon; B.t = wmod(B.t + dt, 300);
  const t = B.t, e = (x) => x * x * (3 - 2 * x), h = t < 40 ? 0 : t < 140 ? 105 * e((t - 40) / 100) : t < 200 ? 105 : 105 * (1 - e((t - 200) / 100));
  B.g.position.set(B.x + Math.sin(t * 0.1) * Math.min(1, h / 40) * 1.5, 0.2 + h, B.z + Math.cos(t * 0.07) * Math.min(1, h / 40) * 1.2);
  const gx = B.g.position.x, gy = B.g.position.y, gz = B.g.position.z, cl = Math.max(0.01, gy - 0.2);
  B.cab.position.set((gx + B.x) / 2, 0.2 + cl / 2, (gz + B.z) / 2); B.cab.scale.set(1, cl, 1); B.cab.lookAt(gx, gy, gz); B.cab.rotateX(Math.PI / 2); B.cab.visible = h > 0.3;
  // people: made within 130 m of you, dropped past 200 m
  if ((K.pplT -= dt) > 0 || CHAR.state !== 2) return; K.pplT = 0.5;
  let made = 0;
  KN_PPL.forEach(([x, z, th, h], i) => {
    const d = Math.hypot(x - P.x, z - P.z), e2 = K.ppl.get(i);
    if (e2 && d > 200) { chDispose(e2.C); e2.H.removeFromParent(); K.ppl.delete(i); return; }
    if (!e2 && d < 130 && made < 2) {
      const C = mkPerson(h, h > 0.5); if (!C) return; made++;
      const H = new THREE.Group(); H.add(C.root); scene.add(H); H.position.set(x, 0.05, z); H.rotation.y = Math.atan2(-Math.sin(th), Math.cos(th));
      chPlay(C, 'Idle', 0); C.mixer.update(0.3 + h * 2); K.ppl.set(i, { C, H });
    }
  });
  for (const e2 of K.ppl.values()) { const d = Math.hypot(e2.H.position.x - P.x, e2.H.position.z - P.z); if (d < 45) e2.C.mixer.update(0.5); const lod = d > 22 ? 1 : 0; if (lod !== e2.C.lod) { e2.C.lod = lod; chVis(e2.C); } }
}

// ---------------------------------------------------------------- Narendra Modi Stadium (Motera)
// The world's largest cricket ground (Populous with Walter P Moore and L&T, opened 2020, 132,000 seats), on its survey
// ring: from above the roof is a band 118-158 m from the centre (2298, -6321), the published roof perimeter is about
// 1,000 m (r 159). A circular two-tier bowl: the lower tier in orange and yellow, a continuous glazed ribbon of
// hospitality boxes, the upper tier in blue, with triangle motifs across both. Round the outside a ring of white
// Y-shaped precast columns (30 m) in front of light louvres carries a perimeter steel truss 10.5 m deep at about 40 m;
// from it a translucent white PTFE membrane roof cantilevers 30 m in over the upper tier, with a continuous ring of LED
// floodlights along its inner edge in place of light towers. People walk on a podium 7 m up (traffic below it), reached
// by broad flights of stairs. The pitch runs north-south, with white sightscreens at both ends and two big screens.
// The players' tunnel comes out under the east stand, where the name stands at the foot of the stairs.
const NMS = (() => {
  const C = [2298.0, -6321.0];
  const R = { rope: 71, board: 88, front: 92, lo1: 124, boxB: 130, upF: 120, up1: 147, fac: 152, ringI: 149, ringO: 155, roofI: 119, roofO: 158, pod: 172, stair: 184, apron: 188, clear: 186 };
  const Y = { lo0: 1.6, lo1: 17.4, hb1: 23.6, up0: 25.0, up1: 39.0, pod: 7.0, podB: 5.6, tr0: 39.5, tr1: 50.0, mI: 47.6, mO: 50.1, tun: 4.6 };
  const P = (r, th, y = 0) => [C[0] + r * Math.cos(th), y, C[1] + r * Math.sin(th)];
  const polar = (x, z) => [Math.hypot(x - C[0], z - C[1]), Math.atan2(z - C[1], x - C[0])];
  const inside = (x, z) => Math.hypot(x - C[0], z - C[1]) < R.clear;
  const D2R = Math.PI / 180;
  const STAIRS = [-15, 15, 60, 120, 180, 240, 300].map((d) => d * D2R), SW = 11;   // stair centres (0 = east, 90 = south), half-width
  const TUN = 0, TW = 4;   // the players' tunnel, out of the east stand: its direction and half-width
  const angIn = (th, c, hw, r) => { let d = Math.atan2(Math.sin(th - c), Math.cos(th - c)); return Math.abs(d) * r < hw; };
  const M = { C, R, Y, P, polar, inside, STAIRS, SW, TUN, TW, angIn, x: C[0], z: C[1], built: false, col: [], decks: [], ramps: [], meshes: null, ppl: null };
  CLEAR_AREAS.push({ x: C[0], z: C[1], r: R.clear, inside });
  PLACES.push({ name: 'Narendra Modi Stadium', test: (x, z) => inside(x, z) });
  return M;
})();
// the stadium's surfaces: kind (aR.x) 0 white concrete, 1 lower-tier seats, 2 upper-tier seats, 3 hospitality glass,
// 4 louvres, 5 the field, 6 roof membrane, 7 LED floodlights, 8 boundary boards, 9 dark glazing / underside, 10 paving
const NMS_MAT = hook(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }), {
  vHead: 'attribute vec4 aR; varying vec4 vR;', vBody: 'vR = aR;', fHead: 'varying vec4 vR; uniform vec2 uNC;',
  uniforms: { uNC: { value: new THREE.Vector2(NMS.C[0], NMS.C[1]) } },
  fColor: `
  float k = vR.x; vec2 q = vWPos.xz - uNC; float r = length(q), th = atan(q.y, q.x);
  float px = length(fwidth(vWPos)); float det = 1.0 - smoothstep(0.08, 0.5, px);
  vec3 c = diffuseColor.rgb; xEm = vec3(0.0);
  if (k < 0.5) {
    c *= 0.92 + 0.08 * vnoise(mod(vWPos.xz * 0.7 + vWPos.y, 1024.0));
    xEm = c * 0.12 * uNight;
  } else if (k < 2.5) {
    // seats: 64 bays round the bowl, an aisle at each edge, rows of 0.8 m; triangles rising across each bay
    float bay = th / 6.2831853 * 64.0, f = fract(bay), s = (k < 1.5) ? clamp((r - 92.0) / 32.0, 0.0, 1.0) : clamp((r - 120.0) / 27.0, 0.0, 1.0);
    float tri = abs(f - 0.5) * 2.0, up = step(tri, s * 1.15 - 0.08), alt = step(0.5, fract(floor(bay) * 0.5));
    vec3 a = (k < 1.5) ? mix(vec3(0.96,0.53,0.13), vec3(0.98,0.78,0.20), up) : mix(vec3(0.10,0.27,0.62), vec3(0.18,0.47,0.80), up);
    if (k > 1.5 && fract(s * 3.0) < 0.06) a = vec3(0.95,0.55,0.15);                  // the orange bands in the blue tier
    a = mix(a, a * vec3(0.92,0.95,1.0), alt * 0.25);
    float row = fract(r / 0.8); a *= 1.0 - 0.32 * smoothstep(0.62, 0.9, row) * det;     // the seat backs' shadow line
    float aisle = min(f, 1.0 - f) * 6.2831853 * r / 64.0; a = mix(vec3(0.70,0.70,0.68), a, smoothstep(0.55, 0.75, aisle));
    c = pow(a, vec3(2.2)) * (0.85 + 0.15 * h21(floor(vec2(th * 400.0, r / 0.8))));
    xEm = c * 0.55 * uNight;
  } else if (k < 3.5) {
    float m = step(0.92, fract(th * r / 3.0)) * det; c = mix(vec3(0.020,0.045,0.055), vec3(0.20,0.20,0.20), m);
    xEm = vec3(1.0, 0.78, 0.48) * 0.55 * uNight * (1.0 - m) * (0.6 + 0.4 * h21(floor(vec2(th * r / 3.0, vWPos.y / 3.0))));
  } else if (k < 4.5) {
    float fin = fract(th * r / 1.1); c *= mix(0.62, 1.0, smoothstep(0.12, 0.3, fin) * smoothstep(0.98, 0.8, fin) * det + (1.0 - det) * 0.8);
  } else if (k < 5.5) {
    // the field: mown in 9 m bands north-south, the square, the pitch with its creases, the 30-yard ring, the rope
    vec3 g = vec3(0.20,0.47,0.16) * (mod(floor((q.x + 400.0) / 9.0), 2.0) < 1.0 ? 1.0 : 0.82);
    g *= 0.9 + 0.12 * vnoise(mod(vWPos.xz * 0.8, 1024.0));
    if (abs(q.x) < 13.0 && abs(q.y) < 14.0) g = mix(g, vec3(0.42,0.52,0.25), 0.55);
    if (abs(q.x) < 1.52 && abs(q.y) < 10.06) g = vec3(0.72,0.60,0.40) * (0.9 + 0.1 * vnoise(vWPos.xz * 3.0));
    float cr = min(min(abs(abs(q.y) - 8.84), abs(abs(q.y) - 10.06)), 9.0);
    if (abs(q.x) < 1.83 && cr < 0.04 + 0.02 * (1.0 - det)) g = vec3(0.95);
    if (abs(r - 27.43) < 0.08 && fract(th * 27.43 / 1.4) < 0.6) g = vec3(0.92);
    if (abs(r - 71.0) < 0.22) g = vec3(0.92,0.92,0.95);
    g = mix(g, g * 0.8, smoothstep(80.0, 92.0, r));
    c = pow(g, vec3(2.2)); xEm = c * 0.75 * uNight;
  } else if (k < 6.5) {
    float rib = step(0.94, fract(th / 6.2831853 * 96.0)) * det; c *= 1.0 - 0.18 * rib; xEm = c * 0.25 * uNight + c * 0.08;
  } else if (k < 7.5) {
    c = vec3(0.9, 0.92, 1.0); xEm = vec3(1.0, 0.97, 0.92) * (0.35 + 6.0 * uNight);
  } else if (k < 8.5) {
    float s = fract(th * r / 12.0); vec3 a = s < 0.5 ? vec3(0.08,0.22,0.62) : vec3(0.02,0.45,0.72);
    if (abs(fract(vWPos.y / 0.9) - 0.5) < 0.12 && fract(th * r / 1.2) < 0.7) a = vec3(0.95);
    c = pow(a, vec3(2.2)); xEm = c * (0.35 + 1.6 * uNight);
  } else if (k < 9.5) {
    c = vec3(0.035,0.04,0.045); float m = step(0.9, fract(th * r / 2.4)) * det; c = mix(c, vec3(0.30), m); xEm = vec3(1.0,0.8,0.5) * 0.4 * uNight * (1.0 - m);
  } else if (k < 10.5) {
    vec2 t = vWPos.xz / vec2(1.2, 0.6); vec2 f = abs(fract(t) - 0.5);
    c *= 1.0 - 0.12 * max(smoothstep(0.44, 0.5, f.x), smoothstep(0.42, 0.5, f.y)) * det;
    c *= 0.92 + 0.1 * vnoise(mod(vWPos.xz * 0.5, 1024.0));
  } else {
    c *= 0.92 + 0.08 * vnoise(mod(vWPos.xz * 0.7 + vWPos.y, 1024.0));
  }
  diffuseColor.rgb = c;`,
});
// a surface swept round the bowl: profile [[r, y], ...] between angles t0..t1 in n steps; normals point inward and up
// (towards the field) unless out; aR = [kind, ...]
function nmsSweep(G, prof, t0, t1, n, col, kind, out = false) {
  const { P } = NMS;
  for (let j = 0; j < prof.length - 1; j++) {
    const [r0, y0] = prof[j], [r1, y1] = prof[j + 1], dr = r1 - r0, dy = y1 - y0, l = Math.hypot(dr, dy) || 1;
    let nr = -dy / l, ny = dr / l; if (out) { nr = -nr; ny = -ny; }
    for (let i = 0; i < n; i++) {
      const a = t0 + (t1 - t0) * i / n, b = t0 + (t1 - t0) * (i + 1) / n, nA = [nr * Math.cos(a), ny, nr * Math.sin(a)], nB = [nr * Math.cos(b), ny, nr * Math.sin(b)];
      const e = [kind, 0, 0, 0], p0 = P(r0, a, y0), p1 = P(r0, b, y0), p2 = P(r1, b, y1), p3 = P(r1, a, y1);
      const i0 = G.v(...p0, ...nA, e, col), i1 = G.v(...p1, ...nB, e, col), i2 = G.v(...p2, ...nB, e, col), i3 = G.v(...p3, ...nA, e, col);
      const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2], vx = p3[0] - p0[0], vy = p3[1] - p0[1], vz = p3[2] - p0[2];
      const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx, m = [(nA[0] + nB[0]), (nA[1] + nB[1]), (nA[2] + nB[2])];
      if (cx * m[0] + cy * m[1] + cz * m[2] >= 0) G.q(i0, i1, i2, i3); else G.q(i0, i3, i2, i1);
    }
  }
}
// angular ranges round the full circle with gaps [centre, half-width at radius r] cut out
function nmsRuns(gaps, r, n = 128) {
  const cut = gaps.map(([c, hw]) => [c, hw / r]), out = [];
  const inGap = (t) => cut.some(([c, w]) => Math.abs(Math.atan2(Math.sin(t - c), Math.cos(t - c))) < w);
  let t0 = null; const N = n * 4;
  for (let i = 0; i <= N; i++) {
    const t = -Math.PI + 2 * Math.PI * i / N, g = i === N || inGap(t);
    if (!g && t0 === null) t0 = t;
    if ((g || i === N) && t0 !== null) { out.push([t0, t, Math.max(1, Math.round((t - t0) / (2 * Math.PI) * n))]); t0 = null; }
  }
  // join the run that crosses -pi/pi
  if (out.length > 1 && out[0][0] <= -Math.PI + 1e-6 && out[out.length - 1][1] >= Math.PI - 1e-3) { const L = out.pop(); out[0] = [L[0] - 2 * Math.PI, out[0][1], L[2] + out[0][2]]; }
  return out;
}
function nmsScreenTex() {
  const cv = document.createElement('canvas'); cv.width = 1024; cv.height = 360; const c = cv.getContext('2d');
  const g = c.createLinearGradient(0, 0, 0, 360); g.addColorStop(0, '#0b1d4a'); g.addColorStop(1, '#06102a'); c.fillStyle = g; c.fillRect(0, 0, 1024, 360);
  c.fillStyle = '#f5a623'; c.fillRect(0, 0, 1024, 14); c.fillRect(0, 346, 1024, 14);
  c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillStyle = '#ffffff';
  c.font = '800 92px "Barlow Condensed", Arial, sans-serif'; c.fillText('NARENDRA MODI STADIUM', 512, 120, 960);
  c.font = '700 70px "Noto Sans Gujarati", "Barlow Condensed", Arial, sans-serif'; c.fillStyle = '#ffd36b'; c.fillText('અમદાવાદ', 512, 232, 900);
  c.font = '600 40px "Barlow Condensed", Arial, sans-serif'; c.fillStyle = '#9fc4ff'; c.fillText('MOTERA  ·  AHMEDABAD', 512, 306, 900);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = textureFiltering; return t;
}
function nmsNameTex() {
  const cv = document.createElement('canvas'); cv.width = 2048; cv.height = 256; const c = cv.getContext('2d');
  c.clearRect(0, 0, 2048, 256); c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillStyle = '#ffffff';
  c.font = '800 150px "Barlow Condensed", Arial, sans-serif'; c.fillText('NARENDRA MODI STADIUM', 1024, 132, 2000);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = textureFiltering; return t;
}
function nmsBox(G, cx, cz, ux, uz, ha, hc, y0, y1, col, kind) {   // cbox with the stadium's per-vertex kind
  const vx = -uz, vz = ux, P = (sa, sc, y) => [cx + ux * ha * sa + vx * hc * sc, y, cz + uz * ha * sa + vz * hc * sc], e = [kind, 0, 0, 0];
  lq(G, P(-1, -1, y0), P(1, -1, y0), P(1, -1, y1), P(-1, -1, y1), [-vx, 0, -vz], e, col); lq(G, P(1, 1, y0), P(-1, 1, y0), P(-1, 1, y1), P(1, 1, y1), [vx, 0, vz], e, col);
  lq(G, P(1, -1, y0), P(1, 1, y0), P(1, 1, y1), P(1, -1, y1), [ux, 0, uz], e, col); lq(G, P(-1, 1, y0), P(-1, -1, y0), P(-1, -1, y1), P(-1, 1, y1), [-ux, 0, -uz], e, col);
  lq(G, P(-1, -1, y1), P(1, -1, y1), P(1, 1, y1), P(-1, 1, y1), [0, 1, 0], e, col); lq(G, P(-1, -1, y0), P(1, -1, y0), P(1, 1, y0), P(-1, 1, y0), [0, -1, 0], e, col);
}
function buildStadium() {
  const S = NMS; if (S.built) return; S.built = true;
  const { C, R, Y, P, STAIRS, SW, TUN, TW } = S, G = new Geo(true), n = 160;
  const white = C255(236, 236, 232), whiteD = C255(212, 212, 208), grey = C255(150, 152, 154), pave = C255(196, 192, 184), dark = C255(40, 44, 48);
  const gapsPod = STAIRS.map((t) => [t, SW]), WT = (TW + 0.4) / R.front, gapsTun = (r) => [[TUN, WT * r]];   // the tunnel is a fan of fixed angle
  // ---- the field, out to the front of the stands
  nmsSweep(G, [[0.01, 0.03], [R.front, 0.03]], -Math.PI, Math.PI, n, white, 5);
  // ---- boundary boards (LED advertising) round the field, open at the tunnel
  for (const [t0, t1, m] of nmsRuns(gapsTun(R.board), R.board, n)) { nmsSweep(G, [[R.board, 0], [R.board, 0.95]], t0, t1, m, white, 8); nmsSweep(G, [[R.board, 0.95], [R.board + 0.6, 0.95]], t0, t1, m, grey, 0); }
  // ---- the lower tier: front wall, then 20 stepped rows of seats up to the hospitality ribbon
  const lo = [[R.front, 0], [R.front, Y.lo0]];
  for (let k = 0; k < 20; k++) { const r0 = R.front + (R.lo1 - R.front) * k / 20, r1 = R.front + (R.lo1 - R.front) * (k + 1) / 20, y = Y.lo0 + (Y.lo1 - Y.lo0) * (k + 1) / 20; lo.push([r0, y], [r1, y]); }
  for (const [t0, t1, m] of nmsRuns(gapsTun(R.front), R.front, n)) {
    nmsSweep(G, lo.slice(0, 2), t0, t1, m, white, 0);
    nmsSweep(G, lo.slice(1), t0, t1, m, white, 1);
  }
  // over the tunnel mouth the rows start higher, above a portal 4.6 m high
  { const w = WT, t0 = TUN - w, t1 = TUN + w, k0 = 6;
    const rows = lo.slice(2 + k0 * 2), r0 = rows[0][0];
    nmsSweep(G, [[R.front, Y.tun], [R.front, rows[0][1]], ...rows], t0, t1, 4, white, 1);
    nmsSweep(G, [[R.front, Y.tun], [R.pod, Y.tun]], t0, t1, 4, dark, 9);                        // the tunnel's ceiling, out under the podium
    for (const sg of [-1, 1]) {                                                                     // its side walls, through the stand to the facade
      const t = TUN + sg * w, a = P(R.front, t, 0), b = P(R.fac, t, 0), d = [Math.cos(t + sg * Math.PI / 2), 0, Math.sin(t + sg * Math.PI / 2)];
      lq(G, a, b, [b[0], Y.tun, b[2]], [a[0], Y.tun, a[2]], d.map((v) => -v), [9, 0, 0, 0], dark);
      S.col.push([a[0], a[2], b[0], b[2], 0, Y.tun]);
    }
  }
  // ---- the hospitality ribbon: glass boxes between the tiers, a white fascia over them
  nmsSweep(G, [[R.lo1, Y.lo1], [R.lo1 + 0.6, Y.lo1], [R.lo1 + 0.6, Y.lo1 + 0.4]], -Math.PI, Math.PI, n, white, 0);
  nmsSweep(G, [[R.lo1 + 0.6, Y.lo1 + 0.4], [R.lo1 + 0.6, Y.hb1 - 0.6]], -Math.PI, Math.PI, n, white, 3);
  nmsSweep(G, [[R.upF, Y.hb1 - 0.6], [R.upF, Y.up0], [R.upF + 0.5, Y.up0 + 0.9], [R.upF + 0.5, Y.up0 + 1.0]], -Math.PI, Math.PI, n, white, 0);
  nmsSweep(G, [[R.upF, Y.hb1 - 0.6], [R.lo1 + 0.6, Y.hb1 - 0.6]], -Math.PI, Math.PI, n, whiteD, 0);   // the upper tier's soffit over the boxes
  // ---- the upper tier: 18 steeper rows to the back of the bowl
  const up = [[R.upF + 0.5, Y.up0 + 1.0]];
  for (let k = 0; k < 18; k++) { const r0 = R.upF + 0.5 + (R.up1 - R.upF - 0.5) * k / 18, r1 = R.upF + 0.5 + (R.up1 - R.upF - 0.5) * (k + 1) / 18, y = Y.up0 + 1.0 + (Y.up1 - Y.up0 - 1.0) * (k + 1) / 18; up.push([r0, y], [r1, y]); }
  nmsSweep(G, up, -Math.PI, Math.PI, n, white, 2);
  nmsSweep(G, [[R.up1, Y.up1], [R.up1, Y.tr0], [R.fac, Y.tr0]], -Math.PI, Math.PI, n, whiteD, 0);
  // ---- the facade: dark glazing under the podium, louvres above it to the truss
  for (const [t0, t1, m] of nmsRuns(gapsTun(R.fac), R.fac, n)) nmsSweep(G, [[R.fac, 0], [R.fac, Y.podB]], t0, t1, m, dark, 9, true);
  nmsSweep(G, [[R.fac, Y.tun], [R.fac, Y.podB]], TUN - WT, TUN + WT, 4, dark, 9, true);   // over the tunnel mouth
  nmsSweep(G, [[R.fac, Y.pod], [R.fac, Y.tr0]], -Math.PI, Math.PI, n, white, 4, true);
  // ---- the podium: deck, edge and balustrade (open at the stair heads), its underside, columns under it
  nmsSweep(G, [[R.fac, Y.pod], [R.pod, Y.pod]], -Math.PI, Math.PI, n, pave, 10);
  nmsSweep(G, [[R.fac, Y.podB], [R.pod, Y.podB]], -Math.PI, Math.PI, n, dark, 9, true);
  nmsSweep(G, [[R.pod, Y.podB], [R.pod, Y.pod]], -Math.PI, Math.PI, n, white, 0, true);
  for (const [t0, t1, m] of nmsRuns(gapsPod, R.pod, n)) {
    nmsSweep(G, [[R.pod - 0.15, Y.pod], [R.pod - 0.15, Y.pod + 1.05], [R.pod + 0.05, Y.pod + 1.05], [R.pod + 0.05, Y.pod]], t0, t1, m, white, 0, true);
    for (let i = 0; i < m; i++) { const a = P(R.pod - 0.1, t0 + (t1 - t0) * i / m), b = P(R.pod - 0.1, t0 + (t1 - t0) * (i + 1) / m); S.col.push([a[0], a[2], b[0], b[2], Y.pod, Y.pod + 1.1]); }
  }
  for (let k = 0; k < 72; k++) {
    const t = (k + 0.5) / 72 * Math.PI * 2;
    if (Math.abs(Math.atan2(Math.sin(t - TUN), Math.cos(t - TUN))) < WT + 0.03) continue;   // none in the tunnel's way
    for (const r of [R.fac + 7, R.pod - 1.2]) { const p = P(r, t); lathe(G, p[0], p[2], [[0.55, 0], [0.55, Y.podB]], 10, whiteD, 0); PROP_COL.circ.push([p[0], p[2], 0.6, Y.podB]); }
  }
  // the apron round it all
  nmsSweep(G, [[R.fac, 0.02], [R.apron, 0.02]], -Math.PI, Math.PI, n, pave, 10);
  // ---- the grand stairs up to the podium, with cheek walls
  for (const t of STAIRS) {
    const u = [Math.cos(t), 0, Math.sin(t)], v = [-Math.sin(t), 0, Math.cos(t)], N = 40, run = R.stair - R.pod;
    const Q = (r, s, y) => [C[0] + u[0] * r + v[0] * s, y, C[1] + u[2] * r + v[2] * s];
    for (let k = 0; k < N; k++) {
      const r0 = R.pod + run * k / N, r1 = R.pod + run * (k + 1) / N, y = Y.pod * (1 - k / N), y1 = Y.pod * (1 - (k + 1) / N);
      lq(G, Q(r0, -SW, y), Q(r1, -SW, y), Q(r1, SW, y), Q(r0, SW, y), [0, 1, 0], [10, 0, 0, 0], pave);
      lq(G, Q(r1, -SW, y1), Q(r1, SW, y1), Q(r1, SW, y), Q(r1, -SW, y), u, [0, 0, 0, 0], whiteD);
    }
    for (const sg of [-1, 1]) {
      const s0 = sg * SW, s1 = sg * (SW + 0.5), A = Q(R.pod, s0, 0), B = Q(R.stair, s0, 0);
      for (const s of [s0, s1]) lq(G, Q(R.pod, s, 0), Q(R.stair, s, 0), Q(R.stair, s, 1.0), Q(R.pod, s, Y.pod + 1.0), v.map((x) => x * sg), [0, 0, 0, 0], white);
      lq(G, Q(R.pod, s0, Y.pod + 1.0), Q(R.stair, s0, 1.0), Q(R.stair, s1, 1.0), Q(R.pod, s1, Y.pod + 1.0), [0, 1, 0], [0, 0, 0, 0], white);
      S.col.push([A[0], A[2], B[0], B[2], 0, Y.pod + 1.0]);
    }
    const a = Q(R.stair, 0, 0), b = Q(R.pod, 0, 0);
    S.ramps.push([a[0], a[2], b[0], b[2], 0, Y.pod, SW - 0.6]);
  }
  // podium deck pieces for walking (a ring of strips)
  for (let k = 0; k < 96; k++) { const a = P((R.fac + R.pod) / 2, k / 96 * Math.PI * 2), b = P((R.fac + R.pod) / 2, (k + 1) / 96 * Math.PI * 2); S.decks.push([a[0], a[2], b[0], b[2], Y.pod, (R.pod - R.fac) / 2]); }
  // the facade as a wall from outside (open at the tunnel) and the front of the stands from the field
  for (const [rr, y1] of [[R.fac, Y.tr0], [R.front, Y.lo0 + 0.2], [R.board, 0.95]]) for (const [t0, t1, m] of nmsRuns(gapsTun(rr), rr, 96)) {
    for (let i = 0; i < m; i++) { const a = P(rr, t0 + (t1 - t0) * i / m), b = P(rr, t0 + (t1 - t0) * (i + 1) / m); S.col.push([a[0], a[2], b[0], b[2], 0, y1]); }
  }
  // ---- Y columns: 40 round the outside, a trunk from the ground through the podium, two arms up under the truss
  for (let k = 0; k < 40; k++) {
    const t = (k + 0.5) / 40 * Math.PI * 2; if (Math.abs(Math.atan2(Math.sin(t - TUN), Math.cos(t - TUN))) < WT + 0.03) continue;
    const base = P(R.ringO + 5, t, 0), fork = P(R.ringO + 4.2, t, 26);
    beam(G, base, fork, 2.5, 1.4, white, 0, [-Math.sin(t), 0, Math.cos(t)]);
    for (const sg of [-1, 1]) beam(G, fork, P(R.ringO + 0.5, t + sg * 0.062, Y.tr0 + 0.3), 1.3, 1.1, white, 0, [-Math.sin(t), 0, Math.cos(t)]);
    PROP_COL.circ.push([base[0], base[2], 1.4, Y.pod + 1]);
  }
  // ---- the roof: a perimeter truss (four chords, diagonals on both faces), cantilever ribs, the membrane, the LED ring
  const NT = 120;
  for (let k = 0; k < NT; k++) {
    const t0 = k / NT * Math.PI * 2, t1 = (k + 1) / NT * Math.PI * 2;
    for (const [r, y] of [[R.ringI, Y.tr0], [R.ringO, Y.tr0], [R.ringI, Y.tr1], [R.ringO, Y.tr1]]) beam(G, P(r, t0, y), P(r, t1, y), 0.7, 0.7, white, 0);
    for (const r of [R.ringI, R.ringO]) { beam(G, P(r, t0, Y.tr0), P(r, t0, Y.tr1), 0.45, 0.45, white, 0); beam(G, P(r, t0, Y.tr0), P(r, t1, Y.tr1), 0.4, 0.4, whiteD, 0); }
    beam(G, P(R.ringI, t0, Y.tr1), P(R.ringO, t0, Y.tr1), 0.4, 0.4, whiteD, 0);
  }
  for (let k = 0; k < 96; k++) {
    const t = k / 96 * Math.PI * 2;
    beam(G, P(R.ringO, t, Y.tr1), P(R.roofI, t, Y.mI - 0.25), 0.55, 0.7, white, 0);                 // top chord
    beam(G, P(R.ringI, t, Y.tr0), P(R.roofI + 1.5, t, Y.mI - 1.6), 0.5, 0.6, white, 0);            // bottom chord
    for (const f of [0.25, 0.5, 0.75]) {
      const rt = R.ringO + (R.roofI - R.ringO) * f, yt = Y.tr1 + (Y.mI - 0.25 - Y.tr1) * f, rb = R.ringI + (R.roofI + 1.5 - R.ringI) * f, yb = Y.tr0 + (Y.mI - 1.6 - Y.tr0) * f;
      beam(G, P(rb, t, yb), P(rt, t, yt), 0.3, 0.3, whiteD, 0);
    }
  }
  nmsSweep(G, [[R.roofI, Y.mI], [R.roofO, Y.mO]], -Math.PI, Math.PI, n, white, 6);
  nmsSweep(G, [[R.roofI, Y.mI], [R.roofI, Y.mI - 1.8]], -Math.PI, Math.PI, n, white, 0);                // the inner edge fascia
  for (let k = 0; k < 240; k++) {                                                                       // floodlight heads under the edge
    const t = k / 240 * Math.PI * 2, p = P(R.roofI + 0.6, t, Y.mI - 2.25), u = [Math.cos(t), 0, Math.sin(t)];
    nmsBox(G, p[0], p[2], -u[2], u[0], 0.45, 0.35, Y.mI - 2.5, Y.mI - 1.8, grey, 0);
    lq(G, P(R.roofI + 0.2, t - 0.0035, Y.mI - 2.45), P(R.roofI + 0.2, t + 0.0035, Y.mI - 2.45), P(R.roofI + 0.2, t + 0.0035, Y.mI - 1.9), P(R.roofI + 0.2, t - 0.0035, Y.mI - 1.9), u.map((x) => -x), [7, 0, 0, 0], white);
  }
  // ---- sightscreens at both ends of the pitch (north and south), in the front of the lower tier
  for (const t of [Math.PI / 2, -Math.PI / 2]) nmsSweep(G, [[R.front + 1.0, Y.lo0], [R.front + 1.0, Y.lo0 + 8.5]], t - 0.16, t + 0.16, 12, C255(246, 246, 244), 0);
  const mesh = G.mesh(NMS_MAT); mesh.castShadow = true; mesh.receiveShadow = true;
  // ---- the two big screens, hung from the truss on opposite sides; the name over the tunnel stairs
  const grp = new THREE.Group(); grp.add(mesh);
  const stex = nmsScreenTex(), smat = new THREE.MeshLambertMaterial({ map: stex, emissive: '#ffffff', emissiveMap: stex, emissiveIntensity: 0.9 });
  for (const t of [-Math.PI / 4, Math.PI * 3 / 4]) {
    const p = P(R.ringI - 2.6, t, 44.0), back = new THREE.Mesh(new THREE.BoxGeometry(30, 10.5, 1.2), new THREE.MeshLambertMaterial({ color: '#c9ccd0' }));
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(29, 10.1), smat); scr.position.z = 0.62; back.add(scr);
    back.position.set(p[0], p[1], p[2]); back.lookAt(C[0], p[1], C[1]); back.castShadow = true; grp.add(back);
  }
  { // the name in white on a blue board standing on the podium's balustrade over the tunnel, facing the way you arrive
    const ntex = nmsNameTex(), nmat = new THREE.MeshLambertMaterial({ map: ntex, transparent: true, emissive: '#ffffff', emissiveMap: ntex, emissiveIntensity: 0.25 });
    const p = P(R.pod + 0.3, TUN, 0), pl = new THREE.Mesh(new THREE.BoxGeometry(38, 3.2, 0.5), new THREE.MeshLambertMaterial({ color: '#173a7a' }));
    pl.position.set(p[0], Y.pod + 1.05 + 1.6, p[2]); pl.lookAt(p[0] + Math.cos(TUN) * 10, pl.position.y, p[2] + Math.sin(TUN) * 10); pl.castShadow = true;
    for (const sg of [1, -1]) { const t = new THREE.Mesh(new THREE.PlaneGeometry(36, 3.2), nmat); t.position.z = sg * 0.27; if (sg < 0) t.rotation.y = Math.PI; t.renderOrder = 10; pl.add(t); }
    grp.add(pl); }
  group.ground.add(grp); S.meshes = grp; WCOL.stale = true; dirty = true;
}

// ---------------------------------------------------------------- Adalaj Stepwell (Rudabai ni Vav, 1499)
// Five storeys deep, 75.3 m long on a north-south axis, at the north edge of the city data: placed on its survey
// outline (a low T, the wide end south), its north end at z -14710. From the south, three flights (south, east, west)
// go down to a square landing under an octagonal opening to the sky, sixteen pillars (eight round the octagon), a small
// room with an oriel window in each corner. From it a stepped corridor runs north, down through two more landings
// (kutas) between stacked pillared galleries, cross-beams spanning it at every storey, to a fourth, larger landing round
// an octagonal shaft five storeys high with balconies, a square pool at its foot; a passage north of it reaches the
// round well at the northern end. Sandstone, carved: pillars with pot-and-foliage capitals, friezes of small elephants,
// niches with figures and the kalpavriksha. Under ground it is drawn after the land's depth lid, through a hole of its
// own, and you can walk all the way down.
const LID_HOLES = [];   // extra holes in the riverfront's depth lid (lists of [x, z]) for things sunk below the ground
const ADJ = (() => {
  const O = [527.0, -14634.7];
  const F = (a, b, y = 0) => [O[0] + b, y, O[1] - a]; F.ux = 0; F.uz = -1; F.vx = 1; F.vz = 0;   // a: north from the top of the south stair; b: east
  const L = (x, z) => [O[1] - z, x - O[0]];
  const Y = { l1: -4.4, l2: -7.7, l3: -11.0, l4: -14.3, pool: -17.6, water: -17.0, well: -16.2, roof: -0.55, par: 0.85 };
  const A = { s0: 0.8, s1: 8.3, l0: 8.3, l1: 20.3, lc: 14.3, f1: 26.0, k2: 30.5, f2: 36.2, k3: 40.7, f3: 46.4, sh0: 50.9, shc: 56.4, sh1: 61.9, wc: 72.6, end: 75.3 };
  const B = { st: 1.7, land: 6.1, cor: 2.4, tr: 5.5, ew: 13.6, ewIn: 6.4 };
  const HOLE = [[A.s0, -B.st], [A.s0, B.st], [A.l0, B.st], [A.l0, B.land], [12.6, B.land], [12.6, B.ew], [16.0, B.ew], [16.0, B.land], [A.l1, B.land], [A.l1, B.tr],
    [A.end + 0.1, B.tr], [A.end + 0.1, -B.tr], [A.l1, -B.tr], [A.l1, -B.land], [16.0, -B.land], [16.0, -B.ew], [12.6, -B.ew], [12.6, -B.land], [A.l0, -B.land], [A.l0, -B.st]];
  const inPoly = (P, a, b) => { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const [ai, bi] = P[i], [aj, bj] = P[j]; if ((bi > b) !== (bj > b) && a < (aj - ai) * (b - bi) / (bj - bi) + ai) c = !c; } return c; };
  const sunk = (x, z) => { const a = O[1] - z, b = x - O[0]; return a > 0.5 && a < 75.6 && b > -13.8 && b < 13.8 && inPoly(HOLE, a, b); };
  const oct = (ca, cb, ap) => { const R = ap / Math.cos(Math.PI / 8), out = []; for (let k = 0; k < 8; k++) { const f = Math.PI / 8 + k * Math.PI / 4; out.push([ca + R * Math.cos(f), cb + R * Math.sin(f)]); } return out; };
  const rect = (a0, a1, b0, b1) => [[a0, b0], [a1, b0], [a1, b1], [a0, b1]];
  const circle = (ca, cb, r, n) => Array.from({ length: n }, (_, k) => [ca + r * Math.cos(k / n * Math.PI * 2), cb + r * Math.sin(k / n * Math.PI * 2)]);
  // openings in the ground-level stone: the three stair cuts (no parapet at their top ends), the landing's octagon, the
  // corridor open over its flights, small openings in the landings' roofs, the shaft's octagon, the well
  const OPEN = [
    { P: rect(A.s0, A.s1, -B.st, B.st), par: [[A.s0, -B.st, A.s1, -B.st], [A.s0, B.st, A.s1, B.st], [A.s1, -B.st, A.s1, B.st]], stair: true },
    { P: rect(12.6, 16.0, B.ewIn, B.ew), par: [[12.6, B.ewIn, 12.6, B.ew], [16.0, B.ewIn, 16.0, B.ew], [12.6, B.ewIn, 16.0, B.ewIn]], stair: true },
    { P: rect(12.6, 16.0, -B.ew, -B.ewIn), par: [[12.6, -B.ew, 12.6, -B.ewIn], [16.0, -B.ew, 16.0, -B.ewIn], [12.6, -B.ewIn, 16.0, -B.ewIn]], stair: true },
    { P: oct(A.lc, 0, 3.6) },
    { P: rect(20.7, A.f1, -B.cor, B.cor) }, { P: rect(27.0, 29.5, -1.25, 1.25) }, { P: rect(A.k2, A.f2, -B.cor, B.cor) },
    { P: rect(37.2, 39.7, -1.25, 1.25) }, { P: rect(A.k3, 49.4, -B.cor, B.cor) },
    { P: oct(A.shc, 0, 4.0) }, { P: circle(A.wc, 0, 2.2, 28), well: true },
  ];
  const ground = (a, b) => inPoly(HOLE, a, b) && !OPEN.some((o) => inPoly(o.P, a, b));
  const inside = (x, z) => { const [a, b] = L(x, z); return a > -14 && a < 84 && Math.abs(b) < 21; };   // the garden round it
  const M = { O, F, L, Y, A, B, HOLE, OPEN, inPoly, sunk, oct, ground, inside, x: F(38, 0)[0], z: F(38, 0)[2], built: false, col: [], decks: [], ramps: [], meshes: null, ppl: null };
  CLEAR_AREAS.push({ x: M.x, z: M.z, r: 60, inside });
  LID_HOLES.push(HOLE.map(([a, b]) => { const p = F(a, b); return [p[0], p[2]]; }));
  PLACES.push({ name: 'Adalaj Stepwell', test: (x, z) => inside(x, z) });
  return M;
})();
// the stepwell's sandstone: kind (aR.x) 0 coursed ashlar, 1 pillar (aR.y its foot, aR.z its height), 2 frieze, 3 wall
// with niches, 4 parapet, 5 flagstones, 6 dark window; darker and cooler as it goes down
const ADJ_MAT = hook(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }), {
  vHead: 'attribute vec4 aR; varying vec4 vR; varying vec3 vWN;', vBody: 'vR = aR; vWN = normal;', fHead: 'varying vec4 vR; varying vec3 vWN;',
  fColor: `
  vec3 n = normalize(vWN); float k = vR.x;
  float wall = 1.0 - step(0.7, abs(n.y));
  vec2 tg = normalize(vec2(-n.z, n.x) + 1e-5);
  float u = wall > 0.5 ? dot(vWPos.xz, tg) : vWPos.x;
  float v = wall > 0.5 ? vWPos.y : vWPos.z;
  float px = fwidth(u) + fwidth(v); float det = 1.0 - smoothstep(0.03, 0.18, px);
  float t = clamp((vWPos.y - vR.y) / max(vR.z, 0.01), 0.0, 1.0);
  float m = 1.0;
  if (k < 0.5) {
    float row = floor(v / 0.42); float jx = fract(u / 0.9 + 0.5 * mod(row, 2.0)), jy = fract(v / 0.42);
    float joint = (1.0 - smoothstep(0.0, 0.035, min(jx, 1.0 - jx) * 0.9)) + (1.0 - smoothstep(0.0, 0.03, min(jy, 1.0 - jy) * 0.42));
    m *= 1.0 - 0.14 * clamp(joint, 0.0, 1.0) * det;
    m *= 0.92 + 0.12 * h21(vec2(floor(u / 0.9 + 0.5 * mod(row, 2.0)), row));
  } else if (k < 1.5) {
    float fl = fract(u / 0.14); float flute = 1.0 - 0.22 * (1.0 - smoothstep(0.0, 0.25, min(fl, 1.0 - fl)));
    if (t < 0.12) m *= 0.8 + 0.25 * step(0.5, fract(t * 25.0));
    else if (t < 0.7) { m *= flute; float bd = min(abs(t - 0.34), abs(t - 0.52)); if (bd < 0.035) { float d = abs(fract(u / 0.18) - 0.5) + abs(fract((t - 0.3) * 30.0) - 0.5); m *= 0.75 + 0.35 * step(d, 0.4); } }
    else if (t < 0.88) { float lobe = abs(sin(fract(u / 0.28) * 3.14159)); float tt = (t - 0.7) / 0.18; m *= 0.72 + 0.4 * lobe * sin(tt * 3.14159) + 0.1 * step(0.85, fract(u / 0.07)); }
    else m *= 0.78 + 0.25 * step(0.5, fract(t * 18.0));
    m = mix(1.0, m, det);
  } else if (k < 2.5) {
    if (t > 0.78) m *= 0.8 + 0.3 * step(0.5, fract(u / 0.09));
    else if (t > 0.3) { float c = fract(u / 0.55); vec2 p = vec2(c, (t - 0.3) / 0.48);
      float body = step(length((p - vec2(0.45, 0.48)) / vec2(0.3, 0.32)), 1.0), head = step(length((p - vec2(0.8, 0.55)) / vec2(0.12, 0.2)), 1.0);
      float legs = step(abs(fract(c * 4.0) - 0.5), 0.18) * step(p.y, 0.25) * step(0.12, c) * step(c, 0.72);
      float trunk = step(abs(p.x - 0.9), 0.04) * step(p.y, 0.5);
      m *= mix(0.62, 1.08, max(max(body, head), max(legs, trunk))); }
    else { float z = abs(fract(u / 0.3) - 0.5) * 2.0; m *= 0.78 + 0.3 * step(abs(t / 0.3 - z), 0.25); }
    m = mix(1.0, m, det);
  } else if (k < 3.5) {
    float cw = 1.45, c = fract(u / cw), id = floor(u / cw), sy = (vWPos.y - vR.y) / 3.3, st = fract(sy);
    float inN = step(0.18, c) * step(c, 0.82) * step(0.16, st) * step(st, 0.8);
    float pil = step(c, 0.06) + step(0.94, c);
    vec2 q = vec2((c - 0.5) / 0.32, (st - 0.45) / 0.3);
    float fig = step(length(q * vec2(1.6, 1.0)), 0.75) + step(abs(q.x), 0.18) * step(abs(q.y + 0.9), 0.35);
    float tree = step(0.8, h21(vec2(id, floor(sy)))) * step(abs(q.x) * 0.9 + abs(q.y - 0.1) * 0.6, 0.6);
    m *= mix(1.0, mix(0.6, 1.0, clamp(fig + tree, 0.0, 1.0)), inN * det);
    m *= 1.0 + 0.08 * pil * det;
    m *= 1.0 - 0.15 * step(0.8, st) * step(st, 0.88) * det;
  } else if (k < 4.5) {
    if (t > 0.15 && t < 0.8) { float c = fract(u / 0.26); m *= mix(1.0, mix(0.55, 1.0, step(0.3, c) * step(c, 0.7)), det); }
    else m *= 0.95 + 0.1 * step(0.5, fract(t * 10.0));
  } else if (k < 5.5) {
    vec2 f = abs(fract(vWPos.xz / vec2(1.2, 0.8)) - 0.5);
    m *= 1.0 - 0.15 * max(smoothstep(0.45, 0.5, f.x), smoothstep(0.43, 0.5, f.y)) * det;
    m *= 0.9 + 0.12 * h21(floor(vWPos.xz / vec2(1.2, 0.8)));
  } else m *= 0.16;
  diffuseColor.rgb *= m;
  diffuseColor.rgb *= 0.85 + 0.2 * fbm(mod(vec2(u * 0.5, v * 0.4), 512.0));
  float dep = clamp(-vWPos.y / 17.6, 0.0, 1.0);
  diffuseColor.rgb *= mix(1.0, 0.7, dep);
  diffuseColor.rgb *= mix(vec3(1.0), vec3(0.86, 0.94, 0.9), smoothstep(0.75, 1.0, dep));
  xEm = diffuseColor.rgb * vec3(1.0, 0.8, 0.55) * 0.32 * uNight;`,
});
// helpers in the stepwell's frame: walls (normal [na, nb]), flats, boxes; aR = [kind, foot, height, 0]
function adjWall(G, a0, b0, a1, b1, y0, y1, na, nb, kind, col, foot = y0, h = y1 - y0) {
  const F = ADJ.F; lq(G, F(a0, b0, y0), F(a1, b1, y0), F(a1, b1, y1), F(a0, b0, y1), [nb, 0, -na], [kind, foot, h, 0], col);
}
function adjFlat(G, a0, a1, b0, b1, y, up, kind, col) {
  const F = ADJ.F; lq(G, F(a0, b0, y), F(a1, b0, y), F(a1, b1, y), F(a0, b1, y), [0, up ? 1 : -1, 0], [kind, y, 1, 0], col);
}
function adjBox(G, a0, a1, b0, b1, y0, y1, kind, col, top = true, bot = false) {
  adjWall(G, a0, b0, a0, b1, y0, y1, -1, 0, kind, col); adjWall(G, a1, b0, a1, b1, y0, y1, 1, 0, kind, col);
  adjWall(G, a0, b0, a1, b0, y0, y1, 0, -1, kind, col); adjWall(G, a0, b1, a1, b1, y0, y1, 0, 1, kind, col);
  if (top) adjFlat(G, a0, a1, b0, b1, y1, true, kind === 1 ? 0 : kind, col); if (bot) adjFlat(G, a0, a1, b0, b1, y0, false, 0, col);
}
// a pillar from y0 to y1: a square moulded base, the carved shaft, a bracket capital
function adjPillar(G, a, b, y0, y1, col, w = 0.56) {
  const h = y1 - y0, wb = w + 0.16; adjBox(G, a - wb / 2, a + wb / 2, b - wb / 2, b + wb / 2, y0, y0 + 0.3, 0, col);
  const s0 = y0 + 0.3, s1 = y1 - 0.32; adjBox(G, a - w / 2, a + w / 2, b - w / 2, b + w / 2, s0, s1, 1, col, false);
  adjBox(G, a - 0.42, a + 0.42, b - 0.42, b + 0.42, s1, y1, 2, col, false, true);
}
function adjSeg(S, a0, b0, a1, b1, y0, y1) { const F = ADJ.F, A = F(a0, b0), B = F(a1, b1); S.col.push([A[0], A[2], B[0], B[2], y0, y1]); }
function adjSignTex() {
  const cv = document.createElement('canvas'); cv.width = 1024; cv.height = 512; const c = cv.getContext('2d');
  c.fillStyle = '#1f3f7a'; c.fillRect(0, 0, 1024, 512); c.strokeStyle = '#f2f2ee'; c.lineWidth = 10; c.strokeRect(18, 18, 988, 476);
  c.fillStyle = '#ffffff'; c.textAlign = 'center'; c.textBaseline = 'middle';
  c.font = '700 96px "Noto Sans Gujarati", "Barlow Condensed", Arial, sans-serif'; c.fillText('અડાલજની વાવ', 512, 150, 900);
  c.font = '800 88px "Barlow Condensed", Arial, sans-serif'; c.fillText('ADALAJ STEPWELL', 512, 286, 900);
  c.font = '600 48px "Barlow Condensed", Arial, sans-serif'; c.fillStyle = '#d7e3ff'; c.fillText('RUDABAI NI VAV  ·  1499', 512, 396, 900);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = textureFiltering; return t;
}
function buildAdalaj() {
  const S = ADJ; if (S.built) return; S.built = true;
  const { F, Y, A, B, OPEN, oct } = S, G = new Geo(true);
  const stone = C255(206, 172, 120), stoneD = C255(180, 146, 98), flag = C255(196, 170, 128), pave = C255(188, 176, 152), lawn = C255(96, 132, 60);
  // ---- the stone at ground level: the outline (less the stair cuts) with the other openings as holes, top and underside
  {
    const outer = [[A.l0, -B.land], [A.l0, B.land], [12.6, B.land], [12.6, B.ewIn], [16.0, B.ewIn], [16.0, B.land], [A.l1, B.land], [A.l1, B.tr], [A.end + 0.1, B.tr], [A.end + 0.1, -B.tr],
      [A.l1, -B.tr], [A.l1, -B.land], [16.0, -B.land], [16.0, -B.ewIn], [12.6, -B.ewIn], [12.6, -B.land]];
    const flat = outer.flat(), holes = [];
    for (const o of OPEN) { if (o.stair) continue; holes.push(flat.length / 2); flat.push(...o.P.flat()); }
    const tri = earcut(flat, holes, 2), V = (i, y) => F(flat[i * 2], flat[i * 2 + 1], y);
    for (let t = 0; t < tri.length; t += 3) {
      const [i, j, k] = [tri[t], tri[t + 1], tri[t + 2]];
      lq(G, V(i, 0), V(j, 0), V(k, 0), V(k, 0), [0, 1, 0], [5, 0, 1, 0], flag);
      lq(G, V(i, Y.roof), V(j, Y.roof), V(k, Y.roof), V(k, Y.roof), [0, -1, 0], [0, Y.roof, 1, 0], stoneD);
    }
    // lintels over the stairs' ways in: the slab's edge above the south door and the east and west ones
    adjWall(G, A.l0, -B.st, A.l0, B.st, Y.roof, 0, -1, 0, 2, stone, Y.roof - 0.6, 1.15);
    for (const sg of [-1, 1]) adjWall(G, 12.6, sg * B.ewIn, 16.0, sg * B.ewIn, Y.roof, 0, 0, sg, 2, stone, Y.roof - 0.6, 1.15);
  }
  // walking on it: strips 0.6 m apart over everything that is stone at ground level
  for (let b = -B.ew + 0.3; b < B.ew; b += 0.6) {
    let a0 = null;
    for (let a = A.s0 + 0.1; a <= A.end + 0.25; a += 0.2) {
      const g = a <= A.end && S.ground(a, b);
      if (g && a0 === null) a0 = a;
      if (!g && a0 !== null) { if (a - 0.2 > a0) { const p = F(a0, b), q = F(a - 0.2, b); S.decks.push([p[0], p[2], q[0], q[2], 0, 0.45]); } a0 = null; }
    }
  }
  // the edges of the openings (the roof slab's thickness) and the parapets round them, except at the stairs' tops
  for (const o of OPEN) {
    const P = o.P, n = P.length;
    if (!o.stair && !o.well) for (let i = 0; i < n; i++) { const [a0, b0] = P[i], [a1, b1] = P[(i + 1) % n], l = Math.hypot(a1 - a0, b1 - b0), na = -(b1 - b0) / l, nb = (a1 - a0) / l; const c = S.inPoly(P, (a0 + a1) / 2 + na * 0.05, (b0 + b1) / 2 + nb * 0.05); adjWall(G, a0, b0, a1, b1, Y.roof, 0, c ? na : -na, c ? nb : -nb, 2, stone, Y.roof - 0.6, 1.15); }
    if (o.well) continue;   // (the well's own parapet ring is built with it)
    const edges = o.par || P.map((p, i) => [...p, ...P[(i + 1) % n]]);
    for (const [a0, b0, a1, b1] of edges) {
      const l = Math.hypot(a1 - a0, b1 - b0), da = (a1 - a0) / l, db = (b1 - b0) / l;
      let na = -db, nb = da; if (S.inPoly(o.P, (a0 + a1) / 2 + na * 0.05, (b0 + b1) / 2 + nb * 0.05)) { na = -na; nb = -nb; }   // outward
      const p0 = [a0, b0], p1 = [a1, b1], q0 = [a0 + na * 0.3, b0 + nb * 0.3], q1 = [a1 + na * 0.3, b1 + nb * 0.3];
      adjWall(G, p0[0], p0[1], p1[0], p1[1], 0, Y.par, -na, -nb, 4, stone, 0, Y.par); adjWall(G, q0[0], q0[1], q1[0], q1[1], 0, Y.par, na, nb, 4, stone, 0, Y.par);
      lq(G, F(p0[0], p0[1], Y.par), F(p1[0], p1[1], Y.par), F(q1[0], q1[1], Y.par), F(q0[0], q0[1], Y.par), [0, 1, 0], [0, 0, 1, 0], stoneD);
      adjSeg(S, a0 + na * 0.15, b0 + nb * 0.15, a1 + na * 0.15, b1 + nb * 0.15, 0, Y.par);
    }
  }
  // ---- the three entrance flights (25 steps of 17.6 cm), cut walls either side
  const flight = (ax, bx, a0, a1, b0, b1, y0, y1, nSteps, alongA) => {
    for (let k = 0; k < nSteps; k++) {
      const f0 = k / nSteps, f1 = (k + 1) / nSteps, y = y0 + (y1 - y0) * f1, yp = y0 + (y1 - y0) * f0;
      if (alongA) { const c0 = a0 + (a1 - a0) * f0, c1 = a0 + (a1 - a0) * f1; adjFlat(G, Math.min(c0, c1), Math.max(c0, c1), b0, b1, y, true, 5, flag); adjWall(G, c0, b0, c0, b1, y, yp, Math.sign(a1 - a0), 0, 0, stoneD); }
      else { const c0 = b0 + (b1 - b0) * f0, c1 = b0 + (b1 - b0) * f1; adjFlat(G, a0, a1, Math.min(c0, c1), Math.max(c0, c1), y, true, 5, flag); adjWall(G, a0, c0, a1, c0, y, yp, 0, Math.sign(b1 - b0), 0, stoneD); }
    }
  };
  flight(0, 0, A.s0, A.s1, -B.st, B.st, 0, Y.l1, 25, true);
  for (const sg of [-1, 1]) {
    adjWall(G, A.s0, sg * B.st, A.s1, sg * B.st, Y.l1, 0, 0, -sg, 3, stone, Y.l1 + 1.1);
    flight(0, 0, 12.6, 16.0, sg * B.ew, sg * B.land, 0, Y.l1, 25, false);
    for (const a of [12.6, 16.0]) adjWall(G, a, sg * B.land, a, sg * B.ew, Y.l1, 0, a < A.lc ? 1 : -1, 0, 3, stone, Y.l1 + 1.1);
    adjSeg(S, A.s0, sg * B.st, A.s1, sg * B.st, Y.l1, Y.par); for (const a of [12.6, 16.0]) adjSeg(S, a, sg * B.land, a, sg * B.ew, Y.l1, Y.par);
    { const p = F(A.lc, sg * B.ew), q = F(A.lc, sg * B.land); S.ramps.push([p[0], p[2], q[0], q[2], 0, Y.l1, 1.4]); }
  }
  { const p = F(A.s0, 0), q = F(A.s1, 0); S.ramps.push([p[0], p[2], q[0], q[2], 0, Y.l1, 1.4]); }
  // ---- the landing: floor, walls with niches, sixteen pillars, beams round the octagon, four corner rooms with oriels
  adjFlat(G, A.l0, A.l1, -B.land, B.land, Y.l1, true, 5, flag);
  for (let b = -B.land + 0.5; b <= B.land - 0.5 + 1e-6; b += 0.9) { const p = F(A.l0 + 0.3, b), q = F(A.l1 - 0.3, b); S.decks.push([p[0], p[2], q[0], q[2], Y.l1, 0.5]); }
  const lw = (a0, b0, a1, b1, na, nb) => { adjWall(G, a0, b0, a1, b1, Y.l1, Y.roof, na, nb, 3, stone, Y.l1 + 0.6); adjSeg(S, a0, b0, a1, b1, Y.l1, Y.roof); };
  for (const sg of [-1, 1]) {
    lw(A.l0, sg * B.land, 12.6, sg * B.land, 0, -sg); lw(16.0, sg * B.land, A.l1, sg * B.land, 0, -sg);
    lw(A.l0, sg * B.st, A.l0, sg * B.land, 1, 0); lw(A.l1, sg * B.cor, A.l1, sg * B.land, -1, 0);
  }
  const lp = []; for (const [a, b] of oct(A.lc, 0, 3.6)) lp.push([a, b]);
  for (const sa of [-1, 1]) for (const sb of [-1, 1]) lp.push([A.lc + sa * 5.6, sb * 3.4], [A.lc + sa * 3.4, sb * 5.6]);
  for (const [a, b] of lp) { adjPillar(G, a, b, Y.l1, Y.roof, stone); const p = F(a, b); PROP_COL.circ.push([p[0], p[2], 0.4, Y.roof]); }
  { const P8 = oct(A.lc, 0, 3.6); for (let i = 0; i < 8; i++) { const [a0, b0] = P8[i], [a1, b1] = P8[(i + 1) % 8]; beam(G, F(a0, b0, Y.roof - 0.22), F(a1, b1, Y.roof - 0.22), 0.45, 0.45, stone, 0); } }
  for (const sa of [-1, 1]) for (const sb of [-1, 1]) {
    const a0 = A.lc + sa * 3.9, a1 = A.lc + sa * B.land, b0 = sb * 3.9, b1 = sb * B.land;
    adjBox(G, Math.min(a0, a1), Math.max(a0, a1), Math.min(b0, b1), Math.max(b0, b1), Y.l1, Y.roof, 0, stone, false);
    for (const [ca, cb, na, nb] of [[A.lc + sa * 5.0, b0, 0, -sb], [a0, sb * 5.0, -sa, 0]]) {   // an oriel on each inner face, on brackets
      const ea = nb ? 0.65 : 0, eb = na ? 0.65 : 0, oa = na * 0.45, ob = nb * 0.45;
      adjBox(G, Math.min(ca - ea, ca - ea + oa), Math.max(ca + ea, ca + ea + oa), Math.min(cb - eb, cb - eb + ob), Math.max(cb + eb, cb + eb + ob), -3.1, -1.65, 0, stone);
      adjWall(G, ca - ea + oa * 1.02, cb - eb + ob * 1.02, ca + ea + oa * 1.02, cb + eb + ob * 1.02, -2.85, -1.9, na, nb, 6, stone);
      adjBox(G, Math.min(ca - ea * 1.2, ca - ea * 1.2 + oa * 1.4), Math.max(ca + ea * 1.2, ca + ea * 1.2 + oa * 1.4), Math.min(cb - eb * 1.2, cb - eb * 1.2 + ob * 1.4), Math.max(cb + eb * 1.2, cb + eb * 1.2 + ob * 1.4), -1.65, -1.48, 2, stoneD, true, true);
      beam(G, F(ca, cb, -3.6), F(ca + oa, cb + ob, -3.1), 0.25, 0.25, stoneD, 0);
    }
    const c = [[a0, b0], [a1, b0], [a1, b1], [a0, b1]]; for (let i = 0; i < 4; i++) adjSeg(S, c[i][0], c[i][1], c[(i + 1) % 4][0], c[(i + 1) % 4][1], Y.l1, Y.roof);
  }
  // ---- the stepped corridor: flights of 19 steps across the trench, three landings, the galleries up each side
  const yf = (a) => a < A.l1 ? Y.l1 : a < A.f1 ? Y.l1 + (Y.l2 - Y.l1) * (a - A.l1) / (A.f1 - A.l1) : a < A.k2 ? Y.l2 : a < A.f2 ? Y.l2 + (Y.l3 - Y.l2) * (a - A.k2) / (A.f2 - A.k2)
    : a < A.k3 ? Y.l3 : a < A.f3 ? Y.l3 + (Y.l4 - Y.l3) * (a - A.k3) / (A.f3 - A.k3) : Y.l4;
  const flights = [[A.l1, A.f1, Y.l1, Y.l2], [A.k2, A.f2, Y.l2, Y.l3], [A.k3, A.f3, Y.l3, Y.l4]], lands = [[A.f1, A.k2, Y.l2], [A.f2, A.k3, Y.l3], [A.f3, A.sh0, Y.l4]];
  for (const [a0, a1, y0, y1] of flights) { flight(0, 0, a0, a1, -B.tr, B.tr, y0, y1, 19, true); const p = F(a0, 0), q = F(a1, 0); S.ramps.push([p[0], p[2], q[0], q[2], y0, y1, B.tr - 0.4]); }
  for (const [a0, a1, y] of lands) { adjFlat(G, a0, a1, -B.tr, B.tr, y, true, 5, flag); for (let b = -B.tr + 0.5; b <= B.tr - 0.5 + 1e-6; b += 0.9) { const p = F(a0, b), q = F(a1, b); S.decks.push([p[0], p[2], q[0], q[2], y, 0.5]); } }
  for (const sg of [-1, 1]) {   // the trench's side walls, floor to roof, the niches in them
    const N = 60; for (let k = 0; k < N; k++) { const a0 = A.l1 + (A.sh0 - A.l1) * k / N, a1 = A.l1 + (A.sh0 - A.l1) * (k + 1) / N, y0 = Math.min(yf(a0), yf(a1)); adjWall(G, a0, sg * B.tr, a1, sg * B.tr, y0, Y.roof, 0, -sg, 3, stone, Y.l4); }
    adjSeg(S, A.l1, sg * B.tr, A.sh0, sg * B.tr, Y.l4, Y.roof);
    adjWall(G, A.sh0, sg * 2.278, A.sh0, sg * B.tr, Y.l4, Y.roof, -1, 0, 3, stone, Y.l4); adjSeg(S, A.sh0, sg * 2.278, A.sh0, sg * B.tr, Y.l4, Y.roof);
    for (const [lv, aStart] of [[Y.l1, 20.82], [Y.l2, 31.0], [Y.l3, 41.2]]) {   // gallery floors, each with a frieze on its front edge
      adjBox(G, aStart, A.sh0, Math.min(sg * B.cor, sg * B.tr), Math.max(sg * B.cor, sg * B.tr), lv - 0.35, lv, 5, flag, true, true);
      adjWall(G, aStart, sg * B.cor, A.sh0, sg * B.cor, lv - 0.75, lv, 0, -sg, 2, stone, lv - 0.75, 0.75);
      adjWall(G, aStart, sg * B.cor, aStart, sg * B.tr, lv - 0.35, lv, -1, 0, 0, stoneD);
    }
    adjWall(G, A.l1, sg * B.cor, A.sh0, sg * B.cor, Y.roof - 0.6, Y.roof, 0, -sg, 2, stone, Y.roof - 0.6, 0.6);   // the top frieze, under the parapet
    // the galleries' front pillars, storey by storey (and at every landing's ends)
    const pa = []; for (let a = 21.5; a < A.sh0 - 0.4; a += 2.85) pa.push(a);
    for (const a of [A.f1, A.k2, A.f2, A.k3, A.f3]) { for (let i = pa.length - 1; i >= 0; i--) if (Math.abs(pa[i] - a) < 0.9) pa.splice(i, 1); pa.push(a); }
    for (const a of pa) {
      const b = sg * 2.6, f = yf(a), lv = [Y.l1, Y.l2, Y.l3].filter((y) => y > f + 1.2).sort((x, y) => x - y);
      let y = f; for (const l of lv) { adjPillar(G, a, b, y, l - 0.75, stone); y = l; } adjPillar(G, a, b, y, Y.roof - 0.6, stone);
      const p = F(a, b); PROP_COL.circ.push([p[0], p[2], 0.4, Y.roof]);
    }
  }
  // cross-beams over the corridor at every storey, at each landing's ends (the kutas)
  for (const a of [A.f1, A.k2, A.f2, A.k3, A.f3, A.sh0]) {
    const f = yf(a + 0.01); for (const l of [Y.l1, Y.l2, Y.l3, Y.roof]) if (l > f + 2.0) adjBox(G, a - 0.25, a + 0.25, -B.cor, B.cor, l - 0.75, l - 0.15, 2, stone, true, true);
  }
  // ---- the octagonal shaft: walls, the landing round the well at -14.3, balconies above it, the pool below
  const Oi = oct(A.shc, 0, 4.0), Oo = oct(A.shc, 0, B.tr), cA = A.shc;
  for (let j = 0; j < 8; j++) {
    const [ia0, ib0] = Oi[j], [ia1, ib1] = Oi[(j + 1) % 8], [oa0, ob0] = Oo[j], [oa1, ob1] = Oo[(j + 1) % 8], fc = (j + 1) * Math.PI / 4, na = -Math.cos(fc), nb = -Math.sin(fc);
    const south = j === 3, north = j === 7;
    // outer wall (facing in), open on the south (the corridor comes in), the passage out at the foot of the north
    if (!south) {
      if (north) { adjWall(G, oa0, ob0, oa0, -1.3, Y.l4, Y.roof, na, nb, 3, stone, Y.l4); adjWall(G, oa1, 1.3, oa1, ob1, Y.l4, Y.roof, na, nb, 3, stone, Y.l4); adjWall(G, oa0, -1.3, oa0, 1.3, -11.6, Y.roof, na, nb, 3, stone, Y.l4); }
      else adjWall(G, oa0, ob0, oa1, ob1, Y.l4, Y.roof, na, nb, 3, stone, Y.l4);
      if (north) { adjSeg(S, oa0, ob0, oa0, -1.3, Y.l4, Y.roof); adjSeg(S, oa1, 1.3, oa1, ob1, Y.l4, Y.roof); } else adjSeg(S, oa0, ob0, oa1, ob1, Y.l4, Y.roof);
    }
    // the pit's walls down to the pool, a parapet round its edge on the landing
    adjWall(G, ia0, ib0, ia1, ib1, Y.pool, Y.l4, -na, -nb, 0, stoneD);
    adjWall(G, ia0, ib0, ia1, ib1, Y.l4, Y.l4 + 0.8, na, nb, 4, stone, Y.l4, 0.8); adjSeg(S, ia0, ib0, ia1, ib1, Y.l4, Y.l4 + 0.9);
    // the landing's floor ring, and balconies above (none across the south, where the corridor opens into the shaft)
    const tz = (y, k5) => { lq(G, F(ia0, ib0, y), F(ia1, ib1, y), F(oa1, ob1, y), F(oa0, ob0, y), [0, 1, 0], [k5, y, 1, 0], flag); };
    tz(Y.l4, 5); { const m0 = [(ia0 + oa0) / 2, (ib0 + ob0) / 2], m1 = [(ia1 + oa1) / 2, (ib1 + ob1) / 2], p = F(...m0), q = F(...m1); S.decks.push([p[0], p[2], q[0], q[2], Y.l4, 0.8]); }
    if (!south) for (const lv of [Y.l3, Y.l2, Y.l1]) {
      tz(lv, 5); lq(G, F(ia0, ib0, lv - 0.35), F(ia1, ib1, lv - 0.35), F(oa1, ob1, lv - 0.35), F(oa0, ob0, lv - 0.35), [0, -1, 0], [0, lv, 1, 0], stoneD);
      adjWall(G, ia0, ib0, ia1, ib1, lv - 0.75, lv, -na, -nb, 2, stone, lv - 0.75, 0.75);
      adjWall(G, ia0, ib0, ia1, ib1, lv, lv + 0.8, -na, -nb, 4, stone, lv, 0.8);
      { const ma = (ia0 + ia1) / 2, mb = (ib0 + ib1) / 2; beam(G, F(ma - na * 1.45, mb - nb * 1.45, lv - 1.6), F(ma, mb, lv - 0.45), 0.3, 0.3, stoneD, 0); }   // a bracket under its edge
    }
  }
  for (const [a, b] of Oi) {   // pillars at the octagon's corners, storey by storey
    { const p = F(a, b); PROP_COL.circ.push([p[0], p[2], 0.35, Y.roof]); }
    let y = Y.l4; for (const l of [Y.l3, Y.l2, Y.l1]) { adjPillar(G, a, b, y + (y === Y.l4 ? 0.8 : 0.8), l - 0.75, stone, 0.5); y = l; }
    adjPillar(G, a, b, y + 0.8, Y.roof - 0.6, stone, 0.5);
  }
  adjFlat(G, cA - 4.0, cA + 4.0, -4.0, 4.0, Y.pool, true, 0, stoneD);
  // the passage north to the well, and the well: a round shaft from below the water to a parapet, with a pulley frame
  adjFlat(G, A.sh1, 70.4, -1.3, 1.3, Y.l4, true, 5, flag); adjFlat(G, A.sh1, 70.4, -1.3, 1.3, -11.6, false, 0, stoneD);
  for (const sg of [-1, 1]) { adjWall(G, A.sh1, sg * 1.3, 70.4, sg * 1.3, Y.l4, -11.6, 0, -sg, 3, stone, Y.l4); adjSeg(S, A.sh1, sg * 1.3, 70.4, sg * 1.3, Y.l4, -11.6); }
  { const p = F(A.sh1 - 0.5, 0), q = F(70.2, 0); S.decks.push([p[0], p[2], q[0], q[2], Y.l4, 1.1]); adjSeg(S, 70.3, -1.3, 70.3, 1.3, Y.l4, Y.l4 + 1.0); beam(G, F(70.25, -1.3, Y.l4 + 0.95), F(70.25, 1.3, Y.l4 + 0.95), 0.12, 0.12, stoneD, 0); }
  {
    const N = 28, r = 2.2, wc = A.wc;
    for (let k = 0; k < N; k++) {
      const t0 = k / N * Math.PI * 2, t1 = (k + 1) / N * Math.PI * 2, a0 = wc + r * Math.cos(t0), b0 = r * Math.sin(t0), a1 = wc + r * Math.cos(t1), b1 = r * Math.sin(t1), tm = (t0 + t1) / 2;
      const inPass = Math.cos(tm) < -0.8 && Math.abs(r * Math.sin(tm)) < 1.3;
      if (inPass) { adjWall(G, a0, b0, a1, b1, -18.4, Y.l4, -Math.cos(tm), -Math.sin(tm), 0, stoneD); adjWall(G, a0, b0, a1, b1, -11.6, 0, -Math.cos(tm), -Math.sin(tm), 0, stone); }
      else adjWall(G, a0, b0, a1, b1, -18.4, 0, -Math.cos(tm), -Math.sin(tm), 0, stone);
      const ro = r + 0.4, c0 = [wc + ro * Math.cos(t0), ro * Math.sin(t0)], c1 = [wc + ro * Math.cos(t1), ro * Math.sin(t1)];
      adjWall(G, a0, b0, a1, b1, 0, Y.par, -Math.cos(tm), -Math.sin(tm), 4, stone, 0, Y.par); adjWall(G, c0[0], c0[1], c1[0], c1[1], 0, Y.par, Math.cos(tm), Math.sin(tm), 4, stone, 0, Y.par);
      lq(G, F(a0, b0, Y.par), F(a1, b1, Y.par), F(c1[0], c1[1], Y.par), F(c0[0], c0[1], Y.par), [0, 1, 0], [0, 0, 1, 0], stoneD);
      adjSeg(S, wc + 2.4 * Math.cos(t0), 2.4 * Math.sin(t0), wc + 2.4 * Math.cos(t1), 2.4 * Math.sin(t1), 0, Y.par);
    }
    for (const sg of [-1, 1]) adjBox(G, wc - 0.2, wc + 0.2, sg * 2.4 - 0.2, sg * 2.4 + 0.2, Y.par, 2.6, 0, stoneD);
    beam(G, F(wc, -2.6, 2.5), F(wc, 2.6, 2.5), 0.25, 0.3, C255(92, 70, 48), 0);
  }
  const mesh = G.mesh(ADJ_MAT); mesh.castShadow = true; mesh.receiveShadow = true; mesh.renderOrder = 6;
  // water: the pool at the shaft's foot and the well
  const wmat = new THREE.MeshLambertMaterial({ color: '#3a5a4c', emissive: '#0b1a14' });
  const wg = new Geo(false);
  { const P8 = oct(A.shc, 0, 4.0); for (let i = 1; i < 7; i++) wg.quad(F(...P8[0], Y.water), F(...P8[i], Y.water), F(...P8[i + 1], Y.water), F(...P8[i + 1], Y.water), [0, 1, 0], C255(255, 255, 255)); }
  { const N = 24; for (let k = 0; k < N; k++) { const t0 = k / N * Math.PI * 2, t1 = (k + 1) / N * Math.PI * 2; wg.quad(F(A.wc, 0, Y.well), F(A.wc + 2.2 * Math.cos(t0), 2.2 * Math.sin(t0), Y.well), F(A.wc + 2.2 * Math.cos(t1), 2.2 * Math.sin(t1), Y.well), F(A.wc, 0, Y.well), [0, 1, 0], C255(255, 255, 255)); } }
  const water = wg.mesh(wmat); water.renderOrder = 6; water.receiveShadow = true;
  // ---- the garden round it: a paved border and forecourt, lawn beyond (not over the hole)
  const GG = new Geo(true), near = (a, b) => S.inPoly(S.HOLE, a, b);
  const paved = (a, b) => (a > -12 && a < 0.8 && Math.abs(b) < 6.5) || (a > -1.5 && a < 77.5 && Math.abs(b) < 7.6) || (a > 10.6 && a < 18.0 && Math.abs(b) < 15.6);
  const cutsA = [...new Set([-14, 84, -12, 0.8, -1.5, 77.5, 10.6, 18.0, ...S.HOLE.map((p) => p[0])])].sort((x, y) => x - y);
  const cutsB = [...new Set([-21, 21, -6.5, 6.5, -7.6, 7.6, -15.6, 15.6, ...S.HOLE.map((p) => p[1])])].sort((x, y) => x - y);
  for (let j = 0; j < cutsB.length - 1; j++) for (let i = 0; i < cutsA.length - 1; i++) {
    const a0 = cutsA[i], a1 = cutsA[i + 1], b0 = cutsB[j], b1 = cutsB[j + 1], am = (a0 + a1) / 2, bm = (b0 + b1) / 2;
    if (near(am, bm)) continue; const p = paved(am, bm);
    lq(GG, F(a0, b0, 0.025), F(a1, b0, 0.025), F(a1, b1, 0.025), F(a0, b1, 0.025), [0, 1, 0], [p ? 5 : 0, 0, 1, 0], p ? pave : lawn);
  }
  const gm = GG.mesh(new THREE.MeshLambertMaterial({ vertexColors: true })); gm.receiveShadow = true; gm.renderOrder = 6;   // (not floodlit like the stone)
  // the board at the forecourt
  const sign = new THREE.Group();
  { const tx = adjSignTex(), p = F(-9.5, 4.8), bd = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 1.2), new THREE.MeshLambertMaterial({ map: tx, side: THREE.DoubleSide }));
    bd.position.set(p[0], 1.9, p[2]); bd.rotation.y = 0; sign.add(bd);
    for (const sg of [-1, 1]) { const q = F(-9.5, 4.8 + sg * 1.05), po = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 2.5, 6), new THREE.MeshLambertMaterial({ color: '#2f3438' })); po.position.set(q[0], 1.25, q[2]); sign.add(po); PROP_COL.circ.push([q[0], q[2], 0.08, 2.5]); }
    sign.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.renderOrder = 10; } }); }
  const grp = new THREE.Group(); grp.add(mesh, water, gm, sign); group.ground.add(grp);
  S.meshes = grp; WCOL.stale = true; dirty = true;
}

// ---- people at the new places: a few on the stadium's podium and at its name; visitors at the stepwell (on the landing,
// at the parapets looking down, on the deepest landing by the pool, in the forecourt). Made near, dropped far
const NMS_PPL = [[160, 0.10, Math.PI, 0.2], [165, -0.12, Math.PI + 0.3, 0.7], [178, 0.06, 0, 0.45], [196, -0.03, Math.PI, 0.9], [162, 1.2, Math.PI, 0.33], [164, 2.6, Math.PI + 0.4, 0.61], [161, -1.9, Math.PI, 0.15]];
const ADJ_PPL = [[-6, 1.5, 0, 0.2], [-7.5, -1.2, 0.2, 0.7], [12.0, 1.0, 0.6, 0.45, -4.4], [16.5, -2.0, Math.PI - 0.4, 0.9, -4.4], [24.5, 3.4, Math.PI / 2, 0.33], [33.0, -3.3, -Math.PI / 2, 0.61],
  [48.5, 1.2, 0, 0.15, -14.3], [52.0, -4.6, 0.6, 0.77, -14.3], [10.2, 4.6, -1.0, 0.52], [38.5, 0.0, 0, 0.06, -11.0]];
function stepPlacePeople(S, list, pos) {
  if (!S.meshes) return;
  const P = WALK.P, d = Math.hypot(P.x - S.x, P.z - S.z);
  if (!S.ppl && d < 170 && CHAR.state === 2) S.ppl = { list: [], q: list.slice(0, LITE ? 4 : list.length) };
  if (S.ppl && d > 250) { for (const e of S.ppl.list) { chDispose(e.C); e.H.removeFromParent(); } S.ppl = null; return; }
  if (!S.ppl || !S.ppl.q.length) { if (S.ppl) for (const e of S.ppl.list) if (chVis(e.C)) e.C.mixer.update(1 / 60); return; }
  const it = S.ppl.q.shift(), C = mkPerson(it[3], it[3] > 0.55); if (!C) return;
  const [x, y, z, th] = pos(it), H = new THREE.Group(); H.add(C.root); scene.add(H);
  H.position.set(x, y, z); H.rotation.y = th; chPlay(C, 'Idle', 0); C.mixer.update(0.3 + it[3] * 2); S.ppl.list.push({ C, H });
}
function stepNewPlaces() {
  stepPlacePeople(NMS, NMS_PPL, ([r, t, th]) => { const p = NMS.P(r, t); const f = t + th; return [p[0], r < NMS.R.pod ? NMS.Y.pod : 0.02, p[2], Math.atan2(-Math.sin(f), Math.cos(f))]; });   // th: the way they face, from outward
  stepPlacePeople(ADJ, ADJ_PPL, ([a, b, th, , y]) => { const p = ADJ.F(a, b); return [p[0], y === undefined ? 0.03 : y, p[2], Math.atan2(Math.cos(th), Math.sin(th))]; });   // th: 0 faces north (along the well)
}

// ================================================================ jobs: deliveries from Manek Chowk
// Two counters at the market's south end. The yellow one: food delivery. Take an order (E), collect it from the stall that
// made it (E) and take it to the customer, on foot, on your own scooter or by bus: the parcel goes with you. The blue one:
// Janmarg courier. Go to the nearest BRTS station and take a bus; the conductor hands you a parcel; get off at the next
// stop and take it to the address near there. You are paid on the doorstep: a fare by distance plus a tip for the time
// left on the clock (it runs from when you have the parcel and are on your feet); late, the customer pays half. While you
// have a job the map won't send you anywhere (X, or the cross on the banner, cancels it).
const JOB_DESKS = [
  { kind: 'food', x: 1397.4, z: 1301.6, col: '#ffc53d', say: '<b>E</b> take a delivery order<small>Collect it from the stall, deliver it before the clock runs out</small>' },
  { kind: 'bus', x: 1391.2, z: 1301.6, col: '#4cc3ff', say: '<b>E</b> take a Janmarg courier job<small>Ride a BRTS bus one stop, deliver the parcel from there</small>' },
];
const JOB = { cur: null, fx: null, desks: null, box: null, uiT: 0, places: null };
const JOB_STOP_R = 2.3;   // the drop-off ring's outer edge (2.1 m) and a little give
function curbPoint(x, z) {   // the footpath of the nearest road, on the side facing (x, z) (findSpawn without moving the collision)
  const i = nearestRoad(x, z), R = ROADS; if (i < 0) return [x, z, -1];
  const p0 = R.start[i], c = R.lens[i]; let bd = 1e18, bx = x, bz = z, nx = 0, nz = 1;
  for (let j = 0; j < c - 1; j++) {
    const ax = R.xy[(p0 + j) * 2] * 0.5, az = R.xy[(p0 + j) * 2 + 1] * 0.5, dx = R.xy[(p0 + j + 1) * 2] * 0.5 - ax, dz = R.xy[(p0 + j + 1) * 2 + 1] * 0.5 - az, l2 = dx * dx + dz * dz || 1;
    const t = clamp(((x - ax) * dx + (z - az) * dz) / l2, 0, 1), qx = ax + dx * t, qz = az + dz * t, d = (qx - x) ** 2 + (qz - z) ** 2;
    if (d < bd) { bd = d; bx = qx; bz = qz; const l = Math.sqrt(l2); nx = -dz / l; nz = dx / l; }
  }
  const off = R.hw[i] / 10 + Math.max(0.9, R.sw[i] / 20), sd = ((x - bx) * nx + (z - bz) * nz) >= 0 ? 1 : -1;
  return [bx + nx * off * sd, bz + nz * off * sd, i];
}
const roadNameOf = (i) => (i >= 0 && ROADS.name[i] !== 65535 ? META.roadNames[ROADS.name[i]] : null);
function doorsNear(x0, z0, r0, r1, n) {   // doors on named streets r0..r1 m from a point, one a street
  const out = [], seen = new Set();
  for (let k = 0; k < 40 && out.length < n; k++) {
    const a = k * 2.399, r = r0 + (k * 97) % (r1 - r0), [x, z, i] = curbPoint(x0 + Math.cos(a) * r, z0 + Math.sin(a) * r), nm = roadNameOf(i);
    if (!nm || seen.has(nm) || waterAt(x, z)) continue;
    seen.add(nm); out.push({ name: `a house on ${nm}`, x, z });
  }
  return out;
}
function jobPlaces() {   // food customers: the old city's landmarks 250 m to 1.1 km from the market, and doors round it
  if (JOB.places) return JOB.places;
  const D = JOB_DESKS[0], out = [];
  for (const l of META.landmarks) {
    const d = Math.hypot(l.x - D.x, l.z - D.z); if (d < 250 || d > 1100 || l.kind === 'river' || l.kind === 'lake') continue;
    const [x, z] = curbPoint(l.x, l.z); out.push({ name: l.name, x, z });
  }
  return (JOB.places = out.concat(doorsNear(D.x, D.z, 260, 680, 6)));
}
function jobMarks() {   // a beam of light and a ring where to go, and an arrow over your head pointing to it
  if (JOB.fx) return JOB.fx;
  const mat = (o) => new THREE.MeshBasicMaterial({ color: '#ffc53d', transparent: true, depthWrite: false, fog: false, ...o });
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 70, 14, 1, true), mat({ opacity: 0.28, side: THREE.DoubleSide }));
  beam.position.y = 35;
  const ring = new THREE.Mesh(new THREE.RingGeometry(1.5, 2.1, 40).rotateX(-Math.PI / 2), mat({ opacity: 0.7 }));
  ring.position.y = 0.06;
  const mark = new THREE.Group(); mark.add(beam, ring);
  const sh = new THREE.Shape([[0, 0.5], [0.34, 0.02], [0.13, 0.02], [0.13, -0.36], [-0.13, -0.36], [-0.13, 0.02], [-0.34, 0.02]].map(([x, y]) => new THREE.Vector2(x, y)));
  const arrow = new THREE.Mesh(new THREE.ShapeGeometry(sh).rotateX(Math.PI / 2 + 0.55), mat({ opacity: 0.95, depthTest: false, side: THREE.DoubleSide }));
  for (const o of [beam, ring, arrow]) o.renderOrder = 14;
  mark.visible = arrow.visible = false; scene.add(mark, arrow);
  return (JOB.fx = { mark, arrow, ring, mats: [beam.material, ring.material, arrow.material] });
}
function jobBox() {   // the parcel: a cardboard box with a red band
  if (JOB.box) return JOB.box;
  const g = new THREE.Group();
  g.add(new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.2, 0.28), new THREE.MeshLambertMaterial({ color: '#b98a57' })));
  g.add(new THREE.Mesh(new THREE.BoxGeometry(0.27, 0.205, 0.07), new THREE.MeshLambertMaterial({ color: '#c8322b' })));
  g.traverse((o) => { o.renderOrder = 12; o.castShadow = true; });
  return (JOB.box = g);
}
function jobDesks() {
  if (JOB.desks) return JOB.desks;
  // Stencilled collection points stay flush with the paving and keep the interaction area clear.
  JOB.desks = JOB_DESKS.map(D => {
    const canvas=document.createElement('canvas'); canvas.width=512; canvas.height=256;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='#363e40'; ctx.fillRect(0,0,512,256);
    ctx.strokeStyle=D.col; ctx.lineWidth=7; ctx.strokeRect(9,9,494,238);
    ctx.fillStyle='#f4ead6'; ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.font='bold 65px "Noto Sans Gujarati",sans-serif';
    ctx.fillText(D.kind==='food'?'ઓર્ડર':'પાર્સલ',256,91);
    ctx.font='bold 42px sans-serif'; ctx.fillText(D.kind==='food'?'FOOD PICKUP':'JANMARG COURIER',256,179);
    const map=new THREE.CanvasTexture(canvas); map.colorSpace=THREE.SRGBColorSpace; map.anisotropy=textureFiltering;
    const plaque=new THREE.Mesh(new THREE.PlaneGeometry(1.30,.65).rotateX(-Math.PI/2),new THREE.MeshStandardMaterial({map,roughness:.83}));
    plaque.position.y=.063; plaque.renderOrder=14;
    const ring=new THREE.Mesh(new THREE.RingGeometry(1.07,1.13,48).rotateX(-Math.PI/2),
      new THREE.MeshBasicMaterial({color:D.col,transparent:true,opacity:.50,depthWrite:false}));
    ring.position.y=.058; ring.renderOrder=14;
    const g=new THREE.Group(); g.add(plaque,ring); g.position.set(D.x,0,D.z); g.visible=false; scene.add(g); return g;
  });
  return JOB.desks;
}
const deskNear = (P) => JOB_DESKS.find((D) => Math.hypot(P.x - D.x, P.z - D.z) < 2.0);
function brtsNearest(x, z) { let best = null, bd = 1e9; if (TR && TR.brts) for (const s of TR.brts.stations) { const d = Math.hypot(s.x - x, s.z - z); if (d < bd) { bd = d; best = s; } } return best; }
function jobTarget() {
  const J = JOB.cur; if (!J) return null;
  if (J.phase === 'pick') { const s = J.st; return { x: s.x + s.fx * 1.9, z: s.z + s.fz * 1.9 }; }
  if (J.phase === 'station') return J.A;
  if (J.phase === 'bus') return J.B || J.A;
  return J.to;
}
const jobFare = (d, extra = 0) => Math.max(60, Math.round((50 + extra + d * 0.16) / 10) * 10);
const jobClock = (d) => Math.round(d * 1.35 / 3.6 + 30);   // a brisk walk with its corners, and half a minute in hand
function jobStart(D) {
  if (D.kind === 'food') {
    if (!MKC.stalls.length) return;
    const st = MKC.stalls[(Math.random() * MKC.stalls.length) | 0], P = jobPlaces(), to = P[(Math.random() * P.length) | 0];
    const d = Math.hypot(to.x - D.x, to.z - D.z);
    JOB.cur = { kind: 'food', st, what: titleCase(st.en), to, phase: 'pick', t: 0, T: jobClock(d), fare: jobFare(d) };
    toast(`Order! Collect the ${JOB.cur.what} from its stall`);
  } else {
    const A = brtsNearest(D.x, D.z); if (!A) { toast('The buses are not running yet: try again in a moment'); return; }
    JOB.cur = { kind: 'bus', what: 'Parcel', A, phase: 'station', t: 0 };
    toast(`Courier job! Take a Janmarg bus from ${A.n}`);
  }
  sndTone(660, 880, 0.12, 'triangle', 0.08); jobUI(true);
}
function jobCarry(to, msg) {   // you have the parcel: the clock starts
  const J = JOB.cur, F = walkFocus(), d = Math.hypot(to.x - F.x, to.z - F.z);
  Object.assign(J, { to, phase: 'go', t: 0, T: jobClock(d), fare: J.fare || jobFare(d, J.kind === 'bus' ? 90 : 0) });
  WALK.holder.add(jobBox());
  toast(`${msg}: ${fmtClock(J.T)} on the clock`); sndTone(660, 880, 0.12, 'triangle', 0.08); jobUI(true);
}
function jobClear() {
  JOB.cur = null; if (JOB.box) JOB.box.removeFromParent();
  if (JOB.fx) JOB.fx.mark.visible = JOB.fx.arrow.visible = false;
  jobUI(true);
}
function jobCancel() { if (!JOB.cur) return; jobClear(); toast('Job cancelled'); }
function jobDone() {
  const J = JOB.cur, left = J.T - J.t, late = left < 0;
  const tip = late ? 0 : Math.round(J.fare * 0.6 * left / J.T / 10) * 10, pay = late ? Math.round(J.fare / 20) * 10 : J.fare + tip;
  addCash(pay); ACC.pf.jobs = (ACC.pf.jobs || 0) + 1; saveProfile();
  hudPop(late ? 'Late delivery' : 'Delivered!', 'area');
  toast(late ? `Late! The customer paid half: ${fmtINR(pay)}` : tip ? `Delivered! ${fmtINR(J.fare)} + ${fmtINR(tip)} tip` : `Delivered! ${fmtINR(J.fare)}`);
  jobClear();
}
const fmtClock = (t) => { const s = Math.max(0, Math.ceil(t)); return `${(s / 60) | 0}:${String(s % 60).padStart(2, '0')}`; };
function jobPrompt() {
  const W = WALK, P = W.P, J = JOB.cur;
  if (J && J.phase === 'go' && J.inR) return W.mode === 'walk' ? `Stop here to hand over the <b>${J.what}</b>` : `<b>Brake</b> and stop on the ring to hand over the <b>${J.what}</b>`;
  if (W.ride || W.seat || !MKC.meshes) return '';
  if (!J) { const D = W.mode === 'walk' && !W.food && deskNear(P); return D ? D.say : ''; }
  if (J.kind === 'food' && W.mode === 'walk' && mkStallNear(P) === J.st) return J.phase === 'pick' ? `<b>E</b> collect the order: <b>${J.what}</b>` : `Take it to <b>${J.to.name}</b>`;
  return '';
}
function jobAct() {
  const W = WALK, P = W.P; if (W.ride || W.seat || W.mode !== 'walk') return false;
  const J = JOB.cur, D = !J && !W.food && MKC.meshes && deskNear(P);
  if (D) { jobStart(D); return true; }
  if (J && J.phase === 'pick' && mkStallNear(P) === J.st) { jobCarry(J.to, `Take it to ${J.to.name}`); return true; }
  return false;
}
function busNextStop(R) {   // the stop after the one the bus is at (or last left)
  const p = R.pose, tr = R.nx && R.nx.tr; if (!p || !tr || !tr.bay) return null;
  let nk = p.k + 1; while (nk < tr.bay.length && tr.bay[nk] < 0) nk++;
  return nk < tr.bay.length ? TR.brts.stations[tr.bay[nk] >> 2] : null;
}
function stepJob(dt) {
  const W = WALK, P = W.P, J = JOB.cur;
  const near = MKC.meshes && Math.hypot(P.x - JOB_DESKS[0].x, P.z - JOB_DESKS[0].z) < 220;
  if (near || JOB.desks) for (const g of jobDesks()) {
    g.visible = !!(near && !J); if (!g.visible) continue;
    g.position.y = groundAt(g.position.x, g.position.z, P.y);
  }
  if (!J) return;
  if (J.kind === 'bus') {
    const R = W.ride;
    if (J.phase === 'station' && R && R.kind === 'bus' && R.phase === 'ride' && R.pose) {   // on board: the conductor's parcel
      J.B = busNextStop(R); J.phase = 'bus'; WALK.holder.add(jobBox());
      toast(J.B ? `The conductor hands you a parcel: get off at ${J.B.n}` : 'The conductor hands you a parcel: get off at the next stop'); jobUI(true);
    } else if (J.phase === 'bus' && !R) {   // off the bus: the address is near the stop it was meant for
      const B = J.B || brtsNearest(P.x, P.z), off = Math.hypot(P.x - B.x, P.z - B.z) > 80, doors = doorsNear(B.x, B.z, 180, 450, 4);
      const to = doors.length ? doors[(Math.random() * doors.length) | 0] : { name: `${B.n} BRTS`, x: B.x + B.ux * 34, z: B.z + B.uz * 34 };
      jobCarry(to, off ? `Wrong stop! The parcel is for ${to.name}, near ${B.n}` : `Take the parcel to ${to.name}`);
    }
  }
  const F = jobMarks(), T = jobTarget(), foc = walkFocus();
  if (J.phase === 'go' || J.phase === 'bus') {
    if (J.phase === 'go') J.t += dt;
    const box = JOB.box;   // in your hands on foot; on the back of a cycle or scooter; on the seat of an auto
    if (W.mode === 'walk') box.position.set(0.4, 1.0, 0); else if (W.mode === 'auto') box.position.set(0.15, 0.95, 0.42); else box.position.set(-0.62, 0.86, 0);
    if (J.phase === 'go') {   // you hand it over by stopping on the ring: riding or running through it doesn't count
      J.inR = !W.ride && Math.hypot(P.x - T.x, P.z - T.z) < JOB_STOP_R;
      const sp = J.lp ? Math.hypot(P.x - J.lp[0], P.z - J.lp[1]) / Math.max(dt, 1e-3) : 99; J.lp = [P.x, P.z];   // how fast you are really going
      J.hold = J.inR && sp < 0.35 ? (J.hold || 0) + dt : 0;
      if (J.hold > 0.45) { jobDone(); return; }
    }
  }
  const col = J.kind === 'bus' && J.phase !== 'go' ? '#4cc3ff' : '#ffc53d';
  for (const m of F.mats) m.color.set(col);
  F.mark.visible = true; F.mark.position.set(T.x, groundAt(T.x, T.z, (foc.y || P.y || 0) + 1), T.z);
  F.ring.material.opacity = J.inR ? 0.95 : 0.45 + 0.3 * Math.sin(performance.now() / 260);   // solid while you're on it
  const dx = T.x - foc.x, dz = T.z - foc.z, dd = Math.hypot(dx, dz);
  F.mats[0].opacity = 0.28 * smoothstep(5, 18, dd);   // the beam is for finding the place: close by, only the ring
  F.arrow.visible = dd > 6 && !W.ride;
  if (F.arrow.visible) { F.arrow.position.set(P.x, (P.y || 0) + (W.mode === 'walk' ? 2.3 : 2.5), P.z); F.arrow.rotation.set(0, Math.atan2(dx, dz), 0); }
  if ((JOB.uiT -= dt) <= 0) { JOB.uiT = 0.25; jobUI(); }
}
function jobUI(force) {
  let e = $('job');
  if (!e) {
    e = document.createElement('div'); e.id = 'job'; e.innerHTML = '<span class="k"></span><span class="t"></span><button type="button" aria-label="Cancel the job">✕</button>';
    e.querySelector('button').onclick = (ev) => { ev.stopPropagation(); jobCancel(); };
    document.body.appendChild(e);
  }
  const J = JOB.cur; e.classList.toggle('show', !!J && WALK.on); if (!J) return;
  const T = jobTarget(), F = walkFocus(), m = Math.round(Math.hypot(T.x - F.x, T.z - F.z));
  const dist = m >= 1000 ? (m / 1000).toFixed(1) + ' km' : m + ' m', K = e.querySelector('.k'), X = e.querySelector('.t');
  e.classList.toggle('bus', J.kind === 'bus' && J.phase !== 'go');
  if (J.phase !== 'go') {
    e.classList.remove('late', 'hurry');
    if (J.phase === 'pick') { K.textContent = 'Order'; X.innerHTML = `Collect the <b>${J.what}</b> · ${dist}`; }
    else if (J.phase === 'station') { K.textContent = 'Courier'; X.innerHTML = `Take a Janmarg bus from <b>${J.A.n}</b> · ${dist}`; }
    else { K.textContent = 'Courier'; X.innerHTML = J.B ? `Get off at <b>${J.B.n}</b> · ${dist}` : 'Get off at the next stop'; }
    return;
  }
  const left = J.T - J.t;
  K.textContent = left < 0 ? 'Late' : fmtClock(left);
  X.innerHTML = m < 25 ? `<b>Stop on the ring</b> to hand over the ${J.what} · ${dist}` : `<b>${J.what}</b> to <b>${J.to.name}</b> · ${dist}`;
  e.classList.toggle('late', left < 0); e.classList.toggle('hurry', left >= 0 && left < 20);
}
// Manek Chowk on the map's go-straight-to list: you arrive at the market's south end, looking up the aisle
let LOVE_AT = null, MANEK = { spawn: [1394.3, 1302.5], face: [1393.6, 1278] };   // where the I love Amdavad sign stands and the way it reads (players start in front of it)
function loveSign(x, z, fx, fz, ux, uz) {
  // Purpose-drawn enamel letters. Local outlines keep the landmark available on
  // slow connections and the oblique sides have the thickness of a built sculpture.
  const shapes={
    I:[[0,0],[.43,0],[.43,1],[0,1]],
    A:[[0,0],[.36,1],[.59,1],[.95,0],[.72,0],[.64,.23],[.31,.23],[.23,0]],
    M:[[0,0],[0,1],[.22,1],[.52,.52],[.82,1],[1.04,1],[1.04,0],[.82,0],[.82,.63],[.52,.19],[.22,.63],[.22,0]],
    V:[[0,1],[.24,1],[.48,.28],[.72,1],[.95,1],[.60,0],[.36,0]],
  };
  const path=(points,hole=false)=>{
    const p=hole ? new THREE.Path() : new THREE.Shape();
    points.forEach(([a,b],i)=>i?p.lineTo(a,b):p.moveTo(a,b)); p.closePath(); return p;
  };
  const letter=ch=>{
    if (ch==='D') {
      const p=new THREE.Shape(); p.moveTo(0,0); p.lineTo(.42,0); p.bezierCurveTo(1.11,0,1.11,1,.42,1);
      p.lineTo(0,1); p.closePath();
      const cut=new THREE.Path(); cut.moveTo(.22,.20); cut.lineTo(.22,.8); cut.lineTo(.41,.8); cut.bezierCurveTo(.82,.8,.82,.2,.41,.2);
      cut.closePath(); p.holes.push(cut); return p;
    }
    if (ch==='♥') {
      const h=new THREE.Shape(); h.moveTo(.5,.03); h.bezierCurveTo(.37,.19,-.07,.48,0,.76);
      h.bezierCurveTo(.05,1.04,.35,1.05,.5,.84); h.bezierCurveTo(.65,1.05,.95,1.04,1,.76);
      h.bezierCurveTo(1.07,.48,.63,.19,.5,.03); return h;
    }
    const sh=path(shapes[ch]);
    if(ch==='A') sh.holes.push(path([[.37,.40],[.57,.40],[.47,.72]],true));
    return sh;
  };
  const parts=[], Wmax=1.70, depth=.42;
  const colors=['#f3eee0','#bb3634','#c8613d','#d59546','#3d8479','#d9aa51','#3c6980','#bc6c50','#43827e'];
  let pen=0;
  for(const [i,ch] of Array.from('I♥AMDAVAD').entries()){
    const g=new THREE.ExtrudeGeometry(letter(ch),{depth:depth/Wmax,curveSegments:10,bevelEnabled:true,bevelThickness:.018,bevelSize:.012,bevelSegments:2});
    g.scale(Wmax,Wmax,Wmax); g.computeBoundingBox();
    const width=g.boundingBox.max.x-g.boundingBox.min.x;
    g.translate(pen-g.boundingBox.min.x,.45,-depth*.5); pen+=width+.11;
    const col=new THREE.Color(colors[i]), rgb=[], ns=g.attributes.normal;
    for(let j=0;j<ns.count;j++){const accent=.71+.29*Math.abs(ns.getZ(j)); rgb.push(col.r*accent,col.g*accent,col.b*accent);}
    g.setAttribute('color',new THREE.Float32BufferAttribute(rgb,3)); parts.push(g);
  }
  const width=pen-.11;
  const sculpture=mergeGeometries(parts); parts.forEach(g=>g.dispose()); sculpture.translate(-width/2,0,0);
  const groupSign=new THREE.Group(); groupSign.name='I Love Amdavad';
  groupSign.position.set(x,0,z); groupSign.rotation.y=Math.atan2(fx,fz);
  const enamel=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.36,metalness:.22,emissive:0xffffff,emissiveIntensity:0});
  enamel.userData.glow=.31; NIGHT_GLOW.push(enamel);
  const prev=enamel.onBeforeCompile; enamel.onBeforeCompile=function(sh,r){
    prev.call(this,sh,r); sh.fragmentShader=sh.fragmentShader.replace('vec3 totalEmissiveRadiance = emissive;', 'vec3 totalEmissiveRadiance = emissive * vColor;');
  };
  enamel.customProgramCacheKey=()=>'river-enamel';
  groupSign.add(new THREE.Mesh(sculpture,enamel));
  const stone=hook(new THREE.MeshStandardMaterial({color:'#a69b87',roughness:.69}),{fColor:'diffuseColor.rgb *= .92 + .15*vnoise(mod(vWPos.xz*68.,1024.));'});
  const band=new THREE.MeshStandardMaterial({color:'#504d47',roughness:.46,metalness:.12});
  for(const [w,h,d,y,m] of [[width+1.18,.105,1.33,.0525,stone],[width+.87,.285,1.18,.2475,band],[width+1.02,.065,1.23,.4225,stone]]){
    const block=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),m); block.position.y=y; groupSign.add(block);
  }
  const cv=document.createElement('canvas'); cv.width=1536; cv.height=100;
  const ctx=cv.getContext('2d'); ctx.fillStyle='#353c3c'; ctx.fillRect(0,0,1536,100); ctx.textAlign='center'; ctx.textBaseline='middle';
  ctx.fillStyle='#e8d5ac'; ctx.font='600 55px "Noto Sans Gujarati","Gujarati Sangam MN",sans-serif'; ctx.fillText('સાબરમતી રિવરફ્રન્ટ   •   S A B A R M A T I   R I V E R F R O N T',768,54,1470);
  const tex=new THREE.CanvasTexture(cv); tex.colorSpace=THREE.SRGBColorSpace; tex.anisotropy=textureFiltering;
  const inscription=new THREE.Mesh(new THREE.PlaneGeometry(5.2,.24),new THREE.MeshStandardMaterial({map:tex,roughness:.64}));
  inscription.position.set(0,.25,.592); groupSign.add(inscription);
  groupSign.traverse(m=>{if(m.isMesh){m.renderOrder=10;m.castShadow=true;m.receiveShadow=true;}});
  group.ground.add(groupSign); RIVER_FINE.push(groupSign);
  PROP_COL.box.push([x,z,ux,uz,(width+1.18)/2,.665,2.3]); WCOL.stale=true;
}
function lampGeo() {
  const T = new TGeo(), c = [1, 1, 1], k = [0, 0, 0, 0];
  T.prism(0, 0, 1, 0, [[0.09, 0], [0.045, 0.078], [-0.045, 0.078], [-0.09, 0], [-0.045, -0.078], [0.045, -0.078]], 0, 5.2, c, k);
  T.box(0.45, 0, 1, 0, 0.55, 0.2, 4.95, 5.25, c, k, 63);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(T.p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(T.n, 3));
  g.setIndex(T.i); return g;
}
// Vasna Barrage (gated, road on top) and the rubber-dam barrage-cum-bridge at Acher that closes the channel upstream
function buildBarrages(R, out) {
  const B = new TGeo(), con = lin('#c9c3b8'), steel = lin('#4f5c63'), rub = lin('#2b2d2f'), k0 = [0, 0, 0, 0];
  for (const b of R.barrages) {
    const dx = b.b[0] - b.a[0], dz = b.b[1] - b.a[1], L = Math.hypot(dx, dz), ux = dx / L, uz = dz / L;
    const at = (t) => [b.a[0] + ux * t, b.a[1] + uz * t];
    if (b.kind === 'vasna') {
      const N = Math.max(8, Math.round(L / 17.5)), sp = L / N;
      for (let i = 0; i <= N; i++) { const [x, z] = at(i * sp); B.box(x, z, ux, uz, 1.4, 7.5, R.wy - 0.6, 6.2, con, k0); }
      for (let i = 0; i < N; i++) {
        const [x, z] = at((i + 0.5) * sp);
        B.box(x, z, ux, uz, sp / 2 - 1.4, 0.35, R.wy - 0.3, 1.3, steel, k0);                  // gate leaf
        B.box(x, z, ux, uz, sp / 2 - 1.4, 0.6, 9.6, 10.4, steel, k0, 1 | 2 | 16 | 32);        // hoist girder
      }
      const [cx, cz] = at(L / 2);
      B.box(cx + -uz * -4.5, cz + ux * -4.5, ux, uz, L / 2 + 2, 3.6, 5.4, 6.2, con, k0);    // road deck
      B.box(cx, cz, ux, uz, L / 2, 6.0, R.wy - 0.6, R.wy - 0.1, con, k0, 16);               // sill / apron
    } else {
      const N = Math.max(6, Math.round(L / 32)), sp = L / N, vx = -uz, vz = ux;
      for (let i = 0; i <= N; i++) { const [x, z] = at(i * sp); B.box(x, z, ux, uz, 1.0, 6.0, R.wy - 0.6, 1.2, con, k0); }
      for (let i = 0; i < N; i++) {   // inflated rubber membrane, crest just above the upstream water
        const t0 = i * sp + 1.0, t1 = (i + 1) * sp - 1.0;
        const prof = [[-3.6, R.wy], [-2.2, -1.6], [-1.0, 0.05], [0.2, 0.35], [1.2, -0.4], [2.2, R.wy]];
        for (let q = 0; q < prof.length - 1; q++) {
          const [c0, y0] = prof[q], [c1, y1] = prof[q + 1];
          const [ax, az] = at(t0), [bx, bz] = at(t1);
          const nx_ = -(y1 - y0), ny_ = (c1 - c0), nl = Math.hypot(nx_, ny_);
          B.quad([ax + vx * c0, y0, az + vz * c0], [bx + vx * c0, y0, bz + vz * c0], [bx + vx * c1, y1, bz + vz * c1], [ax + vx * c1, y1, az + vz * c1],
            [vx * nx_ / nl, ny_ / nl, vz * nx_ / nl], rub, k0);
        }
      }
    }
  }
  out.push(...B.tiles(RIVERMAT, [R.wy - 1, 11]));
}

// ---------------------------------------------------------------- Ahmedabad Metro
// Twin single-track U-girders on single-column piers with hammerhead caps, two-level elevated stations
// (concourse below, side platforms above), street entrances for the four underground stations, tunnel portals
// at the two ramps, and trains running to the GTFS timetable on the left-hand track.
const TRACK = 2.35, GW = 4.65, SOFF = 2.3;
let METRO = null;
function corridorS(C) {
  const P = C.pts, n = P.length / 2, s = new Float32Array(n);
  for (let j = 1; j < n; j++) s[j] = s[j - 1] + Math.hypot(P[j * 2] - P[j * 2 - 2], P[j * 2 + 1] - P[j * 2 - 1]);
  return s;
}
function nearestIdx(P, x, z) {
  let bi = 0, bd = 1e18;
  for (let j = 0; j < P.length / 2; j++) { const d = (P[j * 2] - x) ** 2 + (P[j * 2 + 1] - z) ** 2; if (d < bd) { bd = d; bi = j; } }
  return [bi, Math.sqrt(bd)];
}
function buildMetro() {
  const M = TR && TR.metro; if (!M) return;
  const T = new TGeo(), pre = prepTrains(M), XO = metroCrossovers(pre);
  const conc = lin('#cdc7bc'), concD = lin('#bdb7ac');
  const ELEV = M.stations.filter((s) => !s.ug);
  const stOf = (s) => (s.corr === 'red' && s.id === 'GMRCL_OLD_HIGH_COURT') ? 'over' : 'full';
  // ---- viaduct
  for (const C of M.corr) {
    const P = C.pts, n = P.length / 2, s = corridorS(C);
    // crossover zones on this corridor (corridor distance): the twin troughs open into one deck there
    const gaps = [];
    for (const [r, s0, s1] of XO) {
      const a0 = routeAt(r, s0 - 5, { ..._ta }), a1 = routeAt(r, s1 + 5, { ..._ta });
      const [i0, d0] = nearestIdx(P, a0.x, a0.z), [i1, d1] = nearestIdx(P, a1.x, a1.z);
      if (d0 < 8 && d1 < 8) gaps.push([Math.min(s[i0], s[i1]), Math.max(s[i0], s[i1])]);
    }
    // points inside an elevated station on this level are left to the station structure
    const inSt = new Uint8Array(n);
    for (const st of ELEV) {
      for (let j = 0; j < n; j++) {
        const dx = P[j * 2] - st.x, dz = P[j * 2 + 1] - st.z;
        if (Math.abs(dx * st.ux + dz * st.uz) < st.L / 2 - 1 && Math.abs(-dx * st.uz + dz * st.ux) < 3 && Math.abs(C.rl[j] - st.rl) < 1.5) inSt[j] = 1;
      }
    }
    let j = 0;
    while (j < n) {
      if (C.ug[j] || inSt[j] || C.rl[j] < 1.3) { j++; continue; }   // below 1.3 m the line runs at grade (ballast track)
      let e = j; while (e < n && !C.ug[e] && !inSt[e] && C.rl[e] >= 1.3) e++;
      // decimate straight, evenly graded stretches
      const keep = [j]; let last = j;
      for (let q = j + 1; q < e - 1; q++) {
        const h0 = Math.atan2(P[last * 2 + 3] - P[last * 2 + 1], P[last * 2 + 2] - P[last * 2]);
        const h1 = Math.atan2(P[q * 2 + 3] - P[q * 2 + 1], P[q * 2 + 2] - P[q * 2]);
        let dh = Math.abs(h1 - h0); if (dh > Math.PI) dh = 2 * Math.PI - dh;
        const curv = Math.abs(C.rl[q + 1] - 2 * C.rl[q] + C.rl[q - 1]);
        const edge = gaps.some(([g0, g1]) => (s[last] < g0) !== (s[q + 1] < g0) || (s[last] < g1) !== (s[q + 1] < g1));
        if (dh > 0.008 || curv > 2e-3 || s[q] - s[last] > 24 || edge) { keep.push(q); last = q; }
      }
      if (e - 1 > j) keep.push(e - 1);
      const Q = new Float32Array(keep.length * 2), rl = keep.map((q) => C.rl[q]), ss = keep.map((q) => s[q]);
      keep.forEach((q, i) => { Q[i * 2] = P[q * 2]; Q[i * 2 + 1] = P[q * 2 + 1]; });
      viaductRun(T, Q, rl, ss, conc, concD, gaps);
      j = e;
    }
  }
  // ---- piers
  for (const [x, z, ux, uz, top, base] of M.piers) {
    const capB = top - 2.1;
    const r = 0.95, poly = []; for (let i = 0; i < 12; i++) { const a = (i / 12) * Math.PI * 2; poly.push([Math.cos(a) * r, Math.sin(a) * r * 1.15]); }
    T.prism(x, z, ux, uz, poly, base, capB + 0.2, concD, [0, 0, 0, 0], false);
    T.prism(x, z, ux, uz, [[-1.1, -1.7], [1.1, -1.7], [1.1, 1.7], [-1.1, 1.7]], capB, capB + 0.7, conc, [0, 0, 0, 0], false);
    // hammerhead: widens from the column to carry both girders
    const vx = -uz, vz = ux, Pt = (a, c, y) => [x + ux * a + vx * c, y, z + uz * a + vz * c];
    for (const sg of [1, -1]) {
      T.quad(Pt(-1.1, 1.7 * sg, capB + 0.7), Pt(1.1, 1.7 * sg, capB + 0.7), Pt(1.1, 4.7 * sg, top - 0.5), Pt(-1.1, 4.7 * sg, top - 0.5), [0, -0.6, 0], conc);
      T.quad(Pt(-1.1, 4.7 * sg, top - 0.5), Pt(1.1, 4.7 * sg, top - 0.5), Pt(1.1, 4.7 * sg, top), Pt(-1.1, 4.7 * sg, top), [vx * sg, 0, vz * sg], conc);
      T.quad(Pt(sg * 1.1, -1.7, capB + 0.7), Pt(sg * 1.1, 1.7, capB + 0.7), Pt(sg * 1.1, 1.7, top), Pt(sg * 1.1, -1.7, top), [ux * sg, 0, uz * sg], conc);
      T.quad(Pt(sg * 1.1, 1.7, capB + 0.7), Pt(sg * 1.1, 4.7, top - 0.5), Pt(sg * 1.1, 4.7, top), Pt(sg * 1.1, 1.7, top), [ux * sg, 0, uz * sg], conc);
      T.quad(Pt(sg * 1.1, -1.7, capB + 0.7), Pt(sg * 1.1, -4.7, top - 0.5), Pt(sg * 1.1, -4.7, top), Pt(sg * 1.1, -1.7, top), [ux * sg, 0, uz * sg], conc);
    }
    T.quad(Pt(-1.1, -4.7, top), Pt(1.1, -4.7, top), Pt(1.1, 4.7, top), Pt(-1.1, 4.7, top), [0, 1, 0], conc);
  }
  // ---- stations
  const blueOHC = M.stations.find((s) => s.id === 'GMRCL_OLD_HIGH_COURT' && s.corr === 'blue');
  for (const st of M.stations) {
    const col = lin(COLS[st.lines.find((l) => l === st.corr) || st.lines[0]] || '#888');
    if (st.ug) ugEntrances(T, st, col); else stationBox(T, st, col, stOf(st), stOf(st) === 'over' ? blueOHC : null);
  }
  // ---- tunnel portals of the Blue Line (west ramp by the river, east ramp before Apparel Park)
  for (const [x, z, ux, uz] of M.portals) portal(T, x, z, ux, uz);
  for (const m of T.tiles(MET, [-1, 32])) group.ground.add(m);
  // ---- minimap
  for (const C of M.corr) {
    const P = C.pts; mapCtx.strokeStyle = C.col; mapCtx.lineWidth = 2;
    let ug = -1;
    for (let j = 0; j < P.length / 2; j++) {
      if (C.ug[j] !== ug) { if (j) mapCtx.stroke(); mapCtx.beginPath(); mapCtx.setLineDash(C.ug[j] ? [3, 3] : []); ug = C.ug[j]; const [mx, mz] = mapXY(P[j * 2], P[j * 2 + 1]); mapCtx.moveTo(mx, mz); continue; }
      const [mx, mz] = mapXY(P[j * 2], P[j * 2 + 1]); mapCtx.lineTo(mx, mz);
    }
    mapCtx.stroke(); mapCtx.setLineDash([]);
  }
  buildCrossovers(XO);
  buildDepot(M, pre);
  initTrains(M, pre);
  buildRouteOverlay(M);
}
// city-scale route map: line-coloured ribbons over the viaducts (dashed where the Blue Line runs underground),
// screen-constant width, shown when zoomed out
const ROUTE_U = { uW: { value: 8 } };
const ROUTE_MAT = new THREE.ShaderMaterial({
  uniforms: ROUTE_U, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
  vertexShader: `attribute float aSide; attribute vec2 aNrm; attribute vec3 aCol; attribute float aS; attribute float aUg;
    uniform float uW; varying vec3 vCol; varying float vS; varying float vUg;
    void main() { vCol = aCol; vS = aS; vUg = aUg; vec3 p = position + vec3(aNrm.x, 0.0, aNrm.y) * aSide * uW * mix(1.0, 0.7, aUg);
      gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0); }`,
  fragmentShader: `varying vec3 vCol; varying float vS; varying float vUg; uniform float uW;
    void main() { if (vUg > 0.5 && fract(vS / (uW * 5.0)) > 0.55) discard; gl_FragColor = vec4(vCol, 1.0); }`,
});
const ROUTE_MESHES = [];
function buildRouteOverlay(M) {
  for (const C of M.corr) {
    const P = C.pts, n = P.length / 2, [N, ML] = lnormals(P), s = corridorS(C);
    const pos = [], side = [], nrm = [], col = [], ss = [], ug = [], idx = [];
    const c = new THREE.Color(C.col); const cc = [c.r, c.g, c.b]; c.convertLinearToSRGB(); const sc = [c.r, c.g, c.b];
    for (let j = 0; j < n; j++) {
      const y = C.ug[j] ? 0.5 : Math.max(0.5, C.rl[j] + 1.2);
      for (const sd of [1, -1]) { pos.push(P[j * 2], y, P[j * 2 + 1]); side.push(sd); nrm.push(N[j * 2] * ML[j], N[j * 2 + 1] * ML[j]); col.push(...sc); ss.push(s[j]); ug.push(C.ug[j]); }
      if (j) { const b = j * 2 - 2; idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('aSide', new THREE.Float32BufferAttribute(side, 1));
    g.setAttribute('aNrm', new THREE.Float32BufferAttribute(nrm, 2)); g.setAttribute('aCol', new THREE.Float32BufferAttribute(col, 3));
    g.setAttribute('aS', new THREE.Float32BufferAttribute(ss, 1)); g.setAttribute('aUg', new THREE.Float32BufferAttribute(ug, 1));
    g.setIndex(idx);
    const m = new THREE.Mesh(g, ROUTE_MAT); m.frustumCulled = false; m.renderOrder = 20; m.visible = false;
    group.ground.add(m); ROUTE_MESHES.push(m);
  }
}
const COLS = { blue: '#1e63c8', red: '#d7262b', yellow: '#f2b705', violet: '#7d3cc2' };
// one elevated run of the twin U-girder viaduct
function viaductRun(T, Q, rl, ss, conc, concD, gaps = []) {
  const n = Q.length / 2; if (n < 2) return;
  const [N, ML] = lnormals(Q);
  const at = (j, v, y) => [Q[j * 2] + N[j * 2] * v * ML[j], y, Q[j * 2 + 1] + N[j * 2 + 1] * v * ML[j]];
  // section strips: [v0, h0, v1, h1, normal kind, kind]; h relative to rail level; 'g' = down to the ground on ramps
  const S = [];
  for (const t of [1, -1]) {
    S.push([t * GW, 'g', t * GW, 0.95, 'o' + t, 0]);
    S.push([t * GW, 0.95, t * (GW - 0.32), 0.95, 'u', 0]);
    S.push([t * (GW - 0.32), 0.95, t * (GW - 0.32), -0.55, 'o' + -t, 0]);
    S.push([t * 0.37, -0.55, t * 0.37, 0.95, 'o' + t, 0]);
    S.push([t * 0.37, 0.95, t * 0.05, 0.95, 'u', 0]);
    S.push([t * GW, -SOFF, t * 0.05, -SOFF, 'd', 0]);
  }
  S.push([GW - 0.32, -0.55, -(GW - 0.32), -0.55, 'u', 4]);
  for (const [v0, h0, v1, h1, nk, kind] of S) {
    let prev = null;
    for (let j = 0; j < n; j++) {
      const low = rl[j] - SOFF < 1.4;
      if (nk === 'd' && low) { prev = null; continue; }
      if (Math.abs(v0) < 0.5 && Math.abs(v1) < 0.5 && gaps.some(([g0, g1]) => ss[j] > g0 && ss[j] < g1)) { prev = null; continue; }   // no centre walls over a crossover
      const y0 = h0 === 'g' ? (low ? 0 : rl[j] - SOFF) : rl[j] + h0, y1 = rl[j] + h1;
      const A = at(j, v0, y0), B = at(j, v1, y1);
      let nrm;
      if (nk === 'u') nrm = [0, 1, 0]; else if (nk === 'd') nrm = [0, -1, 0];
      else { const sg = nk === 'o1' ? 1 : -1; nrm = [N[j * 2] * sg, 0, N[j * 2 + 1] * sg]; }
      const col = nk === 'd' ? concD : conc;
      const ia = T.v(...A, ...nrm, col, [kind, v0, ss[j], 0]), ib = T.v(...B, ...nrm, col, [kind, v1, ss[j], 0]);
      if (prev) {
        const [pa, pb] = prev;
        // wind each quad (pa, ia, ib, pb) so its face normal agrees with nrm
        const p = T.p, ex = p[ia * 3] - p[pa * 3], ey = p[ia * 3 + 1] - p[pa * 3 + 1], ez = p[ia * 3 + 2] - p[pa * 3 + 2];
        const fx = p[ib * 3] - p[pa * 3], fy = p[ib * 3 + 1] - p[pa * 3 + 1], fz = p[ib * 3 + 2] - p[pa * 3 + 2];
        const cx = ey * fz - ez * fy, cy = ez * fx - ex * fz, cz = ex * fy - ey * fx;
        if (cx * nrm[0] + cy * nrm[1] + cz * nrm[2] >= 0) T.i.push(pa, ia, ib, pa, ib, pb); else T.i.push(pa, ib, ia, pa, pb, ib);
      }
      prev = [ia, ib];
    }
  }
}
function stationBox(T, st, lcol, mode, avoid) {
  const { x, z, ux, uz, rl, L, W } = st, hl = L / 2, hw = W / 2, vx = -uz, vz = ux;
  const P = (a, c, y) => [x + ux * a + vx * c, y, z + uz * a + vz * c];
  const conc = lin('#d4cfc5'), panel = lin('#e4e1da'), glass = lin('#ffffff'), roof = lin('#eceeef'), dark = lin('#8f9399');
  const K = (k, v = 0) => [k, v, 0, 0];
  const box = (a, c, ha, hc, y0, y1, col, k = K(0), faces = 63) => T.box(x + ux * a + vx * c, z + uz * a + vz * c, ux, uz, ha, hc, y0, y1, col, k, faces);
  const blocked = (a, c) => {
    if (!avoid) return false;
    const [px, , pz] = P(a, c, 0), dx = px - avoid.x, dz = pz - avoid.z;
    return Math.abs(dx * avoid.ux + dz * avoid.uz) < avoid.L / 2 + 2 && Math.abs(-dx * avoid.uz + dz * avoid.ux) < avoid.W / 2 + 2;
  };
  const concY0 = rl - 6.3, concY1 = rl - 5.5, platY0 = rl - 1.4;
  // portal-frame columns from the street
  for (let a = -60; a <= 60; a += 12) for (const c of [-6.5, 6.5]) {
    if (blocked(a, c)) continue;
    box(a, c, 0.6, 0.6, 0, mode === 'over' ? platY0 : concY0, conc);
  }
  if (mode === 'full') {
    // Transverse headers land on the portal column grid. Services hang in
    // paired trays along the inside of the supports, above road clearance.
    for (let a=-60; a<=60; a+=12) {
      box(a,0,.31,Math.min(hw,7.4),concY0-.49,concY0,conc);
      for(const side of [-1,1]) box(a,side*6.5,.84,.78,concY0-.70,concY0-.48,panel);
    }
    for (const side of [-1,1]) box(0,side*5.3,hl-.55,.13,concY0-.61,concY0-.46,dark);
    box(0, 0, hl, hw, concY0, concY1, conc);                                    // concourse slab
    box(0, hw + 0.06, hl - 0.5, 0.06, concY0, concY1, lcol, K(0), 2);            // line-colour fascia
    box(0, -hw - 0.06, hl - 0.5, 0.06, concY0, concY1, lcol, K(0), 1);
    box(0, 0, hl - 9, hw - 0.6, concY1, platY0, glass, K(1));                   // glazed concourse
    for (const sg of [-1, 1]) box(sg * (hl - 9.5), 0, 0.5, hw - 0.4, concY1, platY0, panel, K(0), 4 | 8);
    for (const a of [-hl + 14, hl - 14]) for (const c of [-(hw - 3), hw - 3]) box(a, c, 6, 2.2, 0, concY0, panel); // stair / lift cores
  }
  box(0, 0, hl, 8.6, platY0, rl - 0.55, conc, K(0), 1 | 2 | 4 | 8 | 32);      // platform-level slab
  // track bed between the platforms (rails continue through)
  T.quad(P(-hl, -(GW - 0.32), rl - 0.55), P(hl, -(GW - 0.32), rl - 0.55), P(hl, GW - 0.32, rl - 0.55), P(-hl, GW - 0.32, rl - 0.55), [0, 1, 0], conc, [4, 0, 0, 0]);
  for (const sg of [-1, 1]) {
    // side platforms (top carries the tactile strip via aK.y = across offset)
    const c0 = sg * 3.95, c1 = sg * 8.4;
    T.quad(P(-hl + 2, c0, rl + 1.05), P(hl - 2, c0, rl + 1.05), P(hl - 2, c1, rl + 1.05), P(-hl + 2, c1, rl + 1.05), [0, 1, 0], conc, [3, 3.95 + 0.6, 0, 0]);
    // re-emit with per-vertex offsets so the yellow strip lands at the platform edge
    const iA = T.p.length / 3 - 4;
    for (let q = 0; q < 4; q++) T.k[(iA + q) * 4 + 1] = Math.abs((T.p[(iA + q) * 3] - x) * vx + (T.p[(iA + q) * 3 + 2] - z) * vz);
    T.quad(P(-hl + 2, c0, rl - 0.55), P(hl - 2, c0, rl - 0.55), P(hl - 2, c0, rl + 1.05), P(-hl + 2, c0, rl + 1.05), [-vx * sg, 0, -vz * sg], dark);
    box(0, sg * 8.55, hl - 2, 0.15, rl - 0.55, rl + 3.0, panel, K(0), sg > 0 ? 2 | 16 : 1 | 16);   // side screens
    for (let a = -60; a <= 60; a += 12) box(a, sg * 7.9, 0.22, 0.22, rl + 1.05, rl + 6.4, dark); // roof columns
  }
  for (const sg of [-1, 1]) for (const cs_ of [-1, 1]) {   // platform ends
    T.quad(P(sg * (hl - 2), cs_ * 3.95, rl - 0.55), P(sg * (hl - 2), cs_ * 8.4, rl - 0.55), P(sg * (hl - 2), cs_ * 8.4, rl + 1.05), P(sg * (hl - 2), cs_ * 3.95, rl + 1.05), [ux * sg, 0, uz * sg], conc);
  }
  // curved roof (double-sided), skylight along the crest
  const cs = [-10, -7.5, -5, -2.5, 0, 2.5, 5, 7.5, 10], yr = (c) => rl + 6.2 + 1.7 * (1 - (c / 10) ** 2);
  for (let i = 0; i < cs.length - 1; i++) {
    const c0 = cs[i], c1 = cs[i + 1], y0 = yr(c0), y1 = yr(c1), dn = Math.hypot(y1 - y0, c1 - c0);
    const nrm = [-vx * (y1 - y0) / dn, (c1 - c0) / dn, -vz * (y1 - y0) / dn];
    T.quad(P(-hl - 3, c0, y0), P(hl + 3, c0, y0), P(hl + 3, c1, y1), P(-hl - 3, c1, y1), nrm, roof, [2, (c0 + c1) / 2, 0, 0]);
  }
}
function ugEntrances(T, st, lcol) {
  const { ux, uz } = st;
  const panel = lin('#e2ded6'), glass = lin('#ffffff'), roof = lin('#d9dcdf');
  for (const [cx, cz] of st.ent || []) {   // positions chosen in the build: on open ground beside the road
    T.box(cx, cz, ux, uz, 5.2, 3.2, 0, 3.6, glass, [1, 0, 0, 0], 1 | 2 | 4 | 8);
    T.box(cx, cz, ux, uz, 5.9, 3.8, 3.6, 4.1, roof);
    T.box(cx, cz, ux, uz, 5.95, 3.85, 3.2, 3.6, lcol, [0, 0, 0, 0], 1 | 2 | 4 | 8);   // line-colour band
    T.box(cx + ux * 4.6, cz + uz * 4.6, ux, uz, 0.8, 3.4, 0, 3.6, panel, [0, 0, 0, 0], 1 | 2 | 4 | 8);
  }
}
function portal(T, x, z, ux, uz) {
  // headwall facing back along the ramp (−u), dark opening, wing walls along the approach
  const vx = -uz, vz = ux, P = (a, c, y) => [x + ux * a + vx * c, y, z + uz * a + vz * c];
  const con = lin('#c8c2b6');
  T.box(x + ux * 1.0, z + uz * 1.0, ux, uz, 1.0, 7.2, 0, 7.0, con);
  T.quad(P(-0.02, -4.9, 0), P(-0.02, 4.9, 0), P(-0.02, 4.9, 5.6), P(-0.02, -4.9, 5.6), [-ux, 0, -uz], con, [5, 0, 0, 0]);
  for (const sg of [-1, 1]) {
    for (let a = 0; a > -60; a -= 6) {
      const h0 = 7.0 * (1 + a / 70), h1 = 7.0 * (1 + (a - 6) / 70);
      T.quad(P(a, sg * 6.0, 0), P(a - 6, sg * 6.0, 0), P(a - 6, sg * 6.0, h1), P(a, sg * 6.0, h0), [vx * sg, 0, vz * sg], con);
      T.quad(P(a, sg * 5.4, 0), P(a - 6, sg * 5.4, 0), P(a - 6, sg * 5.4, h1), P(a, sg * 5.4, h0), [-vx * sg, 0, -vz * sg], con);
      T.quad(P(a, sg * 5.4, h0), P(a - 6, sg * 5.4, h1), P(a - 6, sg * 6.0, h1), P(a, sg * 6.0, h0), [0, 1, 0], con);
    }
  }
}

// ---------------------------------------------------------------- trains on the GTFS timetable
// Times run from the clock the time-of-day button stands for (morning 08:30, noon 12:30, golden hour 18:15,
// night 21:00, India Standard Time) at real speed; the service pattern (weekday / Saturday / Sunday) follows today's date.
const TOD_CLOCK = { morning: 8.5 * 3600, noon: 12.5 * 3600, golden: 18.25 * 3600, night: 21 * 3600 };
let TRAINS = null;
// ---- metro service: a train every few stations, each terminal turned back over a scissors crossover on the tail
// tracks beyond the platforms (arrive, run on to the siding while crossing to the other track, change ends, come
// back into the other platform, board, depart). Times are built so trains never meet: every service's round trip is
// a whole number of headways and the two N-S services share the trunk half a headway apart.
const MET_SYN = { 'GMRCL_LINE-1': { h: 2 }, 'GMRCL_LINE-3': { h: 4, ph: 0, ns: true }, 'GMRCL_LINE-4': { h: 4, ph: 0.5, ns: true } };
const TV = 22, TA = 1.0, TVY = 8, TAY = 0.6, TDW = 25, TLAY = 40, TREV = 15, TTAIL = 230, XO0 = 80, XO1 = 125, CAR = 22.6;
function runTime(D, V, a) { const da = V * V / (2 * a); return D >= 2 * da ? D / V + V / a : 2 * Math.sqrt(D / a); }
function runPos(t, D, V, a) {   // distance covered t seconds into an accelerate / cruise / brake run of length D
  const ta = V / a, da = V * V / (2 * a);
  if (D >= 2 * da) {
    const tc = (D - 2 * da) / V, T = 2 * ta + tc; t = clamp(t, 0, T);
    if (t <= ta) return 0.5 * a * t * t; if (t <= ta + tc) return da + V * (t - ta); const r = T - t; return D - 0.5 * a * r * r;
  }
  const tp = Math.sqrt(D / a); t = clamp(t, 0, 2 * tp);
  if (t <= tp) return 0.5 * a * t * t; const r = 2 * tp - t; return D - 0.5 * a * r * r;
}
function metroService(routes) {
  const R3 = routes.find((r) => r.id === 'GMRCL_LINE-3'), R4 = routes.find((r) => r.id === 'GMRCL_LINE-4');
  let div = 0;   // last station the two N-S services share (from APMC)
  if (R3 && R4) while (div + 1 < R3.st.length && div + 1 < R4.st.length && R3.st[div + 1][1] === R4.st[div + 1][1]) div++;
  const secT = (S, k) => runTime(Math.abs(S[k + 1] - S[k]), TV, TA) + TDW;
  let Hns = 0;
  if (R4 && div > 0) { const S = R4.st.map((q) => q[0]); let t = 0; for (let k = 0; k < div; k++) t += secT(S, k); Hns = MET_SYN['GMRCL_LINE-4'].h * t / div; }
  const svc = [];
  for (const r of routes) {
    const cfg = MET_SYN[r.id]; if (!cfg || !r.st || r.st.length < 2) continue;
    const S = r.st.map((q) => q[0]), n = S.length, Lr = r.s[r.n - 1], dv = cfg.ns ? div : 0, T = TRACK;
    const tA = Math.max(40, S[0] - TTAIL), tB = Math.min(Lr - 40, S[n - 1] + TTAIL);
    const xA = [S[0] - Math.min(XO0, (S[0] - tA) * 0.35), S[0] - Math.min(XO1, (S[0] - tA) * 0.55)];
    const xB = [S[n - 1] + Math.min(XO0, (tB - S[n - 1]) * 0.35), S[n - 1] + Math.min(XO1, (tB - S[n - 1]) * 0.55)];
    const segs = [], pad = []; let t = 0;
    const dwell = (s, d, v, p) => { if (p) pad.push(segs.length); segs.push({ t0: t, d, s0: s, v, run: false }); t += d; };
    const run = (s0, s1, V, a, v, x) => { const D = Math.abs(s1 - s0), d = runTime(D, V, a); segs.push({ t0: t, d, s0, sg: Math.sign(s1 - s0), D, V, a, v, x, run: true }); t += d; };
    dwell(S[0], TLAY, T, false);
    for (let k = 0; k < n - 1; k++) { run(S[k], S[k + 1], TV, TA, T); if (k + 1 < n - 1) dwell(S[k + 1], TDW, T, k + 1 > dv); }
    dwell(S[n - 1], TDW, T, false);
    run(S[n - 1], tB, TVY, TAY, T, [xB[0], xB[1], T, -T]);
    dwell(tB, TREV, -T, false);
    run(tB, S[n - 1], TVY, TAY, -T);
    dwell(S[n - 1], TLAY, -T, true);
    for (let k = n - 1; k > 0; k--) { run(S[k], S[k - 1], TV, TA, -T); if (k - 1 > 0) dwell(S[k - 1], TDW, -T, k - 1 > dv); }
    dwell(S[0], TDW, -T, false);
    run(S[0], tA, TVY, TAY, -T, [xA[0], xA[1], -T, T]);
    dwell(tA, TREV, T, false);
    run(tA, S[0], TVY, TAY, T);
    let H = Hns && cfg.ns ? Hns : 0;
    if (!H) { let q = 0; for (let k = 0; k < n - 1; k++) q += secT(S, k); H = cfg.h * q / (n - 1); }
    const N = Math.max(1, Math.ceil(t / H)), slack = N * H - t;
    if (slack > 0) { for (const q of pad) segs[q].d += slack / pad.length; let tt = 0; for (const sg of segs) { sg.t0 = tt; tt += sg.d; } t = tt; }
    svc.push({ r, segs, Tc: t, H, N, ph: (cfg.ph || 0) * H, ends: [[S[0], xA, tA], [S[n - 1], xB, tB]] });
  }
  return svc;
}
function prepTrains(M) {
  const routes = M.routes.map((r) => {
    const P = r.pts, n = P.length / 2, s = new Float32Array(n);
    for (let j = 1; j < n; j++) s[j] = s[j - 1] + Math.hypot(P[j * 2] - P[j * 2 - 2], P[j * 2 + 1] - P[j * 2 - 1]);
    const [N, ML] = lnormals(P);
    return { ...r, s, N, ML, n, col: new THREE.Color(COLS[r.line]) };
  });
  return { routes, svc: metroService(routes) };
}
const _ta = { x: 0, y: 0, z: 0, nx: 0, nz: 0, ug: 0, inb: 0 }, _tb = { x: 0, y: 0, z: 0, nx: 0, nz: 0, ug: 0, inb: 0 };
function routeAt(r, sv, o) {   // centreline point, rail level and (miter-scaled, interpolated) normal on a route
  const s = r.s; let lo = 0, hi = r.n - 1;
  sv = clamp(sv, 0, s[hi]);
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (s[m] <= sv) lo = m; else hi = m; }
  const f = (sv - s[lo]) / Math.max(1e-6, s[hi] - s[lo]), g = 1 - f, P = r.pts;
  o.x = P[lo * 2] * g + P[hi * 2] * f; o.z = P[lo * 2 + 1] * g + P[hi * 2 + 1] * f; o.y = r.rl[lo] * g + r.rl[hi] * f;
  o.nx = r.N[lo * 2] * r.ML[lo] * g + r.N[hi * 2] * r.ML[hi] * f; o.nz = r.N[lo * 2 + 1] * r.ML[lo] * g + r.N[hi * 2 + 1] * r.ML[hi] * f;
  o.ug = (r.ug[lo] || r.ug[hi]) ? 1 : 0; o.inb = (r.inb[lo] && r.inb[hi]) ? 1 : 0;
  return o;
}
function trackOff(sg, s) {   // lateral track position at route distance s during a schedule segment (crossover moves change it)
  if (!sg.x) return sg.v;
  const [x0, x1, vA, vB] = sg.x, u = clamp((s - x0) / (x1 - x0), 0, 1);
  return vA + (vB - vA) * u * u * (3 - 2 * u);
}
function initTrains(M, pre) {
  const { routes, svc } = pre;
  const geo = carGeo(), MAXC = 300;
  const im = new THREE.InstancedMesh(geo, TRAINMAT, MAXC);
  im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  for (let k = 0; k < MAXC; k++) im.setColorAt(k, _vc.set(1, 1, 1));
  im.frustumCulled = false; im.castShadow = false; im.receiveShadow = true; im.renderOrder = 10; im.count = 0;
  group.ground.add(im);
  const bg = new THREE.BoxGeometry(1, 1, 1), mkm = (col, ro) => {
    const q = new THREE.InstancedMesh(bg, new THREE.MeshBasicMaterial({ color: col, depthTest: false, depthWrite: false }), 120);
    q.instanceMatrix.setUsage(THREE.DynamicDrawUsage); q.frustumCulled = false; q.renderOrder = ro; q.count = 0; q.visible = false; group.ground.add(q); return q;
  };
  TRAINS = { routes, svc, im, mk: mkm(0xffffff, 22), mko: mkm(0x15181d, 21), colOf: new Array(MAXC).fill(null), clock: TOD_CLOCK[todName] || TOD_CLOCK.noon, last: todName };
}
function carGeo() {
  const T = new TGeo(), c = [1, 1, 1], k = [0, 0, 0, 0];
  T.box(0, 0, 1, 0, 10.9, 1.44, 0.35, 3.55, c, k, 63);
  // chamfered roof
  const P = (a, cc, y) => [a, y, cc];
  T.quad(P(-10.9, -1.44, 3.55), P(10.9, -1.44, 3.55), P(10.9, -1.05, 3.85), P(-10.9, -1.05, 3.85), [0, 0.7, -0.7], c);
  T.quad(P(-10.9, 1.44, 3.55), P(10.9, 1.44, 3.55), P(10.9, 1.05, 3.85), P(-10.9, 1.05, 3.85), [0, 0.7, 0.7], c);
  T.quad(P(-10.9, -1.05, 3.85), P(10.9, -1.05, 3.85), P(10.9, 1.05, 3.85), P(-10.9, 1.05, 3.85), [0, 1, 0], c);
  T.box(-6.6, 0, 1, 0, 1.3, 1.1, 0.0, 0.5, c, k, 63); T.box(6.6, 0, 1, 0, 1.3, 1.1, 0.0, 0.5, c, k, 63); // bogies
  // Visible axle boxes, spring bolsters and wheel faces in the bogies' shared batch.
  for(const truck of [-6.6,6.6])for(const axle of [-.78,.78])for(const side of [-1,1]){
    const x=truck+axle,z=side*1.135;
    for(let j=0;j<12;j++){
      const a=j*Math.PI/6,b=(j+1)*Math.PI/6;
      T.quad([x,.31,z],[x+.32*Math.cos(a),.31+.32*Math.sin(a),z],[x+.32*Math.cos(b),.31+.32*Math.sin(b),z],[x,.31,z],[0,0,side],c,[1,0,0,0]);
    }
    T.box(x,z+side*.022,1,0,.13,.035,.22,.42,c,[3,0,0,0],31);
  }
  // Three repeated roof HVAC housings, door steps and buffers use the same car batch.
  for (const x of [-7.0, 0, 7.0]) T.box(x, 0, 1, 0, 1.15, .75, 3.81, 4.10, c, k, 31);
  for (const x of [-8.2, -2.7, 2.7, 8.2]) for (const side of [-1,1]) {
    T.box(x, side*1.43, 1, 0, .64, .07, .89, .98, c, k, 31);
  }
  // Corrugated gangways close the gaps as the three 22 m cars articulate.
  for(const end of [-1,1]) {
    for(let i=0;i<4;i++){
      const x=end*(10.91+.052*i), width=.75+(i%2)*.065;
      T.box(x,0,1,0,.032,width,.95,3.22+(i%2)*.05,c,[1,0,0,0],63);
    }
    for(const side of [-1,1]) {
      T.box(end*10.91,side*1.08,1,0,.028,.10,1.20,1.30,c,[2,0,0,0],31);
    }
  }
  for(const x of [-7,0,7]) for(let i=0;i<8;i++)
    T.box(x-.82+i*.23,0,1,0,.035,.55,4.10,4.12,c,[3,0,0,0],31);
  const g = new THREE.BufferGeometry();
  g.setAttribute('finish',new THREE.Float32BufferAttribute(T.k,4));
  g.setAttribute('position', new THREE.Float32BufferAttribute(T.p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(T.n, 3));
  g.setIndex(T.i); return g;
}
function putYawS(arr, k, x, y, z, hx, hz, sx, sy, sz) {
  const o = k * 16;
  arr[o] = hx * sx; arr[o + 1] = 0; arr[o + 2] = hz * sx; arr[o + 3] = 0; arr[o + 4] = 0; arr[o + 5] = sy; arr[o + 6] = 0; arr[o + 7] = 0;
  arr[o + 8] = -hz * sz; arr[o + 9] = 0; arr[o + 10] = hx * sz; arr[o + 11] = 0; arr[o + 12] = x; arr[o + 13] = y; arr[o + 14] = z; arr[o + 15] = 1;
}
function stepTrains(dt) {
  if (!TRAINS) return false;
  const TT = TRAINS;
  if (TT.last !== todName) { TT.clock = TOD_CLOCK[todName] || TT.clock; TT.last = todName; }
  TT.clock += dt;
  const show = view.mpp < 9, mk = view.mpp > 2.2 && settings.labels;   // zoomed out: train "pills" on the route ribbons
  TT.im.visible = show; TT.mk.visible = mk; TT.mko.visible = mk;
  if (!show && !mk) return false;
  const arr = TT.im.instanceMatrix.array, cap = TT.im.instanceMatrix.count, ma = TT.mk.instanceMatrix.array, mo = TT.mko.instanceMatrix.array;
  const uW = ROUTE_U.uW.value, Lm = Math.max(68, view.mpp * 18);
  let c = 0, m = 0, cd = false;
  for (const sv of TT.svc) {
    const r = sv.r, G = sv.segs;
    for (let k = 0; k < sv.N; k++) {
      let tau = (TT.clock + sv.ph + k * sv.H) % sv.Tc; if (tau < 0) tau += sv.Tc;
      let lo = 0, hi = G.length - 1; while (lo < hi) { const q = (lo + hi + 1) >> 1; if (G[q].t0 <= tau) lo = q; else hi = q - 1; }
      const sg = G[lo], sc = sg.run ? sg.s0 + sg.sg * runPos(tau - sg.t0, sg.D, sg.V, sg.a) : sg.s0;
      if (mk && m < 120) {
        const a = routeAt(r, sc + 10, _ta), b = routeAt(r, sc - 10, _tb);
        if (a.inb && b.inb) {
          let hx = a.x - b.x, hz = a.z - b.z; const hl = Math.hypot(hx, hz) || 1; hx /= hl; hz /= hl;
          const x = (a.x + b.x) / 2, z = (a.z + b.z) / 2, y = Math.max(1, (a.y + b.y) / 2 + 2);
          putYawS(mo, m, x, y, z, hx, hz, Lm + uW * 1.4, 1, uW * 3.4); putYawS(ma, m, x, y + 0.1, z, hx, hz, Lm, 1, uW * 2.2); m++;
        }
      }
      if (!show) continue;
      for (let q = -1; q <= 1 && c < cap; q++) {
        const s = sc + q * CAR, sa = s + 6.6, sb = s - 6.6;   // the two bogies of this car
        const a = routeAt(r, sa, _ta), b = routeAt(r, sb, _tb);
        if (a.ug || b.ug || !a.inb || !b.inb) continue;
        const va = trackOff(sg, sa), vb = trackOff(sg, sb);
        const ax = a.x + a.nx * va, az = a.z + a.nz * va, bx = b.x + b.nx * vb, bz = b.z + b.nz * vb;
        let hx = ax - bx, hz = az - bz; const hl = Math.hypot(hx, hz) || 1; hx /= hl; hz /= hl;
        putYawP(arr, c, (ax + bx) / 2, (a.y + b.y) / 2, (az + bz) / 2, hx, hz, 1, (a.y - b.y) / hl);
        if (TT.colOf[c] !== r.line) { TT.im.setColorAt(c, r.col); TT.colOf[c] = r.line; cd = true; }
        c++;
      }
    }
  }
  TT.im.count = c; flushInst(TT.im.instanceMatrix, c);
  if (cd) TT.im.instanceColor.needsUpdate = true;
  TT.mk.count = m; TT.mko.count = m; flushInst(TT.mk.instanceMatrix, m); flushInst(TT.mko.instanceMatrix, m);
  return c > 0 || m > 0;
}
// scissors crossovers on the tail tracks: [route, s0, s1] per terminal that is drawn (elevated, inside the map)
function metroCrossovers(pre) {
  const out = [], seen = [];
  for (const sv of pre.svc) for (const [st, x] of sv.ends) {
    const r = sv.r, a = routeAt(r, x[0], { ..._ta }), b = routeAt(r, x[1], { ..._tb }), m = routeAt(r, st, { ..._ta });
    if (a.ug || b.ug || m.ug || !a.inb || !b.inb) continue;
    const cx = (a.x + b.x) / 2, cz = (a.z + b.z) / 2;
    if (seen.some(([x2, z2]) => Math.hypot(x2 - cx, z2 - cz) < 30)) continue;
    seen.push([cx, cz]); out.push([r, Math.min(x[0], x[1]), Math.max(x[0], x[1])]);
  }
  return out;
}
function buildCrossovers(XO) {
  if (!XO.length) return;
  const G = new Geo(false), steel = C255(84, 80, 76);
  for (const [r, s0, s1] of XO) {
    const steps = Math.ceil((s1 - s0) / 2.5), P = { ..._ta };
    // the two diagonals, each a pair of rails at standard gauge, laid on the trough floor
    for (const [vA, vB] of [[TRACK, -TRACK], [-TRACK, TRACK]]) {
      const sgm = { x: [s0, s1, vA, vB] };
      for (const g of [-0.7175, 0.7175]) {
        let px = null, pz = null, py = 0;
        for (let k = 0; k <= steps; k++) {
          const s = s0 + (s1 - s0) * k / steps; routeAt(r, s, P);
          const v = trackOff(sgm, s) + g, x = P.x + P.nx * v, z = P.z + P.nz * v, y = P.y - 0.55;
          if (px !== null) {
            const dx = x - px, dz = z - pz, L = Math.hypot(dx, dz) || 1;
            cbox(G, (x + px) / 2, (z + pz) / 2, dx / L, dz / L, L / 2 + 0.03, 0.035, py + 0.03, py + 0.16, steel, true);
          }
          px = x; pz = z; py = y;
        }
      }
    }
  }
  const m = G.mesh(POLX); m.castShadow = false; group.ground.add(m);
}

// ---------------------------------------------------------------- Janmarg BRTS
// Median bus lanes with kerbs and railings on both sides (open at crossing streets), island stations in the middle
// with glass walls, an arched roof and a ramp down to a zebra crossing, and buses running to the GTFS timetable.
const BRTS_FINE = [], BRTS_RAILS = [];   // BRTS_RAILS: railing runs along the busway (for walking into them)
const BRTS_ST_LEN = 44, BRTS_ST_W = 4.6, BRTS_HW = 4.1, BRTS_BAY = 8, BRTS_DOORS = [-10.3, -5.7, 5.7, 10.3];   // bays at +-8 m; bus doors at +-2.3 m
const BRTSMAT = groundMat(`
  vec4 citySample = citySurface(vWPos.xz, 0., 1.65);
  float a = vR.x, s = vR.y, hw = vR.z, k = vR.w;
  float pa = fwidth(a), ps = fwidth(s), det = 1.0 - smoothstep(0.15, 0.6, pa);
  vec3 c;
  if (k < 0.5) {
    c = cityAsphalt(vec3(.48,.355,.31), vWPos.xz, a, s, hw, 7., citySample);
    float edge = 1.0 - smoothstep(0.0, 0.12 + pa, abs(abs(a) - (hw - 0.55)));
    float cen = (1.0 - smoothstep(0.0, 0.08 + pa, abs(a))) * step(fract(s / 9.0), 0.45) * step(vR.z, ${(BRTS_HW + 0.05).toFixed(2)});
    c = mix(c, vec3(0.93, 0.92, 0.86), max(edge, cen) * det);
  } else {
    c = vec3(0.33, 0.33, 0.34);
    float st = step(0.5, fract(a / 1.1));
    c = mix(c, vec3(0.93, 0.93, 0.9), st * det);
  }
  diffuseColor.rgb = pow(c, vec3(2.2));`, '', {
  vHead: 'attribute vec4 aR; varying vec4 vR;', vBody: 'vR = aR;', fHead: SURFACE_GLSL + ROAD_GLSL + 'varying vec4 vR;', uniforms: cityUniforms,
});
let BUSES = null, BRTS_DOOR = null;
function finishDoorUpload(matrices, dirtyBays) {
  dirtyBays.fill(0);
  matrices.clearUpdateRanges();
}
function stepDoors(dt) {   // leaves slide apart (1.05 m each) in ~1.2 s while a bus is docked at that bay
  const D = BRTS_DOOR; if (!D) return;
  const matrices = D.im.instanceMatrix, halfWidth = BRTS_ST_W / 2;
  let moved = false;
  for (let bay = 0; bay < D.open.length; bay++) {
    const v = D.open[bay], target = D.tgt[bay];
    const next = target ? Math.min(1, v + dt / 1.2) : Math.max(0, v - dt / 1.2);
    if (D.init && next === v) continue;
    D.open[bay] = next;
    D.dirty[bay] = 1;
    moved = true;
    const st = D.st[bay >> 2], side = (bay & 2) ? -1 : 1;
    const firstDoor = (bay & 1) ? 0 : 2;
    const open = D.open[bay];
    const ease = open * open * (3 - 2 * open);
    const spread = 0.55 + 1.05 * ease;
    const lateral = side * (halfWidth - 0.16);
    for (let leaf = 0; leaf < 4; leaf++) {
      const along = Math.fround(BRTS_DOORS[firstDoor + (leaf >> 1)]) + (leaf & 1 ? spread : -spread);
      putYawS(matrices.array, bay * 4 + leaf, st.x + st.ux * along + st.uz * lateral, 1.92,
        st.z + st.uz * along - st.ux * lateral, st.ux, st.uz, 1.1, 2, 0.05);
    }
  }
  if (!moved) return;
  // Adjacent bays share one upload. Keep pending bays until Three consumes
  // them so a frame without a door draw cannot lose a change.
  matrices.clearUpdateRanges();
  if (D.init) {
    let begin = -1;
    for (let bay = 0; bay <= D.dirty.length; bay++) {
      if (D.dirty[bay]) {
        if (begin < 0) begin = bay;
      } else if (begin >= 0) {
        matrices.addUpdateRange(begin * 4 * matrices.itemSize, (bay - begin) * 4 * matrices.itemSize);
        begin = -1;
      }
    }
  }
  matrices.needsUpdate = true;
  D.init = true;
}
function buildBRTS() {
  const B = TR && TR.brts; if (!B) return;
  const PG = [], RG = [], IG = [];
  const kerbG = new TGeo(), RL = new TGeo();
  const kerbC = lin('#c9c4ba'), kerbY = lin('#d8b23a');
  const stOn = B.lines.map(() => []), termOn = B.lines.map(() => []);
  B.stations.forEach((st) => stOn[st.li].push(st.s));
  // termini (trips both end and start there): buses swing round in a wide loop, so the railings stand back from it
  {
    const nearSt = (x, z) => { let bi = -1, bd = 1600; B.stations.forEach((st, i) => { const d = (st.x - x) ** 2 + (st.z - z) ** 2; if (d < bd) { bd = d; bi = i; } }); return bi; };
    const endOf = (ref, end) => { const p = B.legs[ref < 0 ? -ref - 1 : ref].p, n = p.length / 3, j = (ref < 0) !== !!end ? n - 1 : 0; return nearSt(p[j * 3], p[j * 3 + 1]); };
    const ends = new Set(), starts = new Set();
    for (const row of B.trips) { if (row.length < 3) continue; starts.add(endOf(row[1], 0)); ends.add(endOf(row[row.length - 2], 1)); }
    for (const i of ends) if (i >= 0 && starts.has(i)) termOn[B.stations[i].li].push(B.stations[i].s);
  }
  B.lines.forEach((ln, li) => {
    if (ln.paint === 0) return;   // bus-only connector through a junction
    const P = densify(ln.pts, 2), n = P.length / 2;
    const [N] = lnormals(P);
    const S = new Float32Array(n); for (let j = 1; j < n; j++) S[j] = S[j - 1] + Math.hypot(P[j * 2] - P[j * 2 - 2], P[j * 2 + 1] - P[j * 2 - 1]);
    const HW = new Float32Array(n);
    for (let j = 0; j < n; j++) {
      let f = 0;
      for (const ss of stOn[li]) { const d = Math.abs(S[j] - ss) - (BRTS_ST_LEN / 2 + 3); f = Math.max(f, clamp(1 - d / 20, 0, 1)); }
      HW[j] = BRTS_HW + (BRTS_ST_W / 2 + 0.2) * f * f * (3 - 2 * f);
    }
    const atStation = (sv) => stOn[li].some((ss) => Math.abs(sv - ss) < BRTS_ST_LEN / 2 + 9.5);
    const inGap = (sv) => !atStation(sv) && ln.gaps.some(([g0, g1]) => sv > g0 && sv < g1);
    const zeb = stOn[li].flatMap((ss) => [ss - (BRTS_ST_LEN / 2 + 11), ss + (BRTS_ST_LEN / 2 + 11)]);
    const atZebra = (sv) => zeb.some((zs) => Math.abs(sv - zs) < 2.6);   // kerb and railing open where a station's zebra crosses
    const b0 = PG.length / 2;
    for (let j = 0; j < n; j++) {            // lane surfacing stops at junctions (no paint through the crossing)
      const x = P[j * 2], z = P[j * 2 + 1], nx = N[j * 2], nz = N[j * 2 + 1], h = HW[j];
      PG.push(x + nx * h, z + nz * h, x - nx * h, z - nz * h);
      RG.push(h, S[j], h, 0, -h, S[j], h, 0);
      if (j && !inGap(S[j]) && !inGap(S[j - 1])) { const q = b0 + (j - 1) * 2; IG.push(q, q + 2, q + 1, q + 1, q + 2, q + 3); }
    }
    for (const sg of [1, -1]) {     // kerb + railing on each side, broken at crossing streets
      let run = [];
      const flush = () => {
        if (run.length >= 4) {
          railStrip(RL, run, 0.24, 1.0, 0);
          { let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; for (let k = 0; k < run.length; k += 2) { x0 = Math.min(x0, run[k]); x1 = Math.max(x1, run[k]); z0 = Math.min(z0, run[k + 1]); z1 = Math.max(z1, run[k + 1]); }
            BRTS_RAILS.push({ p: new Float32Array(run), x0, x1, z0, z1 }); }
          for (let k = 0; k + 3 < run.length; k += 2) {
            const ax = run[k], az = run[k + 1], bx = run[k + 2], bz = run[k + 3], L = Math.hypot(bx - ax, bz - az); if (L < 0.05) continue;
            kerbG.box((ax + bx) / 2, (az + bz) / 2, (bx - ax) / L, (bz - az) / L, L / 2 + 0.05, 0.18, 0, 0.24, k % 8 < 4 ? kerbC : kerbY, [0, 0, 0, 0], 1 | 2 | 16);
          }
        }
        run = [];
      };
      for (let j = 0; j < n; j++) {
        if (inGap(S[j]) || atZebra(S[j]) || termOn[li].some((ss) => Math.abs(S[j] - ss) < 58)) { flush(); continue; }
        const h = HW[j] - 0.2;
        run.push(P[j * 2] + N[j * 2] * h * sg, P[j * 2 + 1] + N[j * 2 + 1] * h * sg);
      }
      flush();
    }
  });
  // zebra crossings at both ramp ends of every station
  for (const st of B.stations) for (const se of [1, -1]) {
    const vx = st.uz, vz = -st.ux, cx = st.x + st.ux * se * (BRTS_ST_LEN / 2 + 11), cz = st.z + st.uz * se * (BRTS_ST_LEN / 2 + 11), W = 15, D = 2.2;
    const b = PG.length / 2;
    for (const [aa, dd] of [[-W, -D], [W, -D], [W, D], [-W, D]]) { PG.push(cx + vx * aa + st.ux * dd, cz + vz * aa + st.uz * dd); RG.push(aa, dd, W, 1); }
    IG.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  const out = flatTiles(new Float32Array(PG), { aR: new THREE.Float32BufferAttribute(RG, 4) }, new Uint32Array(IG), [[BRTSMAT, 5.3]]);
  for (const m of out) group.ground.add(m);
  const kerbs = kerbG.tiles(POLX, [0, 0.3], { shadow: false });
  const rails = RL.tiles(RAILING, [0, 1.3], { shadow: false });
  for (const m of [...kerbs, ...rails]) { group.ground.add(m); BRTS_FINE.push(m); }
  // stations
  const G = new Geo(true);
  const conc = C255(190, 188, 182), white = C255(236, 236, 232), steel = C255(150, 156, 162), fascia = C255(38, 104, 168), dark = C255(70, 74, 78);
  for (const st of B.stations) {
    const F = lmFrame({ x: st.x, z: st.z, ux: st.ux, uz: st.uz }), L2 = BRTS_ST_LEN / 2, W2 = BRTS_ST_W / 2;
    fbox(G, F, -L2, L2, -W2, W2, 0, 0.9, conc, 0);
    for (const sb of [-1, 1]) {   // glass walls, open at the sliding doors of two bus bays (each bus has two doors)
      let a0 = -L2 + 1;
      for (const ad of BRTS_DOORS) {
        fbox(G, F, a0, ad - 1.15, sb * W2 - 0.06, sb * W2 + 0.06, 0.9, 3.0, white, 2, 0.9);
        fbox(G, F, ad - 1.25, ad - 1.13, sb * W2 - 0.1, sb * W2 + 0.1, 0.9, 3.0, steel, 0); fbox(G, F, ad + 1.13, ad + 1.25, sb * W2 - 0.1, sb * W2 + 0.1, 0.9, 3.0, steel, 0);
        fbox(G, F, ad - 1.15, ad + 1.15, sb * W2 - 0.08, sb * W2 + 0.08, 2.95, 3.0, steel, 0);                                  // header
        fbox(G, F, ad - 1.1, ad + 1.1, sb * W2 + 0.02, sb * W2 + 0.2, 0.9, 0.93, C255(230, 196, 40), 0);                       // yellow edge strip at the door
        a0 = ad + 1.15;
      }
      fbox(G, F, a0, L2 - 1, sb * W2 - 0.06, sb * W2 + 0.06, 0.9, 3.0, white, 2, 0.9);
      for (let a = -L2 + 1; a <= L2 - 1 + 0.01; a += 6) if (!BRTS_DOORS.some((ad) => Math.abs(a - ad) < 1.5)) fbox(G, F, a - 0.12, a + 0.12, sb * W2 - 0.12, sb * W2 + 0.12, 0.9, 4.0, steel, 0);
    }
    const arch = [[-W2 - 0.7, 3.95], [-W2 * 0.55, 4.4], [0, 4.6], [W2 * 0.55, 4.4], [W2 + 0.7, 3.95]];
    for (let k = 0; k < arch.length - 1; k++) {
      const [b0, y0] = arch[k], [b1, y1] = arch[k + 1];
      const nb = -(y1 - y0), ny = b1 - b0, nl = Math.hypot(nb, ny), n = [(F.vx * nb) / nl, ny / nl, (F.vz * nb) / nl];
      lq(G, F(-L2 - 1, b0, y0), F(L2 + 1, b0, y0), F(L2 + 1, b1, y1), F(-L2 - 1, b1, y1), n, [0, 0, 0, 0], white);
      lq(G, F(-L2 - 1, b0, y0 - 0.12), F(L2 + 1, b0, y0 - 0.12), F(L2 + 1, b1, y1 - 0.12), F(-L2 - 1, b1, y1 - 0.12), n.map((q) => -q), [0, 0, 0, 0], white);
    }
    for (const sb of [-1, 1]) fbox(G, F, -L2 - 1, L2 + 1, sb * (W2 + 0.7) - 0.08, sb * (W2 + 0.7) + 0.08, 3.6, 3.98, fascia, 0);   // fascia band
    // a ramp down to a zebra crossing at each end, with handrails
    for (const se of [1, -1]) {
      const r0 = se * L2, r1 = se * (L2 + 9.5);
      lq(G, F(r0, -1.2, 0.9), F(r1, -1.2, 0.02), F(r1, 1.2, 0.02), F(r0, 1.2, 0.9), [0, 1, 0], [0, 0, 0, 0], conc);
      for (const sb of [-1, 1]) {
        lq(G, F(r0, sb * 1.2, 0.0), F(r1, sb * 1.2, 0.0), F(r1, sb * 1.2, 0.02), F(r0, sb * 1.2, 0.9), [F.vx * sb, 0, F.vz * sb], [0, 0, 0, 0], conc);
        beam(G, F(r0, sb * 1.15, 1.9), F(r1, sb * 1.15, 1.0), 0.06, 0.06, steel, 0);
      }
      fbox(G, F, Math.min(r1, r1 - se * 0.3), Math.max(r1, r1 - se * 0.3), -1.25, 1.25, 0, 0.03, conc, 0);   // landing pad at the foot
    }
    fbox(G, F, -L2 + 1.5, -L2 + 4.5, -W2 + 0.25, -1.0, 0.9, 3.0, dark, 0);                            // ticket / control booth, clear of the ramp door
  }
  const sm = G.mesh(LMK); group.ground.add(sm);
  {
    const bays = B.stations.length * 4, dirty = new Uint8Array(bays);
    const dm = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial({ color: 0x9fbcc6 }), bays * 4);
    dm.instanceMatrix.setUsage(THREE.DynamicDrawUsage); dm.frustumCulled = false; dm.castShadow = false;
    dm.name = 'Janmarg station doors';
    // Bind only the upload state so the callback does not retain the builder's arrays.
    dm.instanceMatrix.onUpload(finishDoorUpload.bind(null, dm.instanceMatrix, dirty));
    group.ground.add(dm); BRTS_FINE.push(dm);
    BRTS_DOOR = { im: dm, dirty, open: new Float32Array(bays), tgt: new Uint8Array(bays), st: B.stations, init: false };
    stepDoors(0);
  }
  // buses: 12 m AC Janmarg bus, 2.2 m doors on the right (station) side, LED destination board, roof units
  const BG = new Geo(true), C = VCOL;
  const body = C255(242, 242, 238), skirt = C255(28, 92, 160), roofu = C255(200, 204, 206);
  vbox(BG, -6.0, 6.0, 0.32, 1.0, -1.27, 1.27, skirt);
  vbox(BG, -6.0, 6.0, 1.0, 1.25, -1.27, 1.27, body);
  vbox(BG, -5.6, 5.5, 1.25, 2.45, -1.28, 1.28, C.glass, 4);
  vbox(BG, -6.0, 6.0, 2.45, 3.08, -1.27, 1.27, body);
  vbox(BG, -6.0, -5.6, 1.25, 2.45, -1.27, 1.27, body); vbox(BG, 5.5, 6.0, 1.25, 2.45, -1.27, 1.27, body);
  vbox(BG, 5.98, 6.03, 0.95, 2.5, -1.15, 1.15, C.glass); vbox(BG, 5.98, 6.04, 2.55, 2.9, -0.9, 0.9, C.dark, 3);
  vbox(BG, 6.0, 6.05, 0.55, 0.75, -1.15, -0.8, C.lamp, 1); vbox(BG, 6.0, 6.05, 0.55, 0.75, 0.8, 1.15, C.lamp, 1);
  vbox(BG, -6.05, -6.0, 0.6, 1.0, -1.2, -1.0, C.tail, 2); vbox(BG, -6.05, -6.0, 0.6, 1.0, 1.0, 1.2, C.tail, 2);
  for (const [x0, x1] of [[1.2, 3.4], [-3.4, -1.2]]) vbox(BG, x0, x1, 0.4, 2.6, 1.27, 1.31, C.glass);
  vbox(BG, -2.4, 2.4, 3.08, 3.45, -0.95, 0.95, roofu); vbox(BG, -5.6, -3.2, 3.08, 3.3, -0.9, 0.9, roofu);
  wheels(BG, [-3.6, 3.6], 1.12, 0.5, 0.32, C.tyre);
  const bg = BG.mesh(VEHMAT).geometry;
  const im = new THREE.InstancedMesh(bg, VEHMAT, 700); im.count = 0; im.castShadow = false; im.receiveShadow = true; im.renderOrder = 10; im.frustumCulled = false;
  group.ground.add(im);
  loadVehicleModels(im);   // the Blender-modelled bus (and its turning wheels) replace these boxes once loaded
  const legs = B.legs.map((lg) => {
    const p = lg.p, n = p.length / 3, s = new Float32Array(n);
    for (let j = 1; j < n; j++) s[j] = s[j - 1] + Math.hypot(p[j * 3] - p[j * 3 - 3], p[j * 3 + 1] - p[j * 3 - 2]);
    return { p, o: lg.o, s, L: s[n - 1], F: null, R: null };   // F / R: the line a bus actually drives each way (made on first use)
  });
  const seen = new Set(), trips = [];
  for (const row of B.trips) {   // the feed repeats trips for several service calendars: one bus per run
    const key = row.join(','); if (seen.has(key)) continue; seen.add(key);
    const t = [row[0]], lg = [];
    for (let k = 1; k + 1 < row.length; k += 2) { lg.push(row[k]); t.push(t[t.length - 1] + row[k + 1]); }
    trips.push({ t, lg });
  }
  BUSES = { im, legs, trips, clock: TOD_CLOCK[todName] || 12.5 * 3600, last: todName };
  busSchedule(B);
}
// Vehicles modelled in Blender (tools/vehicles_blender.py -> models/vehicles.glb, meshopt): Bus, Scooter and Auto bodies
// and their wheels as separate models, so wheels spin with the distance driven and front wheels steer. Each model's parts
// are merged into one geometry, painted per material; lamps and windows keep their night glow by material name and
// the 'Paint' panels take the rider's colour (aR.y = 1).
let VEHM = null;
const VEH_KIND = { HeadLamp: 1, TailLamp: 2, LED: 3, Indicator: 3, Glass: 4,
  ScooterPlate: 5, RickPlate: 6, BusPlate: 7, JanmargBoard: 8, ServiceBoard: 9 };
async function loadVehicleModels(busIm) {
  try {
    const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([import('three/addons/loaders/GLTFLoader.js'), import('three/addons/libs/meshopt_decoder.module.js')]);
    const L = new GLTFLoader(); L.setMeshoptDecoder(MeshoptDecoder);
    const g = await L.loadAsync('models/vehicles.glb');
    const flt = (a) => { const f = new Float32Array(a.count * 3); for (let i = 0; i < a.count; i++) { f[i * 3] = a.getX(i); f[i * 3 + 1] = a.getY(i); f[i * 3 + 2] = a.getZ(i); } return new THREE.BufferAttribute(f, 3); };
    g.scene.updateMatrixWorld(true);
    const M = {};
    for (const name of ['Bus', 'BusWheel', 'Scooter', 'ScooterWheel', 'Auto', 'AutoWheel']) {
      const node = g.scene.getObjectByName(name); if (!node) continue;
      const parts = [], panes = [];
      node.traverse((o) => {
        if (!o.isMesh) return;
        let geo = new THREE.BufferGeometry(); geo.setAttribute('position', flt(o.geometry.attributes.position)); geo.setAttribute('normal', flt(o.geometry.attributes.normal));
        if (o.geometry.index) geo.setIndex(Array.from(o.geometry.index.array));
        geo.applyMatrix4(o.matrixWorld); if (geo.index) geo = geo.toNonIndexed();
        const n = geo.attributes.position.count, c = o.material.color, k = VEH_KIND[o.material.name] || 0, paint = o.material.name === 'Paint' ? 1 : 0;
        const col = new Float32Array(n * 3), ar = new Float32Array(n * 4);
        for (let q = 0; q < n; q++) { col[q * 3] = c.r; col[q * 3 + 1] = c.g; col[q * 3 + 2] = c.b; ar[q * 4] = k; ar[q * 4 + 1] = paint; ar[q * 4 + 2] = o.material.roughness; ar[q * 4 + 3] = o.material.metalness; }
        geo.setAttribute('color', new THREE.BufferAttribute(col, 3)); geo.setAttribute('aR', new THREE.BufferAttribute(ar, 4));
        if ((name === 'Auto' || name === 'Bus') && o.material.name === 'Glass') panes.push(geo);
        else parts.push(geo);
      });
      M[name] = mergeGeometries(parts);
      if (panes.length) M[name+'Glass'] = mergeGeometries(panes);
    }
    VEHM = M;
    if (busIm && M.Bus && BUSES) {
      const near=new THREE.InstancedMesh(M.Bus,VEHMAT,busIm.instanceMatrix.count);
      near.count=0; near.frustumCulled=false; near.receiveShadow=true; near.castShadow=true;
      near.renderOrder=busIm.renderOrder; group.ground.add(near); BUSES.near=near;
      if(M.BusGlass) {
        const glass=new THREE.InstancedMesh(M.BusGlass,vehicleGlass,near.instanceMatrix.count);
        glass.instanceMatrix=near.instanceMatrix;glass.count=0;glass.renderOrder=13;
        glass.frustumCulled=false;glass.name='Janmarg cabin glazing';group.ground.add(glass);BUSES.glass=glass;
      }
    }
    if (M.BusWheel && BUSES && !BUSES.wheels) {
      const wm = new THREE.InstancedMesh(M.BusWheel, VEHMAT, 2800); wm.count = 0; wm.frustumCulled = false; wm.renderOrder = 10; wm.receiveShadow = true;
      group.ground.add(wm); BUSES.wheels = wm;
    }
    if (WALK.on && WALK.mode !== 'walk' && WALK.mode !== 'cycle') rebuildAvatar();   // swap a ride already in use
  } catch (e) { console.warn('vehicle models', e); }
}
// bus wheels: the body's pose (with its pitch), then the wheel at its axle, the front pair steered along the path
const _wm = new THREE.Matrix4(), _wb = new THREE.Matrix4(), _wt = new THREE.Matrix4(), _wr = new THREE.Matrix4();
function busWheels(n, x, y, z, hx, hz, py, fhx, fhz, tr) {
  const W = BUSES.wheels; if (!W || n * 4 + 4 > 2800) return;
  if (tr.wx !== undefined) { const d = Math.hypot(x - tr.wx, z - tr.wz); if (d < 8) tr.spin = (tr.spin || 0) - d / 0.5; }
  tr.wx = x; tr.wz = z;
  const c = 1 / Math.sqrt(1 + py * py), sn = py * c;
  _wb.set(hx * c, -hx * sn, -hz, x, sn, c, 0, y, hz * c, -hz * sn, hx, z, 0, 0, 0, 1);
  const fl = fhx * hx + fhz * hz, fr = fhx * -hz + fhz * hx, steer = clamp(Math.atan2(-fr, fl), -0.6, 0.6);
  const arr = W.instanceMatrix.array; let k = n * 4;
  for (const ax of [3.6, -3.6]) for (const sd of [1.1, -1.1]) {
    _wt.makeTranslation(ax, 0.5, sd); _wm.multiplyMatrices(_wb, _wt);
    if (ax > 0) { _wr.makeRotationY(steer); _wm.multiply(_wr); }
    _wr.makeRotationZ(tr.spin || 0); _wm.multiply(_wr);
    _wm.toArray(arr, k * 16); k++;
  }
}
const _bp = new THREE.Vector3(), _bq = new THREE.Quaternion(), _bs = new THREE.Vector3(1, 1, 1), _by = new THREE.Vector3(0, 1, 0), _bm = new THREE.Matrix4();
// The line a bus drives: the path in its lane (left of travel), then steered like a real bus, which cannot turn tighter
// than ~9.5 m: it follows a point 7 m ahead (pure pursuit), so corners are swept round and a reversal becomes a wide loop.
// The ends are pulled back onto the path, so a bus still stops exactly at its bay.
const BUS_RMIN = 9.5;
function pursuePath(X, Z, Y) {   // X, Z, Y: the wanted path at ~1 m spacing; returns { x, z, y, s, L } or null if it went astray
  const N = X.length; if (N < 3) return null;
  const Ld = 7, ds = 0.5, kmax = 1 / BUS_RMIN;
  let ex = X[N - 1] - X[N - 2], ez = Z[N - 1] - Z[N - 2]; const el = Math.hypot(ex, ez) || 1; ex /= el; ez /= el;
  let x = X[0], z = Z[0], h = Math.atan2(Z[1] - Z[0], X[1] - X[0]), prog = 0;
  const ox = [x], oz = [z], oy = [Y[0]], op = [0];
  for (let it = 0; it < N * 8; it++) {
    let best = prog, bd = 1e18;
    for (let j = Math.max(0, prog - 2), j1 = Math.min(N - 1, prog + 16); j <= j1; j++) { const d = (X[j] - x) ** 2 + (Z[j] - z) ** 2; if (d < bd) { bd = d; best = j; } }
    prog = Math.max(prog, best);
    if (bd > 900) return null;
    const tj = prog + Ld; let tx, tz;
    if (tj <= N - 1) { tx = X[tj]; tz = Z[tj]; } else { const e = tj - (N - 1); tx = X[N - 1] + ex * e; tz = Z[N - 1] + ez * e; }
    const ax = tx - x, az = tz - z, la = Math.hypot(ax, az) || 1;
    const al = wmod(Math.atan2(az, ax) - h + Math.PI, Math.PI * 2) - Math.PI;
    const k = Math.abs(al) > Math.PI / 2 ? Math.sign(al) * kmax : clamp(2 * Math.sin(al) / la, -kmax, kmax);
    h += k * ds; x += Math.cos(h) * ds; z += Math.sin(h) * ds;
    ox.push(x); oz.push(z); oy.push(Y[prog]); op.push(prog);
    if (prog >= N - 2 && (X[N - 1] - x) * ex + (Z[N - 1] - z) * ez <= 0.25) break;
    if (it === N * 8 - 1) return null;
  }
  // land exactly on the end of the path: spread the last error over the final stretch (25 m or more)
  const M = ox.length, cx = X[N - 1] - ox[M - 1], cz = Z[N - 1] - oz[M - 1], nb = Math.min(M - 1, Math.max(50, Math.ceil(Math.hypot(cx, cz) * 40)));   // >= 20 m per metre of error
  for (let q = 0; q <= nb; q++) { const w = q / nb, f = w * w * (3 - 2 * w), i = M - 1 - nb + q; ox[i] += cx * f; oz[i] += cz * f; }
  const s = new Float32Array(M); for (let i = 1; i < M; i++) s[i] = s[i - 1] + Math.hypot(ox[i] - ox[i - 1], oz[i] - oz[i - 1]);
  return { x: Float32Array.from(ox), z: Float32Array.from(oz), y: Float32Array.from(oy), s, L: s[M - 1] };
}
function resample1(X0, Z0, Y0) {   // a polyline at 1 m spacing
  const X = [X0[0]], Z = [Z0[0]], Y = [Y0[0]]; let carry = 0;
  for (let j = 1; j < X0.length; j++) {
    const dx = X0[j] - X0[j - 1], dz = Z0[j] - Z0[j - 1], l = Math.hypot(dx, dz); if (l < 1e-6) continue;
    let t = 1 - carry;
    while (t <= l) { const f = t / l; X.push(X0[j - 1] + dx * f); Z.push(Z0[j - 1] + dz * f); Y.push(Y0[j - 1] + (Y0[j] - Y0[j - 1]) * f); t += 1; }
    carry = l - (t - 1);
  }
  const n = X0.length - 1; if (Math.hypot(X[X.length - 1] - X0[n], Z[Z.length - 1] - Z0[n]) > 0.05) { X.push(X0[n]); Z.push(Z0[n]); Y.push(Y0[n]); }
  return [X, Z, Y];
}
function plainPath(X, Z, Y) { const s = new Float32Array(X.length); for (let i = 1; i < X.length; i++) s[i] = s[i - 1] + Math.hypot(X[i] - X[i - 1], Z[i] - Z[i - 1]); return { x: Float32Array.from(X), z: Float32Array.from(Z), y: Float32Array.from(Y), s, L: s[X.length - 1], plain: true }; }
function busLine(L, rev) {
  const key = rev ? 'R' : 'F'; if (L[key]) return L[key];
  const p = L.p, o = L.o, n = p.length / 3, X0 = [], Z0 = [], Y0 = [];
  for (let q = 0; q < n; q++) {   // in travel order, moved into the lane on the left
    const j = rev ? n - 1 - q : q, ja = Math.max(0, j - 1), jb = Math.min(n - 1, j + 1);
    let dx = p[jb * 3] - p[ja * 3], dz = p[jb * 3 + 1] - p[ja * 3 + 1]; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l; if (rev) { dx = -dx; dz = -dz; }
    X0.push(p[j * 3] + dz * o[j]); Z0.push(p[j * 3 + 1] - dx * o[j]); Y0.push(p[j * 3 + 2]);
  }
  const [X, Z, Y] = resample1(X0, Z0, Y0);
  return (L[key] = pursuePath(X, Z, Y) || plainPath(X, Z, Y));
}
function lineAt(Q, d) {   // [x, y, z, hx, hz] at distance d along a driven line
  const s = Q.s, n = s.length; d = clamp(d, 0, Q.L);
  let lo = 0, hi = n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (s[m] <= d) lo = m; else hi = m; }
  const f = clamp((d - s[lo]) / Math.max(1e-4, s[hi] - s[lo]), 0, 1);
  let dx = Q.x[hi] - Q.x[lo], dz = Q.z[hi] - Q.z[lo]; const l = Math.hypot(dx, dz) || 1;
  return [Q.x[lo] + dx * f, Q.y[lo] + (Q.y[hi] - Q.y[lo]) * f, Q.z[lo] + dz * f, dx / l, dz / l];
}
function legAt(L, rev, sv) {   // position on a bus leg (rev = driven the other way): along the line it really drives
  const Q = busLine(L, rev); return lineAt(Q, clamp(sv, 0, L.L) * Q.L / Math.max(1e-3, L.L));
}
function legAtRaw(L, rev, sv) {   // the same on the plain path with its lane offset (cheap: used to find stops)
  const p = L.p, s = L.s, n = s.length, d = rev ? L.L - sv : sv;
  let lo = 0, hi = n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (s[m] <= d) lo = m; else hi = m; }
  const f = clamp((d - s[lo]) / Math.max(1e-3, s[hi] - s[lo]), 0, 1);
  const x = p[lo * 3] + (p[hi * 3] - p[lo * 3]) * f, z = p[lo * 3 + 1] + (p[hi * 3 + 1] - p[lo * 3 + 1]) * f, y = p[lo * 3 + 2] + (p[hi * 3 + 2] - p[lo * 3 + 2]) * f;
  let dx = p[hi * 3] - p[lo * 3], dz = p[hi * 3 + 1] - p[lo * 3 + 1]; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
  if (rev) { dx = -dx; dz = -dz; }
  const off = L.o[lo] + (L.o[hi] - L.o[lo]) * f;
  return [x + dz * off, y, z - dx * off, dx, dz];   // map-left of travel is (dz, -dx)
}
// Which station (and which side / travel sense) every stop of every trip is at, then a schedule built in arrival order:
// a bus docks in the front bay if the stop is empty, in the rear bay if only the front is taken (and leaves after the
// bus ahead), otherwise it waits behind; runs average at most ~9 m/s (32 km/h) and never catch up the bus ahead on a leg.
function busSchedule(B) {
  const BS = BUSES, legs = BS.legs, sts = B.stations, cache = new Map();
  const at = (ref, end) => { const L = legs[ref < 0 ? -ref - 1 : ref]; return legAtRaw(L, ref < 0, end ? L.L : 0); };
  const stopInfo = (ref, end) => {
    const key = ref * 2 + end; if (cache.has(key)) return cache.get(key);
    const [x, , z, dx, dz] = at(ref, end); let bi = -1, bd = 900;
    sts.forEach((st, i) => { const d = (st.x - x) ** 2 + (st.z - z) ** 2; if (d < bd) { bd = d; bi = i; } });
    let info = null;
    if (bi >= 0) { const st = sts[bi], ts = dx * st.ux + dz * st.uz >= 0 ? 1 : -1, b = (x - st.x) * st.uz + (z - st.z) * -st.ux; info = { si: bi, ts, side: b >= 0 ? 0 : 1 }; }
    cache.set(key, info); return info;
  };
  const DW = 20, VAVG = 9, heap = [];
  const push = (e) => { heap.push(e); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = i * 2 + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  BS.trips.forEach((tr, ti) => { const n = tr.t.length; tr.A = new Float64Array(n); tr.D = new Float64Array(n); tr.off = new Float32Array(n); tr.bay = new Int16Array(n).fill(-1); tr.A[0] = tr.t[0]; push([tr.t[0], ti, 0]); });
  const occ = new Map(), legLast = new Map();
  while (heap.length) {
    let [A0, ti, k] = pop(); const tr = BS.trips[ti], n = tr.t.length, last = k === n - 1;
    const info = last ? stopInfo(tr.lg[n - 2], 1) : stopInfo(tr.lg[k], 0);
    const dw = last ? DW : Math.min(DW, Math.max(8, (tr.t[k + 1] - tr.t[k]) * 0.3));
    let dep = A0 + dw, off = 0;
    if (info) {
      const key = info.si * 2 + (info.ts > 0 ? 0 : 1); let o = occ.get(key); if (!o) occ.set(key, (o = []));
      for (let q = o.length - 1; q >= 0; q--) if (o[q].dep < A0 - 14) o.splice(q, 1);   // a bus pulling out still blocks the stop for ~14 s
      if (k === 0 && o.length) { A0 = Math.max(...o.map((q) => q.dep + 3)); dep = A0 + dw; o.length = 0; }   // a trip starts once its stop is clear
      if (last) {   // the final stop has no leg beyond it: rear bay, or wait behind
        if (!o.length) off = -BRTS_BAY; else { off = -22 - 14 * o.filter((q) => q.off <= -22).length; dep = Math.max(dep, ...o.map((q) => q.dep + 3)); }
      } else if (!o.length) off = BRTS_BAY;
      else if (o.length === 1 && o[0].off === BRTS_BAY) { off = -BRTS_BAY; dep = Math.max(dep, o[0].dep + 6); }
      else { off = -22 - 14 * o.filter((q) => q.off <= -22).length; dep = Math.max(dep, ...o.map((q) => q.dep + 3)); }   // queue up behind the bays
      o.push({ dep, off });
      if (off > -20) tr.bay[k] = info.si * 4 + info.side * 2 + (info.ts * off > 0 ? 0 : 1);
    }
    tr.A[k] = A0; tr.D[k] = dep; tr.off[k] = off;
    if (!last) {
      const ref = tr.lg[k], L = legs[ref < 0 ? -ref - 1 : ref];
      let arr = Math.max(tr.t[k + 1], dep + Math.max(20, (L ? L.L : 0) / VAVG));
      const prev = legLast.get(ref);   // never faster than, nor arriving within 10 s of, the bus ahead on this leg
      if (prev && prev[0] > dep - 120) arr = Math.max(arr, prev[1] + 10, dep + (prev[1] - prev[0]));
      legLast.set(ref, [dep, arr]);
      push([arr, ti, k + 1]);
    }
  }
  // turnarounds: a bus that ends its run at a terminus swings round and takes a run back from the same station
  // (the earliest one leaving 75 s to 30 min later), instead of vanishing there and another appearing
  const starts = new Map();
  BS.trips.forEach((tr, ti) => { const inf = stopInfo(tr.lg[0], 0); if (!inf) return; const key = inf.si * 2 + (inf.ts > 0 ? 0 : 1); let l = starts.get(key); if (!l) starts.set(key, (l = [])); l.push(ti); });
  for (const l of starts.values()) l.sort((a, b) => BS.trips[a].A[0] - BS.trips[b].A[0]);
  const order = BS.trips.map((_, ti) => ti).sort((a, b) => BS.trips[a].D[BS.trips[a].D.length - 1] - BS.trips[b].D[BS.trips[b].D.length - 1]);
  const taken = new Uint8Array(BS.trips.length);
  for (const ti of order) {
    const tr = BS.trips[ti], n = tr.A.length; if (n < 2) continue;
    const inf = stopInfo(tr.lg[n - 2], 1); if (!inf) continue;
    const l = starts.get(inf.si * 2 + (inf.ts > 0 ? 1 : 0)); if (!l) continue;
    const tEnd = tr.D[n - 1];
    for (const tj of l) {
      const a0 = BS.trips[tj].A[0]; if (a0 < tEnd + 75 || taken[tj] || tj === ti) continue; if (a0 > tEnd + 1800) break;
      taken[tj] = 1; tr.next = BS.trips[tj]; tr.si = inf.si; break;
    }
  }
}
// the turnaround loop from a run's last bay to the next run's first bay: ahead past the station island and its ramp,
// across, and back - steered with the bus's turning circle, so it swings wide like a real one
function busTurn(tr) {
  if (tr.turn !== undefined) return tr.turn;
  tr.turn = null;
  const nt = tr.next, n = tr.A.length, BS = BUSES, kl = n - 2, Lk = BS.legs[tr.lg[kl] < 0 ? -tr.lg[kl] - 1 : tr.lg[kl]];
  const sv = Lk.L + Math.min(0, tr.off[n - 1]);
  const f0 = busPos(tr, kl, sv + 3.6), b0 = busPos(tr, kl, sv - 3.6), f1 = busPos(nt, 0, nt.off[0] + 3.6), b1 = busPos(nt, 0, nt.off[0] - 3.6);
  const P0x = (f0[0] + b0[0]) / 2, P0z = (f0[2] + b0[2]) / 2, P1x = (f1[0] + b1[0]) / 2, P1z = (f1[2] + b1[2]) / 2, y = (f0[1] + b0[1]) / 2;
  let hx = f0[0] - b0[0], hz = f0[2] - b0[2], l = Math.hypot(hx, hz) || 1; hx /= l; hz /= l;
  let gx = f1[0] - b1[0], gz = f1[2] - b1[2]; l = Math.hypot(gx, gz) || 1; gx /= l; gz /= l;
  const vx = -hz, vz = hx, x1 = (P1x - P0x) * hx + (P1z - P0z) * hz, y1 = (P1x - P0x) * vx + (P1z - P0z) * vz;
  if (hx * gx + hz * gz > -0.8 || Math.abs(x1) > 30 || Math.abs(y1) < 2.5 || Math.abs(y1) > 20) return null;
  const st = TR.brts.stations[tr.si], xe = st ? (st.x - P0x) * hx + (st.z - P0z) * hz + BRTS_ST_LEN / 2 + 9.5 : 20;
  const apex = Math.max(xe + 8, x1 + 14, 20), X0 = [], Z0 = [], Y0 = [];
  const pt = (a, b) => { X0.push(P0x + hx * a + vx * b); Z0.push(P0z + hz * a + vz * b); Y0.push(y); };
  pt(-5, 0); pt(apex, 0); pt(apex, y1); pt(x1 - 5, y1);
  const [X, Z, Y] = resample1(X0, Z0, Y0), Q = pursuePath(X, Z, Y); if (!Q) return null;
  const s0 = 5, s1 = Q.L - 5, len = s1 - s0;
  return (tr.turn = { Q, s0, s1, T: len / 4.2 + 6 });   // ~15 km/h round the loop, with time to pull away and stop
}
function busPos(tr, k, s, out) {   // distance s along leg k, spilling onto the neighbouring legs
  const BS = BUSES, n = tr.lg.length;
  let ref = tr.lg[k], L = BS.legs[ref < 0 ? -ref - 1 : ref];
  if (s < 0 && k > 0) { ref = tr.lg[k - 1]; L = BS.legs[ref < 0 ? -ref - 1 : ref]; s += L.L; }
  else if (s > L.L && k + 1 < n) { s -= L.L; ref = tr.lg[k + 1]; L = BS.legs[ref < 0 ? -ref - 1 : ref]; }
  return legAt(L, ref < 0, clamp(s, 0, L.L));
}
function stepBuses(dt) {
  if (!BUSES) return false;
  const BS = BUSES;
  if (BS.last !== todName) { BS.clock = TOD_CLOCK[todName] || BS.clock; BS.last = todName; for (const tr of BS.trips) tr.dl = 0; }
  BS.clock += dt;
  const show = view.mpp < 6;
  BS.im.visible = show; if (BS.near) BS.near.visible = show; if (BS.glass) BS.glass.visible = show; if (BS.wheels) BS.wheels.visible = show; if (!show) return false;
  const T0 = BS.clock % 86400; let c = 0, closeCount=0;
  // draw only the buses round you (all of them still drive, queue and block); wheels only close up
  const FX = WALK.on ? walkFocus().x : view.tx, FZ = WALK.on ? walkFocus().z : view.tz, RD2 = (WALK.on ? 900 : Math.max(700, view.mpp * 1400)) ** 2, RW2 = (graphics.buildings===3 ? 145 : 95)**2;
  const drawn = (x, z) => (x - FX) ** 2 + (z - FZ) ** 2; let nw = 0;
  const DR = BRTS_DOOR; if (DR) DR.tgt.fill(0);
  const act = BS.act || (BS.act = []); act.length = 0;
  for (const tr of BS.trips) {
    const A = tr.A, Dp = tr.D, n = A.length, T = T0 - (tr.dl || 0);   // a bus held up by the one ahead runs that much late
    if (T < A[0]) continue;
    if (T > Dp[n - 1]) {   // run over: round the turnaround loop, then wait in the first bay of the next run
      const nt = tr.next; if (!nt || c >= BS.im.instanceMatrix.count) continue;
      const tu = busTurn(tr); if (!tu) continue;
      const Tn = T0 - (nt.dl || 0), tt = T - Dp[n - 1]; let d;
      if (tt < tu.T) {
        const u = tt / tu.T, f = 0.25, e = u < f ? u * u / (2 * f * (1 - f)) : u > 1 - f ? 1 - (1 - u) ** 2 / (2 * f * (1 - f)) : (u - f / 2) / (1 - f);
        d = tu.s0 + (tu.s1 - tu.s0) * e;
        if (Tn >= nt.A[0] - 0.5) nt.dl = T0 - nt.A[0] + 0.5;   // running late: the next run waits for it to come round
      } else if (Tn >= nt.A[0]) continue;                          // the next run has the bus now
      else d = tu.s1;
      const fq = lineAt(tu.Q, d + 3.6), bq = lineAt(tu.Q, d - 3.6);
      let hx = fq[0] - bq[0], hz = fq[2] - bq[2]; const hl = Math.hypot(hx, hz) || 1; hx /= hl; hz /= hl;
      const d2 = drawn((fq[0] + bq[0]) / 2, (fq[2] + bq[2]) / 2);
      if (d2 < RD2) {
        if (d2 < RW2) busWheels(nw++, (fq[0] + bq[0]) / 2, (fq[1] + bq[1]) / 2, (fq[2] + bq[2]) / 2, hx, hz, 0, fq[3], fq[4], tr);
        const close=BS.near && d2<RW2 && (WALK.on || view.mpp<.4);
        putYawP(close ? BS.near.instanceMatrix.array : BS.im.instanceMatrix.array, close ? closeCount++ : c++, (fq[0] + bq[0]) / 2, (fq[1] + bq[1]) / 2, (fq[2] + bq[2]) / 2, hx, hz, 1, 0);
      }
      act.push(tr, (fq[0] + bq[0]) / 2, (fq[2] + bq[2]) / 2, hx, hz);
      continue;
    }
    let k = 0; while (k < n - 1 && T >= A[k + 1]) k++;
    let kl = Math.min(k, n - 2), sv;
    const Lk = BS.legs[tr.lg[kl] < 0 ? -tr.lg[kl] - 1 : tr.lg[kl]]; if (!Lk) continue;
    if (T <= Dp[k]) {   // docked (or waiting behind the bays)
      sv = k === n - 1 ? Lk.L + Math.min(0, tr.off[k]) : tr.off[k];
      if (DR && tr.bay[k] >= 0 && T - A[k] > 0.8 && Dp[k] - T > 2.2) DR.tgt[tr.bay[k]] = 1;
    } else {            // between stops: accelerate / cruise / brake (peak ~1.25x the average)
      const u = clamp((T - Dp[k]) / Math.max(1, A[k + 1] - Dp[k]), 0, 1), f = 0.2;
      const e = u < f ? u * u / (2 * f * (1 - f)) : u > 1 - f ? 1 - (1 - u) ** 2 / (2 * f * (1 - f)) : (u - f / 2) / (1 - f);
      const s0 = tr.off[k], s1 = Lk.L + (k + 1 === n - 1 ? Math.min(0, tr.off[k + 1]) : tr.off[k + 1]);
      sv = s0 + (s1 - s0) * e;
    }
    if (c >= BS.im.instanceMatrix.count) break;
    const [fx, fy, fz] = busPos(tr, kl, sv + 3.6), [bx, by, bz] = busPos(tr, kl, sv - 3.6), L = Lk, rev = tr.lg[kl] < 0;
    let hx = fx - bx, hz = fz - bz; const hl = Math.hypot(hx, hz);
    if (hl < 0.5) { const q = legAt(L, rev, clamp(sv, 0, L.L)); hx = q[3]; hz = q[4]; } else { hx /= hl; hz /= hl; }   // heading from the two axles: no snapping at vertices
    const d2 = drawn((fx + bx) / 2, (fz + bz) / 2);
    if (d2 < RD2) {
      if (d2 < RW2) { const fq = busPos(tr, kl, sv + 3.6); busWheels(nw++, (fx + bx) / 2, (fy + by) / 2, (fz + bz) / 2, hx, hz, hl >= 0.5 ? (fy - by) / hl : 0, fq[3], fq[4], tr); }
      const close=BS.near && d2<RW2 && (WALK.on || view.mpp<.4);
      putYawP(close ? BS.near.instanceMatrix.array : BS.im.instanceMatrix.array, close ? closeCount++ : c++, (fx + bx) / 2, (fy + by) / 2, (fz + bz) / 2, hx, hz, 1, hl >= 0.5 ? (fy - by) / hl : 0);
    }
    act.push(tr, (fx + bx) / 2, (fz + bz) / 2, hx, hz);
  }
  BS.im.count = c; flushInst(BS.im.instanceMatrix, c);
  if (BS.near) { BS.near.count=closeCount; if(BS.glass)BS.glass.count=closeCount; flushInst(BS.near.instanceMatrix,closeCount); }
  if (BS.wheels) { BS.wheels.visible = show; BS.wheels.count = nw * 4; flushInst(BS.wheels.instanceMatrix, nw * 4); }
  for (let q = 0; q < act.length; q += 5) {   // each bus's velocity (what you feel when it hits you)
    const tr = act[q], x = act[q + 1], z = act[q + 2];
    if (tr.lx !== undefined && dt > 0) { let vx = (x - tr.lx) / dt, vz = (z - tr.lz) / dt; const sp = Math.hypot(vx, vz); if (sp > 20) { vx = 0; vz = 0; } tr.vx = vx; tr.vz = vz; }
    tr.lx = x; tr.lz = z;
  }
  // keep a gap: a bus closing on the one ahead in its lane eases off (its clock slows), stopping a couple of metres short
  const H = BS.hash || (BS.hash = new Map()); H.clear(); const now = performance.now();
  for (let q = 0; q < act.length; q += 5) { const key = hk(Math.floor(act[q + 1] / 20), Math.floor(act[q + 2] / 20)); let l = H.get(key); if (!l) H.set(key, (l = [])); l.push(q); }
  for (let q = 0; q < act.length; q += 5) {
    const x = act[q + 1], z = act[q + 2], hx = act[q + 3], hz = act[q + 4]; let gap = 1e9;
    const gx = Math.floor(x / 20), gz = Math.floor(z / 20);
    for (let u = gx - 1; u <= gx + 1; u++) for (let w = gz - 1; w <= gz + 1; w++) for (const o of H.get(hk(u, w)) || []) {
      if (o === q) continue; const rx = act[o + 1] - x, rz = act[o + 2] - z, al = rx * hx + rz * hz;
      if (al <= 0 || al > 30 || Math.abs(rx * hz - rz * hx) > 2.4 || hx * act[o + 3] + hz * act[o + 4] < 0.6) continue;
      gap = Math.min(gap, al - 12);
    }
    if (WALK.on && !WALK.ride) {   // you in front of the bus, on foot or riding: it brakes and waits
      const rx = WALK.P.x - x, rz = WALK.P.z - z, al = rx * hx + rz * hz, rr = WALK.mode === 'walk' ? 0.35 : RIDE_SPEC[WALK.mode].len / 2;
      if (al > 0 && al < 26 && Math.abs(rx * hz - rz * hx) < 1.3 + rr + 0.4 && (WALK.P.y || 0) < 3) gap = Math.min(gap, al - 6.05 - rr - 1.8);
    }
    const tr = act[q];
    if (tr.touch && now - tr.touch < 400) {   // it touched you: stopped dead, and a honk if it has to wait
      gap = -10; if (!tr.honk || now - tr.honk > 4000) { tr.honk = now; sndHorn(clamp(1 - Math.hypot(WALK.P.x - x, WALK.P.z - z) / 60, 0.2, 1)); }
    }
    if (gap < 6) tr.dl = (tr.dl || 0) + dt * clamp((6 - gap) / 4, 0, 1);
  }
  if (DR && view.mpp < 2.6) stepDoors(dt);
  return c > 0 || closeCount > 0;
}

// ---------------------------------------------------------------- street life: signals, traffic, pedestrians
// aR.x lamp kind (1 head, 2 tail, 3 indicator/LED, 4 cabin), aR.y = 1 where the instance colour paints the body
const VEHMAT = hook(new THREE.MeshStandardMaterial({ vertexColors: true, envMapIntensity: .75 }), {
  uniforms: { vehicleInk: { value: vehicleLettering(textureFiltering) } },
  vHead: 'attribute vec4 aR; varying vec4 vK; varying vec3 vLocal; varying float vSide;',
  vBody: 'vK = aR; vLocal = position; vSide = normal.z;\n#ifdef USE_INSTANCING_COLOR\nvColor.xyz = aR.y > 0.5 ? color.xyz * instanceColor.xyz : color.xyz;\n#endif',
  fHead: 'varying vec4 vK; varying vec3 vLocal; varying float vSide; uniform sampler2D vehicleInk;',
  surface: 'roughnessFactor = vK.z > .005 ? vK.z : .68; metalnessFactor = vK.w;',
  fColor: `
  float lk = floor(vK.x + 0.5);
  if (lk == 1.0) xEm = vec3(1.0, 0.95, 0.82) * (0.12 + 6.0 * uNight);
  else if (lk == 2.0) xEm = vec3(1.0, 0.08, 0.04) * (0.1 + 4.0 * uNight);
  else if (lk == 3.0) xEm = vec3(1.0, 0.55, 0.12) * (0.6 + 1.3 * uNight);
  else if (lk == 4.0) xEm = vec3(1.0, 0.88, 0.62) * 0.32 * uNight;
  ${letteringShader}`,
});
function vbox(G, x0, x1, y0, y1, z0, z1, col, lamp = 0, paint = 0) {
  const e = [lamp, paint, 0, 0];
  lq(G, [x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0], [1, 0, 0], e, col);
  lq(G, [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0], e, col);
  lq(G, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], e, col);
  lq(G, [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [0, 0, -1], e, col);
  lq(G, [x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1], [0, 1, 0], e, col);
}
// raked glasshouse: x0..x1 at the belt line (y0), xt0..xt1 at the roof (y1), half-width hz
function vcabin(G, x0, x1, xt0, xt1, y0, y1, hz, col, lamp = 0) {
  const e = [lamp, 0, 0, 0], dy = y1 - y0, ht = hz * 0.9;
  const nf = [dy, x1 - xt1, 0], nb = [-dy, xt0 - x0, 0];
  const nl = (q) => { const l = Math.hypot(...q) || 1; return q.map((v) => v / l); };
  lq(G, [x1, y0, -hz], [x1, y0, hz], [xt1, y1, ht], [xt1, y1, -ht], nl(nf), e, col);
  lq(G, [x0, y0, -hz], [x0, y0, hz], [xt0, y1, ht], [xt0, y1, -ht], nl(nb), e, col);
  lq(G, [x0, y0, hz], [x1, y0, hz], [xt1, y1, ht], [xt0, y1, ht], [0, 0.1, 1], e, col);
  lq(G, [x0, y0, -hz], [x1, y0, -hz], [xt1, y1, -ht], [xt0, y1, -ht], [0, 0.1, -1], e, col);
}
function wheels(G,xs,hz,r,w,col) {
  const rim=C255(135,139,135);
  for(const x of xs) for(const side of [-1,1]) {
    const p=(a,radius,offset)=>[x+radius*Math.cos(a),r+radius*Math.sin(a),side*(hz+offset)];
    for(let k=0;k<12;k++) {
      const a=k*Math.PI/6,b=(k+1)*Math.PI/6, normal=[Math.cos((a+b)*.5),Math.sin((a+b)*.5),0];
      lq(G,p(a,r,-w*.5),p(b,r,-w*.5),p(b,r,w*.39),p(a,r,w*.39),normal,[0,0,.88,0],col);
      lq(G,p(a,r,w*.39),p(b,r,w*.39),p(b,r*.62,w*.5),p(a,r*.62,w*.5),[0,0,side],[0,0,.81,0],col);
      lq(G,p(a,r*.62,w*.5),p(b,r*.62,w*.5),p(b,r*.22,w*.48),p(a,r*.22,w*.48),[0,0,side],[0,0,.40,.46],k%2?rim:VCOL.dark);
    }
  }
}
const VCOL = { W: [1, 1, 1], glass: C255(28, 36, 44), tyre: C255(22, 22, 24), lamp: C255(250, 246, 225), tail: C255(190, 30, 24), dark: C255(50, 52, 56),
  green: C255(34, 118, 62), yellow: C255(242, 200, 46), skin: C255(150, 104, 76), pants: C255(40, 46, 70), shirt: C255(220, 218, 210), helmet: C255(30, 30, 34) };
function rider(G, x, seatY, shirt) {
  vbox(G, x - 0.12, x + 0.32, seatY, seatY + 0.2, -0.2, 0.2, VCOL.pants);
  vbox(G, x - 0.2, x + 0.08, seatY + 0.18, seatY + 0.78, -0.2, 0.2, shirt);
  vbox(G, x - 0.15, x + 0.08, seatY + 0.78, seatY + 1.04, -0.12, 0.12, VCOL.skin);
  vbox(G, x - 0.17, x + 0.1, seatY + 0.95, seatY + 1.1, -0.14, 0.14, VCOL.helmet);
}
const VTYPES = [
  { name: 'hatch', len: 3.8, w: 1.7, f: 1.0, build(G) { const C = VCOL;
    vbox(G, -1.9, 1.9, 0.3, 0.82, -0.84, 0.84, C.W, 0, 1); vcabin(G, -1.75, 0.8, -1.55, 0.12, 0.82, 1.38, 0.8, C.glass); vbox(G, -1.55, 0.14, 1.38, 1.46, -0.74, 0.74, C.W, 0, 1);
    vbox(G, 1.88, 1.93, 0.58, 0.72, -0.78, -0.5, C.lamp, 1); vbox(G, 1.88, 1.93, 0.58, 0.72, 0.5, 0.78, C.lamp, 1);
    vbox(G, -1.93, -1.88, 0.62, 0.76, -0.8, -0.56, C.tail, 2); vbox(G, -1.93, -1.88, 0.62, 0.76, 0.56, 0.8, C.tail, 2); wheels(G, [-1.25, 1.25], 0.8, 0.3, 0.22, C.tyre); } },
  { name: 'sedan', len: 4.5, w: 1.75, f: 1.05, build(G) { const C = VCOL;
    vbox(G, -2.25, 2.25, 0.3, 0.84, -0.87, 0.87, C.W, 0, 1); vcabin(G, -1.35, 0.9, -0.95, 0.15, 0.84, 1.42, 0.83, C.glass); vbox(G, -0.97, 0.17, 1.42, 1.48, -0.76, 0.76, C.W, 0, 1);
    vbox(G, 2.23, 2.28, 0.6, 0.74, -0.8, -0.52, C.lamp, 1); vbox(G, 2.23, 2.28, 0.6, 0.74, 0.52, 0.8, C.lamp, 1);
    vbox(G, -2.28, -2.23, 0.64, 0.78, -0.82, -0.55, C.tail, 2); vbox(G, -2.28, -2.23, 0.64, 0.78, 0.55, 0.82, C.tail, 2); wheels(G, [-1.45, 1.45], 0.83, 0.31, 0.22, C.tyre); } },
  { name: 'suv', len: 4.6, w: 1.85, f: 1.0, build(G) { const C = VCOL;
    vbox(G, -2.3, 2.3, 0.4, 1.05, -0.92, 0.92, C.W, 0, 1); vcabin(G, -2.22, 1.05, -2.12, 0.42, 1.05, 1.74, 0.88, C.glass); vbox(G, -2.14, 0.44, 1.74, 1.82, -0.82, 0.82, C.W, 0, 1);
    vbox(G, 2.28, 2.33, 0.78, 0.92, -0.85, -0.55, C.lamp, 1); vbox(G, 2.28, 2.33, 0.78, 0.92, 0.55, 0.85, C.lamp, 1);
    vbox(G, -2.33, -2.28, 0.85, 1.0, -0.88, -0.6, C.tail, 2); vbox(G, -2.33, -2.28, 0.85, 1.0, 0.6, 0.88, C.tail, 2); wheels(G, [-1.5, 1.5], 0.88, 0.36, 0.26, C.tyre); } },
  { name: 'auto', len: 2.7, w: 1.4, f: 0.72, build(G) { const C = VCOL;
    vbox(G, -1.3, 0.95, 0.22, 0.85, -0.68, 0.68, C.green); vbox(G, 0.95, 1.36, 0.22, 1.02, -0.34, 0.34, C.green);
    vbox(G, 0.82, 0.96, 0.85, 1.5, -0.55, 0.55, C.glass); vbox(G, -1.36, 1.0, 1.52, 1.7, -0.72, 0.72, C.yellow);
    for (const [x, z] of [[-1.3, -0.66], [-1.3, 0.66], [0.9, -0.6], [0.9, 0.6]]) vbox(G, x - 0.03, x + 0.03, 0.85, 1.52, z - 0.03, z + 0.03, C.dark);
    vbox(G, -1.2, -0.3, 0.85, 1.25, -0.6, 0.6, C.dark); vbox(G, 1.34, 1.38, 0.7, 0.85, -0.12, 0.12, C.lamp, 1); vbox(G, -1.33, -1.3, 0.5, 0.62, -0.6, -0.45, C.tail, 2);
    vbox(G, 1.0, 1.36, 0, 0.44, -0.07, 0.07, C.tyre); vbox(G, -1.07, -0.63, 0, 0.44, -0.72, -0.58, C.tyre); vbox(G, -1.07, -0.63, 0, 0.44, 0.58, 0.72, C.tyre); } },
  { name: 'scooter', len: 1.85, w: 0.7, f: 0.9, two: true, build(G) { const C = VCOL;
    vbox(G, -0.75, 0.45, 0.25, 0.72, -0.21, 0.21, C.W, 0, 1); vbox(G, 0.45, 0.63, 0.25, 1.0, -0.24, 0.24, C.W, 0, 1); vbox(G, 0.52, 0.62, 1.0, 1.07, -0.36, 0.36, C.dark);
    vbox(G, 0.6, 0.65, 0.82, 0.92, -0.1, 0.1, C.lamp, 1); vbox(G, -0.78, -0.74, 0.55, 0.65, -0.1, 0.1, C.tail, 2);
    vbox(G, 0.42, 0.88, 0, 0.46, -0.05, 0.05, C.tyre); vbox(G, -0.85, -0.39, 0, 0.46, -0.05, 0.05, C.tyre); rider(G, -0.25, 0.72, C.shirt); } },
  { name: 'bike', len: 2.0, w: 0.75, f: 1.05, two: true, build(G) { const C = VCOL;
    vbox(G, -0.7, 0.55, 0.35, 0.78, -0.13, 0.13, C.W, 0, 1); vbox(G, 0.0, 0.5, 0.78, 0.95, -0.17, 0.17, C.W, 0, 1); vbox(G, -0.6, 0.05, 0.8, 0.9, -0.15, 0.15, C.dark);
    vbox(G, 0.5, 0.58, 0.95, 1.02, -0.4, 0.4, C.dark); vbox(G, 0.62, 0.68, 0.8, 0.95, -0.1, 0.1, C.lamp, 1); vbox(G, -0.74, -0.7, 0.62, 0.72, -0.08, 0.08, C.tail, 2);
    vbox(G, 0.52, 1.02, 0, 0.5, -0.05, 0.05, C.tyre); vbox(G, -0.98, -0.48, 0, 0.5, -0.06, 0.06, C.tyre); rider(G, -0.3, 0.82, C.shirt); } },
  { name: 'tempo', len: 3.8, w: 1.55, f: 0.8, build(G) { const C = VCOL;
    vbox(G, 0.9, 1.86, 0.35, 1.85, -0.75, 0.75, C.W, 0, 1); vbox(G, 1.84, 1.88, 1.1, 1.7, -0.68, 0.68, C.glass); vbox(G, -1.86, 0.9, 0.35, 0.72, -0.78, 0.78, C.dark);
    vbox(G, -1.86, 0.9, 0.72, 1.12, -0.78, -0.72, C.W, 0, 1); vbox(G, -1.86, 0.9, 0.72, 1.12, 0.72, 0.78, C.W, 0, 1); vbox(G, -1.86, -1.8, 0.72, 1.12, -0.78, 0.78, C.W, 0, 1);
    vbox(G, 1.86, 1.9, 0.55, 0.68, -0.72, -0.48, C.lamp, 1); vbox(G, 1.86, 1.9, 0.55, 0.68, 0.48, 0.72, C.lamp, 1); vbox(G, -1.9, -1.86, 0.45, 0.58, -0.76, -0.56, C.tail, 2);
    wheels(G, [-1.2, 1.3], 0.72, 0.27, 0.2, C.tyre); } },
  { name: 'truck', len: 7.6, w: 2.4, f: 0.68, build(G) { const C = VCOL, cargo = C255(214, 120, 40), cab = C255(232, 190, 60);
    vbox(G, 2.2, 3.8, 0.55, 2.95, -1.2, 1.2, cab); vbox(G, 3.78, 3.82, 1.7, 2.6, -1.1, 1.1, C.glass); vbox(G, -3.8, 2.1, 0.7, 3.25, -1.25, 1.25, cargo, 0, 1);
    vbox(G, 3.8, 3.85, 0.75, 0.95, -1.1, -0.8, C.lamp, 1); vbox(G, 3.8, 3.85, 0.75, 0.95, 0.8, 1.1, C.lamp, 1); vbox(G, -3.85, -3.8, 0.75, 0.95, -1.2, -0.9, C.tail, 2);
    wheels(G, [-2.6, -1.6, 2.9], 1.15, 0.5, 0.35, C.tyre); } },
];
let SIGS = null, TRAF = null, PEDS = null;
const _vm = new THREE.Matrix4(), _vp = new THREE.Vector3(), _vq = new THREE.Quaternion(), _vs = new THREE.Vector3(1, 1, 1), _vy = new THREE.Vector3(0, 1, 0), _vc = new THREE.Color();
function sigState(si, ph) {   // 0 red, 1 amber, 2 green; 72 s cycle, two phases
  const t = ((performance.now() / 1000 + SIGS.off[si]) % 72 + 72) % 72;
  if (ph === 0) return t < 30 ? 2 : t < 34 ? 1 : 0;
  return t >= 36 && t < 66 ? 2 : t >= 66 && t < 70 ? 1 : 0;
}
function buildSignals() {
  const S = META.signals; if (!S || !S.length) return;
  const G = new Geo(false), pole = C255(70, 74, 78), housing = C255(26, 28, 30);
  const PG = [], RG = [], IG = [], heads = [], armKey = new Map(), mouth = new Map(), off = [];
  const strip = (x0, z0, ux, uz, a0, a1, s0, s1, kind, W) => {   // ground quad: along u from s0..s1, across a0..a1
    const vx = -uz, vz = ux, b = PG.length / 2;
    for (const [a, sv] of [[a0, s0], [a1, s0], [a1, s1], [a0, s1]]) { PG.push(x0 + ux * sv + vx * a, z0 + uz * sv + vz * a); RG.push(a, sv, W, kind); }
    IG.push(b, b + 1, b + 2, b, b + 2, b + 3);
  };
  S.forEach(([cx, cz, of, arms], si) => {
    off.push(of);
    for (const [k, e, rz, ph, inb, ow, hw, sw, sx, sz, dx, dz] of arms) {
      strip(sx, sz, dx, dz, -hw, hw, 0, 3.6, 1, hw);                                        // zebra crossing
      mouth.set(k * 2 + e, rz + 4.7);                                                        // junction box edge on this arm
      if (!inb) continue;
      const Lx = -dz, Lz = dx;                                                               // left of incoming traffic
      if (ow) strip(sx, sz, dx, dz, -hw, hw, 4.2, 4.65, 2, hw); else strip(sx, sz, dx, dz, 0, hw, 4.2, 4.65, 2, hw);   // stop line
      armKey.set(k * 2 + e, { si, ph, stop: rz + 4.6 });
      // the pole on this arm's kerb, just back from the stop line; where that spot is on another road (the other half of a
      // split road, a slip road, the crossing road) it steps further back along the kerb, and with nowhere clear there is none
      let px = 0, pz = 0, ok = false;
      for (const back of [4.9, 7.5, 10.5, 14]) {
        px = sx + dx * back + Lx * (hw + 0.9); pz = sz + dz * back + Lz * (hw + 0.9);
        if (roadClearance(px, pz, -1, 2) >= 0.35 && !underDeck(px, pz, 1) && !nearPier(px, pz, 1)) { ok = true; break; }
      }
      if (!ok) continue;
      const tall = hw >= 5;
      cbox(G, px, pz, dx, dz, 0.09, 0.09, 0, tall ? 6.3 : 3.7, pole);
      PROP_COL.circ.push([px, pz, 0.14, tall ? 6.3 : 3.7]);
      heads.push([px + Lx * 0.0, 2.55, pz, dx, dz, si, ph]);
      if (tall) {
        const ax = px - Lx * hw * 0.42, az = pz - Lz * hw * 0.42;
        cbox(G, ax, az, -dz, dx, hw * 0.42, 0.07, 6.05, 6.2, pole);
        heads.push([px - Lx * hw * 0.8, 4.95, pz - Lz * hw * 0.8, dx, dz, si, ph]);
      }
    }
  });
  for (const [hx, hy, hz, dx, dz] of heads) {
    cbox(G, hx, hz, dx, dz, 0.15, 0.2, hy, hy + 1.0, housing);
    cbox(G, hx + dx * 0.18, hz + dz * 0.18, dx, dz, 0.04, 0.22, hy + 1.0, hy + 1.04, housing);
  }
  const m = G.mesh(POLX); m.castShadow = false; group.ground.add(m);
  const PAINT = groundMat(`
    float a = vR.x, s = vR.y, k = vR.w; float pa = fwidth(a);
    if (k < 1.5) { if (fract(a / 1.1) > 0.55) discard; }
    diffuseColor.rgb = pow(vec3(0.92, 0.92, 0.88), vec3(2.2));`, '', { vHead: 'attribute vec4 aR; varying vec4 vR;', vBody: 'vR = aR;', fHead: 'varying vec4 vR;' });
  const paint = flatTiles(new Float32Array(PG), { aR: new THREE.Float32BufferAttribute(RG, 4) }, new Uint32Array(IG), [[PAINT, 5.2]]);
  for (const t of paint) group.ground.add(t);
  // lamps: three per head, recoloured as the phases change
  const lg = new THREE.BoxGeometry(0.06, 0.29, 0.29);
  const lamps = new THREE.InstancedMesh(lg, new THREE.MeshBasicMaterial({ color: 0xffffff }), heads.length * 3);
  lamps.frustumCulled = false; lamps.renderOrder = 10; lamps.userData.icOk = true;
  heads.forEach(([hx, hy, hz, dx, dz], h) => {
    for (let q = 0; q < 3; q++) {
      _vp.set(hx + dx * 0.17, hy + 0.82 - q * 0.31, hz + dz * 0.17); _vq.setFromAxisAngle(_vy, Math.atan2(-dz, dx)); _vm.compose(_vp, _vq, _vs);
      lamps.setMatrixAt(h * 3 + q, _vm);
    }
  });
  group.ground.add(lamps);
  SIGS = { off, heads, lamps, armKey, mouth, mesh: m, paint, last: -1 };
  updateSignalLamps(true);
}
const SIG_ON = [C255(255, 40, 30).map((v) => v * 4), C255(255, 170, 20).map((v) => v * 4), C255(40, 255, 110).map((v) => v * 4)], SIG_OFF = [C255(60, 18, 16), C255(62, 46, 14), C255(16, 52, 30)];
function updateSignalLamps(force) {
  if (!SIGS) return;
  const tick = Math.floor(performance.now() / 250); if (!force && tick === SIGS.last) return; SIGS.last = tick;
  SIGS.heads.forEach(([, , , , , si, ph], h) => {
    const st = sigState(si, ph);
    for (let q = 0; q < 3; q++) { const lit = (q === 0 && st === 0) || (q === 1 && st === 1) || (q === 2 && st === 2); SIGS.lamps.setColorAt(h * 3 + q, _vc.fromArray(lit ? SIG_ON[q] : SIG_OFF[q])); }
  });
  SIGS.lamps.instanceColor.needsUpdate = true;
}
// ---- road graph for traffic and people
// Per point: a smoothed tangent and a miter-scaled left normal (drawn direction), so lane offsets bend smoothly round
// vertices instead of jumping; per node: how many road ends meet there and the widest carriageway (junction box size).
function streetGraph() {
  const R = ROADS, n = R.n, np = R.xy.length / 2, S = new Float32Array(np), L = new Float32Array(n), ends = new Int32Array(n * 2), nodes = new Map(), list = [];
  const TX = new Float32Array(np), TZ = new Float32Array(np), MX = new Float32Array(np), MZ = new Float32Array(np);
  const key = (x, z) => (Math.round(x) + 60000) * 200000 + (Math.round(z) + 60000);
  for (let i = 0; i < n; i++) {
    const p = R.start[i], c = R.lens[i];
    S[p] = 0; for (let j = 1; j < c; j++) S[p + j] = S[p + j - 1] + Math.hypot(R.xy[(p + j) * 2] - R.xy[(p + j - 1) * 2], R.xy[(p + j) * 2 + 1] - R.xy[(p + j - 1) * 2 + 1]) * 0.5;
    L[i] = S[p + c - 1];
    for (let j = 0; j < c; j++) {
      const q = p + j; let ix = 0, iz = 0, ox = 0, oz = 0;
      if (j > 0) { ix = R.xy[q * 2] - R.xy[q * 2 - 2]; iz = R.xy[q * 2 + 1] - R.xy[q * 2 - 1]; const l = Math.hypot(ix, iz) || 1; ix /= l; iz /= l; }
      if (j < c - 1) { ox = R.xy[q * 2 + 2] - R.xy[q * 2]; oz = R.xy[q * 2 + 3] - R.xy[q * 2 + 1]; const l = Math.hypot(ox, oz) || 1; ox /= l; oz /= l; }
      if (j === 0) { ix = ox; iz = oz; } if (j === c - 1) { ox = ix; oz = iz; }
      let tx = ix + ox, tz = iz + oz; const tl = Math.hypot(tx, tz);
      if (tl < 1e-3) { tx = ox; tz = oz; } else { tx /= tl; tz /= tl; }
      const ch = Math.max(0.55, tx * ox + tz * oz);
      TX[q] = tx; TZ[q] = tz; MX[q] = tz / ch; MZ[q] = -tx / ch;
    }
    for (const e of [0, 1]) {
      const q = e ? p + c - 1 : p, k = key(R.xy[q * 2] * 0.5, R.xy[q * 2 + 1] * 0.5);
      let id = nodes.get(k); if (id == null) { id = list.length; nodes.set(k, id); list.push([]); }
      ends[i * 2 + e] = id; list[id].push(i * 2 + e);
    }
  }
  const deg = new Uint8Array(list.length), nodeH = new Float32Array(list.length), NX = new Float32Array(list.length), NZ = new Float32Array(list.length);
  list.forEach((a, id) => {
    deg[id] = Math.min(255, a.length);
    for (const ke of a) nodeH[id] = Math.max(nodeH[id], R.hw[ke >> 1] / 10);
    const ke = a[0], i = ke >> 1, q = ke & 1 ? R.start[i] + R.lens[i] - 1 : R.start[i]; NX[id] = R.xy[q * 2] * 0.5; NZ[id] = R.xy[q * 2 + 1] * 0.5;
  });
  // junction clusters: the nodes of one crossing (dual carriageways meet in 2-4 nodes) share one junction box
  const jc = new Int32Array(list.length).map((_, k) => k), find = (k) => { while (jc[k] !== k) { jc[k] = jc[jc[k]]; k = jc[k]; } return k; };
  const ng = new Map(), JC = 32;
  for (let id = 0; id < list.length; id++) if (deg[id] >= 3) { const g = Math.floor(NX[id] / JC) * 65536 + Math.floor(NZ[id] / JC); let b = ng.get(g); if (!b) ng.set(g, (b = [])); b.push(id); }
  for (let id = 0; id < list.length; id++) {
    if (deg[id] < 3) continue; const gx = Math.floor(NX[id] / JC), gz = Math.floor(NZ[id] / JC);
    for (let u = gx - 1; u <= gx + 1; u++) for (let w = gz - 1; w <= gz + 1; w++) for (const o of ng.get(u * 65536 + w) || []) {
      if (o !== id && (NX[o] - NX[id]) ** 2 + (NZ[o] - NZ[id]) ** 2 < 28 * 28) { const ra = find(id), rb = find(o); if (ra !== rb) jc[ra] = rb; }
    }
  }
  for (let id = 0; id < list.length; id++) jc[id] = find(id);
  // roads drawn on top of another carriageway for most of their length (duplicate service ways, overlapping links):
  // closed to traffic, or cars on the two would drive through each other
  const ghost = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (L[i] < 25) continue; const p = R.start[i], c = R.lens[i]; let m = 0;
    for (let j = 0; j < c; j++) if ((R.pmask[(p + j) * 2] & 1) && (R.pmask[(p + j) * 2 + 1] & 1)) m++;
    if (m > c * 0.6) ghost[i] = 1;
  }
  const CELL = 200, grid = new Map();
  for (let i = 0; i < n; i++) {
    const p = R.start[i], c = R.lens[i];
    for (let j = 0; j < c; j += 3) { const g = Math.floor(R.xy[(p + j) * 2] * 0.5 / CELL) * 4096 + Math.floor(R.xy[(p + j) * 2 + 1] * 0.5 / CELL); let a = grid.get(g); if (!a) grid.set(g, (a = [])); if (a[a.length - 1] !== i) a.push(i); }
  }
  Object.assign(R, { S, L, ends, nodes: list, grid, CELL, TX, TZ, MX, MZ, deg, nodeH, jc, ghost });
  busClear();
}
// Measured against the busway as drawn: every road the bus lanes run along gives up the width they (and their kerb and
// railing) take; a road with the busway down its middle that wasn't widened for it is closed to cars.
function busClear() {
  const R = ROADS, B = TR && TR.brts; if (!B || !B.lines) return;
  const C = 20, G = new Map(), S = []; R.bmid = new Int8Array(R.n);
  for (const ln of B.lines) {
    const p = ln.pts;
    for (let k = 0; k + 3 < p.length; k += 2) {
      const s = S.length; S.push(p[k], p[k + 1], p[k + 2], p[k + 3]);
      for (let gx = Math.floor(Math.min(p[k], p[k + 2]) / C); gx <= Math.floor(Math.max(p[k], p[k + 2]) / C); gx++)
        for (let gz = Math.floor(Math.min(p[k + 1], p[k + 3]) / C); gz <= Math.floor(Math.max(p[k + 1], p[k + 3]) / C); gz++) { const key = hk(gx, gz); let a = G.get(key); if (!a) G.set(key, (a = [])); a.push(s); }
    }
  }
  // stations: the busway is wider beside each island (bus lanes both sides), and nothing crosses an island or its ramps
  const STN = B.stations || [], SC2 = 60, SG = new Map();
  STN.forEach((s, k) => { const key = hk(Math.floor(s.x / SC2), Math.floor(s.z / SC2)); let l = SG.get(key); if (!l) SG.set(key, (l = [])); l.push(k); });
  const nearSt = (x, z, r) => { for (let gx = Math.floor((x - r) / SC2); gx <= Math.floor((x + r) / SC2); gx++) for (let gz = Math.floor((z - r) / SC2); gz <= Math.floor((z + r) / SC2); gz++) for (const k of SG.get(hk(gx, gz)) || []) { const s = STN[k]; if ((s.x - x) ** 2 + (s.z - z) ** 2 < r * r) return s; } return null; };
  const SA = BRTS_ST_LEN / 2 + 9.5, SB = BRTS_ST_W / 2 + BRTS_HW + 0.4;
  const segHitsIsland = (s, x0, z0, x1, z1) => {   // Liang-Barsky clip of a segment against the island rectangle in its own frame
    const a0 = (x0 - s.x) * s.ux + (z0 - s.z) * s.uz, b0 = (x0 - s.x) * s.uz - (z0 - s.z) * s.ux;
    const a1 = (x1 - s.x) * s.ux + (z1 - s.z) * s.uz, b1 = (x1 - s.x) * s.uz - (z1 - s.z) * s.ux;
    let t0 = 0, t1 = 1; const da = a1 - a0, db = b1 - b0;
    for (const [p, q] of [[-da, a0 + SA], [da, SA - a0], [-db, b0 + SB], [db, SB - b0]]) {
      if (Math.abs(p) < 1e-9) { if (q < 0) return false; continue; }
      const r = q / p; if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; } else { if (r < t0) return false; if (r < t1) t1 = r; }
    }
    return true;
  };
  R.bwide = new Uint8Array(R.n);
  let nc = 0, nx = 0, ni = 0;
  for (let i = 0; i < R.n; i++) {
    if (R.cls[i] === 7 || R.br[i]) continue;
    {   // does this road run through a station island?
      const p0 = R.start[i], c = R.lens[i]; let hit = false, along = false;
      for (let j = 0; j + 1 < c && !hit; j++) {
        const q = p0 + j, x0 = R.xy[q * 2] * 0.5, z0 = R.xy[q * 2 + 1] * 0.5, x1 = R.xy[q * 2 + 2] * 0.5, z1 = R.xy[q * 2 + 3] * 0.5;
        const s = nearSt((x0 + x1) / 2, (z0 + z1) / 2, Math.hypot(x1 - x0, z1 - z0) / 2 + 40); if (!s) continue;
        if (segHitsIsland(s, x0, z0, x1, z1)) { if (R.flag[i] & 2) along = true; else hit = true; }
      }
      if (hit) { R.ghost[i] = 1; ni++; continue; }
      if (along) R.bwide[i] = 1;   // a widened BRTS road past a station: traffic keeps outside the station's bus lanes
    }
    const p0 = R.start[i], c = R.lens[i], H = R.hw[i] / 10, reach = H + 4.8, centre = R.flag[i] & 2, ms = [];
    let cnt = 0, mid = 0, mL = 0, mR = 0, inside = 0;
    for (let j = 0; j < c; j++) {
      const q = p0 + j, x = R.xy[q * 2] * 0.5, z = R.xy[q * 2 + 1] * 0.5, tx = R.TX[q], tz = R.TZ[q];
      let best = 1e9, bm = 0, near = 1e9;
      for (let gx = Math.floor(x / C) - 1; gx <= Math.floor(x / C) + 1; gx++) for (let gz = Math.floor(z / C) - 1; gz <= Math.floor(z / C) + 1; gz++) {
        const a = G.get(hk(gx, gz)); if (!a) continue;
        for (const s of a) {
          const ax = S[s], az = S[s + 1], dx = S[s + 2] - ax, dz = S[s + 3] - az, l2 = dx * dx + dz * dz; if (l2 < 1e-4) continue;
          const t = clamp(((x - ax) * dx + (z - az) * dz) / l2, 0, 1), ex = ax + dx * t - x, ez = az + dz * t - z, d = Math.hypot(ex, ez);
          if (d < near) near = d;
          const l = Math.sqrt(l2); if (Math.abs((dx * tx + dz * tz) / l) < 0.5) continue;           // only where the busway runs alongside
          if (d < best && d < reach) { best = d; bm = ex * tz - ez * tx; }                          // + = busway left of the drawn direction
        }
      }
      if (near < 4.3) inside++;
      if (best > 1e8) continue;
      cnt++; ms.push(bm); if (Math.abs(bm) < 2.5) mid++;
      const bh = nearSt(x, z, 30) ? 7.3 : 4.8;   // beside a station the bus lanes run either side of the island
      const intr = bh - (Math.abs(bm) - H); if (intr > 0) { if (bm > 0) mL = Math.max(mL, intr); else mR = Math.max(mR, intr); }
    }
    if (!cnt && !(R.cls[i] === 4 && inside >= 2)) continue;
    if (centre) {   // widened BRTS road: keep traffic outside the bus lanes wherever they actually run
      ms.sort((p, q) => p - q); const m = ms[ms.length >> 1]; R.bmid[i] = clamp(Math.round(m * 10), -127, 127); continue;
    }
    if (mid > c * 0.3 || inside > c * 0.35 || (R.cls[i] === 4 && inside >= 2) || Math.min(mL, mR) > 0) { R.ghost[i] = 1; nx++; continue; }   // slip links through the busway too   // busway down the middle (or both sides): no room for cars
    const v = Math.max(mL, mR); if (!v) continue;
    if (v > 2 * H - 2.6) { R.ghost[i] = 1; nx++; continue; }
    const cur = R.bclr[i] / 10; if (v > cur) { R.bclr[i] = Math.min(255, Math.round(v * 10)); R.flag[i] = (R.flag[i] & ~4) | (mL > mR ? 4 : 0); nc++; }
  }
  STATS.busClear = [nc, nx, ni];
}
function roadAt(i, s, dir, off, out) {   // world position + heading at distance s along road i, `off` metres left of travel
  const R = ROADS, p = R.start[i], c = R.lens[i], S = R.S, len = R.L[i];
  s = s < 0 ? 0 : s > len ? len : s;
  let lo = 0, hi = c - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (S[p + m] <= s) lo = m; else hi = m; }
  const f = clamp((s - S[p + lo]) / Math.max(1e-3, S[p + hi] - S[p + lo]), 0, 1), g = 1 - f, a = p + lo, b = p + hi, o = off * dir;
  out.x = (R.xy[a * 2] * g + R.xy[b * 2] * f) * 0.5 + (R.MX[a] * g + R.MX[b] * f) * o;
  out.z = (R.xy[a * 2 + 1] * g + R.xy[b * 2 + 1] * f) * 0.5 + (R.MZ[a] * g + R.MZ[b] * f) * o;
  const hx = (R.TX[a] * g + R.TX[b] * f) * dir, hz = (R.TZ[a] * g + R.TZ[b] * f) * dir, hl = Math.hypot(hx, hz) || 1;
  out.hx = hx / hl; out.hz = hz / hl;
  out.y = R.br[i] ? R.zp[a] * g + R.zp[b] * f + 0.06 : 0.03;
  return out;
}
// usable band for traffic moving `dir` on road i, in metres left of travel: one-way roads use the whole carriageway,
// two-way roads the left half (outside the bus lanes on BRTS roads), minus whatever the busway takes beside it
const _ls = [0, 0];
function laneSpan(i, dir, out) {
  const R = ROADS, H = R.hw[i] / 10, fl = R.flag[i], bc = R.bclr[i] / 10;
  let lo = -H, hi = H;
  if (bc > 0) { if (fl & 4) hi -= bc; else lo += bc; }
  const bm = R.bmid ? R.bmid[i] / 10 : 0, bi = R.bwide && R.bwide[i] ? 7.4 : 4.8;
  if (fl & 1) {
    if (fl & 2) { if (H - (bm + bi) >= (bm - bi) + H) { out[0] = bm + bi; out[1] = hi; } else { out[0] = lo; out[1] = bm - bi; } }   // the wider side of the bus lanes
    else { out[0] = dir > 0 ? lo : -hi; out[1] = dir > 0 ? hi : -lo; }
  } else if (fl & 2) { if (dir > 0) { out[0] = bm + bi; out[1] = hi; } else { out[0] = bi - bm; out[1] = -lo; } }
  else { out[0] = 0.3; out[1] = dir > 0 ? hi : -lo; }
  return out[1] - out[0];
}
function laneCount(i, dir) { const w = laneSpan(i, dir, _ls); return w < 1.6 ? 0 : Math.max(1, Math.floor(w / 3.2)); }
function laneOff(i, lane, dir) {   // lane 0 = kerb side
  const w = laneSpan(i, dir, _ls); if (w < 1.6) return (_ls[0] + _ls[1]) / 2;
  const nl = Math.max(1, Math.floor(w / 3.2)); return _ls[1] - (Math.min(lane, nl - 1) + 0.5) * w / nl;
}
function nextRoad(i, dir, walk) {   // pick the road to carry on onto at the node ahead
  const R = ROADS, node = R.ends[i * 2 + (dir > 0 ? 1 : 0)], opts = [], wts = [], dots = [];
  const q = dir > 0 ? R.start[i] + R.lens[i] - 1 : R.start[i], tx = R.TX[q] * dir, tz = R.TZ[q] * dir;
  for (const ke of R.nodes[node]) {
    const j = ke >> 1, e = ke & 1; if (j === i) continue;
    const d2 = e === 0 ? 1 : -1;
    if (R.cls[j] === 7) continue;                                     // the busway is for buses (and nobody walks it)
    if (walk) { if (R.br[j] || R.ghost[j] || R.sw[j] < 5) continue; }
    else { if ((R.flag[j] & 1) && d2 < 0) continue; if (R.cls[j] === 0 && R.cls[i] > 2) continue; if (R.ghost[j] || !laneCount(j, d2)) continue; }
    const a = e === 0 ? R.start[j] : R.start[j] + R.lens[j] - 1, dot = tx * R.TX[a] * d2 + tz * R.TZ[a] * d2;
    opts.push(j, d2); wts.push((0.25 + Math.max(0, dot) ** 2 * 2.5) * (walk ? 1 : 0.6 + R.cls[j] * 0.25)); dots.push(dot);
  }
  if (!wts.length) return null;
  if (!walk && dots.some((d) => d >= -0.55)) dots.forEach((d, k) => { if (d < -0.55) wts[k] = 0; });   // no hairpins unless there is no other way
  let r = Math.random() * wts.reduce((a, b) => a + b, 0);
  for (let k = 0; k < wts.length; k++) { r -= wts[k]; if (r <= 0) return [opts[k * 2], opts[k * 2 + 1]]; }
  return [opts[opts.length - 2], opts[opts.length - 1]];
}
// visible ground box (bounding box of the view quad), refreshed whenever the view changes
let VBOX = null;
function setViewBox(Q) {
  let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
  for (const [x, z] of Q) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z; }
  VBOX = { x0, x1, z0, z1 };
}
const inBox = (B, x, z, m = 0) => x > B.x0 - m && x < B.x1 + m && z > B.z0 - m && z < B.z1 + m;
// writes a yaw-only instance transform (local +x forward) straight into an instance matrix array
function putYaw(arr, k, x, y, z, hx, hz, sc) {
  const o = k * 16;
  arr[o] = hx * sc; arr[o + 1] = 0; arr[o + 2] = hz * sc; arr[o + 3] = 0;
  arr[o + 4] = 0; arr[o + 5] = sc; arr[o + 6] = 0; arr[o + 7] = 0;
  arr[o + 8] = -hz * sc; arr[o + 9] = 0; arr[o + 10] = hx * sc; arr[o + 11] = 0;
  arr[o + 12] = x; arr[o + 13] = y; arr[o + 14] = z; arr[o + 15] = 1;
}
// as putYaw, pitched to a slope py (rise per horizontal metre): long vehicles lie along ramps and grades
function putYawP(arr, k, x, y, z, hx, hz, sc, py) {
  if (!py) { putYaw(arr, k, x, y, z, hx, hz, sc); return; }
  const o = k * 16, c = 1 / Math.sqrt(1 + py * py), sn = py * c;
  arr[o] = hx * c * sc; arr[o + 1] = sn * sc; arr[o + 2] = hz * c * sc; arr[o + 3] = 0;
  arr[o + 4] = -hx * sn * sc; arr[o + 5] = c * sc; arr[o + 6] = -hz * sn * sc; arr[o + 7] = 0;
  arr[o + 8] = -hz * sc; arr[o + 9] = 0; arr[o + 10] = hx * sc; arr[o + 11] = 0;
  arr[o + 12] = x; arr[o + 13] = y; arr[o + 14] = z; arr[o + 15] = 1;
}
const _pyA = {}, _pyB = {};
function flushInst(attr, n) {
  attr.needsUpdate = true;
  if (attr.clearUpdateRanges) { attr.clearUpdateRanges(); attr.addUpdateRange(0, Math.max(1, n) * attr.itemSize); }
}

// ---- vehicles: car-following (IDM), lane keeping, curved turns through junction boxes that are reserved before entry
const TYPE_MIX = {   // by road class group: hatch sedan suv auto scooter bike tempo truck
  big: [0.21, 0.15, 0.14, 0.16, 0.15, 0.12, 0.055, 0.015], mid: [0.18, 0.1, 0.08, 0.21, 0.23, 0.15, 0.05, 0], small: [0.1, 0.04, 0.04, 0.2, 0.38, 0.2, 0.04, 0],
};
const CAR_COLS = [[0.34, '#f2f2ee'], [0.18, '#b9bdc2'], [0.1, '#6d7278'], [0.1, '#b3261e'], [0.08, '#1f4e9c'], [0.08, '#202226'], [0.05, '#7a2632'], [0.04, '#c99a3c'], [0.03, '#2e6b4a']];
const TWO_COLS = [[0.25, '#e9e9e6'], [0.2, '#1c1c1f'], [0.15, '#a8221c'], [0.12, '#2b4f9e'], [0.1, '#9aa0a6'], [0.08, '#c08a2a'], [0.1, '#5c6066']];
// switched-off vehicle types never spawn; the density target shrinks by their share so the kept ones look as usual
const VALLOW = ['hatch', 'sedan', 'suv', 'auto', 'scooter', 'bike', 'tempo', 'truck'].map((n) => CFG.vehicles.includes(n));
const VSHARE = TYPE_MIX.mid.reduce((a, w, t) => a + (VALLOW[t] ? w : 0), 0);
const pickCol = (tab) => { let r = Math.random(); for (const [w, c] of tab) { r -= w; if (r <= 0) return new THREE.Color(c); } return new THREE.Color(tab[0][1]); };
const IDM = { car: { a: 1.5, b: 3.0, T: 1.2, s0: 1.8 }, two: { a: 2.2, b: 3.5, T: 0.8, s0: 1.2 }, heavy: { a: 0.9, b: 2.5, T: 1.6, s0: 2.5 } };
const TR_CELL = 12, CAR_CAP = 160, SPAWN_W = [0.03, 0.12, 0.15, 0.45, 0.4, 0.9, 1, 0, 1, 1];
const hk = (gx, gz) => (gx + 8192) * 16384 + (gz + 8192);
function initTraffic() {
  streetGraph();
  const meshes = VTYPES.map((t) => {
    const G = new Geo(true); t.build(G);
    const im = new THREE.InstancedMesh(G.mesh(VEHMAT).geometry, VEHMAT, CAR_CAP);
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let k = 0; k < CAR_CAP; k++) im.setColorAt(k, _vc.set(1, 1, 1));
    im.count = 0; im.castShadow = false; im.receiveShadow = true; im.frustumCulled = false; im.renderOrder = 10; im.visible = false;
    group.ground.add(im); return im;
  });
  planWorks(); buildWorks();
  TRAF = { cars: [], fresh: [], meshes, slots: VTYPES.map(() => []), cdirty: VTYPES.map(() => false), H: new Map(), nxt: new Int32Array(2048),
    box: new Map(), wait: new Map(), id: 0, shown: false, stat: [0, 0, 0] };
}
function carNear(x, z, r) {
  const TT = TRAF, g0 = Math.floor((x - r) / TR_CELL), g1 = Math.floor((x + r) / TR_CELL), h0 = Math.floor((z - r) / TR_CELL), h1 = Math.floor((z + r) / TR_CELL);
  for (let a = g0; a <= g1; a++) for (let b = h0; b <= h1; b++) {
    for (let o = TT.H.get(hk(a, b)) ?? -1; o >= 0; o = TT.nxt[o]) { const d = TT.cars[o]; if ((d.x - x) ** 2 + (d.z - z) ** 2 < r * r) return true; }
  }
  for (const d of TT.fresh) if ((d.x - x) ** 2 + (d.z - z) ** 2 < r * r) return true;
  return false;
}
function spawnCar(B, V, inside) {
  const RD = ROADS, TT = TRAF;
  for (let tries = 0; tries < 10; tries++) {
    const x = B.x0 + Math.random() * (B.x1 - B.x0), z = B.z0 + Math.random() * (B.z1 - B.z0);
    if (!inside && inBox(V, x, z)) continue;
    const cell = RD.grid.get(Math.floor(x / RD.CELL) * 4096 + Math.floor(z / RD.CELL)); if (!cell) continue;
    const i = cell[(Math.random() * cell.length) | 0], c = RD.cls[i];
    if (RD.ghost[i] || Math.random() > SPAWN_W[c]) continue;
    const len = RD.L[i], n0 = RD.ends[i * 2], n1 = RD.ends[i * 2 + 1];
    const m0 = RD.deg[n0] >= 3 ? RD.nodeH[n0] + 6 : 3, m1 = RD.deg[n1] >= 3 ? RD.nodeH[n1] + 6 : 3;
    if (len - m0 - m1 < 4) continue;
    const dir = RD.flag[i] & 1 ? 1 : Math.random() < 0.5 ? 1 : -1, nl = laneCount(i, dir); if (!nl) continue;
    const mix = c >= 5 ? TYPE_MIX.big : c >= 3 ? TYPE_MIX.mid : TYPE_MIX.small;
    let rr = Math.random(), t = 0; for (; t < mix.length - 1; t++) { rr -= mix[t]; if (rr <= 0) break; }
    if (!VALLOW[t]) return;
    if (TT.slots[t].length >= CAR_CAP) continue;
    const T = VTYPES[t], vmax = [5, 7, 8, 10, 9, 12, 14, 9, 16, 19][c] * T.f * (0.85 + Math.random() * 0.25);
    const s = m0 + Math.random() * (len - m0 - m1), wk = WORKBY.get(i), jit = T.two ? (Math.random() - 0.5) * 1.1 : 0;
    let lane = (Math.random() * nl) | 0; if (wk && wk.dir === dir && lane === 0) lane = 1;   // kerb lane is shut there
    const car = { id: ++TT.id, t, i, dir, s, lane, jit, off: laneOff(i, lane, dir) + jit, v: 0, vmax, w: T.w, len: T.len, idm: T.two ? IDM.two : t >= 6 ? IDM.heavy : IDM.car,
      col: t === 3 ? new THREE.Color(1, 1, 1) : pickCol(T.two ? TWO_COLS : t === 7 ? [[1, '#e0a030']] : CAR_COLS),
      x: 0, y: 0, z: 0, hx: 1, hz: 0, rx: 1, rz: 0, mode: 0, cs: 0, plan: null, fa: 1, fade: 0, wait: 0, stuck: 0, blk: 0, slot: -1, dead: false };
    roadAt(i, s, dir, car.off, car);
    if (!inBox(B, car.x, car.z) || (!inside && inBox(V, car.x, car.z)) || carNear(car.x, car.z, 9)) continue;
    car.v = vmax * 0.6; car.rx = car.hx; car.rz = car.hz;
    car.slot = TT.slots[t].length; TT.slots[t].push(car); TT.meshes[t].setColorAt(car.slot, car.col); TT.cdirty[t] = true;
    TT.cars.push(car); TT.fresh.push(car); TT.stat[inside && inBox(V, car.x, car.z) ? 0 : 1]++;
    return car;
  }
  return null;
}
function releaseBox(c) {
  const pl = c.plan; if (!pl) return;
  if (pl.held) { const a = TRAF.box.get(pl.node); if (a) { const k = a.indexOf(c); if (k >= 0) a.splice(k, 1); if (!a.length) TRAF.box.delete(pl.node); } pl.held = false; }
  if (pl.queued) { const a = TRAF.wait.get(pl.node); if (a) { const k = a.indexOf(c); if (k >= 0) a.splice(k, 1); if (!a.length) TRAF.wait.delete(pl.node); } pl.queued = false; }
}
function dropCar(c) {
  const TT = TRAF, sl = TT.slots[c.t], last = sl.pop();
  if (last !== c) { sl[c.slot] = last; last.slot = c.slot; TT.meshes[c.t].setColorAt(last.slot, last.col); TT.cdirty[c.t] = true; }
  releaseBox(c); c.dead = true;
}
// cubic Bezier helpers for turns (P = [x0,z0, x1,z1, x2,z2, x3,z3])
const _bz = { x: 0, z: 0, hx: 1, hz: 0 }, _pa = { x: 0, y: 0, z: 0, hx: 1, hz: 0, len: 0 }, _pb = { x: 0, y: 0, z: 0, hx: 1, hz: 0, len: 0 };
function bez(P, u, o) {
  const v = 1 - u, a = v * v * v, b = 3 * v * v * u, c = 3 * v * u * u, d = u * u * u;
  o.x = a * P[0] + b * P[2] + c * P[4] + d * P[6]; o.z = a * P[1] + b * P[3] + c * P[5] + d * P[7];
  const da = -3 * v * v, db = 3 * v * v - 6 * v * u, dc = 6 * v * u - 3 * u * u, dd = 3 * u * u;
  const hx = da * P[0] + db * P[2] + dc * P[4] + dd * P[6], hz = da * P[1] + db * P[3] + dc * P[5] + dd * P[7], l = Math.hypot(hx, hz);
  if (l > 1e-6) { o.hx = hx / l; o.hz = hz / l; }
  return o;
}
function bezCtrl(P, a, b, tight) {
  const ch = Math.hypot(b.x - a.x, b.z - a.z), k = tight ? Math.max(ch * 0.42, 3.2) : ch * 0.42;
  P[0] = a.x; P[1] = a.z; P[2] = a.x + a.hx * k; P[3] = a.z + a.hz * k; P[4] = b.x - b.hx * k; P[5] = b.z - b.hz * k; P[6] = b.x; P[7] = b.z;
}
function bezTable(P, t) {
  let px = P[0], pz = P[1]; t[0] = 0; _bz.hx = 1; _bz.hz = 0;
  for (let k = 1; k <= 16; k++) { bez(P, k / 16, _bz); t[k] = t[k - 1] + Math.hypot(_bz.x - px, _bz.z - pz); px = _bz.x; pz = _bz.z; }
  return t[16];
}
function bezAt(P, t, d, o) {
  if (d >= t[16]) return bez(P, 1, o); if (d <= 0) return bez(P, 0, o);
  let k = 0; while (k < 15 && t[k + 1] < d) k++;
  return bez(P, (k + (d - t[k]) / Math.max(1e-6, t[k + 1] - t[k])) / 16, o);
}
// plan the movement through the node ahead: next road, lane, mouth distances, the curve and a comfortable speed
function planTurn(c) {
  const RD = ROADS, i = c.i, dir = c.dir, len = RD.L[i], e = dir > 0 ? 1 : 0, node = RD.ends[i * 2 + e];
  let nx = nextRoad(i, dir, false), ut = false;
  if (!nx) { if (RD.flag[i] & 1) return { fade: true }; nx = [i, -dir]; ut = true; }
  const j = nx[0], d2 = nx[1], lj = RD.L[j];
  const qa = dir > 0 ? RD.start[i] + RD.lens[i] - 1 : RD.start[i], qb = d2 > 0 ? RD.start[j] : RD.start[j] + RD.lens[j] - 1;
  const t0x = RD.TX[qa] * dir, t0z = RD.TZ[qa] * dir, t3x = RD.TX[qb] * d2, t3z = RD.TZ[qb] * d2;
  const dot = clamp(t0x * t3x + t0z * t3z, -1, 1), th = Math.acos(dot), side = t3x * t0z - t3z * t0x;   // side > 0: turning left
  const deg = ut || laneCount(j, d2) < laneCount(i, dir) ? Math.max(3, RD.deg[node]) : RD.deg[node];   // U-turns and lane drops reserve the box too
  let ma, mb;
  if (ut) ma = mb = Math.min(5, len * 0.35);
  else if (deg >= 3) {
    const base = RD.nodeH[node] + 2.2, M = SIGS && SIGS.mouth;
    // wait a little further back than where turning cars finish, so right turns never sweep a waiting car's nose
    ma = Math.max(base + 3.0, (M && M.get(i * 2 + e)) || 0); mb = Math.max(base, (M && M.get(j * 2 + (d2 > 0 ? 0 : 1))) || 0);
  } else ma = mb = 1.0 + th * 2.6;
  ma = clamp(ma, 0.6, len * 0.45); mb = clamp(mb, 0.6, lj * 0.45);
  const nl2 = Math.max(1, laneCount(j, d2)), lane2 = ut ? nl2 - 1 : side > 0.3 ? 0 : side < -0.3 ? nl2 - 1 : Math.min(c.lane, nl2 - 1);
  const sA = dir > 0 ? len - ma : ma, sB = ut ? sA : d2 > 0 ? mb : lj - mb, offB = laneOff(j, lane2, d2) + c.jit;
  roadAt(i, sA, dir, laneOff(i, c.lane, dir) + c.jit, _pa); roadAt(j, sB, d2, offB, _pb);
  const tight = ut || dot < -0.5, P = new Float32Array(8); bezCtrl(P, _pa, _pb, tight);
  const ch = Math.hypot(_pb.x - _pa.x, _pb.z - _pa.z);
  const vlim = th < 0.12 ? 99 : clamp(Math.sqrt(2.6 * Math.max(1.5, ch / (2 * Math.max(0.05, Math.sin(th / 2))))), 2.2, 99);
  const sp = new Float32Array(26); for (let k = 0; k <= 12; k++) { bez(P, k / 12, _bz); sp[k * 2] = _bz.x; sp[k * 2 + 1] = _bz.z; }
  return { fade: false, turn: ut ? 1 : side > 0.3 ? -1 : side < -0.3 ? 1 : 0, j, d2, ma, sB, lane2, offB, P, sp, tbl: new Float32Array(17), L: 0, vlim, node: RD.jc[node], deg, from: i * 2 + e, y0: _pa.y, y1: _pb.y, tight, held: false, queued: false };
}
function pathsClash(a, b) {
  const A = a.plan.sp, B = b.plan.sp, lim = (a.w + b.w) / 2 + 0.6, l2 = lim * lim;
  for (let p = 0; p < 13; p++) for (let q = 0; q < 13; q++) { const dx = A[p * 2] - B[q * 2], dz = A[p * 2 + 1] - B[q * 2 + 1]; if (dx * dx + dz * dz < l2) return true; }
  return false;
}
function requestBox(c) {   // a junction box is entered only when no car inside (or waiting long) has a path that crosses ours
  const TT = TRAF, pl = c.plan, occ = TT.box.get(pl.node), wl = TT.wait.get(pl.node);
  if (occ) for (const o of occ) if (o !== c && o.plan && !(o.plan.from === pl.from && o.plan.j === pl.j && o.plan.lane2 === pl.lane2 && o.lane === c.lane) && pathsClash(c, o)) return false;   // same lane, same exit: just follow
  if (wl) for (const o of wl) {
    if (o === c || !o.plan) continue;
    if (o.wait > 4 && o.wait > c.wait + 0.5 && o.plan.from !== pl.from && pathsClash(c, o)) return false;
  }
  // never sweep through a car standing in the way (waiting at the box edge, stopped at the lights, queued on the exit)
  let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; const sp = pl.sp;
  for (let k = 0; k < 13; k++) { x0 = Math.min(x0, sp[k * 2]); x1 = Math.max(x1, sp[k * 2]); z0 = Math.min(z0, sp[k * 2 + 1]); z1 = Math.max(z1, sp[k * 2 + 1]); }
  for (let gx = Math.floor((x0 - 6) / TR_CELL); gx <= Math.floor((x1 + 6) / TR_CELL); gx++) for (let gz = Math.floor((z0 - 6) / TR_CELL); gz <= Math.floor((z1 + 6) / TR_CELL); gz++) {
    for (let k = TT.H.get(hk(gx, gz)) ?? -1; k >= 0; k = TT.nxt[k]) {
      const o = TT.cars[k]; if (o === c || o.dead || (o.mode === 1 && o.v > 0.5)) continue;
      if (o.i === c.i && o.dir === c.dir && (o.x - c.x) * c.hx + (o.z - c.z) * c.hz < 0) continue;   // behind me on my approach
      if (o.i === pl.j && o.dir === pl.d2 && o.mode === 0) continue;                 // ahead on my exit: just follow it
      const lim = (c.w + o.w) / 2 + 0.4, bx = o.hx * o.len / 2, bz = o.hz * o.len / 2;
      for (let q = 0; q < 13; q++) if (segD2(o.x - bx, o.z - bz, o.x + bx, o.z + bz, sp[q * 2], sp[q * 2 + 1]) < lim * lim) return false;
    }
  }
  if (pl.queued && wl) { const k = wl.indexOf(c); if (k >= 0) wl.splice(k, 1); if (!wl.length) TT.wait.delete(pl.node); pl.queued = false; }
  let a = occ; if (!a) TT.box.set(pl.node, (a = [])); a.push(c); pl.held = true; c.wait = 0;
  return true;
}
function idmAcc(P, v, v0, gap, vl) {
  let acc = P.a * (1 - (v / Math.max(0.5, v0)) ** 4);
  if (gap < 1e8) { const ss = P.s0 + Math.max(0, v * P.T + v * (v - vl) / (2 * Math.sqrt(P.a * P.b))); acc -= P.a * (ss / Math.max(0.1, gap)) ** 2; }
  return acc;
}
function stepTraffic(dt) {
  if (!TRAF) return false;
  const TT = TRAF, RD = ROADS, show = view.mpp < 1.7 && VBOX;
  if (!show) {
    if (TT.shown) { for (const c of TT.cars) dropCar(c); TT.cars.length = 0; TT.box.clear(); TT.wait.clear(); for (const m of TT.meshes) { m.count = 0; m.visible = false; } TT.shown = false; }
    return false;
  }
  if (!TT.shown) { for (const m of TT.meshes) m.visible = true; TT.shown = true; TT.fill = true; }
  if (TT.pause) return true;
  const V = WALK.on ? walkBox(230) : VBOX, M = 70, B = { x0: V.x0 - M, x1: V.x1 + M, z0: V.z0 - M, z1: V.z1 + M };   // on foot: a dense street around you
  const want = Math.round(clamp(Math.round((B.x1 - B.x0) * (B.z1 - B.z0) / 1e6 * 150), 110, 260) * (TT.boost || 1) * VSHARE);
  // retire cars that are out of sight beyond the margin, or have faded out
  let w = 0;
  for (const c of TT.cars) {
    if (c.dead) continue;
    if (!inBox(V, c.x, c.z, M + 50) || (c.fade && c.fa <= 0)) { dropCar(c); continue; }
    TT.cars[w++] = c;
  }
  TT.cars.length = w;
  if (TT.nxt.length < w + 64) TT.nxt = new Int32Array((w + 64) * 2);
  TT.H.clear();
  for (let k = 0; k < w; k++) { const c = TT.cars[k], key = hk(Math.floor(c.x / TR_CELL), Math.floor(c.z / TR_CELL)); TT.nxt[k] = TT.H.get(key) ?? -1; TT.H.set(key, k); }
  // top up: off-screen in the margin ring, or (when far short, e.g. right after zooming in) anywhere, growing in
  TT.fresh.length = 0;
  if (TT.cars.length >= want * 0.8) TT.fill = false;
  const inside = TT.fill || TT.cars.length < want * 0.3;
  for (let k = 0; k < 24 && TT.cars.length < want; k++) spawnCar(B, V, inside);
  const nAll = TT.cars.length; TT.nstep = (TT.nstep || 0) + 1; TT.lastDt = dt;
  for (let k = 0; k < nAll; k++) {
    const c = TT.cars[k], P = c.idm, len = RD.L[c.i];
    if (c.fade) c.fa = Math.max(0, c.fa - dt * 1.5); else if (c.fa < 1) c.fa = Math.min(1, c.fa + dt * 1.5);
    let de = c.dir > 0 ? len - c.s : c.s;
    if (c.mode === 0 && !c.plan && de < 45 + c.v * 2) {
      c.plan = planTurn(c);
      if (!c.plan.fade && c.plan.turn && de > 25) { const nl = laneCount(c.i, c.dir); if (nl > 1) { c.lane = c.plan.turn < 0 ? 0 : nl - 1; c.plan = planTurn(c); } }   // get in lane for the turn
    }
    const pl = c.plan;
    // whoever is in front of us (same way: follow; crossing right in front: the later arrival waits)
    let gap = 1e9, vl = 0;
    const gx = Math.floor((c.x + c.hx * 15) / TR_CELL), gz = Math.floor((c.z + c.hz * 15) / TR_CELL);
    for (let a = gx - 1; a <= gx + 1; a++) for (let b = gz - 1; b <= gz + 1; b++) {
      for (let o = TT.H.get(hk(a, b)) ?? -1; o >= 0; o = TT.nxt[o]) {
        if (o === k) continue; const d = TT.cars[o]; if (d.dead) continue;
        const rx = d.x - c.x, rz = d.z - c.z, al = rx * c.hx + rz * c.hz; if (al <= -c.len / 2 || al > 34) continue;
        const latA = Math.abs(rx * c.hz - rz * c.hx);
        const hd0 = c.hx * d.hx + c.hz * d.hz;
        if (hd0 > 0.2 && hd0 < 0.92 && c.id > d.id && al < 14) {   // converging at an angle (merges without a shared node): closest approach in the next 1.5 s
          const vx = d.v * d.hx - c.v * c.hx, vz = d.v * d.hz - c.v * c.hz, vv = vx * vx + vz * vz;
          const t = vv > 1e-4 ? clamp(-(rx * vx + rz * vz) / vv, 0, 1.5) : 0, mx = rx + vx * t, mz = rz + vz * t;
          if (mx * mx + mz * mz < ((c.w + d.w) / 2 + 0.7) ** 2) { gap = Math.min(gap, Math.max(0, Math.hypot(rx, rz) - (c.len + d.len) / 2)); vl = 0; }
        }
        if (al <= 0.05) { if (latA < (c.w + d.w) / 2 + 0.15 && c.id > d.id && hd0 > 0.2) { gap = Math.min(gap, 0); vl = 0; } continue; }
        if (latA > (c.w + d.w) / 2 + 0.25) continue;
        const hd = c.hx * d.hx + c.hz * d.hz, g = al - (c.len + d.len) / 2;
        if (hd > 0.5) { if (g < gap) { gap = g; vl = d.v * hd; } }
        else if (g < 5) { const yieldTo = (d.mode === 1 && c.mode === 0) || ((d.mode === 1) === (c.mode === 1) && d.id < c.id); if (yieldTo && g < gap) { gap = g; vl = 0; } }
      }
    }
    if (WALK.on && !WALK.ride) {   // somebody (you) on the road ahead: stop short of them
      const Pw = WALK.P, rr = WALK.mode === 'walk' ? RIDE_SPEC.walk.r : RIDE_SPEC[WALK.mode].len / 2, wx = Pw.x - c.x, wz = Pw.z - c.z, al = wx * c.hx + wz * c.hz;
      if (al > 0 && al < 40 && Math.abs(wx * c.hz - wz * c.hx) < c.w / 2 + rr + 0.5) { const g = al - c.len / 2 - rr - 1.5; if (g < gap) { gap = Math.max(0, g); vl = 0; } }
      if (c.touch && performance.now() - c.touch < 400) { gap = 0; vl = 0; }   // it is touching you: it stays put
    }
    // rain: drivers ease off, and wade through waterlogged stretches; the factor changes gradually, never a slam
    if (WXD.wetRoads || c.wk < 1) { const w0 = c.wk ?? 1; c.wk = w0 + ((WXD.wetRoads ? wxCarK(c) : 1) - w0) * Math.min(1, dt * 0.7); }
    let v0 = c.vmax * (c.wk ?? 1), og = 1e9;   // og: distance to a point we must be able to stop at (red light, busy junction, dead end)
    if (c.mode === 1) {   // on a curve: never sweep into anything standing on the rest of the path
      let hit = 1e9;
      for (const ahead of [2.5, 5, 8]) {
        bezAt(pl.P, pl.tbl, c.cs + ahead + c.len / 2, _pa);
        const gx = Math.floor(_pa.x / TR_CELL), gz = Math.floor(_pa.z / TR_CELL);
        for (let a = gx - 1; a <= gx + 1; a++) for (let b = gz - 1; b <= gz + 1; b++) for (let o = TT.H.get(hk(a, b)) ?? -1; o >= 0; o = TT.nxt[o]) {
          const d = TT.cars[o]; if (d === c || d.dead || d.v > 0.5) continue;
          const lim = (c.w + d.w) / 2 + 0.3, bx = d.hx * d.len / 2, bz = d.hz * d.len / 2;
          if (segD2(d.x - bx, d.z - bz, d.x + bx, d.z + bz, _pa.x, _pa.z) < lim * lim) hit = Math.min(hit, ahead - 0.6);
        }
        if (hit < 1e8) break;
      }
      if (hit < 1e8) {
        og = Math.min(og, hit + P.s0);
        if (pl.held && c.v < 0.3 && (c.blk += dt) > 1.0) releaseBox(c);   // stuck behind someone waiting for the box: let them have it
      } else if (!pl.held) { if (requestBox(c)) c.blk = 0; else og = Math.min(og, P.s0); }   // take the box back before moving on
    }
    if (c.mode === 0) {   // dug-up kerb lane ahead: move out of it in good time, or stop short of the cones
      const z = workZone(c);
      if (z) { const al = c.dir > 0 ? c.s : len - c.s; if (al > z[0] - 60 && al < z[1] + 2) { if (c.lane === 0) c.lane = 1; if (al < z[0] && Math.abs(c.off - (laneOff(c.i, 0, c.dir) + c.jit)) < 1.3) og = Math.min(og, z[0] - al - c.len / 2 + P.s0); } }
    }
    if (PEDS && PEDS.cross.length) for (const q of PEDS.cross) {   // somebody on the carriageway ahead: stop for them
      const rx = q.x - c.x, rz = q.z - c.z, al = rx * c.hx + rz * c.hz;
      if (al > 0 && al < 30 && Math.abs(rx * c.hz - rz * c.hx) < c.w / 2 + 0.9) og = Math.min(og, al - c.len / 2 - 1.2 + P.s0);
    }
    if (c.mode === 0 && pl) {
      if (pl.fade) { og = de - 0.5 - c.len / 2 + P.s0; if (de < 6 && c.v < 0.5) c.fade = 1; }
      else {
        const dcs = de - pl.ma, front = dcs - c.len / 2;
        v0 = Math.min(v0, Math.sqrt(pl.vlim * pl.vlim + 4.0 * Math.max(0, dcs)));
        let red = false;
        if (SIGS) {
          const arm = SIGS.armKey.get(c.i * 2 + (c.dir > 0 ? 1 : 0));
          if (arm) {
            const st = sigState(arm.si, arm.ph), dist = de - Math.max(arm.stop, pl.ma) - c.len / 2;
            if (st !== 2 && dist > -0.5 && (st === 0 || dist > 7)) { red = true; og = Math.min(og, dist + P.s0); if (pl.held) releaseBox(c); }
          }
        }
        if (!red && pl.deg >= 3 && !pl.held) {
          if (front < c.v * c.v / 4 + 14 && gap > front - 1 && !requestBox(c)) {
            if (!pl.queued) { let a = TT.wait.get(pl.node); if (!a) TT.wait.set(pl.node, (a = [])); a.push(c); pl.queued = true; }
            c.wait += dt;
          }
          if (!pl.held && front < c.v * c.v / 4 + 18) og = Math.min(og, front + P.s0);
        }
        if (!red && pl.deg >= 3 && !pl.held) {   // not cleared: keep well clear of the paths of the cars already in the box
          const occ = TT.box.get(pl.node);
          if (occ) for (const o of occ) { const sp = o.plan && o.plan.sp; if (!sp || o === c) continue;
            const lim = (c.w + o.w) / 2 + 1.0;
            for (let q = 0; q < 13; q++) { const rx = sp[q * 2] - c.x, rz = sp[q * 2 + 1] - c.z, al = rx * c.hx + rz * c.hz;
              if (al > -c.len / 2 && Math.abs(rx * c.hz - rz * c.hx) < lim) og = Math.min(og, al - c.len / 2 - o.w / 2 - 0.9 + P.s0); } }
        }
      }
    } else if (c.mode === 1) v0 = Math.min(v0, pl.vlim);
    let acc = idmAcc(P, c.v, v0, gap, vl);
    if (og < 1e8) acc = Math.min(acc, idmAcc(P, c.v, v0, og, 0));
    acc = clamp(acc, -9, P.a);
    c.v = Math.max(0, c.v + acc * dt);
    if (gap < 0.15 || og < P.s0 - 1.2) c.v = Math.min(c.v, 0.3 * Math.max(0, Math.min(gap, og - P.s0 + 1.2)));
    c.stuck = c.v < 0.05 ? c.stuck + dt : 0;
    if (c.stuck > 45 && !c.fade) { c.fade = 1; releaseBox(c); TT.stat[2]++; }
    // move
    if (c.mode === 0) {
      c.s += c.v * dt * c.dir; de = c.dir > 0 ? len - c.s : c.s;
      const tgt = laneOff(c.i, c.lane, c.dir) + c.jit, dl = tgt - c.off;
      if (Math.abs(dl) > 0.05) {   // changing lane: only into a gap (nobody alongside on that side)
        let free = true; const gx0 = Math.floor(c.x / TR_CELL), gz0 = Math.floor(c.z / TR_CELL);
        for (let a = gx0 - 1; a <= gx0 + 1 && free; a++) for (let b = gz0 - 1; b <= gz0 + 1 && free; b++) {
          for (let o = TT.H.get(hk(a, b)) ?? -1; o >= 0; o = TT.nxt[o]) {
            const d = TT.cars[o]; if (d === c || d.dead) continue;
            const rx = d.x - c.x, rz = d.z - c.z, al = rx * c.hx + rz * c.hz, lat = rx * c.hz - rz * c.hx;
            if (c.hx * d.hx + c.hz * d.hz > 0.5 && Math.abs(al) < (c.len + d.len) / 2 + 1.5 && lat * dl > 0 && Math.abs(lat) < (c.w + d.w) / 2 + Math.abs(dl) + 0.3) { free = false; break; }
          }
        }
        if (free) c.off += clamp(dl, -1.1 * dt, 1.1 * dt); else c.v = Math.max(0, c.v - 1.5 * dt);
      }
      if (pl && pl.fade) { if (de < 0.3) { c.s = c.dir > 0 ? len - 0.3 : 0.3; c.v = 0; c.fade = 1; } }
      else if (pl && de <= pl.ma) {
        if (pl.deg >= 3 && !pl.held) c.v = 0;   // not cleared yet: wait at the edge of the box
        else {
          roadAt(c.i, c.dir > 0 ? len - pl.ma : pl.ma, c.dir, c.off, _pa); roadAt(pl.j, pl.sB, pl.d2, pl.offB, _pb);
          bezCtrl(pl.P, _pa, _pb, pl.tight); pl.L = bezTable(pl.P, pl.tbl); pl.y0 = _pa.y; pl.y1 = _pb.y;
          const moved = Math.abs(pl.sp[0] - _pa.x) + Math.abs(pl.sp[1] - _pa.z) > 0.4;
          for (let k = 0; k <= 12; k++) { bez(pl.P, k / 12, _bz); pl.sp[k * 2] = _bz.x; pl.sp[k * 2 + 1] = _bz.z; }
          if (moved && pl.deg >= 3) { releaseBox(c); if (!requestBox(c)) c.v = 0; }   // the real path differs from the planned one: check it again
          if (pl.deg < 3 || pl.held) { c.mode = 1; c.cs = pl.ma - de; c.blk = 0; }
        }
      }
    } else {
      c.cs += c.v * dt;
      if (c.cs >= pl.L) {
        const over = c.cs - pl.L; releaseBox(c);
        c.i = pl.j; c.dir = pl.d2; c.lane = pl.lane2; c.off = pl.offB; c.s = clamp(pl.sB + over * pl.d2, 0, RD.L[pl.j]); c.mode = 0; c.plan = null;
      }
    }
    if (c.mode === 0) {
      roadAt(c.i, c.s, c.dir, c.off, c);
      if (RD.br[c.i]) { roadAt(c.i, c.s + 1.5, 1, 0, _pyA); roadAt(c.i, c.s - 1.5, 1, 0, _pyB); c.py = (_pyA.y - _pyB.y) / (Math.hypot(_pyA.x - _pyB.x, _pyA.z - _pyB.z) || 1) * c.dir; } else c.py = 0;
    } else { bezAt(pl.P, pl.tbl, c.cs, _bz); c.x = _bz.x; c.z = _bz.z; c.hx = _bz.hx; c.hz = _bz.hz; c.y = pl.y0 + (pl.y1 - pl.y0) * clamp(c.cs / Math.max(0.1, pl.L), 0, 1); c.py = (pl.y1 - pl.y0) / Math.max(0.1, pl.L); }
    {   // drawn heading turns at a bounded rate (no snapping on tight curves)
      const cr = c.rx * c.hz - c.rz * c.hx, dp = c.rx * c.hx + c.rz * c.hz, ang = Math.atan2(cr, dp), mx = 3.2 * dt;
      const t = clamp(ang, -mx, mx), ct = Math.cos(t), st = Math.sin(t), nx = c.rx * ct - c.rz * st, nz = c.rx * st + c.rz * ct;
      c.rx = nx; c.rz = nz;
    }
  }
  const zf = 1 - 0.85 * smoothstep(1.35, 1.7, view.mpp);   // shrink away as the flow streaks take over
  // draw: every car owns a fixed instance slot, so colours are uploaded only when cars come and go
  for (let t = 0; t < VTYPES.length; t++) {
    const im = TT.meshes[t], sl = TT.slots[t], arr = im.instanceMatrix.array;
    for (let q = 0; q < sl.length; q++) { const c = sl[q], f = c.fa, sc = (f >= 1 ? 1 : 0.2 + 0.8 * f * f * (3 - 2 * f)) * zf; putYawP(arr, q, c.x, c.y, c.z, c.rx, c.rz, sc, c.py || 0); }
    im.count = sl.length; flushInst(im.instanceMatrix, sl.length);
    if (TT.cdirty[t]) { im.instanceColor.needsUpdate = true; TT.cdirty[t] = false; }
  }
  return true;
}
// ---- pedestrians on the footpaths: keep left, sidestep oncoming walkers, queue or overtake slower ones, never overlap
const PEDMAT = new THREE.MeshLambertMaterial({ color: 0xffffff });
PEDMAT.onBeforeCompile = (sh) => {
  sh.uniforms.uTime = U.uTime;
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', '#include <common>\nattribute vec4 aR; attribute vec3 iShirt; attribute vec3 iPants; attribute float iPhase; uniform float uTime; varying vec3 vPC;')
    .replace('#include <begin_vertex>', `vec3 transformed = vec3(position);
      float swg = sin(uTime * 7.2 + iPhase);
      if (abs(aR.y) > 0.5) { float k = abs(aR.y) > 1.5 ? -0.5 : 0.42; transformed.x += swg * sign(aR.y) * k * (aR.z - position.y); }
      transformed.y += abs(swg) * 0.025;`)
    .replace('#include <color_vertex>', `#include <color_vertex>
      float pt = floor(aR.x + 0.5);
      vec3 skin = mix(vec3(0.16, 0.08, 0.04), vec3(0.42, 0.24, 0.15), fract(iPhase * 0.173));
      vPC = pt < 0.5 ? skin : (pt < 1.5 ? iShirt : (pt < 2.5 ? iPants : vec3(0.012, 0.01, 0.01)));`);
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vPC;').replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb = vPC;');
  wxPatch(sh);
};
const SHIRTS = ['#f1f1ec', '#9cc3e6', '#f29a2e', '#7a1f2b', '#2f7d4f', '#e8c547', '#d9578f', '#2b2d33', '#5a7fc2', '#c8463a', '#e7d9b9', '#4c3a6e'].map((c) => new THREE.Color(c));
const PANTS = ['#1f2a44', '#151517', '#8a7a5a', '#54575c', '#2c3e5c', '#6b4a33'].map((c) => new THREE.Color(c));
const PED_CAP = 240, PED_CELL = 3;
function initPeds() {
  const G = new Geo(true), P = (G2, x0, x1, y0, y1, z0, z1, part, swing, piv) => {
    const e = [part, swing, piv, 0], c = [1, 1, 1];
    lq(G2, [x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0], [1, 0, 0], e, c); lq(G2, [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0], e, c);
    lq(G2, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], e, c); lq(G2, [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [0, 0, -1], e, c);
    lq(G2, [x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1], [0, 1, 0], e, c);
  };
  P(G, -0.08, 0.08, 0.0, 0.84, 0.02, 0.15, 2, 1, 0.84); P(G, -0.08, 0.08, 0.0, 0.84, -0.15, -0.02, 2, -1, 0.84);
  P(G, -0.11, 0.11, 0.82, 1.4, -0.19, 0.19, 1, 0, 0); P(G, -0.06, 0.06, 0.86, 1.38, 0.19, 0.27, 1, -2, 1.38); P(G, -0.06, 0.06, 0.86, 1.38, -0.27, -0.19, 1, 2, 1.38);
  P(G, -0.07, 0.07, 1.4, 1.46, -0.06, 0.06, 0, 0, 0); P(G, -0.1, 0.1, 1.45, 1.68, -0.09, 0.09, 0, 0, 0); P(G, -0.11, 0.08, 1.62, 1.72, -0.1, 0.1, 3, 0, 0);
  const geo = G.mesh(PEDMAT).geometry;
  const shirt = new THREE.InstancedBufferAttribute(new Float32Array(PED_CAP * 3), 3), pants = new THREE.InstancedBufferAttribute(new Float32Array(PED_CAP * 3), 3), ph = new THREE.InstancedBufferAttribute(new Float32Array(PED_CAP), 1);
  geo.setAttribute('iShirt', shirt); geo.setAttribute('iPants', pants); geo.setAttribute('iPhase', ph);
  const im = new THREE.InstancedMesh(geo, PEDMAT, PED_CAP); im.count = 0; im.castShadow = false; im.frustumCulled = false; im.renderOrder = 10; im.visible = false;
  im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  group.ground.add(im);
  PEDS = { list: [], im, shirt, pants, ph, H: new Map(), nxt: new Int32Array(PED_CAP + 16), adirty: false, shown: false, cross: [] };
}
function pedAttrs(k, p) {
  const P = PEDS, sh = p.shirt, pa = p.pants || p.shirt;
  P.shirt.setXYZ(k, sh.r, sh.g, sh.b); P.pants.setXYZ(k, pa.r, pa.g, pa.b); P.ph.setX(k, p.ph); P.adirty = true;
}
const pedSideOk = (i, side) => { const R = ROADS; if (!R.bclr[i]) return true; return (R.flag[i] & 4 ? 1 : -1) !== side; };   // that side is busway
const pedW = (i) => Math.max(1.3, ROADS.sw[i] / 10 - 0.4);   // narrow footpaths: people spill onto the verge to pass
function pedPose(p) {   // on the footpath: side is in the road's drawn frame, lat runs across the footpath (0 kerb .. 1 outside)
  const RD = ROADS; roadAt(p.i, p.s, 1, p.side * (RD.hw[p.i] / 10 + 0.3 + p.lat * pedW(p.i)), p); p.hx *= p.dir; p.hz *= p.dir;
}
function footMasked(i, s, side) {   // footpath at s lies on another carriageway (a junction mouth, a slip road)?
  const RD = ROADS, p = RD.start[i], c = RD.lens[i], S = RD.S; let lo = 0, hi = c - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (S[p + m] <= s) lo = m; else hi = m; }
  const k = side > 0 ? 0 : 1; return (RD.pmask[(p + lo) * 2 + k] & 2) && (RD.pmask[(p + hi) * 2 + k] & 2);
}
function spawnPed(B, V, inside) {
  const RD = ROADS, P = PEDS;
  for (let tries = 0; tries < 10; tries++) {
    const x = B.x0 + Math.random() * (B.x1 - B.x0), z = B.z0 + Math.random() * (B.z1 - B.z0);
    if (!inside && inBox(V, x, z)) continue;
    const cell = RD.grid.get(Math.floor(x / RD.CELL) * 4096 + Math.floor(z / RD.CELL)); if (!cell) continue;
    const i = cell[(Math.random() * cell.length) | 0];
    if (RD.br[i] || RD.ghost[i] || RD.sw[i] < 6 || RD.cls[i] === 7 || Math.random() > 0.35 + RD.cls[i] * 0.08) continue;
    const len = RD.L[i]; if (len < 25) continue;
    const side = Math.random() < 0.5 ? 1 : -1, s = 4 + Math.random() * (len - 8);
    if (!pedSideOk(i, side) || footMasked(i, s, side)) continue;
    const lat = 0.2 + Math.random() * 0.6;
    const p = { i, dir: Math.random() < 0.5 ? 1 : -1, s, side, lat, pl: lat, v: 1.0 + Math.random() * 0.6, cv: 1.0, ph: Math.random() * 100, sc: 0.9 + Math.random() * 0.2,
      shirt: SHIRTS[(Math.random() * SHIRTS.length) | 0], pants: Math.random() < 0.25 ? null : PANTS[(Math.random() * PANTS.length) | 0],
      x: 0, y: 0, z: 0, hx: 1, hz: 0, rx: 1, rz: 0, mode: 0, cn: null, cd: 0, chk: Math.random() * 0.4, fa: 1, fade: 0 };
    pedPose(p);
    if (!inBox(B, p.x, p.z) || (!inside && inBox(V, p.x, p.z))) continue;
    let clash = false; for (const o of P.list) if ((o.x - p.x) ** 2 + (o.z - p.z) ** 2 < 1.0) { clash = true; break; }
    if (clash) continue;
    p.rx = p.hx; p.rz = p.hz; p.cv = p.v;
    pedAttrs(P.list.length, p); P.list.push(p); return p;
  }
  return null;
}
function pedNextRoad(p) {   // walked off the end of this footpath: carry on round the corner / across the mouth, or turn back
  const RD = ROADS, nx = nextRoad(p.i, p.dir, true);
  if (!nx) { p.dir = -p.dir; return; }
  const [j, d2] = nx, ts = p.side * p.dir, L2 = RD.L[j];
  const q = { i: j, dir: d2, s: d2 > 0 ? 0.3 : L2 - 0.3, side: ts * d2, lat: p.lat, x: 0, y: 0, z: 0, hx: 1, hz: 0 };
  pedPose(q);
  const dx = q.x - p.x, dz = q.z - p.z, d = Math.hypot(dx, dz);
  let run = 0; while (run < 20 && footMasked(j, q.s + d2 * (1 + run), q.side)) run += 2;   // its footpath starts across the mouth: fine if short
  if (d > 28 || run >= 20 || !pedSideOk(j, q.side)) { p.dir = -p.dir; return; }
  if (d < 0.4) { p.i = j; p.dir = d2; p.s = q.s; p.side = q.side; return; }
  p.mode = 2; p.cd = 0; p.wt = 0; p.cn = { ax: p.x, az: p.z, ay: p.y, bx: q.x, bz: q.z, by: q.y, L: d, j, d2, s: q.s, side: q.side };   // wait at the kerb
}
function segD2(ax, az, bx, bz, px, pz) { const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1, t = clamp(((px - ax) * dx + (pz - az) * dz) / l2, 0, 1), ex = ax + dx * t - px, ez = az + dz * t - pz; return ex * ex + ez * ez; }
function segSeg2(ax, az, bx, bz, cx, cz, dx, dz) {   // squared distance between segments AB and CD
  const o = (px, pz, qx, qz, rx, rz) => (qx - px) * (rz - pz) - (qz - pz) * (rx - px);
  const o1 = o(ax, az, bx, bz, cx, cz), o2 = o(ax, az, bx, bz, dx, dz), o3 = o(cx, cz, dx, dz, ax, az), o4 = o(cx, cz, dx, dz, bx, bz);
  if (o1 * o2 < 0 && o3 * o4 < 0) return 0;
  return Math.min(segD2(ax, az, bx, bz, cx, cz), segD2(ax, az, bx, bz, dx, dz), segD2(cx, cz, dx, dz, ax, az), segD2(cx, cz, dx, dz, bx, bz));
}
function roadClear(c) {   // no vehicle on the crossing, or due to reach it within ~4 s
  if (!TRAF || !TRAF.shown) return true;
  const TT = TRAF, g0 = Math.floor((Math.min(c.ax, c.bx) - 30) / TR_CELL), g1 = Math.floor((Math.max(c.ax, c.bx) + 30) / TR_CELL);
  const h0 = Math.floor((Math.min(c.az, c.bz) - 30) / TR_CELL), h1 = Math.floor((Math.max(c.az, c.bz) + 30) / TR_CELL);
  for (let a = g0; a <= g1; a++) for (let b = h0; b <= h1; b++) for (let o = TT.H.get(hk(a, b)) ?? -1; o >= 0; o = TT.nxt[o]) {
    const d = TT.cars[o]; if (!d || d.dead) continue;
    const look = Math.min(30, d.v * 4 + d.len / 2 + 1);
    if (segSeg2(c.ax, c.az, c.bx, c.bz, d.x - d.hx * d.len / 2, d.z - d.hz * d.len / 2, d.x + d.hx * look, d.z + d.hz * look) < 2.6 * 2.6) return false;
  }
  return true;
}
function stepPeds(dt) {
  if (!PEDS) return false;
  const P = PEDS, RD = ROADS, show = view.mpp < 0.9 && VBOX;
  if (!show) { if (P.shown) { P.list.length = 0; P.cross.length = 0; P.im.count = 0; P.im.visible = false; P.shown = false; } return false; }
  if (!P.shown) { P.im.visible = true; P.shown = true; P.fill = true; }
  const V = WALK.on ? walkBox(140) : VBOX, M = 30, B = { x0: V.x0 - M, x1: V.x1 + M, z0: V.z0 - M, z1: V.z1 + M };
  const want = WALK.on ? 110 : clamp(Math.round((B.x1 - B.x0) * (B.z1 - B.z0) / 1e6 * 110), 60, 200), L = P.list;
  for (let k = L.length - 1; k >= 0; k--) {   // retire (swap the last walker into the freed slot)
    const p = L[k]; if (inBox(V, p.x, p.z, M + 30) && !(p.fade && p.fa <= 0)) continue;
    const last = L.pop(); if (k < L.length) { L[k] = last; pedAttrs(k, last); }
  }
  if (L.length >= want * 0.8) P.fill = false;
  const inside = P.fill || L.length < want * 0.3;
  for (let k = 0; k < 10 && L.length < want && L.length < PED_CAP; k++) spawnPed(B, V, inside);
  P.H.clear();
  for (let k = 0; k < L.length; k++) { const p = L[k], key = hk(Math.floor(p.x / PED_CELL), Math.floor(p.z / PED_CELL)); P.nxt[k] = P.H.get(key) ?? -1; P.H.set(key, k); }
  const arr = P.im.instanceMatrix.array;
  const YOU = WALK.on && !WALK.ride ? WALK.P : null;
  for (let k = 0; k < L.length; k++) {
    const p = L[k];
    if (p.fade) p.fa = Math.max(0, p.fa - dt * 1.5); else if (p.fa < 1) p.fa = Math.min(1, p.fa + dt * 1.5);
    if (p.dead && pedDeadStep(p, dt)) { putYaw(arr, k, p.x, p.y, p.z, p.rx, p.rz, 0); continue; }   // down: they lie where they fell
    // neighbours: push = wanted sideways speed (m/s, + = to my left); lead = distance to someone I must not walk into
    let push = 0, lead = 1e9, leadV = 0;
    const gx = Math.floor(p.x / PED_CELL), gz = Math.floor(p.z / PED_CELL);
    for (let a = gx - 1; a <= gx + 1; a++) for (let b = gz - 1; b <= gz + 1; b++) {
      for (let o = P.H.get(hk(a, b)) ?? -1; o >= 0; o = P.nxt[o]) {
        if (o === k) continue; const q = L[o];
        const rx = q.x - p.x, rz = q.z - p.z, d2 = rx * rx + rz * rz; if (d2 > 6.25) continue;
        const al = rx * p.hx + rz * p.hz, lat = rx * p.hz - rz * p.hx, hd = p.hx * q.hx + p.hz * q.hz, d = Math.sqrt(d2);
        if (al > 0 && al < 2.4 && Math.abs(lat) < 0.6) {
          if (hd < -0.2) push += lat > 0.05 ? -0.35 : 0.75;            // oncoming: keep left (or stay right of someone already on my left)
          else if (q.cv < p.cv - 0.05) { push -= 0.5; if (al < lead) { lead = al; leadV = q.cv; } }   // slower ahead: overtake on the right
          else if (al < lead) { lead = al; leadV = q.cv * Math.max(0, hd); }
        }
        if (d < 0.6 && d > 1e-4) { push -= (lat >= 0 ? 1 : -1) * (0.6 - d) * 4; if (al > 0 && al < lead) { lead = al; leadV = Math.min(leadV, q.cv * Math.max(0, hd)); } }
      }
    }
    if (YOU && p.skin) {   // you, walking about: they keep left of you / overtake / wait like anyone else, and step round you
      const rx = YOU.x - p.x, rz = YOU.z - p.z, d2 = rx * rx + rz * rz;
      if (d2 < 9 && Math.abs(YOU.y - p.y) < 1.5) {
        const al = rx * p.hx + rz * p.hz, lat = rx * p.hz - rz * p.hx, d = Math.sqrt(d2);
        if (al > 0 && al < 2.8 && Math.abs(lat) < 0.75) {
          const yhx = Math.cos(YOU.th), yhz = Math.sin(YOU.th), hd = p.hx * yhx + p.hz * yhz;
          push += (lat > 0.05 ? -0.6 : 0.9) * (hd < -0.2 || YOU.v < 0.4 ? 1 : 0.6);
          if (al < lead) { lead = al; leadV = Math.max(0, YOU.v * hd); }
        }
        if (d < 0.75 && d > 1e-4) push -= (lat >= 0 ? 1 : -1) * (0.75 - d) * 4;
      }
    }
    if (p.skin && WCOL.tmap && WALK.on) {   // tree trunks on the footpath: walk round them
      const T = WCOL.T, TL = WCOL.tmap.get(colKey(Math.floor((p.x + p.hx * 1.2) / WCOL.cell), Math.floor((p.z + p.hz * 1.2) / WCOL.cell)));
      if (TL) for (const id of TL) {
        const o = id * 4, rx = T[o] - p.x, rz = T[o + 1] - p.z, al = rx * p.hx + rz * p.hz, lat = rx * p.hz - rz * p.hx;
        if (al > -0.3 && al < 2.2 && Math.abs(lat) < T[o + 2] + 0.45) push += lat > 0 ? -0.9 : 0.9;
      }
    }
    if (p.mode === 0) {
      const w = pedW(p.i), dl = 1 / (p.side * p.dir * w);
      if (push === 0) p.lat += clamp(p.pl - p.lat, -0.12 * dt, 0.12 * dt); else p.lat += clamp(push, -0.8, 0.8) * dt * dl;
      p.lat = clamp(p.lat, 0.04, 0.96);
    }
    let tv = p.v; if (p.flee > 0) { p.flee -= dt; tv = Math.max(tv, 3.6); }   // running from a fight
    if (lead < 1.8) tv = Math.min(tv, Math.max(0, leadV + (lead - 0.75) * 0.9));
    if (p.bumpT > 0) tv = 0;
    p.cv += clamp(tv - p.cv, -2.5 * dt, (p.flee > 0 ? 6 : 1.0) * dt);
    if (p.mode === 0) {
      p.s += p.cv * dt * p.dir;
      if ((p.chk -= dt) < 0) {   // a long stretch of footpath on another carriageway ahead: turn back instead
        p.chk = 0.4;
        p.onRoad = footMasked(p.i, p.s, p.side);
        if (footMasked(p.i, p.s + p.dir * 1.5, p.side)) { let run = 0; while (run < 18 && footMasked(p.i, p.s + p.dir * (1.5 + run), p.side)) run += 2; if (run >= 18) p.dir = -p.dir; }
      }
      const Lr = RD.L[p.i];
      if (p.s < 0 || p.s > Lr) { p.s = clamp(p.s, 0, Lr); pedNextRoad(p); }
      if (p.mode === 0) pedPose(p);
    }
    if (p.mode === 2) {   // at the kerb: cross when the road is clear (or after a long wait, when drivers will stop anyway)
      const c = p.cn; p.wt += dt; p.cv = 0; p.hx = (c.bx - c.ax) / c.L; p.hz = (c.bz - c.az) / c.L;
      if (p.wt > 0.6 && (roadClear(c) || p.wt > 14)) p.mode = 1;
    }
    if (p.mode === 1) {
      const c = p.cn; p.cd += p.cv * dt;
      if (p.cd >= c.L) { p.mode = 0; p.i = c.j; p.dir = c.d2; p.s = c.s; p.side = c.side; p.cn = null; pedPose(p); }
      else { const f = p.cd / c.L; p.x = c.ax + (c.bx - c.ax) * f; p.z = c.az + (c.bz - c.az) * f; p.y = c.ay + (c.by - c.ay) * f; p.hx = (c.bx - c.ax) / c.L; p.hz = (c.bz - c.az) / c.L; }
    }
    const kk = Math.min(1, dt * 9); p.rx += (p.hx - p.rx) * kk; p.rz += (p.hz - p.rz) * kk; const rl = Math.hypot(p.rx, p.rz) || 1; p.rx /= rl; p.rz /= rl;
    const f = p.fa, sc = p.skin || MKC.busy(p.x, p.z) ? 0 : p.sc * (f >= 1 ? 1 : 0.2 + 0.8 * f * f * (3 - 2 * f));   // (nobody walks through the market's tables)
    putYaw(arr, k, p.x, p.y, p.z, p.rx, p.rz, sc);
  }
  P.cross.length = 0; for (const p of L) if (p.mode === 1 || (p.mode === 0 && p.onRoad)) P.cross.push(p);
  P.im.count = L.length; flushInst(P.im.instanceMatrix, L.length);
  if (P.adirty) { P.shirt.needsUpdate = true; P.pants.needsUpdate = true; P.ph.needsUpdate = true; P.adirty = false; }
  return true;
}
function stepStreet(dt) {
  updateSignalLamps(false);
  if (SIGS) { const sv = view.mpp < 3.2; SIGS.mesh.visible = sv; SIGS.lamps.visible = sv; }
  const a = stepTraffic(dt), b = stepPeds(dt), c = stepPlay();
  return a || b || c;
}

// ---------------------------------------------------------------- road works and construction sites
// Road works: on a few wide roads the kerb lane of one direction is dug up for ~40 m behind a taper of cones and
// barricades, with a sign ahead, an excavator, a spoil heap and two workers; traffic merges out of that lane.
// Construction sites: chosen in the data build (mid-size plots beside big roads); a concrete frame part-way up, brick
// infill on the lower floors, a tower crane, tin hoarding and material heaps.
let WORKS = [], WORKBY = new Map();
function seeded(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function planWorks() {
  const RD = ROADS, rnd = seeded(7071), cand = [], picked = [];
  for (let i = 0; i < RD.n; i++) { const c = RD.cls[i]; if (c < 3 || c > 6 || c === 4 || RD.br[i] || (RD.flag[i] & 2) || RD.bclr[i] || RD.L[i] < 110) continue; cand.push(i); }
  for (let k = cand.length - 1; k > 0; k--) { const j = (rnd() * (k + 1)) | 0; [cand[k], cand[j]] = [cand[j], cand[k]]; }
  const P = { x: 0, y: 0, z: 0, hx: 1, hz: 0 };
  for (const i of cand) {
    if (WORKS.length >= 18) break;
    const dir = RD.flag[i] & 1 ? 1 : rnd() < 0.5 ? 1 : -1; if (laneCount(i, dir) < 2) continue;
    const L = RD.L[i]; roadAt(i, L / 2, 1, 0, P);
    if (picked.some(([x, z]) => (x - P.x) ** 2 + (z - P.z) ** 2 < 1300 * 1300)) continue;
    // keep clear of signal stop lines and junction mouths: the zone sits in the middle of the piece
    const len = Math.min(42, L * 0.3), s0 = (L - len) / 2, w = { i, dir, s0, s1: s0 + len, x: P.x, z: P.z };
    picked.push([P.x, P.z]); WORKS.push(w); WORKBY.set(i, w);
  }
}
function workZone(c) {   // [start, end] of the closed kerb lane ahead of / around car c in its travel distance, or null
  const w = WORKBY.get(c.i); if (!w || w.dir !== c.dir) return null;
  const L = ROADS.L[c.i]; return c.dir > 0 ? [w.s0, w.s1] : [L - w.s1, L - w.s0];
}
function buildWorks() {
  if (!WORKS.length) return;
  const G = new Geo(false), P = { x: 0, y: 0, z: 0, hx: 1, hz: 0 };
  const orange = C255(236, 98, 24), white = C255(238, 236, 230), dirt = C255(118, 96, 72), dark = C255(40, 40, 42), yellow = C255(238, 184, 36),
    glass = C255(40, 52, 60), skin = C255(150, 104, 76), vest = C255(250, 120, 20), helm = C255(250, 220, 40), pants = C255(46, 52, 74), grey = C255(120, 120, 116);
  const at = (w, s, off) => { roadAt(w.i, w.dir > 0 ? s : ROADS.L[w.i] - s, w.dir, off, P); return P; };   // s: distance along travel
  const cone = (x, z, y) => { cbox(G, x, z, 1, 0, 0.2, 0.2, y, y + 0.05, dark); cbox(G, x, z, 1, 0, 0.13, 0.13, y + 0.05, y + 0.32, orange); cbox(G, x, z, 1, 0, 0.1, 0.1, y + 0.32, y + 0.42, white); cbox(G, x, z, 1, 0, 0.07, 0.07, y + 0.42, y + 0.6, orange); };
  const worker = (x, z, y, hx, hz) => { cbox(G, x, z, hx, hz, 0.1, 0.17, y, y + 0.84, pants); cbox(G, x, z, hx, hz, 0.13, 0.22, y + 0.84, y + 1.42, vest); cbox(G, x, z, hx, hz, 0.1, 0.1, y + 1.42, y + 1.66, skin); cbox(G, x, z, hx, hz, 0.13, 0.13, y + 1.64, y + 1.76, helm); };
  for (const w of WORKS) {
    laneSpan(w.i, w.dir, _ls);
    const nl = laneCount(w.i, w.dir), lw = (_ls[1] - _ls[0]) / nl, kerb = _ls[1] - 0.35, edge = _ls[1] - lw - 0.05, mid = (kerb + edge) / 2;
    const L = ROADS.L[w.i], a0 = w.dir > 0 ? w.s0 : L - w.s1, a1 = w.dir > 0 ? w.s1 : L - w.s0;   // travel distances
    // dug strip
    for (let s = a0; s < a1 - 0.1; s += 3) { const e = Math.min(a1, s + 3); at(w, (s + e) / 2, mid); cbox(G, P.x, P.z, P.hx, P.hz, (e - s) / 2 + 0.05, Math.abs(kerb - edge) / 2 - 0.15, P.y, P.y + 0.035, dirt, true); }
    // cone taper in, cone line along the open lane, taper back out
    for (let s = a0 - 16; s <= a1 + 6; s += 2.4) {
      const off = s < a0 ? kerb + (edge - kerb) * (s - (a0 - 16)) / 16 : s > a1 ? edge + (kerb - edge) * (s - a1) / 6 : edge;
      at(w, s, off); cone(P.x, P.z, P.y);
    }
    // barricade boards across the closed lane at both ends (striped), sign ahead on the kerb
    for (const s of [a0 - 1, a1 + 1]) {
      at(w, s, mid); const vx = -P.hz, vz = P.hx, half = Math.abs(kerb - edge) / 2 - 0.2;
      for (const sg of [-1, 1]) cbox(G, P.x + vx * sg * half, P.z + vz * sg * half, P.hx, P.hz, 0.06, 0.06, P.y, P.y + 1.0, grey);
      for (let k = 0; k < 6; k++) { const f = -half + (k + 0.5) * (2 * half / 6); cbox(G, P.x + vx * f, P.z + vz * f, P.hx, P.hz, 0.04, half / 6, P.y + 0.62, P.y + 0.92, k % 2 ? white : orange); }
    }
    at(w, a0 - 34, _ls[1] + 0.6); cbox(G, P.x, P.z, P.hx, P.hz, 0.05, 0.05, P.y, P.y + 1.9, grey);
    cbox(G, P.x - P.hx * 0.06, P.z - P.hz * 0.06, P.hx, P.hz, 0.03, 0.5, P.y + 1.6, P.y + 2.5, yellow);
    // excavator, spoil heap, workers
    const xm = (a0 + a1) / 2; at(w, xm, mid); const ex = P.x, ez = P.z, ey = P.y, hx = P.hx, hz = P.hz, vx = -hz, vz = hx;
    cbox(G, ex, ez, hx, hz, 1.8, 1.1, ey, ey + 0.6, dark);
    cbox(G, ex, ez, hx, hz, 1.5, 1.0, ey + 0.6, ey + 1.5, yellow);
    cbox(G, ex + hx * 0.5 + vx * 0.4, ez + hz * 0.5 + vz * 0.4, hx, hz, 0.6, 0.5, ey + 1.5, ey + 2.6, glass);
    cbox(G, ex + hx * 2.6, ez + hz * 2.6, hx, hz, 1.3, 0.18, ey + 2.2, ey + 2.6, yellow);
    cbox(G, ex + hx * 3.8, ez + hz * 3.8, hx, hz, 0.18, 0.18, ey + 0.8, ey + 2.4, yellow);
    cbox(G, ex + hx * 3.9, ez + hz * 3.9, hx, hz, 0.35, 0.45, ey + 0.35, ey + 0.85, dark);
    at(w, xm - 9, mid); cbox(G, P.x, P.z, P.hx, P.hz, 2.2, Math.abs(kerb - edge) / 2 - 0.4, P.y, P.y + 0.55, dirt); cbox(G, P.x, P.z, P.hx, P.hz, 1.2, Math.abs(kerb - edge) / 2 - 0.9, P.y + 0.55, P.y + 0.95, dirt);
    at(w, xm + 7, mid + 0.5); worker(P.x, P.z, P.y, P.hx, P.hz);
    at(w, xm - 4, mid - 0.4); worker(P.x, P.z, P.y, -P.hz, P.hx);
  }
  const m = G.mesh(POLX); m.castShadow = false; m.receiveShadow = true; group.ground.add(m); WORKS.mesh = m;
}
function buildSites() {
  const S = META.sites; if (!S || !S.length) return;
  const G = new Geo(false);
  const conc = C255(196, 192, 182), concD = C255(160, 156, 148), brick = C255(178, 98, 70), steel = C255(70, 70, 72), yellow = C255(240, 186, 30),
    tin = C255(44, 96, 168), tinW = C255(232, 232, 228), sand = C255(206, 172, 120), net = C255(52, 120, 70), glass = C255(40, 52, 60), red = C255(196, 40, 30);
  for (const [x, z, ux, uz, W, D, fl, sd] of S) {
    const vx = -uz, vz = ux, F = (a, b) => [x + ux * a + vx * b, z + uz * a + vz * b], hw = W / 2 - 3, hd = D / 2 - 3;
    const built = Math.max(2, Math.round(fl * (0.3 + 0.6 * sd))), FH = 3.2, top = built * FH;
    // tin hoarding round the plot, with a gate gap on the long front
    for (const [a0, b0, a1, b1] of [[-W / 2, -D / 2, W / 2, -D / 2], [W / 2, -D / 2, W / 2, D / 2], [W / 2, D / 2, 3, D / 2], [-3 - 3, D / 2, -W / 2, D / 2], [-W / 2, D / 2, -W / 2, -D / 2]]) {
      const [px, pz] = F((a0 + a1) / 2, (b0 + b1) / 2), L = Math.hypot(a1 - a0, b1 - b0); if (L < 0.5) continue;
      const dx = (ux * (a1 - a0) + vx * (b1 - b0)) / L, dz = (uz * (a1 - a0) + vz * (b1 - b0)) / L;
      cbox(G, px, pz, dx, dz, L / 2, 0.05, 0, 2.3, tin); cbox(G, px, pz, dx, dz, L / 2, 0.06, 2.3, 2.45, tinW);
    }
    // columns, slabs, brick infill below the working floors, a green safety net on the top floors' long face
    const nx = Math.max(2, Math.round(2 * hw / 6) + 1), nz = Math.max(2, Math.round(2 * hd / 6) + 1);
    for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
      const [px, pz] = F(-hw + 2 * hw * i / (nx - 1), -hd + 2 * hd * j / (nz - 1));
      cbox(G, px, pz, ux, uz, 0.28, 0.28, 0, top + 1.4, i % 2 ? conc : concD);
    }
    for (let f = 1; f <= built; f++) {
      const [px, pz] = F(0, 0), part = f === built ? 0.55 : 1;
      const [qx, qz] = F(-hw * (1 - part), 0);
      cbox(G, qx, qz, ux, uz, hw * part + 0.3, hd + 0.3, f * FH - 0.25, f * FH, conc);
      if (f <= built - 2) for (const sg of [-1, 1]) {
        const [bx, bz] = F(0, sg * hd); cbox(G, bx, bz, ux, uz, hw, 0.12, (f - 1) * FH, f * FH - 0.25, brick);
        const [cx2, cz2] = F(sg * hw, 0); cbox(G, cx2, cz2, vx, vz, hd, 0.12, (f - 1) * FH, f * FH - 0.25, brick);
      }
      if (f > built - 2) { const [nxp, nzp] = F(0, hd + 0.5); cbox(G, nxp, nzp, ux, uz, hw + 0.4, 0.04, (f - 1) * FH, f * FH, net); }
    }
    // tower crane beside the frame: mast, slewing jib (angle varies by site), counter-jib with weights, cab, hook
    const [mx, mz] = F(-W / 2 - 3.5, -D / 2 + 4), mh = top + 16, ang = sd * Math.PI * 2, jx = Math.cos(ang), jz = Math.sin(ang), jl = Math.max(W, D) * 1.05;
    cbox(G, mx, mz, 1, 0, 2.2, 2.2, 0, 0.8, concD);
    for (let y = 0.8; y < mh; y += 4) cbox(G, mx, mz, 1, 0, 0.8, 0.8, y, Math.min(mh, y + 3.6), yellow);
    cbox(G, mx, mz, jx, jz, 0.9, 0.9, mh, mh + 2.2, yellow); cbox(G, mx + jx * 0.4 - jz * 1.2, mz + jz * 0.4 + jx * 1.2, jx, jz, 0.7, 0.5, mh + 0.2, mh + 1.8, glass);
    cbox(G, mx + jx * jl / 2, mz + jz * jl / 2, jx, jz, jl / 2, 0.5, mh + 1.4, mh + 2.3, yellow);
    cbox(G, mx - jx * 6, mz - jz * 6, jx, jz, 6, 0.5, mh + 1.4, mh + 2.3, yellow);
    cbox(G, mx - jx * 10, mz - jz * 10, jx, jz, 1.4, 0.9, mh - 0.4, mh + 1.4, concD);
    cbox(G, mx, mz, 1, 0, 0.3, 0.3, mh + 2.2, mh + 6.5, yellow); cbox(G, mx, mz, 1, 0, 0.18, 0.18, mh + 6.5, mh + 6.9, red);
    const hk = jl * (0.45 + 0.4 * ((sd * 7) % 1)), hx = mx + jx * hk, hz2 = mz + jz * hk;
    cbox(G, hx, hz2, 1, 0, 0.03, 0.03, top + 6, mh + 1.4, steel); cbox(G, hx, hz2, 1, 0, 0.35, 0.35, top + 5.2, top + 6, yellow);
    // sand and aggregate heaps, a rebar bundle
    const [sx, sz] = F(W / 2 - 4, D / 2 - 1.8); cbox(G, sx, sz, ux, uz, 2.0, 1.2, 0, 0.6, sand); cbox(G, sx, sz, ux, uz, 1.1, 0.7, 0.6, 1.0, sand);
    const [rx, rz] = F(-W / 2 + 6, D / 2 - 1.4); cbox(G, rx, rz, ux, uz, 3.5, 0.35, 0, 0.3, steel);
  }
  const m = G.mesh(POLX); m.castShadow = true; m.receiveShadow = true; group.ground.add(m);
}

// ---------------------------------------------------------------- Gyaspur depot (yard fan, stabled trains) and at-grade track
function railRun(G, pts, y, ballast, steel) {   // pts: [x,z,...] centreline of one track laid at grade
  for (let k = 0; k + 3 < pts.length; k += 2) {
    const ax = pts[k], az = pts[k + 1], bx = pts[k + 2], bz = pts[k + 3], L = Math.hypot(bx - ax, bz - az); if (L < 0.05) continue;
    const ux = (bx - ax) / L, uz = (bz - az) / L, mx = (ax + bx) / 2, mz = (az + bz) / 2, vx = -uz, vz = ux;
    cbox(G, mx, mz, ux, uz, L / 2 + 0.05, 1.5, y, y + 0.22, ballast, true);
    for (const g of [-0.7175, 0.7175]) cbox(G, mx + vx * g, mz + vz * g, ux, uz, L / 2 + 0.03, 0.035, y + 0.22, y + 0.36, steel, true);
  }
}
// ---------------------------------------------------------------- industry: stacks, process tanks, effluent tanks, smoke
let IND = null;
const stackMat = hook(new THREE.MeshLambertMaterial({ color: '#ffffff' }), {
  vHead: 'attribute float iLook; varying float vLook; varying float vV;', vBody: 'vLook = iLook; vV = position.y;',
  fHead: 'varying float vLook; varying float vV;',
  fColor: `int LK = int(vLook + 0.5);
  vec3 c = LK == 1 ? vec3(0.40, 0.15, 0.09) * (0.88 + 0.16 * step(0.5, fract(vWPos.y * 3.2))) : LK == 2 ? vec3(0.62, 0.61, 0.58) : vec3(0.40, 0.41, 0.43);
  if (LK == 2) { float b = step(0.84, vV) * step(0.5, fract((vV - 0.84) / 0.032 * 0.5)); c = mix(c, vec3(0.62, 0.05, 0.03), b); }
  else c *= 0.92 + 0.12 * step(0.5, fract(vWPos.y / 3.0));       // weld seams / brick lifts
  c = mix(c, vec3(0.03), smoothstep(0.90, 1.0, vV) * 0.85);      // soot round the mouth
  diffuseColor.rgb = c;
  if (LK == 2 && vV > 0.975) xEm = vec3(1.0, 0.05, 0.02) * 2.5 * uNight * step(0.5, fract(uTime * 0.6));`,
});
const smokeMat = new THREE.ShaderMaterial({
  uniforms: U, transparent: true, depthWrite: false,
  vertexShader: `attribute vec3 aSrc; attribute vec4 aPar;
  uniform float uTime; uniform float uMpp; uniform vec2 uWind;
  varying vec2 vUv; varying float vA; varying float vK; varying float vSeed;
  void main() {
    float kind = aPar.x, ph = aPar.y, kk = aPar.z, sc = aPar.w;
    vec3 c; float size, alpha;
    if (kind < 3.5) {
      bool pw = kind > 2.5, tx = kind > 0.5 && kind < 1.5;
      float a = fract(uTime * (pw ? 0.045 : 0.07) + kk + ph);
      float rise = pw ? 75.0 : tx ? 24.0 : 19.0, drift = pw ? 320.0 : tx ? 95.0 : 100.0;
      float jit = fract(sin(kk * 91.7 + ph * 13.1) * 43758.5) - 0.5;
      float wob = (sin(uTime * 0.55 + ph * 40.0 + kk * 9.0) * (pw ? 14.0 : 5.0) + jit * (pw ? 40.0 : 14.0)) * a;
      vec2 d = uWind * drift * a * (0.45 + 0.55 * a) + vec2(-uWind.y, uWind.x) * wob;
      c = vec3(aSrc.x + d.x, aSrc.y + rise * (1.0 - pow(1.0 - a, 2.4)), aSrc.z + d.y);
      size = sc * (1.3 + (pw ? 20.0 : tx ? 9.0 : 10.0) * a);
      alpha = smoothstep(0.0, 0.04, a) * pow(1.0 - a, tx ? 1.25 : 0.85);
    } else {   // haze over the estate: slow, broad, only from a distance
      float a = fract(uTime * 0.005 + ph);
      vec2 d = uWind * (a - 0.5) * 180.0;
      c = vec3(aSrc.x + d.x, aSrc.y, aSrc.z + d.y);
      size = sc * clamp(uMpp / 2.5, 1.0, 3.2); alpha = sin(3.14159 * a) * smoothstep(0.35, 1.6, uMpp);
    }
    if (alpha < 0.004) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vA = 0.0; return; }   // fully faded: no fill cost
    vec4 mv = viewMatrix * vec4(c, 1.0);
    mv.xy += position.xy * size;
    gl_Position = projectionMatrix * mv;
    vUv = position.xy; vA = alpha; vK = kind; vSeed = ph * 31.0 + kk * 7.0;
  }`,
  fragmentShader: NOISE + `varying vec2 vUv; varying float vA; varying float vK; varying float vSeed;
  void main() {
    int K = int(vK + 0.5);
    // chemical units: grey-brown; dye-house boilers on coal / lignite: near black; workshops: light grey; the power
    // station: white-grey; estate haze: a dull grey wash that takes the colour out of the ground
    vec3 col = K == 0 ? vec3(0.30, 0.29, 0.26) : K == 1 ? vec3(0.05, 0.05, 0.055) : K == 2 ? vec3(0.55, 0.55, 0.56) : K == 3 ? vec3(0.90, 0.90, 0.91) : vec3(0.36, 0.35, 0.34);
    float base = K == 0 ? 0.85 : K == 1 ? 0.72 : K == 2 ? 0.55 : K == 3 ? 0.85 : 0.18;
    float r = length(vUv) * 2.0, n = vnoise(vUv * 2.6 + vSeed) * 0.65 + vnoise(vUv * 5.3 + vSeed * 1.7) * 0.35;
    float a = (1.0 - smoothstep(0.35, 1.0, r + (n - 0.5) * 0.6)) * vA * base;
    if (a < 0.004) discard;
    col *= (0.82 + 0.36 * (vUv.y + 0.5)) * (0.75 + 0.5 * n);
    col = mix(col * vec3(0.30, 0.30, 0.36) + vec3(0.025, 0.02, 0.015), col, uDay) * mix(vec3(1.0), uSunCol, 0.5);
    gl_FragColor = vec4(col, a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`,
});
function buildIndustry() {
  const D = META.industry; if (!D) return;
  IND = { stacks: null, tanks: null, ponds: [], smoke: null };
  // stacks: tapered, open-topped; steel, brick or banded concrete
  const sg = new THREE.CylinderGeometry(0.72, 1.0, 1, 10, 1, true); sg.translate(0, 0.5, 0);
  const st = D.stacks, look = new Float32Array(st.length);
  const im = new THREE.InstancedMesh(sg, stackMat, st.length);
  st.forEach(([x, z, b, h, r, k, a, lk], i) => { _p.set(x, b, z); _q.identity(); _s.set(r, h, r); _m.compose(_p, _q, _s); im.setMatrixAt(i, _m); look[i] = lk; });
  sg.setAttribute('iLook', new THREE.InstancedBufferAttribute(look, 1));
  im.castShadow = true; im.receiveShadow = true; im.computeBoundingSphere(); group.ground.add(im); IND.stacks = im;
  // process / solvent tanks
  const tg = new THREE.CylinderGeometry(1, 1, 1, 14); tg.translate(0, 0.5, 0);
  const TCOL = ['#d9d6cf', '#a9adb1', '#8a5a3c', '#9fb6c8'].map((h) => new THREE.Color(h));
  const tk = new THREE.InstancedMesh(tg, new THREE.MeshLambertMaterial({ color: '#ffffff' }), Math.max(1, D.tanks.length));
  D.tanks.forEach(([x, z, r, h, c], i) => { _p.set(x, 0, z); _q.identity(); _s.set(r, h, r); _m.compose(_p, _q, _s); tk.setMatrixAt(i, _m); tk.setColorAt(i, TCOL[c]); });
  tk.count = D.tanks.length; tk.castShadow = true; tk.receiveShadow = true; tk.computeBoundingSphere(); group.ground.add(tk); IND.tanks = tk;
  // effluent tanks: a concrete box brim-full of whatever the dye house ran that day
  const n = Math.max(1, D.ponds.length);
  const box = new THREE.BoxGeometry(1, 1, 1); box.translate(0, 0.5, 0);
  const wat = new THREE.PlaneGeometry(1, 1); wat.rotateX(-Math.PI / 2);
  const pb = new THREE.InstancedMesh(box, new THREE.MeshLambertMaterial({ color: '#b9b4a8' }), n), pw = new THREE.InstancedMesh(wat, new THREE.MeshLambertMaterial({ color: '#ffffff' }), n);
  const WCOL = ['#2a2363', '#5a1020', '#1d3a26', '#4a3416'].map((h) => new THREE.Color(h));
  D.ponds.forEach(([x, z, ux, uz, w, d, c], i) => {
    _e.set(0, Math.atan2(-uz, ux), 0); _q.setFromEuler(_e);
    _p.set(x, 0, z); _s.set(w, 0.9, d); _m.compose(_p, _q, _s); pb.setMatrixAt(i, _m);
    _p.set(x, 0.92, z); _s.set(w - 0.5, 1, d - 0.5); _m.compose(_p, _q, _s); pw.setMatrixAt(i, _m); pw.setColorAt(i, WCOL[c]);
  });
  pb.count = pw.count = D.ponds.length;
  for (const m of [pb, pw]) { m.receiveShadow = true; m.castShadow = m === pb; m.computeBoundingSphere(); group.ground.add(m); IND.ponds.push(m); }
  // smoke: every particle's path is computed on the GPU from the clock, so it costs no JS per frame
  const act = st.filter((s) => s[6]), haze = D.haze, NP = (k) => (k === 3 ? 26 : 16);
  let N = haze.length * 3; for (const s of act) N += NP(s[5]);
  const src = new Float32Array(N * 3), par = new Float32Array(N * 4); let q = 0;
  for (const [x, z, b, h, r, k] of act) {
    const ph = hash1(x * 0.37 + z * 0.11), np = NP(k);
    for (let j = 0; j < np; j++) { src.set([x, b + h, z], q * 3); par.set([k, ph, j / np, k === 3 ? r * 2.4 : Math.max(2.2, r * 3.2)], q * 4); q++; }
  }
  for (const [x, z] of haze) for (let j = 0; j < 3; j++) { src.set([x + (j - 1) * 50, 22 + 12 * j, z], q * 3); par.set([4, hash1(x + z * 3 + j * 7.7), 0, 190 + 60 * j], q * 4); q++; }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  g.setAttribute('aSrc', new THREE.InstancedBufferAttribute(src, 3)); g.setAttribute('aPar', new THREE.InstancedBufferAttribute(par, 4));
  g.instanceCount = q;
  const sm = new THREE.Mesh(g, smokeMat); sm.frustumCulled = false; sm.renderOrder = 40; group.ground.add(sm); IND.smoke = sm;
  STATS.smoke = q;
}

// ---------------------------------------------------------------- weather: presets, rain cells, waterlogging, clouds
const WXK = {
  clear: { cover: 0, cloudA: 0, cloudC: '#ffffff', fog: '#cfd8e0', fogD: 0, fogH: 80, heat: 0, rain: 0, sunK: 1, hemiK: 1, grey: 0, bg: '#c9d8e6', bgK: 0, exp: 1, warm: 0 },
  clouds: { cover: 0.5, cloudA: 0.9, cloudC: '#ffffff', fog: '#d3dbe3', fogD: 0.06, fogH: 400, heat: 0, rain: 0, sunK: 1, hemiK: 1.08, grey: 0.12, bg: '#c2ccd6', bgK: 0.4, exp: 1, warm: 0 },
  monsoon: { cover: 0.4, cloudA: 0.9, cloudC: '#9aa3ad', fog: '#8f9aa5', fogD: 0.06, fogH: 200, heat: 0, rain: 1, sunK: 0.5, hemiK: 1.05, grey: 0.55, bg: '#87929d', bgK: 0.85, exp: 1.0, warm: 0 },
  fog: { cover: 0.12, cloudA: 0.45, cloudC: '#e8ecef', fog: '#d6dbdf', fogD: 0.5, fogH: 36, heat: 0, rain: 0, sunK: 0.5, hemiK: 1.25, grey: 0.5, bg: '#d3d8dc', bgK: 0.92, exp: 1.02, warm: 0 },
  heat: { cover: 0, cloudA: 0, cloudC: '#ffffff', fog: '#dcc08e', fogD: 0.13, fogH: 600, heat: 1, rain: 0, sunK: 1.25, hemiK: 0.95, grey: 0, bg: '#e9d2a8', bgK: 0.78, exp: 1.06, warm: 0.45 },
};
const WX_LABEL = { clear: 'Clear', clouds: 'Cloudy', monsoon: 'Monsoon', fog: 'Fog', heat: 'Heatwave' };
const wxMake = (n) => { const k = WXK[n]; return { ...k, cloudC: new THREE.Color(k.cloudC), fog: new THREE.Color(k.fog), bg: new THREE.Color(k.bg) }; };
let WXC = wxMake('clear'), wxFrom = null, wxTo = null, wxTt = 1, wxName = 'clear';
const _wc = new THREE.Color(), _wc2 = new THREE.Color();
// storm cells ride south-west -> north-east across the city; a long track so they enter and leave well outside it
const WXD = { dir: [0.6, -0.8], speed: 18, Lp: 36000, c0: [2000, 500], cells: [], pos: [], spots: null, lv: null, grid: new Map(),
  anim: 0, wetRoads: false, flashIn: 6, flashT: -1, mesh: {} };
const wxMod = (a, m) => ((a % m) + m) % m;
function wxCellPos(c, T) {
  const [dx, dz] = WXD.dir, a = wxMod(T * WXD.speed + c.ph, WXD.Lp) - WXD.Lp / 2;
  return [WXD.c0[0] - dz * c.off + dx * a, WXD.c0[1] + dx * c.off + dz * a];
}
function wxRainAt(x, z, pos) {
  let r = 0;
  WXD.cells.forEach((c, i) => { const p = pos[i], d = Math.hypot(x - p[0], z - p[1]) / c.r; if (d < 1) r = Math.max(r, c.I * (1 - smoothstep(0.2, 1, d))); });
  return r * WXC.rain;
}
function wxStartCells() {
  // the first cell is just upwind of where you are looking, so rain arrives within a minute; the others are spread
  // along and across the track so different parts of the city get their turn
  const [dx, dz] = WXD.dir, vx = view.tx - WXD.c0[0], vz = view.tz - WXD.c0[1], T = U.uWxT.value;
  const off0 = -vx * dz + vz * dx, along0 = vx * dx + vz * dz - 700, ph0 = wxMod(along0 + WXD.Lp / 2 - T * WXD.speed, WXD.Lp);
  WXD.cells = [[0, 3400, 1.0, 0], [4600, 3000, 0.85, 0.31], [-4700, 3600, 0.95, 0.58], [9300, 3200, 0.8, 0.16], [-9200, 3300, 0.9, 0.44], [1900, 2600, 0.7, 0.71]]
    .map(([o, r, I, f]) => ({ off: off0 + o, r, I, ph: ph0 + WXD.Lp * f }));
  if (WXD.lv) {   // replay the last ten minutes, so the water stands where it has just rained and nowhere else
    WXD.lv.fill(0); const keep = WXC.rain; WXC.rain = 1;
    for (let t = T - 600; t < T; t += 5) wxStepSpots(5, WXD.cells.map((c) => wxCellPos(c, t)));
    WXC.rain = keep;
  }
}
const WX_FILL = [1 / 40, 1 / 55, 1 / 30], WX_DRAIN = [1 / 420, 1 / 200, 1 / 90];   // underpass, reported area, minor road
function wxStepSpots(dt, pos) {
  const S = WXD.spots, lv = WXD.lv; if (!S) return false;
  const evap = 1 + 3 * WXC.heat; let any = false;
  for (let i = 0; i < S.length; i++) {
    const s = S[i], k = s[7], R = wxRainAt(s[0], s[1], pos);
    let v = lv[i] + dt * (R * WX_FILL[k] - WX_DRAIN[k] * evap * (R < 0.1 ? 1 : 0.25));
    v = clamp(v, 0, s[6]); lv[i] = v; if (v > 0.005) any = true;
  }
  return any;
}
function wxCarK(c) {
  let k = 1 - 0.22 * wxRainAt(c.x, c.z, WXD.pos);
  const L = WXD.grid.get(((Math.floor(c.x / 60) & 0xffff) << 16) | (Math.floor(c.z / 60) & 0xffff));
  if (L) for (const i of L) {
    const s = WXD.spots[i], v = WXD.lv[i]; if (v < 0.25) continue;
    const rx = c.x - s[0], rz = c.z - s[1], a = rx * s[2] + rz * s[3], b = rx * s[3] - rz * s[2];
    if ((a / (s[4] * 0.5 + 18)) ** 2 + (b / (s[5] * 0.5 + 2)) ** 2 < 1) k = Math.min(k, (2.2 + 5 * (1 - v)) / Math.max(4, c.vmax));   // slowing for it, then wading through
  }
  return k;
}
function wxApplyLight(p) {
  const W = WXC, day = 1 - p.night;
  sun.intensity = p.si * W.sunK;
  sun.color.lerp(_wc.setRGB(0.8, 0.83, 0.88), W.grey).lerp(_wc.set('#ffcf8a'), W.warm * day);
  hemi.intensity = p.hi * W.hemiK;
  hemi.color.lerp(_wc.setRGB(0.76, 0.78, 0.82), W.grey); hemi.groundColor.lerp(_wc.setRGB(0.45, 0.44, 0.42), W.grey * 0.5);
  scene.background.lerp(_wc2.copy(W.bg).multiplyScalar(0.1 + 0.9 * day), W.bgK);
  renderer.toneMappingExposure = p.exp * W.exp;
  U.uSunCol.value.copy(sun.color);
  U.uWxFogL.value = (sun.intensity * 0.42 * Math.max(0.15, Math.sin(THREE.MathUtils.degToRad(p.elev))) + hemi.intensity * 0.95) * 0.78;
}
function setWeather(name) {
  if (!WXK[name]) return;
  wxName = name; wxFrom = { ...WXC, cloudC: WXC.cloudC.clone(), fog: WXC.fog.clone(), bg: WXC.bg.clone() }; wxTo = wxMake(name); wxTt = 0;
  if (name === 'monsoon') wxStartCells();
  document.querySelectorAll('#wxbar button').forEach((b) => b.classList.toggle('on', b.dataset.w === name));
  dirty = true;
}
function wxBlend(t) {
  const a = wxFrom, b = wxTo, o = {};
  for (const k in b) o[k] = typeof b[k] === 'number' ? lerp(a[k], b[k], t) : a[k].clone().lerp(b[k], t);
  return o;
}
const WX_QUAD = (g) => { g.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0], 3)); g.setIndex([0, 1, 2, 0, 2, 3]); return g; };
const WX_OUT = `
  #include <tonemapping_fragment>
  #include <colorspace_fragment>`;
function buildWeather() {
  const M = WXD.mesh;
  // spots where water stands after rain
  const S = META.wlog || []; WXD.spots = S; WXD.lv = new Float32Array(S.length);
  S.forEach((s, i) => { for (const [ox, oz] of [[-1, 0], [1, 0], [0, 0]]) {
    const x = s[0] + s[2] * ox * s[4] * 0.5, z = s[1] + s[3] * ox * s[4] * 0.5, key = ((Math.floor(x / 60) & 0xffff) << 16) | (Math.floor(z / 60) & 0xffff);
    const L = WXD.grid.get(key) || []; if (!L.includes(i)) L.push(i); WXD.grid.set(key, L); } });
  if (S.length) {
    const g = new THREE.CircleGeometry(1, 22); g.rotateX(-Math.PI / 2);
    const lvA = new THREE.InstancedBufferAttribute(new Float32Array(S.length), 1), kA = new THREE.InstancedBufferAttribute(new Float32Array(S.map((s) => s[7])), 1);
    lvA.setUsage(THREE.DynamicDrawUsage); g.setAttribute('aLv', lvA); g.setAttribute('aK', kA);
    const mat = new THREE.ShaderMaterial({ uniforms: U, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      vertexShader: `attribute float aLv; attribute float aK; varying vec2 vL; varying vec3 vW; varying float vLv; varying float vK;
      void main() { float s = 0.32 + 0.68 * sqrt(clamp(aLv, 0.0, 1.0)); vL = position.xz; vLv = aLv; vK = aK;
        vec4 w = modelMatrix * instanceMatrix * vec4(position * vec3(s, 1.0, s), 1.0); vW = w.xyz;
        gl_Position = aLv < 0.01 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * viewMatrix * w; }`,
      fragmentShader: WX_LIB + `varying vec2 vL; varying vec3 vW; varying float vLv; varying float vK;
      void main() {
        float n = wxN(vW.xz * 0.35) * 0.5 + wxN(vW.xz * 1.3) * 0.25, edge = 1.0 - smoothstep(0.6, 0.98, length(vL) + (n - 0.37) * 0.55);
        if (edge <= 0.0) discard;
        // standing water mirrors the overcast sky; muddy brown in the deep underpass pools, rim darker where it meets the road
        vec3 mud = vK < 0.5 ? vec3(0.20, 0.15, 0.09) : vec3(0.13, 0.125, 0.115), sky = uWxFog.rgb * 1.05;
        float deep = smoothstep(0.98, 0.45, length(vL));
        vec3 c = mix(mud, sky, (vK < 0.5 ? 0.35 : 0.62) * deep + 0.12 * wxN(vW.xz * 0.06 + uWxT * 0.03));
        vec2 g = vW.xz * 1.5, id = floor(g), f = fract(g) - 0.5; float ph = fract(uWxT * 1.6 + wxH(id));
        float ring = smoothstep(0.07, 0.0, abs(length(f) - ph * 0.45)) * (1.0 - ph) * step(wxH(id + 3.1), 0.75);
        c += ring * min(1.0, wxRain(vW.xz) * 1.5) * 0.35 * sky;
        gl_FragColor = vec4(c * uWxFogL * 0.85, edge * smoothstep(0.0, 0.12, vLv) * 0.9);
        ${WX_OUT}
      }` });
    const im = new THREE.InstancedMesh(g, mat, S.length);
    S.forEach((s, i) => { _p.set(s[0], 0.07, s[1]); _e.set(0, Math.atan2(-s[3], s[2]), 0); _q.setFromEuler(_e); _s.set(s[4] * 0.5, 1, s[5] * 0.5); _m.compose(_p, _q, _s); im.setMatrixAt(i, _m); });
    im.frustumCulled = false; im.renderOrder = 6; im.visible = false; group.ground.add(im); M.pud = im; M.lvA = lvA;
  }
  // falling rain: streaks anchored to a world tile around the view, only where a cell is overhead
  const NR = 16000, rg = WX_QUAD(new THREE.InstancedBufferGeometry()), rr = new Float32Array(NR * 3);
  for (let i = 0; i < NR * 3; i++) rr[i] = hash1(i * 7.13 + 1.7);
  rg.setAttribute('aR', new THREE.InstancedBufferAttribute(rr, 3)); rg.instanceCount = NR;
  U.uWxBox = { value: new THREE.Vector4(0, 0, 512, 0) };
  const rainMat = new THREE.ShaderMaterial({ uniforms: U, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    vertexShader: WX_LIB + `attribute vec3 aR; uniform vec4 uWxBox; uniform float uMpp; varying float vA; varying float vV;
    void main() {
      float t = fract(uWxT * 0.32 + aR.z), y = 30.0 * (1.0 - t);
      vec2 xz = uWxBox.xy + mod(aR.xy * uWxBox.z - uWxBox.xy, uWxBox.z), sl = uWxVel / max(1.0, length(uWxVel)) * 0.3;
      float R = wxRain(xz); vA = R * (1.0 - smoothstep(0.5, 0.9, uMpp)) * smoothstep(0.0, 0.08, t); vV = position.y;
      if (vA < 0.01) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
      vec3 base = vec3(xz.x + sl.x * y, y, xz.y + sl.y * y), dir = normalize(vec3(-sl.x, -1.0, -sl.y));
      vec3 right = normalize(vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]));
      vec3 p = base + dir * (position.y * (1.8 + 3.0 * smoothstep(0.03, 0.4, uMpp))) + right * position.x * max(0.03, uMpp * 1.5);
      gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
    }`,
    fragmentShader: `uniform float uWxFogL; varying float vA; varying float vV;
    void main() { gl_FragColor = vec4(vec3(0.72, 0.77, 0.85) * uWxFogL * 0.95, vA * 0.55 * (0.3 + 0.7 * vV)); ${WX_OUT} }` });
  const rain = new THREE.Mesh(rg, rainMat); rain.frustumCulled = false; rain.renderOrder = 45; rain.visible = false; group.ground.add(rain); M.rain = rain;
  // splashes: little rings bursting on the ground
  const NS = 2600, sg = new THREE.InstancedBufferGeometry(), ring = new THREE.RingGeometry(0.78, 1, 10); ring.rotateX(-Math.PI / 2);
  sg.index = ring.index; sg.setAttribute('position', ring.getAttribute('position'));
  const sr = new Float32Array(NS * 3); for (let i = 0; i < NS * 3; i++) sr[i] = hash1(i * 3.37 + 9.1);
  sg.setAttribute('aR', new THREE.InstancedBufferAttribute(sr, 3)); sg.instanceCount = NS;
  const spMat = new THREE.ShaderMaterial({ uniforms: U, transparent: true, depthWrite: false,
    vertexShader: WX_LIB + `attribute vec3 aR; uniform vec4 uWxBox; uniform float uMpp; varying float vA;
    void main() {
      float t = fract(uWxT * 2.2 + aR.z); vec2 xz = uWxBox.xy + mod(aR.xy * uWxBox.z - uWxBox.xy, uWxBox.z);
      vA = wxRain(xz) * (1.0 - t) * (1.0 - smoothstep(0.2, 0.32, uMpp));
      if (vA < 0.02) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
      gl_Position = projectionMatrix * viewMatrix * vec4(vec3(xz.x, 0.08, xz.y) + position * (0.12 + 0.42 * t), 1.0);
    }`,
    fragmentShader: `uniform float uWxFogL; varying float vA; void main() { gl_FragColor = vec4(vec3(0.8, 0.84, 0.9) * uWxFogL, vA * 0.5); ${WX_OUT} }` });
  const spl = new THREE.Mesh(sg, spMat); spl.frustumCulled = false; spl.renderOrder = 44; spl.visible = false; group.ground.add(spl); M.spl = spl;
  // cloud deck 900 m up: seen only from a distance; it casts the shadows the city shaders draw
  const cg = new THREE.PlaneGeometry(1, 1); cg.rotateX(-Math.PI / 2);
  const cloudMat = new THREE.ShaderMaterial({ uniforms: U, transparent: true, depthWrite: false, depthTest: false,
    vertexShader: `varying vec2 vXZ; void main() { vec4 w = modelMatrix * vec4(position, 1.0); vXZ = w.xz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: WX_LIB + `uniform float uMpp; uniform float uWxCloudA; varying vec2 vXZ;
    void main() {
      float zf = smoothstep(1.4, 3.4, uMpp) * uWxCloudA; if (zf <= 0.0) discard;
      float d = wxCloud(vXZ); if (d < 0.01) discard;
      float lit = 1.0 - 0.5 * clamp(wxCloud(vXZ + uWxSunDir.xz * 320.0) - d + 0.25, 0.0, 1.0);
      vec3 c = uWxCloudC * mix(0.55, 1.08, lit) * uWxFogL * 0.72 * (0.25 + 0.75 * uWxDay);
      gl_FragColor = vec4(c, smoothstep(0.0, 0.6, d) * zf * (0.45 + 0.55 * uWxDay));   // thinner at night, so the lit city shows through
      ${WX_OUT}
    }` });
  const cloud = new THREE.Mesh(cg, cloudMat); cloud.scale.set(240000, 1, 240000); cloud.frustumCulled = false; cloud.renderOrder = 60; cloud.visible = false;
  group.ground.add(cloud); M.cloud = cloud;
  document.querySelectorAll('#wxbar button').forEach((b) => (b.onclick = () => setWeather(b.dataset.w)));
}
function stepWeather(dt) {
  let changed = false;
  if (wxTt < 1) { wxTt = Math.min(1, wxTt + dt / 2.5); WXC = wxBlend(ease(wxTt)); applyTod(tod); changed = true; }
  const W = WXC, T = (U.uWxT.value += dt), M = WXD.mesh;
  const on = W.cover > 0.002 || W.fogD > 0.002 || W.heat > 0.002 || W.rain > 0.002 || (WXD.lv && WXD.lv.some((v) => v > 0.005));
  U.uWxOn.value = on ? 1 : 0;
  U.uWxCover.value = W.cover; U.uWxCloudA.value = W.cloudA; U.uWxCloudC.value.copy(W.cloudC); U.uWxHeat.value = W.heat; U.uWxRain.value = W.rain;
  U.uWxFog.value.set(W.fog.r, W.fog.g, W.fog.b, W.fogD); U.uWxFogH.value = W.fogH;
  U.uWxSunDir.value.copy(sunDir); U.uWxVel.value.set(WXD.dir[0] * WXD.speed, WXD.dir[1] * WXD.speed);
  WXD.pos = WXD.cells.map((c) => wxCellPos(c, T));
  WXD.cells.forEach((c, i) => U.uWxCell.value[i].set(WXD.pos[i][0], WXD.pos[i][1], c.r, W.rain > 0.001 ? c.I : 0));
  for (let i = WXD.cells.length; i < 6; i++) U.uWxCell.value[i].w = 0;
  const wet = wxStepSpots(dt, WXD.pos);
  WXD.wetRoads = W.rain > 0.02 || wet;
  // what has to move on screen: clouds (zoomed out), falling rain, puddles filling
  const rainHere = W.rain > 0.01 && VBOX ? wxRainAt((VBOX.x0 + VBOX.x1) / 2, (VBOX.z0 + VBOX.z1) / 2, WXD.pos) : 0;
  if (M.pud) { M.pud.visible = wet && view.mpp < 3; if (M.pud.visible) { M.lvA.array.set(WXD.lv); M.lvA.needsUpdate = true; } }
  if (M.rain) {
    const vis = W.rain > 0.01 && view.mpp < 0.9 && VBOX; M.rain.visible = !!vis; M.spl.visible = !!vis && view.mpp < 0.32;
    if (vis && WALK.on) U.uWxBox.value.set(view.tx - 64, view.tz - 64, 128, 0);
    else if (vis) { const S = 2 ** Math.ceil(Math.log2(Math.max(VBOX.x1 - VBOX.x0, VBOX.z1 - VBOX.z0) + 80)); U.uWxBox.value.set(VBOX.x0 - 40, VBOX.z0 - 40, S, 0); }
  }
  if (M.cloud) { M.cloud.visible = W.cloudA > 0.01 && W.cover > 0.002 && view.mpp > 1.4; M.cloud.position.set(view.tx, 900, view.tz); }
  // lightning while a storm is near the view
  let fl = 0;
  if (W.rain > 0.5 && WXD.pos.some((p, i) => Math.hypot(p[0] - view.tx, p[1] - view.tz) < WXD.cells[i].r * 2.2)) {
    WXD.flashIn -= dt;
    if (WXD.flashIn <= 0) { WXD.flashT = 0; WXD.flashIn = 5 + hash1(T * 13.7) * 11; }
  }
  if (WXD.flashT >= 0) {
    const t = (WXD.flashT += dt); fl = t < 0.06 ? 1 : t < 0.12 ? 0 : t < 0.45 ? 0.7 * (1 - (t - 0.12) / 0.33) : 0;
    if (t > 0.45) WXD.flashT = -1;
  }
  U.uWxFlash.value = fl * (0.35 + 0.65 * U.uNight.value);
  WXD.anim = !on ? 0 : (M.rain && M.rain.visible) || fl > 0 ? 2 : (M.cloud && M.cloud.visible) || (M.pud && M.pud.visible) || rainHere > 0 ? 1 : 0;
  return changed || fl > 0;
}

function buildDepot(M, pre) {
  const D = M.depot; if (!D) return;
  const G = new Geo(false), ballast = C255(146, 136, 124), steel = C255(84, 80, 76);
  // the at-grade end of the depot line (the viaduct stops where the rail level comes down to the ground)
  for (const C of M.corr) {
    const P = C.pts, n = P.length / 2; if (n < 2) continue;
    const [N] = lnormals(P);
    for (const sg of [1, -1]) {
      let run = [];
      const flush = () => { if (run.length >= 4) railRun(G, run, 0.02, ballast, steel); run = []; };
      for (let j = 0; j < n; j++) {
        if (C.ug[j] || C.rl[j] >= 1.3) { flush(); continue; }
        run.push(P[j * 2] + N[j * 2] * TRACK * sg, P[j * 2 + 1] + N[j * 2 + 1] * TRACK * sg);
      }
      flush();
    }
  }
  // yard: each running line feeds a ladder of five stabling roads (turnouts in sequence, 1:3.5 diagonals), all ten
  // roads straight for the last ~80 m into the shed's open face; a scissors crossover just outside the throat lets a
  // train on either running line reach any road
  const [fx, fz] = D.face, [ux, uz] = D.u, vx = -uz, vz = ux;
  const W = (pt) => [fx + ux * pt[0] + vx * pt[1], fz + uz * pt[0] + vz * pt[1]];
  const FR = (x, z) => [(x - fx) * ux + (z - fz) * uz, (x - fx) * vx + (z - fz) * vz];
  const RC = M.corr.find((C) => C.k === 'red'), RP = RC.pts, [RN] = lnormals(RP);
  const runEnd = [1, -1].map((sg) => FR(RP[0] + RN[0] * TRACK * sg, RP[1] + RN[1] * TRACK * sg));
  runEnd.sort((p, q) => q[1] - p[1]);                       // [higher lateral, lower lateral]
  const lM = (runEnd[0][1] + runEnd[1][1]) / 2, tracks = [];
  for (let k = 0; k < 10; k++) tracks.push(clamp(lM + (k - 4.5) * 4.6, -D.W / 2 + 6, D.W / 2 - 6));
  for (const [g, ks] of [[0, [5, 6, 7, 8, 9]], [1, [4, 3, 2, 1, 0]]]) {
    const [aR, lR] = runEnd[g];
    ks.forEach((k, j) => {
      const L = tracks[k], dv = Math.abs(L - lR), aj = aR - 8 - 7 * j, ad = aj - Math.max(2, dv * 3.5);
      railRun(G, [[aR, lR], [aj, lR], [ad, L], [-2, L]].flatMap((p) => W(p)), 0.02, ballast, steel);
    });
  }
  {   // scissors crossover between the running lines, 12-40 m out from the throat
    const S = corridorS(RC), at = (sv, v) => { let j = 0; while (j < S.length - 2 && S[j + 1] < sv) j++; const f = (sv - S[j]) / Math.max(1e-6, S[j + 1] - S[j]);
      const x = RP[j * 2] + (RP[j * 2 + 2] - RP[j * 2]) * f, z = RP[j * 2 + 1] + (RP[j * 2 + 3] - RP[j * 2 + 1]) * f, nx = RN[j * 2] + (RN[j * 2 + 2] - RN[j * 2]) * f, nz = RN[j * 2 + 1] + (RN[j * 2 + 3] - RN[j * 2 + 1]) * f;
      return [x + nx * v, z + nz * v]; };
    for (const [vA, vB] of [[TRACK, -TRACK], [-TRACK, TRACK]]) {
      const pts = []; for (let q = 0; q <= 12; q++) { const u = q / 12, e = u * u * (3 - 2 * u); pts.push(...at(12 + 28 * u, vA + (vB - vA) * e)); }
      railRun(G, pts, 0.02, ballast, steel);
    }
  }
  // shed doors: a dark opening over every road
  for (const L of tracks) { const [x, z] = W([0.2, L]); cbox(G, x, z, ux, uz, 0.25, 2.2, 0, 5.2, C255(40, 42, 44), true); }
  const m = G.mesh(POLX); m.castShadow = false; m.receiveShadow = true; group.ground.add(m);
  // stabled trains (three cars) on the straight ends of some roads
  const im = new THREE.InstancedMesh(carGeo(), TRAINMAT, 15), col = new THREE.Color(COLS.red); let c = 0;
  for (const k of [1, 3, 4, 6, 8]) for (let q = 0; q < 3; q++) {
    const [x, z] = W([10 + 11.3 + q * 22.6 + (k % 2) * 6, tracks[k]]);
    putYaw(im.instanceMatrix.array, c, x, 0.38, z, ux, uz, 1); im.setColorAt(c, col); c++;
  }
  im.count = c; im.castShadow = true; im.receiveShadow = true; group.ground.add(im);
}

// ---------------------------------------------------------------- rooftop life: washing lines, people, plastic chairs
const CLOTH_COLS = ['#d0262e', '#f2b705', '#f07d1a', '#1e63c8', '#2f9a55', '#e85a9a', '#f4f1ea', '#7a3fb2', '#16a3a3', '#b8322a'].map(lin);
function personBox(G, x, z, y, ux, uz, shirt, pants, skin, seated) {
  const vx = -uz, vz = ux;
  if (seated) {
    cbox(G, x + ux * 0.15, z + uz * 0.15, ux, uz, 0.25, 0.16, y + 0.42, y + 0.56, pants, true);                  // thighs
    cbox(G, x + ux * 0.4, z + uz * 0.4, ux, uz, 0.07, 0.15, y, y + 0.44, pants, true);                          // shins
    cbox(G, x - ux * 0.08, z - uz * 0.08, ux, uz, 0.11, 0.19, y + 0.56, y + 1.12, shirt, true);                  // torso
    cbox(G, x - ux * 0.08, z - uz * 0.08, ux, uz, 0.1, 0.09, y + 1.12, y + 1.36, skin, true);                   // head
  } else {
    cbox(G, x, z, ux, uz, 0.08, 0.15, y, y + 0.84, pants, true);
    cbox(G, x, z, ux, uz, 0.11, 0.2, y + 0.84, y + 1.42, shirt, true);
    cbox(G, x, z, ux, uz, 0.1, 0.09, y + 1.42, y + 1.68, skin, true);
    cbox(G, x + ux * 0.18 + vx * 0.2, z + uz * 0.18 + vz * 0.2, ux, uz, 0.05, 0.05, y + 1.2, y + 1.85, skin, true);   // arm up to the line
  }
}
function rooftopLife(ch, X, Z, Y, T, RO, SC, n) {
  const G = new Geo(false), pole = C255(120, 120, 118), line = C255(40, 40, 40), chairW = C255(236, 236, 232), chairR = C255(180, 40, 36), skin = C255(150, 104, 76);
  let any = false;
  for (let i = 0; i < n; i++) {
    if (T[i] !== 3) continue;   // only on terraces the pipeline marked: a stair room with a door to come out of, layout clear of the parapet
    const th = (RO[i] / 255) * Math.PI, ux = Math.cos(th), uz = -Math.sin(th), vx = -uz, vz = ux;
    const x = X[i] * 0.1, z = Z[i] * 0.1, y = Y[i] * 0.1, sd = hash1(i * 7 + 3);
    // washing line in front of the stair-room door
    const cx = x + ux * 3.2, cz = z + uz * 3.2;
    for (const s of [-1.3, 1.3]) cbox(G, cx + vx * s, cz + vz * s, ux, uz, 0.03, 0.03, y, y + 1.75, pole, true);
    cbox(G, cx, cz, vx, vz, 1.3, 0.012, y + 1.72, y + 1.74, line, true);
    const nc = 3 + Math.floor(sd * 3);
    for (let k = 0; k < nc; k++) {
      const f = -1.05 + (k + 0.5) * 2.1 / nc, w = 0.18 + hash1(i + k * 5) * 0.14, hh = 0.45 + hash1(i * 3 + k) * 0.5;
      cbox(G, cx + vx * f, cz + vz * f, vx, vz, w, 0.015, y + 1.72 - hh, y + 1.72, CLOTH_COLS[Math.floor(hash1(i * 11 + k * 7) * CLOTH_COLS.length)], true);
    }
    const sh = CLOTH_COLS[Math.floor(sd * 10) % CLOTH_COLS.length];
    personBox(G, cx + ux * 0.45 + vx * (sd - 0.5) * 1.6, cz + uz * 0.45 + vz * (sd - 0.5) * 1.6, y, -ux, -uz, sh, C255(46, 52, 74), skin, false);
    // a plastic chair and somebody sitting out on half of them
    if (sd > 0.45) {
      const px = x - ux * 3.0 + vx * 1.2, pz = z - uz * 3.0 + vz * 1.2, cc = sd > 0.75 ? chairR : chairW;
      cbox(G, px, pz, ux, uz, 0.24, 0.24, y + 0.4, y + 0.45, cc, true);
      cbox(G, px - ux * 0.24, pz - uz * 0.24, ux, uz, 0.03, 0.24, y + 0.45, y + 0.95, cc, true);
      for (const [a, b] of [[-0.2, -0.2], [0.2, -0.2], [-0.2, 0.2], [0.2, 0.2]]) cbox(G, px + ux * a + vx * b, pz + uz * a + vz * b, ux, uz, 0.02, 0.02, y, y + 0.42, cc, true);
      personBox(G, px + ux * 0.02, pz + uz * 0.02, y, ux, uz, CLOTH_COLS[Math.floor(sd * 37) % CLOTH_COLS.length], C255(60, 58, 64), skin, true);
    }
    any = true;
  }
  if (!any) return null;
  const m = G.mesh(POLX); m.position.set(ch.ox, 0, ch.oz); m.castShadow = true; m.receiveShadow = true; m.renderOrder = 10; m.geometry.computeBoundingSphere();
  return m;
}

// ---------------------------------------------------------------- kids playing street cricket in the parks
let PLAY = null;
function initPlay() {
  const S = META.play; if (!S || !S.length || !PEDS) return;
  const geo = PEDS.im.geometry, MAXK = S.length * 9;
  const shirt = new THREE.InstancedBufferAttribute(new Float32Array(MAXK * 3), 3), pants = new THREE.InstancedBufferAttribute(new Float32Array(MAXK * 3), 3), ph = new THREE.InstancedBufferAttribute(new Float32Array(MAXK), 1);
  const g2 = new THREE.BufferGeometry();
  for (const k of ['position', 'normal', 'color', 'aR']) if (geo.attributes[k]) g2.setAttribute(k, geo.attributes[k]);
  g2.setIndex(geo.index); g2.setAttribute('iShirt', shirt); g2.setAttribute('iPants', pants); g2.setAttribute('iPhase', ph);
  const im = new THREE.InstancedMesh(g2, PEDMAT, MAXK); im.count = 0; im.frustumCulled = false; im.castShadow = false; im.renderOrder = 10; im.visible = false;
  im.instanceMatrix.setUsage(THREE.DynamicDrawUsage); group.ground.add(im);
  // pitch, stumps and bats: one static mesh
  const G = new Geo(false), dirt = C255(176, 150, 112), wood = C255(214, 190, 140);
  const kids = [];
  S.forEach(([x, z, ux, uz, sd], pi) => {
    const vx = -uz, vz = ux, P = (a, b) => [x + ux * a + vx * b, z + uz * a + vz * b];
    cbox(G, x, z, ux, uz, 10.5, 1.4, 0.02, 0.05, dirt, true);
    for (const e of [-9.5, 9.5]) for (const b of [-0.1, 0, 0.1]) { const [sx, sz] = P(e, b); cbox(G, sx, sz, ux, uz, 0.02, 0.02, 0.05, 0.75, wood, true); }
    // roles: bowler (runs in, back), batsman (shuffles), keeper, fielders jogging small loops, two kids running round
    const roles = [['bowl', 6], ['bat', -8.6], ['keep', -11.2], ['field', 0], ['field', 0], ['field', 0], ['field', 0], ['run', 0], ['run', 0]];
    roles.forEach(([r, a0], k) => {
      const ang = (k * 2.399 + sd * 6.28), rad = 7 + (k % 3) * 3.5;
      kids.push({ pi, r, x, z, ux, uz, a0, cx: r === 'field' ? Math.cos(ang) * rad * 1.2 : 0, cz: r === 'field' ? Math.sin(ang) * rad * 0.8 : 0,
        rad: r === 'run' ? 9 + k : 1.2 + (k % 2), ph: sd * 40 + k * 3.1, sp: 0.6 + ((k * 0.37 + sd) % 0.5),
        shirt: SHIRTS[(k * 5 + pi) % SHIRTS.length], pants: PANTS[(k + pi * 3) % PANTS.length] });
    });
  });
  const m = G.mesh(POLX); m.castShadow = false; m.receiveShadow = true; group.ground.add(m);
  PLAY = { im, kids, shirt, pants, phA: ph, deco: m, set: false };
}
function stepPlay() {
  const P = PLAY; if (!P) return false;
  const show = view.mpp < 0.9 && VBOX; P.im.visible = show; P.deco.visible = view.mpp < 2.6; if (!show) return false;
  const t = U.uTime.value, arr = P.im.instanceMatrix.array, V = VBOX; let c = 0;
  for (const k of P.kids) {
    if (!inBox(V, k.x, k.z, 40)) continue;
    let a, b, hx, hz;
    if (k.r === 'bowl') { const u = (t * 0.16 + k.ph) % 1, f = u < 0.5 ? u * 2 : 2 - u * 2; a = k.a0 + 8 * f; b = 0.6; hx = u < 0.5 ? 1 : -1; hz = 0; }   // walks back, runs in
    else if (k.r === 'bat') { a = k.a0 + Math.sin(t * 1.3 + k.ph) * 0.25; b = 0.5; hx = 1; hz = 0; }
    else if (k.r === 'keep') { a = k.a0 + Math.sin(t * 0.9 + k.ph) * 0.2; b = Math.sin(t * 0.7 + k.ph) * 0.4; hx = 1; hz = 0; }
    else { const w = t * k.sp / k.rad + k.ph; a = k.cx + Math.cos(w) * k.rad; b = k.cz + Math.sin(w) * k.rad * 0.7; hx = -Math.sin(w); hz = Math.cos(w) * 0.7; }
    const hl = Math.hypot(hx, hz) || 1; hx /= hl; hz /= hl;
    const vx = -k.uz, vz = k.ux, x = k.x + k.ux * a + vx * b, z = k.z + k.uz * a + vz * b;
    const wx = k.ux * hx + vx * hz, wz = k.uz * hx + vz * hz;   // heading from the pitch frame to the world
    putYaw(arr, c, x, 0.05, z, wx, wz, 0.72);
    if (!P.set) { P.shirt.setXYZ(c, k.shirt.r, k.shirt.g, k.shirt.b); P.pants.setXYZ(c, k.pants.r, k.pants.g, k.pants.b); P.phA.setX(c, k.ph); }
    c++;
  }
  // instance slots follow the visible kids: refresh their colours whenever the visible set changes
  const sig = c * 7919 + Math.round(V.x0 / 50) * 31 + Math.round(V.z0 / 50);
  if (sig !== P.sig) { P.sig = sig; let q = 0; for (const k of P.kids) { if (!inBox(V, k.x, k.z, 40)) continue; P.shirt.setXYZ(q, k.shirt.r, k.shirt.g, k.shirt.b); P.pants.setXYZ(q, k.pants.r, k.pants.g, k.pants.b); P.phA.setX(q, k.ph); q++; } P.shirt.needsUpdate = P.pants.needsUpdate = P.phA.needsUpdate = true; }
  P.im.count = c; flushInst(P.im.instanceMatrix, c);
  return c > 0;
}

// ---------------------------------------------------------------- main loop
let lastT = performance.now(), lastRender = 0, ready = false, simAcc = 0, liveLvl = 0, SHC = 0, SHN = 2;
// render scale that follows the frame rate on foot: down a step when frames run slow, back up when there is room
const RES = { pr: 0, t: 0, n: 0, sum: 0, good: 0, slow: 0, sh: 0 };
// on a phone only buildings, people and vehicles cast shadows: the street furniture, trees and rooftop tanks don't
// (thousands of small instances, each drawn a second time into the shadow map)
function liteShadows() { for (const g of [group.near, group.ground]) for (const c of g.children) if (c.isInstancedMesh && c.castShadow) c.castShadow = false; }
function adaptRes(dt) {
  if (settings.retro || !graphics.adaptive) return;
  if (!RES.pr) RES.pr = renderer.getPixelRatio();
  RES.sum += dt; RES.n++; RES.t += dt; if (RES.t < 1.5) return;
  const ms = RES.sum / RES.n * 1000; RES.t = RES.sum = RES.n = 0;
  const lo = Math.min(basePR, LITE ? .58 : .75), hi = basePR; let pr = RES.pr;
  if (ms > 26) { pr = Math.max(lo, pr - (ms > 40 ? 0.2 : 0.1)); RES.good = 0; }
  else if (ms < 18 && ++RES.good >= 2) { pr = Math.min(hi, pr + 0.1); RES.good = 0; }
  // still slow at the lowest scale on a phone: the sun stops casting shadows (one shader rebuild, then a lot cheaper)
  if (LITE && pr <= lo + 1e-3 && ms > 34 && SHN < 6 && ++RES.slow >= 2) { SHN = 6; console.info('shadows redrawn less often, for speed'); }
  if (Math.abs(pr - RES.pr) < 0.01) return;
  RES.pr = pr; renderer.setPixelRatio(pr); composer?.setPixelRatio(pr); renderer.setSize(VW(), VH(), false); composer?.setSize(VW(), VH());
}
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - lastT) / 1000); lastT = now;
  if (!ready) return;
  U.uTime.value = now / 1000;
  let changed = stepAnims(dt) | stepKeys(dt);
  if (stepTod(dt)) changed = true;
  if (stepWeather(dt)) changed = true;
  if (WALK.on) { stepWalk(dt); changed = true; }
  practicalLights.update(now, WALK, tod.night, tod.elev, lightPreparation);
  if (changed) dirty = true;
  if (dirty) {
    clampView(); updateCamera();
    if (WALK.on || IC.on) icStep(dt);   // after the camera has moved, so what is drawn is what this frame sees
    const Q = WALK.on ? walkQuad(480) : visibleQuad(); setViewBox(Q);
    updateSunDir(); updateLOD(Q); fitShadow(Q); if (!WALK.on) updateLabels(); drawRadar(Q);
    whereDirty = true;
  }
  const streamed = stepStream();
  const built = runQueue(WALK.on ? (streamed ? 1.5 : LITE ? 2.5 : 4) : dirty ? 6 : 12) || streamed;
  if (whereDirty) {
    const [x, z] = WALK.on ? [WALK.P.x, WALK.P.z] : mouse.in && !drag ? screenToGround(mouse.x, mouse.y) : [view.tx, view.tz];
    updateWhere(x, z); whereDirty = false;
  }
  // while nothing is being dragged the scene redraws at a capped rate: ~30 fps with traffic on screen, ~20 fps with
  // trains / buses, ~12-15 fps otherwise. Vehicles and people only step on frames that are drawn.
  U.uFlow.value = smoothstep(1.3, 1.75, view.mpp) * (1 - smoothstep(6, 9, view.mpp));
  const idle = now - lastInteract > 1500 && todT >= 1;
  const minGap = idle ? (liveLvl === 2 ? 33 : liveLvl === 1 ? 50 : U.uNight.value > 0.5 ? 66 : 80) : 0;
  simAcc += dt;
  if (dirty || built) renderer.shadowMap.needsUpdate = !(LITE && WALK.on) || (++SHC % SHN === 0) || built;
  if (WALK.on) { adaptRes(dt); if (LITE && (RES.sh -= dt) <= 0) { RES.sh = 1; liteShadows(); } }
  if (dirty || built || now - lastRender > minGap) {
    const sdt = Math.min(0.12, simAcc); simAcc = 0;
    const t0s = performance.now(), tr = stepTrains(sdt), bs = stepBuses(sdt), st = stepStreet(sdt);
    STATS.simMs = (STATS.simMs || 0) * 0.9 + (performance.now() - t0s) * 0.1; STATS.simMax = Math.max((STATS.simMax || 0) * 0.995, performance.now() - t0s);
    liveLvl = st ? 2 : tr || bs || U.uFlow.value > 0.01 ? 1 : 0;
    if (WXD.anim) liveLvl = Math.max(liveLvl, WXD.anim);
    updateContacts?.(WALK, PEDPOOL, BUSES, groundAt);
    atmosphere.dome.visible = WALK.on;
    renderWorld(WALK.on ? pcam : cam);
    lastRender = now;
  }
  dirty = false;
}

// ================================================================ walk mode: wander the city on foot, by scooter or
// auto, and on the metro and BRTS. Third-person camera; buildings, the river walls and water are solid.
const AV_SKIN = ['#5e3a24', '#8d5a3b', '#a8704a', '#c99a6e'];
const AV_TOP = ['#c0392b', '#e67e22', '#f1c40f', '#27ae60', '#16a085', '#2980b9', '#8e44ad', '#f4f1ea', '#2c3e50', '#e84393'];
const AV_BOT = ['#2c3e50', '#1f3a5f', '#3b5b8c', '#7f6a4f', '#f4f1ea', '#5d4037', '#151515'];
const AV_BOT2 = [...AV_BOT, ...AV_TOP.filter((c) => !AV_BOT.includes(c))];   // bottoms, then brighter colours for blouses, salwars and dupattas
const AV_OUTFIT = { shirt: 'Shirt', tshirt: 'T-shirt', kurta: 'Kurta', office: 'Shirt & tie', suit: 'Suit', saree: 'Saree', salwar: 'Salwar kameez', western: 'Jacket & jeans' };
const AV_HAIR = { short: 'Short', long: 'Long', bun: 'Bun', cap: 'Cap', none: 'Bald' };
const AV_DEFAULT = { name: '', outfit: 'shirt', top: -1, bot: -1, skin: -1, hair: 'short', hairc: -1, scoot: 0 };
const AV_HAIRC = '#1b1410', AV_SHOE = '#3a2a1e';
// ---------------------------------------------------------------- walk mode: animated people (Quaternius, CC0)
// Quaternius's Animated Men and Animated Women packs: low-poly people whose clothes are real geometry with their own
// materials (Shirt, Pants, Jacket, Shoes, Hair, Skin), so everybody is recoloured, never repainted. Each model carries
// its own clips (idle, walk, run, jump, running jump, sitting, standing up, clapping). The walk and run speeds were
// measured from the planted foot (4.383 and 9.706 model units a second), and every clip plays at ground speed / clip
// speed, so feet never slide. Saree and kurta / kameez add a skirt that rides on the hip bone.
const CHAR = { state: 0, p: null, tpl: {}, info: {}, SK: null };
const CH_MODELS = ['man', 'suit', 'longsleeve', 'casual', 'woman', 'woman2', 'ch12', 'ch01', 'ch28', 'ch33', 'ch07', 'ch21', 'ch22', 'ch27'];
const RESIDENT_MODEL = 'resident14';
const RESIDENT_ENABLED = graphics.texture >= 2 && renderer.capabilities.isWebGL2;
// Mixamo characters (tools/mixamo_char.py: bones renamed to mixamorig:*, colour texture only), moved by the three.js
// Soldier's Mixamo Walk / Run / Idle retargeted to each body (tools/retarget/mixamo.js -> models/people/mixamo_anims.json).
// Their bones carry other names, so the bones the code reaches for are looked up here.
const CH_MIXAMO = { ch12: { rotY: Math.PI / 2 }, [RESIDENT_MODEL]: { rotY: Math.PI / 2 } };
// the people on the street: Mixamo bodies cut to ~10k triangles and 512 px (tools/mixamo_char.py ... 512 0.2); the men walk
// with the Soldier's walk, the women with Mixamo's female walk; men idle with a breathing idle, women with Mixamo's female
// idle; jumps are the Quaternius people's, retargeted (tools/retarget/mixamo.js retargetMapped)
const CROWD = { men: ['ch01', 'ch28', 'ch33'], women: ['ch07', 'ch21', 'ch22', 'ch27'] };
for (const m of [...CROWD.men, ...CROWD.women]) CH_MIXAMO[m] = { rotY: Math.PI / 2 };
// what you can be: each look is one Mixamo body in its own clothes, recoloured from the Top / Bottom / Skin / Hair rows
const AV_LOOK = { waistcoat: ['ch12', 'Woven waistcoat'], shirt: ['ch12', 'Shirt & trousers'], tshirt: ['ch01', 'T-shirt & jeans'], hoodie: ['ch28', 'Hoodie'], suit: ['ch33', 'Suit & tie'],
  tee: ['ch22', 'Tee & jeans'], shirtf: ['ch21', 'Shirt & trousers'], blazer: ['ch27', 'Blazer'], trousersuit: ['ch07', 'Trouser suit'] };
const AV_LOOK_M = ['waistcoat','shirt', 'tshirt', 'hoodie', 'suit'], AV_LOOK_F = ['tee', 'shirtf', 'blazer', 'trousersuit'];
const LOOK_OF_OUTFIT = { waistcoat:'waistcoat', shirt: 'shirt', tshirt: 'tshirt', kurta: 'shirt', office: 'suit', suit: 'suit', saree: 'tee', salwar: 'shirtf', western: 'tee' };   // profiles saved before looks
const avLook = (pf) => (AV_LOOK[pf.look] ? pf.look : LOOK_OF_OUTFIT[pf.outfit] || 'shirt');
const AV_WEAR_M = { own: 'Own clothes', kurta: 'Kurta' }, AV_WEAR_F = { own: 'Own clothes', saree: 'Saree', salwar: 'Salwar kameez' };
const avWear = (pf) => { const w = pf.wear || ({ kurta: 'kurta', saree: 'saree', salwar: 'salwar' }[pf.outfit] || 'own'); return (AV_LOOK_F.includes(avLook(pf)) ? AV_WEAR_F : AV_WEAR_M)[w] ? w : 'own'; };
const OUTFIT_OF_LOOK = { waistcoat:'waistcoat', shirt: 'shirt', tshirt: 'tshirt', hoodie: 'tshirt', suit: 'suit', tee: 'western', shirtf: 'western', blazer: 'western', trousersuit: 'western' };
const MIXAMO_WALK = 1.6956, MIXAMO_RUN = 4.2954, MIXAMO_HIP = 0.983;   // the Soldier's ground speeds (m/s) at its hip height (m)
const MIXAMO_BONE = { Hips: 'mixamorigHips', Abdomen: 'mixamorigSpine', Neck: 'mixamorigNeck', Head: 'mixamorigHead' };
for (const [sd, S] of [['L', 'Left'], ['R', 'Right']]) Object.assign(MIXAMO_BONE, { ['UpperLeg' + sd]: `mixamorig${S}UpLeg`, ['LowerLeg' + sd]: `mixamorig${S}Leg`,
  ['LowerLeg' + sd + '_end']: `mixamorig${S}Foot`, ['Foot' + sd]: null, ['UpperArm' + sd]: `mixamorig${S}Arm`, ['LowerArm' + sd]: `mixamorig${S}ForeArm`, ['Palm' + sd]: `mixamorig${S}Hand` });
const chBone = (m, n) => (CH_MIXAMO[m] ? MIXAMO_BONE[n] : n);
const CH_PLAYER = 'ch12';   // while a saved look's body is missing
const CH_FEM = { woman: 1, woman2: 1 }; for (const m of CROWD.women) CH_FEM[m] = 1;
const CH_WALK_U = 4.383, CH_RUN_U = 9.706;
const CH_OUTFIT = {
  shirt: { m: 'longsleeve' }, tshirt: { m: 'man' }, kurta: { m: 'longsleeve', skirt: 'knee' }, suit: { m: 'suit' }, office: { m: 'casual' },
  saree: { m: 'woman2', skirt: 'ankle' }, salwar: { m: 'woman', skirt: 'knee' }, western: { m: 'woman' },
};
const CH_HAIR = ['#14100d', '#3b2a20', '#6b4a2e', '#8f8a85'];
// ---- recolouring a textured (Mixamo) body part by part. Clothes and hair: the texture's brightness times the chosen
// colour, the part's mean brightness brought to 1, so folds and seams stay. Skin: the texture times target / the body's
// mean skin colour, only on texels whose hue is skin's (eyes, lips and brows keep their own colours). Each body's parts
// are measured once from the texture under their vertices.
function mxParts(sc) {
  const names = []; sc.traverse((n) => { if (n.isMesh) names.push(n.name); });
  const jacket = names.some((n) => /_(Suit|Hoody)$/.test(n));   // a jacket is the top; the shirt peeping out under it stays as it is
  const role = (n0) => { const n = n0.replace(/_L1$/, ''); return /_(Body|Face)$/.test(n) ? 'skin' : /_(Hair|Eyelas+hes)$/.test(n) ? 'hair' : /_(Suit|Hoody)$/.test(n) || (!jacket && /_Shirt$/.test(n)) ? 'top'
    : /_Shirt$/.test(n) ? 'inner' : /_Pants$/.test(n) ? 'bot' : null; };
  const cv = document.createElement('canvas'), cx = cv.getContext('2d', { willReadFrequently: true }), px = new Map();
  const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const out = {};
  sc.traverse((n) => {
    if (!n.isMesh) return;
    const r = role(n.name), map = n.material.map, uv = n.geometry.attributes.uv;
    if (!r || !map || !map.image || !uv) return;
    let D = px.get(map);
    if (!D) { const im = map.image; cv.width = im.width; cv.height = im.height; cx.drawImage(im, 0, 0); D = { w: im.width, h: im.height, a: cx.getImageData(0, 0, im.width, im.height).data }; px.set(map, D); }
    let R = 0, G = 0, B = 0, Y = 0, c = 0; const step = Math.max(1, Math.floor(uv.count / 4000));
    for (let i = 0; i < uv.count; i += step) {
      const x = Math.min(D.w - 1, Math.floor((((uv.getX(i) % 1) + 1) % 1) * D.w)), y = Math.min(D.h - 1, Math.floor((((uv.getY(i) % 1) + 1) % 1) * D.h)), o = (y * D.w + x) * 4;
      if (D.a[o + 3] < 128) continue;
      const r1 = lin(D.a[o]), g1 = lin(D.a[o + 1]), b1 = lin(D.a[o + 2]); R += r1; G += g1; B += b1; Y += 0.2126 * r1 + 0.7152 * g1 + 0.0722 * b1; c++;
    }
    if (c) out[n.name] = { role: r, k: c / Math.max(Y, 1e-4), ref: [R / c, G / c, B / c] };
  });
  return out;
}
const MX_FRAG = `#ifdef USE_MAP
  vec4 sampledDiffuseColor = texture2D( map, vMapUv );
  #ifdef MX_SKIN
    vec3 mxC = sampledDiffuseColor.rgb;
    float mxW = uMix * ( 1.0 - smoothstep( 0.16, 0.42, distance( mxC / max( dot( mxC, vec3( 0.3333 ) ), 1e-4 ), uRef / max( dot( uRef, vec3( 0.3333 ) ), 1e-4 ) ) ) );
    sampledDiffuseColor.rgb = mix( mxC, mxC * uTint / max( uRef, vec3( 1e-3 ) ), mxW );
  #else
    float mxY = dot( sampledDiffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
    sampledDiffuseColor.rgb = mix( sampledDiffuseColor.rgb, uTint * min( mxY * uK, 1.8 ), uMix );
  #endif
  diffuseColor *= sampledDiffuseColor;
#endif`;
// ---- Indian clothes on the Mixamo bodies (tools/mixamo_garb.py): skirts, pallu, dupatta and a bun, drawn with small
// pattern textures made here: red = border (in the border colour), green = weave and motifs (brightness)
const GARB = { tex: null, kind: (n) => (n.match(/_G(Knee|Saree|Pallu|Dupatta|Bun)$/) || [])[1] };
function garbTex() {
  if (GARB.tex) return GARB.tex;
  const mk = (draw) => {
    const N = 256, cv = document.createElement('canvas'); cv.width = cv.height = N;
    const cx = cv.getContext('2d'), im = cx.createImageData(N, N);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {   // u across, v up from the hem (the bottom row)
      const [r, g] = draw(x / N, 1 - (y + 0.5) / N), o = (y * N + x) * 4;
      im.data[o] = r * 255; im.data[o + 1] = g * 255; im.data[o + 3] = 255;
    }
    cx.putImageData(im, 0, 0);
    const t = new THREE.CanvasTexture(cv); t.flipY = false; t.anisotropy = textureFiltering; return t;
  };
  const fr = (x) => x - Math.floor(x), weave = (u, v) => 0.47 + 0.06 * ((Math.floor(u * 256) + Math.floor(v * 256)) & 1);
  const buta = (u, v, nu, nv) => { const a = fr(u * nu + (Math.floor(v * nv) & 1) * 0.5) - 0.5, b = fr(v * nv) - 0.5; return a * a + b * b < 0.045; };
  GARB.tex = {
    Saree: mk((u, v) => {   // a deep border at the hem with a zigzag, a fine line above it, small butis all over
      if (v < 0.085) return [1, 0.5 + 0.35 * (fr(u * 90 + Math.abs(fr(v * 24) - 0.5) * 2) < 0.5 ? 1 : -0.3)];
      if (v > 0.1 && v < 0.115) return [1, 0.6];
      return [0, buta(u, v, 40, 15) ? 0.85 : weave(u, v)];
    }),
    Strip: mk((u, v) => {   // borders along both edges; the loose end (u towards 1) is a broad patterned band
      if (u > 0.84) return [1, fr(u * 60) < 0.5 ? 0.75 : 0.42];
      if (v < 0.14 || v > 0.86) return [1, 0.55 + 0.25 * (fr(u * 120) < 0.5 ? 1 : 0)];
      return [0, buta(u, v, 24, 6) ? 0.85 : weave(u, v)];
    }),
    Dupatta: mk((u, v) => {   // edged, with a patterned band at both ends
      if (u < 0.1 || u > 0.9) return [1, fr(u * 60) < 0.5 ? 0.75 : 0.42];
      if (v < 0.14 || v > 0.86) return [1, 0.55 + 0.25 * (fr(u * 120) < 0.5 ? 1 : 0)];
      return [0, buta(u, v, 32, 5) ? 0.8 : weave(u, v)];
    }),
    Knee: mk((u, v) => [v < 0.05 ? 1 : 0, weave(u, v)]),
  };
  GARB.tex.Pallu = GARB.tex.Strip;
  return GARB.tex;
}
function garbMaterial(kind) {
  if (kind === 'Bun') { const L = actorMaterial('hair', { color: 0x1a1410 }); L.name = 'bun'; return L; }
  const L = actorMaterial('garb', { map: garbTex()[kind], side: THREE.DoubleSide });
  const U = L.userData.mx = { uTint: { value: new THREE.Color(0.8, 0.2, 0.2) }, uTint2: { value: new THREE.Color(0.8, 0.6, 0.1) } };
  L.name = 'garb'; L.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform vec3 uTint; uniform vec3 uTint2;')
      .replace('#include <map_fragment>', '#ifdef USE_MAP\n  vec4 gT = texture2D( map, vMapUv );\n  diffuseColor.rgb *= mix( uTint, uTint2, gT.r ) * ( 0.7 + 0.6 * gT.g );\n#endif');
  };
  L.customProgramCacheKey = () => 'mxg';
  return L;
}
function mxMaterial(src, part) {
  const L = actorMaterial(part.role, { map: src.map, transparent: src.transparent, opacity: src.opacity, alphaTest: src.alphaTest, side: src.side });
  const U = L.userData.mx = { uTint: { value: new THREE.Color(1, 1, 1) }, uMix: { value: 0 }, uK: { value: part.k }, uRef: { value: new THREE.Color().fromArray(part.ref) } };
  if (graphics.texture>=2 && src.normalMap) {
    L.normalMap = src.normalMap; L.normalScale.copy(src.normalScale); L.roughness = src.roughness;
  }
  if (graphics.texture>=2 && src.map && part.role==='skin') {
    L.bumpMap=src.map;L.bumpScale=.00042;L.roughness=.62;
  }
  L.name = part.role; L.defines = part.role === 'skin' ? { MX_SKIN: '' } : {};
  L.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform vec3 uTint; uniform float uMix; uniform float uK; uniform vec3 uRef;')
      .replace('#include <map_fragment>', MX_FRAG);
  };
  if (part.role==='skin') {
    const compile=L.onBeforeCompile;
    U.uFaceShape={value:new THREE.Vector2()};
    L.onBeforeCompile=(shader,r)=>{
      compile(shader,r);
      shader.vertexShader=shader.vertexShader.replace('#include <common>',
        '#include <common>\nuniform vec2 uFaceShape;').replace('#include <begin_vertex>', `#include <begin_vertex>
        // Source crowd rigs are in bind-pose metres. Confine variation to the
        // lower cheek and jaw, below the eyes and clear of the hairline.
        float jaw=(1.-smoothstep(.012,.061,abs(position.y-1.563)))*(1.-smoothstep(.071,.115,abs(position.x)));
        float cheek=(1.-smoothstep(.008,.049,abs(abs(position.x)-.051)))*(1.-smoothstep(.010,.051,abs(position.y-1.619)));
        transformed.x+=uFaceShape.x*position.x*jaw*.17;
        transformed.z+=uFaceShape.y*cheek*.006+uFaceShape.x*jaw*.003;`);
    };
  }
  if ((part.role==='top' || part.role==='inner') && graphics.texture>=2 && !src.normalMap) {
    const compile=L.onBeforeCompile;
    L.onBeforeCompile=(sh,r)=>{
      compile(sh,r);
      sh.vertexShader=sh.vertexShader.replace('#include <common>','#include <common>\nvarying vec3 vClothRest;')
        .replace('#include <begin_vertex>','#include <begin_vertex>\nvClothRest=position;');
      sh.fragmentShader=sh.fragmentShader.replace('#include <common>','#include <common>\nvarying vec3 vClothRest;')
        .replace('#include <color_fragment>', `#include <color_fragment>
          vec2 weave=vClothRest.xy*22.;
          vec2 dist=abs(fract(weave+.5)-.5);
          vec2 aa=max(vec2(.006),fwidth(weave));
          vec2 stripe=1.-smoothstep(vec2(.028)-aa,vec2(.028)+aa,dist);
          float plaid=max(stripe.x,stripe.y)*(1.-smoothstep(.12,.52,max(aa.x,aa.y)));
          diffuseColor.rgb=mix(diffuseColor.rgb,diffuseColor.rgb*.65+vec3(.14,.13,.11),plaid*.73);
          diffuseColor.rgb*=.95+.05*cos(vClothRest.y*69.);
        `);
    };
  }
  L.customProgramCacheKey = () => 'mx-' + part.role + (src.normalMap ? '|baked' : '');
  return L;
}
function loadChars() {
  if (CHAR.p) return CHAR.p;
  CHAR.state = 1;
  CHAR.p = (async () => {
    const [{ GLTFLoader }, SK, { MeshoptDecoder }] = await Promise.all([import('three/addons/loaders/GLTFLoader.js'),
      import('three/addons/utils/SkeletonUtils.js'), import('three/addons/libs/meshopt_decoder.module.js')]);
    CHAR.SK = SK;
    const L = new GLTFLoader(); L.setMeshoptDecoder(MeshoptDecoder);
    // walk, run and idle are motion capture (the three.js Soldier's Mixamo clips), retargeted offline onto each body
    // (tools/retarget: rest poses aligned bone by bone, the hips' drift removed, the feet put back at the ankles)
    const models = RESIDENT_ENABLED ? [...CH_MODELS, RESIDENT_MODEL] : CH_MODELS;
    const [gs, MOCAP, MXA, tailoring, wardrobe] = await Promise.all([Promise.all(models.map((m) => {
      const loading = L.loadAsync(`models/people/${m}.glb`);
      return m === RESIDENT_MODEL ? loading.catch(() => null) : loading;
    })),
      fetch('models/people/mocap.json').then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch('models/people/mixamo_anims.json').then((r) => (r.ok ? r.json() : null)).catch(() => null),
      graphics.texture >= 2 ? L.loadAsync('models/people/tailoring.glb').catch(() => null) : null,
      L.loadAsync('models/people/wardrobe.glb').catch(()=>null)]);
    gs.forEach((g, k) => {
      if (!g) return;
      const m = models[k], sc = g.scene; sc.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(sc), H = box.max.y - box.min.y, S = (CH_FEM[m] ? 1.62 : 1.72) / H;
      const P = (n) => { const b = sc.getObjectByName(chBone(m, n)); return b ? b.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3(); };
      const clips = {}; for (const c of g.animations) clips[c.name] = c;
      let wU = CH_WALK_U, rU = CH_RUN_U;
      const motion = MXA?.[m === RESIDENT_MODEL ? 'ch12' : m];
      if (CH_MIXAMO[m] && motion) {   // strides scaled by hip height
        for (const [nm, d] of Object.entries(motion)) if (nm[0] !== '_') clips[nm] = THREE.AnimationClip.parse(d);
        const k = P('Hips').y / MIXAMO_HIP; wU = motion._speed ? motion._speed.walk * P('Hips').y : MIXAMO_WALK * k; rU = MIXAMO_RUN * k;
      }
      if (MOCAP && MOCAP[m] && !CH_MIXAMO[m]) for (const nm of ['Walk', 'Run', 'Idle']) {
        const d = MOCAP[m][nm]; if (!d) continue;
        clips[nm] = THREE.AnimationClip.parse(d.clip);
        if (nm === 'Walk' && d.speed) wU = d.speed; if (nm === 'Run' && d.speed) rU = d.speed;
      }
      if (m==='ch12' && tailoring) {
        const shirt=sc.getObjectByName('Ch12_Shirt');
        const cloth=tailoring.scene.children[0];
        const bag=new THREE.SkinnedMesh(cloth.geometry,cloth.material);
        bag.name='Ch12_Satchel'; shirt.parent.add(bag);
        bag.bind(shirt.skeleton,shirt.bindMatrix);
      }
      if (m==='ch12' && wardrobe) {
        const shirt=sc.getObjectByName('Ch12_Shirt');
        for(const part of wardrobe.scene.children) {
          const item=new THREE.SkinnedMesh(part.geometry,part.material);
          item.name=part.name;shirt.parent.add(item);item.bind(shirt.skeleton,shirt.bindMatrix);
        }
      }
      CHAR.tpl[m] = sc;
      CHAR.info[m] = { S, H, clips, walk: wU * S, run: rU * S, hipsRest: sc.getObjectByName(chBone(m, 'Hips')).matrixWorld.clone(), mx: CH_MIXAMO[m] ? mxParts(sc) : null,
        hipY: P('Hips').y, kneeY: P('LowerLegL').y, footY: P(CH_MIXAMO[m] ? 'LowerLegL_end' : 'FootL').y, legX: Math.abs(P('UpperLegL').x - P('Hips').x), cx: P('Hips').x, cz: P('Hips').z };
    });
    CHAR.state = 2;
  })().catch((e) => { CHAR.state = -1; console.error('characters', e); });
  return CHAR.p;
}
const chCol = (v, list, dflt) => v instanceof THREE.Color ? v : new THREE.Color(list && list[v] != null ? list[v] : (typeof v === 'string' ? v : dflt));
// after dark people would read as black shapes (moonlight and sky alone are dim): every character material adds a share of
// its own colour as light (more in a lit place: Manek Chowk), one uniform for them all, set each frame (chLightStep)
const U_CHL = { value: 0 };
function chNightLit(m) {
  if (!m || !m.isMaterial || m.userData.chl) return; m.userData.chl = true;
  const prev = m.onBeforeCompile, key = m.customProgramCacheKey;
  m.onBeforeCompile = function (sh, r) {
    if (prev) prev.call(this, sh, r);
    sh.uniforms.uChL = U_CHL;
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uChL;')
      .replace('#include <lights_fragment_begin>', 'totalEmissiveRadiance += diffuseColor.rgb * uChL;\n#include <lights_fragment_begin>');
  };
  m.customProgramCacheKey = function () { return (key ? key.call(this) : '') + '|chl'; };
  m.needsUpdate = true;
}
let treeLodT = 0;
function treeLod(dt) {
  if ((treeLodT -= dt) > 0) return;
  treeLodT = .25;
  if (!WALK.on || !settings.trees) { planting.reset(); return; }
  const F = walkFocus();
  for (const ch of chunks) {
    const im = ch.trees?.[0]; if (!im) continue;
    const dx = Math.max(0, Math.abs(ch.ox - F.x) - 500), dz = Math.max(0, Math.abs(ch.oz - F.z) - 500);
    const d = Math.hypot(dx, dz), n = im.userData.n, r = planting.range;
    const count = Math.ceil(n * (d < r * .45 ? 1 : d < r ? .65 : .36));
    if (im.userData.lastCount !== count) { im.count = count; im.userData.lastCount = count; }
  }
  planting.update(chunks, group.near, F.x, F.z, treeRevision);
}
// ---- walk mode: every static instanced mesh (trees, lamps, pots, garden beds, chairs, signal lamps...) draws only the
// instances in front of the camera and inside the fog. Before, the GPU transformed every one of them within ~1 km, most
// behind you or past the fog: half the triangles of a frame on a phone. Nothing visible changes: what is kept is the view
// widened by a margin, plus everything within 60 m (it may cast a shadow into view). The mesh keeps its full data;
// setMatrixAt / setColorAt / count (the tree LOD) write to that, and the drawn copy is rebuilt from it.
const IC = { list: [], seen: new WeakSet(), scanT: 0, x: 1e9, z: 1e9, yaw: 9, pitch: 9, k: 0, busy: false, on: false,
  fr: new THREE.Frustum(), m4: new THREE.Matrix4(), s: new THREE.Sphere(), v: new THREE.Vector3() };
const IC_PROTO = THREE.InstancedMesh.prototype;
function icAdopt(o) {
  IC.seen.add(o);
  const g = o.geometry;
  // built once only: per-frame writers (traffic, people, trains, doors) are not frustum culled or use dynamic buffers;
  // a geometry with per-instance attributes of its own (it could be shared) is left alone
  if ((!o.frustumCulled && !o.userData.icOk) || o.instanceMatrix.usage === THREE.DynamicDrawUsage || o.count < 32) return;
  if (Object.values(g.attributes).some((a) => a.isInstancedBufferAttribute)) return;
  if (!g.boundingSphere) g.computeBoundingSphere();
  const S = { o, want: o.count, cnt: o.count, m: o.instanceMatrix.array.slice(), c: o.instanceColor ? o.instanceColor.array.slice() : null,
    r: g.boundingSphere.radius + g.boundingSphere.center.length(), dirty: true, ver0: o.instanceMatrix.version, t: 0, ch: 0, live: false };
  IC.list.push(S);   // (not kept on userData: three copies userData through JSON when a mesh is cloned)
}
function icTakeOver(S) {   // after a quiet spell: from now on the mesh's own setters write to the full copy
  const o = S.o; S.live = true; S.want = o.count;
  S.m = o.instanceMatrix.array.slice(); S.c = o.instanceColor ? o.instanceColor.array.slice() : null;   // as it is now
  if (!o.boundingSphere) o.computeBoundingSphere();
  o.setMatrixAt = (i, m) => { m.toArray(S.m, i * 16); S.dirty = true; };
  o.getMatrixAt = (i, m) => m.fromArray(S.m, i * 16);
  o.setColorAt = (i, c) => {
    if (!S.c) { IC_PROTO.setColorAt.call(o, 0, c); S.c = new Float32Array(S.m.length / 16 * 3).fill(1); }
    c.toArray(S.c, i * 3); S.dirty = true;
  };
  o.getColorAt = (i, c) => (S.c ? c.fromArray(S.c, i * 3) : c.setRGB(1, 1, 1));
  o.computeBoundingSphere = () => { const n = S.cnt; S.cnt = S.want; IC_PROTO.computeBoundingSphere.call(o); S.cnt = n; };
  Object.defineProperty(o, 'count', { configurable: true, get: () => S.cnt, set: (v) => { S.want = v; S.dirty = true; } });
}
function icRelease() {
  planting.reset();   // back to the full set (leaving walk mode)
  for (const S of IC.list) { if (S.live) icWrite(S, null); }
  IC.on = false; IC.x = 1e9;
}
function icWrite(S, test) {   // copy the instances that pass into the drawn buffers
  const o = S.o, a = o.instanceMatrix.array, src = S.m, w = Math.min(S.want, src.length / 16), ca = o.instanceColor && S.c ? o.instanceColor.array : null;
  let k = 0;
  o.updateMatrixWorld();
  const e = o.matrixWorld.elements;
  for (let i = 0; i < w; i++) {
    const b = i * 16;
    if (test) {
      const sx = src[b] * src[b] + src[b + 1] * src[b + 1] + src[b + 2] * src[b + 2], sy = src[b + 4] * src[b + 4] + src[b + 5] * src[b + 5] + src[b + 6] * src[b + 6];
      const s2 = Math.max(sx, sy, src[b + 8] * src[b + 8] + src[b + 9] * src[b + 9] + src[b + 10] * src[b + 10]);
      if (s2 === 0) continue;   // hidden (scaled to nothing): nothing to draw
      const x = src[b + 12], y = src[b + 13], z = src[b + 14];
      const wx = e[0] * x + e[4] * y + e[8] * z + e[12], wy = e[1] * x + e[5] * y + e[9] * z + e[13], wz = e[2] * x + e[6] * y + e[10] * z + e[14];
      const plantRange = o.userData.plantRange;
      if (plantRange && (wx-pcam.position.x)**2+(wz-pcam.position.z)**2>plantRange*plantRange) continue;
      if (!test(wx, wy, wz, S.r * Math.sqrt(s2))) continue;
    }
    if (k !== i) { for (let j = 0; j < 16; j++) a[k * 16 + j] = src[b + j]; if (ca) { ca[k * 3] = S.c[i * 3]; ca[k * 3 + 1] = S.c[i * 3 + 1]; ca[k * 3 + 2] = S.c[i * 3 + 2]; } }
    else { for (let j = 0; j < 16; j++) a[b + j] = src[b + j]; if (ca) { ca[i * 3] = S.c[i * 3]; ca[i * 3 + 1] = S.c[i * 3 + 1]; ca[i * 3 + 2] = S.c[i * 3 + 2]; } }
    k++;
  }
  S.cnt = k; S.dirty = false;
  flushInst(o.instanceMatrix, k); if (ca) flushInst(o.instanceColor, k);
}
function icStep(dt) {
  const W = WALK;
  if (!W.on || IC.off) { if (IC.on) icRelease(); return; }
  IC.on = true;
  // pick up meshes as chunks stream in (a quick look over the groups once a second)
  if ((IC.scanT -= dt) <= 0) {
    IC.scanT = 1;
    for (const G of [group.near, group.ground, group.bld]) G.traverse((o) => { if (o.isInstancedMesh && !IC.seen.has(o)) icAdopt(o); });
    for (let i = IC.list.length - 1; i >= 0; i--) { const S = IC.list[i]; if (!S.o.parent) { IC.list.splice(i, 1); continue; }
      if (!S.live) {   // written to again (a garden bed hidden, the tree LOD): wait for a quiet spell; written all the time: leave it
        if (S.o.instanceMatrix.version !== S.ver0 || S.o.count !== S.want) { S.ver0 = S.o.instanceMatrix.version; S.want = S.o.count; S.t = 0;
          if (++S.ch > 8) IC.list.splice(i, 1); continue; }
        if ((S.t += 1) >= 3) icTakeOver(S); } }
  }
  // the view: from the camera, widened; redone when you move 6 m or turn, else every half second for what changed
  pcam.updateMatrixWorld();   // its pose this frame (it may have been moved since its matrix was last worked out)
  const c = pcam.position, yaw = Math.atan2(pcam.matrixWorld.elements[8], pcam.matrixWorld.elements[10]), pitch = pcam.matrixWorld.elements[9];
  const dm = Math.hypot(c.x - IC.x, c.z - IC.z), da = Math.abs(Math.atan2(Math.sin(yaw - IC.yaw), Math.cos(yaw - IC.yaw)));
  const moved = dm > 6 || da > 0.1 || Math.abs(pitch - IC.pitch) > 0.08, all = dm > 40 || da > 0.6;   // a jump (the map) or a big turn: all at once
  if (moved) { IC.x = c.x; IC.z = c.z; IC.yaw = yaw; IC.pitch = pitch; for (const S of IC.list) S.dirty = true; }
  IC.m4.multiplyMatrices(pcam.projectionMatrix, pcam.matrixWorldInverse); IC.fr.setFromProjectionMatrix(IC.m4);
  const far = pcam.far, cx = c.x, cz = c.z, fr = IC.fr, sp = IC.s, keep2 = (shadowReach + 8) ** 2;   // the shadow map's reach round you
  const test = (x, y, z, r) => {
    const d2 = (x - cx) * (x - cx) + (z - cz) * (z - cz);
    if (d2 > (far + r) * (far + r)) return false;
    if (d2 < keep2) return true;
    sp.center.set(x, y, z); sp.radius = r + 4 + 0.4 * Math.sqrt(d2); return fr.intersectsSphere(sp);
  };
  // a budget per frame, most out-of-date first; a big turn redoes them all at once so nothing pops in
  const t0 = performance.now();
  for (let n = 0; n < IC.list.length; n++) {
    const S = IC.list[IC.k = (IC.k + 1) % IC.list.length];
    if (S.live && S.dirty) icWrite(S, test);
    if (!all && performance.now() - t0 > 2) break;
  }
}
function chLightStep() {
  const n = U.uNight.value; if (n <= 0.001) { U_CHL.value = 0; return; }
  const P = WALK.P, inM = MKC.built && (MKC.inside(P.x, P.z) || MKC.inside(pcam.position.x, pcam.position.z));
  U_CHL.value = n * (graphics.reflections >= 2 ? .105 : inM ? .34 : .22);
}
function makeChar(pf) {
  const m = pf.model || (CH_OUTFIT[pf.outfit] || CH_OUTFIT.shirt).m, I = CHAR.info[m];
  const obj = CHAR.SK.clone(CHAR.tpl[m]);
  const rigs = new Map();
  const C = { model: m, obj, root: new THREE.Group(), mixer: new THREE.AnimationMixer(obj), acts: {}, cur: null, extra: [], mats: {}, mx: null, idleT: 0 };
  obj.traverse((n) => {
    n.renderOrder = 12;                                   // after the ground layers, which draw without a depth test
    if (!n.isMesh) return;
    // r160 clones one skeleton per clothing mesh. Pieces bound to the very same
    // animated bones and inverse bind matrices can use one bone texture per actor.
    if (n.isSkinnedMesh) {
      const skin = n.skeleton, shared = rigs.get(skin.boneInverses);
      if (shared && shared.bones.length === skin.bones.length &&
          skin.bones.every((bone, i) => bone === shared.bones[i])) {
        n.skeleton = shared;
      } else {
        rigs.set(skin.boneInverses, skin);
      }
    }
    n.frustumCulled = false; n.castShadow = true; n.receiveShadow = true;
    n.userData.lod = /_L1$/.test(n.name) ? 1 : GARB.kind(n.name) ? -1 : 0; C.lod = 0;
    if (n.name==='Ch12_Satchel') C.satchel=n;
    if (n.name==='Ch12_Waistcoat') C.waistcoat=n;
    if (n.morphTargetDictionary?.Blink !== undefined) {
      C.blink = { mesh: n, index: n.morphTargetDictionary.Blink, next: 2.1, count: 0 };
    }
    const x = n.material, part = I.mx && I.mx[n.name], gk = GARB.kind(n.name), sx = (n.name.replace(/_L1$/, '').match(/_(Tie|Belt|Pants)$/) || [])[1];
    if (sx) (C.sfx = C.sfx || {})[sx] = [...((C.sfx && C.sfx[sx]) || []), n];
    if (gk) {     // a kurta / saree / dupatta piece: hidden until the person wears it (chLook)
      const L = garbMaterial(gk); (C.gb = C.gb || {})[gk] = [...((C.gb && C.gb[gk]) || []), { mesh: n, mat: L }]; n.material = L; n.userData.on = false; return;
    }
    if (part) {   // a Mixamo body's top, bottom, skin or hair: its own recolourable material
      const L = mxMaterial(x, part); (C.mx = C.mx || {})[part.role] = [...((C.mx && C.mx[part.role]) || []), L]; n.material = L; return;
    }
    let L = C.mats[x.name];
    if (!L) {   // textured models (Mixamo) keep their textures; the others are recoloured per person
      L = C.mats[x.name] = actorMaterial(x.name, { color: x.color.clone(), map: x.map || null, vertexColors: !!x.vertexColors, side: x.side, transparent: x.transparent, opacity: x.opacity, alphaTest: x.alphaTest });
      L.name = x.name;
      if(n.name==='Ch12_Eyes'){L.roughness=.26;L.envMapIntensity=.55;}
    }
    n.material = L;
  });
  obj.scale.setScalar(I.S); obj.rotation.y = CH_MIXAMO[m] ? CH_MIXAMO[m].rotY : Math.PI / 2;   // the models face +z; people in this city face +x
  C.root.add(obj);
  C.feet = ['L','R'].map(side => obj.getObjectByName(chBone(m, (CH_MIXAMO[m] ? 'LowerLeg' + side + '_end' : 'Foot' + side)))).filter(Boolean);
  C.groundLegs=['L','R'].map(side => ({
    upper:obj.getObjectByName(chBone(m,'UpperLeg'+side)), lower:obj.getObjectByName(chBone(m,'LowerLeg'+side)),
    ankle:obj.getObjectByName(chBone(m,'LowerLeg'+side+'_end'))
  })).filter(leg=>leg.upper && leg.lower && leg.ankle);
  if (m==='ch12' && graphics.ao) {
    const mesh=obj.getObjectByName('Ch12_Shoes');
    let samples=I.soleSamples;
    if (!samples) {
      const {position,skinIndex,skinWeight}=mesh.geometry.attributes;
      const cells=[new Map(),new Map()];
      for (let i=0;i<position.count;i++) {
        const y=position.getY(i);
        if (y>.055) continue;
        let left=0;
        for (let j=0;j<4;j++) {
          const bone=mesh.skeleton.bones[skinIndex.getComponent(i,j)];
          if (bone.name.includes('Left')) left+=skinWeight.getComponent(i,j);
        }
        // Keep the underside from heel to toe and both sides of the outsole.
        const side=cells[left>=.5 ? 0 : 1];
        const key=Math.floor(position.getX(i)/.032)+64*Math.floor(position.getZ(i)/.032);
        const prev=side.get(key);
        if (prev===undefined || y<position.getY(prev)) side.set(key,i);
      }
      I.soleSamples=samples=cells.map(side=>Array.from(side.values()));
    }
    C.groundLegs.forEach((leg,i)=>{leg.soles=samples[i];leg.shoe=mesh;});
  }
  C.neck = obj.getObjectByName(chBone(m, 'Neck')); C.head = obj.getObjectByName(chBone(m, 'Head')); C.look = 0;
  obj.traverse((n) => { if (n.isMesh) for (const mm of [].concat(n.material)) chNightLit(mm); });
  chLook(C, pf); chVis(C);
  return C;
}
// turn the head by yaw (radians, + = to the person's left) on top of whatever the animation did this frame:
// 40% at the neck, 60% at the head, about the world vertical
const _hq = new THREE.Quaternion(), _hp = new THREE.Quaternion(), _hu = new THREE.Vector3(0, 1, 0);
function chTurnHead(C, yaw) {
  if (!C.neck || !C.head || Math.abs(yaw) < 1e-3) return;
  C.root.updateMatrixWorld(true);
  for (const [b, w] of [[C.neck, 0.4], [C.head, 0.6]]) {
    b.parent.getWorldQuaternion(_hp);
    _hq.setFromAxisAngle(_hu, yaw * w);                    // world-space turn ...
    _hq.premultiply(_hp.clone().invert()).multiply(_hp);   // ... expressed in the bone's parent space
    b.quaternion.premultiply(_hq);
    b.updateMatrixWorld(true);
  }
}
// show a body's meshes for what it wears (userData.on) at its level of detail (C.lod: 0 near, 1 far; clothes serve both)
function chVis(C) { const L = C.lod || 0; C.obj.traverse((n) => { if (n.isMesh) n.visible = n.userData.on !== false && (n.userData.lod === -1 || (n.userData.lod || 0) === L); }); }
function stepPlayerBlink(C, dt) {
  const blink = C?.blink;
  if (!blink) return;
  blink.next -= dt;
  const phase = -blink.next;
  let closed = 0;
  if (phase >= .16) blink.next = 2.6 + hash1(++blink.count * 1889) * 2.8;
  else if (phase >= 0) closed = smoothstep(0, .052, phase) * (1 - smoothstep(.064, .16, phase));
  blink.mesh.morphTargetInfluences[blink.index] = closed;
}
function chLook(C, pf) {
  if (C.mx) {   // a Mixamo body: recolour its parts; an index of -1 (or a colour of null) keeps the part as the body was made
    const pick = (v, list, k) => (v == null || v === -1 ? null : chCol(v, list, k));
    const top = pick(pf.topC !== undefined ? pf.topC : pf.top, AV_TOP, '#2980b9'), bot = pick(pf.botC !== undefined ? pf.botC : pf.bot, AV_BOT2, '#2c3e50');
    const skin = pick(pf.skinC !== undefined ? pf.skinC : pf.skin, AV_SKIN, '#8d5a3b'), hair = pf.hairc === -1 ? null : new THREE.Color(CH_HAIR[pf.hairc | 0] || CH_HAIR[0]);
    // what they wear: their own clothes, or (bodies with Indian clothes) a kurta / saree / salwar kameez
    const W = C.gb && (CH_FEM[C.model] ? ['saree', 'salwar'] : ['kurta']).includes(pf.wear) ? pf.wear : 'own';
    const waistcoat=!!C.waistcoat && avLook(pf)==='waistcoat' && W==='own';
    if(C.waistcoat)C.waistcoat.userData.on=waistcoat;
    if (C.satchel) C.satchel.userData.on = W==='own' && !waistcoat;
    const show = (k, on) => { for (const g of (C.gb && C.gb[k]) || []) g.mesh.userData.on = on; };
    show('Knee', W === 'kurta' || W === 'salwar'); show('Saree', W === 'saree'); show('Pallu', W === 'saree'); show('Dupatta', W === 'salwar'); show('Bun', W === 'saree' || W === 'salwar');
    for (const n of (C.sfx && C.sfx.Tie) || []) n.userData.on = W === 'own';
    for (const n of (C.sfx && C.sfx.Belt) || []) n.userData.on = W === 'own';
    for (const n of (C.sfx && C.sfx.Pants) || []) n.userData.on = W !== 'saree';
    chVis(C);
    const own = (r) => (C.mx[r] && C.mx[r][0] ? C.mx[r][0].userData.mx.uRef.value.clone() : new THREE.Color(0.5, 0.5, 0.5));   // a part's own mean colour
    const setG = (k, a, b) => { for (const g of (C.gb && C.gb[k]) || []) if (g.mat.userData.mx) { g.mat.userData.mx.uTint.value.copy(a); g.mat.userData.mx.uTint2.value.copy(b); } };
    const gold = new THREE.Color(pf.borderC || '#c9a227');
    let topC = top, innerC = null, botC = bot;
    if (W === 'saree') {             // Top: the saree; Bottom: the blouse (the body's own top)
      const S = top || new THREE.Color('#b0306a'); topC = innerC = bot || new THREE.Color('#f1c40f'); setG('Saree', S, gold); setG('Pallu', S, gold);
    } else if (W !== 'own') {        // Top: the kurta / kameez, top and skirt alike; Bottom: pyjama / salwar (and the dupatta)
      const T = top || own('top'); topC = innerC = T; setG('Knee', T, T.clone().lerp(new THREE.Color(1, 1, 1), 0.35));
      if (W === 'salwar') setG('Dupatta', new THREE.Color(pf.dupC || (bot ? '#' + bot.getHexString() : '#f4f1ea')), gold);
    }
    for (const [role, c] of [['top', topC], ['inner', innerC], ['bot', botC], ['skin', skin], ['hair', hair]]) for (const L of C.mx[role] || []) {
      L.userData.mx.uMix.value = c ? 1 : 0; if (c) L.userData.mx.uTint.value.copy(c);
    }
    for (const g of (C.gb && C.gb.Bun) || []) g.mat.color.copy(hair || new THREE.Color('#1a1410'));
    return;
  }
  const o = CH_OUTFIT[pf.outfit] || CH_OUTFIT.shirt, I = CHAR.info[C.model];
  const top = chCol(pf.topC ?? pf.top, AV_TOP, '#2980b9'), bot = chCol(pf.botC ?? pf.bot, AV_BOT, '#2c3e50'), skin = chCol(pf.skinC ?? pf.skin, AV_SKIN, '#8d5a3b');
  const hair = new THREE.Color(CH_HAIR[pf.hairc | 0] || CH_HAIR[0]), dark = new THREE.Color('#2a2624');
  const set = (n, c) => { const L = C.mats[n]; if (L) L.color.copy(c); };
  const saree = pf.outfit === 'saree';
  set('Shirt', saree ? bot : top); set('Shirt2', top.clone().multiplyScalar(0.82)); set('Jacket', top); set('LightJacket', top.clone().lerp(new THREE.Color('#ffffff'), 0.3));
  set('Pants', pf.outfit === 'kurta' && pf.bot == null && pf.botC == null ? new THREE.Color('#ece6d8') : saree ? top : bot);
  set('Skin', skin); for (const n of ['Hair', 'Hair2', 'HairBase', 'Eyebrows']) set(n, hair);
  set('Shoes', dark); set('Socks', dark);
  for (const e of C.extra) { e.removeFromParent(); e.geometry.dispose(); e.material.dispose(); }
  C.extra.length = 0;
  if (o.skirt && !CH_MIXAMO[C.model]) {   // the saree drape / kurta or kameez hem: a flared skirt riding on the hip bone (Mixamo bodies wear their own clothes)
    const H = I.H, y1 = I.hipY + 0.045 * H, y0 = o.skirt === 'ankle' ? I.footY + 0.01 * H : I.kneeY - 0.02 * H, h = y1 - y0;
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(I.legX * (o.skirt === 'ankle' ? 1.5 : 1.38), I.legX * (o.skirt === 'ankle' ? 2.1 : 1.7), h, 20, 1, true),
      actorMaterial('garb', { color: top.clone().multiplyScalar(0.97), side: THREE.DoubleSide }));
    mesh.position.set(I.cx, y0 + h / 2, I.cz); mesh.scale.z = 0.86; mesh.updateMatrix();
    const hips = C.obj.getObjectByName(chBone(C.model, 'Hips'));
    new THREE.Matrix4().copy(I.hipsRest).invert().multiply(mesh.matrix).decompose(mesh.position, mesh.quaternion, mesh.scale);
    mesh.castShadow = true; mesh.renderOrder = 12; hips.add(mesh); C.extra.push(mesh);
  }
}
function chPlay(C, name, fade = 0.18, ts = 1) {
  const clip = CHAR.info[C.model].clips[name]; if (!clip) return null;
  let a = C.acts[name];
  if (!a) { a = C.acts[name] = C.mixer.clipAction(clip); if (!/^(Idle|Walk|Run|Sitting)$/.test(name)) { a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true; } }
  a.setEffectiveTimeScale(ts);
  if (C.cur === name) return a;
  const prev = C.cur ? C.acts[C.cur] : null;
  a.reset().setEffectiveWeight(1).setEffectiveTimeScale(ts);
  if (prev && /^(Walk|Run)$/.test(name) && /^(Walk|Run)$/.test(C.cur)) {   // keep the stride's phase: no leg jump
    const pd = prev.getClip().duration; a.time = ((prev.time % pd) / pd) * clip.duration;
  }
  // The first pose must have full weight, otherwise the rest-pose arms flash between pool uses.
  if (prev && fade > 0) a.fadeIn(fade);
  a.play();
  if (prev) prev.fadeOut(fade);
  C.cur = name; return a;
}
function chDispose(C) {
  C.mixer.stopAllAction(); C.root.removeFromParent();
  C.mixer.uncacheRoot(C.obj);
  const materials = new Set(), skeletons = new Set();
  C.obj.traverse(o => {
    if (o.isMesh) for (const material of [].concat(o.material)) materials.add(material);
    if (o.skeleton) skeletons.add(o.skeleton);
  });
  for (const e of C.extra) e.geometry.dispose();
  for (const m of materials) m.dispose();
  for (const skeleton of skeletons) skeleton.dispose();
}
// walk or run for a ground speed (m/s), with hysteresis so the gait never flickers, and a short pause before idling
function chMove(C, v, dt, fade = 0.18) {
  const I = CHAR.info[C.model];
  if (v < 0.3) {
    C.idleT += dt;
    if (C.idleT < .15 && (C.cur==='Walk' || C.cur==='Run')) {
      const action=C.acts[C.cur];action.setEffectiveTimeScale(Math.max(.16,action.getEffectiveTimeScale()*Math.exp(-dt*10)));
      return action;
    }
    return chPlay(C, 'Idle', 0.25);
  }
  C.idleT = 0;
  const run = C.cur === 'Run' ? v > 2.3 : v > 2.8;
  return run ? chPlay(C, 'Run', fade, clamp(v / I.run, 0.7, 1.6)) : chPlay(C, 'Walk', fade, clamp(v / I.walk, 0.55, 1.75));
}
const _avMats = new Map();
const avMat = (hex) => { let m = _avMats.get(hex); if (!m) { m = new THREE.MeshLambertMaterial({ color: hex }); _avMats.set(hex, m); } return m; };
function avBox(parent, w, h, d, x, y, z, hex) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), avMat(hex)); m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; parent.add(m); return m;
}
// a ~1.7 m low-poly person, facing +x; hips, knees, shoulders and elbows are pivots
function buildAvatar(pf) {
  const skin = AV_SKIN[pf.skin] || AV_SKIN[1], top = AV_TOP[pf.top] || AV_TOP[0], bot = AV_BOT[pf.bot] || AV_BOT[0], o = pf.outfit;
  const fem = o === 'saree' || o === 'salwar', sw = fem ? 0.2 : 0.235;
  const root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const legs = [], arms = [];
  const legCol = o === 'kurta' ? '#efe9dc' : bot;
  for (const sd of [-1, 1]) {
    const hip = new THREE.Group(); hip.position.set(0, 0.9, sd * 0.095); body.add(hip);
    avBox(hip, o === 'salwar' ? 0.18 : 0.15, 0.46, o === 'salwar' ? 0.17 : 0.15, 0, -0.22, 0, legCol);
    const knee = new THREE.Group(); knee.position.set(0, -0.44, 0); hip.add(knee);
    avBox(knee, 0.12, 0.42, 0.13, 0, -0.21, 0, o === 'saree' ? skin : legCol);
    avBox(knee, 0.25, 0.07, 0.11, 0.05, -0.425, 0, AV_SHOE);
    legs.push({ hip, knee });
  }
  const up = new THREE.Group(); up.position.set(0, 0.92, 0); body.add(up);   // waist pivot: lean when running
  avBox(up, 0.21, 0.14, sw * 2 - 0.1, 0, 0.02, 0, fem || o === 'kurta' ? top : bot);
  avBox(up, 0.22, 0.5, sw * 2 - 0.06, 0, 0.3, 0, top);
  if (o === 'kurta' || o === 'salwar') avBox(up, 0.25, 0.46, sw * 2 - 0.02, 0, -0.2, 0, top);                    // long kurta / kameez
  if (o === 'saree') {
    const sk = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.29, 0.9, 10), avMat(top)); sk.position.set(0, -0.43, 0); sk.castShadow = true; up.add(sk);
    const pl = avBox(up, 0.03, 0.66, 0.2, -0.12, 0.26, 0.06, top); pl.rotation.x = 0.55;                          // pallu over the left shoulder
  }
  if (o === 'salwar') { const d = avBox(up, 0.24, 0.05, sw * 2 + 0.02, 0.01, 0.46, 0, bot); d.rotation.z = 0.12; } // dupatta
  avBox(up, 0.08, 0.07, 0.08, 0, 0.58, 0, skin);
  const head = new THREE.Group(); head.position.set(0, 0.7, 0); up.add(head);
  avBox(head, 0.21, 0.24, 0.2, 0, 0, 0, skin);
  for (const z of [-0.05, 0.05]) avBox(head, 0.012, 0.03, 0.03, 0.106, 0.02, z, '#111111');
  const h = pf.hair;
  if (h === 'short' || h === 'long' || h === 'bun') { avBox(head, 0.225, 0.07, 0.215, -0.005, 0.13, 0, AV_HAIRC); avBox(head, 0.05, 0.17, 0.215, -0.095, 0.03, 0, AV_HAIRC); }
  if (h === 'long') avBox(head, 0.05, 0.42, 0.2, -0.12, -0.15, 0, AV_HAIRC);
  if (h === 'bun') avBox(head, 0.1, 0.1, 0.1, -0.15, 0.06, 0, AV_HAIRC);
  if (h === 'cap') { avBox(head, 0.23, 0.07, 0.22, -0.005, 0.135, 0, bot === '#f4f1ea' ? '#c0392b' : bot); avBox(head, 0.12, 0.02, 0.18, 0.15, 0.11, 0, bot === '#f4f1ea' ? '#c0392b' : bot); }
  for (const sd of [-1, 1]) {
    const sh = new THREE.Group(); sh.position.set(0, 0.5, sd * sw); up.add(sh);
    const shortSl = o === 'tshirt' || o === 'saree';
    avBox(sh, 0.1, shortSl ? 0.15 : 0.3, 0.1, 0, shortSl ? -0.075 : -0.15, 0, top);
    if (shortSl) avBox(sh, 0.085, 0.15, 0.085, 0, -0.225, 0, skin);
    const el = new THREE.Group(); el.position.set(0, -0.3, 0); sh.add(el);
    avBox(el, 0.09, 0.26, 0.09, 0, -0.13, 0, o === 'tshirt' || o === 'saree' ? skin : top);
    avBox(el, 0.085, 0.085, 0.085, 0, -0.3, 0, skin);
    arms.push({ sh, el });
  }
  return { root, body, up, head, legs, arms, fem };
}
function poseAvatar(A, mode, ph, amp, lean) {
  const [L, R] = A.legs, [la, ra] = A.arms;
  if (mode === 'seat') {
    for (const g of A.legs) { g.hip.rotation.z = 1.45; g.knee.rotation.z = -1.45; }
    for (const a of A.arms) { a.sh.rotation.z = 1.0; a.el.rotation.z = 0.45; }
    A.up.rotation.z = 0; A.body.position.y = 0; return;
  }
  if (mode === 'air') {
    L.hip.rotation.z = 0.6; L.knee.rotation.z = -1.1; R.hip.rotation.z = -0.15; R.knee.rotation.z = -0.5;
    la.sh.rotation.z = -0.6; ra.sh.rotation.z = 0.9; la.el.rotation.z = 0.5; ra.el.rotation.z = 0.6; A.up.rotation.z = -0.1; return;
  }
  const s = Math.sin(ph), c = Math.cos(ph);
  L.hip.rotation.z = s * amp; R.hip.rotation.z = -s * amp;
  L.knee.rotation.z = -Math.max(0, -c) * amp * 1.4 - 0.04; R.knee.rotation.z = -Math.max(0, c) * amp * 1.4 - 0.04;
  la.sh.rotation.z = -s * amp * 0.85; ra.sh.rotation.z = s * amp * 0.85;
  la.el.rotation.z = 0.12 + amp * 0.7; ra.el.rotation.z = 0.12 + amp * 0.7;
  A.up.rotation.z = -lean; A.body.position.y = Math.abs(s) * 0.07 * amp;
}
// an Indian roadster bicycle (Hero / Atlas style): black frame, swept-back bars, rod brakes, carrier; wheels and cranks
// are their own meshes so they turn. +x forward, y up, z to the right; BB at (-0.02, 0.30), wheels r 0.33
// (saddle and bars raised for the full-size Mixamo riders: the leg nearly straight at the bottom of the stroke, the
// back tipped forward ~15 degrees and the arms reaching down to the grips with the elbows a little bent)
const CYC = { R: 0.33, rear: -0.45, front: 0.62, bb: [-0.02, 0.30], crank: 0.15, seat: [-0.2, 0.98], grip: [0.29, 1.17, 0.27] };
function buildCycle(col) {
  const G = new Geo(true), C = VCOL, F = col ? [col.r, col.g, col.b] : lin('#16181b'), chrome = lin('#b9bcc0'), saddle = lin('#2a1d16');
  const t = 0.045, B = (a, b, w = t, c = F) => beam(G, a, b, w, w, c, 0);
  const bb = [CYC.bb[0], CYC.bb[1], 0], seatC = [-0.17, 0.74, 0], headT = [0.47, 0.9, 0], headB = [0.52, 0.7, 0];
  B(bb, seatC); B(seatC, headT); B(bb, headB); B(headB, headT, 0.055);
  for (const z of [-0.06, 0.06]) { B([CYC.rear, CYC.R, z], [bb[0], bb[1], z * 0.5], 0.03); B([CYC.rear, CYC.R, z], [seatC[0], seatC[1], z * 0.4], 0.03); B([CYC.front, CYC.R, z], [headB[0], headB[1], z * 0.6], 0.035); }
  B(seatC, [CYC.seat[0], CYC.seat[1] - 0.04, 0], 0.03, chrome);                                            // seat post
  vbox(G, CYC.seat[0] - 0.13, CYC.seat[0] + 0.1, CYC.seat[1] - 0.05, CYC.seat[1], -0.09, 0.09, saddle);   // saddle
  B(headT, [0.44, 1.19, 0], 0.035, chrome);                                                                // stem
  for (const z of [-1, 1]) B([0.44, 1.19, 0], [CYC.grip[0], CYC.grip[1], z * CYC.grip[2]], 0.025, chrome); // swept-back bars
  for (const z of [-0.09, 0.09]) { B([CYC.rear - 0.22, 0.84, z], [CYC.rear + 0.2, 0.84, z], 0.016, chrome); B([CYC.rear - 0.02, 0.84, z], [CYC.rear, CYC.R, z], 0.014, chrome); }   // carrier
  for (const x of [-0.2, 0, 0.18]) B([CYC.rear + x, 0.84, -0.09], [CYC.rear + x, 0.84, 0.09], 0.014, chrome);
  B([CYC.rear + 0.2, 0.84, 0], [seatC[0], seatC[1] - 0.02, 0], 0.016, chrome);
  vbox(G, -0.02, 0.4, 0.29, 0.33, 0.06, 0.08, lin('#202226'));                                            // chain guard
  const m = G.mesh(VEHMAT); m.castShadow = true; m.renderOrder = 11;
  const wheel = () => {   // tyre ring, rim, spokes, round the hub; spins about z
    const W = new Geo(true), n = 20, R = CYC.R;
    for (let k = 0; k < n; k++) {
      const a0 = (k / n) * Math.PI * 2, a1 = ((k + 1) / n) * Math.PI * 2;
      beam(W, [Math.cos(a0) * R, Math.sin(a0) * R, 0], [Math.cos(a1) * R, Math.sin(a1) * R, 0], 0.035, 0.035, C.tyre, 0);
      beam(W, [Math.cos(a0) * (R - 0.03), Math.sin(a0) * (R - 0.03), 0], [Math.cos(a1) * (R - 0.03), Math.sin(a1) * (R - 0.03), 0], 0.02, 0.015, chrome, 0);
    }
    for (let k = 0; k < 12; k++) { const a = (k / 12) * Math.PI * 2; beam(W, [0, 0, 0], [Math.cos(a) * (R - 0.03), Math.sin(a) * (R - 0.03), 0], 0.006, 0.006, chrome, 0); }
    vbox(W, -0.03, 0.03, -0.03, 0.03, -0.05, 0.05, chrome);
    const w = W.mesh(VEHMAT); w.renderOrder = 11; w.castShadow = true; return w;
  };
  const crank = () => {
    const K = new Geo(true);
    vbox(K, -0.07, 0.07, -0.07, 0.07, 0.085, 0.1, chrome);                                              // chainring
    beam(K, [0, 0, 0.1], [0, -CYC.crank, 0.1], 0.025, 0.02, chrome, 0); beam(K, [0, 0, -0.1], [0, CYC.crank, -0.1], 0.025, 0.02, chrome, 0);
    vbox(K, -0.05, 0.05, -CYC.crank - 0.012, -CYC.crank + 0.012, 0.1, 0.2, lin('#2b2b2b')); vbox(K, -0.05, 0.05, CYC.crank - 0.012, CYC.crank + 0.012, -0.2, -0.1, lin('#2b2b2b'));
    const k = K.mesh(VEHMAT); k.renderOrder = 11; return k;
  };
  const wr = wheel(), wf = wheel(), ck = crank(), fork = new THREE.Group();
  wr.position.set(CYC.rear, CYC.R, 0); fork.position.set(CYC.front, CYC.R, 0); fork.add(wf); ck.position.set(bb[0], bb[1], 0);
  m.add(wr, fork, ck); m.userData.spin = { wheels: [wr, wf], crank: ck, steer: [fork], R: CYC.R, maxSteer: 0.5 };
  return m;
}
// scooter and auto from the Blender models: the body (its 'Paint' panels in the rider's colour), wheels that spin, the
// front one on a steering pivot. Wheel centres match tools/vehicles_blender.py.
const RIDE_WHEELS = { scooter: { geo: 'ScooterWheel', R: 0.25, at: [[0.62, 0, 1], [-0.55, 0, 0]], maxSteer: 0.55 },
  auto: { geo: 'AutoWheel', R: 0.22, at: [[1.0, 0, 1], [-0.85, 0.6, 0], [-0.85, -0.6, 0]], maxSteer: 0.6 } };
// The rickshaw has a see-through cabin. Its glass can be drawn after opaque
// bodywork and the seated rider without splitting any fleet or city material.
const glazingProps={color:0xb3cad0,roughness:.16,metalness:.03,transparent:true,opacity:.24,
  depthWrite:false,side:THREE.DoubleSide,envMapIntensity:.75};
const vehicleGlass=graphics.reflections>=2 ?
  new THREE.MeshPhysicalMaterial({...glazingProps,clearcoat:.56,clearcoatRoughness:.13}) :
  new THREE.MeshStandardMaterial(glazingProps);
vehicleGlass.forceSinglePass=true;
function buildRideModel(kind, pf, col) {
  const body = VEHM[kind === 'auto' ? 'Auto' : 'Scooter'].clone(), RW = RIDE_WHEELS[kind];
  if (kind === 'scooter') {   // the rider's scooter colour on the painted panels
    const pc = col ? [col.r, col.g, col.b] : lin(['#c0392b', '#2980b9', '#f4f1ea', '#151515', '#f1c40f'][pf.scoot || 0]);
    const C = body.attributes.color, A = body.attributes.aR;
    for (let q = 0; q < C.count; q++) if (A.getY(q) > 0.5) C.setXYZ(q, pc[0], pc[1], pc[2]);
    for (let q = 0; q < A.count; q++) A.setY(q, 0);
  }
  const m = new THREE.Mesh(body, VEHMAT); m.castShadow = true; m.renderOrder = 11;
  if (kind==='auto' && VEHM.AutoGlass) {
    const glass=new THREE.Mesh(VEHM.AutoGlass, vehicleGlass);
    glass.name='Auto glazing'; glass.renderOrder=13; m.add(glass);
  }
  const wheels = [], steer = [];
  for (const [x, z, front] of RW.at) {
    const w = new THREE.Mesh(VEHM[RW.geo], VEHMAT); w.castShadow = true; w.renderOrder = 11; wheels.push(w);
    if (front) { const pv = new THREE.Group(); pv.position.set(x, RW.R, z); pv.add(w); m.add(pv); steer.push(pv); }
    else { w.position.set(x, RW.R, z); m.add(w); }
  }
  m.userData.spin = { wheels, steer, R: RW.R, maxSteer: RW.maxSteer };
  m.userData.own = true;   // its body geometry is a copy: dispose with the mesh
  return m;
}
function buildRide(kind, pf, col) {
  if (kind === 'cycle') return buildCycle(col);
  if (VEHM && (kind === 'scooter' || kind === 'auto') && VEHM.Scooter && VEHM.Auto) return buildRideModel(kind, pf, col);
  const G = new Geo(true), C = VCOL;
  if (kind === 'auto') VTYPES[3].build(G);
  else {   // scooter, no rider (you are the rider)
    const B = col ? [col.r, col.g, col.b] : lin(['#c0392b', '#2980b9', '#f4f1ea', '#151515', '#f1c40f'][pf.scoot || 0]);
    vbox(G, -0.75, 0.45, 0.25, 0.72, -0.21, 0.21, B); vbox(G, 0.45, 0.63, 0.25, 1.0, -0.24, 0.24, B); vbox(G, 0.52, 0.62, 1.0, 1.07, -0.36, 0.36, C.dark);
    vbox(G, -0.62, 0.12, 0.72, 0.8, -0.19, 0.19, C.dark); vbox(G, 0.6, 0.65, 0.82, 0.92, -0.1, 0.1, C.lamp, 1); vbox(G, -0.78, -0.74, 0.55, 0.65, -0.1, 0.1, C.tail, 2);
    vbox(G, 0.42, 0.88, 0, 0.46, -0.05, 0.05, C.tyre); vbox(G, -0.85, -0.39, 0, 0.46, -0.05, 0.05, C.tyre);
  }
  const m = G.mesh(VEHMAT); m.castShadow = true; m.renderOrder = 11; return m;
}
const RIDE_SPEC = {
  walk: { r: 0.3, seat: null },
  cycle: { r: 0.45, vmax: 7, acc: 2.6, brk: 6.5, rev: 1.2, steer: 2.6, seat: [-0.22, 0.12, 0], seat3: [0.04, 0.39, 0], cam: 5, len: 1.8, w: 0.6 },
  scooter: { r: 0.55, vmax: 13, acc: 3.4, brk: 7.5, rev: 2.5, steer: 2.1, seat: [-0.24, -0.16, 0], seat3: [-0.04, 0.39, 0], seat3old: [-0.3, 0.2, 0], cam: 5.5, len: 1.8, w: 0.7 },
  auto: { r: 0.9, vmax: 10.5, acc: 2.2, brk: 5.5, rev: 2.5, steer: 1.55, seat: [0.42, -0.3, 0], seat3: [0.69, 0.22, 0], seat3old: [0.18, 0.2, 0], cam: 7, len: 2.7, w: 1.4 },
};
const wmod = (a, m) => ((a % m) + m) % m;

// ---- collision: building outlines (and their heights), the riverfront walls, water
const WCOL = { cell: 6, map: new Map(), E: new Float32Array(0), cx: 1e9, cz: 1e9, R: 230 };
const colKey = (a, b) => (a + 40000) * 80000 + (b + 40000);
let WATER_GEO = null;
const protectedGround=[];
function surfaceGrid(surface) {
  if (surface.grid) return surface.grid;
  const { V, I } = surface, G = new Map(), C = 40;
  for (let t = 0; t < I.length; t += 3) {
    let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
    for (let k = 0; k < 3; k++) { const x = V[I[t + k] * 2] * 0.5, z = V[I[t + k] * 2 + 1] * 0.5; x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
    for (let a = Math.floor(x0 / C); a <= Math.floor(x1 / C); a++) for (let b = Math.floor(z0 / C); b <= Math.floor(z1 / C); b++) { const k = colKey(a, b); let L = G.get(k); if (!L) G.set(k, (L = [])); L.push(t); }
  }
  return (surface.grid = G);
}
function surfaceAt(surface,x,z) {
  if (!surface) return false;
  const G=surfaceGrid(surface);
  const L = G.get(colKey(Math.floor(x / 40), Math.floor(z / 40))); if (!L) return false;
  const { V, I } = surface;
  for (const t of L) {
    const ax = V[I[t] * 2] * 0.5, az = V[I[t] * 2 + 1] * 0.5, bx = V[I[t + 1] * 2] * 0.5, bz = V[I[t + 1] * 2 + 1] * 0.5, cx = V[I[t + 2] * 2] * 0.5, cz = V[I[t + 2] * 2 + 1] * 0.5;
    const d1 = (x - bx) * (az - bz) - (ax - bx) * (z - bz), d2 = (x - cx) * (bz - cz) - (bx - cx) * (z - cz), d3 = (x - ax) * (cz - az) - (cx - ax) * (z - az);
    if (!((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0))) return true;
  }
  return false;
}
function waterAt(x,z) { return surfaceAt(WATER_GEO,x,z); }
function reservedGround(x,z) {
  return surfaceAt(PARK_GEO,x,z) || protectedGround.some(surface=>surfaceAt(surface,x,z)) ||
    CLEAR_AREAS.some(area=>area.inside(x,z));
}
// the riverfront's lower promenade (4.5 m below the city, inside the channel walls): triangles on a 40 m grid
let PROM_GRID = null;
function promAt(x, z) {
  const R = TR && TR.river; if (!R || !R.prom) return false;
  const V = R.prom.v, I = R.prom.i;
  if (!PROM_GRID) {
    PROM_GRID = new Map();
    for (let t = 0; t < I.length; t += 3) {
      let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
      for (let k = 0; k < 3; k++) { const vx = V[I[t + k] * 2], vz = V[I[t + k] * 2 + 1]; x0 = Math.min(x0, vx); x1 = Math.max(x1, vx); z0 = Math.min(z0, vz); z1 = Math.max(z1, vz); }
      for (let a = Math.floor(x0 / 40); a <= Math.floor(x1 / 40); a++) for (let b = Math.floor(z0 / 40); b <= Math.floor(z1 / 40); b++) { const k = colKey(a, b); let L = PROM_GRID.get(k); if (!L) PROM_GRID.set(k, (L = [])); L.push(t); }
    }
  }
  const L = PROM_GRID.get(colKey(Math.floor(x / 40), Math.floor(z / 40))); if (!L) return false;
  for (const t of L) {
    const ax = V[I[t] * 2], az = V[I[t] * 2 + 1], bx = V[I[t + 1] * 2], bz = V[I[t + 1] * 2 + 1], cx = V[I[t + 2] * 2], cz = V[I[t + 2] * 2 + 1];
    const d1 = (x - bx) * (az - bz) - (ax - bx) * (z - bz), d2 = (x - cx) * (bz - cz) - (bx - cx) * (z - cz), d3 = (x - ax) * (cz - az) - (cx - ax) * (z - az);
    if (!((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0))) return true;
  }
  return false;
}
const baseY = (x, z) => (promAt(x, z) ? TR.river.py : ADJ.sunk(x, z) ? ADJ.Y.pool : 0);   // the ground with nothing built on it (in the stepwell's trench, its pool)
// walls are [ax, az, bx, bz, y0, y1, kind]: kind 0 building, 1 riverfront wall, 2 flyover side, 3 pier, 4 BRTS station, 5 busway railing, 6 street furniture
const CS = 7;
function colBuild(x, z) { const g = colBuildJob(x, z); while (!g.next().done); }   // all at once (a jump, the first grid)
// the collision grid round (x, z), as a generator that pauses once it has had ~4 ms of a frame (walking on, it is rebuilt a
// few frames at a time while the old grid, 230 m across each way, still covers you); swapped in when complete
function* colBuildJob(x, z) {
  let tq0 = performance.now();
  const R = WCOL.R, C = WCOL.cell, E = [], map = new Map(), D = [], dmap = new Map();
  const near = (ax, az, bx, bz) => !(Math.max(ax, bx) < x - R || Math.min(ax, bx) > x + R || Math.max(az, bz) < z - R || Math.min(az, bz) > z + R);
  const grid = (M, id, ax, az, bx, bz, pad) => {
    for (let a = Math.floor((Math.min(ax, bx) - pad) / C); a <= Math.floor((Math.max(ax, bx) + pad) / C); a++)
      for (let b = Math.floor((Math.min(az, bz) - pad) / C); b <= Math.floor((Math.max(az, bz) + pad) / C); b++) { const k = colKey(a, b); let L = M.get(k); if (!L) M.set(k, (L = [])); L.push(id); }
  };
  const add = (ax, az, bx, bz, y0, y1, kind) => { if (!near(ax, az, bx, bz)) return; const id = E.length / CS; E.push(ax, az, bx, bz, y0, y1, kind); grid(map, id, ax, az, bx, bz, 0); };
  for (const ch of chunks) {
    const bb = chBuf(ch, 'bld'), cc = chBuf(ch, 'cells'), hasCells = !!cc; if (!bb && !cc) continue;
    if (Math.abs(ch.ox - x) > 500 + R || Math.abs(ch.oz - z) > 500 + R) continue;
    if (!ch.wS || ch.wS.hc !== hasCells) {
      ch.wS = { hc: hasCells, b: bb ? decodeBld(bb[0], bb[1]) : null, c: cc ? decodeBld(cc[0], cc[1]) : null };
      forgetDressForChunk(ch); // Empty cells may have been visited while this stream file was in flight.
    }
    for (const [S, skipBlk] of [[ch.wS.b, !!ch.wS.c], [ch.wS.c, false]]) {
      if (!S) continue;
      const { n, floors, kind, rc, rl, abs } = markBespoke(S, ch.ox, ch.oz); let rr = 0, pp = 0;
      for (let b = 0; b < n; b++) {
        if ((b & 63) === 0 && performance.now() - tq0 > 4) { yield; tq0 = performance.now(); }
        const skip = (skipBlk && kind[b] === 1) || (S.bes && S.bes[b] === 255), H = floors[b] * 3.1 + 0.5;
        for (let k = 0; k < rc[b]; k++) {
          const m = rl[rr++];
          if (!skip) for (let e = 0; e < m; e++) {
            const a = (pp + e) * 2, c = (pp + (e + 1) % m) * 2;
            add(ch.ox + abs[a] * 0.1, ch.oz + abs[a + 1] * 0.1, ch.ox + abs[c] * 0.1, ch.oz + abs[c + 1] * 0.1, 0, H, 0);
          }
          pp += m;
        }
      }
    }
  }
  // the riverfront: the retaining wall's face (from the lower promenade it is a 4.5 m wall), the railing on its top
  // (open where a stair landing joins it), the railing at the lower promenade's water edge (open at the ghats), and the
  // stairs between the two levels: a landing flush with the upper promenade, a flight down along the wall face
  if (performance.now() - tq0 > 4) { yield; tq0 = performance.now(); }
  if (TR && TR.river) {
    const RV = TR.river, py = RV.py, ST = { run: 9.6, land: 3.2, c0: -0.3, c1: 2.9 };
    const inStair = (px, pz) => RV.stairs.some(([sx, sz, ux, uz]) => { const dx = px - sx, dz = pz - sz, a = dx * ux + dz * uz; return Math.abs(dx * uz - dz * ux) < 1.6 && a > -ST.run / 2 - ST.land + 0.1 && a < -ST.run / 2 - 0.05; });
    const inGhat = (px, pz) => RV.ghats.some(([gx, gz, ux, uz, w]) => { const dx = px - gx, dz = pz - gz; return Math.abs(dx * uz - dz * ux) < 1.6 && Math.abs(dx * ux + dz * uz) < w / 2 - 1.0; });
    const lineWalls = (P, y0, y1, open, faceY1) => {
      for (let j = 0; j + 3 < P.length; j += 2) {
        const ax = P[j], az = P[j + 1], bx = P[j + 2], bz = P[j + 3]; if (!near(ax, az, bx, bz)) continue;
        if (faceY1 !== undefined) add(ax, az, bx, bz, -12, faceY1, 1);
        const L = Math.hypot(bx - ax, bz - az), m = Math.max(1, Math.ceil(L / 0.8));
        let k0 = -1;
        for (let k = 0; k <= m; k++) {   // railing pieces between the openings
          const op = k < m && open((ax + (bx - ax) * (k + 0.5) / m), (az + (bz - az) * (k + 0.5) / m));
          if (!op && k < m) { if (k0 < 0) k0 = k; continue; }
          if (k0 >= 0) { add(ax + (bx - ax) * k0 / m, az + (bz - az) * k0 / m, ax + (bx - ax) * k / m, az + (bz - az) * k / m, y0, y1, 1); k0 = -1; }
        }
      }
    };
    for (const P of RV.walls) lineWalls(P, -0.3, 1.6, inStair, 0);
    for (const P of RV.edges) lineWalls(P, -12, py + 1.6, inGhat);
    for (const [sx, sz, ux, uz] of RV.stairs) {
      if (Math.abs(sx - x) > R || Math.abs(sz - z) > R) continue;
      const nx = uz, nz = -ux, a00 = -ST.run / 2, cm = (ST.c0 + ST.c1) / 2, Pt = (a, c) => [sx + ux * a + nx * c, sz + uz * a + nz * c];
      const w = (a0, c0, a1, c1, y0, y1) => { const [ax, az] = Pt(a0, c0), [bx, bz] = Pt(a1, c1); add(ax, az, bx, bz, y0, y1, 1); };
      w(a00 - ST.land, ST.c0, a00 - ST.land, ST.c1, -12, 1.6);   // the landing's open end: handrail over a solid drop
      w(a00 - ST.land, ST.c1, -a00, ST.c1, -12, 1.6);            // the open side of landing and flight
      const deck = (a0, a1, h0, h1) => { const [ax, az] = Pt(a0, cm), [bx, bz] = Pt(a1, cm), did = D.length / 9; D.push(ax, az, bx, bz, h0, h1, 1.2, h1 - h0, h1 - h0); grid(dmap, did, ax, az, bx, bz, 2.2); };
      deck(a00 - ST.land + 1.2, a00 - 1.2, 0, 0); deck(a00, -a00, 0, py * 26 / 27);   // (deck ends reach 1.6 m beyond their segment)
    }
  }
  if (performance.now() - tq0 > 4) { yield; tq0 = performance.now(); }
  // flyovers: the deck is a surface you can drive or walk up onto from its ramp; its sides are walls (ground to parapet
  // where it is low enough to be an embankment, just the parapet and girder where you can pass underneath)
  const RD = ROADS;
  if (RD) for (let i = 0; i < RD.n; i++) {
    if (!RD.br[i]) continue;
    const p0 = RD.start[i], L = RD.lens[i], hw = RD.hw[i] / 10 + 0.6;
    // the deck's height between its points is a smooth curve (not straight lines with a corner at every point): the slope at a
    // point is taken across its neighbours, and is level where a ramp comes down to the road
    const zs = (j) => RD.zp[p0 + j], gap = (j) => Math.hypot(RD.xy[(p0 + j + 1) * 2] - RD.xy[(p0 + j) * 2], RD.xy[(p0 + j + 1) * 2 + 1] - RD.xy[(p0 + j) * 2 + 1]) * 0.5 || 1;
    const slope = (j) => j > 0 && j < L - 1 ? (zs(j + 1) - zs(j - 1)) / (gap(j - 1) + gap(j)) : zs(j) < 0.3 ? 0 : j === 0 ? (zs(1) - zs(0)) / gap(0) : (zs(L - 1) - zs(L - 2)) / gap(L - 2);
    for (let j = 0; j < L - 1; j++) {
      const ax = RD.xy[(p0 + j) * 2] * 0.5, az = RD.xy[(p0 + j) * 2 + 1] * 0.5, bx = RD.xy[(p0 + j + 1) * 2] * 0.5, bz = RD.xy[(p0 + j + 1) * 2 + 1] * 0.5;
      if (!near(ax, az, bx, bz)) continue;
      const ha = RD.zp[p0 + j], hb = RD.zp[p0 + j + 1], hm = Math.max(ha, hb); if (hm < 0.02) continue;
      const dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz) || 1, nx = -dz / l * hw, nz = dx / l * hw;
      const did = D.length / 9; D.push(ax, az, bx, bz, ha, hb, hw - 0.6, slope(j) * l, slope(j + 1) * l); grid(dmap, did, ax, az, bx, bz, hw);
      if (hm < 0.25) continue;   // the first few metres of a ramp: no walls yet (you ride straight on from the road)
      const y0 = hm < 4.5 ? -1 : Math.min(ha, hb) - 1.3, y1 = hm + 0.9;
      add(ax + nx, az + nz, bx + nx, bz + nz, y0, y1, 2); add(ax - nx, az - nz, bx - nx, bz - nz, y0, y1, 2);
    }
  }
  const box = (x0, z0, ux, uz, a, b, y0, y1) => {   // a pier: half-extents a along (ux, uz), b across
    const vx = -uz, vz = ux, P = [[a, b], [a, -b], [-a, -b], [-a, b]].map(([p, q]) => [x0 + ux * p + vx * q, z0 + uz * p + vz * q]);
    for (let k = 0; k < 4; k++) add(P[k][0], P[k][1], P[(k + 1) % 4][0], P[(k + 1) % 4][1], y0, y1, 3);
  };
  for (const [px, pz, ux, uz, h, , , base = 0] of META.piers || []) if (Math.abs(px - x) < R && Math.abs(pz - z) < R) box(px, pz, ux, uz, 0.8, 0.9, base, h - 2.1);
  // Atal Bridge: its deck (and ramps) to walk on, the glass railings, planters and kiosks; the Flower Park's pond rim and gate
  for (const [ax, az, bx, bz, h0, h1, hw] of ATAL_COL.decks) { if (!near(ax, az, bx, bz)) continue; const did = D.length / 9; D.push(ax, az, bx, bz, h0, h1, hw, h1 - h0, h1 - h0); grid(dmap, did, ax, az, bx, bz, hw + 0.6); }
  for (const [ax, az, bx, bz, y0, y1] of ATAL_COL.walls) add(ax, az, bx, bz, y0, y1, 2);
  for (const [ax, az, bx, bz, y0, y1] of FP_COL) add(ax, az, bx, bz, y0, y1, 3);
  // Sidi Saiyyed Mosque: its walls, the compound wall and fence, the tank's rim; the plinth you step up onto
  for (const [ax, az, bx, bz, y0, y1] of SIDI.col) add(ax, az, bx, bz, y0, y1, 0);
  for (const [ax, az, bx, bz, y0, y1] of KNK.col) add(ax, az, bx, bz, y0, y1, 6);
  for (const [ax, az, bx, bz, y0, y1] of [...NMS.col, ...ADJ.col]) add(ax, az, bx, bz, y0, y1, 1);   // (kind 1: solid and camera-clipping, but not a building outline)
  for (const [ax, az, bx, bz, h0, h1, hw] of [...NMS.ramps, ...ADJ.ramps]) { if (!near(ax, az, bx, bz)) continue; const did = D.length / 9; D.push(ax, az, bx, bz, h0, h1, hw, h1 - h0, h1 - h0); grid(dmap, did, ax, az, bx, bz, hw + 0.6); }
  for (const [ax, az, bx, bz, h, hw] of [...SIDI.decks, ...KNK.decks, ...NMS.decks, ...ADJ.decks]) { if (!near(ax, az, bx, bz)) continue; const did = D.length / 9; D.push(ax, az, bx, bz, h, h, hw, 0, 0); grid(dmap, did, ax, az, bx, bz, hw + 0.6); }
  if (TR && TR.metro) for (const [px, pz, ux, uz, top, base] of TR.metro.piers) if (Math.abs(px - x) < R && Math.abs(pz - z) < R) box(px, pz, ux, uz, 0.95, 1.1, base, top - 2.1);
  // BRTS: the railings along the busway, and the stations: glass sides, a raised platform you reach up the end ramps
  for (const rn of BRTS_RAILS) {
    if (rn.x1 < x - R || rn.x0 > x + R || rn.z1 < z - R || rn.z0 > z + R) continue;
    const q = rn.p; for (let k = 0; k + 3 < q.length; k += 2) add(q[k], q[k + 1], q[k + 2], q[k + 3], 0, 1.25, 5);
  }
  if (TR && TR.brts) for (const st of TR.brts.stations) {
    if (Math.abs(st.x - x) > R || Math.abs(st.z - z) > R) continue;
    const L2 = BRTS_ST_LEN / 2, W2 = BRTS_ST_W / 2, ux = st.ux, uz = st.uz, vx = -uz, vz = ux;
    const P = (a, b) => [st.x + ux * a + vx * b, st.z + uz * a + vz * b];
    const wall = (a0, b0, a1, b1, y0, y1) => { const [ax, az] = P(a0, b0), [bx, bz] = P(a1, b1); add(ax, az, bx, bz, y0, y1, 4); };
    for (const sb of [-1, 1]) {
      wall(-L2, sb * W2, L2, sb * W2, 0, 3.0);                                   // glass sides (the bus doors open onto the bus)
      for (const se of [-1, 1]) {
        wall(se * L2, sb * W2, se * L2, sb * 1.2, 0, 0.9);                       // platform end either side of the ramp
        wall(se * L2, sb * 1.2, se * (L2 + 9.5), sb * 1.2, 0, 1.9);              // ramp side and handrail
      }
    }
    const bk = [[-L2 + 1.5, -W2 + 0.25], [-L2 + 4.5, -W2 + 0.25], [-L2 + 4.5, -1.0], [-L2 + 1.5, -1.0]];   // ticket booth
    for (let k = 0; k < 4; k++) wall(bk[k][0], bk[k][1], bk[(k + 1) % 4][0], bk[(k + 1) % 4][1], 0.9, 3.0);
    const deck = (a0, a1, h0, h1, hw) => { const [ax, az] = P(a0, 0), [bx, bz] = P(a1, 0), did = D.length / 9; D.push(ax, az, bx, bz, h0, h1, hw, h1 - h0, h1 - h0); grid(dmap, did, ax, az, bx, bz, hw + 1); };
    deck(-L2, L2, 0.9, 0.9, W2 - 0.4);
    for (const se of [-1, 1]) deck(se * (L2 + 9.5), se * L2, 0.02, 0.9, 0.8);
  }
  // street furniture: benches, carts, the sign
  const boundaries=[PROP_COL.box];
  for(const cell of DRESS.cells.values()) if(cell.m.boundaryBoxes?.length) boundaries.push(cell.m.boundaryBoxes);
  for (const list of boundaries) for (const [cx, cz, ux, uz, a, b, h, base=0] of list) {
    if (Math.abs(cx - x) > R || Math.abs(cz - z) > R) continue;
    const vx = -uz, vz = ux, Pp = [[a, b], [a, -b], [-a, -b], [-a, b]].map(([p, q]) => [cx + ux * p + vx * q, cz + uz * p + vz * q]);
    for (let k = 0; k < 4; k++) add(Pp[k][0], Pp[k][1], Pp[(k + 1) % 4][0], Pp[(k + 1) % 4][1], base, h, 6);
  }
  if (performance.now() - tq0 > 4) { yield; tq0 = performance.now(); }
  // round things: tree trunks and the Patang tower ([x, z, radius, height])
  const T = [], tmap = new Map();
  const circ = (cx, cz, r, h) => { if (Math.abs(cx - x) > R || Math.abs(cz - z) > R) return; const id = T.length / 4; T.push(cx, cz, r, h); grid(tmap, id, cx, cz, cx, cz, r); };
  for (const [cx, cz, r, h] of PROP_COL.circ) circ(cx, cz, r, h);
  for (const ch of chunks) {
    const tc = ch.tcol; if (!tc || Math.abs(ch.ox - x) > 500 + R || Math.abs(ch.oz - z) > 500 + R) continue;
    for (let k = 0; k < tc.length; k += 4) circ(tc[k], tc[k + 1], tc[k + 2], tc[k + 3]);
  }
  if (PATANG) circ(PATANG.x, PATANG.z, 4.3, 78);
  WCOL.E = new Float32Array(E); WCOL.map = map; WCOL.D = new Float32Array(D); WCOL.dmap = dmap; WCOL.cx = x; WCOL.cz = z;
  WCOL.T = new Float32Array(T); WCOL.tmap = tmap; WCOL.stale = false;
}
const GA = { h: new Float64Array(16), d: new Float64Array(16) };   // groundAt's scratch: the candidate pieces' heights, distances
// a deck piece's height a fraction t along it: a cubic from its ends' heights (D[o+4], D[o+5]) and slopes (D[o+7], D[o+8],
// per whole piece); straight when both slopes are the rise of the piece
function deckH(D, o, t) {
  const h0 = D[o + 4], h1 = D[o + 5], m0 = D[o + 7], m1 = D[o + 8], t2 = t * t, t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * h0 + (t3 - 2 * t2 + t) * m0 + (-2 * t3 + 3 * t2) * h1 + (t3 - t2) * m1;
}
// the highest walkable surface under you: a flyover deck you are on (or stepping up onto from its ramp), else the ground
function groundAt(x, z, y) {
  const g0 = baseY(x, z);
  const L = WCOL.dmap && WCOL.dmap.get(colKey(Math.floor(x / WCOL.cell), Math.floor(z / WCOL.cell))); if (!L) return g0;
  // a deck piece reaches round past its ends (that covers the outside of a bend). Taking the highest piece in reach made a
  // staircase on every ramp: the next piece's end was higher than the piece you were on, so you were lifted to the next
  // point's height 5 m early, then level until the slope caught up (30-50 cm steps every 7 m), and bumped at bends. Now the
  // highest level you can stand on is found first (a deck over a road is a level of its own), and on it the piece nearest to
  // you decides: continuous at every joint and bend, and the deck you are on where two run side by side
  const D = WCOL.D; let top = -Infinity, best = -Infinity, bd = Infinity; const nC = L.length;
  if (GA.h.length < nC) { GA.h = new Float64Array(nC * 2); GA.d = new Float64Array(nC * 2); }
  let k = 0;
  for (const id of L) {
    const o = id * 9, ax = D[o], az = D[o + 1], dx = D[o + 2] - ax, dz = D[o + 3] - az, l2 = dx * dx + dz * dz || 1e-6;
    const t = clamp(((x - ax) * dx + (z - az) * dz) / l2, 0, 1), d = Math.hypot(x - ax - dx * t, z - az - dz * t);
    if (d > D[o + 6] + 0.4) continue;
    const h = deckH(D, o, t); if (h > y + 0.6) continue;
    GA.h[k] = h; GA.d[k] = d; k++; if (h > top) top = h;
  }
  for (let q = 0; q < k; q++) if (GA.h[q] >= top - 1 && GA.d[q] < bd) { bd = GA.d[q]; best = GA.h[q]; }
  return best > g0 ? best : g0;
}
// the underside of a deck above you (for the camera), or Infinity
function deckOver(x, z, y) {
  const L = WCOL.dmap && WCOL.dmap.get(colKey(Math.floor(x / WCOL.cell), Math.floor(z / WCOL.cell))); if (!L) return Infinity;
  const D = WCOL.D; let best = Infinity;
  for (const id of L) {
    const o = id * 9, ax = D[o], az = D[o + 1], dx = D[o + 2] - ax, dz = D[o + 3] - az, l2 = dx * dx + dz * dz || 1e-6;
    const t = clamp(((x - ax) * dx + (z - az) * dz) / l2, 0, 1);
    if (Math.hypot(x - (ax + dx * t), z - (az + dz * t)) > D[o + 6] + 0.6) continue;
    const h = deckH(D, o, t) - 1.3;
    if (h > y + 1.9 && h < best) best = h;
  }
  return best;
}
function colPush(p, r) {   // push a circle out of every wall it overlaps at your height (kerbs under 0.45 m you step over)
  const C = WCOL.cell, E = WCOL.E, py = p.y || 0; let hit = false;
  for (let it = 0; it < 3; it++) {
    let moved = false;
    for (let a = Math.floor((p.x - r) / C); a <= Math.floor((p.x + r) / C); a++) for (let b = Math.floor((p.z - r) / C); b <= Math.floor((p.z + r) / C); b++) {
      const L = WCOL.map.get(colKey(a, b));   // a square with no walls can still hold round things (chairs, trunks, posts)
      if (L) for (const id of L) {
        const o = id * CS; if (E[o + 5] < py + 0.45 || E[o + 4] > py + 1.7) continue;
        const ax = E[o], az = E[o + 1], dx = E[o + 2] - ax, dz = E[o + 3] - az, l2 = dx * dx + dz * dz || 1e-6;
        const t = clamp(((p.x - ax) * dx + (p.z - az) * dz) / l2, 0, 1), qx = ax + dx * t, qz = az + dz * t;
        let nx = p.x - qx, nz = p.z - qz; const d = Math.hypot(nx, nz);
        if (d >= r) continue;
        if (d < 1e-5) { const l = Math.sqrt(l2); nx = -dz / l; nz = dx / l; } else { nx /= d; nz /= d; }
        p.x += nx * (r - d + 1e-3); p.z += nz * (r - d + 1e-3); moved = hit = true;
      }
      const TL = WCOL.tmap && WCOL.tmap.get(colKey(a, b)); if (!TL) continue;
      const T = WCOL.T;
      for (const id of TL) {
        const o = id * 4; if (T[o + 3] < py + 0.45) continue;
        let nx = p.x - T[o], nz = p.z - T[o + 1]; const d = Math.hypot(nx, nz), rr = r + T[o + 2];
        if (d >= rr) continue;
        if (d < 1e-5) { nx = 1; nz = 0; } else { nx /= d; nz /= d; }
        p.x += nx * (rr - d + 1e-3); p.z += nz * (rr - d + 1e-3); moved = hit = true;
      }
    }
    if (!moved) break;
  }
  return hit;
}
function insideBuilding(x, z) {   // ray-crossing parity over the loaded outlines
  const E = WCOL.E, C = WCOL.cell, seen = new Set(); let n = 0; const b = Math.floor(z / C);
  for (let a = Math.floor(x / C); a <= Math.floor((x + WCOL.R) / C); a++) {
    const L = WCOL.map.get(colKey(a, b)); if (!L) continue;
    for (const id of L) {
      if (seen.has(id)) continue; seen.add(id);
      const o = id * CS, ax = E[o], az = E[o + 1], bx = E[o + 2], bz = E[o + 3];
      if (E[o + 6] === 0 && E[o + 5] > 1.5 && (az > z) !== (bz > z) && x < ax + (z - az) * (bx - ax) / (bz - az)) n++;
    }
  }
  return n % 2 === 1;
}
const cameraWalls = new Set();
function camClip(tx, ty, tz, ox, oy, oz, d) {   // pull the camera in front of any building between it and the player
  const E = WCOL.E, C = WCOL.cell, ex = tx + ox * d, ez = tz + oz * d, seen = cameraWalls; seen.clear(); let best = d;
  const horizontal = Math.hypot(ox,oz) || 1;
  const radius = Math.min(.31, .09 + pcam.near * pcam.aspect * .52);
  const rightX = oz/horizontal*radius, rightZ = -ox/horizontal*radius;
  const steps = Math.ceil(d / (C * 0.5)) + 1;
  for (let s = 0; s <= steps; s++) {
    const px = tx + (ex - tx) * s / steps, pz = tz + (ez - tz) * s / steps;
    for (let a = Math.floor(px / C) - 1; a <= Math.floor(px / C) + 1; a++) for (let b = Math.floor(pz / C) - 1; b <= Math.floor(pz / C) + 1; b++) {
      const L = WCOL.map.get(colKey(a, b)); if (!L) continue;
      for (const id of L) {
        if (seen.has(id)) continue; seen.add(id);
        if (E[id * CS + 6] >= 4) continue;   // station glass and busway railings: you see through them
        const o = id * CS, ax = E[o], az = E[o + 1], bx = E[o + 2] - ax, bz = E[o + 3] - az, rx = ex - tx, rz = ez - tz;
        const den = rx * bz - rz * bx; if (Math.abs(den) < 1e-9) continue;
        // Sweep the width of the near plane past corners as well as its centre.
        for (let side = -1; side <= 1; side++) {
          const dx = ax-tx-side*rightX, dz = az-tz-side*rightZ;
          const t = (dx*bz-dz*bx)/den, u = (dx*rz-dz*rx)/den;
          if (t <= 0 || t >= 1 || u < 0 || u > 1) continue;
          const y = ty+oy*d*t;
          if (y < E[o+5] && y > E[o+4]) best = Math.min(best, Math.max(.52,d*t-.28));
        }
      }
    }
  }
  return best;
}
function findSpawn(x, z) {   // a footpath next to the nearest road, outside buildings and water
  colBuild(x, z);
  const i = nearestRoad(x, z), R = ROADS, cands = [];
  if (i >= 0) {
    const p0 = R.start[i], c = R.lens[i]; let bd = 1e18, bx = x, bz = z, nx = 0, nz = 1;
    for (let j = 0; j < c - 1; j++) {
      const ax = R.xy[(p0 + j) * 2] * 0.5, az = R.xy[(p0 + j) * 2 + 1] * 0.5, dx = R.xy[(p0 + j + 1) * 2] * 0.5 - ax, dz = R.xy[(p0 + j + 1) * 2 + 1] * 0.5 - az, l2 = dx * dx + dz * dz || 1;
      const t = clamp(((x - ax) * dx + (z - az) * dz) / l2, 0, 1), qx = ax + dx * t, qz = az + dz * t, d = (qx - x) ** 2 + (qz - z) ** 2;
      if (d < bd) { bd = d; bx = qx; bz = qz; const l = Math.sqrt(l2); nx = -dz / l; nz = dx / l; }
    }
    const off = R.hw[i] / 10 + Math.max(0.9, R.sw[i] / 20), sd = ((x - bx) * nx + (z - bz) * nz) >= 0 ? 1 : -1;
    cands.push([bx + nx * off * sd, bz + nz * off * sd], [bx - nx * off * sd, bz - nz * off * sd], [bx, bz]);
  }
  cands.push([x, z]);
  for (const [cx, cz] of cands) { if (!insideBuilding(cx, cz) && !waterAt(cx, cz)) { const p = { x: cx, z: cz }; colPush(p, 0.4); return [p.x, p.z]; } }
  return cands[0];
}

// ---- metro and BRTS rides
function metroStations() { const m = new Map(); if (TR) for (const s of TR.metro.stations) m.set(s.id, s); return m; }
function metroNext(sid) {
  const TT = TRAINS; if (!TT) return null; let best = null;
  for (const sv of TT.svc) {
    const e = sv.r.st && sv.r.st.find((q) => q[1] === sid); if (!e) continue;
    for (let k = 0; k < sv.N; k++) {
      const tau = wmod(TT.clock + sv.ph + k * sv.H, sv.Tc);
      sv.segs.forEach((g, gi) => {
        if (g.run || Math.abs(g.s0 - e[0]) > 1) return;
        let w = wmod(g.t0 - tau, sv.Tc); if (tau >= g.t0 && tau < g.t0 + g.d - 5) w = 0;
        if (!best || w < best.w) best = { sv, k, w, gi };
      });
    }
  }
  return best;
}
function trainPose(sv, k) {
  const TT = TRAINS, G = sv.segs, tau = wmod(TT.clock + sv.ph + k * sv.H, sv.Tc);
  let lo = 0, hi = G.length - 1; while (lo < hi) { const q = (lo + hi + 1) >> 1; if (G[q].t0 <= tau) lo = q; else hi = q - 1; }
  const sg = G[lo], sc = sg.run ? sg.s0 + sg.sg * runPos(tau - sg.t0, sg.D, sg.V, sg.a) : sg.s0;
  const a = routeAt(sv.r, sc + 6, { ..._ta }), b = routeAt(sv.r, sc - 6, { ..._tb }), va = trackOff(sg, sc + 6), vb = trackOff(sg, sc - 6);
  const ax = a.x + a.nx * va, az = a.z + a.nz * va, bx = b.x + b.nx * vb, bz = b.z + b.nz * vb;
  let hx = ax - bx, hz = az - bz; const hl = Math.hypot(hx, hz) || 1; hx /= hl; hz /= hl;
  const st = !sg.run && sv.r.st.find((q) => Math.abs(q[0] - sg.s0) < 1);
  return { x: (ax + bx) / 2, y: (a.y + b.y) / 2, z: (az + bz) / 2, hx, hz, ug: a.ug || b.ug, sid: st ? st[1] : null, left: sg.t0 + sg.d - tau, gi: lo };
}
function nextMetroStop(sv, gi) {
  const G = sv.segs;
  for (let q = 1; q < G.length; q++) { const g = G[(gi + q) % G.length]; if (g.run) continue; const st = sv.r.st.find((e) => Math.abs(e[0] - g.s0) < 1); if (st) return st[1]; }
  return null;
}
function busNext(si) {
  const BS = BUSES; if (!BS) return null; const T0 = wmod(BS.clock, 86400); let best = null;
  for (const tr of BS.trips) {
    const T = T0 - (tr.dl || 0);
    for (let k = 0; k < tr.bay.length; k++) {
      if (tr.bay[k] < 0 || (tr.bay[k] >> 2) !== si) continue;
      let w = tr.A[k] - T; if (T >= tr.A[k] && T < tr.D[k] - 4) w = 0;
      if (w >= 0 && (!best || w < best.w)) best = { tr, k, w };
    }
  }
  return best;
}
function busPose(tr) {
  const BS = BUSES, T = wmod(BS.clock, 86400) - (tr.dl || 0), A = tr.A, Dp = tr.D, n = A.length;
  if (T < A[0] || T > Dp[n - 1]) return null;
  let k = 0; while (k < n - 1 && T >= A[k + 1]) k++;
  const kl = Math.min(k, n - 2), Lk = BS.legs[tr.lg[kl] < 0 ? -tr.lg[kl] - 1 : tr.lg[kl]]; if (!Lk) return null;
  const docked = T <= Dp[k]; let sv;
  if (docked) sv = k === n - 1 ? Lk.L + Math.min(0, tr.off[k]) : tr.off[k];
  else {
    const u = clamp((T - Dp[k]) / Math.max(1, A[k + 1] - Dp[k]), 0, 1), f = 0.2;
    const e = u < f ? u * u / (2 * f * (1 - f)) : u > 1 - f ? 1 - (1 - u) ** 2 / (2 * f * (1 - f)) : (u - f / 2) / (1 - f);
    const s0 = tr.off[k], s1 = Lk.L + (k + 1 === n - 1 ? Math.min(0, tr.off[k + 1]) : tr.off[k + 1]); sv = s0 + (s1 - s0) * e;
  }
  const [fx, fy, fz] = busPos(tr, kl, sv + 3.6), [bx, by, bz] = busPos(tr, kl, sv - 3.6);
  let hx = fx - bx, hz = fz - bz; const hl = Math.hypot(hx, hz) || 1; hx /= hl; hz /= hl;
  return { x: (fx + bx) / 2, y: (fy + by) / 2, z: (fz + bz) / 2, hx, hz, docked, k, si: docked && tr.bay[k] >= 0 ? tr.bay[k] >> 2 : -1, last: k === n - 1, left: Dp[k] - T };
}
function nearStation(x, z) {
  if (!TR || ZONE) return null;   // a bus or train would carry you out of the playable zone
  for (const s of TR.metro.stations) {
    if (s.ug) { for (const [ex, ez] of s.ent || []) if (Math.hypot(x - ex, z - ez) < 14) return { kind: 'metro', s }; continue; }
    const rx = x - s.x, rz = z - s.z, a = rx * s.ux + rz * s.uz, b = -rx * s.uz + rz * s.ux;
    if (Math.abs(a) < (s.L || 140) / 2 + 6 && Math.abs(b) < (s.W || 22) / 2 + 10) return { kind: 'metro', s };
  }
  const B = TR.brts.stations;
  for (let i = 0; i < B.length; i++) {
    const s = B[i], rx = x - s.x, rz = z - s.z, a = rx * s.ux + rz * s.uz, b = -rx * s.uz + rz * s.ux;
    if (Math.abs(a) < 36 && Math.abs(b) < 9) return { kind: 'bus', s, i };
  }
  return null;
}

// ---- account: Clerk when a publishable key is set in index.html, otherwise a guest profile in this browser
const ACC = { clerk: null, user: null, pf: null, saveAt: 0, dirty: false };
const PF_KEY = 'gta-amd-profile';
function localProfile() { try { return JSON.parse(localStorage.getItem(PF_KEY) || 'null'); } catch (_) { return null; } }
function currentProfile() {
  const u = ACC.user, fromUser = u && u.unsafeMetadata && u.unsafeMetadata.gta;
  const pf = { ...AV_DEFAULT, ...(localProfile() || {}), ...(fromUser || {}) };
  if (!pf.name && u) pf.name = u.firstName || u.username || '';
  return pf;
}
function saveProfile(now) {
  try { localStorage.setItem(PF_KEY, JSON.stringify(ACC.pf)); } catch (_) {}
  ACC.dirty = true;
  if (ACC.user && (now || performance.now() - ACC.saveAt > 20000)) {
    ACC.saveAt = performance.now(); ACC.dirty = false;
    ACC.user.update({ unsafeMetadata: { ...(ACC.user.unsafeMetadata || {}), gta: ACC.pf } }).catch((e) => console.warn('profile save failed', e));
  }
}
async function initAccount() {
  const key = (document.querySelector('meta[name="clerk-key"]') || {}).content || '';
  if (!key) return;
  try {
    const fapi = atob(key.split('_')[2]).replace(/\$$/, '');
    // Clerk's current script-tag setup: the SDK (clerk-js 6) and its UI bundle (@clerk/ui 1, the sign-in and account
    // screens) both from our Frontend API; Clerk turns away sign-in from older SDKs ("outdated version of Clerk")
    const load = (src, attrs = {}) => new Promise((res, rej) => {
      const s = document.createElement('script'); s.async = true; s.crossOrigin = 'anonymous';
      for (const [k, v] of Object.entries(attrs)) s.setAttribute(k, v);
      s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s);
    });
    await Promise.all([load(`https://${fapi}/npm/@clerk/ui@1/dist/ui.browser.js`), load(`https://${fapi}/npm/@clerk/clerk-js@6/dist/clerk.browser.js`, { 'data-clerk-publishable-key': key })]);
    await window.Clerk.load({ ui: { ClerkUI: window.__internal_ClerkUICtor } }); ACC.clerk = window.Clerk; ACC.user = ACC.clerk.user || null;
    ACC.clerk.addListener(({ user }) => { const was = ACC.user; ACC.user = user || null; if (!!was !== !!ACC.user || (was && user && was.id !== user.id)) { ACC.pf = currentProfile(); if (WALK.on) rebuildAvatar(); } walkUI(); });
    walkUI();
  } catch (e) { console.warn('sign-in unavailable', e); }
}

// ---- the walk state
function rebuildAvatar() {
  const W = WALK;
  if (W.av) { if (W.av.mixer) chDispose(W.av); else W.holder.remove(W.av.root); }
  const lm = AV_LOOK[avLook(ACC.pf)][0];
  W.av = CHAR.state === 2 ? makeChar({ ...ACC.pf, wear: avWear(ACC.pf), model: CHAR.info[lm] ? lm : CH_PLAYER }) : buildAvatar(ACC.pf);   // the box person stands in while the models load
  W.av.root.traverse((o) => { o.renderOrder = 12; });
  W.holder.add(W.av.root);
  if (W.rideMesh) { W.holder.remove(W.rideMesh); if (W.rideMesh.userData.own) W.rideMesh.geometry.dispose(); W.rideMesh = null; }
  if (W.mode !== 'walk') {
    W.rideMesh = buildRide(W.mode, ACC.pf, W.rideCol); W.holder.add(W.rideMesh);
    const sp3 = RIDE_SPEC[W.mode], own = W.rideMesh.userData.own || W.mode === 'cycle';
    const s = W.av.mixer ? (own || !sp3.seat3old ? sp3.seat3 : sp3.seat3old) : sp3.seat;
    // a body with no sitting clip (the Mixamo people) stands on the ride with its hip joints put on the seat (RIDE_POSE.hip:
    // a hand's width above the cushion); legs, body and arms are then placed on the ride every frame (ridePose)
    const I = W.av.mixer && CHAR.info[W.av.model], noSit = I && !I.clips.Sitting, RP = RIDE_POSE[W.mode];
    if (noSit && RP && RP.hip) W.av.root.position.set(RP.hip[0] - I.cz * I.S, RP.hip[1] - I.hipY * I.S, 0);
    else { const fix = noSit ? [-0.12, 0.394 - I.hipY * I.S, 0] : [0, 0, 0]; W.av.root.position.set(s[0] + fix[0], s[1] + fix[1], s[2] + fix[2]); }
    if (W.av.mixer) chPlay(W.av, noSit ? 'Idle' : 'Sitting', 0);
  }
}
function enterWalk(x, z) {
  const W = WALK; if (W.on || !ready) return;
  ACC.pf = currentProfile();
  const [sx, sz] = findSpawn(x ?? view.tx, z ?? view.tz);
  Object.assign(W.P, { x: sx, z: sz, y: groundAt(sx, sz, 0), vy: 0, v: 0, ph: 0, th: -view.az - Math.PI / 2 });
  W.on = true; W.mode = 'walk'; W.ride = null; W.prevAz = view.az; W.prevMpp = view.mpp; W.sunAz = view.az;
  W.yaw = view.az; W.pitch = 0.3; W.dist = 4.6; W.dcur = 4.6;
  if (!W.holder) { W.holder = new THREE.Group(); scene.add(W.holder); }
  W.holder.visible = true; rebuildAvatar();
  if (CHAR.state < 2) loadChars().then(() => { if (WALK.on && CHAR.state === 2) rebuildAvatar(); });
  W.area = null; W.walkT = false;
  scene.fog.near = WALK_FOG[0]; scene.fog.far = WALK_FOG[1];
  view.mpp = 0.06; fly = null; rot = null;
  document.body.classList.add('walking'); bigmap.classList.remove('show');
  walkUI();
  if (!CFG.start && !localProfile() && !(ACC.user && ACC.user.unsafeMetadata && ACC.user.unsafeMetadata.gta)) openAvatar();
  dirty = true; lastInteract = performance.now();
}
function exitWalk() {
  const W = WALK; if (!W.on || CFG.start) return;   // on foot only: there is no map to go back to
  if (document.pointerLockElement) document.exitPointerLock();
  mkLeave(); icRelease(); if (JOB.cur) jobClear();
  ACC.pf.last = [Math.round(W.P.x), Math.round(W.P.z)]; saveProfile(true);
  W.on = false; W.ride = null; W.holder.visible = false; closeAvatar(); bigmap.classList.remove('show'); pedPoolRelease(); $('wkPop').classList.remove('show'); stepDress();
  scene.fog.near = 1e7; scene.fog.far = 2e7;
  view.tx = W.P.x; view.tz = W.P.z; view.az = W.prevAz; view.mpp = 0.3;
  document.body.classList.remove('walking'); dirty = true; updateSunDir();
}
function walkFocus() { const W = WALK; return W.ride && W.ride.pose ? W.ride.pose : W.P; }
function walkBox(r) { const f = walkFocus(); return { x0: f.x - r, x1: f.x + r, z0: f.z - r, z1: f.z + r }; }
function walkQuad(r) { const f = walkFocus(); return [[f.x - r, f.z - r], [f.x + r, f.z - r], [f.x + r, f.z + r], [f.x - r, f.z + r]]; }
function cycleRide() {
  const W = WALK; if (W.ride) return;
  if (eatHold()) { eatBlock(); return; }
  const order = ['walk', 'cycle', 'scooter', 'auto'], next = order[(order.indexOf(W.mode) + 1) % order.length], P = W.P;
  if (next === 'walk') {   // step off beside the vehicle
    const vx = -Math.sin(P.th), vz = Math.cos(P.th); P.x += vx * 1.3; P.z += vz * 1.3;
  }
  W.mode = next; W.rideCol = null; P.v = 0; P.y = 0; P.vy = 0; rebuildAvatar(); colPush(P, RIDE_SPEC[next].r); walkUI();
  if (next !== 'walk') hudPop(VEH_NAME[next], 'veh');
}
// ---- GTA-style: F gets into the auto or scooter next to you (out of traffic, or one you left parked), F gets out
const VEH_NAME = { auto: 'Auto Rickshaw', scooter: 'Scooter', cycle: 'Cycle' };
function nearVehicle() {
  if (CFG.ride === false) return null;
  const W = WALK, P = W.P; let best = null, bd = 2.6;
  if (TRAF && TRAF.shown) for (const c of TRAF.cars) {
    if (c.dead || (c.t !== 3 && c.t !== 4) || Math.abs(c.x - P.x) > 6 || Math.abs(c.z - P.z) > 6) continue;
    const d = Math.hypot(c.x - P.x, c.z - P.z) - c.len * 0.35; if (d < bd) { bd = d; best = { c }; }
  }
  for (const pk of W.parked) { const d = Math.hypot(pk.x - P.x, pk.z - P.z) - pk.len * 0.35; if (d < bd) { bd = d; best = { pk }; } }
  return best;
}
function enterVehicle() {
  const W = WALK, P = W.P; if (W.ride || W.panel) return;
  if (W.mode !== 'walk') { exitVehicle(); return; }
  if (eatBusy()) { if (nearVehicle()) eatBlock(); return; }
  const n = nearVehicle(); if (!n) return; if (W.seat) eatHold();
  let kind, x, z, y, th, col;
  if (n.c) { const c = n.c; kind = c.t === 3 ? 'auto' : 'scooter'; x = c.x; z = c.z; y = Math.max(0, c.y - 0.06); th = Math.atan2(c.rz, c.rx); col = c.t === 3 ? null : c.col.clone(); dropCar(c); }
  else { const pk = n.pk; kind = pk.kind; x = pk.x; z = pk.z; y = pk.y || 0; th = pk.th; col = pk.col; pk.mesh.removeFromParent(); pk.mesh.geometry.dispose(); W.parked.splice(W.parked.indexOf(pk), 1); }
  Object.assign(P, { x, z, y, th, v: 0, vy: 0 }); W.mode = kind; W.rideCol = col;
  rebuildAvatar(); walkUI(); hudPop(VEH_NAME[kind], 'veh');
}
function exitVehicle() {
  const W = WALK, P = W.P; if (W.mode === 'walk' || W.ride) return;
  if (Math.abs(P.v) > 3) { toast('Slow down to get off'); return; }
  const sp = RIDE_SPEC[W.mode], m = W.rideMesh;
  if (m) {   // it stays where you left it
    W.holder.remove(m); m.position.set(P.x, P.y, P.z); m.rotation.set(0, -P.th, 0); scene.add(m);
    W.parked.push({ kind: W.mode, x: P.x, z: P.z, y: P.y, th: P.th, col: W.rideCol, mesh: m, len: sp.len, w: sp.w });
    if (W.parked.length > 6) { const o = W.parked.shift(); o.mesh.removeFromParent(); o.mesh.geometry.dispose(); }
    W.rideMesh = null;
  }
  const vx = -Math.sin(P.th), vz = Math.cos(P.th), off = sp.w / 2 + 0.55; P.x += vx * off; P.z += vz * off;
  W.mode = 'walk'; W.rideCol = null; P.v = 0; rebuildAvatar(); colPush(P, RIDE_SPEC.walk.r); walkUI();
}
function act() {   // E: buy / sit / stand at Manek Chowk; board, get off, or cancel waiting
  const W = WALK, R = W.ride;
  if (!R && jobAct()) return;
  if (!R && mkAct()) return;
  if (!R && eatBusy()) return;
  if (!R) {
    if (W.mode !== 'walk') { toast('Get off first (F) to take the metro or a bus'); return; }
    const ns = nearStation(W.P.x, W.P.z); if (!ns) return;
    if (ns.kind === 'metro') { const nx = metroNext(ns.s.id); if (!nx) { toast('No trains stop here in the simulation'); return; } W.ride = { kind: 'metro', st: ns.s, nx, phase: 'wait' }; }
    else { const nx = busNext(ns.i); if (!nx) { toast('No more buses from here today — try another time of day'); return; } W.ride = { kind: 'bus', st: ns.s, si: ns.i, nx, phase: 'wait' }; }
    walkUI(); return;
  }
  if (R.phase === 'wait') { W.ride = null; walkUI(); return; }
  const p = R.pose; if (!p) return;
  if (R.kind === 'metro' && p.sid && p.left > 2) {
    const s = metroStations().get(p.sid); let x, z;
    if (s.ug && s.ent && s.ent.length) [x, z] = s.ent[0]; else { x = s.x - s.uz * ((s.W || 22) / 2 + 6); z = s.z + s.ux * ((s.W || 22) / 2 + 6); }
    landAt(x, z, `Got off at ${s.n}`);
  } else if (R.kind === 'bus' && p.docked && p.si >= 0) {
    const s = TR.brts.stations[p.si]; landAt(s.x + s.ux * 30, s.z + s.uz * 30, `Got off at ${s.n}`);
  } else toast('Wait for the next stop');
}
function landAt(x, z, msg) {
  const W = WALK, [sx, sz] = findSpawn(x, z); W.ride = null; W.P.x = sx; W.P.z = sz; W.P.y = groundAt(sx, sz, 0); W.P.v = 0; W.P.vy = 0;
  W.holder.visible = true; W.dist = 4.6; walkUI(); if (msg) toast(msg);
}
function skipWait() {
  const R = WALK.ride; if (!R || R.phase !== 'wait' || R.nx.w < 6) return;
  if (R.kind === 'metro') TRAINS.clock += R.nx.w - 4; else BUSES.clock += R.nx.w - 4;
}
let toastT = 0;
function toast(t) { const e = $('wkToast'); if (!e) return; e.textContent = t; e.classList.add('show'); toastT = 3.2; }
const fmtWait = (w) => { w = Math.max(0, Math.round(w)); return w >= 60 ? `${Math.floor(w / 60)}:${String(w % 60).padStart(2, '0')}` : `${w}s`; };

// ---------------------------------------------------------------- street dress (on foot, near you only)
// Nearby street-facing walls receive dimensioned, instanced Blender kits. The unchanged
// survey mesh remains the medium-distance representation and the collision surface.
const DRESS = { C: 60, R: [75,105,165,210][graphics.buildings], cells: new Map(), tex: null, signMat: null, ready: false, idx: new WeakMap(), frontage: null };
const SHOPS = [
  ['કરિયાણા સ્ટોર', 'KIRANA STORE'], ['જય અંબે ટી સ્ટોલ', 'JAY AMBE TEA STALL'], ['શ્રીજી ફરસાણ', 'SHREEJI FARSAN'], ['મોબાઇલ પોઇન્ટ', 'MOBILE POINT'],
  ['ગણેશ હાર્ડવેર', 'GANESH HARDWARE'], ['પટેલ ડેરી', 'PATEL DAIRY'], ['રાધે ટેલર્સ', 'RADHE TAILORS'], ['સાઈ મેડિકલ સ્ટોર', 'SAI MEDICAL STORE'],
  ['ચામુંડા પાન પાર્લર', 'CHAMUNDA PAN PARLOUR'], ['મહાદેવ સ્વીટ્સ', 'MAHADEV SWEETS'], ['ભાવના સાડી સેન્ટર', 'BHAVNA SAREE CENTRE'], ['જલારામ ખમણ હાઉસ', 'JALARAM KHAMAN HOUSE'],
  ['કૃષ્ણા ઝેરોક્ષ', 'KRISHNA XEROX'], ['સરદાર ઇલેક્ટ્રિક', 'SARDAR ELECTRIC'],
];
const SIGN_BG = [['#803d36','#fff1da'], ['#d4b666','#352f26'], ['#365367','#f7eedb'], ['#365d50','#faf1d8'], ['#ab633e','#fff2d9'], ['#e0d4b7','#83483d'], ['#5d495b','#f2d697']];
function dressAtlas() {   // 1024 x 1024: 14 signboards (512 x 112), then a lit shop interior and a rolling shutter (512 x 240)
  const cv = document.createElement('canvas'); cv.width = cv.height = 1024; const c = cv.getContext('2d');
  SHOPS.forEach(([gu, en], i) => {
    const x = (i % 2) * 512, y = Math.floor(i / 2) * 112, [bg, fg] = SIGN_BG[i % SIGN_BG.length];
    c.fillStyle = bg; c.fillRect(x, y, 512, 112);
    c.strokeStyle = 'rgba(0,0,0,.35)'; c.lineWidth = 6; c.strokeRect(x + 3, y + 3, 506, 106);
    c.fillStyle = fg; c.textAlign = 'center'; c.textBaseline = 'middle';
    let fs = 56; do { c.font = `700 ${fs}px "Noto Sans Gujarati", "Gujarati Sangam MN", Shruti, sans-serif`; fs -= 2; } while (c.measureText(gu).width > 470 && fs > 30);
    c.fillText(gu, x + 256, y + 46);
    c.font = '700 19px "Barlow Condensed", Arial, sans-serif'; c.fillText(en.split('').join(String.fromCharCode(8202)), x + 256, y + 92, 480);
  });
  paintShopPanels(c);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = textureFiltering; t.needsUpdate = true;
  return t;
}
// One off-street two-wheeler bay behind the western CG Road footway.
const CG_PARKING = {
  x:-1608.93, z:415.73, meshes:null,
  slots:[
    [-1609.89,418.21,.23,'#7d3933'],[-1609.24,416.56,.29,'#c2c6b7'],
    [-1608.57,414.91,.25,'#466571'],[-1607.91,413.26,.19,'#545057'],
  ],
};
function inCgParkingBay(x,z,pad=0) {
  return Math.abs(x-CG_PARKING.x)<2.3+pad && Math.abs(z-CG_PARKING.z)<3.9+pad;
}
function cgParkingStep(focus) {
  const bay=CG_PARKING;
  const near=WALK.on && Math.abs(focus.x-bay.x)<125 && Math.abs(focus.z-bay.z)<125;
  if(bay.meshes) { for(const m of bay.meshes) m.visible=near; return; }
  if(!near || !VEHM?.Scooter || !VEHM.ScooterWheel || !WCOL.tmap) return;
  const chunk=STR.grid.get(colKey(-2,-1));
  if(STREAM && (!chunk?.sd || !chunk.tcol)) return;
  if(Math.hypot(WCOL.cx-bay.x,WCOL.cz-bay.z)>WCOL.R-8) return;
  const models=[], wheelPoses=[], outlines=new Geo(true), boxes=[];
  const pose=new THREE.Object3D(), wheel=new THREE.Matrix4(), tint=[];
  for(const [x,z,yaw,paint] of bay.slots) {
    const ux=Math.cos(yaw),uz=Math.sin(yaw), road=nearestRoad(x,z);
    if(road<0 || !/chimanlal|girdharlal/i.test(roadNameOf(road)||'') ||
       roadClearance(x,z)<ROADS.sw[road]*.1+1.8 || nearProp(x,z,1.15) || underDeck(x,z,2)) continue;
    const blocked=[-1,0,1].some(a=>[-.46,.46].some(b=>insideBuilding(x+a*ux-b*uz,z+a*uz+b*ux)));
    if(blocked) continue;
    pose.position.set(x,.044,z); pose.rotation.set(0,-yaw,0); pose.rotateX(.06); pose.updateMatrix();
    models.push(pose.matrix.clone()); tint.push(new THREE.Color(paint));
    for(const [ax] of RIDE_WHEELS.scooter.at) wheelPoses.push(wheel.copy(pose.matrix).multiply(new THREE.Matrix4().makeTranslation(ax,.25,0)).clone());
    boxes.push([x,z,ux,uz,.91,.35,1.18]);
    const P=(a,b)=>[x+a*ux-b*uz,.055,z+a*uz+b*ux], stripe=C255(177,172,145);
    for(const edge of [-.60,.60]) lq(outlines,P(-1.04,edge),P(1.04,edge),P(1.04,edge+.038),P(-1.04,edge+.038),[0,1,0],[0,0,0,0],stripe);
  }
  bay.meshes=[]; if(!models.length) return;
  const instance=(geometry,matrices,colours)=>{
    const mesh=new THREE.InstancedMesh(geometry,VEHMAT,matrices.length);
    matrices.forEach((m,i)=>{ mesh.setMatrixAt(i,m); if(colours) mesh.setColorAt(i,colours[i]); });
    mesh.name=colours?'CG Road parked scooters':'CG Road parked wheels';
    mesh.castShadow=mesh.receiveShadow=true; mesh.renderOrder=11; mesh.computeBoundingSphere();
    group.near.add(mesh); bay.meshes.push(mesh);
  };
  // Instance paint multiplies vertex color. Neutralize the authored red only on
  // the paint mask, and share the original positions, normals and PBR channels.
  const body=new THREE.BufferGeometry(), original=VEHM.Scooter;
  for(const [name,attr] of Object.entries(original.attributes)) body.setAttribute(name,attr);
  body.setIndex(original.index);
  const pigment=original.attributes.color.clone();
  for(let j=0;j<pigment.count;j++) if(original.attributes.aR.getY(j)>.5) pigment.setXYZ(j,1,1,1);
  body.setAttribute('color',pigment);
  instance(body,models,tint); instance(VEHM.ScooterWheel,wheelPoses);
  const markings=outlines.mesh(LMK); markings.name='CG Road scooter bay lines'; markings.castShadow=false;
  group.near.add(markings); bay.meshes.push(markings);
  PROP_COL.box.push(...boxes); WCOL.stale=true;
}
function dressInit() {
  if (DRESS.ready) return true;
  if (DRESS.loading) return false;
  DRESS.loading = true;
  const go = () => {
    DRESS.tex = dressAtlas();
    DRESS.signMat = new THREE.MeshStandardMaterial({ map: DRESS.tex, roughness: .66, emissive: 0xffffff, emissiveMap: DRESS.tex, emissiveIntensity: .055 });
    DRESS.ready = true;
  };
  const font = document.fonts?.load ? Promise.race([document.fonts.load('700 40px "Noto Sans Gujarati"', 'કર'), new Promise(r => setTimeout(r,2500))]) : Promise.resolve();
  const models = graphics.buildings > 0 ? import('./graphics/frontage-kit.js')
    .then(m => m.loadFrontages(group.near,graphics.buildings,textureFiltering))
    .then(kit => { DRESS.frontage = kit; })
    .catch(e => console.warn('Street frontages use procedural fallback', e)) : Promise.resolve();
  Promise.allSettled([font,models]).then(go);
  return false;
}
function dressSets(ch) {   // the buildings drawn for this chunk right now (cell houses replace their blocks when loaded)
  if (!ch.wS) return [];
  const out = []; if (ch.wS.b) out.push([ch.wS.b, !!ch.wS.c]); if (ch.wS.c) out.push([ch.wS.c, false]);
  return out;
}
function dressIndex(S, ox, oz) {   // buildings by 60 m cell (their first corner), and where each ring starts
  let I = DRESS.idx.get(S); if (I) return I;
  const { n, rc, rl, abs } = S, map = new Map(), pt = new Uint32Array(n + 1), rs = new Uint32Array(n + 1); let rr = 0, pp = 0;
  for (let b = 0; b < n; b++) {
    pt[b] = pp; rs[b] = rr; const k = colKey(Math.floor((ox + abs[pp * 2] * 0.1) / DRESS.C), Math.floor((oz + abs[pp * 2 + 1] * 0.1) / DRESS.C));
    let L = map.get(k); if (!L) map.set(k, (L = [])); L.push(b);
    for (let r = 0; r < rc[b]; r++) pp += rl[rr++];
  }
  pt[n] = pp; rs[n] = rr; I = { map, pt, rs }; DRESS.idx.set(S, I); return I;
}
function roadFacing(x, z, nx, nz, sideWall = false) {
  // Evaluate the actual segment on the outward side. The road-name picker biases
  // against unsigned lanes, which hid most pol and set-back CG Road frontages.
  if (!rIndex) return null;
  const R=ROADS, gx=Math.floor(x/RCELL), gz=Math.floor(z/RCELL);
  let best=Infinity, result=null;
  for(let a=gx-1;a<=gx+1;a++) for(let b=gz-1;b<=gz+1;b++) {
    const segments=rIndex.get(a*100003+b);
    if(!segments) continue;
    for(let k=0;k<segments.length;k+=2) {
      const i=segments[k], j=segments[k+1]*2;
      if(R.br[i] || R.ghost[i]) continue;
      const ax=R.xy[j]*.5, az=R.xy[j+1]*.5, dx=R.xy[j+2]*.5-ax,dz=R.xy[j+3]*.5-az;
      const t=clamp(((x-ax)*dx+(z-az)*dz)/(dx*dx+dz*dz||1),0,1);
      const qx=ax+t*dx-x,qz=az+t*dz-z,d=Math.hypot(qx,qz),front=(qx*nx+qz*nz)/Math.max(d,.01);
      const clearance=d-R.hw[i]*.1;
      if(front < (sideWall ? .16 : .46) || clearance>(sideWall ? 15 : R.cls[i]>=3 ? 40 : 28)) continue;
      const rank=clearance+(1-front)*13;
      if(rank<best) {
        const side = dz*qx-dx*qz > 0 ? 1 : -1;
        best=rank;
        result={clearance,apron:Math.max(0,clearance-R.sw[i]*.1),road:i, roadX:x+qx, roadZ:z+qz, side};
      }
    }
  }
  return result;
}
// A mapped street axis is a known outdoor origin. Test its short sightline to
// the planting or threshold, including solid boundaries of neighbouring lots.
// A parity ray across the edge of the streamed collision area can be incomplete.
function streetAccessOpen(ax, az, x, z) {
  const { map, E, cell } = WCOL;
  for(let i=Math.floor(Math.min(ax,x)/cell);i<=Math.floor(Math.max(ax,x)/cell);i++)
    for(let j=Math.floor(Math.min(az,z)/cell);j<=Math.floor(Math.max(az,z)/cell);j++) {
      const edges=map.get(colKey(i,j));
      if(!edges) continue;
      for(const id of edges) {
        const o=id*CS;
        if(E[o+6]>1 || E[o+5]<1.4) continue;
        if(segSeg2(ax,az,x,z,E[o],E[o+1],E[o+2],E[o+3])<.008) return false;
      }
    }
  return true;
}
// Connect the centre of a qualifying building face to the public footway.
// Test the whole access strip at intervals. Parcel ownership cannot be inferred.
function entranceApproach(G,P,frontage,width,residential,industrial) {
  const length = frontage.apron-.28;
  if (length<5.8 || length>36 || width<5.7 || width>62) return;
  const span = industrial ? Math.min(5.4,width*.56) : residential ? 2.65 : Math.min(4.2,width*.58);
  const mid=width*.5, half=span*.5, sidewalk=ROADS.sw[frontage.road]*.1;
  const steps=Math.ceil(length/2.3);
  for(let k=0;k<=steps;k++) for(const u of [mid-half,mid,mid+half]) {
    const q=P(u,.18+(length-.18)*k/steps,0), x=q[0],z=q[2];
    if(!streetAccessOpen(frontage.roadX,frontage.roadZ,x,z)||waterAt(x,z)||promAt(x,z)||nearPier(x,z,.5)||
        roadClearance(x,z)<sidewalk+.08||nearProp(x,z,.33)||
        reservedGround(x,z)) return;
    const ids=WCOL.tmap?.get(colKey(Math.floor(x/WCOL.cell),Math.floor(z/WCOL.cell)));
    if(ids?.some(i=>Math.hypot(x-WCOL.T[i*4],z-WCOL.T[i*4+1])<WCOL.T[i*4+2]+.35)) return;
  }
  G.approaches=(G.approaches||0)+1;
  const pad=(a,b,start,end,y,colour,kind)=>lq(G,P(a,start,y),P(b,start,y),P(b,end,y),P(a,end,y),[0,1,0],[kind,0,0,0],colour);
  const inset = Math.min(3.5,length*.28), light=C255(172,163,143), joint=C255(113,108,95);
  pad(mid-half,mid+half,0,length,.040,industrial?C255(132,129,122):light,14);
  for(const u of [mid-half,mid+half-.13]) pad(u,u+.13,inset,length,.048,joint,0);
  if(residential) {
    // A pair of shallow concrete wheel ribbons on the outer, permeable approach.
    for(const side of [-1,1]) {
      const u=mid+side*span*.285;
      pad(u-.24,u+.24,inset,length,.053,C255(170,167,154),0);
    }
  } else {
    for(let d=inset;d<length-.3;d+=2.4) pad(mid-half,mid+half,d,d+.027,.051,joint,0);
  }
  // A threshold channel at the head of the driveway.
  pad(mid-half+.09,mid+half-.09,inset-.16,inset,.054,C255(79,82,79),0);
  for(let u=mid-half+.15;u<mid+half-.12;u+=.18) pad(u,u+.045,inset-.15,inset-.01,.06,joint,0);
  return true;
}

// A parking pocket is an interpretation of an apron connected to a real
// facade, using a pedestrian route that remains clear beside the parked bays.
// Its edges are paint, planting and shallow pavers, not invented lot limits.
function composeSetbackCourt(G,P,frontage,width,seed) {
  const R = ROADS, road = frontage.road, depth = frontage.apron;
  if (R.cls[road] > 4 || !pedSideOk(road,frontage.side) || width < 8.4 || depth < 8 || depth > 36) return;
  const sidewalk = R.sw[road] * .1;
  const centre = width * .5, reach = Math.min(depth-1.1, 13.2);
  const edge = Math.min(5.4, width * .47), walk = 1.62;
  const left = centre-edge, right = centre+edge;
  function free(u,d) {
    const [x,,z] = P(u,d,0);
    if (roadClearance(x,z) < sidewalk+.31 || waterAt(x,z) || promAt(x,z) || nearProp(x,z,.52) ||
        reservedGround(x,z) || underDeck(x,z,1.05) || nearPier(x,z,1) ||
        !streetAccessOpen(frontage.roadX,frontage.roadZ,x,z)) return false;
    const ids = WCOL.tmap?.get(colKey(Math.floor(x/WCOL.cell),Math.floor(z/WCOL.cell)));
    return !ids?.some(i=>Math.hypot(x-WCOL.T[i*4],z-WCOL.T[i*4+1])<WCOL.T[i*4+2]+.53);
  }
  for (const d of [.7, reach*.41, reach*.73, reach]) {
    for (const u of [left,centre,right]) if (!free(u,d)) return;
  }
  G.courts = (G.courts || 0) + 1;
  const [x,,z] = P(centre,reach*.56,0);
  (G.courtSites ??= []).push({x,z,roadX:frontage.roadX,roadZ:frontage.roadZ,width:right-left,depth:reach});
  const pad = (a,b,near,far,y,colour,tile=14) =>
    lq(G,P(a,near,y),P(b,near,y),P(b,far,y),P(a,far,y),[0,1,0],[tile,0,0,0],colour);
  // The driveway stays central. Contrasting drainage setts and staggered
  // joints make the edge of the masonry apron readable above the pavement.
  const field = C255(151+seed*19,144+seed*17,129+seed*14),
    inset = C255(125,120,108), paint = C255(202,194,168);
  pad(left,right,.38,reach,.061,field);
  for (const u of [left+.085,right-.220]) pad(u,u+.132,.4,reach-.017,.067,inset,0);
  for (let d=2.3;d<reach-.1;d+=2.18) pad(left,right,d,d+.024,.064,inset,0);
  const parkingSide=seed>.49 ? left : right;
  const stall0=seed>.49 ? parkingSide+.23 : parkingSide-2.64;
  const stall1=stall0+2.41;
  for (const u of [stall0,stall1-.037]) pad(u,u+.037,.89,Math.min(reach*.65,5.8),.072,paint,0);
  pad(stall0,stall1,.89,.926,.073,paint,0);
  const walkX=seed>.49 ? right-walk-.22 : left+.22;
  pad(walkX,walkX+walk,.39,reach-.48,.066,C255(178,167,147));
}

function forgetDressForChunk(ch) {
  const touches = (c) => Math.abs((c.cx + .5)*DRESS.C-ch.ox) < 610 && Math.abs((c.cz + .5)*DRESS.C-ch.oz) < 610;
  if (DRESS.job && touches(DRESS.job)) DRESS.job = null;
  for (const [key, cell] of DRESS.cells) if (touches(cell)) {
    for (const m of cell.m) { group.near.remove(m); m.geometry.dispose(); }
    DRESS.frontage?.remove(key); DRESS.cells.delete(key);
  }
}
// Furniture is placed in the furnishing strip outside the full mapped footway.
// Wires follow short straight runs of the same road with clearance at the supports and midpoint.
// An interrupted planting verge belongs to the street. Each bed is accepted
// independently of cadastral assumptions. Gaps leave crossing and entry space.
function streetVerge(G,i,chain,side,cellX,cellZ,clear) {
  const R=ROADS,mid=roadAt(i,chain,1,0,{}),edge=(R.hw[i]+R.sw[i])*.1;
  const width=1.15+hash1(i*13+chain)*.7, off=side*(edge+width+.58);
  const site=roadAt(i,chain,1,off,{}), {x,z}=site;
  if(x<cellX||x>=cellX+DRESS.C||z<cellZ||z>=cellZ+DRESS.C) return;
  const half=3.5+hash1(i+chain*1.78)*3.1;
  const point=(a,b,y)=>[x+mid.hx*a-mid.hz*b,y,z+mid.hz*a+mid.hx*b];
  for(const a of [-half,0,half]) for (const b of [-width,width]) {
    const [px,,pz]=point(a,b,0);
    if(roadClearance(px,pz)<R.sw[i]*.1+.20 || !clear({x:px,z:pz},true) || !streetAccessOpen(mid.x,mid.z,px,pz) ||
       reservedGround(px,pz)) return;
  }
  G.verges=(G.verges||0)+1;
  const ring=[[-half+.65,-width],[half-.7,-width],[half,-width+.55],[half,width-.52],
    [half-.7,width],[-half+.65,width],[-half,width-.55],[-half,-width+.52]];
  const dark=C255(124,111,85),edging=C255(163,147,122),seam=C255(134,120,98);
  for(let j=0;j<ring.length;j++) {
    const [a,b]=ring[j],[c,d]=ring[(j+1)%ring.length];
    lq(G,point(a,b,.066),point(c,d,.066),point(c*.965,d*.89,.074),point(a*.965,b*.89,.074),[0,1,0],[0,0,0,0],j%3?edging:seam);
    lq(G,point(a*.965,b*.89,.046),point(c*.965,d*.89,.046),point(0,0,.046),point(0,0,.046),[0,1,0],[0,0,0,0],dark);
  }
  // Drought-tolerant strap-leaved plants grow in drifts, with soil between them.
  for(let n=0;n<Math.floor(half*2.8);n++) {
    const seed=chain*1.13+i*49+n*17, a=(hash1(seed)-.5)*half*1.64;
    const b=(hash1(seed+9)-.5)*width*1.33, h=.28+.34*hash1(seed+7);
    for(let k=0;k<7;k++) {
      const ang=k*2.399+seed, ca=Math.cos(ang),sa=Math.sin(ang), len=h*(.52+.29*hash1(seed+k));
      const col=k%3?C255(108,127,82):C255(132,145,93);
      lq(G,point(a,b,.05),point(a+ca*len*.55-sa*.055,b+sa*len*.55+ca*.055,h*.9),
        point(a+ca*len,b+sa*len,h*.64),point(a+ca*len*.54+sa*.055,b+sa*len*.54-ca*.055,h*.83),
        [ca*.32,.9,sa*.32],[0,0,0,0],col);
    }
  }
}

function* streetFixtures(G, modules, cx, cz) {
  const R = ROADS, size = DRESS.C;
  if (!R.S || graphics.buildings < 1) return;
  const cellX = cx * size, cellZ = cz * size, segments = new Set();
  const steel = C255(108,115,112), aged = C255(150,146,130), ceramic = C255(126,142,123);
  const dark = C255(55,59,57), lens = C255(196,201,182), offsetPad = 24;
  for (let x=Math.floor((cellX-offsetPad)/RCELL);x<=Math.floor((cellX+size+offsetPad)/RCELL);x++)
    for (let z=Math.floor((cellZ-offsetPad)/RCELL);z<=Math.floor((cellZ+size+offsetPad)/RCELL);z++) {
      const edges = rIndex.get(x*100003+z);
      if (edges) for (let k=0;k<edges.length;k+=2) segments.add(edges[k]);
    }
  const clear = (p,fromStreet=false) => !underDeck(p.x,p.z,2) && !nearPier(p.x,p.z,1.3) && !waterAt(p.x,p.z) &&
    !promAt(p.x,p.z) && (fromStreet || !insideBuilding(p.x,p.z)) && !nearProp(p.x,p.z,.45) && !MKC.inside(p.x,p.z) && roadClearance(p.x,p.z) > .75;

  const clearTrunk=(p,r)=>{
    const bin=WCOL.tmap?.get(colKey(Math.floor(p.x/WCOL.cell),Math.floor(p.z/WCOL.cell)));
    if(!bin) return true;
    const t=WCOL.T;
    return bin.every(id=>Math.hypot(p.x-t[id*4],p.z-t[id*4+1])>r+t[id*4+2]);
  };
  let start = performance.now();
  for (const i of segments) {
    if (performance.now()-start > 2.6) { yield; start = performance.now(); }
    if (!R.br[i] && !R.ghost[i] && R.cls[i]>=1 && R.L[i]>32 &&
        (Math.abs(cellX)>4500 || Math.abs(cellZ)>5100) && !/riverfront|expressway/i.test(roadNameOf(i)||'')) {
      const interval=29+hash1(i*483)*17;
      for(let d=13+hash1(i+814)*8;d<R.L[i]-10;d+=interval) {
        if(performance.now()-start>2.6) { yield; start=performance.now(); }
        for(const side of [-1,1]) if(pedSideOk(i,side)) streetVerge(G,i,d,side,cellX,cellZ,clear);
      }
    }
    if (R.br[i] || R.ghost[i] || R.cls[i] < 3 || R.bclr[i] || /riverfront/i.test(roadNameOf(i) || '')) continue;
    const avenue=/chimanlal|girdharlal|ashram|college|satellite|bopal|mall street|motera stadium|thaltej road/i.test(roadNameOf(i)||'');
    if (DRESS.frontage && avenue) {

      const length=R.L[i], count=Math.max(1,Math.round(length/4));
      const width=length/count, sidewalk=(R.hw[i]+R.sw[i])*.1;
      for(let j=0;j<count;j++) for(const side of [-1,1]) {
        if(performance.now()-start>2.6) { yield; start=performance.now(); }
        const along=(j+.5)*width;
        // Keep forecourt paving behind the surveyed footway. Split into two
        // narrow strips so the road is still exposed at intersecting streets.
        for(let row=0;row<(/chimanlal|girdharlal/i.test(roadNameOf(i)||'')?2:1);row++) {
          const d=side*(sidewalk+1.61+row*3.2);
          const mid=roadAt(i,along,1,d,{});
          if(mid.x<cellX||mid.x>=cellX+size||mid.z<cellZ||mid.z>=cellZ+size) continue;
          const a=roadAt(i,j*width,1,d,{}), b=roadAt(i,(j+1)*width,1,d,{});
          const span=Math.hypot(b.x-a.x,b.z-a.z);
          if(!span || insideBuilding(mid.x,mid.z) || insideBuilding(a.x,a.z) || insideBuilding(b.x,b.z) || roadClearance(a.x,a.z,i)<1.8 || roadClearance(b.x,b.z,i)<1.8 || waterAt(mid.x,mid.z) || promAt(mid.x,mid.z)) continue;
          const ux=(b.x-a.x)/span,uz=(b.z-a.z)/span;
          modules.push({kind:'WalkPavers',x:(a.x+b.x)*.5,z:(a.z+b.z)*.5,y:.018,ux,uz,scaleX:span*.251,depth:1.60,tint:hash1(i+j*.37)});
          if(j%7===3 && row===1 && !inCgParkingBay(mid.x,mid.z,1) && clear(mid) && clearTrunk(mid,1.17)) {
            modules.push({kind:'CivicSeat',x:mid.x,z:mid.z,y:.035,ux:ux*side,uz:uz*side,scaleX:1,depth:1,tint:.75});
          }
        }
      }
    }
    const arterial = R.cls[i] >= 5, spacing = arterial ? 37 : 29, inset = 10 + hash1(i*19)*8;
    const len = R.L[i], side = i % 2 ? 1 : -1, off = side * ((R.hw[i]+R.sw[i])*.1+.3);
    for (let at=inset;at<len-9;at+=spacing) {
      const p = roadAt(i,at,1,off,{});
      if (p.x<cellX || p.x>=cellX+size || p.z<cellZ || p.z>=cellZ+size || !clear(p)) continue;
      const F = lmFrame({x:p.x,z:p.z,ux:p.hx,uz:p.hz}), top = arterial ? 7.45 : 6.65;
      fbox(G,F,-.16,.16,-.16,.16,.0,.38,aged,0);
      lathe(G,p.x,p.z,[[.105,.38],[.093,1.1],[.063,top]],6,arterial ? steel : aged,0);
      if (arterial) {
        const tip = -side*1.6;
        beam(G,F(0,0,top-.32),F(0,tip,top+.06),.095,.095,steel,6);
        fbox(G,F,-.15,.15,tip-.37,tip+.37,top-.03,top+.08,dark,6);
        lq(G,F(-.13,tip-.3,top-.035),F(.13,tip-.3,top-.035),F(.13,tip+.3,top-.035),F(-.13,tip+.3,top-.035),[0,-1,0],[5,0,0,0],lens);
      } else {
        fbox(G,F,-.045,.045,-.53,.53,top-.35,top-.27,steel,6);
        for (const a of [-.44,.44]) {
          fbox(G,F,-.055,.055,a-.055,a+.055,top-.27,top-.11,ceramic,0);
          fbox(G,F,-.082,.082,a-.082,a+.082,top-.18,top-.15,ceramic,0);
        }
        if (graphics.buildings < 2 || at+spacing >= len-9) continue;
        const q=roadAt(i,at+spacing,1,off,{}), mid=roadAt(i,at+spacing*.5,1,off,{});
        if (Math.hypot(mid.x-(p.x+q.x)*.5,mid.z-(p.z+q.z)*.5) > .65 || !clear(q) || !clear(mid)) continue;
        for (const a of [-.44,.44]) {
          let prev=F(0,a,top-.11);
          for (let k=1;k<=4;k++) {
            const f=k/4, height=top-.11-.54*4*f*(1-f);
            const next=[lerp(p.x+p.hz*a,q.x+q.hz*a,f),height,lerp(p.z-p.hx*a,q.z-q.hx*a,f)];
            beam(G,prev,next,.024,.024,dark,6); prev=next;
          }
        }
      }
    }
  }

  for(const ch of chunks) {
    const trunks=ch.tcol;
    if(!trunks || Math.abs(ch.ox-cellX)>580 || Math.abs(ch.oz-cellZ)>580) continue;
    for(let t=0;t<trunks.length;t+=4) {
      const x=trunks[t],z=trunks[t+1];
      if(x<cellX || x>=cellX+size || z<cellZ || z>=cellZ+size || trunks[t+3]<1) continue;
      if(performance.now()-start>2.6) { yield; start=performance.now(); }
      const i=nearestRoad(x,z);
      if(i<0 || R.br[i] || R.ghost[i] || waterAt(x,z) || promAt(x,z) || underDeck(x,z,.8)) continue;
      const formal=/chimanlal|girdharlal|c[ .]+g[ .]+road/i.test(roadNameOf(i)||'');
      if (!formal) {
        const clearance=roadClearance(x,z)-R.sw[i]*.1;
        if(clearance<1.65 || clearance>9 || insideBuilding(x,z) || nearProp(x,z,1.2) ||
          reservedGround(x,z)) continue;
        // Earthen watering basins follow existing street trees beyond the kerb.
        // The shallow ring leaves the unmapped land behind it open.
        const radius=clamp(trunks[t+2]*3.7,.84,1.48), shade=hash1(x*.19+z);
        const soil=C255(125+shade*12,111+shade*10,87+shade*8);
        lathe(G,x,z,[[radius*1.1,.009],[radius,.073],[radius*.96,.085],[radius*.85,.026],[.01,.026]],10,soil,0);
        continue;
      }
      const dist=roadClearance(x,z);
      if(dist<1 || dist>R.sw[i]*.1+6.2) continue;
      const s=clamp(trunks[t+2]*2.6,.84,1.2);
      modules.push({kind:'TreePit',x,z,y:.051,ux:1,uz:0,scaleX:s,depth:s,tint:.85});
    }
  }
}
function* buildDressCell(cx, cz) {   // a generator: it pauses between buildings once it has used ~4 ms of the frame
  const modules = [], boundaryBoxes = [], G = new Geo(true), T = { p: [], n: [], uv: [], i: [] }; let tq0 = performance.now();
  const e0 = [0, 0, 0, 0], slabC = C255(232, 228, 218), railC = C255(48, 50, 54), frameC = C255(40, 34, 30);
  const tq = (p0, p1, p2, p3, n, u0, v0, u1, v1) => {   // textured quad (p0 bottom-left .. p3 top-left, seen from n)
    const b = T.p.length / 3; T.p.push(...p0, ...p1, ...p2, ...p3); for (let k = 0; k < 4; k++) T.n.push(...n);
    T.uv.push(u0, v0, u1, v0, u1, v1, u0, v1); T.i.push(b, b + 1, b + 2, b, b + 2, b + 3);
  };
  for (const ch of chunks) {
    if (Math.abs(ch.ox - cx * DRESS.C) > 700 || Math.abs(ch.oz - cz * DRESS.C) > 700) continue;
    for (const [S, skipBlk] of dressSets(ch)) {
      markBespoke(S, ch.ox, ch.oz);
      const I = dressIndex(S, ch.ox, ch.oz), L = I.map.get(colKey(cx, cz)); if (!L) continue;
      const { floors, style, kind, rl, abs, polT } = S;
      for (const b of L) {
        if (performance.now() - tq0 > 4) { yield; tq0 = performance.now(); }
        if ((polT[b] && !DRESS.frontage) || (skipBlk && kind[b] === 1) || (S.bes && S.bes[b])) continue;
        const pal = PAL[style[b]]; if (!pal.ws && !polT[b]) continue;
        const p0 = I.pt[b], m = rl[I.rs[b]], fl = floors[b], H = fl * 3.1 + 0.5;
        const arch = buildingProfile(S, b, p0, m, ch.ox, ch.oz, pal.ws, urbanContextAt);
        const residential = [Building.apartment, Building.tower, Building.house, Building.hotel, Building.traditional].includes(arch);
        const retail = [Building.shop, Building.commercial, Building.shopping].includes(arch);
        const paint = bldPaint(b, ch.ox, ch.oz, pal), parC = paint ? paint.map(v => v / 255 * .87) : slabC;
        const cw = arch === Building.traditional ? 2.6 : 3.1;
        const balc = residential && fl > 1 && hash1(b * 613 + ch.ox) < .72;
        const every = arch === Building.tower || graphics.buildings < 2 ? 3 : 2;
        for (let e = 0; e < m; e++) {
          if (performance.now() - tq0 > 4) { yield; tq0 = performance.now(); }   // a tower's walls of balconies are many ms on their own
          const a = (p0 + e) * 2, c = (p0 + (e + 1) % m) * 2;
          const ax = ch.ox + abs[a] * 0.1, az = ch.oz + abs[a + 1] * 0.1, bx = ch.ox + abs[c] * 0.1, bz = ch.oz + abs[c + 1] * 0.1;
          const dx = bx - ax, dz = bz - az, Lw = Math.hypot(dx, dz); if (Lw < (polT[b] ? 2.9 : 4.5)) continue;
          const ux = dx / Lw, uz = dz / Lw, nx = -uz, nz = ux;                          // along the wall, and out of it
          const P = (s, o, y) => [ax + ux * s + nx * o, y, az + uz * s + nz * o];
          const midX=ax+dx*.5,midZ=az+dz*.5;
          if(hasMarketElevation(ax,az,bx,bz)) continue;
          // The Patang district kit supplies this surveyed south elevation.
          if(Math.abs(midX+290.2)<.2 && Math.abs(midZ-1037.75)<.2 && Math.abs(Lw-44.32)<.25 && CFG.landmarks.includes('patang')) continue;
          const sideWall = DRESS.frontage?.authored && polT[b] && e!==S.face[b] && e!==S.face2[b];
          const frontage = roadFacing(midX, midZ, nx, nz, sideWall);
          const F = lmFrame({x: ax, z: az, ux, uz});
          if (sideWall) {
            // A visible end wall gets a quiet, shallow shutter frame. A
            // wall in contact with the next house keeps its solid face.
            if (!frontage || frontage.apron < 1.30 || fl < 2 || Lw > 19) continue;
            const open = [.20,.50,.80].every(t => {
              const [x,,z] = P(t*Lw,.44,0);
              return streetAccessOpen(frontage.roadX,frontage.roadZ,x,z);
            });
            if (!open) continue;
            const count = Math.max(1,Math.round(Lw/5.4)), span = Lw/count;
            for (let j=0;j<count;j++) {
              const [x,,z] = P((j+.5)*span,.021,0);
              for (let f=1;f<Math.min(fl,4);f++) {
                modules.push({kind:'PolShutters',proxy:'PolShuttersMid',x,z,ux,uz,
                  y:f*3.1,scaleX:span*.237,depth:.51,tint:.82});
              }
            }
            continue;
          }
          if (frontage && graphics.buildings>0 && !polT[b]) {
            const access = entranceApproach(G,P,frontage,Lw,residential,arch===Building.industrial);
            if (access && residential && DRESS.frontage?.authored)
              composeSetbackCourt(G,P,frontage,Lw,hash1(b*181+ch.ox+ch.oz+e*73));
          }
          if (frontage && frontage.apron > .35 && Lw <= 45 && frontage.clearance >= .8) {
            // Join shop/entrance thresholds to the paving only where both ends have free ground.
            const start = P(.2,0,0), end = P(Lw-.2,0,0);
            const depth = Math.min(5.4,frontage.apron,roadClearance(start[0],start[2])-.33,roadClearance(end[0],end[2])-.33);
            if (depth > .35) lq(G,P(.2,0,.014),P(Lw-.2,0,.014),P(Lw-.2,depth,.014),P(.2,depth,.014),[0,1,0],[14,0,0,0],C255(152,145,130));
            // Masonry returns frame a private court; leave the central entrance and public pavement free.
            if (residential && !polT[b] && depth>3.35 && Lw>=9 && Lw<=28 && !/ashram|market|girdharlal/i.test(roadNameOf(frontage.road)||'')) {
              const off=depth-.8,gap=Math.min(2.2,Lw*.20);
              let returns=0;
              for(const [s0,s1] of [[.42,Lw*.5-gap],[Lw*.5+gap,Lw-.42]]) {
                const free=[s0,(s1+s0)*.5,s1].every(u=>{
                  const q=P(u,off,0);
                  return !insideBuilding(q[0],q[2]) && !waterAt(q[0],q[2]) && !nearProp(q[0],q[2],.34) && roadClearance(q[0],q[2])>ROADS.sw[frontage.road]*.1+.5;
                });
                if(!free)continue;
                returns++;
                const mid=P((s0+s1)*.5,off,0);
                if (DRESS.frontage?.authored) {
                  modules.push({kind:'CourtWall',proxy:'CourtWallMid',x:mid[0],z:mid[2],y:0,
                    ux,uz,scaleX:(s1-s0)*.25,scaleY:.83,depth:.81,tint:.76});
                } else {
                  fbox(G,F,s0,s1,-off-.105,-off+.105,0,.75,parC,0);
                  fbox(G,F,s0-.05,s1+.05,-off-.15,-off+.15,.75,.83,C255(147,137,117),0);
                  for(const u of [s0,s1])fbox(G,F,u-.13,u+.13,-off-.15,-off+.15,.05,1.1,parC,0);
                }
                boundaryBoxes.push([mid[0],mid[2],ux,uz,(s1-s0)*.5+.13,.15,1.1]);
              }
              if (returns===2 && DRESS.frontage?.authored && frontage.apron>=4.4 && fl>=3) {
                const [x,,z] = P(Lw*.5,off,0);
                // Put the decorative pillars over the existing return posts.
                // The central circulation and the original wall collision stay aligned.
                modules.push({kind:'CourtEntry',proxy:'CourtEntryMid',x,z,y:0,ux,uz,
                  scaleX:gap/1.82,scaleY:.63,depth:.63,tint:.86});
              }
            }
          }
          if (DRESS.frontage && frontage && frontage.clearance > .34) {
            const named = (roadNameOf(frontage.road)||'').toLowerCase();
            const corridor = /chimanlal|girdharlal|ashram road|gandhinagar|c[ .]+g[ .]+road/.test(named);
            const old = arch === Building.traditional || !!polT[b];
            // The packed pol data identifies the open lane elevation. Other sides
            // can be party walls even when a parallel lane runs close behind.
            if (polT[b] && e!==S.face[b] && e!==S.face2[b]) continue;
            const streetRetail = !old && arch!==Building.industrial && arch!==Building.institutional && (corridor || retail || arch===Building.office);
            const authored = DRESS.frontage.authored;
            const styleSeed=hash1(b*181+ch.ox+ch.oz);
            const profile = authored ? frontageProfile({
              old,arch,cls:ROADS.cls[frontage.road],curb:ROADS.hw[frontage.road]*.1,
              sidewalk:ROADS.sw[frontage.road]*.1, mixed:fl>=3 && fl<=7 && Lw>=8 && frontage.apron>=.75,
              length:Lw,setback:frontage.apron,seed:styleSeed,
            }) : '';
            const width = Lw-.38;
            const cadence = old ? 3.5+styleSeed*1.56 : 4.4+styleSeed*.73;
            const count = Math.max(1,Math.min(12,Math.round(width/cadence)));
            const span=width/count, upper=Math.min(fl,[0,2,4,6][graphics.buildings]);
            const assembly = authored ? frontageComposition({profile,bays:count,floors:fl,seed:styleSeed}) : null;
            // Meter and service drops feed rows of shops from facade-mounted ceramic standoffs.
            // Keep the entire service run within the private frontage and above the pedestrian clearway.
            if ((old || streetRetail || arch===Building.industrial) && H>5.4 && Lw>6 && Lw<38 && frontage.apron>.65 && styleSeed>.37) {
              const metal=C255(91,97,89), wire=C255(47,47,43), end=Lw-.7, first=.7, h=Math.min(6.2,H-.55);
              for(const u of [first,end]){
                fbox(G,F,u-.065,u+.065,-.41,-.03,h-.08,h+.05,metal,0);
                fbox(G,F,u-.07,u+.07,-.37,-.23,h+.04,h+.19,C255(145,130,107),0);
              }
              for(let line=0;line<2;line++) {
                let prev=P(first,.26+line*.094,h+.16);
                for(let k=1;k<=4;k++) {
                  const t=k*.25,next=P(first+(end-first)*t,.26+line*.094,h+.16-Math.min(.46,Lw*.018)*4*t*(1-t));
                  beam(G,prev,next,.026,.026,wire,0);prev=next;
                }
              }
              if(!old) {
                fbox(G,F,first-.21,first+.21,-.18,-.035,1.27,1.91,metal,0);
                fbox(G,F,first-.13,first+.14,-.194,-.17,1.62,1.78,C255(48,57,51),0);
                fbox(G,F,first-.018,first+.018,-.14,-.10,1.91,h,metal,0);
              }
            }
            // Preserve a clear pedestrian route. Upper-storey projections start
            // above head height, while ground floor trim stays on the wall edge.
            const depth = Math.min(1,Math.max(.17,(frontage.apron-.08)/1.4));
            let setback=0;
            if(polT[b] && e===S.face[b] && fl>=2) {
              let lotDepth=0;
              for(let j=0;j<m;j++) {
                const q=2*(p0+j);
                lotDepth=Math.max(lotDepth,-((ch.ox+abs[q]*.1-ax)*nx+(ch.oz+abs[q+1]*.1-az)*nz));
              }
              if(lotDepth>=4.5) setback=clamp(lotDepth*.22,.7,1.1);
            }
            const clearedBays=new Map();
            const add=(kind,s,y,sx=span/4,sz=depth,offset=0,production=false)=>{
              const pos=P(s,.035+offset,y);
              const projected=Math.max(.12,Math.min(1.18*sz+offset,frontage.apron-.05));
              // Adjacent lots can share a wall even when there is a road beyond it.
              const edge=Math.min(span*.43,1.7);
              if(!clearedBays.has(s)) clearedBays.set(s,[-edge,0,edge].every(u=>{
                const q=P(s+u,projected+.09,0);
                return production ? streetAccessOpen(frontage.roadX,frontage.roadZ,q[0],q[2]) : !insideBuilding(q[0],q[2]);
              }));
              if (!clearedBays.get(s)) return;
              const proxy=production ? kind+'Mid' : y>=3 && kind!=='Condenser' ?
                (arch===Building.office||arch===Building.tower ? 'BladeProxy' : 'EavesProxy') : null;
              modules.push({kind,proxy,x:pos[0],y:pos[1],z:pos[2],ux,uz,scaleX:sx,depth:sz,tint:styleSeed,
                finish:production ? assembly?.finish : undefined});
              return true;
            };
            for (let j=0;j<count;j++) {
              const centre=.19+(j+.5)*span, v=hash1(b*431+j*73+e*29+ch.ox);
              if (assembly) {
                const primary = j===assembly.principal;
                const shop = old ? assembly.shop && !primary && j%3!==2 :
                  streetRetail || (assembly.mixed && !primary && j%3!==2);
                if (old && (!shop || frontage.apron<.5)) {
                  add(fl===1 || !primary ? 'PolGround':'PolDoor',centre,.016,span*.253,Math.min(.82,depth),-setback,true);
                } else if (shop && (old || profile !== 'arterial' || primary)) {
                  const form=old ? (v<.48?'ServiceShutter':'PolShop') : shopFront(v);
                  const placed=add(form,centre,.018,span*.25,depth,-setback,true);
                  if (placed) {
                    const choice = form==='SnackShop' ? [1,2,9,11][Math.floor(v*12)%4] :
                      form==='PolShop' ? [0,6,8,10][Math.floor(v*12)%4] : Math.floor(v*SHOPS.length);
                    const su = choice%2*.5, sv=Math.floor(choice/2)*112/1024;
                    const half=span*.423, signZ=.037+.712*depth-setback;
                    tq(P(centre-half,signZ,2.59),P(centre+half,signZ,2.59),
                      P(centre+half,signZ,2.886),P(centre-half,signZ,2.886),
                      [nx,0,nz],su,1-sv-112/1024,su+.5,1-sv);
                  }
                } else if (primary && (residential || profile==='mixed') && frontage.apron>=.6) {
                  add('ApartmentPortal',centre,.02,span*.25,depth,0,true);
                } else {
                  add(groundBay(arch,j,count),centre,.02);
                }
                for (let f=1;f<upper;f++) {
                  if (old) {
                    // Enclosed boxes occupy the central upper bay only. Side
                    // bays have individual shutters and no competing balcony.
                    const narrow = frontage.apron<.65 || !primary || (f>1 && (f+Math.floor(styleSeed*4))%2===1);
                    add(narrow?'PolShutters':assembly.upper,centre,f*3.1+assembly.yOffset,
                      span*.253,depth,0,true);
                  } else if (residential && (primary || assembly.alternating && (f+j)%2===0)) {
                    add('SteelLoggia',centre,f*3.1,span*.25,depth,0,true);
                  } else if (primary || (f+j)%2===0 || streetRetail) {
                    add(upperBay(arch,false,styleSeed,j),centre,f*3.1);
                  }
                }
                if (old && assembly.roof && (primary || count<=3)) {
                  const ledge = H - .39 + (polT[b]===2?.07:0);
                  add('PolEaves',centre,ledge,span*.25,depth,0,true);
                }
                continue;
              }
              if (streetRetail || (old && (j%3===1 || (styleSeed>.68 && j%2===0)))) {
                const shutter = v < (old ? .54 : .31);
                const textile = hash1(b*53+e*17+j*73+ch.oz) > .46;
                add(shutter?'CanvasShutter':arch===Building.office||arch===Building.shopping?'RetailDisplay':textile?'ArcadeShop':'KiranaShop',centre,.025,span/4,depth,-setback);
                // A top fascia leaves the recessed glazed opening visible at eye level.
                const half=span*.464, choice=hash1(b*53+e*7+j*3+ch.oz);
                const sign=shutter?Math.floor(choice*SHOPS.length):
                  textile?(choice<.5?6:10):[0,2,5,9,11][Math.floor(choice*5)];
                const su=sign%2*.5, sv=Math.floor(sign/2)*112/1024;
                const y0=2.50,y1=3.1,z=.035+.275*depth-setback;
                tq(P(centre-half,z,y0),P(centre+half,z,y0),P(centre+half,z,y1),P(centre-half,z,y1),[nx,0,nz],su,1-sv-112/1024,su+.5,1-sv);
              } else if (old) {
                // A narrow step and timber door rest inside the permitted wall-edge footprint.
                add('OtlaDoor',centre,setback ? .09 : .02,Math.min(span/4,1.12),Math.min(.63,depth),-setback);
              } else {
                add(groundBay(arch,j,count),centre,.02,span/4,depth);
              }
              const bay=upperBay(arch,old,styleSeed,j);
              for(let f=1;f<upper;f++) {
                if(old && (f>2 || (count>2 && j%2!==Math.floor(styleSeed*2)))) continue;
                if(!old && !streetRetail && count>2 && (j+Math.floor(styleSeed*2))%3===2) continue;
                add(bay,centre,f*3.1);
              }
              // Ultra includes service runs at upper levels. High uses one condenser
              // on a side bay per frontage and keeps the upper silhouette simpler.
              if(!old && fl>1 && (j===count-1 || (graphics.buildings===3 && j%3===0))) {
                for(let f=1;f<upper;f+=graphics.buildings===3?2:upper) {
                  const pos=P(centre+span*.443,.121,f*3.1+1.08);
                  modules.push({kind:'Condenser',x:pos[0],y:pos[1],z:pos[2],ux,uz,scaleX:1,depth:.83,tint:v});
                }
              }
            }
            continue;
          }
          if (polT[b]) continue;
          if (frontage && graphics.buildings >= 1 && Lw > 5) {
            const middle = Lw * .5, aw = Math.min(2.3, Lw*.32), commercial = !residential && !retail;
            if (!retail && frontage.clearance >= .9) {
              // Stone surround and a rain canopy over the entrance on this street-facing elevation.
              const lintel = Math.min(3.12, H-.18), step = Math.min(.49,frontage.clearance-.3);
              fbox(G,F,middle-aw,middle+aw,-step,0,.015,.10,slabC,15);
              for (const side of [-1,1]) {
                const x = middle+side*aw;
                fbox(G,F,x-.12,x+.12,-.19,0,.10,lintel,slabC,15);
              }
              fbox(G,F,middle-aw-.17,middle+aw+.17,-Math.min(1.04,frontage.clearance-.25),.03,lintel-.18,lintel+.06,slabC,0);
            }
            if (commercial || retail) {
              const spans = Math.min(10,Math.max(1,Math.round(Lw/(commercial ? 4.9 : 7.5))));
              const top = Math.min(H-.12,arch === Building.office ? 26.0 : 13.0);
              for (let j=0;j<=spans;j++) {
                const x=.24+(Lw-.48)*j/spans;
                fbox(G,F,x-.095,x+.095,-.36,0,3.6,Math.max(3.8,top),slabC,0);
              }
              for (let y=6.2;y<top;y+=commercial ? 6.2 : 3.1)
                fbox(G,F,.13,Lw-.13,-.32,0,y-.16,y+.055,slabC,0);
            }
            if (residential && graphics.buildings >= 2 && H > 6 && Lw >= 8) {
              // Wall-mounted condenser, its perforated grille, and a small conduit descending to the plinth.
              const unit = .85 + Math.min(Lw-2.1, 1.8), y = 4.23, body = C255(184,184,169);
              fbox(G,F,unit-.43,unit+.43,-.42,-.055,y,y+.56,body,0);
              const fanP=P(unit+.11,.423,y+.28), fanU=-nz*fanP[0]+nx*fanP[2];
              lq(G,P(unit-.41,.424,y+.018),P(unit+.41,.424,y+.018),P(unit+.41,.424,y+.542),P(unit-.41,.424,y+.542),[nx,0,nz],[12,fanU,y+.28,0],body);
              fbox(G,F,unit+.45,unit+.51,-.095,0,.32,y+.32,C255(139,135,118),0,0,false);
            }
          }
          const streetName = frontage ? (roadNameOf(frontage.road) || '').toLowerCase() : '';
          const shoppingStreet = /chimanlal|ashram road|market|gandhinagar|mall/.test(streetName);
          const shopsOK = retail || (shoppingStreet && arch !== Building.institutional) ||
            (residential && hash1(b+ch.ox) < (arch === Building.traditional ? .47 : .23));
          if (frontage && shopsOK) {
            const nb = Math.max(1, Math.floor((Lw - 0.6) / 4.4)), wb = (Lw - 0.6) / nb;
            for (let k = 0; k < nb; k++) {
              const s0 = 0.3 + k * wb + 0.22, s1 = 0.3 + (k + 1) * wb - 0.22, hk = hash1(b * 97 + e * 13 + k * 7 + ch.ox);
              const open = hk < 0.72;
              tq(P(s0, 0.04, 0.02), P(s1, 0.04, 0.02), P(s1, 0.04, 2.7), P(s0, 0.04, 2.7), [nx, 0, nz], open ? 0 : 0.5, 1 - 1024 / 1024, open ? 0.5 : 1, 1 - 784 / 1024);
              // frame round the opening
              for (const [sa, sb] of [[s0 - 0.08, s0], [s1, s1 + 0.08]]) fbox(G, lmFrame({ x: ax, z: az, ux, uz }), sa, sb, -0.1, 0, 0, 2.78, frameC, 0);
              // signboard: a shallow box, its face from the atlas
              const si = Math.floor(hash1(b * 53 + e * 7 + k * 3 + ch.oz) * SHOPS.length), su = (si % 2) * 0.5, sv = Math.floor(si / 2) * 112 / 1024;
              const y0 = 2.86, y1 = 3.62, d = 0.2;
              fbox(G, lmFrame({ x: ax, z: az, ux, uz }), s0 - 0.05, s1 + 0.05, -d, 0, y0 - 0.04, y1 + 0.04, frameC, 0);
              tq(P(s0, d + 0.005, y0), P(s1, d + 0.005, y0), P(s1, d + 0.005, y1), P(s0, d + 0.005, y1), [nx, 0, nz], su, 1 - sv - 112 / 1024, su + 0.5, 1 - sv);
              // striped awning below the board, sloping out over the pavement
              if (hk > 0.37 && frontage.clearance > 1.4) {
                const cA = [C255(150, 73, 58), C255(61, 94, 112), C255(70, 108, 88), C255(178, 113, 56), C255(124, 89, 103)][Math.floor(hk * 97) % 5], cB = C255(244, 240, 230);
                const ns = Math.max(3, Math.round((s1 - s0) / 0.45));
                for (let q2 = 0; q2 < ns; q2++) {
                  const ta = s0 + (s1 - s0) * q2 / ns, tb = s0 + (s1 - s0) * (q2 + 1) / ns, col = q2 % 2 ? cB : cA;
                  lq(G, P(ta, 0.02, 2.8), P(tb, 0.02, 2.8), P(tb, 1.15, 2.38), P(ta, 1.15, 2.38), [nx * 0.35, 0.94, nz * 0.35], e0, col);
                  lq(G, P(ta, 1.15, 2.38), P(tb, 1.15, 2.38), P(tb, 1.15, 2.18), P(ta, 1.15, 2.18), [nx, 0, nz], e0, col);   // valance
                }
              }
            }
          }
          if (frontage && residential && !balc && graphics.buildings >= 1 && Lw >= 5) {
            const bays = Math.max(1,Math.floor(Lw/cw+.36)), span = Lw/bays;
            const limit = Math.min(fl,[1,3,5,7][graphics.buildings]);
            for (let i=0;i<bays;i+=2) {
              const x=(i+.5)*span;
              for (let f=1;f<limit;f++) {
                const y=f*3.1+2.72;
                fbox(G,F,x-1.02,x+1.02,-.55,0,y-.10,y,slabC,0);
              }
            }
          }
          // balconies on the upper floors, centred on the window columns of this wall
          if (balc && frontage && Lw >= 5 && frontage.clearance > 1.25) {
            const bays = Math.max(1,Math.floor(Lw/cw+.36)), span = Lw/bays;
            for (let col = 0; col < bays; col += every) {
              if (performance.now() - tq0 > 4) { yield; tq0 = performance.now(); }
              const sc = (col+.5)*span, hw = Math.min(span*.42,1.6), D = .88;
              for (let f = 1; f < Math.min(fl, [2,4,7,10][graphics.buildings]) && f * 3.1 < H - 1.5; f++) {
                const y = f * 3.1;
                fbox(G, F, sc - hw, sc + hw, -D, 0, y - 0.14, y + 0.02, slabC, 0);                       // slab
                fbox(G, F, sc - hw, sc + hw, -D, -D + 0.1, y + 0.02, y + 0.8, parC, 0);                  // parapet, front
                fbox(G, F, sc - hw, sc - hw + 0.1, -D, 0, y + 0.02, y + 0.8, parC, 0);                   // and sides
                fbox(G, F, sc + hw - 0.1, sc + hw, -D, 0, y + 0.02, y + 0.8, parC, 0);
                fbox(G, F, sc - hw, sc + hw, -D + 0.02, -D + 0.08, y + 1.0, y + 1.04, railC, 0);         // steel rail on posts
                for (const sp of [sc - hw + 0.05, sc, sc + hw - 0.05]) fbox(G, F, sp - 0.02, sp + 0.02, -D + 0.03, -D + 0.07, y + 0.8, y + 1.0, railC, 0, 0, false);
              }
            }
          }
        }
      }
    }
  }
  yield* streetFixtures(G,modules,cx,cz);
  const out = [];
  if (G.p.length) { const mm = G.mesh(LMK); mm.castShadow = true; mm.receiveShadow = true; mm.renderOrder = 10; out.push(mm); }
  if (T.p.length) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(T.p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(T.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(T.uv, 2)); g.setIndex(T.i);
    const mm = new THREE.Mesh(g, DRESS.signMat); mm.renderOrder = 10; mm.receiveShadow = true; out.push(mm);
  }
  for (const m of out) group.near.add(m);
  DRESS.frontage?.set(colKey(cx,cz), modules);
  out.boundaryBoxes=boundaryBoxes;
  out.approaches=G.approaches||0; out.verges=G.verges||0;
  out.courts=G.courts||0;
  out.courtSites=G.courtSites||[];
  return out;
}
function stepDress() {
  if (!CFG.buildings || !(BUF.bld || STREAM) || !ROADS) return;
  if (!dressInit()) return;
  const F = walkFocus(), C = DRESS.C, R = DRESS.R, gx = Math.floor(F.x / C), gz = Math.floor(F.z / C), n = Math.ceil(R / C);
  for (const [k, c] of DRESS.cells) if (!WALK.on || Math.abs(c.cx - gx) > n + 1 || Math.abs(c.cz - gz) > n + 1) { for (const m of c.m) { group.near.remove(m); m.geometry.dispose(); } DRESS.frontage?.remove(k); if(c.m.boundaryBoxes?.length) WCOL.stale=true; DRESS.cells.delete(k); }
  cgParkingStep(F);
  DRESS.frontage?.update(F.x,F.z,!WALK.on);
  if (!WALK.on) { DRESS.job = null; return; }
  let best = null, bd = 1e9;
  for (let a = gx - n; a <= gx + n; a++) for (let b = gz - n; b <= gz + n; b++) {
    const k = colKey(a, b); if (DRESS.cells.has(k)) continue;
    const d = Math.hypot((a + 0.5) * C - F.x, (b + 0.5) * C - F.z); if (d > R + C * 0.7) continue;
    if (d < bd) { bd = d; best = [a, b, k]; }
  }
  // the nearest missing cell, built a few ms a frame (a cell of tall blocks with balconies on every floor took ~80 ms at once)
  if (!DRESS.job && best) DRESS.job = { gen: buildDressCell(best[0], best[1]), cx: best[0], cz: best[1], k: best[2] };
  const J = DRESS.job; if (!J) return;
  const t0 = performance.now(), r = J.gen.next(); PERF.dress = Math.max(PERF.dress, performance.now() - t0);
  if (r.done) { DRESS.job = null; if(r.value.boundaryBoxes?.length) WCOL.stale=true; DRESS.cells.set(J.k, { cx: J.cx, cz: J.cz, m: r.value }); }
}
function stepWalk(dt) {
  const W = WALK, P = W.P, spec = RIDE_SPEC[W.mode];
  if (toastT > 0) { toastT -= dt; if (toastT <= 0) $('wkToast').classList.remove('show'); }
  if (popT > 0) { popT -= dt; if (popT <= 0) $('wkPop').classList.remove('show'); }
  // --- transit
  if (W.ride) {
    const R = W.ride;
    if (R.phase === 'wait') {
      if (R.kind === 'metro') { R.nx = metroNext(R.st.id) || R.nx; }
      else { const tr = R.nx.tr, k = R.nx.k, T = wmod(BUSES.clock, 86400) - (tr.dl || 0); R.nx.w = T >= tr.A[k] && T < tr.D[k] - 4 ? 0 : tr.A[k] - T; if (R.nx.w < -5) R.nx = busNext(R.si) || R.nx; }
      if (R.nx.w <= 0) { R.phase = 'ride'; R.boardT = 0; W.holder.visible = false; W.dist = R.kind === 'metro' ? 30 : 17; walkUI(); }
      $('wkPrompt').innerHTML = `${R.kind === 'metro' ? 'Next train' : 'Next bus'} in <b>${fmtWait(R.nx.w)}</b><small>${R.nx.w >= 6 ? 'Q skip the wait · ' : ''}E cancel</small>`;
    }
    if (R.phase === 'ride') {
      R.boardT += dt;
      const p = R.kind === 'metro' ? trainPose(R.nx.sv, R.nx.k) : busPose(R.nx.tr);
      if (!p) { landAt(R.pose ? R.pose.x : P.x, R.pose ? R.pose.z : P.z, 'End of the line'); return; }
      R.pose = p; P.x = p.x; P.z = p.z;
      let msg;
      if (R.kind === 'metro') {
        const names = metroStations(), here = p.sid && names.get(p.sid), nxt = names.get(nextMetroStop(R.nx.sv, p.gi));
        msg = here && p.left > 2 ? `At <b>${here.n}</b><small>E get off · next: ${nxt ? nxt.n : '—'}</small>` : `${p.ug ? 'Underground · ' : ''}Next station: <b>${nxt ? nxt.n : '—'}</b>`;
      } else {
        const tr = R.nx.tr, here = p.si >= 0 && TR.brts.stations[p.si];
        let nk = p.k + 1; while (nk < tr.bay.length && tr.bay[nk] < 0) nk++;
        const nxt = nk < tr.bay.length && TR.brts.stations[tr.bay[nk] >> 2];
        msg = here && p.docked ? `At <b>${here.n}</b><small>E get off${p.last ? ' · last stop' : ''}</small>` : `Next stop: <b>${nxt ? nxt.n : '—'}</b>`;
        if (p.last && p.docked && p.left < 3) { const s = TR.brts.stations[p.si] || R.st; landAt(s.x + s.ux * 30, s.z + s.uz * 30, `Last stop: ${s.n}`); return; }
      }
      $('wkPrompt').innerHTML = msg;
    }
    if (R.phase === 'wait') standStill(dt);
  } else {
    const ns = W.mode === 'walk' ? nearStation(P.x, P.z) : null, nv = W.mode === 'walk' && !ns ? nearVehicle() : null;
    const mkp = jobPrompt() || mkPrompt();
    $('wkPrompt').innerHTML = mkp ? mkp : ns ? `<b>E</b> ${ns.kind === 'metro' ? 'take the Metro from' : 'wait for a Janmarg bus at'} <b>${ns.s.n}</b>`
      : nv ? `<b>F</b> get on the <b>${nv.c ? (nv.c.t === 3 ? 'auto rickshaw' : 'scooter') : nv.pk.kind === 'auto' ? 'auto rickshaw' : 'scooter'}</b>` : '';
    if (W.seat) stepSeat(dt); else if (W.mode === 'walk') stepFoot(dt, spec); else stepVehicle(dt, spec);
    eatUI();
    zoneClamp();
  }
  $('wkPrompt').style.display = $('wkPrompt').innerHTML ? '' : 'none';
  // --- keep the collision set around the player
  const F = walkFocus();
  if (!W.ride) {   // the collision grid: now after a jump (or with none yet); walking on, rebuilt ahead of need a few ms a frame
    const dc = Math.hypot(F.x - WCOL.cx, F.z - WCOL.cz), t0 = performance.now();
    if (WCOL.stale || dc > 150) { WCOL.job = null; colBuild(F.x, F.z); }
    else if (WCOL.job || dc > 60 || WCOL.soon) { if (!WCOL.job) { WCOL.job = colBuildJob(F.x, F.z); WCOL.soon = false; } if (WCOL.job.next().done) WCOL.job = null; }
    PERF.col = Math.max(PERF.col, performance.now() - t0);
  }
  if (W.spawnFix > 0) {   // a map jump: once the buildings round you have loaded, make sure you are not standing inside one
    W.spawnFix -= dt;
    if (!STR.busy && !STR.pend.length && insideBuilding(P.x, P.z)) { const [x, z] = findSpawn(P.x, P.z); P.x = x; P.z = z; P.y = groundAt(x, z, 0); }
  }
  stepDress();
  // --- avatar / vehicle transform, animation, the people around you
  if (!W.ride || W.ride.phase === 'wait') { W.holder.position.set(P.x, P.y, P.z); W.holder.rotation.y = -P.th; if (W.mode === 'walk') { W.holder.rotation.x = 0; W.holder.rotation.z = 0; W.lean = 0; W.pitchV = 0; } }
  if (W.av && W.av.mixer && !W.seat) W.av.mixer.update(dt);
  stepPlayerBlink(W.av, dt);
  if (W.seat && W.av && W.av.mixer) seatPose(W.av, W.holder, W.seat.ph); else { carryPose(); stepPunch(dt); }
  if (W.food) W.food.mesh.visible = W.mode === 'walk' && !W.ride;
  stepCash(dt); stepJob(dt);
  if (W.mode === 'walk' && W.inJump && W.av && W.av.mixer && !W.ride) airPose(W.av, clamp((P.y - groundAt(P.x, P.z, P.y)) / 0.45, 0, 1), Math.abs(P.v) > 3);
  if (W.av && W.av.mixer && W.mode !== 'walk' && !W.ride && (W.mode === 'cycle' || (W.rideMesh && W.rideMesh.userData.own))) ridePose(W.av, W.mode, W.crank || 0);
  if (graphics.ao && W.mode==='walk' && !W.ride && !W.inJump && !W.seat && W.av?.groundLegs && Math.abs(P.y)>.025) {
    plantOnSlope(W.av,P);
  }
  const actor=W.av;
  if (actor?.mixer && W.mode==='walk' && !W.ride && !W.seat && !W.panel) {
    // Retain the loaded rig's stride. Only the visual root absorbs a landing
    // and rolls a few degrees into a moving turn. Wheel and seated poses own it otherwise.
    if(actor.landingTime!=null) {
      actor.landingTime+=dt;
      const t=Math.min(1,actor.landingTime/.185);
      actor.obj.position.y=-.036*Math.sin(t*Math.PI)**2;
      if(t>=1)actor.landingTime=null;
    }
    const dy=actor.facing==null?0:Math.atan2(Math.sin(P.th-actor.facing),Math.cos(P.th-actor.facing));
    actor.facing=P.th;
    const bank=clamp(dy/Math.max(dt,.005),-2,2)*Math.min(1,Math.abs(P.v)/4)*.045;
    actor.obj.rotation.z+=(bank-actor.obj.rotation.z)*(1-Math.exp(-dt*7.5));
  } else if(actor?.mixer) {
    actor.facing=null; actor.landingTime=null; actor.obj.position.y=0;actor.obj.rotation.z=0;
  }
  chLightStep(); treeLod(dt);
  stepPedPool(dt);
  stepManek(dt); stepSidi(dt); stepKankaria(dt); stepNewPlaces(); gardenFx(dt); if (!GARDEN.cullDone && (GARDEN.cullT -= dt) <= 0) { GARDEN.cullT = 1; gardenCull(); }
  // --- camera
  if (W.panel) { W.yaw = lerpAng(W.yaw, Math.atan2(Math.cos(P.th), Math.sin(P.th)), Math.min(1, dt * 4)); W.pitch = lerp(W.pitch, 0.1, Math.min(1, dt * 4)); }
  else if (!W.ride && performance.now() - W.lookT > (W.mode === 'walk' ? 2500 : 1500) && Math.abs(P.v) > 1.5) W.yaw = lerpAng(W.yaw, Math.atan2(-Math.cos(P.th), -Math.sin(P.th)), Math.min(1, dt * (W.mode === 'walk' ? 1.2 : 2.2)));   // swing in behind, GTA style
  const tgt0 = W.ride && W.ride.pose ? [F.x, (W.ride.pose.y || 0) + (W.ride.kind === 'metro' ? 3 : 2), F.z] : [P.x, P.y + (W.panel ? (VH() > VW() * 1.2 ? 0.95 : 1.1) : W.mode === 'walk' ? 1.45 : 1.6), P.z];
  // the camera looks at you exactly across the ground and eases only the height (kerbs, stairs, a jump). Easing across the
  // ground too left it a little behind you by an amount that changed with each frame's length: with a phone's mix of
  // 16 and 33 ms frames you shook on screen whenever you ran or rode across the view
  if (!W.tgtS || Math.hypot(W.tgtS[0] - tgt0[0], W.tgtS[2] - tgt0[2]) > 6) W.tgtS = tgt0.slice();
  W.tgtS[0] = tgt0[0]; W.tgtS[2] = tgt0[2]; W.tgtS[1] += (tgt0[1] - W.tgtS[1]) * (1 - Math.exp(-dt * 16));
  const tgt = W.tgtS;
  // a wall right behind you: rather than pushing the camera into your head, look down from higher up
  // (an upright phone shows you in the top half of the screen above the panel: stand further back so all of you fits)
  const dist = W.panel ? (VH() > VW() * 1.2 ? 4.3 : Math.min(VW(), VH()) < 560 ? 2.6 : 3.0) : W.dist; let pitch = W.pitch, cp, ox, oy, oz, d;
  for (;;) {
    cp = Math.cos(pitch); ox = Math.sin(W.yaw) * cp; oy = Math.sin(pitch); oz = Math.cos(W.yaw) * cp;
    d = W.ride ? dist : camClip(tgt[0], tgt[1], tgt[2], ox, oy, oz, dist);
    if (W.ride || d >= Math.min(dist, 2.8) || pitch >= 1.4) break;
    pitch = Math.min(1.4, pitch + 0.12);
  }
  W.pitchEff = lerp(W.pitchEff ?? pitch, pitch, 1-Math.exp(-dt*6));
  if (Math.abs(W.pitchEff - pitch) > 0.01) { cp = Math.cos(W.pitchEff); ox = Math.sin(W.yaw) * cp; oy = Math.sin(W.pitchEff); oz = Math.cos(W.yaw) * cp; d = W.ride ? dist : camClip(tgt[0], tgt[1], tgt[2], ox, oy, oz, dist); }
  W.dcur = d < W.dcur ? d : lerp(W.dcur, d, 1-Math.exp(-dt*(d-W.dcur>1.4 ? 2.7 : 3.8)));
  const under = W.ride ? Infinity : deckOver(P.x, P.z, P.y);
  const cx = tgt[0] + ox * W.dcur, cz = tgt[2] + oz * W.dcur; let cy = clamp(tgt[1] + oy * W.dcur, P.y + 0.35, under - 0.4);
  if (!W.ride) cy = Math.max(cy, groundAt(cx, cz, cy) + 0.4);   // never inside a stair landing or the ground of a higher level
  if (W.shake > 0.002) { const k = W.shake; W.shake *= Math.exp(-dt * 10); pcam.position.set(cx + (Math.random() - 0.5) * k, cy + (Math.random() - 0.5) * k, cz + (Math.random() - 0.5) * k); }
  else pcam.position.set(cx, cy, cz);
  const field = W.panel || W.ride || W.mode === 'walk' ? 55 : 55 + 3*smoothstep(4,15,Math.abs(P.v));
  if (Math.abs(field-pcam.fov) > .015) {
    pcam.fov += (field-pcam.fov)*(1-Math.exp(-dt*2.5)); pcam.updateProjectionMatrix();
  }
  pcam.lookAt(tgt[0], tgt[1], tgt[2]);
  // with the avatar panel open, the picture slides so you stand in the middle of the space the panel leaves free: left
  // of a side panel, above a bottom sheet (an upright phone)
  const AP = W.panel ? $('avPanel') : null, pw = AP ? AP.offsetWidth + 16 : 0, ph = AP ? AP.offsetHeight + 16 : 0;
  const sx = pw && pw < VW() * 0.75 ? Math.round(pw / 2) : 0, sy = !sx && ph && ph < VH() * 0.8 ? Math.round(ph / 2) : 0;
  if (sx || sy) { const v = pcam.view; if (!v || !v.enabled || v.offsetX !== sx || v.offsetY !== sy || v.fullWidth !== VW() || v.fullHeight !== VH()) pcam.setViewOffset(VW(), VH(), sx, sy, VW(), VH()); }
  else if (pcam.view && pcam.view.enabled) pcam.clearViewOffset();
  view.tx = F.x; view.tz = F.z; view.mpp = 0.06; view.az = W.yaw;
  scene.fog.color.copy(scene.background);
  const haze = .77+.23*THREE.MathUtils.smoothstep(tod.elev,18,52);
  scene.fog.near = WALK_FOG[0]*haze*haze; scene.fog.far = WALK_FOG[1]*haze;
  if (performance.now() - (W.saveT || 0) > 30000) { W.saveT = performance.now(); ACC.pf.last = [Math.round(P.x), Math.round(P.z)]; saveProfile(); }
  whereDirty = true;
}
const lerpAng = (a, b, t) => { let d = wmod(b - a + Math.PI, Math.PI * 2) - Math.PI; return a + d * t; };
// ---- the playable zone (CFG.zone, ZONE): a soft wall at its edge, and the city beyond it fades into haze
let zoneMsgT = -1e9;
function zoneClamp() {
  if (!ZONE) {   // the whole city: a soft wall 250 m in from the edge of the data
    const P = WALK.P, b = META.bounds, m = 250, x = clamp(P.x, b.minX + m, b.maxX - m), z = clamp(P.z, b.minZ + m, b.maxZ - m);
    if (x === P.x && z === P.z) return;
    P.x = x; P.z = z; if (WALK.mode !== 'walk') P.v *= 0.5;
    if (performance.now() - zoneMsgT > 6000) { zoneMsgT = performance.now(); hudPop('Edge of Amdavad', 'area'); }
    return;
  }
  const P = WALK.P, [d, qx, qz, Q] = zoneDist(P.x, P.z);
  if (d <= 0) return;   // back onto the edge of the nearest part
  const dx = P.x - qx, dz = P.z - qz, l = Math.hypot(dx, dz) || 1;
  P.x = qx + dx / l * Q.r; P.z = qz + dz / l * Q.r;
  if (WALK.mode !== 'walk') P.v *= 0.5;
  if (performance.now() - zoneMsgT > 6000) { zoneMsgT = performance.now(); hudPop('More of Amdavad coming soon', 'area'); }
}

function moveInput() {
  const W = WALK; let f = 0, s = 0;
  if (keys.has('w') || keys.has('arrowup')) f += 1; if (keys.has('s') || keys.has('arrowdown')) f -= 1;
  if (keys.has('d') || keys.has('arrowright')) s += 1; if (keys.has('a') || keys.has('arrowleft')) s -= 1;
  if (W.joy) { f += -W.joy.y; s += W.joy.x; }
  return [clamp(f, -1, 1), clamp(s, -1, 1)];
}
function standStill(dt) { const P = WALK.P, A = WALK.av; P.ph += dt * 0.5; if (!A) return; if (A.mixer) chPlay(A, 'Idle', 0.25); else poseAvatar(A, 'walk', 0, 0, 0); }
function stepFoot(dt, spec) {
  const W = WALK, P = W.P, A = W.av, sk = !!(A && A.mixer);
  if (W.panel) { if (sk) chPlay(A, 'Idle', 0.25); else poseAvatar(A, 'walk', 0, 0, 0); return; }
  // W runs, Shift sprints, Caps Lock walks; a light push on the touch stick walks
  const [f, s] = moveInput(), sprint = keys.has('shift') || W.runT;
  // the direction is taken from the camera when you press a key (or move the stick, or look round) and then held: otherwise the
  // camera swinging in behind you turns "back" / "left" / "right" with it and you run in circles
  const mk = Math.hypot(f, s) > 0.05 ? Math.round(Math.atan2(s, f) / (Math.PI / 12)) : 'idle';
  if (!W.mv || W.mv.k !== mk || W.mv.look !== W.lookT) W.mv = { k: mk, yaw: W.yaw, look: W.lookT };
  const fx = -Math.sin(W.mv.yaw), fz = -Math.cos(W.mv.yaw), rx = -fz, rz = fx;   // camera forward / right on the ground (as it was when you pressed)
  let mx = fx * f + rx * s, mz = fz * f + rz * s; const ml = Math.hypot(mx, mz);
  const target = ml > 0.05 ? (sprint ? 5.4 : W.walkT || (W.joy && ml < 0.6) ? 1.55 : 4.0) : 0;
  P.v += clamp(target - P.v, -11 * dt, 8 * dt);
  if (ml > 0.05) { mx /= ml; mz /= ml; P.th = lerpAng(P.th, Math.atan2(mz, mx), Math.min(1, dt * 10)); }
  const hx = Math.cos(P.th), hz = Math.sin(P.th);
  moveSolid(P, hx * P.v * dt, hz * P.v * dt, spec.r);
  // the ground: a flyover deck you are on, or the street; eased, so ramps and kerbs never jolt
  const gy = groundAt(P.x, P.z, P.y), onGround = P.vy <= 0 && P.y - gy < 0.35;
  let jumped = false, landed = false;
  // coming down, the last 35 cm count as ground and are eased: that is the landing (falling never reaches the air branch's
  // own landing test from there, which left the jump animation running for good)
  if (onGround) { P.y += (gy - P.y) * (1 - Math.exp(-dt * 14)); if (P.vy < 0) { P.vy = 0; landed = true; } }
  if ((keys.has(' ') || W.jumpQ) && onGround) { P.vy = 4.6; jumped = true; }
  W.jumpQ = false;
  if (!onGround || P.vy > 0) { P.vy -= 12 * dt; P.y = Math.max(gy, P.y + P.vy * dt); if (P.y === gy && P.vy < 0) { P.vy = 0; landed = true; } }
  if (sk) {
    // a jump keeps your own stride (slowed right down while you're off the ground) and tucks the legs up with the height
    // (airPose, after the mixer): the retargeted jump clips threw the body about and fought the jump's own rise
    if (jumped) { W.inJump = true; if (A.mixer) A.mixer.timeScale = P.v > 3 ? 0.45 : 0.3; }
    else if (W.inJump && landed) { A.landingTime=0; W.inJump = false; if (A.mixer) A.mixer.timeScale = 1; }
    chMove(A, P.v, dt);
    return;
  }
  P.ph += dt * (P.v < 2.5 ? P.v * 3.9 : P.v * 2.35);
  const amp = P.v < 0.05 ? 0 : P.v < 2.5 ? 0.42 * Math.min(1, P.v / 1.2) : 0.85;
  poseAvatar(A, P.y > gy + 0.05 ? 'air' : 'walk', P.ph, amp, P.v > 2.5 ? 0.22 : 0.03);
}
function stepVehicle(dt, spec) {
  const W = WALK, P = W.P, [f, s] = moveInput();
  if (f > 0) P.v += (P.v < 0 ? spec.brk : spec.acc * (1 - Math.max(0, P.v) / spec.vmax)) * dt * f;
  else if (f < 0) P.v += (P.v > 0 ? -spec.brk : -spec.acc * 0.6) * dt * -f;
  else P.v -= Math.sign(P.v) * Math.min(Math.abs(P.v), 1.2 * dt);
  P.v = clamp(P.v, -spec.rev, spec.vmax);
  P.th += s * spec.steer * dt * clamp(P.v / 3, -1, 1) / (1 + Math.abs(P.v) * 0.04);
  const hx = Math.cos(P.th), hz = Math.sin(P.th), x0 = P.x, z0 = P.z;
  HIT.on = false; HIT.pen = 0;
  moveSolid(P, hx * P.v * dt, hz * P.v * dt, spec.r);
  const moved = Math.hypot(P.x - x0, P.z - z0); if (moved < Math.abs(P.v * dt) * 0.4) P.v *= 0.6;   // ran into something
  if (HIT.on) {   // into a bus, a car or a parked vehicle: the speed you hit it with comes back as a small bounce
    const vx = hx * P.v, vz = hz * P.v, rvn = (vx - HIT.ux) * HIT.nx + (vz - HIT.uz) * HIT.nz;
    if (rvn < 0) {
      const nvx = vx - 1.25 * rvn * HIT.nx, nvz = vz - 1.25 * rvn * HIT.nz; P.v = clamp(nvx * hx + nvz * hz, -spec.rev, spec.vmax);
      if (-rvn > 1.5 && performance.now() - (W.crashT || 0) > 400) { W.crashT = performance.now(); sndCrash(Math.min(1, -rvn / 9)); W.shake = Math.min(0.3, 0.02 + -rvn * 0.025); }
    }
  }
  // the body rides on its wheels: the ground's height averaged over the wheelbase (five points, back wheel to front), not
  // the one point under its middle. Where a curving deck's height is taken from its corner points, the ground right under
  // you went level for half a metre on the outside of every bend and skipped ahead on the inside (a small jolt every 7 m
  // climbing a flyover); spread over 2.4 m it is smooth. A big drop ahead (a promenade's edge) counts only once you are over it
  const gc = groundAt(P.x, P.z, P.y), WB = W.wb || (W.wb = new Float64Array(5));
  let gs = 0;
  for (let k = 0; k < 5; k++) { const d = (k - 2) * 0.6, g = groundAt(P.x + hx * d, P.z + hz * d, P.y); WB[k] = Math.abs(g - gc) < 0.3 ? g : gc; gs += WB[k]; }
  const gy = gs / 5; P.y = gy > P.y ? gy : Math.max(gy, P.y - 9 * dt);                                       // up a ramp, or off an edge
  if (W.av.mixer) chPlay(W.av, 'Sitting'); else poseAvatar(W.av, 'seat', 0, 0, 0);
  // two wheels lean into the turn (the whole bike with its rider), an auto does not
  const lean = W.mode === 'auto' ? 0 : s * clamp(Math.abs(P.v) / (W.mode === 'cycle' ? 5 : 9), 0, 1) * (W.mode === 'cycle' ? 0.2 : 0.24);
  W.lean = lerp(W.lean || 0, lean, Math.min(1, dt * 5));
  W.holder.rotation.order = 'YXZ'; W.holder.rotation.x = W.lean;
  { // nose up a ramp, down off it: the slope under the wheels (a kerb or a deck's edge is a step, not a slope)
    const g1 = (WB[3] + WB[4]) / 2, g0 = (WB[0] + WB[1]) / 2;   // front wheels against back (the samples taken for the height)
    const pt = Math.abs(g1 - g0) < 0.5 ? Math.atan2(g1 - g0, 1.8) : W.pitchV || 0;
    W.pitchV = (W.pitchV || 0) + (pt - (W.pitchV || 0)) * (1 - Math.exp(-dt * 8)); W.holder.rotation.z = W.pitchV;
  }
  if (W.av) W.av.root.rotation.x = 0;
  const sp = W.rideMesh && W.rideMesh.userData.spin;
  if (sp) {
    for (const w of sp.wheels) w.rotation.z -= P.v * dt / (sp.R || CYC.R);   // wheels roll with the distance covered
    // front wheel turns with the steering, less at speed (as a rider would)
    W.steerA = lerp(W.steerA || 0, -s * (sp.maxSteer || 0.5) * clamp(1.15 - Math.abs(P.v) / 14, 0.35, 1), Math.min(1, dt * 9));
    for (const pv of sp.steer || []) pv.rotation.y = W.steerA;
    if (sp.crank) {
      W.crank = (W.crank || 0) - P.v * dt / (CYC.R * 2.4) * (P.v > 0 || f > 0 ? 1 : 0);   // freewheel: no pedalling backwards
      sp.crank.rotation.z = W.crank;
    }
  }
}
function moveSolid(P, dx, dz, r) {
  const n = Math.max(1, Math.ceil(Math.hypot(dx, dz) / (r * 0.6)));
  for (let k = 0; k < n; k++) {
    const ox = P.x, oz = P.z; P.x += dx / n; P.z += dz / n;
    colPush(P, r);
    if (waterAt(P.x, P.z) && groundAt(P.x, P.z, P.y || 0) < 0.3) { P.x = ox; P.z = oz; break; }   // water, unless a deck is under you
    carPush(P, r); pedPush(P, r); colPush(P, r);   // the last colPush: never shoved into a wall by a bus or a person
  }
}
// What you ran into this step, for the bump: the normal pointing out of it at you, its own velocity, how deep. On foot you are
// a circle; riding, you are the box of your cycle, scooter or auto (as a circle an auto's nose and tail went 45 cm into a bus).
const HIT = { on: false, nx: 0, nz: 0, ux: 0, uz: 0, pen: 0 };
function hitRec(nx, nz, pen, ux, uz) { if (pen > HIT.pen || !HIT.on) { HIT.on = true; HIT.nx = nx; HIT.nz = nz; HIT.pen = pen; HIT.ux = ux; HIT.uz = uz; } }
// push P out of a box (centre cx, cz, unit heading ux, uz, half length L, half width Wd); returns how far along its axis P is
// (or NaN when they do not touch). vx, vz: the box's own velocity
function pushOut(P, r, cx, cz, ux, uz, L, Wd, vx, vz) {
  const dx = P.x - cx, dz = P.z - cz, al = dx * ux + dz * uz, W = WALK;
  if (P === W.P && W.mode !== 'walk') {   // box against box: the shallowest of the four axes is the way out
    const S = RIDE_SPEC[W.mode], hx = Math.cos(P.th), hz = Math.sin(P.th), a = S.len / 2, b = S.w / 2;
    let best = 1e9, nx = 0, nz = 0;
    for (let k = 0; k < 4; k++) {
      const kx = k === 0 ? hx : k === 1 ? -hz : k === 2 ? ux : -uz, kz = k === 0 ? hz : k === 1 ? hx : k === 2 ? uz : ux;
      const d = dx * kx + dz * kz, ra = a * Math.abs(hx * kx + hz * kz) + b * Math.abs(hz * kx - hx * kz), rb = L * Math.abs(ux * kx + uz * kz) + Wd * Math.abs(uz * kx - ux * kz);
      const o = ra + rb - Math.abs(d); if (o <= 0) return NaN;
      if (o < best) { best = o; const sg = d >= 0 ? 1 : -1; nx = kx * sg; nz = kz * sg; }
    }
    P.x += nx * (best + 0.01); P.z += nz * (best + 0.01); hitRec(nx, nz, best, vx, vz); return al;
  }
  const b = -dx * uz + dz * ux, ca = clamp(al, -L, L), cb = clamp(b, -Wd, Wd), da = al - ca, db = b - cb, d = Math.hypot(da, db);
  if (d >= r) return NaN;
  let na, nb; if (d < 1e-4) { if (L - Math.abs(al) < Wd - Math.abs(b)) { na = Math.sign(al) || 1; nb = 0; } else { na = 0; nb = Math.sign(b) || 1; } } else { na = da / d; nb = db / d; }
  const push = r - d + 0.01, wx = na * ux - nb * uz, wz = na * uz + nb * ux; P.x += wx * push; P.z += wz * push;
  if (P === W.P) hitRec(wx, wz, push, vx, vz);
  return al;
}
function carPush(P, r) {   // traffic is solid, and so is anything you left parked; a bus or car that runs into you stops
  const far = P === WALK.P && WALK.mode !== 'walk' ? 10 : 8, now = performance.now();
  for (const pk of WALK.parked) {
    if (Math.abs((pk.y || 0) - (P.y || 0)) > 1.5 || Math.abs(pk.x - P.x) > far || Math.abs(pk.z - P.z) > far) continue;
    pushOut(P, r, pk.x, pk.z, Math.cos(pk.th), Math.sin(pk.th), pk.len / 2, pk.w / 2, 0, 0);
  }
  const BA = BUSES && BUSES.im.visible ? BUSES.act : null;
  if (BA && !WALK.ride && (P.y || 0) < 3.4) for (let q = 0; q < BA.length; q += 5) {   // the 12 m Janmarg buses (2.6 m wide)
    const bx = BA[q + 1], bz = BA[q + 2]; if (Math.abs(bx - P.x) > 8 + far || Math.abs(bz - P.z) > 8 + far) continue;
    const tr = BA[q], al = pushOut(P, r, bx, bz, BA[q + 3], BA[q + 4], 6.05, 1.3, tr.vx || 0, tr.vz || 0);
    if (P === WALK.P && al === al && al > -3.5) tr.touch = now;   // touched you with its front or side: it stops (not when you hit its back)
  }
  const KT = KNK.train;   // the Atal Express round Kankaria: solid, and it stands still while it touches you
  if (KT && KT.cars[0].x !== undefined && (P.y || 0) < 2.6 && Math.abs(KNK.C[0] - P.x) < 420 && Math.abs(KNK.C[1] - P.z) < 420)
    for (const c of KT.cars) { if (Math.abs(c.x - P.x) > far || Math.abs(c.z - P.z) > far) continue; const al = pushOut(P, r, c.x, c.z, c.hx, c.hz, c.len / 2, c.w / 2, c.vx, c.vz); if (P === WALK.P && al === al) KT.touch = now; }
  const T = TRAF; if (!T || !T.shown) return;
  for (const c of T.cars) {
    if (c.dead || Math.abs(c.x - P.x) > far || Math.abs(c.z - P.z) > far) continue;
    const al = pushOut(P, r, c.x, c.z, c.hx, c.hz, c.len / 2, c.w / 2, c.v * c.hx, c.v * c.hz);
    if (P === WALK.P && al === al && al > -c.len * 0.3) { c.touch = now; c.v = Math.min(c.v, 0.5); }
  }
}

// ---- on the cycle: the sitting clip, leaned forward, with two-bone IK putting the feet on the pedals and the hands
// on the grips. A bone is turned in world space so its child joint lands where wanted.
const _ia = new THREE.Vector3(), _ib = new THREE.Vector3(), _ic = new THREE.Vector3(), _it = new THREE.Vector3(), _ik = new THREE.Vector3(),
  _iq = new THREE.Quaternion(), _ip = new THREE.Quaternion(), _iu = new THREE.Vector3(), _iv = new THREE.Vector3(), _ir = new THREE.Quaternion();
// in the air: thighs forward and knees bent with the height off the ground (k 0..1), a little lean; less of a tuck at a run
function airPose(C, k, run) {
  if (k <= 0.001) return;
  if (!C.rig) C.rig = {};
  const g = (n) => { if (!(n in C.rig)) { const bn = chBone(C.model, n); C.rig[n] = bn ? C.obj.getObjectByName(bn) : null; } return C.rig[n]; };
  const H = WALK.holder; H.updateMatrixWorld(true); _pl.set(0, 0, 1).transformDirection(H.matrixWorld);
  const e = k * k * (3 - 2 * k), t = run ? 0.55 : 1;
  const ab = g('Abdomen'); if (ab) { _iq.setFromAxisAngle(_pl, -0.12 * e); boneWorldTurn(ab, _iq); }
  for (const sd of ['L', 'R']) {
    const up = g('UpperLeg' + sd), lo = g('LowerLeg' + sd); if (!up || !lo) continue;
    _iq.setFromAxisAngle(_pl, 0.62 * e * t * (sd === 'L' ? 1 : 0.8)); boneWorldTurn(up, _iq);
    _iq.setFromAxisAngle(_pl, -1.15 * e * t * (sd === 'L' ? 1 : 0.85)); boneWorldTurn(lo, _iq);
  }
}
function boneWorldTurn(b, q) {   // apply world-space rotation q to bone b
  b.parent.getWorldQuaternion(_ip);
  _ir.copy(_ip).invert().multiply(q).multiply(_ip);
  b.quaternion.premultiply(_ir); b.updateMatrixWorld(true);
}
function boneAim(b, from, cur, want) {   // turn b about its joint `from` so the point `cur` moves towards `want`
  _iu.subVectors(cur, from).normalize(); _iv.subVectors(want, from).normalize();
  _iq.setFromUnitVectors(_iu, _iv); boneWorldTurn(b, _iq);
}
function ik2(a, b, c, target, pole) {   // a: upper bone, b: lower bone, c: the end (wrist / ankle), all Object3Ds
  a.getWorldPosition(_ia); b.getWorldPosition(_ib); c.getWorldPosition(_ic);
  const la = _ia.distanceTo(_ib), lb = _ib.distanceTo(_ic);
  _it.subVectors(target, _ia); const d = clamp(_it.length(), Math.abs(la - lb) + 1e-3, (la + lb) * 0.999); _it.normalize();
  const ca = clamp((la * la + d * d - lb * lb) / (2 * la * d), -1, 1), sa = Math.sqrt(1 - ca * ca);
  _iu.copy(pole).addScaledVector(_it, -pole.dot(_it)).normalize();                 // bend direction, square to the reach
  _ik.copy(_ia).addScaledVector(_it, la * ca).addScaledVector(_iu, la * sa);       // where the knee / elbow goes
  boneAim(a, _ia, _ib, _ik);
  b.getWorldPosition(_ib); c.getWorldPosition(_ic);
  _iv.copy(_ia).addScaledVector(_it, d);
  boneAim(b, _ib, _ic, _iv);
}
// Adjust only the supporting leg on raised or lowered terrain after mocap.
const supportTarget=new THREE.Vector3(), supportPole=new THREE.Vector3(), supportHip=new THREE.Vector3();
const shoeOrientation=new THREE.Quaternion(), shinOrientation=new THREE.Quaternion();
const solePosition=new THREE.Vector3(), shoeAxis=new THREE.Vector3(), shoePitch=new THREE.Quaternion();
function plantOnSlope(actor,p) {
  const here=groundAt(p.x,p.z,p.y);
  const gx=groundAt(p.x+.4,p.z,p.y)-groundAt(p.x-.4,p.z,p.y);
  const gz=groundAt(p.x,p.z+.4,p.y)-groundAt(p.x,p.z-.4,p.y);
  if (Math.abs(gx)+Math.abs(gz)<.003) return;
  // updateMatrixWorld also refreshes the shoe's attached inverse bind matrix.
  actor.root.updateWorldMatrix(true,false);
  actor.root.updateMatrixWorld(true);
  const info=CHAR.info[actor.model], ankleHeight=info.footY*info.S;
  for (const {upper,lower,ankle,soles,shoe} of actor.groundLegs) {
    ankle.getWorldPosition(supportTarget);
    const surface=groundAt(supportTarget.x,supportTarget.z,p.y);
    if (Math.abs(surface-here)>.48) continue;
    let delta=surface-p.y, support=1;
    ankle.getWorldQuaternion(shoeOrientation);
    if (soles?.length) {
      const clearance=()=>{
        let lowest=Infinity;
        for (const i of soles) {
          shoe.getVertexPosition(i,solePosition).applyMatrix4(shoe.matrixWorld);
          const floor=groundAt(solePosition.x,solePosition.z,p.y);
          if (Math.abs(floor-here)<.48) lowest=Math.min(lowest,solePosition.y-floor);
        }
        return lowest;
      };
      const initial=clearance();
      if (initial>.035) continue;
      support=1-THREE.MathUtils.smoothstep(initial,.004,.035);
      const grade=(gx*Math.cos(p.th)+gz*Math.sin(p.th))/.8;
      if (Math.abs(grade)<1) {
        shoeAxis.set(-Math.sin(p.th),0,Math.cos(p.th));
        shoePitch.setFromAxisAngle(shoeAxis,clamp(Math.atan(grade),-.46,.46)*support);
        shoeOrientation.premultiply(shoePitch);
        ankle.parent.getWorldQuaternion(shinOrientation);
        ankle.quaternion.copy(shinOrientation.invert().multiply(shoeOrientation));
        ankle.updateMatrixWorld(true);
      }
      delta=clamp(.004-clearance(),-.020,.20)*support;
    } else {
      const lift=supportTarget.y-p.y-ankleHeight;
      support=1-THREE.MathUtils.smoothstep(lift,.025,.095);
      if (!support || Math.abs(delta)>.28) continue;
      delta=clamp(delta,-.075,.135)*support;
    }
    if (Math.abs(delta)<.001) continue;
    upper.getWorldPosition(supportHip);
    lower.getWorldPosition(supportPole);
    supportPole.sub(supportHip).normalize();
    supportTarget.y+=delta;
    ik2(upper,lower,ankle,supportTarget,supportPole);
    ankle.parent.getWorldQuaternion(shinOrientation);
    ankle.quaternion.copy(shinOrientation.invert().multiply(shoeOrientation));
  }
}
const _pw = new THREE.Vector3(), _pp = new THREE.Vector3(), _pl = new THREE.Vector3(), _pm = new THREE.Matrix4();
// where hands and feet go on each ride (bike frame: +x forward, y up, z right); lean tips the upper body forward
// (scooter and rickshaw, from tools/vehicles_blender.py: the scooter's seat top 0.8 m from x -0.74 to -0.1, floorboard
// 0.33 m, grips at x 0.44, 1.04 m up, 0.33 m out; the rickshaw's driver's seat top 0.68 m from x 0.3 to 0.6, footwell
// floor 0.36 m, grips at x 0.68, 1.04 m up, 0.27 m out.) hip: where a Mixamo body's hip joints go, feet: ankles, grip: wrists
const RIDE_POSE = { cycle: { lean: 0.27, grip: [CYC.grip[0] - 0.03, CYC.grip[1] + 0.02, CYC.grip[2]], feet: null, hip: [-0.21, CYC.seat[1] + 0.09],
    mx: { grip: [CYC.grip[0] - 0.05, CYC.grip[1] + 0.03, CYC.grip[2] - 0.01], feet: null, lean: [0.26, 0.45] } },
  scooter: { lean: 0.3, grip: [0.36, 1.04, 0.3], feet: [0.12, 0.37, 0.12], hip: [-0.27, 0.9], mx: { grip: [0.41, 0.995, 0.31], feet: [0.21, 0.42, 0.14], lean: [0.1, 0.3] } },
  auto: { lean: 0.06, grip: [0.67, 1.05, 0.27], feet: [0.8, 0.39, 0.13], hip: [0.43, 0.8], mx: { grip: [0.64, 0.985, 0.26], feet: [0.97, 0.44, 0.16], lean: [0.04, 0.25] } } };
function ridePose(C, mode, crank) {
  const RP = RIDE_POSE[mode]; if (!RP) return;
  const g = (n) => { if (!(n in C.rig)) { const b = chBone(C.model, n); C.rig[n] = b ? C.obj.getObjectByName(b) : null; } return C.rig[n]; };
  if (!C.rig) C.rig = {};
  const H = WALK.holder; H.updateMatrixWorld(true);
  const toW = (x, y, z, out) => out.set(x, y, z).applyMatrix4(H.matrixWorld);
  // lean the upper body forward (about the bike's lateral axis)
  _pl.set(0, 0, 1).transformDirection(H.matrixWorld);
  // a Mixamo body has no sitting clip and longer legs than the Quaternius people the ride poses were made for: it leans
  // less (its standing idle is already braced), keeps its head level, and puts its feet further forward
  const mx = !!CH_MIXAMO[C.model], I = CHAR.info[C.model], MX = mx && RP.mx;
  let lean = RP.lean * (mx ? 0.3 : 1);
  const ab = g('Abdomen');
  if (MX && ab) {   // lean from the waist just enough that the hands reach the grips with the elbows still bent
    const ua = g('UpperArmR'), la = g('LowerArmR'), pa = g('PalmR');
    if (ua && la && pa) {
      ua.getWorldPosition(_ia); la.getWorldPosition(_ib); pa.getWorldPosition(_ic); ab.getWorldPosition(_it);
      const arm = _ia.distanceTo(_ib) + _ib.distanceTo(_ic), up = _ia.distanceTo(_it);
      toW(MX.grip[0], MX.grip[1], MX.grip[2], _pp);
      const d = _ia.distanceTo(_pp), over = d - arm * 0.86;   // shoulder to grip, against 86% of the arm's length
      lean = clamp(MX.lean[0] + Math.max(0, over) / Math.max(0.2, up), MX.lean[0], MX.lean[1]);
      // a short rider (the women are 10 cm shorter) still out of reach at the most lean slides forward on the seat, eased
      const rest = Math.max(0, over - (MX.lean[1] - MX.lean[0]) * up);
      if (C.seatX == null) C.seatX = C.root.position.x;
      const f0 = C.seatF || 0, want = clamp(rest > 0.002 ? f0 + rest : f0 - 0.002, 0, 0.12);   // settles where the reach just suffices
      C.seatF = f0 + (want - f0) * 0.25;
      C.root.position.x = C.seatX + C.seatF; C.root.updateMatrixWorld(true);
    }
  }
  if (ab) { _iq.setFromAxisAngle(_pl, -lean); boneWorldTurn(ab, _iq); }
  if (mx) { const nk = g('Neck'); if (nk) { _iq.setFromAxisAngle(_pl, lean * 0.85 + (MX ? 0.04 : 0.12)); boneWorldTurn(nk, _iq); } }
  const reach = mx && !MX ? Math.max(0, I.hipY * I.S - 0.684) : 0;   // how much longer the legs are than the poses assume
  // feet on the pedals: the left crank is opposite the right one
  _pw.set(1, 0, 0).transformDirection(H.matrixWorld);   // forward: knees point this way
  for (const [sd, ph] of [['L', crank + Math.PI], ['R', crank]]) {
    const up = g('UpperLeg' + sd), lo = g('LowerLeg' + sd), end = g('LowerLeg' + sd + '_end'), foot = g('Foot' + sd); if (!up || !lo || !end) continue;
    const zs = sd === 'L' ? -0.15 : 0.15;   // which side the model's left / right leg is on
    const FT = MX ? MX.feet : RP.feet;
    if (FT) toW(FT[0] + reach * 0.9, FT[1], Math.sign(zs) * FT[2], _pp);   // feet on the floorboard
    else { const px = CYC.bb[0] + Math.sin(ph) * CYC.crank, py = CYC.bb[1] - Math.cos(ph) * CYC.crank; toW(px - 0.03, py + 0.07, zs, _pp); }
    _iu.copy(_pw).addScaledVector(_pl, zs * 0.4);
    ik2(up, lo, end, _pp, _iu.clone().normalize());
    if (foot) { end.getWorldPosition(_ic); foot.parent.updateMatrixWorld(true); _pm.copy(foot.parent.matrixWorld).invert(); foot.position.copy(_ic.applyMatrix4(_pm)); foot.updateMatrixWorld(true); }
  }
  // hands on the grips, elbows out and back
  for (const sd of ['L', 'R']) {
    const up = g('UpperArm' + sd), lo = g('LowerArm' + sd), end = g('Palm' + sd); if (!up || !lo || !end) continue;
    const zs = sd === 'L' ? -1 : 1;
    const GR = MX ? MX.grip : RP.grip;
    toW(GR[0], GR[1], zs * GR[2], _pp);
    // elbows: a Mixamo rider's point down and back, a little out (not winged out sideways)
    if (mx) _iu.copy(_pl).multiplyScalar(zs * 0.45).addScaledVector(_pw, -0.55).addScaledVector(_by, -0.8).normalize();
    else _iu.copy(_pl).multiplyScalar(zs).addScaledVector(_pw, -0.6).addScaledVector(_by, -0.3).normalize();
    ik2(up, lo, end, _pp, _iu);
    if (MX) gripHand(C, sd, _pw);
  }
}
// a Mixamo hand on a handlebar grip: the palm turned down onto it, the fingers curled round it, the thumb under it
const _gn = new THREE.Vector3(), _gf = new THREE.Vector3(), _ga = new THREE.Vector3(), _gq = new THREE.Quaternion(), _gd = new THREE.Vector3(0, -1, 0);
function gripHand(C, sd, fwd) {
  const S = sd === 'L' ? 'Left' : 'Right', hand = C.obj.getObjectByName(`mixamorig${S}Hand`); if (!hand) return;
  if (!C.palm) C.palm = {};
  if (!C.palm[sd]) {   // the palm's normal in the hand's own frame, from the rest (T) pose, where palms face down
    const t = CHAR.tpl[C.model].getObjectByName(`mixamorig${S}Hand`); t.updateWorldMatrix(true, false);
    C.palm[sd] = new THREE.Vector3(0, -1, 0).applyQuaternion(t.getWorldQuaternion(new THREE.Quaternion()).invert());
  }
  hand.updateWorldMatrix(true, false);
  _gn.copy(C.palm[sd]).applyQuaternion(hand.getWorldQuaternion(_gq)).normalize();
  _gq.setFromUnitVectors(_gn, _gd); boneWorldTurn(hand, _gq);                  // palm down
  const mid1 = C.obj.getObjectByName(`mixamorig${S}HandMiddle1`), mid2 = C.obj.getObjectByName(`mixamorig${S}HandMiddle2`);
  if (mid1 && mid2) {                                                           // fingers pointing forward and in, along the grip's line
    mid1.getWorldPosition(_ia); hand.getWorldPosition(_ib); _gf.subVectors(_ia, _ib).setY(0).normalize();
    _ga.copy(fwd).setY(0).normalize(); _gq.setFromUnitVectors(_gf, _ga); boneWorldTurn(hand, _gq);
  }
  hand.updateWorldMatrix(true, true);
  _gn.copy(C.palm[sd]).applyQuaternion(hand.getWorldQuaternion(_gq)).normalize();
  for (const f of ['Index', 'Middle', 'Ring', 'Pinky', 'Thumb']) for (let j = 1; j <= 3; j++) {
    const b = C.obj.getObjectByName(`mixamorig${S}Hand${f}${j}`), c = C.obj.getObjectByName(`mixamorig${S}Hand${f}${j + 1}`); if (!b || !c) continue;
    b.getWorldPosition(_ia); c.getWorldPosition(_ib); _gf.subVectors(_ib, _ia).normalize();
    _ga.crossVectors(_gf, _gn).normalize(); if (_ga.lengthSq() < 1e-6) continue;
    _gq.setFromAxisAngle(_ga, f === 'Thumb' ? 0.35 : j === 1 ? 0.95 : 1.15); boneWorldTurn(b, _gq);   // each joint bends towards the palm
  }
}

// ---- the people around you: in walk mode the nearest pedestrians become animated people (the rest stay figures)
const _pfr = new THREE.Frustum(), _pfm = new THREE.Matrix4(), _pfs = new THREE.Sphere(new THREE.Vector3(), 1.3);
const PEDPOOL = { list: [], men: LITE ? 8 : 24, women: LITE ? 6 : 18 };   // up to 42 people at a time (beyond ~20 m in their light copies); idle ones are reused
function pedPoolRelease() { for (const C of PEDPOOL.list) { if (C.ped) C.ped.skin = null; C.ped = null; C.root.visible = false; sayDrop(C); chUpright(C); } }
function stepPedPool(dt) {
  if (!PEDS || !PEDS.shown || CHAR.state !== 2) { pedPoolRelease(); return; }
  const F = walkFocus(), near = [];
  for (const p of PEDS.list) { const d = (p.x - F.x) ** 2 + (p.z - F.z) ** 2; if (d < 3600 && !MKC.busy(p.x, p.z)) near.push([d, p]); }
  near.sort((a, b) => a[0] - b[0]);
  const want = new Set(); let nm = 0, nw = 0;
  for (const [, p] of near) { const w = !p.pants; if (w ? nw < PEDPOOL.women : nm < PEDPOOL.men) { want.add(p); if (w) nw++; else nm++; } }
  for (const C of PEDPOOL.list) if (C.ped && !want.has(C.ped)) { C.ped.skin = null; C.ped = null; C.root.visible = false; sayDrop(C); chUpright(C); }
  for (const p of want) {
    if (p.skin) continue;
    if (p.hh == null) p.hh = Math.random();
    const h = p.hh, outfit = p.pants ? (h < 0.32 ? 'shirt' : h < 0.6 ? 'tshirt' : h < 0.78 ? 'kurta' : h < 0.92 ? 'office' : 'suit') : (h < 0.55 ? 'saree' : h < 0.85 ? 'salwar' : 'western');
    // which body: the man in a suit only for suits; shirts, T-shirts and kurtas on the other men; any body for the women
    const crowd = !p.pants ? CROWD.women : outfit === 'suit' ? ['ch33'] : outfit === 'kurta' ? CROWD.men : CROWD.men.filter((m) => m !== 'ch33');
    const native = CHAR.info[crowd[0]] ? crowd[Math.floor(h * 7919) % crowd.length] : CH_OUTFIT[outfit].m;
    const resident = CHAR.info[RESIDENT_MODEL] && (outfit === 'shirt' || outfit === 'office') && (h * 67) % 1 < .26
      && PEDPOOL.list.filter(c => c.model === RESIDENT_MODEL && c.ped).length < 3;
    const model = resident ? RESIDENT_MODEL : native;
    let C = PEDPOOL.list.find((c) => !c.ped && c.model === model);
    if (!C) { if (PEDPOOL.list.length >= 60) continue; C = makeChar({ outfit, model }); C.root.visible = false; scene.add(C.root); PEDPOOL.list.push(C); warmUp(C.root); }
    // a Mixamo body keeps its own top for about a third of the people and its own trousers for about a quarter: the rest
    // are recoloured, so seven bodies make a varied crowd
    const own = C.mx ? [(h * 31) % 1 < 0.33, (h * 17) % 1 < 0.25] : [false, false];
    const look = { outfit, topC: own[0] ? null : p.shirt, botC: own[1] ? null : p.pants ? (outfit === 'kurta' ? '#ece6d8' : p.pants) : AV_BOT[(h * 53 | 0) % AV_BOT.length],
      skin: (h * 97 | 0) % 4, hairc: (h * 13) % 1 < 0.12 ? 3 : (h * 7) % 1 < 0.2 ? 1 : 0 };
    // Indian clothes on the Mixamo bodies: white or coloured kurtas over pyjama or jeans; sarees with a contrasting blouse
    // and a gold or coloured border; kameez with salwar and dupatta
    const tone = (k) => AV_TOP[(h * k | 0) % AV_TOP.length];
    if (outfit === 'kurta') Object.assign(look, { wear: 'kurta', topC: (h * 23) % 1 < 0.45 ? '#f1ece0' : p.shirt, botC: (h * 29) % 1 < 0.5 ? '#ece6d8' : null });
    else if (outfit === 'saree') Object.assign(look, { wear: 'saree', topC: p.shirt, botC: tone(41), borderC: (h * 43) % 1 < 0.6 ? '#c9a227' : tone(59) });
    else if (outfit === 'salwar') Object.assign(look, { wear: 'salwar', topC: p.shirt, botC: (h * 47) % 1 < 0.5 ? '#ece6d8' : tone(53), dupC: tone(61) });
    chLook(C, look);
    const jaw=2*((h*211)%1)-1, cheeks=2*((h*373)%1)-1;
    for (const mat of C.mx?.skin || []) mat.userData.mx.uFaceShape.value.set(jaw,cheeks);
    if(C.head) C.head.scale.set(1+.040*jaw,1+.027*cheeks,1-.022*jaw);
    C.stature=.96+.084*((h*103)%1);
    C.buildScale = .92 + ((h * 19) % 1) * .17;
    C.ped = p; p.skin = C; C.root.visible = true; C.idleT = 0; C.face = undefined; C.look = 0;
  }
  const W = WALK, P = W.P, onFoot = W.on && !W.ride && W.mode === 'walk';
  pcam.updateMatrixWorld(); _pfm.multiplyMatrices(pcam.projectionMatrix, pcam.matrixWorldInverse); _pfr.setFromProjectionMatrix(_pfm);
  for (const C of PEDPOOL.list) {
    if (!C.ped) { if (C.say) sayDrop(C); continue; }
    const p = C.ped, f = p.fa, sc = p.sc * (f >= 1 ? 1 : 0.2 + 0.8 * f * f * (3 - 2 * f));
    if (p.dead) { pedDeadPose(C, p, dt); continue; }
    const rx = P.x - p.x, rz = P.z - p.z, d = Math.hypot(rx, rz) || 1e-3;
    // someone who was bumped stops and turns to face you while they tell you off; otherwise they face where they walk
    let fy = Math.atan2(p.rz, p.rx);
    if (p.bumpT > 0) fy = Math.atan2(rz, rx);
    C.face = C.face === undefined ? fy : lerpAng(C.face, fy, Math.min(1, dt * (p.bumpT > 0 ? 6 : 12)));
    C.root.position.set(p.x, p.y, p.z); C.root.rotation.y = -C.face; const height = (.94 + (sc-1)*.5)*C.stature; C.root.scale.set(height*C.buildScale, height, height*C.buildScale);
    // off screen: not drawn, and its animation waits (the time it missed is caught up in one step when it comes back)
    _pfs.center.set(p.x, p.y + 0.9, p.z); const seen = _pfr.intersectsSphere(_pfs);
    if (C.root.visible !== seen) C.root.visible = seen;
    if (!seen) { C.acc = (C.acc || 0) + dt; if (p.bumpT > 0) p.bumpT -= dt; if (p.bumpCd > 0) p.bumpCd -= dt; if (C.say) sayDrop(C); continue; }
    // beyond ~20 m: the light copy, its animation stepped every other frame (with hysteresis, so nobody flickers)
    const lod = C.lod === 1 ? (d < 18 ? 0 : 1) : d > 22 ? 1 : 0; if (lod !== C.lod) { C.lod = lod; chVis(C); }
    chMove(C, p.mode === 2 || p.bumpT > 0 ? 0 : p.cv, dt, 0.25);
    if (C.lod === 1) { C.acc = (C.acc || 0) + dt; if ((C.tick = !C.tick)) { C.mixer.update(Math.min(C.acc, 1)); C.acc = 0; } } else { C.mixer.update(Math.min(1, dt + (C.acc || 0))); C.acc = 0; }
    // passers-by glance at you: the head follows you while you are close and not behind them
    let want = 0;
    if (onFoot && d < 6.5 && Math.abs(P.y - p.y) < 2) {
      const rel = wmod(Math.atan2(rz, rx) - C.face + Math.PI, Math.PI * 2) - Math.PI;   // + = to their left (map angle)
      if (Math.abs(rel) < 1.95) want = clamp(-rel, -1.15, 1.15);
    }
    C.look += (want - C.look) * Math.min(1, dt * 5);
    chTurnHead(C, C.look);
    if (p.bumpT > 0) p.bumpT -= dt;
    if (p.bumpCd > 0) p.bumpCd -= dt;
    if (C.say) sayPlace(C, p, dt);
  }
}
// ---- what people say when you walk into them: a speech bubble over their head
const SAY_LINES = ['Hey, watch out!', 'Arre, dhyaan thi!', 'Oye, dekh ke chalo!', 'Bhai, jara jo ne!', 'Watch where you are going!', 'Arre arre, dhire!'];
const _sv = new THREE.Vector3();
function pedBump(p) {
  if (!p.skin || (p.bumpCd || 0) > 0) return;
  p.bumpT = 2.4; p.bumpCd = 4.5;
  const C = p.skin; if (C.say) sayDrop(C);
  const host = $('npcSay'); if (!host) return;
  const e = document.createElement('div'); e.className = 'say';
  const li = (Math.random() * SAY_LINES.length) | 0;
  e.textContent = SAY_LINES[li]; host.appendChild(e);
  C.say = { e, t: 2.4 };
  sayVoice(C, p, li);
}
// ---- and they say it out loud: each person keeps one of three Indian voices for their gender (audio/say/<voice>_<line>.mp3, ElevenLabs)
const SAY_VO = { m: ['m1', 'm2', 'm3'], f: ['f1', 'f2', 'f3'] };
const SND = { ctx: null, buf: new Map(), last: null };
function prepareAudio() {
  const Audio = window.AudioContext || window.webkitAudioContext;
  if (!SND.ctx && Audio) {
    try { SND.ctx = new Audio(); } catch (_) {}
  }
  return SND.ctx;
}
function sndCtx() {
  const ctx = prepareAudio();
  if (ctx?.state === 'suspended' && performance.now() - (SND.resT || 0) > 1000) { SND.resT = performance.now(); ctx.resume().catch(() => {}); }
  return ctx;
}
function sndClip(name) {
  let b = SND.buf.get(name);
  if (!b) {
    b = fetch(`audio/say/${name}.mp3`).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(r.status)))
      .then((a) => new Promise((ok, no) => sndCtx().decodeAudioData(a, ok, no))).catch(() => null);
    SND.buf.set(name, b);
  }
  return b;
}
// browsers only let a page make sound after a tap or key press: the first one starts the audio and fetches the clips (~430 KB)
function sndUnlock() {
  const c = prepareAudio(); if (!c) return;
  if (c.state !== 'running') { SND.resT = performance.now(); c.resume().catch(() => {}); }
  const s = c.createBufferSource(); s.buffer = c.createBuffer(1, 1, 22050); s.connect(c.destination); s.start();   // iOS wants a sound inside the gesture
  for (const ev of ['pointerdown', 'keydown', 'touchend']) removeEventListener(ev, sndUnlock, true);
  setTimeout(() => { for (const g in SAY_VO) for (const v of SAY_VO[g]) SAY_LINES.forEach((_, i) => sndClip(`${v}_${i}`)); }, 1500);
}
for (const ev of ['pointerdown', 'keydown', 'touchend']) addEventListener(ev, sndUnlock, true);
function sayVoice(C, p, li) {
  const V = SAY_VO[CH_FEM[C.model] ? 'f' : 'm'];
  if (p.vo == null) p.vo = (Math.random() * V.length) | 0;   // the same person always sounds the same
  const name = `${V[p.vo % V.length]}_${li}`;
  SND.last = { name, line: li };
  const ctx = sndCtx(); if (!ctx) return;
  sndClip(name).then((buf) => {
    if (!buf || C.say == null || ctx.state !== 'running') return;
    const s = ctx.createBufferSource(), g = ctx.createGain(); s.buffer = buf; g.gain.value = 0.9;
    s.playbackRate.value = 0.97 + ((p.vo * 7 + li) % 5) * 0.015;   // a touch of variety between people sharing a voice
    s.connect(g); let out = g;
    if (ctx.createStereoPanner) {   // from the side of the screen they are on
      _sv.set(p.x, (p.y || 0) + 1.6, p.z).project(pcam);
      const pn = ctx.createStereoPanner(); pn.pan.value = clamp(_sv.x * 0.6, -0.6, 0.6); g.connect(pn); out = pn;
    }
    out.connect(ctx.destination); s.start();
  });
}
function sayPlace(C, p, dt) {
  const S = C.say; S.t -= dt; if (S.t <= 0 || !WALK.on) { sayDrop(C); return; }
  if (C.head) { C.head.getWorldPosition(_sv); _sv.y += 0.42; } else _sv.set(p.x, p.y + 2.1, p.z);   // just over their head
  _sv.project(pcam);
  const vis = _sv.z < 1 && Math.abs(_sv.x) < 1.2 && Math.abs(_sv.y) < 1.2;
  S.e.style.opacity = vis ? Math.min(1, S.t / 0.35, (2.4 - S.t) / 0.15 + 0.2) : 0;
  // kept on screen: on a narrow (portrait) screen someone at the edge would have their words cut off
  const hw = (S.w || (S.w = S.e.offsetWidth)) / 2 + 10, sx = clamp((_sv.x + 1) / 2 * VW(), hw, Math.max(hw, VW() - hw));
  S.e.style.transform = `translate(${sx.toFixed(1)}px,${((1 - _sv.y) / 2 * VH()).toFixed(1)}px) translate(-50%,-100%)`;
}
function sayDrop(C) { if (C.say) { C.say.e.remove(); C.say = null; } }
// people are solid: you can't walk through them, and walking into one at more than a stroll gets a reaction
function pedPush(P, r) {
  const PR = 0.3;
  if (MKC.ppl) for (const e of MKC.ppl.list) {   // the market's people: customers at the counters (diners are on solid chairs, cooks inside the stalls)
    if (e.k === 'eat' || !e.H) continue;
    const q = e.H.position; if (Math.abs(q.y - (P.y || 0)) > 1.2) continue;
    let nx = P.x - q.x, nz = P.z - q.z; const d = Math.hypot(nx, nz), rr = r + PR;
    if (d >= rr) continue;
    if (d < 1e-4) { nx = Math.cos(P.th); nz = Math.sin(P.th); } else { nx /= d; nz /= d; }
    P.x += nx * (rr - d + 1e-3); P.z += nz * (rr - d + 1e-3);
  }
  const L = PEDS && PEDS.shown ? PEDS.list : null; if (!L) return;
  const W = WALK;
  for (const C of PEDPOOL.list) {
    const p = C.ped; if (!p || p.dead || Math.abs(p.y - (P.y || 0)) > 1.2) continue;
    let nx = P.x - p.x, nz = P.z - p.z; const d = Math.hypot(nx, nz), rr = r + PR;
    if (d >= rr) continue;
    if (d < 1e-4) { nx = Math.cos(P.th); nz = Math.sin(P.th); } else { nx /= d; nz /= d; }
    const sv = Math.sign(P.v) || 1, front = (Math.cos(P.th) * -nx + Math.sin(P.th) * -nz) * sv > 0.3;
    if (P === W.P && W.mode !== 'walk' && front && Math.abs(P.v) > 2.2) {   // run down: through them, a little slower
      pedDown(p, W.mode === 'cycle' ? 'knock' : 'kill', Math.cos(P.th) * sv, Math.sin(P.th) * sv);
      P.v *= W.mode === 'auto' ? 0.8 : 0.65; continue;
    }
    P.x += nx * (rr - d + 1e-3); P.z += nz * (rr - d + 1e-3);
    if (Math.abs(P.v) > 0.9 && front) pedBump(p);
  }
}
// ---- GTA-style pop-ups: the area you walk into, the vehicle you get on
let popT = 0;
function hudPop(text, kind) { const e = $('wkPop'); if (!e || !text) return; e.textContent = text; e.className = 'show ' + kind; popT = 3.6; }

// ---- avatar picker
function openAvatar() { if (eatHold()) { toast('Pehla jamvanu puru karo, pachhi look badlo'); return; } WALK.panel = true; $('avPanel').classList.add('show'); renderAvatarPanel(); if (document.pointerLockElement) document.exitPointerLock(); }
function closeAvatar() { const W = WALK; if (W.panel) W.yaw = Math.atan2(-Math.cos(W.P.th), -Math.sin(W.P.th)); W.panel = false; $('avPanel').classList.remove('show'); }
function renderAvatarPanel() {
  const pf = ACC.pf, el = $('avPanel');
  const opts = (key, dict) => Object.entries(dict).map(([k, v]) => `<button class="opt${pf[key] === k ? ' on' : ''}" data-k="${key}" data-v="${k}">${v}</button>`).join('');
  // the first swatch on a row (a slash) keeps that part as the body was made
  const sw = (key, list, own) => (own ? `<button class="sw own${pf[key] === -1 ? ' on' : ''}" data-k="${key}" data-i="-1" title="As it comes"></button>` : '')
    + list.map((c, i) => `<button class="sw${pf[key] === i ? ' on' : ''}" data-k="${key}" data-i="${i}" style="background:${c}"></button>`).join('');
  const lk = avLook(pf), wr = avWear(pf), looks = (ks) => ks.map((k) => `<button class="opt${lk === k ? ' on' : ''}" data-k="look" data-v="${k}">${AV_LOOK[k][1]}</button>`).join('');
  el.innerHTML = `<div class="hd">Who's out in Amdavad today?</div>
    <label>Name<input id="avName" maxlength="20" placeholder="Your name" value="${(pf.name || '').replace(/"/g, '&quot;')}"></label>
    <div class="row"><span>Him</span><div>${looks(AV_LOOK_M)}</div></div>
    <div class="row"><span>Her</span><div>${looks(AV_LOOK_F)}</div></div>
    <div class="row"><span>Wear</span><div>${Object.entries(AV_LOOK_F.includes(lk) ? AV_WEAR_F : AV_WEAR_M).map(([k, v]) => `<button class="opt${wr === k ? ' on' : ''}" data-k="wear" data-v="${k}">${v}</button>`).join('')}</div></div>
    <div class="row"><span>${{ saree: 'Saree', kurta: 'Kurta', salwar: 'Kameez' }[wr] || 'Top'}</span><div>${sw('top', AV_TOP, true)}</div></div>
    <div class="row"><span>${{ saree: 'Blouse', kurta: 'Pyjama', salwar: 'Salwar & dupatta' }[wr] || 'Bottom'}</span><div>${sw('bot', AV_BOT2, true)}</div></div>
    <div class="row"><span>Skin</span><div>${sw('skin', AV_SKIN, true)}</div></div>
    <div class="row"><span>Hair</span><div>${sw('hairc', CH_HAIR, true)}</div></div>
    <div class="row"><span>Scooter</span><div>${sw('scoot', ['#c0392b', '#2980b9', '#f4f1ea', '#151515', '#f1c40f'])}</div></div>
    <button class="go" id="avGo">Start exploring</button>
    <div class="acct">${ACC.clerk ? (ACC.user ? `Signed in as <b>${ACC.user.firstName || ACC.user.username || 'you'}</b> · saved to your account` : `<a href="#" id="avSign">Sign in</a> to keep your avatar on every device`) : 'Playing as a guest · saved on this device'}<br><a href="/privacy.html" target="_blank" rel="noopener">Privacy</a></div>`;
  el.querySelectorAll('button[data-k]').forEach((b) => (b.onclick = () => {
    const k = b.dataset.k; pf[k] = b.dataset.v !== undefined ? b.dataset.v : +b.dataset.i;
    if (k === 'look') pf.outfit = OUTFIT_OF_LOOK[pf.look] || 'shirt';   // the stand-in box person (models still loading) dresses alike
    saveProfile(); rebuildAvatar(); renderAvatarPanel();
  }));
  $('avName').oninput = (e) => { pf.name = e.target.value.slice(0, 20); saveProfile(); walkUI(); };
  $('avGo').onclick = () => { saveProfile(true); closeAvatar(); walkUI(); };
  const s = $('avSign'); if (s) s.onclick = (e) => { e.preventDefault(); ACC.clerk.openSignIn({}); };
}
function walkUI() {
  if (!$('walkHud')) return;
  const W = WALK, R = W.ride;
  cashHud(0); menuLabels();
  $('wkHint').innerHTML = R ? 'Drag / mouse to look around · Scroll zoom · E ' + (R.phase === 'wait' ? 'cancel' : 'get off at a stop')
    : W.mode === 'walk' ? '<b>WASD</b> run · <b>Shift</b> sprint · <b>Click</b> punch · <b>Space</b> jump · ' + (CFG.ride !== false && CFG.vehicles.some((v) => v === 'auto' || v === 'scooter') ? '<b>F</b> get on an auto · ' : '') + '<b>E</b> metro, BRTS, food · '
        + (CFG.ride !== false ? '<b>C</b> cycle · scooter · rickshaw · ' : '') + '<b>M</b> map · <b>Esc</b> menu'
      : '<b>W/S</b> ' + (W.mode === 'cycle' ? 'pedal' : 'throttle') + ' / brake · <b>A/D</b> steer · <b>C</b> ' + (W.mode === 'auto' ? 'back on foot' : 'next ride') + ' · <b>F</b> get off here · <b>Esc</b> menu';
}
// ---- the settings menu (top right): change avatar, profile / sign in, map, quit; everything behind it is blurred
function menuLabels() {
  const b = document.querySelector('#setMenu [data-a=profile]'); if (!b) return;
  const sp = document.createElement('span'), sm = document.createElement('small');
  if (ACC.user) { sp.textContent = 'Profile'; sm.textContent = (ACC.pf && ACC.pf.name) || (ACC.user.primaryEmailAddress && ACC.user.primaryEmailAddress.emailAddress) || 'Your account'; }
  else { sp.textContent = 'Sign in'; sm.textContent = 'Keep your look and your cash'; }
  b.replaceChildren(sp, sm);
}
function resetMenuPanel(menu) {
  menu.classList.remove('editing-graphics', 'showing-credits');
  menu.setAttribute('aria-labelledby', 'setT');
}
function openMenu() {
  const M = $('setMenu'); if (!M) return;
  if (document.pointerLockElement) document.exitPointerLock();
  if (WALK.panel) closeAvatar(); bmClose();
  menuLabels(); keys.clear(); WALK.joy = null; WALK.menu = true; M.classList.add('show');
  const f = M.querySelector('[data-a=resume]'); if (f && !matchMedia('(pointer: coarse)').matches) f.focus();
}
function closeMenu() { const M = $('setMenu'); resetMenuPanel(M); M.classList.remove('show'); WALK.menu = false; }
function quitGame() {   // on foot only (no map to go back to): save, and the title card; with the city map: back to it
  const W = WALK;
  if (ACC.pf) { ACC.pf.last = [Math.round(W.P.x), Math.round(W.P.z)]; saveProfile(true); }
  if (!CFG.start) { exitWalk(); return; }
  W.menu = true; keys.clear(); $('titleCard').classList.add('show');
}
function titleHide() { $('titleCard').classList.remove('show'); WALK.menu = false; }
function initWalkUI() {
  $('walkBtn').onclick = () => enterWalk();
  $('wkGear').onclick = (e) => { e.stopPropagation(); openMenu(); };
  const M = $('setMenu'), form = $('graphicsForm');
  const creditsBack = $('gameCredits').querySelector('[data-back]');
  const editGraphics = bindGraphicsMenu(form, () => {
    const P = WALK.P;
    try { sessionStorage.setItem('amd-graphics-return', JSON.stringify([P.x, P.z, WALK.yaw, WALK.pitch, todName])); } catch {}
    if (ACC.pf) saveProfile();
    const url = new URL(location.href); url.searchParams.delete('hq'); url.searchParams.delete('lq');
    location.replace(url.href);
  }, closeMenu);
  form.querySelector('[data-back]').onclick = () => { resetMenuPanel(M); M.querySelector('[data-a=graphics]').focus(); };
  creditsBack.onclick = () => { resetMenuPanel(M); M.querySelector('[data-a=credits]').focus(); };
  M.addEventListener('click', (e) => { if (e.target === M) closeMenu(); });
  M.querySelector('.x').onclick = () => closeMenu();
  for (const b of M.querySelectorAll('.sm>button')) b.onclick = () => {
    const a = b.dataset.a;
    if (a === 'graphics') { editGraphics(); M.classList.add('editing-graphics'); M.setAttribute('aria-labelledby','graphicsTitle'); form.elements.preset.focus(); return; }
    if (a === 'credits') {
      M.classList.add('showing-credits');
      M.setAttribute('aria-labelledby', 'creditsTitle');
      creditsBack.focus();
      return;
    }
    closeMenu();
    if (a === 'avatar') openAvatar();
    else if (a === 'map') openBigMap();
    else if (a === 'quit') quitGame();
    else if (a === 'profile') {
      if (!ACC.clerk) { toast('Sign-in is not available right now. You play as a guest, saved on this device.'); return; }
      if (ACC.user) ACC.clerk.openUserProfile(); else ACC.clerk.openSignIn({});
    }
  };
  $('tcPlay').onclick = () => titleHide();
  $('wkHit').onpointerdown = (e) => { e.stopPropagation(); punch(); };
  // touch: joystick on the left, buttons on the right, drag anywhere else to look
  const J = $('wkJoy'), K = $('wkKnob'); let jid = null, jc = null;
  J.addEventListener('pointerdown', (e) => { jid = e.pointerId; try { J.setPointerCapture(jid); } catch (_) {} const r = J.getBoundingClientRect(); jc = [r.left + r.width / 2, r.top + r.height / 2]; e.stopPropagation(); });
  J.addEventListener('pointermove', (e) => {
    if (e.pointerId !== jid) return; let dx = (e.clientX - jc[0]) / 50, dy = (e.clientY - jc[1]) / 50; const l = Math.hypot(dx, dy); if (l > 1) { dx /= l; dy /= l; }
    WALK.joy = { x: dx, y: dy }; WALK.runT = l > 0.95; K.style.transform = `translate(${dx * 40}px,${dy * 40}px)`;
  });
  const jend = () => { jid = null; WALK.joy = null; WALK.runT = false; K.style.transform = ''; };
  J.addEventListener('pointerup', jend); J.addEventListener('pointercancel', jend);
  $('wkJump').onpointerdown = (e) => { e.stopPropagation(); WALK.jumpQ = true; };
  $('wkAct').onpointerdown = (e) => { e.stopPropagation(); act(); };
  $('wkRide').onpointerdown = (e) => { e.stopPropagation(); cycleRide(); };
  document.addEventListener('pointerlockchange', () => { WALK.locked = document.pointerLockElement === canvas; });
  document.addEventListener('mousemove', (e) => {
    if (!WALK.on || !WALK.locked) return;
    WALK.yaw -= e.movementX * 0.0026; WALK.pitch = clamp(WALK.pitch + e.movementY * 0.0022, 0.04, 1.3); WALK.lookT = performance.now();
  });
}
function walkPointerDown(e) {
  const W = WALK;
  if (e.pointerType === 'mouse' && W.locked && e.button === 0) { punch(); return; }
  if (e.pointerType === 'mouse' && !W.panel && e.button === 0 && canvas.requestPointerLock) { try { const p = canvas.requestPointerLock(); if (p && p.catch) p.catch(() => {}); } catch (_) {} }
  W.drag = { x: e.clientX, y: e.clientY, id: e.pointerId };
}
function walkPointerMove(e) {
  const W = WALK; if (!W.drag || W.locked || e.pointerId !== W.drag.id) return;
  const dx = e.clientX - W.drag.x, dy = e.clientY - W.drag.y; W.drag.x = e.clientX; W.drag.y = e.clientY;
  W.yaw -= dx * 0.006; W.pitch = clamp(W.pitch + dy * 0.004, 0.04, 1.3); W.lookT = performance.now();
}
function walkWheel(e) {
  const W = WALK, lo = W.ride ? 10 : W.mode === 'walk' ? 2.2 : 3.5, hi = W.ride ? 70 : W.mode === 'walk' ? 14 : 20;
  W.dist = clamp(W.dist * Math.exp(clamp(e.deltaY, -120, 120) * 0.002), lo, hi);
}
function walkKey(e, k) {
  if (WALK.panel && e.target && e.target.id === 'avName') return true;
  if (WALK.menu) { if (k === 'escape') { if ($('titleCard').classList.contains('show')) titleHide(); else closeMenu(); } return true; }
  if (k === 'e') { act(); return true; }
  if (k === 'f') { if (CFG.ride !== false) enterVehicle(); return true; }
  if (k === 'capslock') { WALK.walkT = !WALK.walkT; return true; }
  if (k === 'c') { if (CFG.ride !== false) cycleRide(); return true; }
  if (k === 'q') { skipWait(); return true; }
  if (k === 'x' && JOB.cur) { jobCancel(); return true; }
  if (k === 'escape') { if (bigmap.classList.contains('show')) bigmap.classList.remove('show'); else if (WALK.panel) closeAvatar(); else if (WALK.ride && WALK.ride.phase === 'wait') { WALK.ride = null; walkUI(); } else openMenu(); return true; }
  if (k === 'm') { bigmap.classList.contains('show') ? bigmap.classList.remove('show') : openBigMap(); return true; }
  if (k === ' ') {   // jump; and a button clicked a moment ago (the avatar button, a ride) must not take Space as a click
    e.preventDefault(); const a = document.activeElement; if (a && a !== document.body && a.tagName !== 'INPUT') a.blur();
    keys.add(' '); return true;
  }
  if (k === 'n' || k === 't' || k === 'r') return false;   // time of day / weather still work
  keys.add(k); return true;
}

// ---------------------------------------------------------------- hide controls for switched-off layers
function initSwitchUI() {
  const gone = (el) => el && el.remove();
  document.querySelectorAll('#timebar button').forEach((b) => { if (!CFG.times.includes(b.dataset.t)) gone(b); });
  if (!CFG.weather) { gone($('wxbar')); document.body.classList.add('nowx'); }
  if (!CFG.walk) for (const id of ['walkBtn', 'walkHud', 'wkToast', 'wkPop', 'avPanel', 'wkTouch']) gone($(id));
  if (CFG.walk && CFG.ride === false && $('wkRide')) $('wkRide').style.display = 'none';
  if (CFG.walk && CFG.start) document.body.classList.add('onfoot');   // on foot only: CSS hides every map control
  if (!CFG.buildings && !CFG.trees) gone($('bTrees'));
  else if (!CFG.buildings) { const t = document.querySelector('#bTrees .tip'); if (t) t.textContent = 'Trees'; }
  const help = $('help');
  if (help) {
    const keys = ['<kbd>Drag</kbd> pan', '<kbd>Scroll</kbd> zoom', '<kbd>Q</kbd><kbd>E</kbd> rotate', '<kbd>Right-drag</kbd> free rotate',
      CFG.times.includes('night') ? '<kbd>N</kbd> night' : CFG.times.length > 1 && '<kbd>T</kbd> time of day', CFG.weather && '<kbd>R</kbd> weather', CFG.walk && '<kbd>F</kbd> explore on foot', '<kbd>M</kbd> map'];
    help.innerHTML = keys.filter(Boolean).join(' · ');
  }
}

// ---------------------------------------------------------------- boot
async function boot() {
  initSwitchUI();
  setProgress(0.02, 'Loading city plan…');
  META = await (await fetch('data/meta.json', { cache: 'no-store' })).json();
  PAL = META.palette.map(([w, r, ws]) => ({ w: hexLin8(w), r: hexLin8(r), ws }));
  for (const w of META.wards) { if (w.name === 'S.P.Stadium') w.name = 'Stadium'; if (w.name === 'Kubernagr') w.name = 'Kubernagar'; }
  const o = META.origin;
  for (const [nm, lat, lon] of [['Bopal', 23.0335, 72.4645], ['Shela', 23.0065, 72.4545], ['Ghuma', 23.0425, 72.4445], ['Sola', 23.0790, 72.5180], ['Narol', 22.9725, 72.5940], ['Aslali', 22.9195, 72.5985]])
    EXTRA_AREAS.push({ name: nm, x: (lon - o.lon) * o.kx, z: -(lat - o.lat) * o.ky });
  initMapCanvas(); initDetailGeos();
  const s = { ...META.sizes }; if (!CFG.buildings || STREAM) s.bld = 0; const tot = s.bld + s.roads + s.ground + (s.transit || 0);   // on foot, buildings stream in by chunk
  let got = { bld: 0, roads: 0, ground: 0, transit: 0 };
  const prog = (k) => (p) => { got[k] = p * s[k]; const g = got.bld + got.roads + got.ground + got.transit; setProgress(0.04 + 0.5 * g / tot, `Downloading city data… ${(g / 1048576).toFixed(1)} / ${(tot / 1048576).toFixed(1)} MB`); };
  [BUF.bld, BUF.roads, BUF.ground, BUF.transit] = await Promise.all([(s.bld ? fetchBin('bld', s.bld, prog('bld')) : Promise.resolve(null)), fetchBin('roads', s.roads, prog('roads')), fetchBin('ground', s.ground, prog('ground')),
    s.transit ? fetchBin('transit', s.transit, prog('transit')) : Promise.resolve(null)]);
  if (BUF.transit) TR = JSON.parse(new TextDecoder().decode(BUF.transit));
  setProgress(0.56, 'Laying water, parks and rail…'); await tick();
  await planting.ready;
  buildGround();
  setProgress(0.6, `Paving ${META.counts.roads.toLocaleString()} road segments…`); await tick();
  buildRoads();
  buildAirport(); if (CFG.buildings) { buildPolExtras(); buildDarwajas(); buildSidi(); } buildKankaria(); buildStadium(); buildAdalaj(); buildLandmarks3D();
  setProgress(0.61, 'Building the riverfront and the metro…'); await tick();
  buildRiverfront(); await tick(); buildRiverProps(); await tick(); buildFlowerPark(); await tick();
  setProgress(0.615, 'Laying the metro and the BRTS…'); buildMetro(); await tick(); buildBRTS(); await tick();
  buildSignals(); initTraffic(); await tick(); initPeds(); if (CFG.buildings) buildSites(); initPlay(); if (CFG.industry) buildIndustry(); buildWeather(); await tick();
  await buildFarBuildings(0.62, 0.36);
  gardenClearProps(); gardenCull();   // no flower bed under a prop; garden things inside a building hidden (now or as outlines stream in)
  initLabels(); initSearch();
  if (!CFG.buildings) $('stats').innerHTML = `${META.counts.roads.toLocaleString()} road segments · ${TR && TR.brts ? TR.brts.stations.length : 0} BRTS stops<br>${META.stations ? META.stations.length : 0} rail stations` + (CFG.trees ? ` · ${(META.counts.trees / 1000).toFixed(0)}k trees` : '');
  else $('stats').innerHTML = `${META.counts.buildings.toLocaleString()} buildings · ${META.counts.roads.toLocaleString()} road segments<br>${(META.counts.trees / 1000).toFixed(0)}k trees · ${(META.counts.props / 1000).toFixed(0)}k rooftop tanks &amp; stair-rooms`;
  // start: city overview, then swoop to the riverfront
  view.tx = 0; view.tz = 0; view.mpp = 26; view.az = Math.PI / 4;
  applyTod(tod);
  ready = true; dirty = true;
  if (CFG.walk) { initWalkUI(); initAccount(); }
  try { sessionStorage.removeItem('amd-retry'); } catch (_) {}
  const [sx, sz] = [(72.5745 - o.lon) * o.kx, -(23.0255 - o.lat) * o.ky];
  if (CFG.walk && CFG.start) {   // no city overview: straight onto the street at the foot of the landmark
    const lm = (META.lm3d || []).find((q) => q.kind === CFG.start) || { x: sx, z: sz };
    setProgress(0.97, 'Getting dressed…');
    // Starting a Web Audio context can block on the system audio service. Do
    // that while the loading screen is up, then resume only on a real gesture.
    prepareAudio();
    await loadChars().catch(() => {});
    // in front of the I love Amdavad sign, 13 m back on the city side, facing it (the river and the Patang tower behind it);
    // without the sign, at the foot of the landmark facing it
    const L = CFG.start === 'patang' && LOVE_AT, sp = L ? { x: L.x + L.nx * 13, z: L.z + L.nz * 13 } : lm;
    view.tx = sp.x; view.tz = sp.z; view.mpp = 0.06;
    enterWalk(sp.x, sp.z);
    const W = WALK, P = W.P;
    P.th = L ? Math.atan2(L.z - P.z, L.x - P.x) : Math.atan2(lm.z - P.z, lm.x - P.x);
    W.yaw = Math.atan2(-Math.cos(P.th), -Math.sin(P.th)); W.pitch = L ? 0.06 : 0.12; W.dist = 5.2; W.dcur = 5.2; W.tgtS = null;   // from behind, looking at it
    try {
      const restore = JSON.parse(sessionStorage.getItem('amd-graphics-return'));
      sessionStorage.removeItem('amd-graphics-return');
      if (Array.isArray(restore) && restore.slice(0,4).length === 4 && restore.slice(0,4).every(Number.isFinite)) {
        const [x,z,yaw,pitch,time] = restore;
        const [px,pz] = findSpawn(x,z); P.x = px; P.z = pz; P.y = groundAt(px,pz,0);
        W.yaw = yaw; W.pitch = pitch; W.spawnFix = 2; W.tgtS = null;
        if (TIMES[time]) setTime(time);
      }
    } catch {}
    setProgress(0.99, 'Preparing the graphics…');
    await warmUp(scene, LITE ? 25000 : 15000);
    setProgress(1, 'Ready');
    $('loader').classList.add('hide');
  } else {
    setProgress(1, 'Ready');
    $('loader').classList.add('hide');
    setTimeout(() => flyTo(sx, sz, 1.25, 3.2), 500);
    setTimeout(() => ($('help').style.opacity = 0), 14000);
  }
  // stream detail layers in the background
  const later = async (k) => { BUF[k] = await fetchBin(k, s[k]); dirty = true; };
  const layers = STREAM ? [] : [CFG.buildings && 'cells', CFG.trees && 'trees', CFG.buildings && 'props'].filter(Boolean);
  layers.reduce((p, k) => p.then(() => later(k)), Promise.resolve()).catch((e) => showErr('Detail layer failed: ' + e.message));
}
function busCheck() {   // debug: every leg both ways - fallbacks, tightest turn (radius over 6 m arcs), worst jump at the ends
  const out = { legs: 0, plain: 0, tight: [], gap: 0 };
  BUSES.legs.forEach((L, li) => { for (const rev of [false, true]) {
    const Q = busLine(L, rev); out.legs++; if (Q.plain) out.plain++;
    let rmin = 1e9, at = 0;
    for (let i = 12; i + 12 < Q.s.length; i += 2) {
      const ax = Q.x[i] - Q.x[i - 12], az = Q.z[i] - Q.z[i - 12], bx = Q.x[i + 12] - Q.x[i], bz = Q.z[i + 12] - Q.z[i];
      const da = Math.abs(wmod(Math.atan2(bz, bx) - Math.atan2(az, ax) + Math.PI, Math.PI * 2) - Math.PI), arc = (Q.s[i + 12] - Q.s[i - 12]) / 2;
      if (da > 1e-3 && arc / da < rmin) { rmin = arc / da; at = i; }
    }
    if (rmin < 8) out.tight.push([li, rev, +rmin.toFixed(1), Q.x[at] | 0, Q.z[at] | 0]);
  } });
  return out;
}
window.AMD = { graphics, lightingPrep: lightPreparation.stats, IC, JOB, SIDI, KNK, NMS, ADJ, jobPlaces, jobTarget, get FLOWER() { return FLOWER; }, rebuildAvatar, MKC, seatPose, GARDEN, gardenBedAt, underDeck, nearPier, decodeBld, chBuf, nearestRoad, travelTo, travelPlaces, openBigMap, get MANEK() { return MANEK; }, SND, get ATAL() { return ATAL; }, busPose, DRESS, PERF, STR, enterWalk, exitWalk, WALK, colBuild, groundAt, promAt, WCOL, PEDPOOL, busCheck, busTurn, makeChar, chPlay, CHAR, cycleRide, RIDE_SPEC, ACC, act, cycleRide, setWeather, setWeatherNow: (n) => { setWeather(n); wxTt = 0.9999; }, get WX() { return { name: wxName, C: WXC, D: WXD }; }, get IND() { return IND; }, U, STATS, view, flyTo, setTime, settings, sun, renderer, TIMES, group, get TR() { return TR; }, get TRAINS() { return TRAINS; }, get TRAF() { return TRAF; }, get PEDS() { return PEDS; }, get META() { return META; }, get WORKS() { return WORKS; }, get ROADS() { return ROADS; }, get BUSES() { return BUSES; }, get tod() { return tod; }, stopFly: () => { fly = null; }, poke: () => { dirty = true; }, chunks, get queue() { return queue.length; } };
requestAnimationFrame(frame);
boot().catch((e) => {
  console.error(e);
  // one automatic retry: a half-updated browser cache is the usual cause after a redeploy
  let retried = false; try { retried = sessionStorage.getItem('amd-retry') === '1'; if (!retried) sessionStorage.setItem('amd-retry', '1'); } catch (_) { retried = true; }
  if (!retried) { location.reload(); return; }
  showErr('Failed to start: ' + e.message + ' — try a hard refresh (Ctrl/Cmd+Shift+R).');
});
