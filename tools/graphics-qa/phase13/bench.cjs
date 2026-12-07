const path = require('node:path');
const { test } = require('../phase12/profile.cjs');
const { write } = require('../capture.cjs');
const url = process.argv[2],
  dest = path.resolve(__dirname, '../../../docs/graphics/phase13');
(async () => {
  const rows = [];
  for (const tier of ['High', 'Ultra', 'Medium', 'Low']) {
    for (const size of [
      [1366, 768],
      [1920, 1080],
      [2560, 1440],
    ]) {
      const r = await test('phase13', url, tier, size, 'default');
      if (!r.extension || !r.gpu.full.count || r.disjoint) throw Error('GPU timer validity');
      rows.push(r);
      write(path.join(dest, 'matrix.json'), rows);
      console.log(tier, r.buffer, r.gpu.full.p95);
    }
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
