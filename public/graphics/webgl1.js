// Three r160 binds the current rig's texture for each skinned draw. GLSL ES 1.00
// can't query its dimensions, so reserve its final texel for width and texel size.
const legacySkinning = `
#ifdef USE_SKINNING
uniform mat4 bindMatrix;
uniform mat4 bindMatrixInverse;
uniform highp sampler2D boneTexture;

mat4 getBoneMatrix(float index) {
  vec2 atlas = texture2D(boneTexture, vec2(1.0)).xy;
  float first = 4.0 * index;
  float row = floor((first + 0.5) / atlas.x);
  vec2 uv = vec2(first - row * atlas.x + 0.5, row + 0.5) * atlas.y;
  vec2 dx = vec2(atlas.y, 0.0);
  return mat4(texture2D(boneTexture, uv), texture2D(boneTexture, uv + dx),
              texture2D(boneTexture, uv + 2.0 * dx), texture2D(boneTexture, uv + 3.0 * dx));
}
#endif
`;

const patchedChunks = new WeakSet();
const patchedRenderers = new WeakSet();
const legacyTextures = new WeakSet();

function prepareTexture(THREE, skeleton) {
  const count = skeleton.bones.length, used = count * 16;
  // Round the width to whole matrices; the final texel stays outside every bone.
  const side = 4 * Math.ceil(Math.sqrt(count * 4 + 1) / 4);
  const data = new Float32Array(side * side * 4);
  data.set(skeleton.boneMatrices.subarray(0, used));
  data[data.length - 4] = side;
  data[data.length - 3] = 1 / side;
  const texture = new THREE.DataTexture(data, side, side, THREE.RGBAFormat, THREE.FloatType);
  texture.needsUpdate = true;
  skeleton.boneTexture?.dispose();
  skeleton.boneTexture = texture;
  // Skeleton.update() writes the animated matrices into this same backing store.
  skeleton.boneMatrices = data.subarray(0, used);
  legacyTextures.add(texture);
}

export function installWebGL1Skinning(THREE, renderer) {
  if (renderer.capabilities.isWebGL2 || patchedRenderers.has(renderer)) return;
  const chunks = THREE.ShaderChunk;
  if (!patchedChunks.has(chunks)) {
    chunks.skinning_pars_vertex = '#if __VERSION__ >= 300\n' + chunks.skinning_pars_vertex +
      '\n#else\n' + legacySkinning + '\n#endif\n';
    patchedChunks.add(chunks);
  }
  const draw = renderer.renderBufferDirect;
  // Color, depth and distance shadow materials all draw through this r160 entry point.
  renderer.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
    if (object.isSkinnedMesh && object.skeleton && !legacyTextures.has(object.skeleton.boneTexture) &&
        renderer.capabilities.floatVertexTextures) {
      prepareTexture(THREE, object.skeleton);
    }
    return draw.call(this, camera, scene, geometry, material, object, group);
  };
  patchedRenderers.add(renderer);
}
