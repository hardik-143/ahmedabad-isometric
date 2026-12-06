import * as THREE from 'three';
import { graphics } from './quality.js';

// Packed offline so supported GPUs upload their native blocks directly. Browsers
// without either sRGB block format use the same source artwork through WebP.
export async function loadPlantTexture(renderer, anisotropy) {
  const ext = renderer.extensions;
  const codec = ext.has('WEBGL_compressed_texture_etc') ? 'etc2'
    : ext.has('WEBGL_compressed_texture_s3tc') && ext.has('WEBGL_compressed_texture_s3tc_srgb') ? 'bc3' : null;
  let texture;
  if (codec && typeof DecompressionStream === 'function') {
    try {
      const [{ KTXLoader }, response] = await Promise.all([
        import('three/addons/loaders/KTXLoader.js'),
        fetch(new URL('./planting-' + codec + '.ktx.gz', import.meta.url)),
      ]);
      if (!response.ok) throw Error('Plant atlas ' + response.status);
      let buffer = await response.arrayBuffer();
      // Some static hosts already remove the gzip wrapper.
      if (new Uint8Array(buffer)[0] === 31) {
        const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'));
        buffer = await new Response(stream).arrayBuffer();
      }
      const parsed = new KTXLoader().parse(buffer, true);
      const levels = parsed.mipmaps.slice(graphics.texture === 0 ? 2 : graphics.texture === 1 ? 1 : 0);
      texture = new THREE.CompressedTexture(levels, levels[0].width, levels[0].height, parsed.format);
      texture.name = 'Planting ' + codec; texture.minFilter = THREE.LinearMipmapLinearFilter;
    } catch (error) {
      console.warn('Using WebP planting atlas', error);
    }
  }
  if (!texture) texture = await new THREE.TextureLoader().loadAsync(new URL('./planting.webp', import.meta.url).href);
  texture.colorSpace = THREE.SRGBColorSpace; texture.anisotropy = anisotropy; texture.needsUpdate = true;
  return texture;
}
