const path = require('node:path');
const assert = require('node:assert/strict');
const { launch, position, sample, write } = require('../../graphics-qa/capture.cjs');
const { recordCanvas } = require('../../graphics-qa/motion.cjs');
const locations = require('../../graphics-qa/phase13/views.json');
const target = path.resolve(__dirname, '../../../docs/graphics/asset-unblock');
const output = path.join(target, 'captures');
const origin = process.argv[2] || 'http://127.0.0.1:7845';
const hero = locations.find((item) => item.id === 'hero');
const commercial = locations.find((item) => item.id === 'commercial');
const settings = {
  origins: [{ origin, localStorage: [
    { name: 'gta-amd-profile', value: JSON.stringify({ look: 'shirtf', outfit: 'western', wear: 'own', top: -1, bot: -1, skin: -1, hairc: -1 }) },
    { name: 'amd-graphics-v1', value: JSON.stringify({ name: 'High' }) },
  ] }],
};
const references = {};

function describeRig() {
  const player = AMD.WALK.av;
  const parts = [];
  const skeletons = new Set();
  player.obj.traverse((mesh) => {
    if (!mesh.isSkinnedMesh || !mesh.visible) return;
    skeletons.add(mesh.skeleton);
    parts.push({ name: mesh.name, triangles: mesh.geometry.index.count / 3, normal: Boolean(mesh.material.normalMap) });
  });
  const bind = AMD.CHAR.info[player.model];
  const mesh = player.obj.getObjectByName('Ch21_Body');
  const blink = mesh.morphTargetDictionary;
  const lodCount = Array.from(skeletons)[0].bones.length;
  return {
    model: player.model, joints: lodCount, skeletons: skeletons.size,
    parts, triangles: parts.reduce((total, part) => total + part.triangles, 0),
    visibleHeightM: bind.H * bind.S, blink, clips: Object.keys(bind.clips),
  };
}

function controlPose(mode) {
  const walk = AMD.WALK;
  const rig = walk.av.obj;
  const positions = {};
  for (const name of ['Hips','LeftHandMiddle1','RightHandMiddle1','LeftFoot','RightFoot']) {
    const bone = rig.getObjectByName('mixamorig'+name);
    positions[name] = walk.holder.worldToLocal(bone.getWorldPosition(bone.position.clone())).toArray();
  }
  const result = { positions, camera: graphicsQA.camera, mode, ownVehicle: Boolean(walk.rideMesh?.userData.own) };
  const pants = rig.getObjectByName('Ch21_Pants');
  const xyz = pants.geometry.attributes.position;
  const sections = [
    [-.806,.027,.713,.731],[-.77,.108,.697,.757],[-.68,.174,.707,.789],[-.51,.186,.718,.809],
    [-.37,.175,.72,.801],[-.24,.151,.696,.771],[-.16,.11,.663,.733],[-.108,.061,.635,.694],[-.092,.018,.632,.662],
  ];
  const overlap = [];
  const temp = pants.position.clone();
  const lerp = (a,b,t) => a+(b-a)*t;
  for (let i=0;i<xyz.count;i++) {
    if (xyz.getY(i)<.87) continue;
    temp.fromBufferAttribute(xyz,i);
    pants.applyBoneTransform(i,temp);
    pants.localToWorld(temp);
    walk.holder.worldToLocal(temp);
    const {x,y,z}=temp;
    if (mode === 'auto') {
      // Flat interior of the beveled 0.10–0.56 by ±0.252 m cushion.
      if (x >= .145 && x <= .515 && Math.abs(z) <= .207) overlap.push(y-.669);
      continue;
    }
    const n=sections.findIndex((section)=>section[0]>x);
    if(n<1) continue;
    const a=sections[n-1], b=sections[n], t=(x-a[0])/(b[0]-a[0]);
    const halfWidth=lerp(a[1],b[1],t);
    if(Math.abs(z)>=.99*halfWidth) continue;
    const low=lerp(a[2],b[2],t), high=lerp(a[3],b[3],t);
    const surface=(high+low)/2+(high-low)/2*Math.sqrt(1-(z/halfWidth)**2);
    overlap.push(y-surface);
  }
  result.saddle = { vertices:overlap.length, minimumClearanceM:overlap.length ? Math.min(...overlap) : null };
  result.knucklesM = Object.fromEntries(['Left','Right'].map((side)=>{
    const [x,y,z] = positions[side+'HandMiddle1'];
    return [side,Math.hypot(x-.44,y-1.04,Math.max(0,.28-Math.abs(z),Math.abs(z)-.38))];
  }));
  return result;
}

async function reviewSeating() {
  const source = require(path.join(target, 'character-check.json'));
  const { browser, page, errors, failed } = await launch(origin+'/game/?character=female', {
    storageState: settings, viewport: { width:1366,height:768 },
  });
  try {
    assert.equal(await page.evaluate(() => AMD.WALK.av.model), 'studiofemale');
    const rides = {};
    for (const mode of ['scooter','auto']) {
      await position(page, { ...commercial, mode });
      references[mode] = source.phase14.rides[mode].camera;
      await view(page, 'candidate-seat-refit', mode, 1.20, .12, mode === 'scooter' ? 3.2 : 3.7);
      rides[mode] = await page.evaluate(controlPose, mode);
    }
    assert(!errors.length && !failed.length, JSON.stringify({ errors,failed }));
    const passed = Object.values(rides).every(({ saddle }) =>
      saddle.vertices > 0 && saddle.minimumClearanceM >= -.018 && saddle.minimumClearanceM < .027);
    write(path.join(target, 'character-seat-refit.json'), {
      browser:browser.version(), baselineScooter:source.phase14.rides.scooter,
      candidateBefore:source.candidate.rides, rides, passed, errors, failed,
    });
    if (!passed) throw Error('Candidate cushion clearance exceeded the ± tolerances');
  } finally {
    await browser.close();
  }
}

async function view(page, stage, name, yaw, pitch, distance) {
  await page.evaluate(({ yaw, pitch, distance }) => {
    const walk=AMD.WALK;
    if (yaw) walk.yaw += yaw;
    walk.pitch=walk.pitchEff=pitch;
    walk.dist=walk.dcur=distance;
    walk.lookT=performance.now();
  }, { yaw, pitch, distance });
  await page.waitForTimeout(700);
  if (stage !== 'phase14') await page.evaluate((camera) => { graphicsQA.lock = camera; }, references[name]);
  await page.waitForTimeout(200);
  const camera = await page.evaluate(() => graphicsQA.camera);
  if (stage === 'phase14') references[name] = camera;
  else assert.deepEqual(camera, references[name]);
  await page.screenshot({ path: path.join(output, `character-${name}-${stage}.jpg`), type: 'jpeg', quality: 90 });
  return camera;
}

async function run(stage, url) {
  const caseSettings = { storageState:settings, viewport:{ width:1366, height:768 }};
  const { browser, page, errors, failed } = await launch(url, caseSettings);
  try {
    await position(page, hero);
    await page.evaluate(() => AMD.setTime('noon'));
    await page.waitForFunction(() => Math.abs(AMD.tod.elev-AMD.TIMES.noon.elev)<.001);
    const rig = await page.evaluate(describeRig);
    const front = await view(page, stage, 'front', Math.PI, .04, 2.2);
    const profile = await view(page, stage, 'profile', -1.04, .04, 2.2);
    const rear = await view(page, stage, 'rear', -1.67, .15, 2.2);
    const rendering = await sample(page, 3500);
    const rides = {};
    for (const mode of ['scooter','auto']) {
      await position(page, { ...commercial, mode });
      await view(page, stage, mode, 1.20, .12, mode === 'scooter' ? 3.2 : 3.7);
      rides[mode] = await page.evaluate(controlPose, mode);
    }
    let blink, recording;
    if (stage === 'candidate') {
      await position(page, locations.find((v)=>v.id==='navrangpura'));
      blink = await page.evaluate(() => new Promise((resolve) => {
        const eye=AMD.WALK.av.blink;
        const start=performance.now();
        let min=1,max=0,framesClosed=0;
        function poll(t) {
          const weight=eye.mesh.morphTargetInfluences[eye.index];
          min=Math.min(min,weight);
          max=Math.max(max,weight);
          if(weight>.8) framesClosed++;
          if(t-start>=6000) return resolve({min,max,framesClosed,cycles:eye.count});
          requestAnimationFrame(poll);
        }
        requestAnimationFrame(poll);
      }));
      const video = recordCanvas(page, path.join(output,'character-candidate-movement.mp4'), [], 10500);
      await page.waitForFunction(() => window.qaMovie?.recorder.state === 'recording');
      await page.keyboard.down('w');
      await page.waitForTimeout(1750);
      await page.keyboard.down('Shift');
      await page.waitForTimeout(1850);
      await page.keyboard.press('Space');
      await page.waitForTimeout(1400);
      await page.keyboard.up('Shift');
      await page.keyboard.up('w');
      await page.mouse.move(650,350);
      await page.mouse.down({button:'right'});
      await page.mouse.move(960,340,{steps:16});
      await page.mouse.up({button:'right'});
      await page.keyboard.down('w');
      await page.waitForTimeout(2100);
      await page.keyboard.up('w');
      recording = await video;
    }
    if (errors.length || failed.length) throw Error(JSON.stringify({ errors, failed }));
    return { browser:browser.version(), rig, views:{front,profile,rear}, rides, render:rendering, blink, recording, errors, failed };
  } finally {
    await browser.close();
  }
}

async function reviewBoth() {
  const phase14 = await run('phase14', origin+'/baseline/');
  const candidate = await run('candidate', origin+'/game/?character=female');
  const passed = phase14.rig.model === 'ch21' && candidate.rig.model === 'studiofemale'
    && candidate.rig.joints===65 && candidate.rig.skeletons===1 && candidate.blink.min===0
    && candidate.blink.max>.8 && candidate.recording.distanceM>5 && candidate.rides.scooter.saddle.vertices>0
    && candidate.rides.scooter.ownVehicle && candidate.rides.auto.ownVehicle;
  write(path.join(target,'character-check.json'), { phase14, candidate, passed });
  if (!passed) throw Error('Character candidate check did not meet its mechanical criteria');
}
const review = process.argv.includes('--seating-only') ? reviewSeating : reviewBoth;
review().catch((error)=>{ console.error(error);process.exitCode=1; });
