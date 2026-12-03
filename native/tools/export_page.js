(async () => {
  const T = AMD.THREE, S = AMD.scene, W = AMD.WALK, P = W.P;
  const HALF = __HALF__, CX = P.x, CZ = P.z;
  const stats = { mesh: 0, inst: 0, instances: 0, tris: 0, skipped: {} };
  const skip = (why) => { stats.skipped[why] = (stats.skipped[why] || 0) + 1; };

  class Writer {
    constructor() { this.parts = []; this.off = 0; }
    put(ta) {
      const u8 = new Uint8Array(ta.buffer, ta.byteOffset, ta.byteLength), o = this.off;
      this.parts.push(u8); this.off += u8.byteLength;
      const pad = (4 - (this.off % 4)) % 4; if (pad) { this.parts.push(new Uint8Array(pad)); this.off += pad; }
      return o;
    }
    done() { const out = new Uint8Array(this.off); let o = 0; for (const p of this.parts) { out.set(p, o); o += p.byteLength; } return out.buffer; }
  }
  const WB = new Writer(), CB = new Writer();

  // ---- what moves (people, traffic, buses, trains, the player) stays out: watch for a second and a half
  S.updateMatrixWorld(true);
  const before = new Map();
  S.traverse((o) => { if (o.isMesh) before.set(o, [o.matrixWorld.elements.slice(), o.isInstancedMesh ? o.instanceMatrix.version : 0]); });
  await new Promise((r) => setTimeout(r, 1500));
  S.updateMatrixWorld(true);
  const moving = new Set();
  S.traverse((o) => {
    if (!o.isMesh || !before.has(o)) return;
    const [m, v] = before.get(o);
    if (o.isInstancedMesh && o.instanceMatrix.version !== v) moving.add(o);
    else if (m.some((e, i) => Math.abs(e - o.matrixWorld.elements[i]) > 1e-6)) moving.add(o);
  });
  W.holder.traverse((n) => moving.add(n));

  console.warn('export: moving things', moving.size);
  // ---- textures, materials, geometries
  const tex = {}, texIds = new Map();
  function texOf(t) {
    if (!t || !t.image) return null;
    if (texIds.has(t)) return texIds.get(t);
    const id = 't' + texIds.size, desc = { id }; texIds.set(t, desc);
    const img = t.image, cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height;
    const g = cv.getContext('2d');
    if (img.data) { const d = new ImageData(new Uint8ClampedArray(img.data.buffer.slice(0)), img.width, img.height); g.putImageData(d, 0, 0); }
    else g.drawImage(img, 0, 0);
    tex[id] = cv.toDataURL('image/png');
    return Object.assign(desc, { flipY: t.flipY, wrapS: t.wrapS, wrapT: t.wrapT, repeat: t.repeat.toArray(), offset: t.offset.toArray(), srgb: t.colorSpace === 'srgb' });
  }
  function ser(v) {
    if (v == null) return null;
    if (typeof v === 'number' || typeof v === 'boolean') return v;
    if (v.isColor) return { c: v.toArray() };
    if (v.isVector2 || v.isVector3 || v.isVector4) return { v: v.toArray() };
    if (v.isMatrix3 || v.isMatrix4) return { m: Array.from(v.elements) };
    if (v.isTexture) return { t: texOf(v) };
    if (Array.isArray(v)) return v.map(ser);
    return String(v);
  }
  const mats = new Map(), matList = [];
  function matOf(m) {
    if (mats.has(m)) return mats.get(m);
    const id = matList.length; mats.set(m, id);
    const d = { id, name: m.name || '', type: m.type, color: m.color ? m.color.toArray() : null, emissive: m.emissive ? m.emissive.toArray() : null,
      opacity: m.opacity, transparent: m.transparent, alphaTest: m.alphaTest, side: m.side, vc: !!m.vertexColors, depthTest: m.depthTest,
      depthWrite: m.depthWrite, map: texOf(m.map), fog: m.fog !== false, blending: m.blending, emissiveIntensity: m.emissiveIntensity };
    const hk = m.userData && m.userData.hk;
    if (hk) d.hk = { vHead: hk.vHead, vBody: hk.vBody, fHead: hk.fHead, fColor: hk.fColor, fEmissive: hk.fEmissive, flatGround: hk.flatGround,
      uniforms: Object.fromEntries(Object.entries(hk.uniforms || {}).map(([k, u]) => [k, ser(u && u.value)])) };
    else if (m.onBeforeCompile && m.onBeforeCompile.toString().length > 40) d.obc = m.onBeforeCompile.toString().slice(0, 3000);
    if (m.isShaderMaterial) d.shader = { vs: m.vertexShader, fs: m.fragmentShader, uniforms: Object.fromEntries(Object.entries(m.uniforms || {}).map(([k, u]) => [k, ser(u && u.value)])) };
    matList.push(d); return id;
  }
  const geos = new Map(), geoList = [];
  function geoOf(g) {
    // only the vertices this geometry draws (ground tiles share one big buffer and draw their own part of it)
    if (geos.has(g)) return geos.get(g);
    const id = geoList.length; geos.set(g, id);
    const pos = g.attributes.position, ds = g.drawRange.start;
    let idx = null, used = null, base = 0, nv = 0;
    if (g.index) {
      const end = Math.min(g.index.count, ds + (isFinite(g.drawRange.count) ? g.drawRange.count : g.index.count));
      const remap = new Map(); idx = new Uint32Array(end - ds); used = [];
      for (let i = ds; i < end; i++) { const v = g.index.getX(i); let r = remap.get(v); if (r === undefined) { r = used.length; remap.set(v, r); used.push(v); } idx[i - ds] = r; }
      nv = used.length;
    } else {
      base = ds; nv = Math.min(pos.count - ds, isFinite(g.drawRange.count) ? g.drawRange.count : pos.count);
    }
    const d = { id, attrs: {}, index: null, groups: g.groups.map((x) => [x.start - ds, x.count, x.materialIndex]), nv };
    for (const [k, at] of Object.entries(g.attributes)) {
      if (at.isInstancedBufferAttribute) continue;
      const s2 = at.itemSize, f = new Float32Array(nv * s2);
      // read the raw array (three's getX refuses some normalized types): interleaved or not, normalized or not
      const il = at.isInterleavedBufferAttribute, arr = il ? at.data.array : at.array, st = il ? at.data.stride : s2, o0 = il ? at.offset : 0;
      const nm = at.normalized ? ({ Int8Array: 127, Uint8Array: 255, Int16Array: 32767, Uint16Array: 65535, Int32Array: 2147483647, Uint32Array: 4294967295 }[arr.constructor.name] || 1) : 1;
      for (let j = 0; j < nv; j++) {
        const i = used ? used[j] : base + j, r = i * st + o0;
        for (let c = 0; c < s2; c++) { let v = arr[r + c] / nm; if (at.normalized && v < -1) v = -1; f[j * s2 + c] = v; }
      }
      d.attrs[k] = { off: WB.put(f), n: nv, s: s2 };
    }
    if (idx) d.index = { off: WB.put(idx), n: idx.length };
    geoList.push(d); return id;
  }

  // ---- the static world in the box
  const objs = [], m4 = new T.Matrix4(), v3 = new T.Vector3(), box = new T.Box3();
  const inBox = (x, z, pad = 0) => Math.abs(x - CX) < HALF + pad && Math.abs(z - CZ) < HALF + pad;
  let seen = 0;
  S.traverse((o) => {
    if (!o.isMesh) return;
    if (++seen % 100 === 0) console.warn('export: at', seen, 'kept', objs.length, 'bytes', WB.off, 'heap', performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) : -1, o.name, o.isInstancedMesh ? 'I' + o.count : 'M' + o.geometry.attributes.position.count);
    let q = o; while (q) { if (!q.visible) return skip('hidden'); q = q.parent; }
    if (moving.has(o)) return skip('moving');
    if (o.isSkinnedMesh) return skip('skinned');
    const g = o.geometry, pos = g.attributes.position; if (!pos) return skip('nopos');
    if (g.attributes.iPhase || g.attributes.iShirt) return skip('people');
    const mat = [].concat(o.material).map(matOf);
    if (o.isInstancedMesh) {
      const keep = [];
      for (let i = 0; i < o.count; i++) { o.getMatrixAt(i, m4); m4.premultiply(o.matrixWorld); if (inBox(m4.elements[12], m4.elements[14])) keep.push(i); }
      if (!keep.length) return skip('instanced-outside');
      const M = new Float32Array(keep.length * 16), C = o.instanceColor ? new Float32Array(keep.length * 3) : null;
      keep.forEach((i, j) => {
        o.getMatrixAt(i, m4); m4.premultiply(o.matrixWorld); M.set(m4.elements, j * 16);
        if (C) { C[j * 3] = o.instanceColor.getX(i); C[j * 3 + 1] = o.instanceColor.getY(i); C[j * 3 + 2] = o.instanceColor.getZ(i); }
      });
      objs.push({ kind: 'inst', name: o.name, geo: geoOf(g), mat, n: keep.length, m: WB.put(M), c: C ? WB.put(C) : -1, ro: o.renderOrder, cs: o.castShadow, rs: o.receiveShadow });
      stats.inst++; stats.instances += keep.length; stats.tris += keep.length * (g.index ? g.index.count : pos.count) / 3;
      return;
    }
    // a mesh: in the box if any part of it is (flat ground layers keep x, z in their 2-component positions)
    box.makeEmpty();
    const s = pos.itemSize, step = Math.max(1, Math.floor(pos.count / 4000));
    for (let i = 0; i < pos.count; i += step) { if (s === 2) v3.set(pos.getX(i), 0, pos.getY(i)); else v3.fromBufferAttribute(pos, i); v3.applyMatrix4(o.matrixWorld); box.expandByPoint(v3); }
    if (box.max.x < CX - HALF || box.min.x > CX + HALF || box.max.z < CZ - HALF || box.min.z > CZ + HALF) return skip('outside');
    objs.push({ kind: 'mesh', name: o.name, geo: geoOf(g), mat, m: Array.from(o.matrixWorld.elements), ro: o.renderOrder, cs: o.castShadow, rs: o.receiveShadow,
      flat2: s === 2, bb: [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z] });
    stats.mesh++; stats.tris += (g.index ? g.index.count : pos.count) / 3;
  });

  console.warn('export: world', JSON.stringify(stats), 'bytes', WB.off);
  const U0 = {}; for (const k of ['uTime', 'uNight', 'uDay', 'uSunCol', 'uFlow', 'uMpp', 'uWind']) { /* shared uniforms, as they are now */ }
  const env = {
    fog: S.fog ? { color: S.fog.color.toArray(), near: S.fog.near, far: S.fog.far } : null,
    bg: S.background && S.background.isColor ? S.background.toArray() : null,
    lights: [], cam: { fov: AMD.pcam.fov, near: AMD.pcam.near, far: AMD.pcam.far }, tod: AMD.tod,
    exposure: AMD.renderer.toneMappingExposure, toneMapping: AMD.renderer.toneMapping,
  };
  S.traverse((o) => { if (o.isLight) env.lights.push({ type: o.type, color: o.color.toArray(), intensity: o.intensity, pos: o.getWorldPosition(new T.Vector3()).toArray(),
    target: o.target ? o.target.getWorldPosition(new T.Vector3()).toArray() : null, ground: o.groundColor ? o.groundColor.toArray() : null, shadow: !!o.castShadow }); });

  // ---- collision: walls (segments with a height range), decks (bridges, flyovers, stairs), posts, trees, ground heights, water
  const R0 = AMD.WCOL.R; AMD.WCOL.R = HALF + 30; AMD.WCOL.stale = true; AMD.colBuild(CX, CZ); AMD.WCOL.R = R0;
  const E = Float32Array.from(AMD.WCOL.E), D = Float32Array.from(AMD.WCOL.D || []);
  const circ = [], bx = [];
  for (const c of AMD.PROP_COL.circ) if (inBox(c[0], c[1])) circ.push(...c.slice(0, 4));
  for (const c of AMD.PROP_COL.box) if (inBox(c[0], c[1])) bx.push(...c.slice(0, 7));
  const trees = [];
  for (const ch of AMD.chunks) { const tc = ch.tcol; if (!tc) continue; for (let i = 0; i < tc.length; i += 4) if (tc[i + 3] > 0 && inBox(tc[i], tc[i + 1])) trees.push(tc[i], tc[i + 1], tc[i + 2], tc[i + 3]); }
  const G = 1, NG = Math.round(2 * HALF / G) + 1, hts = new Float32Array(NG * NG), wat = new Uint8Array(NG * NG), prom = new Uint8Array(NG * NG);
  for (let j = 0; j < NG; j++) for (let i = 0; i < NG; i++) {
    const x = CX - HALF + i * G, z = CZ - HALF + j * G, k = j * NG + i;
    hts[k] = AMD.groundAt(x, z, -100);
    wat[k] = AMD.waterAt(x, z) ? 1 : 0;
    prom[k] = AMD.promAt(x, z) ? 1 : 0;
  }
  const col = { center: [CX, CZ], half: HALF, wallStride: 7, deckStride: 9,
    walls: { off: CB.put(E), n: E.length }, decks: { off: CB.put(D), n: D.length },
    circ: { off: CB.put(Float32Array.from(circ)), n: circ.length }, boxes: { off: CB.put(Float32Array.from(bx)), n: bx.length },
    trees: { off: CB.put(Float32Array.from(trees)), n: trees.length },
    grid: { step: G, n: NG, x0: CX - HALF, z0: CZ - HALF, heights: CB.put(hts), water: CB.put(wat), prom: CB.put(prom) },
    spawn: [P.x, P.y, P.z, P.th], ride: AMD.RIDE_SPEC };

  console.warn('export: collision bytes', CB.off);
  // ---- the player (look as saved) with its animations, and the scooter
  const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
  const ex = new GLTFExporter();
  const pf = AMD.ACC.pf, lm = AMD.AV_LOOK[AMD.avLook(pf)][0], model = AMD.CHAR.info[lm] ? lm : AMD.CH_PLAYER;
  const C = AMD.makeChar({ ...pf, wear: AMD.avWear(pf), model });
  const clips = Object.values(AMD.CHAR.info[model].clips || {}).filter(Boolean);
  C.root.updateMatrixWorld(true);
  const player = await ex.parseAsync(C.root, { binary: true, animations: clips, onlyVisible: true });
  const sc = AMD.buildRide('scooter', pf, W.rideCol || 0); sc.updateMatrixWorld(true);
  const scooter = await ex.parseAsync(sc, { binary: true, onlyVisible: true });

  console.warn('export: glb', player.byteLength, scooter.byteLength);
  window.__X = { world: WB.done(), col: CB.done(), player, scooter };
  stats.materials = matList.length; stats.geos = geoList.length; stats.textures = texIds.size; stats.walls = E.length / 7; stats.decks = D.length / 9;
  stats.circ = circ.length / 4; stats.trees = trees.length / 4; stats.clips = clips.map((c) => c.name); stats.model = model;
  return { stats, tex, col, world: { center: [CX, CZ], half: HALF, materials: matList, geos: geoList, objs, env, noise: AMD.NOISE, player: { model, scale: AMD.CHAR.info[model].S } } };
})()
