const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { write } = require('../graphics-qa/capture.cjs');

const origin = process.argv[2] || 'http://127.0.0.1:7845';
const output = path.resolve(__dirname,'../../docs/graphics/asset-unblock');
const photo = name => path.join(output,'captures',name+'.jpg');
const storageState = {cookies:[],origins:[{origin,localStorage:[
  {name:'amd-graphics-v1',value:JSON.stringify({name:'High'})}
]}]};

async function inspectStudio() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    args:['--use-gl=angle','--use-angle=metal','--enable-gpu','--ignore-gpu-blocklist'],
  });
  try {
    const page = await browser.newPage({viewport:{width:1500,height:940},storageState});
    const errors=[],failed=[],warnings=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('console',message=>{
      if(message.type()==='error' && !/net::ERR_BLOCKED_BY_CLIENT/i.test(message.text()))errors.push(message.text());
      if(message.type()==='warning' && /THREE\.|WebGL/i.test(message.text()))warnings.push(message.text());
    });
    page.on('response',response=>{
      if(response.status()>=400 && response.url().startsWith(origin))failed.push(response.url());
    });
    await page.route(/googletagmanager\.com|google-analytics\.com|\/npm\/@clerk\//,route=>route.abort());
    await page.route('https://cdn.jsdelivr.net/npm/earcut@3.0.1/src/earcut.js',route=>route.fulfill({
      path:require.resolve('earcut'),contentType:'text/javascript',headers:{'access-control-allow-origin':'*'},
    }));
    const screenshots={type:'jpeg',quality:90};
    const status=message=>page.waitForFunction(text=>document.getElementById('preview-status')?.textContent.startsWith(text),message,{timeout:65000});
    const ready=()=>status('Drag to orbit');
    const metrics=()=>page.locator('#metrics').evaluate(node=>Object.fromEntries([...node.querySelectorAll('div')].map(entry=>[entry.querySelector('dt').textContent,entry.querySelector('dd').textContent])));
    await page.goto(origin+'/studio/');
    await ready();
    const optimized=await metrics();
    assert.equal(optimized.Triangles,'630');
    await page.screenshot({...screenshots,path:photo('asset-preview')});
    await page.locator('#variant').selectOption('1');
    await ready();
    const source=await metrics();
    assert.equal(source.Triangles,optimized.Triangles);
    assert(parseFloat(source['Texture estimate'])>parseFloat(optimized['Texture estimate']));
    await page.locator('#filter').fill('Paving');
    await page.getByRole('button',{name:/Paving Stones 070/}).click();
    await ready();
    const pavers=await metrics();
    assert.equal(pavers.Triangles,'12');
    await page.locator('#textures summary').click();
    assert.equal(await page.locator('#texture-list img').count(),3);
    await page.locator('#filter').fill('');
    await page.getByRole('button',{name:/Ahmedabad street frontage kit/}).click();
    await ready();
    const near=await metrics();
    await page.locator('#lod').selectOption('medium');
    const mid=await metrics();
    assert(parseInt(mid.Triangles.replaceAll(',',''),10)<parseInt(near.Triangles.replaceAll(',',''),10));
    await page.getByRole('button',{name:/Fitted female character candidate/}).click();
    await ready();
    const candidate=await metrics();
    assert.equal(candidate.Triangles,'30,028');
    const clips=await page.locator('#animation option').evaluateAll(options=>options.map(option=>option.value));
    assert(clips.length>1,'candidate animations are missing');
    await page.locator('#animation').selectOption(clips[1]);
    await page.waitForTimeout(300);
    await page.locator('#surface').selectOption('gloss');
    await page.locator('#surface').selectOption('wire');
    await page.locator('#filter').fill('Painted');
    await page.getByRole('button',{name:/Painted wooden bench/}).click();
    await ready();
    await page.locator('#surface').selectOption('original');
    await page.locator('#live').click();
    await status('Live game rendering');
    const live=page.frames().find(frame=>frame.url().includes('assetpreview'));
    const times={};
    for(const name of ['morning','noon','golden','night']){
      await page.locator('#period').selectOption(name);
      await live.waitForFunction(p=>Math.abs(AMD.tod.elev-AMD.TIMES[p].elev)<.001 &&
        Math.abs(AMD.tod.night-AMD.TIMES[p].night)<.001,name);
      times[name]=await live.evaluate(()=>({elevation:AMD.tod.elev,night:AMD.tod.night,renderer:AMD.renderer.constructor.name}));
    }
    await page.screenshot({...screenshots,path:photo('asset-preview-live')});
    await page.locator('#live').click();
    await ready();
    await page.goto(origin+'/studio/compare.html');
    await page.locator('#toggle:not([disabled])').waitFor();
    const runtime=page.frames().find(frame=>frame.url().includes('?street'));
    const pose=()=>runtime.evaluate(()=>[AMD.WALK.P.x,AMD.WALK.P.z,AMD.WALK.yaw]);
    const before=await pose();
    await page.locator('#toggle').click();
    assert.equal(await page.locator('#toggle').getAttribute('aria-pressed'),'false');
    assert.deepEqual(await pose(),before);
    await page.locator('#toggle').click();
    assert.deepEqual(await pose(),before);
    await page.locator('#district').selectOption('bopal-court');
    await page.locator('#toggle:not([disabled])').waitFor();
    const bopal=await pose();
    assert(bopal[0]<-10000);
    await page.locator('#focus').click();
    await page.keyboard.down('w');
    await page.waitForTimeout(1400);
    await page.keyboard.up('w');
    const walked=await pose();
    const metres=Math.hypot(walked[0]-bopal[0],walked[1]-bopal[1]);
    assert(metres>.2,'the compared scene is not playable from the frame');
    await page.screenshot({...screenshots,path:photo('street-comparison')});
    return {optimized,source,pavers,near,mid,candidate,clips,times,comparisonWalkMetres:metres,errors,warnings,failed};
  }finally{await browser.close();}
}

async function main(){
  const result=await inspectStudio();
  write(path.join(output,'asset-studio-verification.json'),result);
  assert(!result.errors.length && !result.failed.length,JSON.stringify(result));
  console.log('Asset studio, four lighting periods, and interactive comparison passed');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
