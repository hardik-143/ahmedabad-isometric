const path = require('node:path');
const { test } = require('../phase12/profile.cjs');
const { write } = require('../capture.cjs');
const [current, previous] = process.argv.slice(2);
const output = path.resolve(__dirname, '../../../docs/graphics/phase13/asset-cost.json');
(async () => {
  const rows = [];
  for (const [site, category] of [
    ['hero', 'player'],
    ['navrangpura', 'near trees'],
    ['bopal', 'street detailing'],
  ]) {
    for (const [build, url, exclude] of [
      ['phase12', previous, ''],
      ['phase13', current, ''],
      ['phase13', current, category],
    ]) {
      const r = await test(build, url, 'High', [1920, 1080], 'default', 'noon', site, '', exclude);
      if (!r.extension || r.disjoint || !r.gpu.full.count) throw Error('No valid elapsed timings');
      rows.push({ build, ...r });
      write(output, rows);
      console.log(build, site, exclude || 'full', r.gpu.full.p95);
    }
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
