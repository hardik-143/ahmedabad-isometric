const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {chromium}=require('playwright-core');
const {capture,docs,plans,base,prepare}=require('./verify.cjs');
const {recordCanvas}=require('../../graphics-qa/motion.cjs');

async function controls(page,site) {
  await page.waitForTimeout(360);
  await page.keyboard.down('w');
  await page.waitForTimeout(site==='bopal-court'?7600:6900);
  await page.keyboard.up('w');
  await page.waitForTimeout(155);
  await page.mouse.move(641,370);
  await page.mouse.down({button:'right'});
  await page.mouse.move(site==='bopal-court'?711:584,369,{steps:18});
  await page.mouse.up({button:'right'});
}
async function main(){
  const browser=await chromium.launch({
    executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    args:['--use-gl=angle','--use-angle=metal','--enable-gpu','--ignore-gpu-blocklist'],
  });
  const results=[],errors=[],fails=[];
  try{
    const context=await browser.newContext({viewport:{width:1366,height:768}});
    await context.addInitScript(()=>localStorage.setItem('amd-graphics-v1','{"name":"High"}'));
    const page=await context.newPage();
    await prepare(page,errors,fails);
    await page.goto(base+'/game/?street');
    await page.waitForFunction(()=>window.assetStreet&&window.AMD?.WALK.on,{},{timeout:60000});
    await page.keyboard.press('CapsLock');
    for(const [site,plan] of Object.entries(plans)){
      let match;
      for(const stage of ['baseline','proposal']){
        await page.evaluate(p=>assetStreet.load(p),plan);
        await page.evaluate(s=>assetStreet.baseline(s==='baseline'),stage);
        await page.waitForTimeout(3300);
        const state=await page.evaluate(()=>({
          camera:assetStreet.camera(),player:[AMD.WALK.P.x,AMD.WALK.P.y,AMD.WALK.P.z],
          tier:AMD.graphics.tier,
        }));
        if(!match)match=state;
        else assert.deepEqual(state,match,'Start camera/player mismatch on '+site);
        const file=site+'-'+stage+'-walk.mp4';
        const [clip]=await Promise.all([recordCanvas(page,path.join(capture,file),[],10150),controls(page,site)]);
        assert(clip.distanceM>4,JSON.stringify({site,stage,clip}));
        results.push({site,stage,file,...state,...clip});
        fs.writeFileSync(path.join(docs,'street-motion.json'),JSON.stringify({results,errors,fails},null,2)+'\n');
      }
    }
    assert(errors.length===0 && fails.length===0,JSON.stringify({errors,fails}));
  }finally {await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
