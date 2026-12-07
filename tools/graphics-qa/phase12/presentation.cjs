// Blink, Chromium compositor and Viz can expose different parts of a single frame.
const path=require('node:path');
const {launch,position,write}=require('../capture.cjs');
const {install,measure}=require('../phase11/observe.cjs');
const sites=require('./views.json');
const dir=(process.env.QA_OUTPUT_DIR || path.resolve(__dirname,'../../../docs/graphics/phase12'));
async function trace(page){
  const session=await page.context().newCDPSession(page),counts={},pipeline={},states={},examples={},processes={},reports=new Map(),ackTimes=[];
  function consume(batch){
    for(const e of batch.value){
      if(e.name==='process_name')processes[e.pid]=e.args.name;
      if(!/PipelineReporter|Graphics\.Pipeline|DroppedFrame|DrawFrame|FramePresented|FrameDisplayed|FrameSequenceTracker|SubmitCompositorFrame|PresentationFeedback|BeginFrame|SwapBuffers|Display::DrawAndSwap/.test(e.name))continue;
      const key=e.name+' ['+e.ph+']';
      counts[key]=(counts[key]||0)+1;
      const args=e.args||{},p=args.chrome_frame_reporter||args.frame_reporter,step=args.chrome_graphics_pipeline?.step;
      if(p?.state && e.name==='PipelineReporter' && (e.ph==='b'||e.ph==='X')){
        states[p.state]=(states[p.state]||0)+1;
        const source=e.pid+'/'+p.layer_tree_host_id+'/'+p.frame_source;
        if(!reports.has(source))reports.set(source,new Map());
        const frames=reports.get(source);
        if(!frames.has(p.frame_sequence))frames.set(p.frame_sequence,new Set());
        frames.get(p.frame_sequence).add(p.state);
      }
      if(step)pipeline[step]=(pipeline[step]||0)+1;
      if(step==='STEP_SWAP_BUFFERS_ACK')ackTimes.push(e.ts);
      if(!examples[key])examples[key]={pid:e.pid,args};
    }
  }
  session.on('Tracing.dataCollected',consume);
  await session.send('Tracing.start',{categories:'cc,viz,benchmark,disabled-by-default-devtools.timeline.frame',transferMode:'ReportEvents'});
  const stationary=await measure(page,4300);
  const done=new Promise(resolve=>session.once('Tracing.tracingComplete',resolve));
  await session.send('Tracing.end');await done;await session.detach();
  const bySource={};
  for(const [source,frames] of reports){
    const tally={}; for(const set of frames.values()){const key=[...set].sort().join(' + ');tally[key]=(tally[key]||0)+1;}
    bySource[source]=tally;
  }
  ackTimes.sort((a,b)=>a-b);
  const swapIntervals=ackTimes.slice(1).map((t,i)=>(t-ackTimes[i])/1000);
  return {counts,pipeline,states,bySource,swapAcks:ackTimes.length,swapAckHz:ackTimes.length>1?1e6*(ackTimes.length-1)/(ackTimes.at(-1)-ackTimes[0]):null,swapIntervalMs:require('../phase11/observe.cjs').stats(swapIntervals),examples,processes,stationary};
}
async function run(){
 const url=process.argv[2],result={},headed=process.argv[3]==='headed',tier=process.argv[4]||'High';
 const output=process.argv[5]||(headed?(tier==='Ultra'?'presentation-headed-ultra':'presentation-headed'):'presentation');
 if(headed)process.env.QA_HEADED='1';
 for(const uncapped of headed?[false]:[false,true]){
  process.env.QA_UNCAPPED=uncapped?'1':'0';
  const {browser,page,errors,failed}=await launch(url,{viewport:{width:1920,height:1080},storageState:{cookies:[],origins:[{origin:new URL(url).origin,localStorage:[{name:'amd-graphics-v1',value:JSON.stringify({name:tier})}]}]}});
  try{
    await page.evaluate(install);await position(page,sites.find(v=>v.id==='old-city'));
    await page.evaluate(()=>AMD.setTime('night'));await page.waitForFunction(()=>AMD.U.uNight.value>.98);
    const data=await trace(page);
    if(!uncapped && !headed){
      const before=await page.evaluate(()=>performance.now());
      // Start the frame sampler before asking the normal streaming system for another district.
      const measuring=measure(page,6500);
      await page.waitForTimeout(200);
      await page.evaluate(s=>AMD.travelTo(s),sites.find(v=>v.id==='bopal'));
      data.coldArrival=await measuring;
      data.fetches=await page.evaluate(t=>performance.getEntriesByType('resource').filter(e=>e.startTime>=t&&e.name.includes('/data/s/')).map(e=>({file:e.name.split('/').pop(),ms:e.duration,bytes:e.encodedBodySize})),before);
    }
    result[uncapped?'uncapped':'capped']={...data,headed,tier,browser:browser.version(),visibility:await page.evaluate(()=>({state:document.visibilityState,dpr:devicePixelRatio,screen:[screen.width,screen.height]})),errors,failed};
    write(path.join(dir,output+'.json'),result);
    if(errors.length||failed.length)throw Error(JSON.stringify({errors,failed}));
  }finally{await browser.close();}
 }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
