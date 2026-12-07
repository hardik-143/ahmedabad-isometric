const path = require('node:path');
const { launch, position, sample, write, docs } = require('./capture.cjs');
const [label = 'after', url = 'http://127.0.0.1:7812/?hq'] = process.argv.slice(2);
const river = require('./views.json')[0];
const highway = { id: 'sg-highway', x: -7040, z: 960, face: [-7024, 900], pitch: 0.1 };
async function main() {
  const { browser, page: p, errors, failed } = await launch(url);
  const result = { errors, failed, route: [] },
    file = path.join(docs, 'traversal-' + label + '.json');
  try {
    const cdp = await p.context().newCDPSession(p);
    const crossing = await p.evaluate(() => {
      const R = AMD.ROADS,
        m = AMD.META;
      const name = m.roadNames.indexOf('Chimanlal Girdharlal Road');
      for (let i = 0; i < R.n; i++) {
        if (R.name[i] !== name) continue;
        for (let j = R.start[i]; j < R.start[i] + R.lens[i] - 1; j++) {
          const ax = R.xy[2 * j] * 0.5,
            az = R.xy[2 * j + 1] * 0.5,
            bx = R.xy[2 * j + 2] * 0.5,
            bz = R.xy[2 * j + 3] * 0.5;
          if (az * bz >= 0 || Math.min(az, bz) > -3 || Math.max(az, bz) < 3) continue;
          const u = -az / (bz - az),
            cx = ax + u * (bx - ax),
            len = Math.hypot(bx - ax, bz - az);
          const dx = (bx - ax) / len,
            dz = (bz - az) / len,
            offset = (-R.hw[i] / 10) * 0.4;
          const x = cx - dx * 5 - dz * offset,
            z = -dz * 5 + dx * offset;
          return {
            id: 'CG Road boundary',
            x,
            z,
            face: [x + dx * 40, z + dz * 40],
            pitch: 0.12,
            mode: 'scooter',
          };
        }
      }
      throw Error('Missing CG Road crossing');
    });
    await position(p, crossing);
    const start = await p.evaluate(() => [AMD.WALK.P.x, AMD.WALK.P.z]);
    await p.keyboard.down('w');
    const run = await sample(p, 7200);
    await p.keyboard.up('w');
    const end = await p.evaluate(() => [AMD.WALK.P.x, AMD.WALK.P.z]);
    result.scooter = {
      name: crossing.id,
      start,
      end,
      distance: +Math.hypot(start[0] - end[0], start[1] - end[1]).toFixed(1),
      crossedChunk: Math.floor(start[1] / 1000) !== Math.floor(end[1] / 1000),
      ...run,
    };
    const begin = Date.now();
    for (let i = 0; i < 16; i++) {
      const loc = i % 2 ? highway : river;
      // Arm the frame observer before the map jump and include the first eviction/rebuild.
      const timed = await sample(p, 6300, () =>
        p.evaluate((v) => {
          const w = AMD.WALK;
          while (w.mode !== 'walk') AMD.cycleRide();
          AMD.travelTo(v);
          w.pitch = v.pitch;
          w.dist = 5.2;
        }, loc),
      );
      await p.waitForFunction(() => !AMD.STR.busy && !AMD.STR.pend.length && !AMD.queue, null, {
        timeout: 60000,
      });
      await cdp.send('HeapProfiler.collectGarbage');
      const settled = await p.evaluate(() => ({
        geometries: AMD.renderer.info.memory.geometries,
        textures: AMD.renderer.info.memory.textures,
        heapAfterGcMiB: +(performance.memory.usedJSHeapSize / 1048576).toFixed(1),
        resident: AMD.chunks.filter((c) => c.sd).length,
        failures: AMD.chunks.filter((c) => c.sdFail).length,
        contextLost: AMD.renderer.getContext().isContextLost(),
      }));
      result.route.push({
        stop: loc.id,
        elapsedS: +((Date.now() - begin) / 1000).toFixed(2),
        fps: timed.fps,
        p95Ms: timed.p95Ms,
        maxMs: timed.maxMs,
        ...settled,
      });
      console.log(loc.id, JSON.stringify(result.route.at(-1)));
      write(file, result);
    }
    if (!result.scooter.crossedChunk || errors.length || failed.length) process.exitCode = 1;
  } finally {
    write(file, result);
    await browser.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
