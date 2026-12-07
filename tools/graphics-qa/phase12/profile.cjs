// Query one scope per sampled frame. Nested TIME_ELAPSED queries are invalid.
const fs=require('node:fs'), path=require('node:path');
const {launch,position,write}=require('../capture.cjs');
const {stats}=require('../phase11/observe.cjs');
const locations=require('../views.json');
const root=(process.env.QA_OUTPUT_DIR || path.resolve(__dirname,'../../../docs/graphics/phase12'));
function observer() {
  const q=window.cityProfile={active:false,rows:[],queries:[],disjoint:0};
  const raf=requestAnimationFrame.bind(window);
  let gl,ext,renderer,seq=0,previous=0,pending=[],frame;
  const ops={};
  for(const name of ['compileShader','linkProgram','texImage2D','texSubImage2D','compressedTexSubImage2D','bufferData','bufferSubData']) {
    const proto=WebGL2RenderingContext.prototype, orig=proto[name];
    proto[name]=function(...args) {
      if(!q.active||!frame) return orig.apply(this,args);
      const t=performance.now();try{return orig.apply(this,args);}finally {
        const x=ops[name] ||= {calls:0,maxMs:0,totalMs:0}; const ms=performance.now()-t;
        x.calls++;x.maxMs=Math.max(ms,x.maxMs);x.totalMs+=ms;
      }
    };
  }
  q.ops=ops;
  function stop() { if(frame?.query) {gl.endQuery(ext.TIME_ELAPSED_EXT);pending.push([frame.scope,frame.query]);frame.query=null;} }
  function begin() {if(!ext||frame.disjoint)return; frame.query=gl.createQuery();gl.beginQuery(ext.TIME_ELAPSED_EXT,frame.query);}
  window.requestAnimationFrame=function(cb) {
    if(cb.name!=='frame')return raf(cb);
    return raf(now=>{
      if(!q.active){previous=0;return cb(now);}
      if(!renderer) {
        renderer=AMD.renderer; gl=renderer.getContext();ext=gl.getExtension('EXT_disjoint_timer_query_webgl2');q.extension=!!ext;
        const draw=renderer.render;
        renderer.render=function(scene,cam){
          if(!frame)return draw.call(this,scene,cam);
          const world=cam.isPerspectiveCamera, f=frame;
          if ((f.scope==='world'&&world)||(f.scope==='post'&&!world&&!f.post))begin();
          if(!world) f.post++;
          const t=performance.now();
          try{return draw.call(this,scene,cam);}finally{
            f.renderMs+=performance.now()-t;f.passes++;if(f.scope==='world'&&world)stop();
          }
        };
      }
      const disjoint=ext&&gl.getParameter(ext.GPU_DISJOINT_EXT);
      if(disjoint){q.disjoint++;for(const [,query] of pending)gl.deleteQuery(query);pending=[];}
      while(pending.length&&gl.getQueryParameter(pending[0][1],gl.QUERY_RESULT_AVAILABLE)){
        const [scope,id]=pending.shift();q.queries.push([scope,gl.getQueryParameter(id,gl.QUERY_RESULT)/1e6]);gl.deleteQuery(id);
      }
      frame={scope:['full','world','post'][Math.floor(seq/4)%3],passes:0,post:0,renderMs:0,disjoint};
      if(seq++%4)frame.scope='';
      if(frame.scope==='full')begin();
      const t=performance.now();const reset=renderer.info.autoReset;
      renderer.info.autoReset=false;renderer.info.reset();
      try{cb(now);}finally{
        stop();const cpu=performance.now()-t;
        if(previous)q.rows.push([now-previous,cpu-frame.renderMs,frame.renderMs,frame.passes,renderer.info.render.calls,renderer.info.render.triangles]);
        renderer.info.autoReset=reset;previous=now;frame=null;
      }
    });
  };
  q.end=()=>{q.active=false;for(const [,id] of pending)gl.deleteQuery(id);pending=[];};
}
async function test(label,url,tier,size,feature,time='night',site='old-city',movement='',exclude='') {
  const level=tier==='Ultra'?3:2;
  const settings=feature==='default'?{name:tier}:{name:'Custom',values:{resolution:level,texture:level,buildings:level,view:level,water:level,vegetation:level,reflections:feature==='sky-only'?1:level,shadowDistance:level,shadows:feature==='no-shadows'?0:level,aa:1,ao:feature==='no-contact'?0:1,post:feature==='with-bloom'?1:feature==='no-post'?0:+(tier==='Ultra'||label==='phase11'),fixtures:feature==='no-local'?0:level-1,adaptive:1}};
  const {browser,page,errors,failed}=await launch(url,{viewport:{width:size[0],height:size[1]},storageState:{cookies:[],origins:[{origin:new URL(url).origin,localStorage:[{name:'amd-graphics-v1',value:JSON.stringify(settings)}]}]}},observer);
  try {
    let v=typeof site==='object'?site:locations.find(v=>v.id===site)||require('./views.json').find(v=>v.id===site);
    site=v.id;
    if(movement==='auto'||movement==='scooter')v={...v,mode:movement};
    await position(page,v);await page.evaluate(t=>AMD.setTime(t),time);
    await page.waitForFunction(t=>Math.abs(AMD.tod.elev-AMD.TIMES[t].elev)<.001,time);
    if(v.orbit)await page.evaluate(({orbit,distance})=>{const w=AMD.WALK;w.yaw+=orbit;w.lookT=performance.now();w.dist=w.dcur=distance;},v);
    if(!movement && site==='old-city')await page.evaluate(c=>{graphicsQA.lock=c;},require('../../../docs/graphics/measurements-before.json').views[site].camera);
    if(movement==='run')await page.keyboard.down('Shift');if(movement)await page.keyboard.down('w');
    await page.waitForTimeout(500);
    const excluded=exclude ? await page.evaluate(type=>{
      const objects=new Set();
      const add=n=>{if(n?.isMesh){n.layers.disableAll();objects.add(n);}};
      if(type==='player')AMD.WALK.av.obj.traverse(add);
      if(type==='near trees')AMD.group.ground.parent.traverse(n=>{
        if(n.isInstancedMesh && /^Near (neem|banyan|peepal|gulmohar|palm|ashoka) /.test(n.name))add(n);
      });
      if(type==='street detailing'){
        for(const cell of AMD.DRESS.cells.values())cell.m.forEach(add);
        for(const p of AMD.DRESS.frontage.pools.values())add(p.mesh);
      }
      if(!objects.size)throw Error('Empty feature test: '+type);
      return objects.size;
    },exclude) : 0;
    await page.evaluate(()=>{cityProfile.active=true;});await page.waitForTimeout(6500);
    const r=await page.evaluate(()=>{
      const p=cityProfile;p.end();const r=AMD.renderer,g=r.getContext();let lights=0,shadowLights=0,transparent=0;
      AMD.group.ground.parent.traverseVisible(n=>{if(n.isLight&&n.intensity>0){lights++;shadowLights+=n.castShadow?1:0;}if(n.isMesh&&n.material?.transparent)transparent++;});
      return {rows:p.rows,queries:p.queries,disjoint:p.disjoint,extension:p.extension,uploads:p.ops,lights,shadowLights,transparent,features:AMD.graphics,buffer:[g.drawingBufferWidth,g.drawingBufferHeight],heapMiB:performance.memory.usedJSHeapSize/1048576,programs:r.info.programs.length,textures:r.info.memory.textures,geometries:r.info.memory.geometries,player:[AMD.WALK.P.x,AMD.WALK.P.z],mode:AMD.WALK.mode};
    });
    if(movement)await page.keyboard.up('w');if(movement==='run')await page.keyboard.up('Shift');
    if(errors.length||failed.length||!r.rows.length)throw Error(JSON.stringify({errors,failed}));
    const {rows,queries,...data}=r;const intervals=rows.map(row=>row[0]),worst=[...intervals].sort((a,b)=>b-a).slice(0,Math.ceil(rows.length*.01));
    const rate=a=>1000*a.length/a.reduce((s,t)=>s+t,0);
    return {tier,size,feature,time,site,movement,exclude,excluded,browser:browser.version(),...data,rafFPS:rate(intervals),onePercentLow:rate(worst),frame:stats(intervals),cpuOutsideRender:stats(rows.map(r=>r[1])),cpuSubmit:stats(rows.map(r=>r[2])),passes:stats(rows.map(r=>r[3])),draws:stats(rows.map(r=>r[4])),triangles:stats(rows.map(r=>r[5])),gpu:Object.fromEntries(['full','world','post'].map(k=>[k,stats(queries.filter(a=>a[0]===k).map(a=>a[1]))]))};
  }finally{await browser.close();}
}
async function main(){
 const [label,url,mode='stress']=process.argv.slice(2);
 const cases=mode==='stress'?(label==='phase11'?['default','no-post','no-shadows','sky-only','no-contact']:['default','with-bloom','no-shadows','sky-only','no-contact','no-local']).map(f=>['High',[1920,1080],f]):mode==='matrix'?['High','Ultra'].flatMap(t=>[[1366,768],[1920,1080],[2560,1440]].map(s=>[t,s,'default'])):[
 ['High',[1920,1080],'default','night','old-city','walk'],['High',[1920,1080],'default','morning','naranpura','run'],['High',[1920,1080],'default','golden','satellite','scooter'],['High',[1920,1080],'default','noon','bopal','auto']];
 const result=[]; for(const c of cases){const r=await test(label,url,...c);result.push(r);write(path.join(root,label+'-'+mode+'.json'),result);console.log(c,r.gpu.full.p95,r.gpu.world.p95,r.gpu.post.p95);}
}
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1;});

module.exports={observer,test};
