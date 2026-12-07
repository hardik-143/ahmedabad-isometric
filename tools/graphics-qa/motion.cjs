const fs = require('node:fs'),
  path = require('node:path');
const { execFileSync } = require('node:child_process');
const { launch, position, write, media, docs } = require('./capture.cjs');
const [label = 'after', url = 'http://127.0.0.1:7812/?hq'] = process.argv.slice(2);

async function recordCanvas(p, file, keys, time) {
  const start = await p.evaluate(() => {
    const canvas = AMD.renderer.domElement,
      stream = canvas.captureStream(30),
      mimeType = 'video/webm;codecs=vp9';
    const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 3000000 }),
      chunks = [];
    window.qaMovie = {
      recorder,
      finished: new Promise((resolve) => {
        recorder.ondataavailable = (e) => chunks.push(e.data);
        recorder.onstop = async () => {
          const blob = new Blob(chunks, { type: 'video/webm' }),
            reader = new FileReader();
          reader.onload = () => {
            stream.getTracks().forEach((t) => t.stop());
            resolve(reader.result.split(',')[1]);
          };
          reader.readAsDataURL(blob);
        };
      }),
    };
    recorder.start();
    return { x: AMD.WALK.P.x, z: AMD.WALK.P.z, at: performance.now(), buffer: [canvas.width, canvas.height] };
  });
  for (const k of keys) await p.keyboard.down(k);
  await p.waitForTimeout(time);
  for (const k of keys) await p.keyboard.up(k);
  const end = await p.evaluate(() => {
    qaMovie.recorder.stop();
    return { x: AMD.WALK.P.x, z: AMD.WALK.P.z, at: performance.now() };
  });
  const b64 = await p.evaluate(() => qaMovie.finished);
  let encoder = process.env.FFMPEG;
  if (!encoder) {
    try { encoder = require.resolve(`@ffmpeg-installer/${process.platform}-${process.arch}/ffmpeg`); }
    catch { encoder = 'ffmpeg'; }
  }
  execFileSync(
    encoder,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-i',
      'pipe:0',
      '-an',
      '-c:v',
      'libx264',
      '-crf',
      '19',
      '-preset',
      'fast',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      file,
    ],
    { input: Buffer.from(b64, 'base64') },
  );
  return {
    seconds: +((end.at - start.at) / 1000).toFixed(2),
    distanceM: +Math.hypot(end.x - start.x, end.z - start.z).toFixed(1),
    start,
    end,
  };
}
async function video(p, v, name, keys, time) {
  await position(p, v);
  await p.waitForTimeout(1100);
  return { name, ...(await recordCanvas(p, path.join(media, name + '-' + label + '.mp4'), keys, time)) };
}

async function main() {
  const { browser, page: p, errors, failed } = await launch(url);
  const result = { clips: [], errors, failed };
  try {
    // Stand on the lower west promenade, with the channel to the left and Ellis Bridge ahead.
    const walk = { x: -157, z: 922, face: [-145, 978], pitch: 0.13 };
    result.clips.push(await video(p, walk, 'river-walk', ['w'], 9000));
    const ride = { x: -1461, z: 4, face: [-1449, -53], pitch: 0.12, mode: 'scooter' };
    result.clips.push(await video(p, ride, 'scooter', ['w'], 9000));
    if (result.clips.some((c) => c.distanceM < 5) || errors.length || failed.length)
      throw Error(JSON.stringify(result));
  } finally {
    write(path.join(docs, 'motion-' + label + '.json'), result);
    await browser.close();
  }
}
if (require.main === module) main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

module.exports = { recordCanvas };
