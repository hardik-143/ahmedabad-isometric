// Repeat real driving input in a fresh browser and again in the same session.
const { mkdirSync, createWriteStream } = require('node:fs');
const { once } = require('node:events');
const path = require('node:path');
const { launch, position, install, measure, write } = require('../phase11/observe.cjs');
const { startStacks, finishStacks } = require('../phase13/frame-stacks.cjs');
const views = require('../phase13/views.json');

const url = process.argv[2];
const name = process.argv[3];
const destination = path.resolve(process.env.QA_TRAVERSAL_OUTPUT || 'docs/graphics/phase14/traversal');
const duration = +(process.env.QA_DRIVE_MS || 25000);
const tracing = process.env.QA_TRACE !== '0';
const routes = [
  // Near the point logged in the final C.G. Road endurance window.
  { id: 'cg-scooter', point: { x: -1239, z: 337, face: [-1200, 332], pitch: .05, mode: 'scooter' }, time: 'golden' },
  { id: 'bopal-auto', point: { ...views.find(v => v.id === 'bopal'), mode: 'auto' }, time: 'night' },
  { id: 'bopal-late', point: { x: -12165, z: 524.2, face: [-12100, 524.6], pitch: .075, mode: 'auto' }, time: 'night', isolated: true },
];

function instrumentStartup() {
  const contexts = [];
  for (const name of ['AudioContext', 'webkitAudioContext']) {
    const Original = window[name];
    if (!Original) continue;
    window[name] = new Proxy(Original, {
      construct(target, args, newTarget) {
        const start = performance.now();
        const context = Reflect.construct(target, args, newTarget);
        contexts.push({ start, duration: performance.now() - start, state: context.state, gesture: navigator.userActivation.isActive });
        return context;
      },
    });
  }
  window.audioContextCreations = contexts;
}

function instrumentDriver() {
  const gl = AMD.renderer.getContext();
  const renderer = AMD.renderer;
  const categories = ['getProgramInfoLog', 'linkProgram', 'getProgramParameter', 'getActiveUniform', 'getUniformLocation',
    'bufferData', 'bufferSubData', 'texImage2D', 'texSubImage2D', 'compressedTexImage2D', 'compressedTexSubImage2D'];
  const compiler = {
    parallel: gl.getSupportedExtensions().includes('KHR_parallel_shader_compile'),
    diagnostics: renderer.debug.checkShaderErrors,
  };
  const slow = [], totals = {}, buffers = {};
  const draw = renderer.renderBufferDirect;
  let activeDraw, started = false, stage = 'arrival';
  renderer.renderBufferDirect = function (camera, scene, geometry, material, mesh, group) {
    activeDraw = { mesh, material };
    try {
      return draw.call(this, camera, scene, geometry, material, mesh, group);
    } finally {
      activeDraw = undefined;
    }
  };
  for (const operation of categories) {
    if (!gl[operation]) continue;
    const native = gl[operation];
    gl[operation] = function (...args) {
      const before = performance.now();
      const out = native.apply(this, args);
      if (!started) return out;
      const ms = performance.now() - before;
      const row = totals[stage + ':' + operation] ||= { count: 0, bytes: 0, totalMs: 0, maxMs: 0 };
      row.count++;
      row.totalMs += ms;
      row.maxMs = Math.max(row.maxMs, ms);
      const data = args[operation === 'bufferSubData' ? 2 : 1];
      if (operation === 'bufferData') row.bytes += typeof data === 'number' ? data : data?.byteLength || 0;
      if (operation === 'bufferSubData') {
        const bytes = args[4] ? data.BYTES_PER_ELEMENT * args[4] : data?.byteLength || 0;
        row.bytes += bytes;
        if (data) {
          const key = stage + ':' + (labels.get(data) || data.byteLength || 'unidentified');
          buffers[key] = (buffers[key] || 0) + bytes;
        }
      }
      if (ms >= 2 || operation === 'getProgramInfoLog') {
        const program = operation === 'getProgramInfoLog' ? renderer.info.programs.find(p => p.program === args[0]) : undefined;
        const mat = activeDraw?.material;
        const mesh = activeDraw?.mesh;
        slow.push({ operation, at: before, ms, stage, program: program?.name, key: program?.cacheKey,
          material: mat?.name || mat?.type, transparent: mat?.transparent,
          mesh: mesh?.name, skinned: mesh?.isSkinnedMesh || false });
      }
      return out;
    };
  }
  const labels = new WeakMap();
  function registerBuffers() {
    const roadUsers = new Map();
    if (AMD.PEDS?.im) roadUsers.set(AMD.PEDS.im, 'pedestrian impostors');
    if (AMD.TRAINS?.im) roadUsers.set(AMD.TRAINS.im, 'metro train');
    for (const mesh of AMD.TRAF?.meshes || []) roadUsers.set(mesh, 'traffic');
    AMD.group.ground.parent.traverse(mesh => {
      if (!mesh.isInstancedMesh) return;
      const legacyDoors = mesh.count === AMD.TR.brts.stations.length * 16
        && mesh.material?.color?.getHex() === 0x9fbcc6;
      const label = roadUsers.get(mesh) || mesh.name || (legacyDoors ? 'Janmarg station doors' : 'unnamed instance');
      labels.set(mesh.instanceMatrix.array, label + ' matrix');
      if (mesh.instanceColor) labels.set(mesh.instanceColor.array, label + ' color');
    });
  }
  window.hitchStats = {
    begin() {
      started = true;
      stage = 'arrival';
      slow.length = 0;
      for (const key of Object.keys(totals)) delete totals[key];
      for (const key of Object.keys(buffers)) delete buffers[key];
      registerBuffers();
    },
    drive() { stage = 'drive'; registerBuffers(); },
    stop() { started = false; return { slow, totals, buffers, compiler, lightingPrep: AMD.lightingPrep }; },
  };
}

async function startTrace(cdp) {
  await cdp.send('Tracing.start', {
    transferMode: 'ReturnAsStream', streamCompression: 'gzip',
    traceConfig: { includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline.frame',
      'v8', 'v8.execute', 'blink.user_timing', 'gpu', 'cc'] },
  });
}

async function saveTrace(cdp, file) {
  const complete = new Promise(resolve => cdp.once('Tracing.tracingComplete', resolve));
  await cdp.send('Tracing.end');
  const { stream } = await complete;
  const out = createWriteStream(file);
  const finished = once(out, 'finish');
  try {
    let data;
    do {
      data = await cdp.send('IO.read', { handle: stream, size: 262144 });
      if (!out.write(Buffer.from(data.data, data.base64Encoded ? 'base64' : 'utf8'))) await once(out, 'drain');
    } while (!data.eof);
    out.end();
    await finished;
  } finally {
    await cdp.send('IO.close', { handle: stream });
  }
}

async function observe(page, cdp, route, pass) {
  const label = [name, route.id, pass].join('-');
  await page.evaluate(() => hitchStats.begin());
  if (tracing) await startTrace(cdp);
  await page.evaluate(label => performance.mark(label + ':arrival'), label);
  const arrival = Date.now();
  await page.evaluate(time => AMD.setTime(time), route.time);
  await position(page, route.point);
  const arrivalMs = Date.now() - arrival;
  const start = await page.evaluate(label => {
    hitchStats.drive();
    performance.mark(label + ':drive');
    const { x, z, th } = AMD.WALK.P;
    return [x, z, th];
  }, label);
  const clock = await startStacks(cdp, page);
  const sample = await measure(page, duration, () => page.keyboard.down('w'));
  await page.keyboard.up('w');
  const stacks = await finishStacks(cdp, clock, sample.longTasks);
  const driver = await page.evaluate(label => {
    performance.mark(label + ':end');
    return hitchStats.stop();
  }, label);
  const trace = tracing ? label + '.json.gz' : undefined;
  if (trace) await saveTrace(cdp, path.join(destination, trace));
  const distance = Math.hypot(sample.player[0] - start[0], sample.player[2] - start[1]);
  const { audio, mode } = await page.evaluate(() => ({
    audio: { creations: window.audioContextCreations, state: AMD.SND.ctx?.state },
    mode: AMD.WALK.mode,
  }));
  if (distance < 15 || mode !== route.point.mode) throw Error(label + ' drive did not advance in the intended vehicle');
  return { route: route.id, pass, time: route.time, arrivalMs, start, distance, mode, sample, stacks, driver, audio, trace };
}

async function main() {
  if (!url || !name || !/^[\w-]+$/.test(name)) throw Error('Usage: node traversal.cjs URL build-label');
  mkdirSync(destination, { recursive: true });
  const records = [];
  for (const route of routes) {
    if (process.env.QA_ROUTE ? process.env.QA_ROUTE !== route.id : route.isolated) continue;
    const { browser, page, errors, failed } = await launch(url, { viewport: { width: 1920, height: 1080 } }, instrumentStartup);
    try {
      const readyMs = await page.evaluate(() => performance.now());
      await page.evaluate(install);
      await page.evaluate(instrumentDriver);
      const cdp = await page.context().newCDPSession(page);
      for (const pass of ['cold', 'warm']) {
        const row = await observe(page, cdp, route, pass);
        records.push({ ...row, readyMs, browser: browser.version(), errors, failed });
        write(path.join(destination, name + '.json'), records);
        console.log(route.id, pass, row.distance.toFixed(1), 'm, max', row.sample.frame.max, 'ms');
        if (errors.length || failed.length || row.sample.streamFailures) throw Error('Game or stream error');
      }
    } finally {
      await browser.close();
    }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
