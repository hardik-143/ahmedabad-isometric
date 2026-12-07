const http = require('node:http');
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');

const root = path.resolve(__dirname, '../..');
const game = path.resolve(root, 'public');
const baseline = process.env.ASSET_STUDIO_BASELINE && path.resolve(process.env.ASSET_STUDIO_BASELINE);
const three = process.env.ASSET_STUDIO_THREE && path.resolve(process.env.ASSET_STUDIO_THREE);
const port = Number(process.env.ASSET_STUDIO_PORT || '7845');
const routes = new Map([
  ['/studio', __dirname],
  ['/assets', path.join(root, 'assets/asset-unblock')],
  ['/game', game],
  ['/baseline', baseline],
  ['/three', three],
]);
const types = {
  '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8',
  '.js':'text/javascript; charset=utf-8', '.mjs':'text/javascript; charset=utf-8',
  '.json':'application/json', '.gltf':'model/gltf+json', '.glb':'model/gltf-binary',
  '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.png':'image/png', '.webp':'image/webp',
  '.svg':'image/svg+xml', '.mp4':'video/mp4', '.woff2':'font/woff2', '.mp3':'audio/mpeg',
};
const inside = (directory, file) => file === directory || file.startsWith(directory + path.sep);

async function gameFile(file, url) {
  const street = url.searchParams.has('street');
  const preview = url.searchParams.has('assetpreview');
  const character = url.searchParams.get('character') === 'female';
  const flags = [...(street ? ['street=1'] : []), ...(preview ? ['assetpreview=1'] : []), ...(character ? ['character=female'] : [])];
  if (file === path.join(game,'index.html') && flags.length) {
    const html = await fs.readFile(file,'utf8');
    const src = './app.js';
    if (!html.includes('src="'+src+'"')) throw Error('Game module entry moved');
    return html.replace('src="'+src+'"', 'src="'+src+'?'+flags.join('&amp;')+'"');
  }
  if (file !== path.join(game,'app.js') || !flags.length) return null;
  let code = await fs.readFile(file,'utf8');
  if (character) {
    const { patchCharacter } = await import('./character/game-patch.mjs');
    code = patchCharacter(code);
  }
  if (street) code += "\nimport('/studio/street/game-hook.js').then(({installStreetStudio}) => installStreetStudio({THREE, AMD:window.AMD, camera:pcam, scene, groundAt, roadAt, roadClearance, streetAccessOpen, reservedGround, waterAt, promAt, nearProp}));\n";
  if (preview) code += "\nimport('/studio/preview/game-hook.js').then(({installAssetPreview}) => installAssetPreview({THREE, AMD:window.AMD, scene, camera:pcam}));\n";
  return code;
}

async function respond(req,res) {
  if (!['GET','HEAD'].includes(req.method)) {
    res.writeHead(405,{Allow:'GET, HEAD'}).end();
    return;
  }
  const expected = new Set(['127.0.0.1:'+port,'localhost:'+port]);
  if (!expected.has(req.headers.host)) {
    res.writeHead(403).end();
    return;
  }
  const url = new URL(req.url,'http://127.0.0.1:'+port);
  if (url.pathname === '/') {
    res.writeHead(302,{Location:'/studio/'}).end();
    return;
  }
  const prefix = '/'+url.pathname.split('/')[1];
  const directory = routes.get(prefix);
  if (!directory) {
    res.writeHead(404).end('Resource unavailable. Set ASSET_STUDIO_BASELINE or ASSET_STUDIO_THREE for optional roots.');
    return;
  }
  if (url.pathname === prefix) {
    res.writeHead(302,{Location:prefix+'/'+url.search}).end();
    return;
  }
  const filepath = decodeURIComponent(url.pathname.slice(prefix.length+1));
  const rootReal = await fs.realpath(directory);
  let file = path.resolve(rootReal, filepath || 'index.html');
  if (filepath.endsWith('/')) file = path.join(file,'index.html');
  if (!inside(rootReal,file)) return res.writeHead(404).end();
  file = await fs.realpath(file);
  if (!inside(rootReal,file)) return res.writeHead(404).end();
  const stat = await fs.stat(file);
  if (!stat.isFile()) return res.writeHead(404).end();
  let changed = prefix === '/game' ? await gameFile(file,url) : null;
  if ((prefix==='/game'||prefix==='/baseline') && path.basename(file)==='index.html') {
    changed ??= await fs.readFile(file,'utf8');
    // Local studies use a throwaway guest session with no production telemetry.
    changed = changed
      .replace(/^<script async src="https:\/\/www\.googletagmanager\.com\/[^\n]*\n/gm,'')
      .replace(/^<script>window\.dataLayer[^\n]*\n/gm,'')
      .replace(/^<meta name="clerk-key"[^\n]*\n/gm,'');
  }
  if (three && path.extname(file)==='.html' && (prefix==='/baseline'||prefix==='/game'||prefix==='/studio')) {
    changed ??= await fs.readFile(file,'utf8');
    changed = changed.replaceAll('https://cdn.jsdelivr.net/npm/three@0.160.0/', '/three/');
  }
  res.writeHead(200,{
    'Content-Type':types[path.extname(file)] || 'application/octet-stream',
    'Content-Length': changed === null ? stat.size : Buffer.byteLength(changed),
    'Cache-Control':'no-cache',
    'X-Content-Type-Options':'nosniff',
  });
  if (req.method === 'HEAD') return res.end();
  if (changed !== null) return res.end(changed);
  await pipeline(createReadStream(file),res);
}

http.createServer((req,res) => {
  respond(req,res).catch(err=>{
    if (res.headersSent) return res.destroy();
    if (err.code==='ENOENT' || err.code==='ENOTDIR' || err instanceof URIError) return res.writeHead(404).end('File unavailable.');
    console.error(err);
    res.writeHead(500).end('Asset Studio request failed. See server console.');
  });
}).listen(port,'127.0.0.1',()=>{
  console.log('Asset Studio at http://127.0.0.1:'+port+'/studio/');
});
