// Compare retained memory in two real, fresh Chrome game tabs at matched arrivals.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { launch, position, write } = require('../capture.cjs');
const { installLedger } = require('../phase11/texture-memory.cjs');
const { views } = require('./views.cjs');
const out = process.env.QA_MEMORY_OUTPUT || path.resolve(__dirname, '../../../docs/graphics/phase14/matched-memory.json');

function groupHeap(text) {
  const {nodes,edges,strings,snapshot}=JSON.parse(text);
  const fields=snapshot.meta.node_fields;
  const kinds=snapshot.meta.node_types[0];
  const slots=fields.length, type=fields.indexOf('type'), size=fields.indexOf('self_size'), name=fields.indexOf('name');
  const groups=new Map();
  const large=[];
  for(let i=0;i<nodes.length;i+=slots){
    const kind=kinds[nodes[i+type]], title=strings[nodes[i+name]];
    const id=kind+' / '+(kind==='string'||kind==='code'?kind:title);
    const group=groups.get(id)||{class:id,bytes:0,objects:0};
    group.bytes+=nodes[i+size];
    group.objects++;
    groups.set(id,group);
    if(kind==='array' && nodes[i+size]>1048576)large.push({index:i,bytes:nodes[i+size],class:id,parents:[]});
  }
  large.sort((a,b)=>b.bytes-a.bytes);
  const top=large.slice(0,15);
  const interests=new Map(top.map(r=>[r.index,r]));
  const ef=snapshot.meta.edge_fields, eType=ef.indexOf('type'), eName=ef.indexOf('name_or_index'), target=ef.indexOf('to_node');
  const count=fields.indexOf('edge_count'), edgeKinds=snapshot.meta.edge_types[eType];
  for(let i=0,j=0;i<nodes.length;i+=slots){
    const end=j+nodes[i+count]*ef.length;
    for(;j<end;j+=ef.length){
      const hit=interests.get(edges[j+target]);
      if(!hit||hit.parents.length>=12)continue;
      const kind=edgeKinds[edges[j+eType]];
      const rawName=edges[j+eName];
      const field=kind==='element'||kind==='hidden'?rawName:strings[rawName];
      hit.parents.push({index:i, class:strings[nodes[i+name]],kind,field,owners:[]});
    }
  }
  const parentGroups=new Map();
  for(const item of top)for(const parent of item.parents){
    if(!parentGroups.has(parent.index))parentGroups.set(parent.index,[]);
    parentGroups.get(parent.index).push(parent);
  }
  for(let i=0,j=0;i<nodes.length;i+=slots){
    const end=j+nodes[i+count]*ef.length;
    for(;j<end;j+=ef.length){
      const group=parentGroups.get(edges[j+target]);
      if(!group)continue;
      const kind=edgeKinds[edges[j+eType]];
      const rawName=edges[j+eName];
      const field=kind==='element'||kind==='hidden'?rawName:strings[rawName];
      for(const entry of group)if(entry.owners.length<8)entry.owners.push({class:strings[nodes[i+name]],kind,field});
    }
  }
  return {groups:Array.from(groups.values()).sort((a,b)=>b.bytes-a.bytes).slice(0,25),largestArrays:top};
}

async function exercise(stage,url){
  const {browser,page,failed,errors}=await launch(url,{},installLedger);
  const session=await page.context().newCDPSession(page);
  const rows=[];
  try{
    for(const id of ['water','bopal-court','bhadra-street','old-city','bopal-court','water']){
      await position(page,views.find(view=>view.id===id));
      await page.waitForTimeout(1800);
      await session.send('HeapProfiler.collectGarbage');
      const usage=await session.send('Runtime.getHeapUsage');
      const assets=await page.evaluate(()=>({
        ...textureAudit(),
        dressCells:AMD.DRESS.cells.size,
        pools:AMD.DRESS.frontage?.pools.size,
        people:AMD.PEDPOOL.list.length,
        models:Object.keys(AMD.CHAR.info).length,
        audio:AMD.SND.ctx?.state||'absent',
      }));
      rows.push({id,usage,assets});
    }
    const large = await session.send('Runtime.getHeapUsage');
    const retained=await captureOwnership(session);
    if(errors.length||failed.length)throw Error(JSON.stringify({errors,failed}));
    return {stage,browser:browser.version(),rows,usageBeforeSnapshot:large,retained};
  }finally{await browser.close();}
}

async function captureOwnership(session){
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'amd14-heap-'));
  const snap=path.join(temp,'profile.heapsnapshot');
  try{
    const fd=fs.openSync(snap,'w');
    const append=({chunk})=>fs.writeSync(fd,chunk);
    session.on('HeapProfiler.addHeapSnapshotChunk',append);
    try{
      await session.send('HeapProfiler.takeHeapSnapshot');
    }finally{
      session.off('HeapProfiler.addHeapSnapshotChunk',append);
      fs.closeSync(fd);
    }
    return groupHeap(fs.readFileSync(snap,'utf8'));
  }finally{fs.rmSync(temp,{recursive:true,force:true});}
}

module.exports={captureOwnership};
if(require.main===module)(async()=>{
  const [baseline,release,previous='phase13',current='phase14']=process.argv.slice(2);
  if(!baseline||!release)throw Error('Pass both served build URLs');
  const result=[];
  for(const [stage,url] of [[previous,baseline],[current,release]]){
    const row=await exercise(stage,url);
    result.push(row);
    write(out,result);
    console.log(stage,row.rows.map(r=>(r.usage.usedSize/1048576).toFixed(1)).join(' / '));
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
