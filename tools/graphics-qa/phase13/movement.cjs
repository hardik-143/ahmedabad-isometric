// Capture the normal follow camera during a change of gait, jump, landing and turn.
const path = require('node:path');
const { launch, position, write } = require('../capture.cjs');
const { recordCanvas } = require('../motion.cjs');
const sites = require('./views.json');
const output = path.resolve(__dirname, '../../../docs/graphics/phase13');
(async () => {
  const { browser, page, errors, failed } = await launch(process.argv[2]);
  try {
    await position(
      page,
      sites.find((v) => v.id === 'navrangpura'),
    );
    const destination = path.join(output, 'captures', 'character-and-crowns.mp4');
    const clip = recordCanvas(page, destination, [], 12500);
    await page.waitForFunction(() => window.qaMovie?.recorder.state === 'recording');
    await page.keyboard.down('w');
    await page.waitForTimeout(2100);
    await page.keyboard.down('Shift');
    await page.waitForTimeout(1600);
    await page.keyboard.press('Space');
    await page.waitForTimeout(1000);
    await page.keyboard.up('Shift');
    await page.keyboard.up('w');
    await page.waitForTimeout(1000);
    await page.mouse.move(650, 350);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(1060, 345, { steps: 20 });
    await page.mouse.up({ button: 'right' });
    await page.keyboard.down('w');
    await page.waitForTimeout(3100);
    await page.keyboard.up('w');
    const r = await clip;
    await page.screenshot({
      path: path.join(output, 'captures', 'character-and-crowns.jpg'),
      type: 'jpeg',
      quality: 86,
    });
    if (errors.length || failed.length || r.distanceM < 3) throw Error(JSON.stringify({ r, errors, failed }));
    write(path.join(output, 'movement.json'), { browser: browser.version(), ...r, errors, failed });
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
