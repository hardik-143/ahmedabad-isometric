// The binary streams retain their original survey footprint, floor count and roof flags.
// These profiles are representative frontage designs chosen at draw time.
export const Building = Object.freeze({
  house: 1, apartment: 2, commercial: 3, office: 4, shopping: 5, traditional: 6,
  tower: 7, hotel: 8, industrial: 9, shop: 10, institutional: 11,
});

const profileCache = new WeakMap();

export function buildingProfile(S, b, start, count, ox, oz, wallStyle, contextAt) {
  let cache = profileCache.get(S);
  if (!cache) {
    cache = { profiles: new Uint8Array(S.n), roads: new Map() };
    profileCache.set(S, cache);
  }
  if (cache.profiles[b]) return cache.profiles[b];
  const ring = S.abs, fl = S.floors[b];
  let area = 0, cx = 0, cz = 0;
  for (let i = 0, j = count - 1; i < count; j = i++) {
    const a = 2 * (start + i), z = 2 * (start + j);
    area += ring[z] * ring[a + 1] - ring[a] * ring[z + 1];
    cx += ring[a]; cz += ring[a + 1];
  }
  area = Math.abs(area) * .005;
  cx = ox + .1 * cx / count;
  cz = oz + .1 * cz / count;
  const keyX = Math.floor(cx / 40), keyZ = Math.floor(cz / 40);
  const key = (keyX + 1000) * 2048 + keyZ + 1000;
  let context = cache.roads.get(key);
  if (!context) {
    context = contextAt((keyX + .5) * 40, (keyZ + .5) * 40);
    cache.roads.set(key, context);
  }
  const seed = Math.abs(Math.imul(Math.round(cx * 5), 73856093) ^ Math.imul(Math.round(cz * 5), 19349663)) % 101;
  const A = Building;
  let p;
  if (wallStyle === 10) p = A.industrial;
  else if (S.polT[b] || wallStyle === 3) p = A.traditional;
  else if (area > 240 && ((context.campus && seed < 28) || (cx + 2886) ** 2 + (cz - 233) ** 2 < 250 ** 2)) p = A.institutional;
  else if (fl >= 10 && !context.commercial && wallStyle !== 2) p = A.tower;
  else if (fl >= 6 && area > 270 && context.commercial && seed < 19) p = A.hotel;
  else if (wallStyle === 2 || (fl >= 5 && context.commercial && area > 170)) p = A.office;
  else if (area > 650 && context.commercial && fl < 7) p = A.shopping;
  else if (fl < 4 && area < 170 && context.major && seed < 61) p = A.shop;
  else if (context.major && (area > 200 || seed < 24)) p = A.commercial;
  else if (fl > 2) p = A.apartment;
  else p = A.house;
  cache.profiles[b] = p;
  return p;
}

// Adjacent samples are inset by a gutter and filtered using the unwrapped derivatives.
// R neutral albedo, G roughness, BA normal xy. Each tile repeats in metres.
export const SURFACE_GLSL = `
uniform sampler2D uCitySurfaces;
vec4 citySurface(vec2 metres, float tile, float repeatMetres) {
  vec2 uv = metres / repeatMetres;
  vec2 sheet = vec2(mod(tile, 4.0), 3.0 - floor(tile * 0.25)) * 0.25;
  vec2 atlasUV = sheet + (fract(uv) * 112.0 + 8.0) / 512.0;
#if __VERSION__ >= 300
  return textureGrad(uCitySurfaces, atlasUV, dFdx(uv) * (112.0 / 512.0), dFdy(uv) * (112.0 / 512.0));
#else
  return texture2D(uCitySurfaces, atlasUV);
#endif
}
float cityEdge(float edge, float aa, float x) {
  return smoothstep(edge - aa, edge + aa, x);
}
float cityBox(vec2 p, vec2 halfSize, vec2 aa) {
  vec2 d = abs(p) - halfSize;
  vec2 cov = 1.0 - smoothstep(-aa, aa, d);
  return cov.x * cov.y;
}
`;

export const FACADE_GLSL = `
    vec2 along = normalize(vec2(-wn.z, wn.x));
    float u = dot(vWPos.xz, along), y = vWPos.y;
    bool curtainWall = arch == 4 || arch == 5 || (arch == 0 && W == 2);
    bool terrace = arch == 2 || arch == 7 || arch == 8;
    bool verandah = arch == 11;
    float width = curtainWall ? 1.65 : (arch == 6 || W == 3 ? 2.6 : 3.1);
    float wallSeed = floor(dot(vWPos.xz, wn.xz) * .45 + .5);
    float lengthM = vInfo.w * .5;
    float wallU = arch > 0 && vInfo.w < 255.0 ? vInfo.z * .5 : u;
    if (arch > 0 && vInfo.w < 255.0) width = lengthM / max(1.0, floor(lengthM / width + .36));
    vec2 coord = vec2(wallU / max(.1,width), y / 3.1), cell = floor(coord);
    vec2 f = fract(coord), aa = clamp(fwidth(coord), .0007, .26);
    float seed = h21(cell + vec2(wallSeed, vInfo.w));
    float detail = 1.0 - smoothstep(.10, .52, max(fwidth(coord.x), fwidth(coord.y)));
    vec2 h = curtainWall ? vec2(.485,.39) : (verandah ? vec2(.39,.30) : (terrace ? vec2(.33,.325) : vec2(.29,.28)));
    float trim = h21(vec2(wallSeed, fl));
    if (!curtainWall && !verandah) {
      h.x *= mix(.83,1.10,trim);
      h.y *= arch == 1 || arch == 6 ? .83 : mix(.88,1.04,trim);
    }
    vec2 center = vec2(.5, terrace ? .53 : .54);
    vec2 local = f - center;
    float within = step(.12, y) * (1.0 - step(topH - .57, y));
    if (arch > 0) within *= smoothstep(1.45,2.3,lengthM);
    if (!curtainWall && !verandah) within *= step(.10, h21(vec2(cell.x + wallSeed, fl)));
    float bay = cityBox(local, h + vec2(.036,.032), aa) * within;
    float opening = cityBox(local, h, aa) * within, finish = mix(1.0, .59, max(bay - opening, 0.0) * detail);
    float plinth = 1.0 - smoothstep(.49,.53,y);
    float band = 1.0 - cityEdge(.035, aa.y, min(f.y, 1.0 - f.y));
    float runoff = vnoise(vec2(u * 1.6, y * .1)) * vnoise(vec2(u * .27, y * .13));
    vec3 wallColor = diffuseColor.rgb * (1.0 - .22 * runoff);
    if (arch == 11) wallColor = mix(wallColor, vec3(.28, .123, .063), .77);
    else if (arch == 6) wallColor *= vec3(1.0,.94,.85);
    if (arch == 3 || arch == 7 || arch == 8) {
      float pilaster = 1.0 - cityEdge(.085, aa.x, abs(fract((u / width) * .5) - .5));
      wallColor = mix(wallColor, vec3(.36,.32,.255), .32 * pilaster);
    }
    float tile = verandah ? 4.0 : (arch == 6 ? 3.0 : 1.0);
    citySample = citySurface(vec2(u, y), tile, verandah ? .92 : 2.4);
    cityTangent = vec3(along.x, 0.0, along.y);
    cityBitangent = vec3(0.,1.,0.);
    wallColor *= (0.60 + .79 * citySample.r) * finish;
    wallColor *= 1.0 - .12 * (1.0 - smoothstep(.04, .22, f.y)) * detail;
    wallColor = mix(wallColor, wallColor * .67 + vec3(.035), band * detail);
    diffuseColor.rgb = mix(wallColor, wallColor * .59 + vec3(.034,.026,.018), plinth);
    // Painted reveals, sill and sunlit upper return. Glass sees the sky at grazing angles.
    float rim = max(0.0, bay - opening);
    float sill = 1.0 - cityEdge(.027, aa.y, abs(local.y + h.y + .022));
    vec3 reveal = mix(diffuseColor.rgb * .38, diffuseColor.rgb * 1.17, sill);
    diffuseColor.rgb = mix(diffuseColor.rgb, reveal, rim * detail);
    vec3 ray = normalize(cameraPosition - vWPos);
    float facing = max(.08, abs(dot(ray, wn)));
    vec2 inside = local - .036 * vec2(dot(ray.xz, along), ray.y) / facing;
    float curtain = (1.0 - cityEdge(.12 + seed * .31, aa.x, inside.x + .48)) * step(.28, seed);
    float blind = max(0.0, (1.0 - cityEdge(.06, aa.y, abs(fract(inside.y * 12.0) - .5)))) * step(.80, seed);
    vec3 interior = mix(vec3(.034,.042,.046), vec3(.23,.196,.14), curtain * (.60+.25*cos(inside.x*59.0)) + blind * .14);
    interior *= .83 + .25 * cityEdge(-.05, aa.x, inside.x);
    vec3 reflection = mix(vec3(.095,.125,.134), vec3(.32,.40,.45), smoothstep(-.2,.65, reflect(-ray,wn).y));
    vec3 glazing = mix(interior, reflection, (curtainWall ? .34 : .15) + .43 * pow(1.0 - facing, 3.0));
    glazing *= .82 + .29 * seed;
    float sash = trim < .36 ? abs(abs(local.x) - h.x*.33) : abs(local.x);
    float frame = max(1.0 - cityEdge(.013, aa.x, sash), (1.0 - cityEdge(.011, aa.y, abs(local.y - .16))) * step(.38,trim));
    float lintelShadow = 1.0 - smoothstep(.005,.079,h.y - local.y);
    glazing *= 1.0 - .32 * lintelShadow * detail;
    glazing = mix(glazing, vec3(.16,.17,.16), frame * detail);
    float nearGlass = opening * (1.0 - frame) * detail;
    citySample.g = mix(citySample.g, .24, nearGlass);
    citySample.ba = mix(citySample.ba, vec2(.5), nearGlass);
    diffuseColor.rgb = mix(diffuseColor.rgb, glazing, opening * mix(.63, 1.0, detail));
    // Small opaque timber/roller doors on the ground level. Shop atlas overlays only actual street faces.
    float doorBay = arch > 0 && vInfo.w < 255.0 ? floor(lengthM / max(width,.1) * .5) : floor(cell.x/5.)*5.+2.;
    float isDoor = step(cell.y,.1) * (1.0-step(.5,abs(cell.x-doorBay))) * (curtainWall ? .0 : 1.0);
    float door = cityBox(f - vec2(.5,.34), vec2(.24,.34), aa) * isDoor;
    vec4 wood = citySurface(vec2(u, y), arch == 10 ? 10.0 : 7.0, 1.7);
    vec3 doorColor = (arch == 10 ? vec3(.18,.21,.202) : vec3(.138,.073,.039)) * (.67 + wood.r * .68);
    float raisedPanel = cityBox(f - vec2(.5,.31),vec2(.154,.21),aa);
    doorColor *= .84 + .19 * raisedPanel;
    diffuseColor.rgb = mix(diffuseColor.rgb, doorColor, door * detail);
    litW = opening * step(seed,.31) * (1.0 - frame) * (1.0 - door);
    glowW = (curtainWall ? .12 : .05) * (1.0 - detail);
`;

// Both at-grade and elevated carriageways use the same aggregate, patch repairs and lane wear.
// The busway and bridge paint keep their existing route geometry and signs.
export const ROAD_GLSL = `
vec3 cityAsphalt(vec3 pigment, vec2 xz, float offset, float chain, float halfW, float cls, vec4 sampleData) {
  float side = abs(offset);
  float track = abs(mod(side - .54, 3.12) - 1.56);
  float roadMask = step(0.0,chain) * (1.0 - smoothstep(.32,1.7,length(fwidth(xz))));
  float polish = exp(-track * track * 4.3) * roadMask;
  float dust = (1.0 - smoothstep(.0, .82, halfW-side)) * (.45+.55*vnoise(xz*.48));
  vec3 c = pigment * (.9 + .16 * vnoise(xz*.072) + .53 * (sampleData.r - .46));
  c = mix(c, c * vec3(1.09,1.054,.98) + vec3(.018,.014,.008), .7*dust);
  c *= 1.0 - .068*polish;
  vec2 repairCell = floor(xz/vec2(13.,8.));
  float seed = h21(repairCell);
  vec2 pq = fract(xz/vec2(13.,8.))-.5;
  float cut = cityBox(pq, vec2(.13 + .17*seed,.08 + .19*seed), fwidth(pq)+.007);
  c *= 1.0 - cut * step(.86,seed) * (.09 + .18*seed);
  if (chain >= 0.0 && cls >= 3.0) {
    float g = side - halfW + .27;
    float along = mod(chain + step(0.0, offset) * 11.2, 28.3) - 14.15;
    vec2 aa = max(fwidth(vec2(g, chain)), vec2(.004));
    float iron = cityBox(vec2(g,along), vec2(.18,.38), aa) * roadMask;
    float bars = cityEdge(.54, clamp(aa.y * 7.,.02,.36), fract(along/.105));
    c = mix(c, mix(vec3(.27,.255,.236),vec3(.125,.13,.128),bars), iron);
  }
  return c;
}
vec3 citySidewalk(float lateral, float chain, float halfW, vec2 xz, vec4 sampleData) {
  float edge = abs(lateral)-halfW;
  vec2 q = chain < 0.0 ? xz : vec2(chain, edge);
  vec2 tiles = q / vec2(.61,.33);
  tiles.x += mod(floor(tiles.y),2.0)*.5;
  vec2 seam = min(fract(tiles),1.-fract(tiles))*vec2(.61,.33);
  vec2 aa = max(vec2(.001), fwidth(q));
  float joint = 1.0 - min(cityEdge(.014, aa.x, seam.x), cityEdge(.014,aa.y,seam.y));
  float block = h21(floor(tiles));
  vec3 paving = mix(vec3(.57,.52,.46),vec3(.68,.638,.567),block);
  paving *= (.83 + .31*sampleData.r) * (1.0-.29*joint);
  float kerb = 1.0 - cityEdge(.28, aa.y, edge);
  float gap = min(fract(q.x/1.04),1.0-fract(q.x/1.04))*1.04;
  vec3 stone = vec3(.64,.63,.596)*(.86+.25*sampleData.r);
  stone *= (.78 + .22*cityEdge(.018,aa.x,gap)) * (.75 + .25*smoothstep(.01,.085,edge));
  return mix(paving,stone,kerb);
}
`;

export function loadUrbanAtlas(THREE, renderer, quality) {
  const texture = new THREE.TextureLoader().load(new URL(quality < 2 ? './urban-surfaces.png' : './scans/city-' + (quality === 3 ? 'ultra' : 'high') + '.webp', import.meta.url).href);
  texture.colorSpace = THREE.NoColorSpace;
  texture.anisotropy = Math.min(renderer.capabilities.getMaxAnisotropy(), [1,2,4,8][quality] || 1);
  const elevation=new THREE.TextureLoader().load(new URL('./scans/elevations.webp',import.meta.url).href);
  elevation.colorSpace=THREE.SRGBColorSpace; elevation.anisotropy=texture.anisotropy;
  return { uCitySurfaces: { value: texture }, uElevation: {value:elevation} };
}

// Painted in the existing sign sheet, so a glazed shopfront and a closed shutter share
// one texture and one draw per occupied cell. All coordinates are in the 512 x 240 panel.
export function paintShopPanels(c) {
  const palette = ['#a86c49','#c39c58','#57716a','#647586','#92764d','#d2c6a4','#855448'];
  c.save(); c.translate(0,784);
  const polygon = (points, color) => {
    c.beginPath();
    for (const [i, point] of points.entries()) { if (i) c.lineTo(...point); else c.moveTo(...point); }
    c.closePath(); c.fillStyle = color; c.fill();
  };
  const gradient = c.createLinearGradient(0,0,0,240);
  gradient.addColorStop(0,'#373a35'); gradient.addColorStop(.34,'#5a5546'); gradient.addColorStop(1,'#292f30');
  c.fillStyle = gradient; c.fillRect(0,0,512,240);
  polygon([[0,0],[80,31],[80,178],[0,240]],'#4f5045');
  polygon([[512,0],[438,31],[438,178],[512,240]],'#45473f');
  polygon([[0,240],[80,178],[438,178],[512,240]],'#83745b');
  for (const x of [103,285]) { c.fillStyle = '#e9dbaf'; c.fillRect(x,22,95,3); }
  for (let row = 0; row < 4; row++) {
    const shelf = 65+row*33;
    c.fillStyle = '#413a2e'; c.fillRect(82,shelf,352,6);
    c.fillStyle = '#a39678'; c.fillRect(82,shelf,352,1);
    for (let j=0; j<32; j++) {
      const w=4+(j*3+row)%6, h=9+((j*11+row*13)%13), x=85+j*10.8;
      c.fillStyle=palette[(j*3+Math.floor(j/4)+row*3)%palette.length];
      c.fillRect(x,shelf-h,w,h);
      c.fillStyle='rgba(240,228,190,.5)'; c.fillRect(x,shelf-h*.69,w,Math.max(2,h*.23));
    }
  }
  polygon([[45,171],[270,165],[315,185],[80,198]],'#c0b19b');
  polygon([[45,171],[80,198],[80,240],[45,218]],'#665447');
  polygon([[80,198],[315,185],[315,230],[80,240]],'#776452');
  c.fillStyle='rgba(123,156,160,.13)'; c.fillRect(0,0,512,240);
  polygon([[0,20],[0,76],[194,0],[70,0]],'rgba(207,224,214,.13)');
  for (const x of [3,163,337,502]) { c.fillStyle='#373e3c'; c.fillRect(x,0,5,240); c.fillStyle='#92968c'; c.fillRect(x+1,0,1,240); }
  c.fillStyle='#4b5049'; c.fillRect(0,36,512,4);
  c.fillStyle='#b5b2a5'; c.fillRect(319,102,3,36);
  c.translate(512,0);
  const steel = c.createLinearGradient(0,0,512,0);
  steel.addColorStop(0,'#414b49'); steel.addColorStop(.07,'#778079'); steel.addColorStop(.5,'#92978a'); steel.addColorStop(1,'#626e68');
  c.fillStyle=steel; c.fillRect(0,0,512,240);
  for (let y=0; y<239; y+=6) {
    c.fillStyle='rgba(17,30,32,.46)'; c.fillRect(0,y,512,1.5);
    c.fillStyle='rgba(220,218,188,.42)'; c.fillRect(0,y+2,512,1);
  }
  for (let i=0; i<40; i++) {
    const x=((i*113)%507)+2, y=(i*67)%201;
    c.fillStyle='rgba(94,61,34,.19)'; c.fillRect(x,y,1+(i%2),3+i%12);
  }
  const grime=c.createLinearGradient(0,180,0,240);
  grime.addColorStop(0,'rgba(68,56,38,0)'); grime.addColorStop(1,'rgba(68,56,38,.37)');
  c.fillStyle=grime; c.fillRect(0,180,512,60);
  c.fillStyle='#3e4946'; c.fillRect(0,231,512,9); c.fillRect(240,218,29,5);
  c.restore();
}
