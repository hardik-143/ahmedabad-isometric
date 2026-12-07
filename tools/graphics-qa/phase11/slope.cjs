const fs = require('node:fs');
const path = require('node:path');

const usage = 'Usage: node tools/graphics-qa/phase11/slope.cjs <served-url> [new-report.json]';
const rounded = (n) => Number(n.toFixed(6));
const range = (values) => (values.length ? [rounded(Math.min(...values)), rounded(Math.max(...values))] : null);

// Observe the existing IK call inside the page loaded by Playwright. The server and the source files are untouched.
async function instrumentSolver(page, ready) {
  const call = 'ik2(upper,lower,ankle,supportTarget,supportPole);';
  let matched = false;
  await page.route('**/app.js*', async (route) => {
    const response = await route.fetch();
    let source = await response.text();
    if (source.split(call).length === 2) {
      matched = true;
      source = source.replace(
        call,
        `
        const beforeAnkle = ankle.getWorldPosition(new THREE.Vector3());
        ${call}
        if (window.stairQA?.active) {
          const afterAnkle = ankle.getWorldPosition(new THREE.Vector3());
          window.stairQA.events.push([afterAnkle.y-beforeAnkle.y,afterAnkle.distanceTo(supportTarget)]);
        }`,
      );
    }
    await route.fulfill({ response, body: source });
  });
  await page.reload();
  await ready(page);
  if (!matched) throw Error('The expected plantOnSlope IK call was absent or ambiguous. Update the observer.');
}

async function observeShoes() {
  const THREE = await import('three');
  const avatar = AMD.WALK.av;
  const upper = new THREE.Vector3(),
    lower = new THREE.Vector3(),
    ankle = new THREE.Vector3();
  const vertex = new THREE.Vector3();
  const shoes = [];
  avatar.obj.traverse((mesh) => {
    if (!mesh.isSkinnedMesh || !/_(Shoes|Sneakers|Heels|Boots|Flats|Loafers)$/.test(mesh.name)) return;
    const { skinIndex, skinWeight } = mesh.geometry.attributes;
    const sides = new Uint8Array(skinIndex.count);
    for (let i = 0; i < sides.length; i++) {
      let leftWeight = 0;
      for (let j = 0; j < 4; j++) {
        if (mesh.skeleton.bones[skinIndex.getComponent(i, j)].name.includes('Left')) {
          leftWeight += skinWeight.getComponent(i, j);
        }
      }
      sides[i] = leftWeight < 0.5 ? 1 : 0;
    }
    shoes.push({ mesh, sides });
  });
  if (avatar.model !== 'ch12' || !shoes.length || avatar.groundLegs.length !== 2) {
    throw Error('The historical stair comparison requires the ch12 avatar and both skinned shoes.');
  }

  const state = (window.stairQA = {
    active: true,
    events: [],
    rows: [],
    shoes: shoes.map(({ mesh, sides }) => [mesh.name, sides.length]),
  });
  let previous = -Infinity;
  function sample(time) {
    if (!state.active) return;
    requestAnimationFrame(sample);
    if (time - previous < 85) return;
    previous = time;
    const p = AMD.WALK.P;
    avatar.root.updateWorldMatrix(true, true);
    const legs = avatar.groundLegs.map((leg) => {
      leg.upper.getWorldPosition(upper);
      leg.lower.getWorldPosition(lower);
      leg.ankle.getWorldPosition(ankle);
      return {
        thigh: upper.distanceTo(lower),
        shin: lower.distanceTo(ankle),
        ankle: ankle.toArray(),
        ground: AMD.groundAt(ankle.x, ankle.z, p.y),
      };
    });
    const soles = [Infinity, Infinity];
    for (const { mesh, sides } of shoes) {
      for (let i = 0; i < sides.length; i++) {
        mesh.getVertexPosition(i, vertex).applyMatrix4(mesh.matrixWorld);
        const clearance = vertex.y - AMD.groundAt(vertex.x, vertex.z, p.y);
        soles[sides[i]] = Math.min(soles[sides[i]], clearance);
      }
    }
    state.rows.push({
      time,
      mode: avatar.cur,
      p: [p.x, p.y, p.z],
      root: avatar.root.getWorldPosition(vertex).toArray(),
      ground: AMD.groundAt(p.x, p.z, p.y),
      soles,
      legs,
    });
  }
  requestAnimationFrame(sample);
}

function summarize({ rows, events, shoes }, stair) {
  if (!rows.length) throw Error('No animated poses were sampled.');
  const along = (p) => (p[0] - stair.x) * stair.ux + (p[2] - stair.z) * stair.uz;
  const groundOffsets = (row) => row.legs.map((leg) => leg.ground - row.p[1]);
  const distance = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
  const nearEdge = (row, edge) => Math.abs(along(row.p) - edge) < 0.38;
  const edges = rows.filter((row) => nearEdge(row, -4.8) || nearEdge(row, 4.8));
  const first = rows[0],
    last = rows.at(-1);
  const finite =
    rows.every((row) =>
      [
        ...row.p,
        ...row.root,
        row.ground,
        ...row.soles,
        ...row.legs.flatMap((leg) => [leg.thigh, leg.shin, ...leg.ankle, leg.ground]),
      ].every(Number.isFinite),
    ) && events.flat().every(Number.isFinite);
  return {
    framesSampled: rows.length,
    seconds: rounded((last.time - first.time) / 1000),
    clips: [...new Set(rows.map((r) => r.mode))],
    start: first.p.map(rounded),
    end: last.p.map(rounded),
    forwardDistanceM: rounded(along(last.p) - along(first.p)),
    rootElevationM: range(rows.map((r) => r.p[1])),
    rootGroundOffsetM: range(rows.map((r) => r.p[1] - r.ground)),
    rootToHolderOffsetM: range(rows.map((r) => distance(r.root, r.p))),
    jointToJointM: ['left', 'right'].map((side, i) => ({
      side,
      thigh: range(rows.map((r) => r.legs[i].thigh)),
      shin: range(rows.map((r) => r.legs[i].shin)),
    })),
    ankleSeparationM: range(rows.map((r) => distance(r.legs[0].ankle, r.legs[1].ankle))),
    sampledShoes: shoes,
    soleClearanceM: {
      definition:
        'Minimum skinned vertex height above groundAt at that vertex. Includes stance, swing and landing.',
      left: range(rows.map((r) => r.soles[0])),
      right: range(rows.map((r) => r.soles[1])),
      lowerOfBoth: range(rows.map((r) => Math.min(...r.soles))),
    },
    ankleGroundMinusRootM: range(rows.flatMap(groundOffsets)),
    solverCalls: events.length,
    solverVerticalCorrectionM: range(events.map((e) => e[0])),
    solverAnkleResidualM: range(events.map((e) => e[1])),
    boundarySamples: edges.length,
    bottomEdgeSamples: rows.filter((r) => nearEdge(r, 4.8)).length,
    edges: edges
      .filter((_, i) => i % 2 === 0)
      .map((row) => ({
        root: row.p.map(rounded),
        alongM: rounded(along(row.p)),
        footGroundMismatchM: groundOffsets(row).map(rounded),
        soleClearanceM: row.soles.map(rounded),
      })),
    finite,
  };
}

async function main(args) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) return console.log(usage);
  if (args.length < 1 || args.length > 2) throw Error(usage);
  const url = new URL(args[0]);
  if (!['http:', 'https:'].includes(url.protocol)) throw Error('Supply the HTTP(S) URL of the running game.');
  const { launch, ready, position, docs } = require('../capture.cjs');
  const timestamp = new Date().toISOString().replace(/:/g, '-');
  const output = args[1]
    ? path.resolve(args[1])
    : path.join(docs, 'phase11', 'runs', 'slope-' + timestamp + '.json');
  if (fs.existsSync(output)) throw Error('The report already exists: ' + output);
  fs.mkdirSync(path.dirname(output), { recursive: true });

  const { browser, page, errors, failed } = await launch(url.href);
  try {
    await instrumentSolver(page, ready);
    const context = await page.evaluate(() => {
      const gl = AMD.renderer.getContext(),
        debug = gl.getExtension('WEBGL_debug_renderer_info');
      return {
        model: AMD.WALK.av.model,
        settings: AMD.graphics,
        viewport: [innerWidth, innerHeight],
        renderer: gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
      };
    });
    const [x, z, ux, uz] = await page.evaluate(() => {
      const player = AMD.WALK.P;
      const distance = (s) => Math.hypot(s[0] - player.x, s[1] - player.z);
      return AMD.TR.river.stairs.slice().sort((a, b) => distance(a) - distance(b))[0];
    });
    const point = (along) => [x + ux * along + uz * 1.29, z + uz * along - ux * 1.29];
    const stair = { x, z, ux, uz, start: point(-5.88), face: point(5) };
    await position(page, { x: stair.start[0], z: stair.start[1], face: stair.face, pitch: 0.1 });
    await page.keyboard.press('CapsLock');
    await page.evaluate(observeShoes);
    await page.keyboard.down('w');
    await page.waitForTimeout(6900);
    await page.keyboard.up('w');
    await page.waitForTimeout(400);
    const samples = await page.evaluate(() => {
      window.stairQA.active = false;
      return window.stairQA;
    });
    const measurement = summarize(samples, stair);
    const checks = {
      finite: measurement.finite,
      traversedStair: measurement.forwardDistanceM > 5 && measurement.bottomEdgeSamples > 0,
      sampledSolver: measurement.solverCalls > 0,
      shoePenetrationBelow50mm: measurement.soleClearanceM.lowerOfBoth[0] >= -0.05,
      cleanBrowser: !errors.length && !failed.length,
    };
    const passed = Object.values(checks).every(Boolean);
    const report = { context, browser: browser.version(), stair, measurement, errors, failed, checks, passed };
    fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    console.log(output);
    if (!passed) throw Error('A stair regression check failed. See the saved report.');
  } finally {
    await browser.close();
  }
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
