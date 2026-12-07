// Reproduce the publicly licensed model and material assets in the dev catalog.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createHash } = require('node:crypto');
const { NodeIO } = require('@gltf-transform/core');
const { ALL_EXTENSIONS, EXTTextureWebP } = require('@gltf-transform/extensions');
const { meshopt } = require('@gltf-transform/functions');
const { MeshoptEncoder, MeshoptDecoder } = require('meshoptimizer');
const sharp = require('sharp');

const command = promisify(execFile);
const out = path.resolve(__dirname,'../../assets/asset-unblock/external');
const host = 'https://dl.polyhaven.org/file/ph-assets/Models/';
const model = 'painted_wooden_bench';
const inputs = [
  [model+'_1k.gltf', host+'gltf/1k/'+model+'/'+model+'_1k.gltf','784a49250144aa5299a93c1f3b6968d7'],
  [model+'.bin', host+'gltf/4k/'+model+'/'+model+'.bin','ed331b50f955852f007313c1a75c2e2d'],
  ['textures/'+model+'_diff_1k.jpg', host+'jpg/1k/'+model+'/'+model+'_diff_1k.jpg','60c7d0f34f52b1003345d318e35f468d'],
  ['textures/'+model+'_nor_gl_1k.jpg', host+'jpg/1k/'+model+'/'+model+'_nor_gl_1k.jpg','08b74bebcff262c14beae35a4f7b3405'],
  ['textures/'+model+'_arm_1k.jpg', host+'jpg/1k/'+model+'/'+model+'_arm_1k.jpg','754ecc7f47b1e5d032e45e22334954f1'],
];
const paving = 'https://ambientcg.com/get?file=PavingStones070_1K-JPG.zip';

async function download(dir, name, url, algorithm, hash) {
  const file = path.join(dir,name);
  await fs.mkdir(path.dirname(file),{recursive:true});
  await command('curl',['-fLsS','--retry','2','--max-time','75',url,'-o',file]);
  const actual = createHash(algorithm).update(await fs.readFile(file)).digest('hex');
  if (hash !== actual) throw Error('Asset checksum changed: '+url);
}

async function main() {
  await fs.mkdir(path.join(out,'pavers'),{recursive:true});
  const archive=await fs.mkdtemp(path.join(os.tmpdir(),'asset-unblock-'));
  try {
    await Promise.all([...inputs.map(([name,url,md5])=>download(archive,name,url,'md5',md5)),
      download(archive,'pavers.zip',paving,'sha256','84be05ad935c2a8ea0dd3b82dd18c9e1faf7eeae222b85d96beb14ed16276132')]);
    const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
    await Promise.all([MeshoptEncoder.ready,MeshoptDecoder.ready]);
    io.registerDependencies({'meshopt.encoder':MeshoptEncoder,'meshopt.decoder':MeshoptDecoder});
    const bench = await io.read(path.join(archive,model+'_1k.gltf'));
    await io.write(path.join(out,'painted-wooden-bench-source.glb'),bench);
    for (const texture of bench.getRoot().listTextures()) {
      const bitmap = await sharp(texture.getImage()).resize(512,512).webp({quality:88}).toBuffer();
      texture.setImage(bitmap).setMimeType('image/webp');
    }
    bench.createExtension(EXTTextureWebP).setRequired(true);
    await bench.transform(meshopt({encoder:MeshoptEncoder,level:'medium'}));
    await io.write(path.join(out,'painted-wooden-bench.glb'),bench);

    for (const [kind,suffix] of [['color','Color'],['normal','NormalGL'],['roughness','Roughness']]) {
      const {stdout}=await command('unzip',['-p',path.join(archive,'pavers.zip'),'PavingStones070_1K-JPG_'+suffix+'.jpg'],{encoding:'buffer',maxBuffer:16*1024*1024});
      await sharp(stdout).resize(512,512).webp({quality:88}).toFile(path.join(out,'pavers',kind+'.webp'));
    }
    for (const file of ['painted-wooden-bench-source.glb','painted-wooden-bench.glb','pavers/color.webp','pavers/normal.webp','pavers/roughness.webp'])
      console.log(file,(await fs.stat(path.join(out,file))).size);
  } finally { await fs.rm(archive,{recursive:true,force:true}); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
