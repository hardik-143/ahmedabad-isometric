// Compare the same physical viewpoint and time on both desktop profiles.
const path = require('node:path');
const { launch, position, write } = require('../capture.cjs');
const sites = require('./views.json');
const output = path.resolve(__dirname, '../../../docs/graphics/phase13');
const url = process.argv[2],
  rows = {};
(async () => {
  for (const tier of ['High', 'Ultra']) {
    const storageState = {
      cookies: [],
      origins: [
        {
          origin: new URL(url).origin,
          localStorage: [{ name: 'amd-graphics-v1', value: JSON.stringify({ name: tier }) }],
        },
      ],
    };
    const { browser, page, errors, failed } = await launch(url, { storageState });
    try {
      for (const [time, id] of [
        ['morning', 'water'],
        ['noon', 'navrangpura'],
        ['golden', 'commercial'],
        ['night', 'old-city'],
      ]) {
        const site = sites.find((s) => s.id === id);
        await position(page, site);
        await page.evaluate((t) => AMD.setTime(t), time);
        await page.waitForFunction((t) => Math.abs(AMD.tod.elev - AMD.TIMES[t].elev) < 0.001, time);
        if (tier === 'Ultra')
          await page.evaluate((c) => {
            graphicsQA.lock = c;
          }, rows[time].High.camera);
        await page.waitForTimeout(700);
        const state = await page.evaluate(() => ({
          tier: AMD.graphics.tier,
          camera: graphicsQA.camera,
          tod: AMD.tod.elev,
          night: AMD.U.uNight.value,
        }));
        if (!rows[time]) rows[time] = { site: id };
        rows[time][tier] = state;
        if (tier === 'Ultra' && JSON.stringify(state.camera) !== JSON.stringify(rows[time].High.camera))
          throw Error('Camera mismatch');
        await page.screenshot({
          path: path.join(output, 'captures', time + '-' + tier + '.jpg'),
          type: 'jpeg',
          quality: 83,
        });
      }
      if (errors.length || failed.length) throw Error(JSON.stringify({ errors, failed }));
    } finally {
      await browser.close();
    }
  }
  write(path.join(output, 'time-of-day.json'), rows);
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
