// Compare the same player-camera market view throughout the day on both upper tiers.
const path = require('node:path');
const { launch, write, output, captures, install, measure, position } = require('./observe.cjs');
const market = require('../views.json').find(view => view.id === 'old-city');
const camera = require('../../../docs/graphics/measurements-before.json').views['old-city'].camera;

async function main() {
  const url = new URL(process.argv[2]);
  const uncapped = process.env.QA_UNCAPPED === '1';
  const periods = uncapped ? ['night'] : ['morning', 'noon', 'golden', 'night'];
  const result = { url: url.href, cases: [] };
  for (const tier of ['High', 'Ultra']) {
    const settings = { name: 'amd-graphics-v1', value: JSON.stringify({ name: tier }) };
    const { browser, page, errors, failed } = await launch(url.href, {
      viewport: { width: 1920, height: 1080 },
      storageState: { cookies: [], origins: [{ origin: url.origin, localStorage: [settings] }] },
    });
    try {
      await page.evaluate(install);
      await position(page, market);
      await page.evaluate(pose => { graphicsQA.lock = pose; }, camera);
      for (const time of periods) {
        await page.evaluate(period => AMD.setTime(period), time);
        await page.waitForFunction(period => {
          const target = AMD.TIMES[period];
          return Math.abs(AMD.tod.elev - target.elev) < 0.001 && Math.abs(AMD.tod.night - target.night) < 0.0001;
        }, time);
        await page.waitForTimeout(500);
        const row = await measure(page, 5000);
        const lamps = await page.evaluate(() => {
          const powers = [];
          AMD.group.ground.parent.traverseVisible(object => {
            if (object.isPointLight && object.intensity > 0) powers.push(object.intensity);
          });
          return powers;
        });
        if (tier === 'High' && !uncapped) {
          await page.screenshot({ path: path.join(captures, `manek-${time}.jpg`), type: 'jpeg', quality: 88 });
        }
        result.cases.push({
          tier, time, lamps, buffer: row.buffer, fps: row.fps, onePercentLowFps: row.onePercentLowFps,
          frame: row.frame, cpu: row.cpu, gpu: row.gpu, draws: row.drawP50, triangles: row.trisP50,
        });
      }
      if (errors.length || failed.length) throw Error(JSON.stringify({ errors, failed }));
      result.browser = browser.version();
    } finally {
      await browser.close();
    }
  }
  write(path.join(output, uncapped ? 'lighting-night-uncapped.json' : 'lighting.json'), result);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
