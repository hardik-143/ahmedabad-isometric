const path = require('node:path');
const { launch, ready, position, sample, write, docs } = require('./capture.cjs');
const river = require('./views.json')[0];
async function main() {
  const url = process.argv[2] || 'http://127.0.0.1:7812/';
  const { browser, page: p, errors, failed } = await launch(url),
    result = { presets: {}, errors, failed };
  try {
    result.auto = await p.evaluate(() => AMD.graphics.tier);
    for (const name of ['Low', 'Medium', 'High', 'Ultra', 'Custom']) {
      await p.locator('#wkGear').click();
      await p.locator('[data-a=graphics]').click();
      await p.locator('#graphicsForm select[name=preset]').selectOption(name === 'Custom' ? 'Medium' : name);
      if (name === 'Custom') {
        await p.locator('#graphicsForm select[name=water]').selectOption('3');
        await p.locator('#graphicsForm select[name=shadows]').selectOption('0');
      }
      await Promise.all([
        p.waitForNavigation({ waitUntil: 'domcontentloaded' }),
        p.locator('#graphicsForm [value=restart]').click(),
      ]);
      await ready(p);
      await position(p, river);
      const configuration = await p.evaluate(() => ({
        active: AMD.graphics.preset,
        water: AMD.graphics.water,
        shadows: AMD.graphics.shadows,
        stored: JSON.parse(localStorage.getItem('amd-graphics-v1')).name,
        aa: AMD.renderer.getContext().getContextAttributes().antialias,
        shadowMap: AMD.sun.shadow.mapSize.x,
        shadowEnabled: AMD.renderer.shadowMap.enabled,
      }));
      if (configuration.active !== name || configuration.stored !== name)
        throw Error(JSON.stringify(configuration));
      if (name === 'Custom' && (configuration.water !== 3 || configuration.shadows !== 0))
        throw Error('Custom values did not persist');
      result.presets[name] = { ...configuration, ...(await sample(p)) };
      if (name === 'High') {
        await p.setViewportSize({ width: 1920, height: 1080 });
        await p.waitForTimeout(2200);
        result.high1080p = await sample(p);
        await p.setViewportSize({ width: 1366, height: 768 });
      }
      if (name === 'Low') {
        const cdp = await p.context().newCDPSession(p);
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
        await p.waitForTimeout(2500);
        result.lowCpuThrottled4x = await sample(p);
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
        await cdp.detach();
      }
      console.log(name, result.presets[name].fps, configuration);
      write(path.join(docs, 'presets.json'), result);
    }
    if (errors.length || failed.length) process.exitCode = 1;
  } finally {
    await browser.close();
  }
  const mobile = await launch(url, {
    viewport: { width: 844, height: 390 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  try {
    await position(mobile.page, river);
    result.mobileEmulated = await mobile.page.evaluate(() => ({
      selected: AMD.graphics.tier,
      joystickVisible: !!document.querySelector('#wkJoy').offsetWidth,
      viewport: [innerWidth, innerHeight],
      dpr: devicePixelRatio,
      pointerCoarse: matchMedia('(pointer: coarse)').matches,
    }));
    result.mobileEmulated.sample = await sample(mobile.page);
    if (!result.mobileEmulated.joystickVisible || !result.mobileEmulated.pointerCoarse)
      throw Error('Touch controls absent');
    errors.push(...mobile.errors);
    failed.push(...mobile.failed);
    if (errors.length || failed.length) process.exitCode = 1;
    write(path.join(docs, 'presets.json'), result);
  } finally {
    await mobile.browser.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
