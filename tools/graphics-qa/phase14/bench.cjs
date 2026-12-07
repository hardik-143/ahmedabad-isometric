const path = require('node:path');
const { test } = require('../phase12/profile.cjs');
const { write } = require('../capture.cjs');
const { views } = require('./views.cjs');
const out = path.resolve(__dirname, '../../../docs/graphics/phase14');
const hd = [1920,1080];
const core = [
  ['High',hd,'default','night','old-city'],
  ['Ultra',hd,'default','night','old-city'],
  ['High',hd,'default','noon','bhadra-street'],
  ['High',hd,'default','noon','bopal-street'],
  ['High',hd,'default','noon','chandkheda-street'],
  ['High',hd,'default','noon','navrangpura-street'],
  ['High',hd,'default','noon','player-profile'],
];
const releaseOnly = [
  ['Low',[1366,768],'default','night','old-city'],
  ['Medium',hd,'default','night','old-city'],
  ['High',[1366,768],'default','night','old-city'],
  ['High',[2560,1440],'default','night','old-city'],
  ['High',hd,'default','noon','kalupur-lane','walk'],
  ['High',hd,'default','golden','commercial','scooter'],
  ['High',hd,'default','night','bopal','auto'],
];

(async () => {
  const [stage,url] = process.argv.slice(2);
  if (!['phase13','phase14'].includes(stage) || !url) throw Error('Pass release label and its URL');
  const rows = [];
  for (const [tier,size,feature,time,site,movement] of [...core, ...(stage === 'phase14' ? releaseOnly : [])]) {
    const result = await test(stage,url,tier,size,feature,time,views.find(v=>v.id===site),movement);
    if (!result.extension || !result.gpu.full.count || result.disjoint) throw Error('Invalid GPU timer at '+site);
    rows.push(result);
    write(path.join(out, 'benchmark-'+stage+'.json'), rows);
    console.log(site,tier,result.buffer.join('x'),result.gpu.full.p95);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
