const path = require('node:path');
const { launch, position, write, docs, media } = require('./capture.cjs');
const views = require('./views.json');
const [label = 'after', url = 'http://127.0.0.1:7812/?hq'] = process.argv.slice(2);
const destination = path.join(docs, 'regression-' + label + '.json');
const point = (p) => p.evaluate(() => [AMD.WALK.P.x, AMD.WALK.P.y, AMD.WALK.P.z]);
const pos = async (p, x, z) => p.evaluate(([x, z]) => AMD.travelTo({ x, z, face: [x + 1, z] }), [x, z]);
const distance = (a, b) => +Math.hypot(a[0] - b[0], a[2] - b[2]).toFixed(2);

async function transit(p, kind, station) {
  const s = await p.evaluate(
    ([kind, station]) => AMD.TR[kind].stations.find((s) => s.n === station),
    [kind, station],
  );
  await pos(p, s.x, s.z);
  await p.waitForTimeout(700);
  await p.keyboard.press('e');
  await p.waitForFunction(() => !!AMD.WALK.ride, null, { timeout: 3000 });
  const initial = await p.evaluate(() => ({
    phase: AMD.WALK.ride.phase,
    kind: AMD.WALK.ride.kind,
    waitSeconds: AMD.WALK.ride.nx.w,
  }));
  await p.keyboard.press('q');
  await p.waitForFunction(() => AMD.WALK.ride?.phase === 'ride' && AMD.WALK.ride?.pose, null, {
    timeout: 16000,
  });
  const pose = await p.evaluate(() => {
    const p = AMD.WALK.ride.pose;
    return [p.x, p.y, p.z];
  });
  await p.keyboard.press('e');
  await p.waitForFunction(() => !AMD.WALK.ride, null, { timeout: 3000 });
  return { station, initial, pose, alighted: true };
}

async function main() {
  const { browser, page: p, errors, failed } = await launch(url),
    checks = [];
  const results = { browser: browser.version(), checks, errors, failed };
  async function test(name, fn) {
    try {
      checks.push({ name, passed: true, evidence: await fn() });
    } catch (e) {
      checks.push({ name, passed: false, error: e.message });
    }
    write(destination, results);
    console.log(name, checks.at(-1).passed, checks.at(-1).error || '');
  }
  try {
    await position(p, views[2]);
    await test('Idle skeleton and walk/run blending', async () => {
      const idle = await p.evaluate(() => {
        const a = AMD.WALK.av;
        a.root.updateWorldMatrix(true, true);
        const drop = [];
        for (const [key, side] of [
          ['L', 'Left'],
          ['R', 'Right'],
        ]) {
          const arm =
            a.obj.getObjectByName('mixamorig' + side + 'Arm') || a.obj.getObjectByName('UpperArm' + key);
          const hand =
            a.obj.getObjectByName('mixamorig' + side + 'Hand') || a.obj.getObjectByName('Palm' + key);
          drop.push(+(arm.matrixWorld.elements[13] - hand.matrixWorld.elements[13]).toFixed(3));
        }
        return { body: a.model, action: a.cur, weight: a.acts[a.cur].getEffectiveWeight(), wristDropM: drop };
      });
      await p.keyboard.press('CapsLock');
      await p.keyboard.down('w');
      await p.waitForTimeout(700);
      const walk = await p.evaluate(() => ({ clip: AMD.WALK.av.cur, speed: AMD.WALK.P.v }));
      await p.keyboard.press('CapsLock');
      await p.waitForTimeout(700);
      const run = await p.evaluate(() => ({ clip: AMD.WALK.av.cur, speed: AMD.WALK.P.v }));
      await p.keyboard.up('w');
      await p.waitForTimeout(850);
      if (
        idle.weight < 0.8 ||
        Math.min(...idle.wristDropM) < 0.15 ||
        walk.clip !== 'Walk' ||
        run.clip !== 'Run'
      )
        throw Error(JSON.stringify({ idle, walk, run }));
      return { idle, walk, run };
    });
    await position(p, views[2]);
    await test('Walk, sprint, jump and return to ground', async () => {
      const before = await point(p);
      await p.keyboard.down('w');
      await p.keyboard.down('Shift');
      await p.waitForTimeout(900);
      const moving = await p.evaluate(() => ({
        speed: AMD.WALK.P.v,
        clip: AMD.WALK.av.cur,
        model: AMD.WALK.av.model,
      }));
      await p.keyboard.up('Shift');
      await p.keyboard.up('w');
      await p.keyboard.down('Space');
      await p.waitForTimeout(160);
      const raised = await point(p);
      await p.keyboard.up('Space');
      await p.waitForTimeout(1300);
      const after = await point(p);
      if (distance(before, after) < 1 || raised[1] - after[1] < 0.25 || moving.speed < 4)
        throw Error(JSON.stringify({ before, raised, after, moving }));
      return {
        distanceM: distance(before, after),
        jumpObservedM: +(raised[1] - after[1]).toFixed(2),
        moving,
      };
    });
    await test('Solid surveyed building wall', async () => {
      const wall = await p.evaluate(() => {
        const { P } = AMD.WALK,
          E = AMD.WCOL.E;
        let best;
        for (let i = 0; i < E.length; i += 7) {
          if (E[i + 6] !== 0) continue;
          const dx = E[i + 2] - E[i],
            dz = E[i + 3] - E[i + 1],
            l2 = dx * dx + dz * dz;
          if (l2 < 16) continue;
          const u = ((P.x - E[i]) * dx + (P.z - E[i + 1]) * dz) / l2;
          if (u < 0.12 || u > 0.88) continue;
          const x = E[i] + u * dx,
            z = E[i + 1] + u * dz,
            d = Math.hypot(P.x - x, P.z - z);
          if (d < 0.5 || d > 30 || (best && best.d < d)) continue;
          best = { x, z, d, nx: (P.x - x) / d, nz: (P.z - z) / d };
        }
        if (!best) throw Error('No suitable nearby wall');
        AMD.travelTo({ x: best.x + best.nx * 1.8, z: best.z + best.nz * 1.8, face: [best.x, best.z] });
        return best;
      });
      await p.waitForTimeout(250);
      await p.keyboard.down('w');
      await p.waitForTimeout(1450);
      await p.keyboard.up('w');
      const stop = await point(p),
        gap = (stop[0] - wall.x) * wall.nx + (stop[2] - wall.z) * wall.nz;
      if (gap < 0.1 || gap > 0.9) throw Error('Stopped ' + gap + ' m from wall');
      return { clearanceM: +gap.toFixed(3), wall: [wall.x, wall.z] };
    });
    await test('Cycle, scooter, auto-rickshaw and dismount', async () => {
      await position(p, views[5]);
      await p.keyboard.press('c');
      await p.keyboard.press('c');
      const modes = [];
      for (let i = 0; i < 4; i++) {
        await p.keyboard.press('c');
        modes.push(await p.evaluate(() => AMD.WALK.mode));
      }
      if (modes.join() !== 'cycle,scooter,auto,walk') throw Error(modes.join());
      return modes;
    });
    await test('Map destination and active pedestrians', async () => {
      await p.keyboard.press('m');
      await p.locator('#bigmap.show').waitFor();
      const go = p.locator('#bigmapGo button').filter({ hasText: 'Manek Chowk' });
      await go.click();
      await p.waitForFunction(
        () => AMD.MKC.meshes && AMD.MKC.stalls.length > 0 && Math.abs(AMD.WALK.P.x - 1394.3) < 1,
      );
      const evidence = await p.evaluate(() => ({
        place: AMD.MANEK.spawn,
        stalls: AMD.MKC.stalls.length,
        pool: AMD.PEDPOOL.list.length,
        activePedestrians: AMD.PEDPOOL.list.filter((c) => c.ped).length,
        visibleAnimated: AMD.PEDPOOL.list.filter((c) => c.ped && c.root.visible && c.mixer).length,
      }));
      if (!evidence.stalls) throw Error(JSON.stringify(evidence));
      return evidence;
    });
    await test('Food delivery acceptance, collection and payment', async () => {
      await pos(p, 1397.4, 1301.6);
      await p.waitForTimeout(250);
      await p.keyboard.press('e');
      await p.waitForFunction(() => AMD.JOB.cur?.phase === 'pick', null, { timeout: 3000 });
      const balance = await p.evaluate(() => AMD.ACC.pf.money || AMD.ACC.pf.cash || 0);
      // Test fixtures shorten the route. All interactions and the payout run in the game.
      const fixture = () =>
        p.evaluate(() => {
          const t = AMD.jobTarget(),
            v = AMD.WALK.P;
          Object.assign(v, { x: t.x, z: t.z, y: AMD.groundAt(t.x, t.z, 0), v: 0, vy: 0 });
          AMD.WCOL.stale = true;
        });
      await fixture();
      await p.waitForTimeout(300);
      await p.keyboard.press('e');
      await p.waitForFunction(() => AMD.JOB.cur?.phase === 'go', null, { timeout: 3000 });
      const order = await p.evaluate(() => ({ what: AMD.JOB.cur.what, destination: AMD.JOB.cur.to.name }));
      await fixture();
      await p.waitForFunction(() => !AMD.JOB.cur, null, { timeout: 4000 });
      const paid = await p.evaluate(() => AMD.ACC.pf.money || AMD.ACC.pf.cash || 0);
      if (paid <= balance) throw Error('Expected a payment, read ' + paid);
      return { ...order, rupees: paid - balance };
    });
    await test('BRTS wait, skip, board and alight', () => transit(p, 'brts', 'M J Library'));
    await test('Metro wait, skip, board and alight', () => transit(p, 'metro', 'Gandhigram'));
    await test('Time of day transition', async () => {
      await position(p, views[4]);
      for (const t of ['golden', 'night', 'morning', 'noon']) {
        await p.evaluate((t) => AMD.setTime(t), t);
        await p.waitForTimeout(1600);
        if (t === 'night' && label === 'after') {
          await p.waitForFunction(() => AMD.U.uNight.value > 0.99);
          await p.screenshot({ path: path.join(media, 'manek-night.jpg'), type: 'jpeg', quality: 90 });
        }
      }
      const shade = await p.evaluate(() => ({
        exposure: AMD.renderer.toneMappingExposure,
        sunIntensity: AMD.sun.intensity,
        night: AMD.U.uNight.value,
        preset: AMD.graphics?.preset,
      }));
      if (!Number.isFinite(shade.exposure) || shade.night > 0.05) throw Error(JSON.stringify(shade));
      return shade;
    });
    if (errors.length || failed.length || checks.some((c) => !c.passed)) process.exitCode = 1;
  } finally {
    write(destination, results);
    await browser.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
