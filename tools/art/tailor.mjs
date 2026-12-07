import { fittedSurface } from './skin-fit.mjs';
// Builds a fitted cotton shoulder bag and webbing from the hero's shirt in bind pose.
// Usage: node tailor.mjs <ch12.glb> <tailoring.glb> with glTF Transform and meshoptimizer.
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { MeshoptEncoder, MeshoptDecoder } from 'meshoptimizer';
await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
  'meshopt.decoder': MeshoptDecoder,
  'meshopt.encoder': MeshoptEncoder,
});
const source = await io.read(process.argv[2]);
const shirt = source
  .getRoot()
  .listNodes()
  .find((n) => n.getName() === 'Ch12_Shirt')
  .getMesh()
  .listPrimitives()[0];
const fit = fittedSurface(shirt);
const positions = [],
  normals = [],
  colors = [],
  joints = [],
  weights = [],
  indices = [];
function vertex(x, y, z, bind, hex) {
  positions.push(x, y, z);
  normals.push(0, 0, 0);
  joints.push(...bind.j);
  weights.push(...bind.w);
  for (const c of hex.match(/../g)) {
    const n = parseInt(c, 16) / 255;
    colors.push(n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4);
  }
  return positions.length / 3 - 1;
}
function grid(rows, cols, point) {
  const start = positions.length / 3;
  for (let i = 0; i < rows; i++) for (let k = 0; k < cols; k++) point(i, k);
  for (let i = 0; i < rows - 1; i++)
    for (let k = 0; k < cols - 1; k++) {
      const a = start + i * cols + k,
        b = a + cols;
      indices.push(a, b, a + 1, a + 1, b, b + 1);
    }
}
// The shoulder webbing wraps continuously over the clavicle and remains weighted
// across the back as the arms swing. Bound edges and a narrow woven centre stripe.
for (const side of [-1, 1]) {
  grid(25, 7, (i, k) => {
    const t = i / 24,
      x = -0.117 + 0.24 * t + (k - 3) * 0.006,
      y = 1.073 + 0.418 * t;
    const b = fit(x, y, side);
    vertex(
      x,
      y,
      b.z + side * 0.006,
      b,
      ['473c31', '7b6650', '958064', 'a79572', '958064', '7b6650', '473c31'][k],
    );
  });
}
grid(9, 7, (i, k) => {
  const x = 0.123 + (k - 3) * 0.006,
    y = 1.491,
    front = fit(x, y, 1),
    back = fit(x, y, -1),
    t = i / 8;
  vertex(
    x,
    y + Math.sin(t * Math.PI) * 0.02,
    (1 - t) * (back.z - 0.006) + t * (front.z + 0.006),
    front,
    k === 0 || k === 6 ? '514334' : '948062',
  );
});
// Gusseted canvas bag, rounded corners, laid-back flap and a brass fastening.
const bind = fit(-0.084, 1.062, -1),
  cx = -0.086,
  cy = 1.083;
const green = '535e52',
  trim = '3a4037',
  flap = '747c67';
for (const [halfW, halfH, z0, z1, color] of [
  [0.125, 0.086, -0.091, -0.159, green],
  [0.128, 0.064, -0.148, -0.168, flap],
]) {
  const yo = cy + (color === flap ? 0.035 : 0),
    ring = [];
  for (let j = 0; j < 24; j++) {
    const a = (Math.PI * 2 * j) / 24,
      cs = Math.cos(a),
      sn = Math.sin(a);
    ring.push([
      cx + halfW * Math.sign(cs) * Math.abs(cs) ** 0.38,
      yo + halfH * Math.sign(sn) * Math.abs(sn) ** 0.38,
    ]);
  }
  grid(4, 25, (r, j) => {
    const [x, y] = ring[j % 24],
      scale = [0.98, 1, 1, 0.95][r];
    vertex(
      cx + (x - cx) * scale,
      yo + (y - yo) * scale,
      [z0, z0 - 0.005, z1 + 0.006, z1][r],
      bind,
      r === 2 ? trim : color,
    );
  });
  const center = vertex(cx, yo, z1 - 0.006, bind, color);
  const edge = ring.map(([x, y]) => vertex(cx + (x - cx) * 0.95, yo + (y - yo) * 0.95, z1, bind, color));
  for (let j = 0; j < 24; j++) indices.push(center, edge[(j + 1) % 24], edge[j]);
}
for (const [x, y, w, h, z, color] of [
  [cx, cy + 0.009, 0.013, 0.026, -0.179, '604d37'],
  [cx, cy + 0.015, 0.016, 0.006, -0.182, 'ba995e'],
  [cx + 0.063, cy + 0.063, 0.028, 0.009, -0.178, 'bca784'],
])
  grid(2, 2, (i, j) => vertex(x + (j - 0.5) * w, y + (i - 0.5) * h, z, bind, color));
for (let i = 0; i < indices.length; i += 3) {
  const [a, b, c] = indices.slice(i, i + 3).map((v) => v * 3);
  const ux = positions[b] - positions[a],
    uy = positions[b + 1] - positions[a + 1],
    uz = positions[b + 2] - positions[a + 2];
  const vx = positions[c] - positions[a],
    vy = positions[c + 1] - positions[a + 1],
    vz = positions[c + 2] - positions[a + 2];
  for (const n of [a, b, c]) {
    normals[n] += uy * vz - uz * vy;
    normals[n + 1] += uz * vx - ux * vz;
    normals[n + 2] += ux * vy - uy * vx;
  }
}
for (let i = 0; i < normals.length; i += 3) {
  const len = Math.hypot(...normals.slice(i, i + 3)) || 1;
  for (let k = 0; k < 3; k++) normals[i + k] /= len;
}
const out = new Document(),
  buffer = out.createBuffer();
const attr = (type, data) => out.createAccessor().setType(type).setArray(data).setBuffer(buffer);
const prim = out
  .createPrimitive()
  .setAttribute('POSITION', attr('VEC3', new Float32Array(positions)))
  .setAttribute('NORMAL', attr('VEC3', new Float32Array(normals)))
  .setAttribute('COLOR_0', attr('VEC3', new Float32Array(colors)))
  .setAttribute('JOINTS_0', attr('VEC4', new Uint16Array(joints)))
  .setAttribute('WEIGHTS_0', attr('VEC4', new Float32Array(weights)))
  .setIndices(attr('SCALAR', new Uint16Array(indices)))
  .setMaterial(
    out.createMaterial('Cotton webbing').setDoubleSided(true).setRoughnessFactor(0.91).setMetallicFactor(0),
  );
out.createScene().addChild(out.createNode('Shoulder bag').setMesh(out.createMesh().addPrimitive(prim)));
out.createExtension(EXTMeshoptCompression).setRequired(true);
await io.write(process.argv[3], out);
console.log(positions.length / 3, 'vertices', indices.length / 3, 'triangles');
