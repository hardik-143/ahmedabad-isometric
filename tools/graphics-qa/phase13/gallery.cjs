const path = require('node:path');
const { chromium } = require('playwright-core');
const { write } = require('../capture.cjs');
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  });
  try {
    const page = await browser.newPage(),
      errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(process.argv[2]);
    const names = await page.locator('#site option').evaluateAll((opts) => opts.map((o) => o.value));
    const urls = new Set();
    for (const id of names) {
      await page.locator('#site').selectOption(id);
      await page.locator('#mode').selectOption('five');
      const images = await page.locator('#images img').evaluateAll(async (list) =>
        Promise.all(
          list.map(async (img) => {
            await img.decode();
            return [img.currentSrc, img.naturalWidth, img.naturalHeight];
          }),
        ),
      );
      if (images.length !== 5 || images.some((a) => a[1] !== 1366 || a[2] !== 768))
        throw Error('Incomplete images at ' + id);
      images.forEach((a) => urls.add(a[0]));
    }
    await page.locator('#mode').selectOption('history');
    await page.locator('#site').selectOption('hero');
    await page.locator('#detail').selectOption('portrait');
    await page.locator('#position').press('Home');
    await page.locator('#position').press('ArrowRight');
    const wipe = await page.locator('.upper').evaluate((e) => getComputedStyle(e).clipPath);
    const media = await page.locator('video, #details img').evaluateAll(async (all) =>
      Promise.all(
        all.map(async (m) => {
          const r = await fetch(m.src, { method: 'HEAD' });
          return { url: new URL(m.src).pathname, status: r.status };
        }),
      ),
    );
    if (errors.length || urls.size !== 200 || !wipe.includes('99%') || media.some((m) => m.status !== 200))
      throw Error(JSON.stringify({ errors, wipe, media }));
    write(path.resolve(__dirname, '../../../docs/graphics/phase13/gallery-check.json'), {
      cameras: names.length,
      decoded: urls.size,
      wipe,
      media,
      errors,
    });
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
