// Follow a clear section of an ordinary street in both directions. Turning
// uses the same RMB orbit and W/Shift/Caps Lock controls as normal gameplay.
const path = require('node:path');
const { launch, position, write, install, measure } = require('../phase11/observe.cjs');
const sites = require('./views.json');
const output = path.resolve(__dirname, '../../../docs/graphics/phase13/gait-traversal.json');
(async () => {
  const { browser, page, errors, failed } = await launch(process.argv[2]);
  const legs = [];
  try {
    await page.evaluate(install);
    for (const mode of ['walk', 'run']) {
      const site = sites.find((v) => v.id === 'naranpura');
      await position(page, site);
      const heading = await page.evaluate(() => AMD.WALK.yaw);
      if (mode === 'walk') await page.keyboard.press('CapsLock');
      else await page.keyboard.down('Shift');
      for (let leg = 0; leg < 4; leg++) {
        const diff = await page.evaluate(
          (yaw) => Math.atan2(Math.sin(yaw - AMD.WALK.yaw), Math.cos(yaw - AMD.WALK.yaw)),
          heading + (leg % 2) * Math.PI,
        );
        const startX = 683;
        await page.mouse.move(startX, 348);
        await page.mouse.down({ button: 'right' });
        await page.mouse.move(startX - diff / 0.006, 348, { steps: 16 });
        await page.mouse.up({ button: 'right' });
        const start = await page.evaluate(() => [AMD.WALK.P.x, AMD.WALK.P.z]);
        await page.keyboard.down('w');
        const sample = await measure(page, 15000);
        await page.keyboard.up('w');
        const end = await page.evaluate(() => [AMD.WALK.P.x, AMD.WALK.P.z]);
        const distance = Math.hypot(end[0] - start[0], end[1] - start[1]);
        legs.push({ mode, leg: leg + 1, start, end, distance, sample });
        write(output, { legs, errors, failed });
        console.log(mode, leg + 1, distance);
      }
      if (mode === 'walk') await page.keyboard.press('CapsLock');
      else await page.keyboard.up('Shift');
    }
    if (errors.length || failed.length || legs.some((r) => r.distance < (r.mode === 'walk' ? 12 : 40)))
      throw Error('Inspect gait distances and browser errors');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
