// Isolated desktop timing samples and matched local art cost.
const path = require('node:path');
const assert = require('node:assert/strict');
const { launch, position, write, install, measure } = require('../phase11/observe.cjs');
const { test } = require('../phase12/profile.cjs');
const { views } = require('../phase14/views.cjs');
const qa = path.resolve(__dirname,'../../../docs/graphics/asset-unblock');
const [production='http://127.0.0.1:7820/',studio='http://127.0.0.1:7845'] = process.argv.slice(2);
const res={width:1920,height:1080};
const geographic = [res.width,res.height];
const options=profile=>({
  viewport:res,
  storageState:{cookies:[],origins:[{origin:studio,localStorage:[
    {name:'amd-graphics-v1',value:JSON.stringify({name:'High'})},
    ...(profile?[{name:'gta-amd-profile',value:JSON.stringify(profile)}]:[]),
  ]}]},
});

async function streets(){
  const { browser, page, errors, failed }=await launch(studio+'/game/?street',options());
  try {
    await page.waitForFunction(()=>window.assetStreet);
    await page.evaluate(install);
    const rows=[];
    for(const id of ['kalupur-lane','bopal-court']){
      await page.evaluate(async id=>{
        const request=await fetch('/assets/street-compositions/'+id+'.json');
        await assetStreet.load(await request.json());
        AMD.setTime('noon');
      },id);
      await page.waitForFunction(()=>Math.abs(AMD.tod.elev-AMD.TIMES.noon.elev)<.001);
      await page.waitForTimeout(500);
      for(const baseline of [true,false]){
        await page.evaluate(showBaseline=>assetStreet.baseline(showBaseline),baseline);
        await page.waitForTimeout(500);
        rows.push({id,baseline,...await measure(page,4300)});
      }
    }
    assert(!errors.length&&!failed.length,JSON.stringify({errors,failed}));
    return rows;
  } finally { await browser.close(); }
}

async function character(stage){
  const address=studio+(stage==='baseline'?'/baseline/':'/game/?character=female');
  const profile={look:'shirtf',outfit:'western',wear:'own',top:-1,bot:-1,skin:-1,hairc:-1};
  const { browser, page, errors, failed }=await launch(address,options(profile));
  try {
    await page.evaluate(install);
    await position(page,views.find(v=>v.id==='hero'));
    await page.evaluate(()=>AMD.setTime('noon'));
    await page.waitForFunction(()=>Math.abs(AMD.tod.elev-AMD.TIMES.noon.elev)<.001);
    const avatar=await page.evaluate(()=>AMD.WALK.av.model);
    assert.equal(avatar,stage==='baseline'?'ch21':'studiofemale');
    const row={stage,avatar,...await measure(page,5200)};
    assert(!errors.length&&!failed.length,JSON.stringify({errors,failed}));
    return row;
  } finally { await browser.close(); }
}

async function main(){
  const date=new Date().toISOString();
  const result={date,production:[],streets:[],character:[]};
  const file=path.join(qa,'benchmark.json');
  for(const [tier,site,time] of [['High','old-city','night'],['Ultra','old-city','night'],['High','kalupur-lane','noon'],['High','old-city','night']]){
    const view=views.find(v=>v.id===site);
    const row=await test('asset-unblock',production,tier,geographic,'default',time,view);
    assert(row.extension && row.gpu.full.count && !row.disjoint);
    assert.deepEqual(row.buffer,geographic);
    result.production.push(row);
    write(file,result);
    console.log(tier,site,row.gpu.full.p95);
  }
  result.streets=await streets();
  write(file,result);
  for(const stage of ['baseline','candidate']){
    result.character.push(await character(stage));
    write(file,result);
  }
  for(const row of [...result.streets,...result.character]){
    assert(row.gpu.count>0 && row.streamFailures===0);
    assert.deepEqual(row.buffer,geographic);
  }
  console.log('Completed matched street and character GPU timing.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
