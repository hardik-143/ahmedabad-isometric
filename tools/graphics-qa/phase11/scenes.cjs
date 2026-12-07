const path = require('node:path');
const { launch, write, output, captures, install, measure, position, stats } = require('./observe.cjs');
const views = require('../views.json');
const original = require('../../../docs/graphics/measurements-before.json').views;
const [build, url, mode = 'matrix'] = process.argv.slice(2);
if (!['phase1', 'phase11'].includes(build) || !url) throw Error('Pass phase1|phase11 plus URL');
async function run() {
  const result = { build, url, mode, utc: new Date().toISOString(), cases: [] };
  const dest = path.join(output, build + '-' + mode + '.json');
  const historicalUncapped = build === 'phase1' && mode === 'uncapped';
  const representative = views.filter((v) => v.id === 'riverfront' || v.id === 'old-city');
  const sizes = historicalUncapped
    ? [[1366, 768]]
    : [
        [1366, 768],
        [1920, 1080],
        [2560, 1440],
      ];
  for (const tier of historicalUncapped ? ['High'] : ['High', 'Ultra']) {
    const site = new URL(url);
    site.searchParams.delete('hq');
    site.searchParams.delete('lq');
    const opts = {
      storageState: {
        cookies: [],
        origins: [
          {
            origin: site.origin,
            localStorage: [{ name: 'amd-graphics-v1', value: JSON.stringify({ name: tier }) }],
          },
        ],
      },
    };
    const { browser, page, errors, failed } = await launch(site.href, opts);
    try {
      result.browser = browser.version();
      await page.evaluate(install);
      result.hardware = await page.evaluate(() => {
        const gl = AMD.renderer.getContext(),
          e = gl.getExtension('WEBGL_debug_renderer_info');
        return {
          renderer: gl.getParameter(e ? e.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
          version: gl.getParameter(gl.VERSION),
          cpuThreads: navigator.hardwareConcurrency,
          platform: navigator.platform,
        };
      });
      if ((await page.evaluate(() => AMD.graphics.tier)) !== tier) throw Error('Preset mismatch');
      for (const size of sizes) {
        await page.setViewportSize({ width: size[0], height: size[1] });
        let sites = representative;
        if (historicalUncapped) sites = views.slice(0, 1);
        else if (mode === 'matrix' && size[0] === 1366) sites = views;
        for (const v of sites) {
          const since = await page.evaluate(() => performance.now());
          await position(page, v);
          await page.evaluate((camera) => {
            graphicsQA.lock = camera;
          }, original[v.id].camera);
          await page.waitForTimeout(350);
          await page.waitForFunction(() => !AMD.STR.busy && !AMD.STR.pend.length && !AMD.queue);
          const settled = await page.evaluate(() => ({
            tier: AMD.graphics.tier,
            settings: AMD.graphics,
            viewport: [innerWidth, innerHeight],
            dpr: devicePixelRatio,
            activeTimeButton: document.querySelector('#timebar button.on')?.dataset.t,
            currentLight: { bearing: AMD.tod.bear, elevation: AMD.tod.elev, night: AMD.tod.night },
            expectedNoon: {
              bearing: AMD.TIMES.noon.bear,
              elevation: AMD.TIMES.noon.elev,
              night: AMD.TIMES.noon.night,
            },
            projection: graphicsQA.projection,
            streamBusy: AMD.STR.busy,
            pendingFetches: AMD.STR.pend.length,
            meshesQueued: AMD.queue,
          }));
          if (
            settled.tier !== tier ||
            JSON.stringify(settled.currentLight) !== JSON.stringify(settled.expectedNoon)
          )
            throw Error('Lighting or preset mismatch at ' + v.id);
          const row = await measure(page, 5500);
          if (row.streamFailures || JSON.stringify(row.camera) !== JSON.stringify(original[v.id].camera))
            throw Error('Rendering/camera mismatch at ' + v.id);
          const transition = await page.evaluate(
            (start) =>
              performance
                .getEntriesByType('resource')
                .filter((r) => r.startTime >= start && new URL(r.name).pathname.includes('/data/s/'))
                .map((r) => ({
                  url: new URL(r.name).pathname,
                  ms: +r.duration.toFixed(2),
                  bytes: r.encodedBodySize,
                })),
            since,
          );
          const art = await page.evaluate(() => {
            const frontagePool = {},
              localDistrictMeshes = {};
            const actor = AMD.WALK.av?.obj;
            const playerSatchel = actor?.getObjectByName('Ch12_Satchel');
            AMD.group.ground.parent.traverseVisible((mesh) => {
              if (!mesh.isInstancedMesh) return;
              if (mesh.name.startsWith('Street – ')) frontagePool[mesh.name.slice(9)] = mesh.count;
              if (mesh.name.includes(' · ')) {
                const type = mesh.name.split(' · ')[0];
                // A multi-material module can have several primitives with the same placements.
                localDistrictMeshes[type] = Math.max(localDistrictMeshes[type] || 0, mesh.count);
              }
            });
            return {
              frontagePool,
              localDistrictMeshes,
              playerSatchel: playerSatchel
                ? {
                    bones: playerSatchel.skeleton?.bones.length,
                    vertices: playerSatchel.geometry.getAttribute('position').count,
                    visible: playerSatchel.visible,
                  }
                : null,
            };
          });
          result.cases.push({
            ...art,
            settled,
            site: v.id,
            tier,
            size,
            relocationRequests: transition.length,
            relocationResponseMs: stats(transition.map((s) => s.ms)),
            relocationBytes: transition.reduce((a, b) => a + b.bytes, 0),
            ...row,
          });
          if (size[0] === 1366 && mode === 'matrix' && (build === 'phase11' || tier === 'Ultra')) {
            await page.screenshot({
              path: path.join(captures, [v.id, build, tier.toLowerCase()].join('-') + '.jpg'),
              type: 'jpeg',
              quality: 90,
            });
          }
          write(dest, result);
          console.log(build, tier, size[0], v.id, row.fps, row.onePercentLowFps, row.gpu.p95, row.buffer);
        }
      }
      if (build === 'phase11' && mode === 'matrix' && tier === 'High') {
        const inset = require('../../../docs/graphics/phase11/pol-lane-camera.json');
        await page.setViewportSize({ width: inset.viewport[0], height: inset.viewport[1] });
        await position(page, {
          x: inset.player[0],
          z: inset.player[1],
          face: inset.face,
          pitch: inset.pitch,
        });
        await page.evaluate((s) => {
          AMD.WALK.dist = AMD.WALK.dcur = s.distance;
          graphicsQA.lock = s.camera;
        }, inset);
        await page.waitForTimeout(500);
        result.shopLane = await page.evaluate(() => ({
          camera: graphicsQA.camera,
          projection: graphicsQA.projection,
          player: [AMD.WALK.P.x, AMD.WALK.P.y, AMD.WALK.P.z],
          tier: AMD.graphics.tier,
        }));
        if (JSON.stringify(result.shopLane.camera) !== JSON.stringify(inset.camera))
          throw Error('Supplementary shop-lane reference camera mismatch');
        await page.screenshot({
          path: path.join(captures, 'pol-lane-phase11.jpg'),
          type: 'jpeg',
          quality: 90,
        });
      }
      result.assets ||= {};
      result.assets[tier] = await page.evaluate(() =>
        performance
          .getEntriesByType('resource')
          .filter((e) => {
            const path = new URL(e.name).pathname;
            return (
              path.includes('/graphics/scans/') ||
              (/district|frontages|tailoring|vehicles/.test(path) && path.endsWith('.glb'))
            );
          })
          .map((e) => ({
            file: new URL(e.name).pathname,
            bytes: e.encodedBodySize,
            responseMs: +e.duration.toFixed(2),
          })),
      );
      if (errors.length || failed.length) throw Error(JSON.stringify({ errors, failed }));
    } finally {
      await browser.close();
    }
  }
  result.completed = new Date().toISOString();
  write(dest, result);
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
