const path = require('node:path');
const { launch, write, output, install, measure } = require('./observe.cjs');
const [build, url] = process.argv.slice(2);
if (!['phase1', 'phase11', 'phase12'].includes(build) || !url) throw Error('Pass phase1|phase11|phase12 and served URL');
async function run() {
  const { browser, page, errors, failed } = await launch(url);
  const result = {
    build,
    url,
    started: new Date().toISOString(),
    browser: browser.version(),
    minutes: [],
    errors,
    failed,
  };
  const file = path.join(output, 'metro-' + build + '.json');
  try {
    await page.evaluate(install);
    result.departure = await page.evaluate(() => {
      const s = AMD.TR.metro.stations.find((x) => x.n === 'Gandhigram');
      AMD.travelTo({ x: s.x, z: s.z, face: [s.x + 1, s.z] });
      return s.n;
    });
    await page.waitForTimeout(700);
    await page.keyboard.press('e');
    await page.waitForFunction(() => AMD.WALK.ride?.kind === 'metro');
    await page.keyboard.press('q');
    await page.waitForFunction(() => AMD.WALK.ride?.phase === 'ride' && AMD.WALK.ride.pose);
    await page.evaluate(() => {
      const start = performance.now(),
        ride = AMD.WALK.ride,
        names = new Map(AMD.TR.metro.stations.map((s) => [s.id, s.n]));
      const route = (window.rideQA = { visits: [], metres: 0, interrupted: false });
      let last;
      setInterval(() => {
        if (AMD.WALK.ride !== ride || ride.phase !== 'ride') route.interrupted = true;
        const p = ride.pose;
        if (!p) return;
        if (last) route.metres += Math.hypot(p.x - last.x, p.z - last.z);
        if (p.sid && p.sid !== last?.sid)
          route.visits.push({
            station: names.get(p.sid),
            id: p.sid,
            at: performance.now(),
            sec: (performance.now() - start) / 1000,
          });
        last = { x: p.x, z: p.z, sid: p.sid };
      }, 300);
    });
    const cdp = await page.context().newCDPSession(page);
    for (let minute = 1; minute <= 10; minute++) {
      const sample = await measure(page, 60000);
      const ride = await page.evaluate(() => ({
        metres: Math.round(rideQA.metres),
        interrupted: rideQA.interrupted,
        visits: rideQA.visits,
        contextLost: AMD.renderer.getContext().isContextLost(),
      }));
      const { usedSize } = await cdp.send('Runtime.getHeapUsage');
      result.minutes.push({
        minute,
        ...sample,
        heapMiBWithoutForcedGC: +(usedSize / 1048576).toFixed(2),
        ride,
      });
      write(file, result);
      console.log(
        build,
        minute,
        ride.metres,
        sample.fps,
        sample.maxMs,
        sample.chunkRequests,
        sample.spikes.length,
      );
      if (ride.contextLost || ride.interrupted || sample.streamFailures || failed.length || errors.length)
        throw Error('Live ride or WebGL failure');
    }
    await cdp.send('HeapProfiler.collectGarbage');
    result.finalPostGcMiB = +((await cdp.send('Runtime.getHeapUsage')).usedSize / 1048576).toFixed(2);
    result.completed = new Date().toISOString();
  } finally {
    write(file, result);
    await browser.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
