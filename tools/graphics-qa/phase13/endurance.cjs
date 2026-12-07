// One continuous game tab. Locations change through the map, rides through the
// normal board/alight prompts. Report elapsed wall time, excluding browser startup.
const path = require('node:path');
const { spawn } = require('node:child_process');
const { launch, ready, position, install, measure, write } = require('../phase11/observe.cjs');
const views = require('./views.json');
const { startStacks, finishStacks } = require('./frame-stacks.cjs');
const { installLedger } = require('../phase11/texture-memory.cjs');
const file = process.env.QA_ENDURANCE_OUTPUT || path.resolve(__dirname, '../../../docs/graphics/phase13/endurance.json');
const minutesPerLeg = Number(process.env.QA_ENDURANCE_MINUTES || '5');
const testPresets = process.env.QA_ENDURANCE_PRESETS === '1';
const use1080p = process.env.QA_ENDURANCE_1080P === '1';
const ownership = process.env.QA_ENDURANCE_OWNERSHIP === '1';
const processMemory = process.env.QA_ENDURANCE_PROCESS_MEMORY;
if (!Number.isInteger(minutesPerLeg) || minutesPerLeg < 1) throw Error('Expected a positive whole number of minutes per leg');
const routes = [
  ['M J Library', 'brts', 'golden'],
  ['water', 'walk', 'morning'],
  ['naranpura', 'run', 'noon'],
  ['commercial', 'scooter', 'golden'],
  ['bopal', 'auto', 'night'],
  ['Gandhigram', 'metro', 'morning'],
];
async function board(page, kind, name) {
  const s = await page.evaluate(
    ([kind, name]) => AMD.TR[kind].stations.find((s) => s.n === name),
    [kind, name],
  );
  await position(page, { x: s.x, z: s.z, face: [s.x + 1, s.z], pitch: 0.1 });
  await page.keyboard.press('e');
  const rideKind = kind === 'brts' ? 'bus' : kind;
  await page.waitForFunction((k) => AMD.WALK.ride?.kind === k, rideKind);
  await page.keyboard.press('q');
  await page.waitForFunction(() => AMD.WALK.ride?.phase === 'ride' && AMD.WALK.ride.pose);
}
async function main() {
  const context = use1080p ? { viewport: { width: 1920, height: 1080 } } : {};
  const { browser, page, errors, failed } = await launch(process.argv[2], context, installLedger);
  const cdp = await page.context().newCDPSession(page);
  const viewport = page.viewportSize();
  const data = { browser: browser.version(), viewport, url: page.url(), started: new Date().toISOString(), minutesPerLeg, rows: [], errors, failed };
  if (testPresets) data.restarts = [];
  let rssSampler;
  const start = Date.now();
  try {
    if (processMemory) {
      const browserCdp = await browser.newBrowserCDPSession();
      const { processInfo } = await browserCdp.send('SystemInfo.getProcessInfo');
      await browserCdp.detach();
      const browserPid = processInfo.find(p => p.type === 'browser').id;
      rssSampler = spawn('python3', [path.join(__dirname, 'resident-memory.py'), String(browserPid), processMemory], { stdio: 'inherit' });
    }
    await page.evaluate(install);
    await page.evaluate(() => {
      window.sessionContextEvents=[];
      const canvas=AMD.renderer.domElement;
      for (const kind of ['webglcontextlost','webglcontextrestored']) {
        canvas.addEventListener(kind, () => window.sessionContextEvents.push({kind, atMs:performance.now()}));
      }
    });
    for (let cycle = 1; cycle <= 2; cycle++)
      for (const [id, mode, time] of routes) {
        await page.evaluate((t) => AMD.setTime(t), time);
        const transit = mode === 'metro' || mode === 'brts',
          site = views.find((v) => v.id === id);
        if (transit) await board(page, mode, id);
        else await position(page, { ...site, mode: ['scooter', 'auto'].includes(mode) ? mode : 'walk' });
        await page.evaluate(() => {
          const w = AMD.WALK,
            origin = w.ride?.pose || w.P;
          let x = origin.x,
            z = origin.z;
          window.resetTripOrigin = () => { const p=w.ride?.pose||w.P; x=p.x; z=p.z; };
          window.tripM = 0;
          window.tripTimer = setInterval(() => {
            const p = w.ride?.pose || w.P;
            if (!window.boardingAgain) window.tripM += Math.hypot(p.x - x, p.z - z);
            x = p.x;
            z = p.z;
          }, 180);
        });
        if (!transit) {
          if (mode === 'walk') await page.keyboard.press('CapsLock');
          if (mode === 'run') await page.keyboard.down('Shift');
          await page.keyboard.down('w');
        }
        for (let minute = 1; minute <= minutesPerLeg; minute++) {
          // Two sampled minutes reproduce the Bopal hitch in the interrupted
          // run. The second circuit repeats the drive without the CPU profiler.
          const stackClock = cycle===1 && mode==='auto' && minute<=2 ? await startStacks(cdp,page) : null;
          await page.evaluate(() => { for (const k of Object.keys(AMD.PERF)) AMD.PERF[k]=0; });
          const sample = await measure(page, 60000);
          const cpuStacks = stackClock ? await finishStacks(cdp,stackClock,sample.longTasks) : undefined;
          const state = await page.evaluate(() => ({
            metres: Math.round(window.tripM),
            ride: AMD.WALK.ride?.kind,
            phase: AMD.WALK.ride?.phase,
            mode: AMD.WALK.mode,
            contextLost: AMD.renderer.getContext().isContextLost(),
            contextEvents: window.sessionContextEvents.slice(),
            allocation: textureAudit(),
            maxStepMs: {...AMD.PERF},
            preset: AMD.graphics.preset,
            time: AMD.tod.elev,
          }));
          const raw = (await cdp.send('Runtime.getHeapUsage')).usedSize / 1048576;
          let postGcMiB;
          if (minute === minutesPerLeg) {
            await cdp.send('HeapProfiler.collectGarbage');
            postGcMiB = (await cdp.send('Runtime.getHeapUsage')).usedSize / 1048576;
          }
          data.rows.push({
            cycle,
            id,
            mode,
            time,
            minute,
            elapsed: (Date.now() - start) / 1000,
            state,
            rawHeapMiB: raw,
            postGcMiB,
            sample,
            cpuStacks,
          });
          write(file, data);
          console.log(cycle, id, minute, state.metres, sample.fps, sample.frame.p99);
          if (state.contextLost || state.contextEvents.length || sample.streamFailures || errors.length || failed.length)
            throw Error('Game or streaming failure');
          if (transit && minute < minutesPerLeg && state.phase !== 'ride') {
            await page.evaluate(() => { window.boardingAgain = true; });
            await board(page, mode, id);
            await page.evaluate(() => { window.resetTripOrigin(); window.boardingAgain = false; });
          }
          if (!transit && minute < minutesPerLeg) {
            // Change direction through normal orbit/controller input when a road ends.
            await page.keyboard.up('w');
            if (mode === 'walk' || mode === 'run') {
              await page.mouse.move(640, 350);
              await page.mouse.down({button:'right'});
              await page.mouse.move(640 + Math.PI / .006, 350, {steps:15});
              await page.mouse.up({button:'right'});
              await page.keyboard.down('w');
            } else {
              await page.keyboard.down('s');
              await page.waitForTimeout(2400);
              await page.keyboard.up('s');
              await page.keyboard.down('d');
              await page.keyboard.down('w');
              await page.waitForTimeout(1300);
              await page.keyboard.up('d');
            }
          }
        }
        await page.evaluate(() => clearInterval(window.tripTimer));
        if (transit) {
          if (await page.evaluate(() => !!AMD.WALK.ride)) await page.keyboard.press('e');
        } else {
          await page.keyboard.up('w');
          await page.keyboard.up('Shift');
          if (mode === 'walk') await page.keyboard.press('CapsLock');
          if (testPresets && ['scooter', 'auto'].includes(mode)) {
            await page.keyboard.press('f');
            await page.waitForFunction(() => AMD.WALK.mode === 'walk');
          }
        }
      }
    data.continuousSeconds = (Date.now() - start) / 1000;
    if (ownership) {
      const { captureOwnership } = require('../phase14/memory.cjs');
      data.finalCheckpoint = { heap: await cdp.send('Runtime.getHeapUsage'), retained: await captureOwnership(cdp) };
      write(file, data);
    }
    // The actual graphics menu restarts the document. Exercise it after the continuous context test.
    if (testPresets) {
      for (const preset of ['Medium', 'High']) {
        const restart = Date.now();
        await page.locator('#wkGear').click();
        await page.locator('[data-a=graphics]').click();
        await page.locator('#graphicsForm select[name=preset]').selectOption(preset);
        await Promise.all([
          page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
          page.locator('#graphicsForm [value=restart]').click(),
        ]);
        await ready(page);
        const state = await page.evaluate(() => ({
          preset: AMD.graphics.preset,
          stored: JSON.parse(localStorage.getItem('amd-graphics-v1')).name,
          contextLost: AMD.renderer.getContext().isContextLost(),
        }));
        data.restarts.push({ ...state, elapsedMs: Date.now() - restart });
        if (state.preset !== preset || state.stored !== preset || state.contextLost) throw Error('Preset restart failed');
      }
    }
    data.completed = new Date().toISOString();
  } catch (error) {
    data.harnessError = error.message;
    data.lastRide = await page.evaluate(() => {
      const ride = AMD.WALK.ride;
      return { mode: AMD.WALK.mode, kind: ride?.kind, phase: ride?.phase, position: [AMD.WALK.P.x, AMD.WALK.P.z] };
    }).catch(() => null);
    throw error;
  } finally {
    data.elapsedSeconds = (Date.now() - start) / 1000;
    write(file, data);
    rssSampler?.kill();
    await browser.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
