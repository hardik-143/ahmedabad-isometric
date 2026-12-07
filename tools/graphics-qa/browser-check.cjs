// Cold boot through the site's actual import map, including optional WebGL1 fallback.
const path = require('node:path');
const fs = require('node:fs');
const { chromium, webkit } = require('playwright-core');

async function main() {
  const [mode = 'webgl2', base = 'http://127.0.0.1:7812/'] = process.argv.slice(2);
  if (!['webgl1', 'webgl2', 'webkit'].includes(mode)) throw Error('Choose webgl1, webgl2 or webkit.');
  const url = new URL(base);
  url.searchParams.set('shader-debug', '');
  const touch = mode === 'webkit';
  if (mode === 'webgl1') url.searchParams.set('lq', '');
  const browser = touch ? await webkit.launch() : await chromium.launch({
    executablePath: process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    args: ['--use-gl=angle', '--use-angle=' + (process.env.ANGLE || 'metal'), '--enable-gpu', '--ignore-gpu-blocklist'],
  });
  try {
    const viewport = touch ? {width:844, height:390} : {width:1060, height:650};
    const page = await browser.newPage({viewport, isMobile:touch, hasTouch:touch, deviceScaleFactor:touch ? 2 : 1});
    if (mode === 'webgl1') await page.addInitScript(() => {
      const getContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
        return kind === 'webgl2' ? null : getContext.call(this, kind, ...args);
      };
    });
    const errors = [], modules = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => {
      if (m.type() === 'error' && /THREE\.|shader|WebGL/i.test(m.text())) errors.push(m.text());
    });
    page.on('response', r => {
      if (/\/three\.module\.min\.js|\/earcut\.js/.test(r.url())) modules.push({url:r.url(), status:r.status()});
      if (r.url().startsWith(url.origin) && r.status() >= 400) errors.push(r.status() + ' ' + r.url());
    });
    await page.goto(url.href, {waitUntil:'domcontentloaded'});
    await page.waitForFunction(() => window.AMD?.WALK.on && AMD.WALK.av?.mixer && document.querySelector('#loader.hide'));
    const samples = [];
    for (const period of ['noon', 'night']) {
      await page.evaluate(t => AMD.setTime(t), period);
      await page.waitForFunction(t => Math.abs(AMD.tod.night-AMD.TIMES[t].night)<.0001 && Math.abs(AMD.tod.elev-AMD.TIMES[t].elev)<.001, period);
      await page.waitForTimeout(250);
      samples.push(await page.evaluate(period => {
        const renderer = AMD.renderer, gl = renderer.getContext();
        return {period, context:gl.getParameter(gl.VERSION), tier:AMD.graphics.tier, draws:renderer.info.render.calls,
          buffer:[gl.drawingBufferWidth, gl.drawingBufferHeight], rig:AMD.WALK.av.model,
          joystick:!!document.getElementById('wkJoy').offsetWidth, lost:gl.isContextLost(),
          shaderDiagnostics:renderer.debug.checkShaderErrors,
          invalidPrograms:renderer.info.programs.filter(p => p.diagnostics?.runnable === false).length,
          error:document.getElementById('err').innerText};
      }, period));
    }
    const out = process.env.QA_OUTPUT_DIR || path.resolve(__dirname, '../../docs/graphics');
    const file = path.join(out, 'browser-' + mode + '.json');
    const passed = !errors.length && modules.length >= 2 && modules.every(m => m.status === 200)
      && samples.every(s => s.draws && s.rig && !s.lost && !s.error && !s.invalidPrograms
        && (mode !== 'webgl1' || s.context.includes('WebGL 1.0')) && (!touch || s.joystick));
    fs.writeFileSync(file, JSON.stringify({browser:browser.version(),mode,viewport,modules,samples,errors,passed},null,2)+'\n');
    console.log(mode, passed ? 'passed' : 'failed', samples, errors.map(e => e.slice(0,200)));
    if (!passed) process.exitCode = 1;
  } finally {
    await browser.close();
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
