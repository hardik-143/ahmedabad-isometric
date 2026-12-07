const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {chromium}=require('playwright-core');
const root=path.resolve(__dirname,'../../..');
const docs=path.join(root,'docs/graphics/asset-unblock');
const capture=path.join(docs,'captures');
const port=process.env.ASSET_STUDIO_PORT||7845;
const base='http://127.0.0.1:'+port;
const plans=Object.fromEntries(['kalupur-lane','bopal-court'].map(id=>[id,require(
  path.join(root,'assets/asset-unblock/street-compositions',id+'.json'))]));

async function prepare(page, errors, fails) {
  page.on('pageerror',error=>errors.push(error.message));
  page.on('response',response=>{
    if(response.status()>=400 && response.url().startsWith(base) && !response.url().includes('/favicon.ico'))
      fails.push(response.status()+' '+response.url());
  });
  await page.route('https://cdn.jsdelivr.net/npm/earcut@3.0.1/src/earcut.js',route=>route.fulfill({
    path:require.resolve('earcut'),
    contentType:'text/javascript',
    headers:{'access-control-allow-origin':'*'},
  }));
}

async function captureStreet(page,id,plan) {
  await page.evaluate(p=>assetStreet.load(p),plan);
  await page.waitForTimeout(3200);
  const initial=await page.evaluate(()=>({camera:assetStreet.camera(),player:[AMD.WALK.P.x,AMD.WALK.P.y,AMD.WALK.P.z]}));
  const checks=[];
  for(const variant of ['baseline','proposal']) {
    await page.evaluate(v=>assetStreet.baseline(v==='baseline'),variant);
    await page.waitForTimeout(360);
    const current=await page.evaluate(()=>({
      camera:assetStreet.camera(),player:[AMD.WALK.P.x,AMD.WALK.P.y,AMD.WALK.P.z],graphics:AMD.graphics.tier,
      buffer:[AMD.renderer.domElement.width,AMD.renderer.domElement.height],
      count:assetStreet.state().plan.items.length,bench:assetStreet.state().bench,
      cities:assetStreet.state().survey,conflicts:assetStreet.state().conflicts,
    }));
    assert.deepEqual(current.buffer,[1366,768]);
    assert.equal(current.graphics,'High');
    assert.deepEqual(current.camera,initial.camera);
    assert.deepEqual(current.player,initial.player);
    if(current.cities.length===0)throw Error('Missing surveyed building data');
    const anchored=plan.items.filter(x=>x.anchor).map(x=>x.anchor.building);
    assert(anchored.every(id=>current.cities.some(b=>b.id===id)),JSON.stringify({missing:anchored.filter(id=>!current.cities.some(b=>b.id===id))}));
    if(id==='bopal-court')assert(current.bench,'Bench did not load');
    delete current.cities;
    await page.screenshot({path:path.join(capture,id+'-'+variant+'.jpg'),quality:88,type:'jpeg'});
    checks.push({variant,...current});
  }
  return checks;
}

async function editorCheck(context) {
  const page=await context.newPage(), errors=[], fails=[];
  await prepare(page,errors,fails);
  await page.goto(base+'/studio/street/');
  await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('footprints loaded'));
  const game=page.frames().find(f=>f.url().includes('/game/'));
  assert(game);
  const before=await game.evaluate(()=>({count:assetStreet.state().plan.items.length,cam:assetStreet.camera()}));
  await page.locator('#baseline').click();
  assert.equal(await page.locator('#baseline').getAttribute('aria-pressed'),'true');
  assert.equal((await game.evaluate(()=>assetStreet.state())).candidate,false);
  await page.locator('#candidate').click();
  await page.locator('#clearance').check();
  const building=(await page.locator('#building option').allTextContents())[1];
  const value=await page.locator('#building option').nth(1).getAttribute('value');
  assert(building);
  await page.locator('#building').selectOption(value);
  await page.locator('#asset').selectOption('PolDoor');
  await page.locator('#add').click();
  const added=await game.evaluate(()=>assetStreet.state().plan.items.at(-1));
  assert.equal(added.anchor.building,value);
  assert.equal(before.count+1,await page.locator('#items option').count());
  await page.locator('#y').fill('3.1');
  await page.locator('#edit [type=submit]').click();
  assert.equal(await game.evaluate(()=>assetStreet.state().plan.items.at(-1).y),3.1);
  await page.locator('#save').click();
  const download=page.waitForEvent('download');
  await page.locator('#export').click();
  const file=await download;
  const exported=JSON.parse(fs.readFileSync(await file.path(),'utf8'));
  assert.equal(exported.items.length,before.count+1);
  await page.reload();
  await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('footprints loaded'));
  assert.equal(await page.locator('#items option').count(),before.count+1);
  await page.locator('#remove').click();
  assert.equal(await page.locator('#items option').count(),before.count);
  await page.locator('#import').setInputFiles({name:'reattach.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(exported))});
  await page.waitForFunction(n=>document.querySelectorAll('#items option').length===n,before.count+1);
  assert(errors.length===0 && fails.length===0,JSON.stringify({errors,fails}));
  await page.evaluate(()=>localStorage.removeItem('amd-street-draft:kalupur-lane'));
  await page.screenshot({path:path.join(capture,'street-editor.jpg'),quality:87,type:'jpeg'});
  await page.close();
  return {selectedBuilding:value,itemsBefore:before.count,exported:exported.items.length,roundtrip: true,errors,fails};
}

async function main(){
  fs.mkdirSync(capture,{recursive:true});
  const browser=await chromium.launch({
    executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    args:['--use-gl=angle','--use-angle=metal','--enable-gpu','--ignore-gpu-blocklist'],
  });
  try {
    const context=await browser.newContext({viewport:{width:1366,height:768},acceptDownloads:true});
    await context.addInitScript(()=>localStorage.setItem('amd-graphics-v1','{"name":"High"}'));
    const page=await context.newPage(), errors=[], fails=[];
    await prepare(page,errors,fails);
    await page.goto(base+'/game/?street');
    await page.waitForFunction(()=>window.assetStreet&&window.AMD?.WALK.on,{},{timeout:60000});
    const checks={};
    for(const [id,plan] of Object.entries(plans))checks[id]=await captureStreet(page,id,plan);
    await page.evaluate(p=>assetStreet.load(p),plans['kalupur-lane']);
    const recovered=await page.evaluate(()=>assetStreet.state());
    assert(recovered.plan.items.length===plans['kalupur-lane'].items.length && recovered.survey.some(x=>x.id==='amd-18259258'));
    assert(errors.length===0 && fails.length===0,JSON.stringify({errors,fails}));
    await page.close();
    const editor=await editorCheck(context);
    fs.writeFileSync(path.join(docs,'street-verification.json'),JSON.stringify({browser:browser.version(),checks,returnAfterStreaming:true,editor,errors,fails},null,2)+'\n');
  } finally { await browser.close(); }
}
module.exports={capture, docs, plans, base, prepare};
if(require.main===module)main().catch(error=>{console.error(error);process.exitCode=1;});
