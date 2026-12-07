import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { copyToDocument, dedup, prune, reorder } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptDecoder } from 'meshoptimizer';

const [bind, fitted, output, template = 'Ch12'] = process.argv.slice(2);
await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready]);
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const target = await io.read(bind);
const authored = await io.read(fitted);
const root = target.getRoot();
const buffer = root.listBuffers()[0];
const sourceNodes = authored.getRoot().listNodes().filter((node) => node.getMesh() && node.getSkin());
const rig = root.listSkins()[0];
const parent = root.listNodes().find((node) => node.getName() === template + '_Body').getParentNode();
const originals = new Map(rig.listJoints().map((joint, i) => [joint.getName(), i]));
const assets = copyToDocument(target, authored, sourceNodes.map((node) => node.getMesh()));
for (const node of sourceNodes) {
  const mesh = assets.get(node.getMesh()).setName(node.getName());
  const joints = node.getSkin().listJoints().map((joint) => {
    const n = originals.get(joint.getName());
    if (n === undefined) throw Error('Unmapped bone: ' + joint.getName());
    return n;
  });
  for (const primitive of mesh.listPrimitives()) {
    const attribute = primitive.getAttribute('JOINTS_0');
    attribute.setArray(Uint8Array.from(attribute.getArray(), (index) => joints[index]));
  }
  parent.addChild(target.createNode(node.getName()).setMesh(mesh).setSkin(rig));
}
const retainLegacyKurta = template === 'Ch12';
for (const node of root.listNodes().filter((n) => n.getMesh() && !(retainLegacyKurta && n.getMesh().getName().endsWith('_GKnee')))) {
  if (!Array.from(assets.values()).includes(node.getMesh())) node.dispose();
}
for (const accessor of root.listAccessors()) accessor.setBuffer(buffer);
await target.transform(
  prune({ keepLeaves: true }),
  dedup(),
  reorder({ encoder: MeshoptEncoder }),
);
target.createExtension(EXTMeshoptCompression).setRequired(true);
await io.write(output, target);
