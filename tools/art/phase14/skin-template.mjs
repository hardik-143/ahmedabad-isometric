import fs from 'node:fs/promises';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';

const [input, rig, scratch] = process.argv.slice(2);
await MeshoptDecoder.ready;
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(input);
const root = doc.getRoot();
const skeleton = root.listSkins()[0];
const rest = Object.fromEntries(skeleton.listJoints().map((joint) => [
  joint.getName().split(':').at(-1),
  joint.getWorldTranslation(),
]));
await fs.writeFile(rig, JSON.stringify(rest, null, 2) + '\n');
for (const extension of root.listExtensionsUsed()) {
  if (extension.extensionName === 'EXT_meshopt_compression') extension.dispose();
}
await io.write(scratch, doc);
