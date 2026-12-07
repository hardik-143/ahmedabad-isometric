// This observer reads the frame arrays already filled by the shared r160 harness.
const fs = require('node:fs');
const path = require('node:path');
const qa = require('../capture.cjs');
const output = process.env.QA_PHASE11_DIR || path.join(qa.docs, 'phase11');
const captures = path.join(output, 'captures');
fs.mkdirSync(captures, { recursive: true });

function install() {
  const q = graphicsQA,
    r = AMD.renderer;
  const events = [],
    spikes = [],
    fetches = [],
    longTasks = [],
    lastFrames = [],
    gpuAt = [],
    bufferChanges = [];
  q.onGpuResult = (at, ms) => gpuAt.push({ at, ms });
  let phase;
  performance.setResourceTimingBufferSize(12000);
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      if (new URL(e.name).pathname.includes('/data/s/')) {
        fetches.push({
          url: new URL(e.name).pathname,
          at: e.startTime,
          end: e.responseEnd,
          ms: e.duration,
          bytes: e.encodedBodySize,
        });
      }
    }
  }).observe({ type: 'resource', buffered: true });
  if (PerformanceObserver.supportedEntryTypes.includes('longtask'))
    new PerformanceObserver((list) => {
      for (const e of list.getEntries())
        longTasks.push({ at: e.startTime, end: e.startTime + e.duration, ms: e.duration });
    }).observe({ type: 'longtask', buffered: true });
  const push = q.samples.push.bind(q.samples);
  q.samples.push = function (row) {
    const at = performance.now(),
      ride = AMD.WALK.ride,
      pose = ride?.pose;
    const width = r.domElement.width,
      height = r.domElement.height;
    const lastBuffer = bufferChanges.at(-1);
    if (!lastBuffer || lastBuffer.width !== width || lastBuffer.height !== height)
      bufferChanges.push({ at, width, height });
    const programs = r.info.programs.length,
      geos = r.info.memory.geometries,
      chunks = AMD.STR;
    const state = [chunks.busy, chunks.pend.length, AMD.queue, programs, geos];
    if (!phase || phase.some((v, i) => state[i] !== v)) {
      events.push({ at, state });
      phase = state;
    }
    const previous = lastFrames.at(-1),
      frame = { at, dt: row[0], cpu: row[1], draws: row[2], tris: row[3] };
    if (row[0] >= 31 || row[1] >= 24)
      spikes.push({
        ...frame,
        prevCpu: previous?.cpu,
        state,
        player: [AMD.WALK.P.x, AMD.WALK.P.z],
        station: pose?.sid || '',
        train: ride?.nx?.k,
      });
    lastFrames.push(frame);
    if (lastFrames.length > 2) lastFrames.shift();
    return push(row);
  };
  window.phase11 = {
    events,
    spikes,
    fetches,
    longTasks,
    gpuAt,
    bufferChanges,
    started: performance.now(),
    reset() {
      this.started = performance.now();
      events.length =
        spikes.length =
        fetches.length =
        longTasks.length =
        gpuAt.length =
        bufferChanges.length =
          0;
      phase = null;
    },
  };
}

function pct(values, p) {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  return +sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)].toFixed(3);
}
function stats(values) {
  values = values.filter(Number.isFinite);
  return {
    count: values.length,
    p50: pct(values, 0.5),
    p95: pct(values, 0.95),
    p99: pct(values, 0.99),
    max: values.length ? +Math.max(...values).toFixed(3) : null,
  };
}
async function measure(p, ms = 6000, action) {
  await p.evaluate(() => phase11.reset());
  const summary = await qa.sample(p, ms, action);
  const extra = await p.evaluate(() => {
    const b = window.phase11;
    return {
      rows: graphicsQA.samples,
      gpu: graphicsQA.gpu,
      events: b.events,
      spikes: b.spikes,
      chunks: b.fetches,
      longTasks: b.longTasks,
      gpuAt: b.gpuAt,
      bufferChanges: b.bufferChanges,
      start: b.started,
      end: performance.now(),
    };
  });
  const frame = extra.rows.map((r) => r[0]),
    worst = frame
      .slice()
      .sort((a, b) => b - a)
      .slice(0, Math.max(1, Math.ceil(frame.length * 0.01)));
  const near = (aa, t) => aa.filter((e) => (e.end ?? e.at) >= t - 200 && e.at <= t + 120);
  const spikes = extra.spikes
    .sort((a, b) => b.dt - a.dt || b.cpu - a.cpu)
    .slice(0, 12)
    .map((s) => ({
      ...s,
      nearbyGpuSamples: near(extra.gpuAt, s.at),
      chunkTimings: near(extra.chunks, s.at),
      longTasks: near(extra.longTasks, s.at),
      streamChanges: near(extra.events, s.at).slice(-10),
    }));
  return {
    ...summary,
    onePercentLowFps: +((1000 * worst.length) / worst.reduce((a, b) => a + b)).toFixed(2),
    frame: stats(frame),
    cpu: stats(extra.rows.map((r) => r[1])),
    gpu: stats(extra.gpu),
    draws: stats(extra.rows.map((r) => r[2])),
    triangles: stats(extra.rows.map((r) => r[3])),
    chunkRequests: extra.chunks.length,
    chunkLatencyMs: stats(extra.chunks.map((x) => x.ms)),
    chunkTimings: extra.chunks,
    programCount: summary.programs,
    streamStateChanges: extra.events.length,
    longTasks: extra.longTasks,
    spikes,
    bufferChanges: extra.bufferChanges,
    clock: [extra.start, extra.end],
  };
}
module.exports = { ...qa, output, captures, install, measure, stats };
