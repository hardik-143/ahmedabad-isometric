const path = require('node:path');
const { launch, position, write } = require('../capture.cjs');
const { recordCanvas } = require('../motion.cjs');
const { views } = require('./views.cjs');
const out = path.resolve(__dirname,'../../../docs/graphics/phase14');
const routes = [
  {id:'bhadra-walk',label:'Bhadra · walking the pol lane',site:'bhadra-street',time:'morning',action:'walk'},
  {id:'bopal-street-ride',label:'Bopal · afternoon by scooter',site:'bopal',time:'noon',action:'scooter'},
  {id:'chandkheda-walk',label:'Chandkheda · street and setback',site:'chandkheda-return',time:'noon',action:'walk'},
  {id:'mixed-use-walk',label:'Navrangpura · mixed-use street at dusk',site:'mixed-use-return',time:'golden',action:'walk'},
  {id:'player-motion',label:'Player · gait, landing and turn',site:'navrangpura',time:'noon',action:'gait'},
  {id:'player-auto-night',label:'Bopal · riding at night',site:'bopal',time:'night',action:'auto'},
];
async function gait(page) {
  await page.keyboard.press('CapsLock');
  await page.keyboard.down('w');
  await page.waitForTimeout(1900);
  await page.keyboard.press('CapsLock');
  await page.waitForTimeout(1800);
  await page.keyboard.down('Shift');
  await page.keyboard.press('Space');
  await page.waitForTimeout(1500);
  await page.keyboard.up('Shift');
  await page.keyboard.up('w');
  await page.mouse.move(650,350);
  await page.mouse.down({button:'right'});
  await page.mouse.move(1000,348,{steps:12});
  await page.mouse.up({button:'right'});
  await page.keyboard.down('w');
  await page.waitForTimeout(1800);
  await page.keyboard.up('w');
}
async function main(){
  const { browser,page,errors,failed } = await launch(process.argv[2]);
  const clips=[];
  try {
    for (const route of routes) {
      const v = views.find(s=>s.id===route.site);
      const mode = ['scooter','auto'].includes(route.action) ? route.action : 'walk';
      await position(page,{...v,mode});
      await page.evaluate(t=>AMD.setTime(t),route.time);
      await page.waitForFunction(t=>Math.abs(AMD.tod.elev-AMD.TIMES[t].elev)<.001,route.time);
      const stem=path.join(out,'captures',route.id);
      await page.screenshot({path:stem+'.jpg',type:'jpeg',quality:87});
      if(route.action==='walk') await page.keyboard.press('CapsLock');
      const movie=recordCanvas(page,stem+'.mp4',route.action==='gait'?[]:['w'],10500);
      if(route.action==='gait'){
        await page.waitForFunction(()=>window.qaMovie?.recorder.state==='recording');
        await gait(page);
      }
      const clip=await movie;
      if(route.action==='walk')await page.keyboard.press('CapsLock');
      clips.push({...route,...clip});
      write(path.join(out,'motion.json'),{browser:browser.version(),clips,errors,failed});
      if(clip.distanceM<2||errors.length||failed.length)throw Error(JSON.stringify({route,clip,errors,failed}));
      console.log(route.id,clip.distanceM+' m');
    }
  } finally { await browser.close(); }
}
module.exports = { routes };
if(require.main===module) main().catch(error=>{console.error(error);process.exitCode=1;});
