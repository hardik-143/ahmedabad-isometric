// CPU samples from Chrome share a monotonic clock with Performance.Timestamp.
// Limit the output to stacks overlapping actual main-thread long tasks.
async function startStacks(session, page) {
  await session.send('Performance.enable');
  await session.send('Profiler.enable');
  await session.send('Profiler.setSamplingInterval', { interval: 1000 });
  const before = await page.evaluate(() => performance.now());
  const metrics = await session.send('Performance.getMetrics');
  const after = await page.evaluate(() => performance.now());
  const timestamp = metrics.metrics.find((m) => m.name === 'Timestamp').value * 1000;
  await session.send('Profiler.start');
  return { offset: timestamp - (before + after) * .5, clockUncertaintyMs: (after - before) * .5 };
}

async function finishStacks(session, clock, tasks) {
  const { profile } = await session.send('Profiler.stop');
  await session.send('Profiler.disable');
  await session.send('Performance.disable');
  const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
  const parent = new Map();
  for (const n of profile.nodes) for (const id of n.children || []) parent.set(id, n.id);
  const windows = tasks.map((t) => ({ ...t, stacks: new Map() }));
  let tick = profile.startTime / 1000 - clock.offset;
  for (let i = 0; i < profile.samples.length; i++) {
    tick += profile.timeDeltas[i] / 1000;
    const window = windows.find((w) => tick >= w.at && tick <= w.end);
    if (!window) continue;
    const stack = [];
    let id = profile.samples[i];
    while (id && stack.length < 7) {
      const frame = nodes.get(id).callFrame;
      stack.push((frame.functionName || '(anonymous)') + '@' + (frame.url.split('/').pop() || 'native') + ':' + (frame.lineNumber + 1));
      id = parent.get(id);
    }
    const key = stack.join(' ← ');
    window.stacks.set(key, (window.stacks.get(key) || 0) + 1);
  }
  return { clockUncertaintyMs: clock.clockUncertaintyMs, sampleCount:profile.samples.length,
    longTasks:windows.map(({stacks,...task})=>({...task,topStacks:[...stacks].sort((a,b)=>b[1]-a[1]).slice(0,6)})) };
}
module.exports = {startStacks,finishStacks};
