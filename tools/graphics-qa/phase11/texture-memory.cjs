// Separate allocation run. Wrapping storage calls would perturb the timing benchmark.
const path = require('node:path');
const { launch, ready, position, write, docs } = require('../capture.cjs');
const views = require('../views.json');

function installLedger() {
  const api = window.WebGL2RenderingContext?.prototype;
  if (!api) return;
  const states = new WeakMap();
  function state(gl) {
    if (!states.has(gl))
      states.set(gl, { textures: new Map(), buffers: new Map(), renders: new Map(), unknown: new Set() });
    return states.get(gl);
  }
  function listen(name, after) {
    const original = api[name];
    if (!original) return;
    api[name] = function (...args) {
      const result = original.apply(this, args);
      after(this, state(this), args);
      return result;
    };
  }
  // Sized WebGL 2 formats, in bytes per texel. Depth24 storage is reported as
  // three logical bytes. Drivers may pad it to 32 bits or compress render targets.
  const formats = new Map();
  function register(bytes, ids) {
    for (const id of ids) formats.set(id, bytes);
  }
  register(1, [0x8229, 0x8f94, 0x8231, 0x8232, 0x8d48]); // R8, stencil8
  register(2, [0x822b, 0x822d, 0x8233, 0x8234, 0x8237, 0x8238, 0x8d62, 0x8056, 0x8057, 0x81a5]);
  register(3, [0x8051, 0x8c41, 0x81a6, 0x8d7d, 0x8d8f]); // RGB8 / sRGB8 / D24
  register(
    4,
    [
      0x8058, 0x8c43, 0x822e, 0x822f, 0x8235, 0x8236, 0x8239, 0x823a, 0x8d7c, 0x8d8e, 0x8059, 0x8c3a, 0x8c3d,
      0x88f0, 0x8cac, 0x81a7,
    ],
  );
  register(6, [0x881b]);
  register(8, [0x881a, 0x8230, 0x8cad]);
  register(12, [0x8815]);
  register(16, [0x8814]);
  const smallBlock = new Set([0x9270, 0x9271, 0x9274, 0x9275, 0x9276, 0x9277, 0x83f0, 0x83f1]);
  const bigBlock = new Set([0x9272, 0x9273, 0x9278, 0x9279, 0x83f2, 0x83f3, 0x93b0, 0x93d0]);
  function bytes(s, format, type, w, h, depth) {
    if (smallBlock.has(format) || bigBlock.has(format))
      return Math.ceil(w / 4) * Math.ceil(h / 4) * depth * (smallBlock.has(format) ? 8 : 16);
    let size = formats.get(format);
    if (!size) {
      const channels = {
        0x1903: 1,
        0x1906: 1,
        0x1909: 1,
        0x8227: 2,
        0x190a: 2,
        0x1907: 3,
        0x1908: 4,
        0x1902: 1,
      }[format];
      const component = { 0x1401: 1, 0x1403: 2, 0x1405: 4, 0x1406: 4, 0x140b: 2, 0x8d61: 2 }[type];
      if (channels && component) size = channels * component;
    }
    if (!size) {
      s.unknown.add('0x' + format.toString(16));
      return 0;
    }
    return w * h * depth * size;
  }
  const faces = [0x8515, 0x8516, 0x8517, 0x8518, 0x8519, 0x851a];
  function levels(gl, s, target) {
    const binding =
      faces.includes(target) || target === gl.TEXTURE_CUBE_MAP
        ? gl.TEXTURE_BINDING_CUBE_MAP
        : target === gl.TEXTURE_3D
          ? gl.TEXTURE_BINDING_3D
          : target === gl.TEXTURE_2D_ARRAY
            ? gl.TEXTURE_BINDING_2D_ARRAY
            : gl.TEXTURE_BINDING_2D;
    const texture = gl.getParameter(binding);
    if (!texture) return null;
    if (!s.textures.has(texture)) s.textures.set(texture, new Map());
    return s.textures.get(texture);
  }
  function setLevel(s, map, target, level, format, type, w, h, d) {
    map.set(target + '/' + level, { format, type, w, h, d, size: bytes(s, format, type, w, h, d) });
  }
  function chain(gl, s, map, target, levels, format, type, w, h, d) {
    for (let level = 0; level < levels; level++) {
      setLevel(s, map, target, level, format, type, w, h, d);
      w = Math.max(1, w >> 1);
      h = Math.max(1, h >> 1);
      if (target === gl.TEXTURE_3D) d = Math.max(1, d >> 1);
    }
  }
  for (const name of ['texStorage2D', 'texStorage3D'])
    listen(name, (gl, s, [target, n, format, w, h, d = 1]) => {
      const map = levels(gl, s, target);
      if (!map) return;
      for (const face of target === gl.TEXTURE_CUBE_MAP ? faces : [target])
        chain(gl, s, map, face, n, format, null, w, h, d);
    });
  listen('texImage2D', (gl, s, args) => {
    const [target, level, format] = args,
      map = levels(gl, s, target);
    if (!map) return;
    const image = args[5];
    const [w, h, type] =
      args.length >= 9
        ? [args[3], args[4], args[7]]
        : [
            image.videoWidth || image.naturalWidth || image.width,
            image.videoHeight || image.naturalHeight || image.height,
            args[4],
          ];
    setLevel(s, map, target, level, format, type, w, h, 1);
  });
  listen('compressedTexImage2D', (gl, s, [target, level, format, w, h]) => {
    const map = levels(gl, s, target);
    if (map) setLevel(s, map, target, level, format, null, w, h, 1);
  });
  listen('generateMipmap', (gl, s, [target]) => {
    const map = levels(gl, s, target);
    if (!map) return;
    for (const face of target === gl.TEXTURE_CUBE_MAP ? faces : [target]) {
      const top = map.get(face + '/0');
      if (!top) continue;
      const { format, type, w, h, d } = top;
      chain(
        gl,
        s,
        map,
        face,
        1 + Math.floor(Math.log2(Math.max(w, h, target === gl.TEXTURE_3D ? d : 1))),
        format,
        type,
        w,
        h,
        d,
      );
    }
  });
  listen('deleteTexture', (_, s, [texture]) => s.textures.delete(texture));
  for (const name of ['renderbufferStorage', 'renderbufferStorageMultisample'])
    listen(name, (gl, s, args) => {
      const handle = gl.getParameter(gl.RENDERBUFFER_BINDING);
      if (!handle) return;
      const [format, w, h] = args.slice(-3),
        samples = name.endsWith('Multisample') ? args[1] : 1;
      s.renders.set(handle, bytes(s, format, null, w, h, Math.max(1, samples)));
    });
  listen('deleteRenderbuffer', (_, s, [buffer]) => s.renders.delete(buffer));
  listen('bufferData', (gl, s, [target, data, , srcOffset = 0, length = 0]) => {
    const binding =
      target === gl.ARRAY_BUFFER
        ? gl.ARRAY_BUFFER_BINDING
        : target === gl.ELEMENT_ARRAY_BUFFER
          ? gl.ELEMENT_ARRAY_BUFFER_BINDING
          : null;
    if (!binding) return;
    const buffer = gl.getParameter(binding);
    if (!buffer) return;
    const size =
      typeof data === 'number'
        ? data
        : length
          ? length * data.BYTES_PER_ELEMENT
          : (data?.byteLength || 0) - srcOffset * (data?.BYTES_PER_ELEMENT || 1);
    s.buffers.set(buffer, size);
  });
  listen('deleteBuffer', (_, s, [buffer]) => s.buffers.delete(buffer));
  window.textureAudit = () => {
    const renderer = AMD.renderer,
      gl = renderer.getContext(),
      s = state(gl);
    const mib = (n) => +(n / 1048576).toFixed(2),
      total = (m) => [...m.values()].reduce((a, v) => a + v, 0);
    const allLevels = [...s.textures.values()].flatMap((map) => [...map.values()]);
    return {
      tier: AMD.graphics.tier,
      bufferSize: [gl.drawingBufferWidth, gl.drawingBufferHeight],
      residentTextures: renderer.info.memory.textures,
      allocatedTextureHandles: s.textures.size,
      textureMiB: mib(allLevels.reduce((n, lv) => n + lv.size, 0)),
      vertexAndIndexMiB: mib(total(s.buffers)),
      renderbufferMiB: mib(total(s.renders)),
      unknownInternalFormats: [...s.unknown],
      renderer: gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL),
    };
  };
}
async function main() {
  const [build, url] = process.argv.slice(2);
  const result = {
    build,
    methodology:
      'Live requested GL texture levels, vertex/index buffers and renderbuffers. Excludes default framebuffer, driver allocations, padding and compression.',
    samples: [],
  };
  const { browser, page, errors, failed } = await launch(url, { viewport: { width: 1920, height: 1080 } });
  try {
    await page.addInitScript(installLedger);
    for (const tier of ['High', 'Ultra']) {
      await page.evaluate((t) => localStorage.setItem('amd-graphics-v1', JSON.stringify({ name: t })), tier);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await ready(page);
      for (const site of ['riverfront', 'old-city', 'commercial']) {
        await position(
          page,
          views.find((v) => v.id === site),
        );
        result.samples.push({ site, ...(await page.evaluate(() => textureAudit())) });
      }
    }
    result.errors = errors;
    result.failed = failed;
    result.browser = browser.version();
    write(path.join(process.env.QA_PHASE11_DIR || path.join(docs, 'phase11'), 'allocations-' + build + '.json'), result);
    if (errors.length || failed.length || result.samples.some((row) => row.unknownInternalFormats.length))
      throw Error('Review graphics allocation results');
  } finally {
    await browser.close();
  }
}
if (require.main === module)
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });

module.exports = {installLedger};
