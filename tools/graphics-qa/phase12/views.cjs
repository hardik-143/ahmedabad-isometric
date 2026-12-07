const path=require('node:path'),fs=require('node:fs');
const {launch,position,write}=require('../capture.cjs');
const sites=require(process.env.QA_VIEW_FILE || './views.json');
const evidence=process.env.QA_VIEW_OUTPUT || path.resolve(__dirname,'../../../docs/graphics/phase12');
fs.mkdirSync(path.join(evidence,'captures'),{recursive:true});
const legacy=require('../../../docs/graphics/measurements-before.json').views;
async function main(){
 const [build,url,tier='High']=process.argv.slice(2);
 const frozen=build==='original'?{}:JSON.parse(fs.readFileSync(path.join(evidence,'original-High.json'))).views;
 const {browser,page,errors,failed}=await launch(url,{storageState:{cookies:[],origins:[{origin:new URL(url).origin,localStorage:[{name:'amd-graphics-v1',value:JSON.stringify({name:tier})}]}]}});
 try{
   await page.evaluate(()=>AMD.setTime('noon'));
   const file=path.join(evidence,build+'-'+tier+'.json'),subset=process.env.QA_SITES?.split(',');
   const result={build,tier,views:subset&&fs.existsSync(file)?JSON.parse(fs.readFileSync(file)).views:{},browser:browser.version(),errors,failed};
   for(const s of sites){
     if(subset&&!subset.includes(s.id))continue;
     await position(page,s);
     if(s.deck)await page.evaluate(()=>{const p=AMD.WALK.P;AMD.colBuild?.(p.x,p.z);p.y=AMD.groundAt(p.x,p.z,100);});
     if(s.orbit)await page.evaluate(s=>{const w=AMD.WALK;w.yaw+=s.orbit;w.lookT=performance.now();w.dist=w.dcur=s.distance;},s);
     const pose=legacy[s.id]?.camera||frozen[s.id]?.camera;
     if(pose)await page.evaluate(p=>{graphicsQA.lock=p;},pose);
     await page.waitForTimeout(s.orbit||!pose?750:350);
     const row=await page.evaluate(()=>{
       const w=AMD.WALK,p=w.P,r=AMD.renderer,g=r.getContext(),pool=AMD.DRESS?.frontage?.pools;
       function buildGroundAccess(){return [...(AMD.DRESS?.cells?.values()||[])].reduce((counts,c)=>[counts[0]+(c.m.approaches||0),counts[1]+(c.m.verges||0)],[0,0]);}
       return {camera:graphicsQA.camera,player:[p.x,p.y,p.z],outfit:w.av?.waistcoat?.visible,heading:p.th,mode:w.mode,buffer:[g.drawingBufferWidth,g.drawingBufferHeight],groundAccess:buildGroundAccess(),features:AMD.graphics||null,tod:AMD.tod?.elev,queue:AMD.queue,instances:pool?Object.fromEntries([...pool].map(([k,i])=>[k,i.mesh.count])):null};
     });
     if(!row.camera||row.buffer[0]!==1366||row.buffer[1]!==768)throw Error('Unexpected camera or buffer '+s.id);
     await page.screenshot({path:path.join(evidence,'captures',s.id+'-'+build+'-'+tier+'.jpg'),type:'jpeg',quality:83});
     result.views[s.id]=row;write(path.join(evidence,build+'-'+tier+'.json'),result);
     console.log(s.id,row.player);
   }
   if(errors.length||failed.length)throw Error(JSON.stringify({errors,failed}));
 }finally{await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1});
