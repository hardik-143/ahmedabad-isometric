const fs = require('node:fs');
const path = require('node:path');
const { launch, position, write } = require('../capture.cjs');
const inherited = require('../phase13/views.json');
const holdouts = require('./holdouts.json');
const out = path.resolve(__dirname, '../../../docs/graphics/phase14');
const captures = path.join(out, 'captures');

function variant(id, name, base, options) {
  const v = inherited.find((row) => row.id === base);
  return { ...v, ...options, id, name };
}
const extras = [
  variant('bhadra-return', 'Bhadra lane · reverse direction', 'bhadra-street', { face: [822.54,1170.166] }),
  variant('bopal-return', 'Bopal residential · reverse direction', 'bopal-street', {face: [-12343.96,433.475]}),
  variant('bopal-court', 'Bopal · compound approach', 'bopal-street', {x:-12417.82,z:398.33,face:[-12407.72,397.98],pitch:0.12}),
  variant('chandkheda-return', 'Chandkheda residential · reverse direction', 'chandkheda-street', {face: [1752.968,-8899.044]}),
  variant('chandkheda-court', 'Chandkheda · courtyard approach', 'chandkheda-street', {x:1876.13,z:-8928.44,face:[1878.97,-8937.40],pitch:0.12}),
  variant('mixed-use-return', 'Navrangpura mixed use · reverse direction', 'navrangpura-street',{face: [-2216.071,424.15]}),
  variant('bhadra-evening','Bhadra lane · evening','bhadra-street',{ time: 'golden' }),
  variant('market-night','Manek Chowk · night','old-city',{time: 'night'}),
  variant('player-profile','Player at manual zoom limit','hero',{orbit:2.1,distance:2.2,pitch:0.06}),
  variant('player-outfit','Player full body from the front','hero',{orbit:3.04,distance:3.2,pitch:0.17}),
  variant('seated-auto','Auto-rickshaw seated side view','auto',{orbit:1.75,distance:3.3,pitch:0.16}),
  variant('seated-scooter','Scooter seated side view','transit',{orbit:1.75,distance:3.3,pitch:0.16}),
];
const views = [...inherited, ...holdouts, ...extras];

async function main() {
  const [stage, url] = process.argv.slice(2);
  if (!['phase13', 'phase14'].includes(stage) || !url) throw Error('Pass release label and its URL');
  const file = path.join(out, stage + '-High.json');
  const subset = process.env.QA_SITES?.split(',');
  const source = stage === 'phase14' ? 'phase13' : 'phase14';
  const referenceFile = path.join(out, source + '-High.json');
  const earlierFile = path.join(out, '../phase13/phase13-High.json');
  const previous = fs.existsSync(referenceFile) ? JSON.parse(fs.readFileSync(referenceFile)).views : {};
  const archived = fs.existsSync(earlierFile) ? JSON.parse(fs.readFileSync(earlierFile)).views : {};
  const { browser, page, errors, failed } = await launch(url, {
    storageState: { cookies: [], origins: [{
      origin: new URL(url).origin,
      localStorage: [{ name:'amd-graphics-v1', value:'{"name":"High"}' }],
    }] },
  });
  const result = {stage, browser:browser.version(), views:subset && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)).views : {}, errors, failed};
  try {
    for (const v of views) {
      if (subset && !subset.includes(v.id)) continue;
      await position(page,v);
      const time = v.time || 'noon';
      await page.evaluate((period) => AMD.setTime(period), time);
      await page.waitForFunction((period) => Math.abs(AMD.tod.elev-AMD.TIMES[period].elev)<0.001, time);
      if (v.deck) await page.evaluate(() => {
        const p = AMD.WALK.P;
        AMD.colBuild(p.x,p.z);
        p.y = AMD.groundAt(p.x,p.z,100);
      });
      if (v.orbit) await page.evaluate(({orbit,distance})=>{
        const w = AMD.WALK;
        w.yaw += orbit;
        w.lookT = performance.now();
        w.dist = w.dcur = distance;
      },v);
      const pose = previous[v.id]?.camera || archived[v.id]?.camera;
      if (pose) await page.evaluate((camera) => { graphicsQA.lock = camera; }, pose);
      await page.waitForTimeout(pose ? 450 : 800);
      const row = await page.evaluate(() => {
        const {renderer,WALK,graphics,tod} = AMD;
        const gl = renderer.getContext();
        const w = WALK.P;
        return {camera:graphicsQA.camera, actor:[w.x,w.y,w.z], heading:w.th, mode:WALK.mode,
          buffer:[gl.drawingBufferWidth,gl.drawingBufferHeight], tier:graphics.tier,
          sunElevation:tod.elev, night:tod.night, model:WALK.av?.model};
      });
      if (!row.camera || row.tier !== 'High' || row.buffer[0] !== 1366 || row.buffer[1] !== 768)
        throw Error('Unexpected projection, quality or buffer at ' + v.id);
      await page.screenshot({path:path.join(captures, v.id+'-'+stage+'.jpg'),quality:86,type:'jpeg'});
      result.views[v.id] = row;
      write(file,result);
      console.log(v.id,row.actor);
    }
    if (errors.length || failed.length) throw Error(JSON.stringify({errors, failed}));
  } finally { await browser.close(); }
}
module.exports = { views };
if (require.main === module) main().catch((e) => { console.error(e); process.exitCode = 1; });
