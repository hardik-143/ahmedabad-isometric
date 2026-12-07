// Exercise the real Janmarg door step from both releases using the same station
// data, simulation clock and GPU updates, including undrawn intervals.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const THREE = require('three');

const previousPublic = process.argv[2];
if (!previousPublic) throw Error('Usage: node door-ranges.cjs /path/to/phase13/public');
const currentPublic = path.resolve(__dirname, '../../../public');
const raw = fs.readFileSync(path.join(previousPublic, 'data/transit.bin'));
const stations = JSON.parse(raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw).brts.stations;
const doors = [-10.3, -5.7, 5.7, 10.3];

function step(pub, state) {
  const app = fs.readFileSync(path.join(pub, 'app.js'), 'utf8');
  const finish = app.indexOf('function finishDoorUpload');
  const source = finish < 0 ? '' : app.slice(finish, app.indexOf('function stepDoors', finish));
  if (source) {
    const callback = new Function(source + '\nreturn finishDoorUpload;')();
    const attr = state.im.instanceMatrix;
    attr.onUpload(callback.bind(null, attr, state.dirty));
  }
  const sources = [
    app.slice(app.indexOf('function putYawS'), app.indexOf('function stepTrains')),
    app.slice(app.indexOf('function flushInst'), app.indexOf('// ---- vehicles: car-following')),
    app.slice(app.indexOf('function stepDoors'), app.indexOf('function buildBRTS')),
  ];
  return new Function('BRTS_DOOR', 'BRTS_ST_W', 'BRTS_DOORS', sources.join('\n') + '\nreturn stepDoors;')(state, 4.6, doors);
}

function makeState() {
  const n = stations.length * 4;
  const attr = new THREE.InstancedBufferAttribute(new Float32Array(n * 4 * 16), 16);
  return { open: new Float32Array(n), tgt: new Uint8Array(n), st: stations, im: { instanceMatrix: attr }, init: false,
    dirty: new Uint8Array(n), gpu: new Float32Array(attr.array.length), uploaded: 0, calls: 0, version: 0 };
}

function upload(state) {
  const attr = state.im.instanceMatrix;
  if (attr.version === state.version) return;
  const ranges = attr.updateRanges.length ? attr.updateRanges : [{ start: 0, count: attr.array.length }];
  for (const { start, count } of ranges) {
    state.gpu.set(attr.array.subarray(start, start + count), start);
    state.uploaded += count * attr.array.BYTES_PER_ELEMENT;
    state.calls++;
  }
  state.version = attr.version;
  attr.onUploadCallback();
}

const baseline = makeState();
const current = makeState();
baseline.base = new Float32Array(baseline.open.length * 16);
let leaf = 0;
stations.forEach((_, station) => {
  for (const side of [1, -1]) {
    for (const door of doors) {
      for (const half of [-1, 1]) baseline.base.set([station, side, door, half], 4 * leaf++);
    }
  }
});
const oldTick = step(previousPublic, baseline);
const newTick = step(currentPublic, current);
oldTick(0); newTick(0);
upload(baseline); upload(current);
let compared = 0;
for (let frame = 0; frame < 240; frame++) {
  // The clock moves several different stations and both sides, including bays
  // that close after the camera made them skip 20 upload opportunities.
  for (const state of [baseline, current]) {
    state.tgt.fill(0);
    state.tgt[(3 + (frame / 19 | 0) * 16) % state.tgt.length] = 1;
    state.tgt[(58 + (frame / 53 | 0) * 104) % state.tgt.length] = 1;
    if (frame % 144 < 72) state.tgt[state.tgt.length - 2] = 1;
  }
  oldTick(1 / 60); newTick(1 / 60);
  assert.deepEqual(baseline.open, current.open);
  if (frame >= 60 && frame < 80) continue;
  upload(baseline); upload(current);
  for (let i = 0; i < baseline.im.instanceMatrix.count; i++) {
    // Within each side, the original ordered the negative bay first.
    const j = i ^ 4;
    for (let k = 0; k < 16; k++) assert.equal(baseline.gpu[i * 16 + k], current.gpu[j * 16 + k]);
  }
  compared++;
}
console.log(JSON.stringify({ stations: stations.length, frames: compared, beforeBytes: baseline.uploaded,
  afterBytes: current.uploaded, beforeCalls: baseline.calls, afterCalls: current.calls }, null, 2));
