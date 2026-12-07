const path=require('node:path');
const {observer}=require('./profile.cjs');
const {launch,position,write}=require('../capture.cjs');
const {stats}=require('../phase11/observe.cjs');
const sites=require('./views.json'),dir=(process.env.QA_OUTPUT_DIR || path.resolve(__dirname,'../../../docs/graphics/phase12'));
async function run(){
  const {browser,page,errors,failed}=await launch(process.argv[2],{viewport:{width:1920,height:1080}},observer);
  try{
    await position(page,sites.find(v=>v.id==='riverfront'));
    const before=await page.evaluate(()=>{cityProfile.active=true;return performance.now();});
    await page.evaluate(s=>AMD.travelTo(s),sites.find(v=>v.id==='kalupur'));
    await page.waitForTimeout(400);await page.waitForFunction(()=>AMD.queue===0&&!AMD.STR.pend.length&&!AMD.STR.busy);
    const ready=await page.evaluate(()=>performance.now());
    await page.waitForTimeout(2500);
    const data=await page.evaluate(s=>{
      const q=cityProfile;q.end();const w=AMD.WALK.av,shirt=w.obj.getObjectByName('Ch12_Shirt'),iris=w.obj.getObjectByName('Ch12_Eyes') || w.obj.getObjectByName('Ch12_Irises');
      const stash=AMD.DRESS.frontage,fr=Object.fromEntries([...stash.pools].map(([name,p])=>[name,{visible:p.mesh.count,capacity:p.limit}]));
      return {rows:q.rows,ops:q.ops,disjoint:q.disjoint,resources:performance.getEntriesByType('resource').filter(e=>e.startTime>=s&&e.name.includes('/data/s/')).map(e=>({file:e.name.split('/').at(-1),ms:e.duration,bytes:e.encodedBodySize})),rig:{defaultWaistcoat:w.waistcoat?.visible,irisesVisible:iris?.visible,bones:shirt.skeleton.bones.length,sameSkeleton:shirt.skeleton===w.waistcoat.skeleton&&iris.skeleton===shirt.skeleton},frontages:fr};
    },before);
    const {rows,...rest}=data;
    write(path.join(dir,'cold-arrival.json'),{browser:browser.version(),from:'riverfront',to:'kalupur',observedQueueClearMs:ready-before,...rest,callbackIntervals:stats(rows.map(r=>r[0])),cpuUpdate:stats(rows.map(r=>r[1])),cpuSubmit:stats(rows.map(r=>r[2])),errors,failed});
    if(errors.length||failed.length||!data.rig.sameSkeleton||!data.rig.defaultWaistcoat)throw Error(JSON.stringify({errors,failed,rig:data.rig}));
  } finally{await browser.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
