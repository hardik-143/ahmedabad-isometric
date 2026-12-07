const path = require('node:path');
const { launch, position, write } = require('../capture.cjs');
const { stats } = require('../phase11/observe.cjs');
const { instrumentWorld } = require('../phase13/paired-cost.cjs');
const { views } = require('./views.cjs');
const out = path.resolve(__dirname,'../../../docs/graphics/phase14');

async function main(){
  const {browser,page,errors,failed} = await launch(process.argv[2], {viewport:{width:1920,height:1080}});
  const scenes = [
    ['hero','player'], ['bhadra-street','authored frontage'],
    ['bopal-court','court structures'], ['mixed-use-return','authored frontage'],
  ];
  const records = [];
  try {
    for(const [site,category] of scenes){
      const view=views.find(s=>s.id===site);
      await position(page,view);
      await page.evaluate(()=>AMD.setTime('noon'));
      await page.waitForFunction(()=>Math.abs(AMD.tod.elev-AMD.TIMES.noon.elev)<.001);
      const familyCounts=await page.evaluate(()=>{
        const counts={};
        AMD.group.ground.parent.traverse(mesh=>{
          const id=mesh.userData.referenceFrontage;
          if(id&&mesh.isMesh) counts[id]=(counts[id]||0)+(mesh.isInstancedMesh?mesh.count:1);
        });
        return counts;
      });
      if(category!=='player'&&!Object.keys(familyCounts).some(x=>x.startsWith('Court')===(category==='court structures'))){
        records.push({site,category,familyCounts,skipped:'No visible family pool allocated'});
        continue;
      }
      await page.evaluate(instrumentWorld,category);
      await page.waitForTimeout(9500);
      const result=await page.evaluate(()=>finishArtCost());
      if(result.disjoint||errors.length||failed.length)throw Error('Invalid GPU timer at '+site);
      function summarize(excluded){
        const rows=result.rows.filter(r=>r.excluded===excluded);
        return Object.fromEntries(['calls','triangles','cpuMs','gpuMs'].map(key=>[key,stats(rows.map(r=>r[key]))]));
      }
      records.push({site,category,browser:browser.version(),familyCounts,...result,full:summarize(false),excluded:summarize(true)});
      console.log(site,category,result.meshes);
    }
  } finally {
    write(path.join(out,'asset-cost.json'),records);
    await browser.close();
  }
}
main().catch(error=>{console.error(error); process.exitCode=1;});
