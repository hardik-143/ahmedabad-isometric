const path = require('node:path');
const { launch, position, install, measure, write, output, captures } = require('./observe.cjs');
const { recordCanvas } = require('../motion.cjs');
const views = require('../views.json');
const url = process.argv[2];
if (!url) throw Error('Pass served URL');
const build = process.argv[3] || 'phase11';
const widerCity = ['phase12','phase13'].includes(build);
const routes = [
  {
    id: 'morning-promenade',
    time: 'morning',
    label: 'Lower Sabarmati promenade',
    point: { x: -157, z: 922, face: [-145, 978], pitch: 0.13 },
  },
  {
    id: 'golden-cg-road',
    time: 'golden',
    label: 'CG Road by scooter',
    point: { x: -1461, z: 4, face: [-1449, -53], pitch: 0.12, mode: 'scooter' },
  },
  { id: 'night-manek', time: 'night', label: 'Manek Chowk', point: views.find((v) => v.id === 'old-city') },
  ...(widerCity ? [{id:'satellite-auto', time:'noon',label:'Satellite by auto-rickshaw',point:{...require('../phase12/views.json').find(v=>v.id==='satellite'),mode:'auto'}}] : []),
  { id: 'noon-janmarg', time: 'noon', label: 'M J Library Janmarg BRTS', transit: true },
];
async function boardBus(p) {
  const s = await p.evaluate(() => AMD.TR.brts.stations.find((s) => s.n === 'M J Library'));
  await position(p, { x: s.x, z: s.z, face: [s.x + 1, s.z], pitch: 0.1 });
  await p.keyboard.press('e');
  await p.waitForFunction(() => !!AMD.WALK.ride);
  await p.keyboard.press('q');
  await p.waitForFunction(() => AMD.WALK.ride?.phase === 'ride' && !!AMD.WALK.ride.pose);
  const start = await p.evaluate(() => [AMD.WALK.ride.pose.x, AMD.WALK.ride.pose.z]);
  await p.waitForFunction(
    ([x, z]) => Math.hypot(AMD.WALK.ride.pose.x - x, AMD.WALK.ride.pose.z - z) > 12,
    start,
    { timeout: 60000 },
  );
}
async function run() {
  const { browser, page, errors, failed } = await launch(url);
  const result = { url, browser: browser.version(), clips: [], errors, failed };
  const dest = path.join(output, 'motion-'+build+'.json');
  try {
    await page.evaluate(install);
    for (const route of routes) {
      await page.evaluate((t) => AMD.setTime(t), route.time);
      await page.waitForTimeout(2200);
      if (route.transit) await boardBus(page);
      else await position(page, route.point);
      const lighting = await page.evaluate(() => {
        const lights = [];
        AMD.group.ground.parent.traverseVisible((node) => {
          if ((node.isPointLight || node.isSpotLight) && node.intensity > 0)
            lights.push({
              type: node.type,
              intensity: node.intensity,
              distance: node.distance,
              position: node.position.toArray(),
            });
        });
        return {
          time: AMD.tod,
          night: AMD.U.uNight.value,
          ride: AMD.WALK.ride?.kind || AMD.WALK.mode,
          tier: AMD.graphics.tier,
          localLights: lights,
        };
      });
      const beforeRecording = await measure(page, 5500);
      const file = route.id + '.mp4';
      const clip = await recordCanvas(page, path.join(captures, file), route.transit ? [] : ['w'], 10000);
      await page.screenshot({ path: path.join(captures, route.id + '.jpg'), type: 'jpeg', quality: 90 });
      if (clip.distanceM < 2) throw Error(route.id + ' did not move');
      result.clips.push({ file, route: route.label, time: route.time, ...clip, lighting, beforeRecording });
      if (route.transit) {
        const stops = [],
          origin = await page.evaluate(() => [AMD.WALK.ride.pose.x, AMD.WALK.ride.pose.z]);
        for (let i = 0; i < 3; i++) {
          const sample = await measure(page, 30000);
          const pose = await page.evaluate(() => {
            const ride = AMD.WALK.ride;
            return [ride.pose.x, ride.pose.z, ride.pose.sid, ride.phase];
          });
          stops.push({ sample, pose });
          console.log('Janmarg', i + 1, pose, sample.fps);
        }
        result.extendedBRTS = {
          start: origin,
          windows: stops,
          displacementM: +Math.hypot(
            stops.at(-1).pose[0] - origin[0],
            stops.at(-1).pose[1] - origin[1],
          ).toFixed(1),
        };
        await page.keyboard.press('e');
      }
      write(dest, result);
      console.log(route.id, clip.distanceM);
    }
    if (errors.length || failed.length) throw Error(JSON.stringify({ errors, failed }));
  } finally {
    write(dest, result);
    await browser.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
