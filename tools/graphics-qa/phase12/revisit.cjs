const path=require('node:path');
const {launch,position,write}=require('../capture.cjs');
const {installLedger}=require('../phase11/texture-memory.cjs');
const sites=require('./views.json');
const detailed=process.argv.includes('--owners');
const dest=path.join(process.env.QA_OUTPUT_DIR || path.resolve(__dirname,'../../../docs/graphics/phase12'),detailed?'revisit-owners.json':'revisit-allocations.json');
async function main(){
  const {browser,page,failed,errors}=await launch(process.argv[2],{},installLedger);
  try {
    const rows=[];
    if(detailed)await page.evaluate(()=>{
      const r=AMD.renderer,original=r.renderBufferDirect,live=new Map();
      r.renderBufferDirect=function(camera,scene,geo,mat,obj,group){
        if(geo && !live.has(geo.uuid)){
          const label=(obj.name||obj.parent?.name||'unnamed')+'/'+(mat.name||mat.type)+'/'+Object.keys(geo.attributes).join(',');
          live.set(geo.uuid,label);
          geo.addEventListener('dispose',()=>live.delete(geo.uuid));
        }
        return original.call(this,camera,scene,geo,mat,obj,group);
      };
      window.revisitOwners=()=>{
        const reachable=new Set(); AMD.group.ground.parent.traverse(n=>{if(n.geometry)reachable.add(n.geometry.uuid);});
        const offScene={},onScene={};
        for(const [id,label] of live){const row=reachable.has(id)?onScene:offScene;row[label]=(row[label]||0)+1;}
        return {offScene,onScene,drawnLive:live.size};
      };
    });
    // Keep the last geometry/texture allocation at the same stop comparable.
    for(let cycle=0;cycle<(detailed?15:8);cycle++)for(const id of ['riverfront','sg']){
      await position(page,sites.find(s=>s.id===id));
      await page.waitForTimeout(400);
      const row=await page.evaluate(()=>{
        const r=AMD.renderer,d=AMD.DRESS,scene=AMD.group.ground.parent,skins=new Set(),rooms=[];
        scene.traverse(n=>{if(n.isSkinnedMesh)skins.add(n.geometry.uuid);if(n.name==='Roof service rooms')rooms.push(n.geometry.uuid);});
        return {allocation:textureAudit(),owners:window.revisitOwners?.(),geometries:r.info.memory.geometries,textures:r.info.memory.textures,programs:r.info.programs.length,loadedSkinGeometries:skins.size,roofBatches:rooms.length,detailCells:d.cells.size,nearInstancePools:d.frontage.pools.size,resident:AMD.STR.resident.size};
      });
      rows.push({cycle:cycle+1,id,...row});write(dest,{rows,errors,failed});
    }
    if(errors.length||failed.length)throw Error('Review errors in the allocation ledger');
  } finally {await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
