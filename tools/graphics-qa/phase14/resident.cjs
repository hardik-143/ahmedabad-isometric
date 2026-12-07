const path = require('node:path');
const { launch, position, write } = require('../capture.cjs');
const locations = require('../phase13/views.json');
const out = path.resolve(__dirname, '../../../docs/graphics/phase14');

(async () => {
  const { browser, page, errors, failed } = await launch(process.argv[2]);
  try {
    let seen = [];
    for (const id of ['navrangpura', 'commercial', 'bhadra-street', 'residential', 'bopal', 'old-city']) {
      await position(page, locations.find((camera) => camera.id === id));
      seen = await page.evaluate(() => {
        const player = AMD.WALK.P;
        return AMD.PEDPOOL.list.filter((actor) => actor.model === 'resident14' && actor.ped && actor.root.visible)
          .map((actor) => {
            const { x, y, z } = actor.ped;
            return { x, y, z, lod: actor.lod, distance: Math.hypot(x - player.x, z - player.z) };
          }).sort((a, b) => a.distance - b.distance);
      });
      if (seen.length) break;
    }
    const info = await page.evaluate(() => {
      const template = AMD.CHAR.tpl.resident14;
      const models = AMD.PEDPOOL.list.filter((actor) => actor.model === 'resident14' && actor.ped);
      const layerTriangles = [0, 0];
      template.traverse((mesh) => {
        if (mesh.isMesh && !mesh.name.endsWith('_GKnee')) {
          const lod = Number(mesh.name.endsWith('_L1'));
          layerTriangles[lod] += mesh.geometry.index.count / 3;
        }
      });
      const skeletons = new Set();
      models[0]?.obj.traverse((mesh) => {
        if (mesh.isSkinnedMesh) skeletons.add(mesh.skeleton);
      });
      return {
        avatar: AMD.WALK.av.model, layerTriangles, instances: models.length,
        skeletons: skeletons.size,
        joints: models[0]?.obj.getObjectByName('Ch12_Body').skeleton.bones.length,
        clips: Object.keys(AMD.CHAR.info.resident14.clips),
      };
    });
    if (seen.length) {
      await page.evaluate(({ x, z }) => {
        const walk = AMD.WALK;
        walk.yaw = Math.atan2(walk.P.x - x, walk.P.z - z);
        walk.pitch = .11;
        walk.lookT = performance.now();
      }, seen[0]);
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(out, 'captures/resident-street.jpg'), type: 'jpeg', quality: 90 });
    }
    const passed = seen.length > 0 && info.instances <= 3 && info.layerTriangles[0] < 11000
      && info.layerTriangles[1] < 4000 && info.skeletons === 1 && !errors.length && !failed.length;
    write(path.join(out, 'resident-check.json'), { seen, info, errors, failed, passed });
    if (!passed) throw Error('Resident roster and LOD check failed');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
