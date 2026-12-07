// Two closer inspections through the existing walk camera. Reuse the first
// build's camera pose exactly, including wall clipping and street elevation.
const path = require('node:path');
const { launch, position, write } = require('../capture.cjs');
const views = require('./views.json'),
  output = path.resolve(__dirname, '../../../docs/graphics/phase13');
const [previous, current] = process.argv.slice(2);
(async () => {
  const result = {};
  for (const [stage, url] of [
    ['phase12', previous],
    ['phase13', current],
  ]) {
    const { browser, page, errors, failed } = await launch(url);
    try {
      for (const id of ['head-side', 'tree-detail']) {
        const ref = views.find((v) => v.id === (id === 'head-side' ? 'hero' : 'navrangpura'));
        await position(page, ref);
        if (id === 'head-side') {
          await page.evaluate(() => {
            const w = AMD.WALK;
            w.yaw += 2.12;
            w.pitch = w.pitchEff = 0.04;
            w.lookT = performance.now();
            w.dist = w.dcur = 2.2;
          });
        } else {
          const tree = await page.evaluate(() => {
            const w = AMD.WALK,
              p = w.P,
              t = AMD.WCOL.T;
            let best = null;
            for (let i = 0; i < t.length; i += 4) {
              const x = t[i],
                z = t[i + 1],
                distance = Math.hypot(x - p.x, z - p.z);
              if (t[i + 3] && distance > 6 && distance < 45 && (!best || distance < best.distance))
                best = { x, z, distance };
            }
            return best;
          });
          if (!tree) throw Error('No nearby survey tree');
          await page.evaluate((t) => {
            const w = AMD.WALK;
            w.yaw = Math.atan2(w.P.x - t.x, w.P.z - t.z);
            w.pitch = w.pitchEff = 0.04;
            w.dist = w.dcur = 2.7;
            w.lookT = performance.now();
          }, tree);
        }
        await page.waitForTimeout(600);
        if (stage === 'phase13')
          await page.evaluate((c) => {
            graphicsQA.lock = c;
          }, result[id].phase12);
        await page.waitForTimeout(450);
        const pose = await page.evaluate(() => graphicsQA.camera);
        if (!result[id]) result[id] = {};
        result[id][stage] = pose;
        await page.screenshot({
          path: path.join(output, 'captures', id + '-' + stage + '.jpg'),
          type: 'jpeg',
          quality: 89,
        });
        if (stage === 'phase13' && JSON.stringify(result[id].phase12) !== JSON.stringify(pose))
          throw Error('Detail camera mismatch');
      }
      if (errors.length || failed.length) throw Error(JSON.stringify({ errors, failed }));
    } finally {
      await browser.close();
    }
  }
  write(path.join(output, 'details.json'), result);
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
