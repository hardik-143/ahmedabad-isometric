// Pack the fitted meshes into the playable asset, sharing the original skin.
import fs from 'node:fs/promises';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { compactPrimitive, prune } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptDecoder } from 'meshoptimizer';
const [input, work, output] = process.argv.slice(2);
await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready]);
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(input),
  root = doc.getRoot(),
  buf = root.listBuffers()[0];
const body = root.listNodes().find((n) => n.getName() === 'Ch12_Body'),
  skin = body.getSkin(),
  parent = body.getParentNode();
const old = body.getMesh().listPrimitives()[0],
  pos = old.getAttribute('POSITION'),
  kept = [];
const collar = [];
for (let i = 0; i < pos.getCount(); i++) {
  const xyz = pos.getElement(i, []);
  if (xyz[1] >= 1.48 && xyz[1] < 1.555 && Math.abs(xyz[0]) < 0.12)
    collar.push({
      xyz,
      j: old.getAttribute('JOINTS_0').getElement(i, []),
      w: old.getAttribute('WEIGHTS_0').getElement(i, []),
    });
}
const src = old.getIndices().getArray();
for (let k = 0; k < src.length; k += 3) {
  const ids = [src[k], src[k + 1], src[k + 2]],
    p = ids.map((i) => pos.getElement(i, []));
  if (p.every((v) => Math.abs(v[0]) < 0.24) && Math.max(...p.map((v) => v[1])) > 1.514) continue;
  kept.push(...ids);
}
old.setIndices(doc.createAccessor().setBuffer(buf).setType('SCALAR').setArray(new Uint16Array(kept)));
compactPrimitive(old);
root
  .listNodes()
  .find((n) => n.getName() === 'Ch12_Hair')
  .dispose();
const bones = skin.listJoints().map((n) => n.getName()),
  head = bones.findIndex((n) => n.endsWith(':Head')),
  neck = bones.findIndex((n) => n.endsWith(':Neck'));
if (head < 0 || neck < 0) throw Error('Ch12 neck/head missing');
const attr = (type, data) => doc.createAccessor().setBuffer(buf).setType(type).setArray(data);
for (const part of ['Face', 'Hair', 'Eyes']) {
  const data = JSON.parse(await fs.readFile(path.join(work, part + '.json')));
  const tex = doc
    .createTexture(part)
    .setImage(new Uint8Array(await fs.readFile(path.join(work, data.texture))))
    .setMimeType(data.texture.endsWith('jpg') ? 'image/jpeg' : 'image/png');
  const m = doc
    .createMaterial('Portrait ' + part)
    .setMetallicFactor(0)
    .setBaseColorTexture(tex)
    .setRoughnessFactor(part === 'Eyes' ? 0.24 : 0.79);
  if (part === 'Hair') m.setAlphaMode('MASK').setAlphaCutoff(0.34).setDoubleSided(true);
  const j = [],
    w = [];
  for (const [x, y, z] of data.position) {
    if (part === 'Face' && y < 1.551) {
      let near = collar[0],
        min = Infinity;
      for (const v of collar) {
        const d = (x - v.xyz[0]) ** 2 + (y - v.xyz[1]) ** 2 + (z - v.xyz[2]) ** 2;
        if (d < min) {
          min = d;
          near = v;
        }
      }
      j.push(...near.j);
      w.push(...near.w);
      continue;
    }
    const t = Math.min(1, Math.max(0, (y - 1.508) / 0.069)),
      weight = t * t * (3 - 2 * t);
    j.push(head, neck, 0, 0);
    w.push(weight, 1 - weight, 0, 0);
  }
  const p = doc
    .createPrimitive()
    .setMaterial(m)
    .setIndices(attr('SCALAR', new Uint16Array(data.indices)));
  for (const [semantic, type, values] of [
    ['POSITION', 'VEC3', data.position],
    ['NORMAL', 'VEC3', data.normal],
    ['TEXCOORD_0', 'VEC2', data.uv],
    ['WEIGHTS_0', 'VEC4', w],
  ])
    p.setAttribute(semantic, attr(type, new Float32Array(values.flat())));
  p.setAttribute('JOINTS_0', attr('VEC4', new Uint16Array(j)));
  const name = 'Ch12_' + part;
  parent.addChild(doc.createNode(name).setSkin(skin).setMesh(doc.createMesh(name).addPrimitive(p)));
}
await doc.transform(prune({ keepLeaves: true }));
doc.createExtension(EXTMeshoptCompression).setRequired(true);
await io.write(output, doc);
