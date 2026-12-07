// Attribute WebGL program-log waits to the actual r160 draw that requested them.
const path = require('node:path');
const { launch, position, install, measure, write, output } = require('../phase11/observe.cjs');
const bopal = require('./views.json').find((v) => v.id === 'bopal');

function watchProgramChecks() {
  const renderer = AMD.renderer;
  const gl = renderer.getContext();
  const draw = renderer.renderBufferDirect;
  const info = gl.getProgramInfoLog;
  let material, mesh;
  const checks = [];
  renderer.renderBufferDirect = function (camera, scene, geometry, mat, object, group) {
    material = mat;
    mesh = object;
    try {
      return draw.call(this, camera, scene, geometry, mat, object, group);
    } finally {
      material = mesh = undefined;
    }
  };
  gl.getProgramInfoLog = function (program) {
    const start = performance.now();
    const result = info.call(this, program);
    const duration = performance.now() - start;
    const descriptor = renderer.info.programs.find((p) => p.program === program);
    checks.push({
      at: start, duration,
      stage: window.programTestStage,
      program: descriptor?.name, cacheKey: descriptor?.cacheKey,
      mesh: mesh?.name, skinned: !!mesh?.isSkinnedMesh, instanced: !!mesh?.isInstancedMesh,
      material: material?.name, type: material?.type, transparent: material?.transparent,
      depthWrite: material?.depthWrite, opacity: material?.opacity,
    });
    return result;
  };
  window.finishProgramTest = () => {
    renderer.renderBufferDirect = draw;
    gl.getProgramInfoLog = info;
    return checks;
  };
}

(async () => {
  const { browser, page, errors, failed } = await launch(process.argv[2]);
  try {
    await page.evaluate(install);
    await page.evaluate(watchProgramChecks);
    await page.evaluate(() => {
      window.programTestStage = 'arrival';
      AMD.setTime('night');
    });
    await position(page, { ...bopal, mode: 'auto' });
    await page.evaluate(() => { window.programTestStage = 'driving'; });
    await page.keyboard.down('w');
    const observation = await measure(page, 60000);
    await page.keyboard.up('w');
    const checks = await page.evaluate(() => finishProgramTest());
    const result = { browser: browser.version(), observation, checks, errors, failed };
    write(path.join(output, 'program-stalls.json'), result);
    if (errors.length || failed.length) throw Error('Browser error during program check');
    console.log(checks.length, 'linked program checks, worst', Math.max(0, ...checks.map((c) => c.duration)), 'ms');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
