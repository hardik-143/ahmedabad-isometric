import * as THREE from 'three';

// A tile of periodic, band-limited density. One sample supplies the broad cloud masses,
// another supplies wind-sheared detail. No noise loops in the per-pixel sky shader.
function cloudTexture() {
  const size = 256, data = new Uint8Array(size * size);
  let seed = 728401;
  for (const [cells, weight] of [[4, 93], [8, 72], [16, 47], [32, 26], [64, 13]]) {
    const grid = new Float32Array(cells * cells);
    for (let i = 0; i < grid.length; i++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; grid[i] = seed / 4294967296; }
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const u = x * cells / size, v = y * cells / size, i = Math.floor(u), j = Math.floor(v);
      let a = u - i, b = v - j; a *= a * (3 - 2 * a); b *= b * (3 - 2 * b);
      const at = (du, dv) => grid[((j + dv) % cells) * cells + (i + du) % cells];
      data[y * size + x] += Math.round(weight * ((1-b)*((1-a)*at(0,0)+a*at(1,0)) + b*((1-a)*at(0,1)+a*at(1,1))));
    }
  }
  // RGBA also supports WebGL 1 devices.
  const rgba = new Uint8Array(size * size * 4);
  data.forEach((v, i) => { rgba.set([v, v, v, 255], i * 4); });
  const tex = new THREE.DataTexture(rgba, size, size);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter; tex.needsUpdate = true;
  return tex;
}

// Dome, water and image-based lighting use the same azimuthal frame.
export const skyImage = { value: null }, skyReady = { value: 0 };
export const skyProjection = `
  vec2 photoDirection(vec3 d, vec3 sun) {
    float a=atan(d.z,d.x)-atan(sun.z,sun.x);
    float elevation=asin(clamp(d.y,-1.,1.));
    float observed=max(.18,asin(clamp(sun.y,0.,1.)));
    float mapped=elevation<observed ? elevation*.55/observed : .55+(elevation-observed)*(1.020796/(1.570796-observed));
    return vec2(fract(.584+a*.159154943),.5+mapped*.318309886);
  }`;
let probe = null, probeRequest, lastEnvironment;
export function createSky(scene, time, tier) {
  if (tier >= 2) {
    new THREE.TextureLoader().load(new URL('./scans/sky-'+(tier===3?1024:512)+'.webp',import.meta.url).href, t => {
      t.colorSpace = THREE.SRGBColorSpace; t.wrapS = THREE.RepeatWrapping;
      skyImage.value = t; skyReady.value = 1;
    });
  }
  const uniforms = {
    photoSky: skyImage, photoReady: skyReady, clock: time, clouds: { value: cloudTexture() }, horizon: { value: scene.background },
    zenith: { value: new THREE.Color() }, sunlight: { value: new THREE.Color() },
    direction: { value: new THREE.Vector3() }, daylight: { value: 1 },
  };
  const material = new THREE.ShaderMaterial({
    uniforms, side: THREE.BackSide, depthWrite: false, depthTest: false, toneMapped: false,
    vertexShader: `
      varying vec3 ray;
      void main() {
        ray = position;
        vec4 clip = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.);
        gl_Position = clip.xyww;
      }`,
    fragmentShader: `
      varying vec3 ray;
      uniform float clock, daylight;
      uniform vec3 horizon, zenith, sunlight, direction;
      uniform sampler2D clouds, photoSky; uniform float photoReady;
      ${skyProjection}
      void main() {
        vec3 d = normalize(ray);
        float h = max(d.y, 0.);
        vec3 sky = mix(horizon, zenith, 1.-exp(-3.8*h));
        float mu = max(0.,dot(d,direction));
        sky += sunlight * daylight * (.074*pow(mu,8.) + .17*pow(mu,96.));
        vec2 uv = d.xz / (.15 + h) * vec2(.19,.24) + vec2(.31,.48) + clock * vec2(.00012,.000045);
        float body = texture2D(clouds, uv).r;
        float detail = texture2D(clouds, uv*2.7 + .34).r;
        float density = smoothstep(.48,.66, body*.8 + detail*.2) * smoothstep(.015,.19,h);
        vec3 cloud = mix(horizon*.80, mix(vec3(.93,.945,.96),sunlight,.20), smoothstep(.47,.69, body+.16*detail));
        sky = mix(sky, cloud, density*.84*daylight);
        if(photoReady>.5 && daylight>.01) {
          vec3 scan = texture2D(photoSky,photoDirection(d,direction)).rgb;
          float lowSun=1.-smoothstep(.19,.65,direction.y);
          vec3 tint=mix(vec3(1.),mix(vec3(1.),sunlight,.48),lowSun);
          float blend = smoothstep(.006,.19,h)*(.60+.16*direction.y)*daylight;
          sky=mix(sky,scan*tint,blend);
        }
        sky += sunlight * (.6+daylight) * smoothstep(.99991,.99998,mu);
        gl_FragColor = vec4(sky,1.);
        #include <colorspace_fragment>
      }`,
  });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), material);
  dome.name = 'Ahmedabad sky'; dome.frustumCulled = false; dome.renderOrder = -100; dome.visible = false; scene.add(dome);
  const blue = new THREE.Color('#558fc1'), ochre = new THREE.Color('#7093ae'), midnight = new THREE.Color('#0c1832');
  return {
    dome, update(sun, color, elev, night) {
      uniforms.direction.value.copy(sun); uniforms.sunlight.value.copy(color);
      uniforms.zenith.value.copy(blue).lerp(ochre, Math.max(0, (38 - elev) / 35)).lerp(midnight, night);
      uniforms.daylight.value = 1 - night;
    },
  };
}

// Low-frequency sky/ground radiance and a broken roofline for roughness-filtered urban
// reflections. Updated only at the endpoints of a time change. The water has its own sky lobe.
export function updateEnvironment(scene, tier, sun, color, night) {
  if (tier < 2) return;
  lastEnvironment = [scene,tier,sun.clone(),color.clone(),night];
  if (!probeRequest) {
    probeRequest = fetch(new URL('./scans/daylight.rgbe',import.meta.url)).then(r => {
      if (!r.ok) throw Error('daylight probe unavailable');
      return r.arrayBuffer();
    }).then(buffer => {
      if(buffer.byteLength !== 128*64*4) return;
      probe = new Uint8Array(buffer);
      updateEnvironment(...lastEnvironment);
    }).catch(() => {});
  }
  const w = tier === 3 ? 256 : 128, h = w/2, data = new Float32Array(w*h*4);
  const sky = new THREE.Color('#6296c0'), ground = new THREE.Color('#797267'), c = new THREE.Color();
  const solarAzimuth=Math.atan2(sun.z,sun.x), elevation=Math.max(.18,Math.asin(sun.y));
  for (let y = 0; y < h; y++) {
    const latitude = ((y+.5)/h-.5)*Math.PI, dy = Math.sin(latitude), radius = Math.cos(latitude);
    for (let x = 0; x < w; x++) {
      const azimuth = ((x+.5)/w-.5)*2*Math.PI, dx = Math.cos(azimuth)*radius, dz = Math.sin(azimuth)*radius;
      const skyline = .019 + .075*(.5+.5*Math.sin(Math.floor(x/2)*31.73));
      if (dy < skyline) c.copy(ground).multiplyScalar(dy > -.06 ? .36 : .63);
      else c.copy(scene.background).lerp(sky, 1-Math.exp(-3.2*dy));
      if(probe && dy>=skyline) {
        const mapped=latitude<elevation ? latitude*.55/elevation : .55+(latitude-elevation)*(1.020796/(Math.PI*.5-elevation));
        const row=Math.max(0,Math.min(63,Math.floor((.5-mapped/Math.PI)*64)));
        const col=(Math.floor((.584+(azimuth-solarAzimuth)/(2*Math.PI))*128)+256)%128;
        const j=(row*128+col)*4;
        const gain = Math.pow(2,probe[j+3]-128)/255*1.8;
        const mix = Math.min(.82,3*dy);
        c.r += (probe[j]*gain-c.r)*mix;
        c.g += (probe[j+1]*gain-c.g)*mix;
        c.b += (probe[j+2]*gain-c.b)*mix;
      }
      const mu = Math.max(0,dx*sun.x+dy*sun.y+dz*sun.z);
      const lobe = Math.pow(mu,140)*2.4 + Math.pow(mu,14)*.13, lum = 1-.91*night, i = (y*w+x)*4;
      data[i] = (c.r+color.r*lobe)*lum; data[i+1] = (c.g+color.g*lobe)*lum;
      data[i+2] = (c.b+color.b*lobe)*lum; data[i+3]=1;
    }
  }
  const prev = scene.environment;
  const texture = new THREE.DataTexture(data,w,h,THREE.RGBAFormat,THREE.FloatType);
  texture.name = 'Sabarmati sky radiance'; texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.colorSpace = THREE.LinearSRGBColorSpace; texture.needsUpdate = true;
  scene.environment = texture; prev?.dispose();
}
