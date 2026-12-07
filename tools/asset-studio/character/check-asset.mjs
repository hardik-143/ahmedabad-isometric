import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';

const [file, template] = process.argv.slice(2);
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
  'meshopt.decoder': MeshoptDecoder,
});
const [candidate, reference] = await Promise.all([io.read(file), io.read(template)]);
const root = candidate.getRoot();
const [skin] = root.listSkins();
const [source] = reference.getRoot().listSkins();
const joints = (bound) => bound.listJoints().map((bone) => ({
  name: bone.getName(), parent: bone.getParentNode()?.getName(),
}));
assert.equal(root.listSkins().length, 1);
assert.equal(skin.listJoints().length, 65);
assert.deepEqual(joints(skin), joints(source));
assert.deepEqual(skin.getInverseBindMatrices().getArray(), source.getInverseBindMatrices().getArray());
const worldMatrixDelta = Math.max(...skin.listJoints().flatMap((bone, i) => {
  const prior=source.listJoints()[i].getWorldMatrix();
  return bone.getWorldMatrix().map((value, k)=>Math.abs(value-prior[k]));
}));
assert(worldMatrixDelta<.000002, 'glTF round-trip changed a bind transform');
assert(root.listExtensionsRequired().some((extension) => extension.extensionName === 'EXT_meshopt_compression'));
const parts = [...root.listNodes()].filter((mesh) => mesh.getMesh());
assert.deepEqual(parts.map((mesh) => mesh.getName()).sort(), [
  'Ch21_Body', 'Ch21_Eyes', 'Ch21_Hair', 'Ch21_Pants', 'Ch21_Shirt', 'Ch21_Shoes',
]);
const result = { exactJointHierarchy: true, exactInverseBinds: true, worldMatrixDelta, joints: 65, codec: 'EXT_meshopt_compression', components: [] };

for (const node of parts) {
  assert.equal(node.getSkin(), skin);
  const mesh = node.getMesh();
  const [p] = mesh.listPrimitives();
  const pos = p.getAttribute('POSITION');
  const indices = p.getIndices();
  const weights = p.getAttribute('WEIGHTS_0');
  const bones = p.getAttribute('JOINTS_0');
  assert.equal(weights.getCount(), pos.getCount());
  assert.equal(bones.getCount(), pos.getCount());
  assert.equal(p.getAttribute('TEXCOORD_0').getCount(), pos.getCount());
  assert.equal(bones.getType(), 'VEC4');
  assert(p.getMaterial().getBaseColorTexture().getImage().length > 0);
  for (let i=0; i<pos.getCount(); i++) {
    const w=weights.getElement(i, []);
    assert(w.every((value)=>value>=0) && Math.abs(w.reduce((a,b)=>a+b,0)-1)<1e-4);
    assert(bones.getElement(i,[]).every((value)=>Number.isInteger(value) && value>=0 && value<65));
  }
  const info = { name:node.getName(), vertices:pos.getCount(), triangles:indices.getCount()/3 };
  if (node.getName()==='Ch21_Body') {
    assert.deepEqual(mesh.getExtras().targetNames,['Blink']);
    const displacement=p.listTargets()[0].getAttribute('POSITION');
    const moved=Array.from({length:displacement.getCount()},(_,i)=>displacement.getElement(i,[])).filter((v)=>v.some(Boolean));
    assert(moved.length>90 && moved.length<700);
    const largest=Math.max(...moved.map((v)=>Math.hypot(...v)));
    assert(largest>0 && largest<.030);
    info.blink={vertices:moved.length, maximumDisplacementM:largest};
  }
  result.components.push(info);
}
result.sha256 = crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');
console.log(JSON.stringify(result,null,2));
