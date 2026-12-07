// Interleave the two states inside the same live scene. The normal game still
// updates actors, camera and chunks. Only the perspective draw is instrumented.
const path = require('node:path');
const { launch, position, write } = require('../capture.cjs');
const { stats } = require('../phase11/observe.cjs');
const sites = require('./views.json');
const output = path.resolve(__dirname, '../../../docs/graphics/phase13/paired-cost.json');

function instrumentWorld(category) {
  const renderer = AMD.renderer;
  const gl = renderer.getContext();
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  if (!ext) throw Error('GPU timer unavailable');
  const targets = new Map();
  function keep(mesh) {
    if (mesh?.isMesh) targets.set(mesh, mesh.layers.mask);
  }
  if (category === 'player') AMD.WALK.av.obj.traverse(keep);
  if (category === 'near trees') AMD.group.ground.parent.traverse((mesh) => {
    if (mesh.isInstancedMesh && /^Near (neem|banyan|peepal|gulmohar|palm|ashoka) /.test(mesh.name)) keep(mesh);
  });
  if (category === 'street detailing') {
    for (const cell of AMD.DRESS.cells.values()) cell.m.forEach(keep);
    for (const pool of AMD.DRESS.frontage.pools.values()) keep(pool.mesh);
  }
  if (category === 'authored frontage' || category === 'court structures') {
    AMD.group.ground.parent.traverse((mesh) => {
      const family = mesh.userData.referenceFrontage;
      if (typeof family === 'string' && /^Court/.test(family) === (category === 'court structures')) keep(mesh);
    });
  }
  if (!targets.size) throw Error('No matching art in the loaded scene');
  const original = renderer.render;
  const rows = [], pending = [];
  let frame = 0, disjoint = 0, nested = false;
  function collect() {
    if (gl.getParameter(ext.GPU_DISJOINT_EXT)) {
      disjoint++;
      for (const q of pending.splice(0)) gl.deleteQuery(q.query);
      return;
    }
    while (pending.length && gl.getQueryParameter(pending[0].query, gl.QUERY_RESULT_AVAILABLE)) {
      const { query, row } = pending.shift();
      row.gpuMs = gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6;
      rows.push(row);
      gl.deleteQuery(query);
    }
  }
  renderer.render = function (scene, camera) {
    if (nested || !camera.isPerspectiveCamera) return original.call(this, scene, camera);
    const current = frame++;
    if (current % 3) return original.call(this, scene, camera);
    collect();
    if (gl.getQuery(ext.TIME_ELAPSED_EXT, gl.CURRENT_QUERY)) return original.call(this, scene, camera);
    const phase = Math.floor(current / 3) % 4;
    const excluded = phase === 1 || phase === 2;
    if (excluded) for (const mesh of targets.keys()) mesh.layers.disableAll();
    const query = gl.createQuery();
    const reset = renderer.info.autoReset;
    nested = true;
    gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
    const start = performance.now();
    renderer.info.autoReset = false;
    renderer.info.reset();
    try {
      return original.call(this, scene, camera);
    } finally {
      const cpuMs = performance.now() - start;
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      const { calls, triangles } = renderer.info.render;
      pending.push({ query, row: { frame:current, excluded, cpuMs, calls, triangles } });
      renderer.info.autoReset = reset;
      if (excluded) for (const [mesh, mask] of targets) mesh.layers.mask = mask;
      nested = false;
    }
  };
  window.finishArtCost = () => {
    renderer.render = original;
    collect();
    for (const q of pending) gl.deleteQuery(q.query);
    return { meshes: targets.size, rows, disjoint };
  };
}

async function main() {
  const tests = [];
  const url = process.argv[2];
  const { browser, page, errors, failed } = await launch(url, { viewport:{ width:1920, height:1080 } });
  try {
    for (const [site, category] of [['hero','player'],['navrangpura','near trees'],['bopal','street detailing']]) {
      await position(page, sites.find((v) => v.id === site));
      await page.evaluate(() => AMD.setTime('noon'));
      await page.waitForTimeout(2500);
      await page.evaluate(instrumentWorld, category);
      await page.waitForTimeout(9400);
      const data = await page.evaluate(() => finishArtCost());
      const summary = {};
      for (const key of ['full','excluded']) {
        const rows = data.rows.filter((r) => r.excluded === (key === 'excluded'));
        summary[key] = {};
        for (const field of ['gpuMs','cpuMs','calls','triangles']) summary[key][field] = stats(rows.map(r=>r[field]));
        if (rows.length<40) throw Error('Insufficient timer samples');
      }
      if (data.disjoint || errors.length || failed.length) throw Error('Invalid test');
      tests.push({ site, category, browser:browser.version(), meshes:data.meshes, disjoint:data.disjoint, summary, rows:data.rows });
      write(output, tests);
      console.log(site,category,summary.full.gpuMs.p50,summary.excluded.gpuMs.p50);
    }
  } finally { await browser.close(); }
}
module.exports = { instrumentWorld };
if (require.main === module) main().catch((error) => { console.error(error); process.exitCode = 1; });
