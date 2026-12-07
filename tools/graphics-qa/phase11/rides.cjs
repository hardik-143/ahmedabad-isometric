// Supplement the route captures with the two playable models at normal orbit/zoom.
const path = require('node:path');
const { launch, position, write, docs } = require('../capture.cjs');
const route = require('../views.json').find((v) => v.id === 'transit');
// Test only the authored vehicle surfaces. Nearby viaduct columns, the rider's own
// body and other pedestrians are intentionally outside this aperture measurement.
async function measureOpenings() {
  const THREE = await import('three');
  const walk = AMD.WALK,
    vehicle = walk.rideMesh,
    actor = walk.av;
  vehicle.updateWorldMatrix(true, true);
  actor.obj.updateWorldMatrix(true, true);
  const cameraOrigin = new THREE.Vector3().fromArray(graphicsQA.camera.position);
  const side = new THREE.Vector3(0, 0, 1).transformDirection(vehicle.matrixWorld);
  const ray = new THREE.Raycaster();
  const points = {};
  for (const [key, bone] of Object.entries({
    head: 'Head',
    neck: 'Neck',
    leftShoulder: 'LeftArm',
    rightShoulder: 'RightArm',
    chest: 'Spine2',
  })) {
    const joint =
      actor.obj.getObjectByName('mixamorig' + bone) || actor.obj.getObjectByName('mixamorig:' + bone);
    if (!joint) throw Error('Missing driver landmark ' + bone);
    const world = joint.getWorldPosition(new THREE.Vector3());
    points[key] = { local: vehicle.worldToLocal(world.clone()).toArray() };
    const origins = {
      camera: cameraOrigin,
      positiveSide: world.clone().addScaledVector(side, 3.5),
      negativeSide: world.clone().addScaledVector(side, -3.5),
    };
    for (const [from, origin] of Object.entries(origins)) {
      const direction = world.clone().sub(origin);
      ray.far = direction.length() - 0.015;
      ray.set(origin, direction.normalize());
      const hits = ray.intersectObject(vehicle, true);
      const glazing = (hit) => {
        const source = hit.object.material;
        const m = Array.isArray(source) ? source[hit.face.materialIndex] : source;
        return hit.object.name === 'Auto glazing' || (m.transparent && m.opacity < 1) || m.transmission > 0;
      };
      const opaque = hits.find((hit) => !glazing(hit)),
        glass = hits.find(glazing);
      points[key][from] = {
        clear: !opaque,
        opaqueDistanceM: opaque ? +opaque.distance.toFixed(3) : null,
        glazingDistanceM: glass ? +glass.distance.toFixed(3) : null,
      };
    }
  }
  const wheels = vehicle.userData.spin?.wheels || [];
  return {
    mode: walk.mode,
    position: [walk.P.x, walk.P.y, walk.P.z],
    orbit: walk.yaw,
    pitch: walk.pitch,
    distance: walk.dist,
    model: actor.model,
    camera: graphicsQA.camera,
    bodyVertices: vehicle.geometry.attributes.position.count,
    bodyTriangles: (vehicle.geometry.index?.count || vehicle.geometry.attributes.position.count) / 3,
    wheelCount: wheels.length,
    wheels: wheels.map((w) => w.getWorldPosition(new THREE.Vector3()).toArray()),
    pose: actor.cur,
    driverLandmarks: points,
  };
}
async function main() {
  const { page, browser, errors, failed } = await launch(process.argv[2]);
  const folder = path.join(docs, 'phase11'),
    poses = [];
  try {
    for (const mode of ['scooter', 'auto']) {
      await position(page, { ...route, mode });
      await page.keyboard.down('w');
      await page.waitForTimeout(1350);
      await page.keyboard.up('w');
      // The same distance and yaw controls as wheel zoom and horizontal orbit.
      await page.evaluate((mode) => {
        const w = AMD.WALK;
        w.yaw += mode === 'auto' ? 2.12 : 1.86;
        w.lookT = performance.now();
        w.dist = mode === 'auto' ? 4.4 : 3.5;
        w.pitch = 0.16;
      }, mode);
      await page.waitForTimeout(600);
      await page.screenshot({
        path: path.join(folder, 'captures', mode + '-player.jpg'),
        type: 'jpeg',
        quality: 90,
      });
      const evidence = await page.evaluate(measureOpenings);
      poses.push(evidence);
      if (evidence.wheelCount !== (mode === 'auto' ? 3 : 2)) throw Error('Wrong wheel count for ' + mode);
      for (const [name, sightline] of Object.entries(evidence.driverLandmarks)) {
        if (!sightline.positiveSide.clear || !sightline.negativeSide.clear) {
          throw Error(`${mode} bodywork obscures ${name} at the open side of the seat`);
        }
      }
    }
    write(path.join(folder, 'ride-views.json'), { poses, errors, failed });
    if (errors.length || failed.length) throw Error('Model view check failed');
  } finally {
    await browser.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
