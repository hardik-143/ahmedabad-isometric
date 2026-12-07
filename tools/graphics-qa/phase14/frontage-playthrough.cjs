const fs = require('node:fs');
const path = require('node:path');
const { launch, position, write } = require('../capture.cjs');
const { recordCanvas } = require('../motion.cjs');

const url = process.argv[2];
const out = process.env.QA_OUTPUT_DIR || path.resolve(__dirname, '../../../docs/graphics/phase14');
const media = path.join(out, 'captures');
const cameras = require('../phase13/views.json');
const routes = [
  {
    id: 'bhadra-lane-walk', label: 'Bhadra lane · doors and exposed upper galleries',
    view: cameras.find(v => v.id === 'bhadra-street'), walkMs: 7200, orbit: 70,
  },
  {
    id: 'bopal-court-entry', label: 'Bopal · footpath and residential court',
    view: { x: -12417.82, z: 398.33, face: [-12407.72,397.98], pitch: .12 },
    walkMs: 6650, orbit: -87,
  },
  {
    id: 'chandkheda-court-entry', label: 'Chandkheda · paved apartment approach',
    view: { x: 1876.13, z: -8928.44, face: [1878.97,-8937.4], pitch: .12 },
    walkMs: 6200, orbit: 86,
  },
];

async function walkingAndOrbit(page, walkMs, orbit) {
  await page.waitForTimeout(420);
  await page.keyboard.down('w');
  await page.waitForTimeout(walkMs);
  await page.keyboard.up('w');
  await page.waitForTimeout(250);
  await page.mouse.move(641, 370);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(641 + orbit, 368, { steps: 20 });
  await page.mouse.up({ button: 'right' });
}

async function main() {
  const { browser, page, errors, failed } = await launch(url);
  const observations = [];
  try {
    fs.mkdirSync(media, { recursive: true });
    await page.evaluate(() => AMD.setTime('noon'));
    await page.keyboard.press('CapsLock');
    for (const { id, label, view, walkMs, orbit } of routes) {
      await position(page, view);
      await page.waitForFunction(() => AMD.DRESS.frontage?.authored && AMD.DRESS.cells.size >= 10);
      await page.waitForTimeout(1300);
      const street = await page.evaluate(({x,z}) => {
        const d = AMD.DRESS;
        const r = 52;
        const close = p => (p.x-x)**2 + (p.z-z)**2 < r*r;
        const art = [...d.frontage.cells.values()].flat().filter(p => close(p) &&
          d.frontage.pools.get(p.kind)?.authored);
        const active = {};
        for (const p of art) active[p.kind] = (active[p.kind] || 0) + 1;
        return { families: active, courts: [...d.cells.values()].flatMap(c => c.m.courtSites).filter(close) };
      }, view);
      const file = id + '.mp4';
      const [clip] = await Promise.all([
        recordCanvas(page, path.join(media, file), [], 10500),
        walkingAndOrbit(page, walkMs, orbit),
      ]);
      await page.screenshot({ path: path.join(media, id+'.jpg'), type:'jpeg', quality:88 });
      if (clip.distanceM < 5 || !Object.keys(street.families).length)
        throw Error('Incomplete walk ' + id);
      observations.push({ id, file, label, view, street, ...clip });
    }
    if (errors.length || failed.length) throw Error(JSON.stringify({ errors, failed }));
  } finally {
    write(path.join(out, 'frontage-playthrough.json'), { browser:browser.version(), observations, errors, failed });
    await browser.close();
  }
}
main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
