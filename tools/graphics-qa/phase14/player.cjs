const path = require('node:path');
const { launch, position, write } = require('../capture.cjs');
const { recordCanvas } = require('../motion.cjs');
const locations = require('../phase13/views.json');
const out = path.resolve(__dirname, '../../../docs/graphics/phase14');
const captures = path.join(out, 'captures');

(async () => {
  const { browser, page, errors, failed } = await launch(process.argv[2]);
  try {
    await position(page, locations.find((x) => x.id === 'hero'));
    const rig = await page.evaluate(() => {
      const player = AMD.WALK.av;
      const visible = [];
      const skeletons = new Set();
      player.obj.traverse((node) => {
        if (!node.isSkinnedMesh || !node.visible) return;
        skeletons.add(node.skeleton);
        visible.push({
          name: node.name, triangles: node.geometry.index.count / 3,
          normalMapped: Boolean(node.material.normalMap),
        });
      });
      const body = player.obj.getObjectByName('Ch12_Body');
      const lid = body.geometry.morphAttributes.position[0];
      let displacedLidVertices = 0;
      for (let i = 0; i < lid.count; i++) {
        if (lid.getX(i) || lid.getY(i) || lid.getZ(i)) displacedLidVertices++;
      }
      return {
        model: player.model, visible, skeletons: skeletons.size,
        joints: body.skeleton.bones.length,
        morph: body.morphTargetDictionary,
        displacedLidVertices,
        clips: Object.keys(AMD.CHAR.info[player.model].clips),
      };
    });
    const blink = await page.evaluate(() => new Promise((resolve) => {
      const owner = AMD.WALK.av.blink;
      let min = 1, max = 0, peakFrames = 0;
      const start = performance.now();
      function poll(now) {
        const value = owner.mesh.morphTargetInfluences[owner.index];
        min = Math.min(value, min);
        max = Math.max(value, max);
        if (value > .5) peakFrames++;
        if (now - start > 6200) resolve({ min, max, peakFrames, completedBlinks: owner.count });
        else requestAnimationFrame(poll);
      }
      requestAnimationFrame(poll);
    }));
    await position(page, {...locations.find((x) => x.id === 'commercial'), mode:'scooter'});
    await page.evaluate(() => {
      const w=AMD.WALK;
      w.yaw+=1.17;
      w.lookT=performance.now();
      w.dist=3;
      w.pitch=.12;
    });
    await page.waitForTimeout(300);
    const seating = await page.evaluate(() => {
      const w=AMD.WALK, model=w.av;
      const sample=(name) => {
        const bone=model.obj.getObjectByName('mixamorig'+name);
        return w.holder.worldToLocal(bone.getWorldPosition(bone.position.clone())).toArray();
      };
      const left=sample('LeftHandMiddle1'), right=sample('RightHandMiddle1');
      const gripError=(a)=>Math.hypot(a[0]-.44,a[1]-1.04,Math.max(.28-Math.abs(a[2]),Math.abs(a[2])-.38,0));
      return {
        mode:w.mode, knuckleL:left, knuckleR:right, hips:sample('Hips'),
        leftErrorM:gripError(left), rightErrorM:gripError(right),
        window:graphicsQA.camera,
      };
    });
    await page.screenshot({path:path.join(captures,'player-scooter-fit.jpg'), type:'jpeg',quality:89});
    await position(page, locations.find((x) => x.id === 'navrangpura'));
    const motion = recordCanvas(page, path.join(captures,'player-body-motion.mp4'), [], 12500);
    await page.waitForFunction(() => window.qaMovie?.recorder.state === 'recording');
    await page.keyboard.down('w');
    await page.waitForTimeout(2100);
    await page.keyboard.down('Shift');
    await page.waitForTimeout(1700);
    await page.keyboard.press('Space');
    await page.waitForTimeout(1200);
    await page.keyboard.up('Shift');
    await page.keyboard.up('w');
    await page.mouse.move(650,350);
    await page.mouse.down({button:'right'});
    await page.mouse.move(1000,355,{steps:18});
    await page.mouse.up({button:'right'});
    await page.keyboard.down('w');
    await page.waitForTimeout(2300);
    await page.keyboard.up('w');
    const recording=await motion;
    const passed = !errors.length && !failed.length && rig.joints === 65 && rig.skeletons === 1
      && rig.morph.Blink === 0 && blink.max > .8 && blink.min === 0 && recording.distanceM > 5
      && seating.mode === 'scooter' && seating.leftErrorM < .08 && seating.rightErrorM < .08;
    write(path.join(out,'player-check.json'), {browser:browser.version(),rig,blink,seating,recording,errors,failed,passed});
    if (!passed) throw Error('Replacement player check failed');
  } finally {
    await browser.close();
  }
})().catch((e)=>{console.error(e);process.exitCode=1;});
