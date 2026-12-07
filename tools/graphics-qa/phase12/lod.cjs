// Follow one real scooter route. Read the submitted instance transforms to identify
// authored bays that actually change representation in the moving player's view.
const path = require('node:path');
const {launch, position, write} = require('../capture.cjs');
const sites = require('./views.json');
const dest = path.resolve(__dirname, '../../../docs/graphics/phase12');
async function main() {
  const {browser, page, errors, failed} = await launch(process.argv[2]);
  try {
    const site = {...sites.find(v => v.id === 'ghatlodiya'), mode:'scooter'};
    await position(page, site);
    await page.waitForFunction(() => AMD.DRESS.frontage?.cells.size>0);
    await page.evaluate(async () => {
      const THREE = await import('three');
      const kit=AMD.DRESS.frontage, p=AMD.WALK.P;
      const inverses=new Map([...kit.pools].map(([key,pool])=>[key,pool.decode.clone().invert()]));
      const states=new Map(), events=[],samples=[], bank={}, roofMeshes=[];
      AMD.group.ground.parent.traverse(node=>{
        if(node.name.startsWith('Lower promenade ')){
          const v=bank[node.name] ||= {groups:0,instances:0};
          v.groups++;v.instances+=node.count;
        }
        if(node.name==='Roof service rooms')roofMeshes.push(node.geometry.index.count/3);
      });
      const matrix=new THREE.Matrix4(), point=new THREE.Vector3(),camera=new THREE.PerspectiveCamera();
      const key=(x,y,z)=>[x,y,z].map(n=>Math.round(n*20)).join(',');
      let conflicts=0;
      function sample() {
        const pose=graphicsQA.camera;
        camera.position.fromArray(pose.position);camera.quaternion.fromArray(pose.quaternion);
        camera.fov=pose.fov;camera.aspect=1366/768;camera.updateProjectionMatrix();camera.updateMatrixWorld();
        const seen=new Set();let detailed=0,proxy=0;
        for (const [name,pool] of kit.pools) {
          const isProxy=name.endsWith('Proxy');
          if(!isProxy && (name==='Condenser'||name==='WalkPavers'||name==='TreePit'))continue;
          for(let i=0;i<pool.mesh.count;i++){
            pool.mesh.getMatrixAt(i,matrix);matrix.multiply(inverses.get(name));
            const e=matrix.elements, x=e[12],y=e[13],z=e[14];if(y<2.9)continue;
            const id=key(x,y,z);if(seen.has(id)){conflicts++;continue;}
            seen.add(id);if(isProxy)proxy++;else detailed++;
            const old=states.get(id);
            if(old && old.isProxy!==isProxy){
              point.set(x,y,z).project(camera);
              events.push({from:old.name,to:name,distanceM:Math.hypot(x-p.x,z-p.z),
                depthM:Math.hypot(e[8],e[10]),inFrame:Math.abs(point.x)<=1&&Math.abs(point.y)<=1&&point.z>0&&point.z<=1});
            }
            states.set(id,{name,isProxy});
          }
        }
        samples.push({x:p.x,z:p.z,detailed,proxy});
      }
      sample();
      const timer=setInterval(sample,225);
      window.endLodTest=()=>{clearInterval(timer);sample();return {samples,events,conflicts,bank,roofMeshes};};
    });
    await page.keyboard.down('w');
    await page.waitForTimeout(18500);
    await page.keyboard.up('w');
    const result=await page.evaluate(()=>endLodTest());
    const a=result.samples[0],b=result.samples.at(-1);
    const distance=Math.hypot(a.x-b.x,a.z-b.z);
    write(path.join(dest,'lod-traversal.json'),{site:site.id,mode:'scooter',tier:'High',distance,errors,failed,...result});
    if(errors.length||failed.length||distance<15||!result.events.length)throw Error('Check the LOD traversal results');
    console.log('Scooter displacement',distance,'m; observed representation changes',result.events.length);
  } finally {await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
