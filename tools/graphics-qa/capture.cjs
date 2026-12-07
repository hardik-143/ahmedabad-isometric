// Run with the static site already served. See docs/graphics/validation.md.
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');
const views = require('./views.json');

// Keep the browser's CDN import map exact when using locally cached packages.
const packageRoots = {};
const versions = {};
for (const [lib, want] of Object.entries({
  three: '0.160.0',
  earcut: '3.0.1',
  'playwright-core': '1.65.2',
})) {
  let root = path.dirname(require.resolve(lib));
  while (!fs.existsSync(path.join(root, 'package.json')) && root !== path.dirname(root))
    root = path.dirname(root);
  const installed = JSON.parse(fs.readFileSync(path.join(root, 'package.json')));
  if (installed.name !== lib || installed.version !== want) {
    throw Error(
      'Expected ' + lib + '@' + want + ' for graphics QA, found ' + installed.name + '@' + installed.version,
    );
  }
  packageRoots[lib] = root;
  versions[lib] = installed.version;
}

const [run = 'before', url = 'http://127.0.0.1:7811/?hq'] = process.argv.slice(2);
const docs = process.env.QA_OUTPUT_DIR || path.resolve(__dirname, '../../docs/graphics');
const media = path.join(docs, 'captures');
const baselinePath = path.join(docs, 'measurements-before.json');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const write = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
const pct = (list, p) =>
  list.length
    ? +list
        .slice()
        .sort((a, b) => a - b)
        [Math.floor((list.length - 1) * p)].toFixed(2)
    : null;

// Install before the first frame. Only observe the game's named animation loop.
function instrument() {
  const nativeRaf = window.requestAnimationFrame.bind(window);
  const qa = (window.graphicsQA = { active: false, samples: [], gpu: [], camera: null, lock: null });
  const issuedAt = new WeakMap();
  let tick = 0,
    previous = 0,
    gl,
    timer,
    pending = [];
  window.requestAnimationFrame = function (cb) {
    if (cb.name !== 'frame') return nativeRaf(cb);
    return nativeRaf((now) => {
      const r = window.AMD?.renderer;
      if (!r || !qa.active) {
        previous = 0;
        cb(now);
        return;
      }
      if (!gl) {
        gl = r.getContext();
        timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
      }
      let query;
      if (timer && !gl.getParameter(timer.GPU_DISJOINT_EXT)) {
        while (pending.length && gl.getQueryParameter(pending[0], gl.QUERY_RESULT_AVAILABLE)) {
          const done = pending.shift();
          const gpuMs = gl.getQueryParameter(done, gl.QUERY_RESULT) / 1e6;
          qa.gpu.push(gpuMs);
          if (qa.onGpuResult) qa.onGpuResult(issuedAt.get(done), gpuMs);
          gl.deleteQuery(done);
        }
        if (++tick % 9 === 0 && !gl.getQuery(timer.TIME_ELAPSED_EXT, gl.CURRENT_QUERY)) {
          query = gl.createQuery();
          gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
          if (qa.onGpuResult) issuedAt.set(query, now);
        }
      } else {
        pending.forEach((q) => gl.deleteQuery(q));
        pending = [];
      }
      const reset = r.info.autoReset;
      r.info.autoReset = false;
      r.info.reset();
      const t = performance.now();
      try {
        cb(now);
      } finally {
        const cpu = performance.now() - t;
        if (query) {
          gl.endQuery(timer.TIME_ELAPSED_EXT);
          pending.push(query);
        }
        if (previous) qa.samples.push([now - previous, cpu, r.info.render.calls, r.info.render.triangles]);
        previous = now;
        r.info.autoReset = reset;
      }
    });
  };
  qa.flushQueries = () => {
    pending.forEach((q) => gl.deleteQuery(q));
    pending = [];
  };
}

async function launch(url, contextOptions = {}, beforeStartup) {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: process.env.QA_HEADED !== '1',
    args: [
      '--use-gl=angle',
      '--use-angle=' + (process.env.ANGLE || 'metal'),
      '--enable-gpu',
      '--ignore-gpu-blocklist',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--enable-precise-memory-info',
      ...(process.env.QA_UNCAPPED === '1' ? ['--disable-frame-rate-limit', '--disable-gpu-vsync'] : []),
    ],
  });
  const context = await browser.newContext({
    viewport: { width: 1366, height: 768 },
    deviceScaleFactor: 1,
    ...contextOptions,
  });
  const page = await context.newPage(),
    errors = [],
    failed = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && /shader|webgl|THREE\./i.test(m.text())) errors.push(m.text());
  });
  page.on('response', (r) => {
    if (r.url().startsWith(new URL(url).origin) && r.status() >= 400) failed.push(r.url());
  });
  await page.addInitScript(instrument);
  if (beforeStartup) await page.addInitScript(beforeStartup);
  // The exact npm packages behind the CDN URLs are used locally for repeatable test runs.
  await page.route('https://cdn.jsdelivr.net/npm/**', async (route) => {
    const match = new URL(route.request().url()).pathname.match(
      /^\/npm\/(three@0\.160\.0|earcut@3\.0\.1)\/(.+)$/,
    );
    if (!match) return route.continue();
    const root = packageRoots[match[1].split('@')[0]];
    await route.fulfill({
      path: path.join(root, match[2]),
      contentType: match[2].endsWith('.js') ? 'text/javascript' : 'application/json',
      headers: { 'access-control-allow-origin': '*' },
    });
  });
  await page.route(/googletagmanager\.com|google-analytics\.com|\/npm\/@clerk\//, (route) => route.abort());
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  try {
    await ready(page);
  } catch (error) {
    const state=await page.evaluate(()=>({url:location.href,loader:document.querySelector('#loader')?.innerText,character:window.AMD?.CHAR?.state,walk:window.AMD?.WALK?.on})).catch(()=>null);
    await browser.close();
    throw new Error(JSON.stringify({state,errors,failed}),{cause:error});
  }
  return { browser, page, errors, failed };
}

async function ready(page) {
  await page.waitForFunction(
    () => window.AMD?.WALK.on && document.querySelector('#loader.hide') && AMD.CHAR.state === 2,
    null,
    { timeout: 150000 },
  );
  await page.evaluate(() => {
    const r = AMD.renderer,
      draw = r.render;
    r.render = function (scene, camera) {
      if (camera.isPerspectiveCamera && scene.isScene) {
        const lock = graphicsQA.lock;
        if (lock) {
          camera.position.fromArray(lock.position);
          camera.quaternion.fromArray(lock.quaternion);
          camera.fov = lock.fov;
          camera.updateProjectionMatrix();
          camera.updateMatrixWorld();
        }
        graphicsQA.projection = { near: camera.near, far: camera.far, aspect: camera.aspect };
        graphicsQA.camera = {
          position: camera.position.toArray(),
          quaternion: camera.quaternion.toArray(),
          fov: camera.fov,
        };
      }
      return draw.call(this, scene, camera);
    };
  });
}

async function position(page, v) {
  await page.evaluate((s) => {
    graphicsQA.lock = null;
    const w = AMD.WALK;
    while (w.mode !== 'walk') AMD.cycleRide();
    AMD.travelTo(s);
    if (s.mode) while (w.mode !== s.mode) AMD.cycleRide();
    w.pitch = w.pitchEff = s.pitch;
    w.dist = w.dcur = 5.2;
  }, v);
  await page.waitForTimeout(2200);
  await page.waitForFunction(() => !AMD.STR.busy && !AMD.STR.pend.length && AMD.queue === 0, null, {
    timeout: 60000,
  });
}

async function sample(page, duration = 6000, action) {
  await page.evaluate(() => {
    const q = graphicsQA;
    q.flushQueries();
    q.samples.length = q.gpu.length = 0;
    q.active = true;
  });
  if (action) {
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    await action();
  }
  await sleep(duration);
  const data = await page.evaluate(() => {
    const q = graphicsQA,
      r = AMD.renderer,
      gl = r.getContext();
    q.active = false;
    q.flushQueries();
    const p = AMD.WALK.P;
    return {
      rows: q.samples,
      gpu: q.gpu,
      camera: q.camera,
      player: [p.x, p.y, p.z],
      heading: p.th,
      pixelRatio: r.getPixelRatio(),
      buffer: [gl.drawingBufferWidth, gl.drawingBufferHeight],
      geometries: r.info.memory.geometries,
      textures: r.info.memory.textures,
      programs: r.info.programs.length,
      heapMiB: +(performance.memory.usedJSHeapSize / 1048576).toFixed(1),
      residentChunks: AMD.chunks.filter((c) => c.sd).length,
      streamFailures: AMD.chunks.filter((c) => c.sdFail).length,
    };
  });
  const { rows, gpu, ...other } = data,
    per = (i) => rows.map((row) => row[i]),
    ms = per(0),
    sum = ms.reduce((a, b) => a + b, 0);
  if (!rows.length) throw Error('Game produced no measured frames');
  return {
    ...other,
    frames: rows.length,
    seconds: +(sum / 1000).toFixed(2),
    fps: +((1000 * rows.length) / sum).toFixed(1),
    medianMs: pct(ms, 0.5),
    p95Ms: pct(ms, 0.95),
    maxMs: +Math.max(...ms).toFixed(1),
    cpuP50Ms: pct(per(1), 0.5),
    gpuSamples: gpu.length,
    gpuP50Ms: pct(gpu, 0.5),
    drawP50: pct(per(2), 0.5),
    trisP50: pct(per(3), 0.5),
  };
}

async function capture() {
  const { browser, page, errors, failed } = await launch(url);
  try {
    const frozen = run === 'after' ? JSON.parse(fs.readFileSync(baselinePath)).views : {};
    const resultPath = path.join(docs, 'measurements-' + run + '.json');
    const only = process.env.QA_VIEW;
    const previous = only && fs.existsSync(resultPath) ? JSON.parse(fs.readFileSync(resultPath)) : {};
    const result = {
      browser: browser.version(),
      versions,
      viewport: [1366, 768],
      views: previous.views || {},
      errors,
      failed,
    };
    result.hardware = await page.evaluate(() => {
      const gl = AMD.renderer.getContext(),
        dbg = gl.getExtension('WEBGL_debug_renderer_info');
      return {
        renderer: gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL),
        version: gl.getParameter(gl.VERSION),
        cpuThreads: navigator.hardwareConcurrency,
      };
    });
    for (const v of views.filter((v) => !only || v.id === only)) {
      await position(page, v);
      if (frozen[v.id])
        await page.evaluate((c) => {
          graphicsQA.lock = c;
        }, frozen[v.id].camera);
      const row = await sample(page);
      if (row.streamFailures || !row.camera) throw Error('Incomplete geometry or camera for ' + v.id);
      result.views[v.id] = row;
      await page.screenshot({ path: path.join(media, v.id + '-' + run + '.jpg'), type: 'jpeg', quality: 90 });
      console.log(v.id, row.fps + ' FPS', row.drawP50 + ' calls');
      write(path.join(docs, 'measurements-' + run + '.json'), result);
    }
    if (errors.length || failed.length) throw Error(JSON.stringify({ errors, failed }));
  } finally {
    await browser.close();
  }
}

if (require.main === module)
  capture().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
module.exports = { launch, ready, position, sample, write, sleep, media, docs };
