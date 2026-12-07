import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {loadAsset,meshes,mountAsset,assetMetrics,disposeAsset,surfaceVariants} from './assets.js';

const byId=id=>document.getElementById(id);
const viewport=byId('viewport');
const status=byId('preview-status');
const renderer=new THREE.WebGLRenderer({canvas:byId('preview-canvas'),antialias:true});
renderer.setPixelRatio(Math.min(devicePixelRatio,1.75));
renderer.toneMapping=THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure=1.05;
renderer.outputColorSpace=THREE.SRGBColorSpace;
const scene=new THREE.Scene();
const hemisphere=new THREE.HemisphereLight(0xcfe3ff,0xb59a74,1);
const sun=new THREE.DirectionalLight(0xffffff,2.6);
scene.add(hemisphere,sun);
const camera=new THREE.PerspectiveCamera(36,1,.02,150);
const controls=new OrbitControls(camera,renderer.domElement);
controls.enableDamping=true;
camera.position.set(3,2.2,4);
const light={
  morning:[0xdbe5ed,0xffdfa6,.8,1.5,[-2,3,4]],
  noon:[0xd4dfd4,0xffffff,1,2.6,[3,5,3]],
  golden:[0xdaceb9,0xffb065,.7,2,[4,1,3]],
  night:[0x212b37,0x8db2e1,.38,.46,[-4,4,1]],
};
let selected, loaded, mixer, editor, revision=0, previous=performance.now();
let surfaces;
let motionLibrary;
const catalog=await fetch('/studio/preview/catalog.json').then(response=>response.json());
const num=value=>new Intl.NumberFormat().format(Math.round(value));

function options(select,choices) {
  select.replaceChildren(...choices.map(([value,label])=>new Option(label,value)));
}

function renderLibrary() {
  const search=byId('filter').value.toLowerCase().trim();
  byId('library').replaceChildren(...catalog.filter(a=>(a.name+' '+a.category).toLowerCase().includes(search)).map(a=>{
    const button=document.createElement('button');
    button.className='item';button.type='button';
    button.setAttribute('aria-pressed',String(selected?.id===a.id));
    const strong=document.createElement('strong'),category=document.createElement('small');
    strong.textContent=a.name;category.textContent=a.category;
    button.append(strong,category);button.onclick=()=>select(a);
    return button;
  }));
}

function setLight() {
  const period=byId('period').value;
  const [back,color,ambient,key,direction]=light[period];
  scene.background=new THREE.Color(back);
  hemisphere.intensity=ambient;
  sun.color.set(color);
  sun.intensity=key;
  sun.position.fromArray(direction);
  editor?.contentWindow?.assetPreview?.setTime(period);
}

function frameSelection() {
  if(!loaded)return;
  const stageBox=new THREE.Box3();
  for(const m of meshes(loaded.scene)){
    if(m.visible)stageBox.expandByObject(m);
  }
  if(stageBox.isEmpty())stageBox.setFromObject(loaded.scene);
  const center=stageBox.getCenter(new THREE.Vector3());
  const extent=stageBox.getSize(new THREE.Vector3()).length()||2;
  const verticalFov=THREE.MathUtils.degToRad(camera.fov*.5);
  const horizontalFov=Math.atan(Math.tan(verticalFov)*camera.aspect);
  const distance=extent*.57/Math.sin(Math.min(verticalFov,horizontalFov));
  controls.target.copy(center);
  camera.position.copy(center).add(new THREE.Vector3(.85,.53,1).setLength(distance));
  controls.minDistance=extent*.19;
  controls.maxDistance=extent*6;
  controls.update();
}

function updateInspector() {
  const m=assetMetrics(loaded.scene);
  const dl=byId('metrics');
  dl.replaceChildren();
  const stats=[['Triangles',num(m.triangles)],['Vertices',num(m.vertices)],['Meshes',m.meshCount],['Texture estimate',(m.maps.reduce((total,map)=>total+map.bytes,0)/1048576).toFixed(2)+' MiB']];
  for(const [label,value] of stats){
    const entry=document.createElement('div'),k=document.createElement('dt'),v=document.createElement('dd');
    k.textContent=label;v.textContent=value;entry.append(k,v);dl.append(entry);
  }
  byId('textures').hidden=!m.maps.length;
  byId('texture-list').replaceChildren();
  for(const map of m.maps){
    const row=document.createElement('div'),preview=document.createElement('img'),label=document.createElement('span');
    row.className='map-list-entry';
    if(map.texture.image instanceof HTMLImageElement)preview.src=map.texture.image.src;
    else {
      const icon=document.createElement('canvas');icon.width=34;icon.height=34;
      icon.getContext('2d').drawImage(map.texture.image,0,0,34,34);
      preview.src=icon.toDataURL();
    }
    preview.alt='';label.textContent=map.roles.join(', ')+' · '+map.width+'×'+map.height;
    row.append(preview,label);byId('texture-list').append(row);
  }
}

function applySurface() {
  const surface=byId('surface').value;
  surfaces?.apply(surface);
  editor?.contentWindow?.assetPreview?.setSurface(surface);
}

function updateLOD(){
  if (!loaded) return;
  surfaces.apply('original');
  mountAsset(loaded.scene,selected,byId('part').value,byId('lod').value);
  updateInspector();
  applySurface();
}

async function refresh(){
  const id=++revision;
  const item=selected, variant=item.variants[Number(byId('variant').value)];
  status.textContent='Loading '+item.name+'…';
  if(loaded){
    surfaces.dispose();
    mixer?.stopAllAction();
    scene.remove(loaded.scene);
    disposeAsset(loaded.scene);
    loaded=null;
    mixer=null;
  }
  let object;
  try {
    object=await loadAsset(variant,item.material);
    if(id!==revision){disposeAsset(object.scene);return;}
    if(item.rig){
      motionLibrary??=fetch('/game/models/people/mixamo_anims.json').then(r=>r.json());
      const motions=await motionLibrary;
      if(id!==revision){disposeAsset(object.scene);return;}
      object.animations=Object.entries(motions[item.rig]||{}).filter(([key])=>!key.startsWith('_')).map(([,clip])=>THREE.AnimationClip.parse(clip));
    }
    loaded=object;
    surfaces=surfaceVariants(loaded.scene);
    scene.add(loaded.scene);
    const parts=item.split&&!item.whole?meshes(loaded.scene).filter(m=>!m.name.endsWith(item.split)).map(m=>m.name):[];
    options(byId('part'),parts.map(name=>[name,name]));
    byId('part-row').hidden=!parts.length;
    byId('lod-row').hidden=!item.split;
    options(byId('lod'),[['near','Near'],['medium','Medium']]);
    options(byId('animation'),[['','Bind pose'],...loaded.animations.map(x=>[x.name,x.name])]);
    byId('animation-row').hidden=!loaded.animations.length;
    mixer=loaded.animations.length?new THREE.AnimationMixer(loaded.scene):null;
    updateLOD();
    frameSelection();
    status.textContent='Drag to orbit · Scroll to zoom';
    if(editor)await showLive();
  }catch(error){
    if(id===revision)status.textContent='Could not load '+item.name+'. '+error.message;
    console.error(error);
  }
}

function select(asset){
  selected=asset;
  options(byId('variant'),asset.variants.map((v,i)=>[i,v.name]));
  byId('asset-name').textContent=asset.name;
  byId('asset-description').textContent=asset.description;
  byId('rights').textContent=asset.author+' · '+asset.license;
  byId('source').href=asset.url;
  renderLibrary();
  refresh();
}

async function showLive(){
  if(!editor||!selected||!editor.contentWindow.assetPreview)return;
  const api=editor.contentWindow.assetPreview;
  api.setTime(byId('period').value);
  await api.show({
    entry:selected,variant:selected.variants[Number(byId('variant').value)],
    part:byId('part').value,lod:byId('lod').value,
  });
  api.setSurface(byId('surface').value);
  status.textContent='Live game rendering · Click the preview to use game controls';
}

byId('live').onclick=()=>{
  const flag=!editor;
  byId('live').setAttribute('aria-pressed',String(flag));
  byId('live').textContent=flag?'Return to model viewer':'Preview in Ahmedabad';
  renderer.domElement.hidden=flag;
  if(!flag){
    editor.remove();editor=null;status.textContent='Drag to orbit · Scroll to zoom';return;
  }
  editor=document.createElement('iframe');
  editor.className='live-frame';editor.title='Asset in the live Ahmedabad game';
  editor.src='/game/?assetpreview';
  viewport.append(editor);
  status.textContent='Loading the game renderer…';
  const target=editor,started=performance.now();
  function whenReady(){
    if(editor!==target)return;
    if(target.contentWindow?.assetPreview && target.contentWindow?.AMD?.WALK?.on)
      showLive().catch(error=>{status.textContent='Game preview failed: '+error.message;});
    else if(performance.now()-started<65000)setTimeout(whenReady,250);
    else status.textContent='Game preview did not finish loading.';
  }
  whenReady();
};

byId('animation').onchange=()=>{
  mixer?.stopAllAction();
  const clip=loaded?.animations.find(a=>a.name===byId('animation').value);
  if(clip)mixer.clipAction(clip).play();
};
byId('reset').onclick=()=>editor?.contentWindow?.assetPreview?.reset()||frameSelection();
byId('filter').oninput=renderLibrary;
byId('variant').onchange=refresh;
for(const id of ['part','lod'])byId(id).onchange=()=>{
  updateLOD();if(id==='part')frameSelection();
  if(editor)showLive().catch(e=>{status.textContent=e.message;});
};
byId('surface').onchange=applySurface;
byId('period').onchange=setLight;
new ResizeObserver(()=>{
  const {clientWidth:w,clientHeight:h}=viewport;
  if(!w||!h)return;
  renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();
}).observe(viewport);
function render(now){
  const delta=Math.min((now-previous)*.001,.05);previous=now;
  if(!editor){controls.update();mixer?.update(delta);renderer.render(scene,camera);}
  requestAnimationFrame(render);
}
setLight();
select(catalog[0]);
requestAnimationFrame(render);
