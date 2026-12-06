// Run against the served build with the exact npm packages checked by capture.cjs.
const path = require('node:path');
const { launch, sample, write, docs } = require('./capture.cjs');
const url = process.argv[2] || 'http://127.0.0.1:7812/?hq';
const output = path.join(docs, 'transit-soak.json');

async function board(page) {
  const station = await page.evaluate(() => {
    const s = AMD.TR.metro.stations.find((s) => s.n === 'Gandhigram');
    AMD.travelTo({ x: s.x, z: s.z, face: [s.x + 1, s.z] });
    return { id: s.id, name: s.n, x: s.x, z: s.z };
  });
  await page.waitForTimeout(700);
  await page.keyboard.press('e');
  await page.waitForFunction(() => AMD.WALK.ride?.kind === 'metro', null, { timeout: 3000 });
  await page.keyboard.press('q'); // Skip only the initial platform wait.
  await page.waitForFunction(() => AMD.WALK.ride?.phase === 'ride' && AMD.WALK.ride.pose, null, {
    timeout: 16000,
  });
  return station;
}

function observeRide() {
  const ride = AMD.WALK.ride, start = performance.now();
  const names = new Map(AMD.TR.metro.stations.map((s) => [s.id, s.n]));
  const visits = [], gl = AMD.renderer.getContext();
  let lastPoint, lastStation, distance = 0, interrupted = false, contextLost = false;
  gl.canvas.addEventListener('webglcontextlost', () => { contextLost = true; });
  function tick() {
    if (AMD.WALK.ride !== ride || ride.phase !== 'ride' || graphicsQA.lock) interrupted = true;
    if (interrupted) return;
    const { x, y, z, sid } = ride.pose;
    if (lastPoint) distance += Math.hypot(x - lastPoint[0], z - lastPoint[1]);
    lastPoint = [x, z];
    if (sid && sid !== lastStation) {
      visits.push({ id: sid, name: names.get(sid), seconds: Math.round((performance.now() - start) / 1000),
        pose: [x, y, z].map((n) => +n.toFixed(2)) });
    }
    lastStation = sid;
  }
  tick();
  const interval = setInterval(tick, 1000);
  window.readTransitSoak = (finish) => {
    tick();
    if (finish) clearInterval(interval);
    const current = AMD.WALK.ride, p = current?.pose;
    const boneTextures = new Set();
    for (const actor of AMD.PEDPOOL.list) actor.obj.traverse(mesh => {
      const texture = mesh.skeleton?.boneTexture;
      const handle = texture && AMD.renderer.properties.get(texture).__webglTexture;
      if (handle) boneTextures.add(handle);
    });
    return { seconds: +((performance.now() - start) / 1000).toFixed(1), mode: AMD.WALK.mode,
      kind: current?.kind, phase: current?.phase, train: ride.nx.k, pose: p && [p.x, p.y, p.z],
      dockedAt: p?.sid, underground: !!p?.ug, distanceM: Math.round(distance), interrupted,
      pooledActors: AMD.PEDPOOL.list.length, pooledBoneTextures: boneTextures.size,
      contextLost: contextLost || gl.isContextLost(), visits: visits.slice() };
  };
}

async function postGC(page, cdp) {
  // Drop the profiler's frame arrays before forcing GC between measured windows.
  await page.evaluate(() => { graphicsQA.samples.length = graphicsQA.gpu.length = 0; });
  await cdp.send('HeapProfiler.collectGarbage');
  const { usedSize } = await cdp.send('Runtime.getHeapUsage');
  return +(usedSize / 1048576).toFixed(2);
}

async function main() {
  const result = { url, startedUTC: new Date().toISOString(), status: 'running', windowSeconds: 60, windows: [] };
  let browser;
  try {
    const launched = await launch(url);
    browser = launched.browser;
    const { page, errors, failed } = launched;
    Object.assign(result, { browser: browser.version(), errors, failed });
    result.context = await page.evaluate(() => {
      const gl = AMD.renderer.getContext(), dbg = gl.getExtension('WEBGL_debug_renderer_info');
      return { renderer: gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
        webgl: gl.getParameter(gl.VERSION), platform: navigator.platform, cpuThreads: navigator.hardwareConcurrency,
        viewport: [innerWidth, innerHeight], dpr: devicePixelRatio, graphics: AMD.graphics, timeOfDay: AMD.tod };
    });
    result.origin = await board(page);
    await page.evaluate(observeRide);
    const cdp = await page.context().newCDPSession(page);
    result.initialPostGcHeapMiB = await postGC(page, cdp);
    write(output, result);
    for (let minute = 1; minute <= 10; minute++) {
      const frame = await sample(page, 60000);
      const { visits, ...ride } = await page.evaluate((last) => readTransitSoak(last), minute === 10);
      const postGcHeapMiB = await postGC(page, cdp);
      result.windows.push({ minute, ...frame, ride, postGcHeapMiB });
      result.stationVisits = visits;
      write(output, result);
      console.log('Minute', minute, frame.fps + ' FPS', ride.distanceM + ' m', postGcHeapMiB + ' MiB');
      if (ride.interrupted || ride.contextLost || frame.streamFailures || !frame.camera || errors.length || failed.length)
        throw Error('Ride, camera, WebGL, streaming or asset failure during minute ' + minute);
    }
    if (!result.stationVisits.some((v) => v.id !== result.origin.id) || result.windows.at(-1).ride.distanceM < 100)
      throw Error('Did not observe a train arrival at a distinct station');
    result.status = 'passed';
  } catch (e) {
    result.status = 'failed';
    result.error = e.message;
    throw e;
  } finally {
    result.finishedUTC = new Date().toISOString();
    write(output, result);
    if (browser) await browser.close();
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
