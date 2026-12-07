import { catalogue, provenance, readPlan } from './layout.mjs';

const get=id=>document.getElementById(id);
const frame=get('game'), site=get('site'), status=get('status'), stage=get('stage');
const fields=['x','y','z','yaw','width','depth','provenance','notes'];
const numerical=new Set(fields.slice(0,6));
let api, plan, active='', building='', buildings=[], busy=false;

function report(line,error=false){
  status.textContent=line;
  status.dataset.error=String(error);
}
function stageText(line='') { stage.hidden=!line; stage.textContent=line; }
function option(container,value,label) { container.add(new Option(label,value)); }
function initCatalogue() {
  const groups=new Map();
  for(const [id,spec] of Object.entries(catalogue)) {
    if(!groups.has(spec.family)){
      const category=document.createElement('optgroup');
      category.label=spec.family;
      get('asset').append(category);
      groups.set(spec.family,category);
    }
    groups.get(spec.family).append(new Option(spec.label,id));
  }
  for(const type of provenance)option(get('provenance'),type,type);
}
function format(v) {return Number(v.toFixed(2));}
function stateFor(id) {return plan.items.find(p=>p.id===id);}
function baseBuilding() {return buildings.find(b=>b.id===building);}
function setBuildings(state) {
  buildings=state.survey;
  const control=get('building');
  control.replaceChildren();
  option(control,'','Select a surveyed building');
  for(const b of buildings)option(control,b.id,`${b.storeys} ${b.storeys===1?'storey':'storeys'} · ${Math.round(b.distance)} m · ${b.id.slice(4,9)}`);
  if(buildings.some(b=>b.id===building))control.value=building;
  syncEdges();
}
function syncEdges(choice) {
  const b=baseBuilding(),edge=get('edge'),prev=edge.value;
  edge.replaceChildren();
  edge.disabled=!b;
  const shared=b&&b.ring;
  if(shared)for(let i=0;i<shared.length;i++){
    const p=shared[i],q=shared[(i+1)%shared.length];
    option(edge,String(i),`Edge ${i+1} · ${format(Math.hypot(p[0]-q[0],p[1]-q[1]))} m`);
  }
  if(b){
    edge.value=String(choice??b.streetEdge??(prev||0));
    get('building-info').textContent=`${b.id} · Surveyed footprint · ${format(b.height)} m model height`;
  } else {
    get('building-info').textContent='Building outlines come from the loaded map.';
  }
  get('attach').disabled=!b||!active||catalogue[stateFor(active)?.asset]?.role!=='facade';
}
function currentCameraView() {
  get('scene-name').textContent=plan.name;
  get('scene-notes').textContent=plan.notes;
}
function refresh(state) {
  const list=get('items');
  list.replaceChildren();
  for(const item of plan.items) {
    const hit=state.conflicts.find(x=>x.id===item.id);
    option(list,item.id,`${hit?.flags.length?'⚠  ':''}${catalogue[item.asset].label} · ${item.provenance}`);
  }
  if(!active || !stateFor(active))active=plan.items[0]?.id||'';
  list.value=active;
  const item=stateFor(active);
  for(const f of fields){get(f).disabled=!item;get(f).value=item?.[f]??'';}
  for(const f of ['pick-position','remove'])get(f).disabled=!item;
  get('edit').querySelector('[type=submit]').disabled=!item;
  syncEdges(get('edge').value || undefined);
  get('asset-count').textContent=`${plan.items.length} placements · ${state.conflicts.filter(x=>x.flags.length).length} with clearance notes`;
  const warnings=get('warnings');warnings.replaceChildren();
  const notices=state.conflicts.find(x=>x.id===active)?.flags||[];
  for (const text of notices) { const li=document.createElement('li');li.textContent=text;warnings.append(li); }
  if(item && !notices.length){
    const li=document.createElement('li');li.textContent='The sampled placement is clear.';li.style.color='#b6d5b4';warnings.append(li);
  }
  get('baseline').setAttribute('aria-pressed',String(!state.candidate));
  get('candidate').setAttribute('aria-pressed',String(state.candidate));
  currentCameraView();
}
function apply() {
  if(!api||!plan)return;
  try { plan=readPlan(plan); refresh(api.apply(plan));report('Proposal updated.'); }
  catch(e){ report(e.message,true); }
}
async function apiReady() {
  const start=performance.now();
  while(!frame.contentWindow?.assetStreet) {
    if(performance.now()-start>35000)throw new Error('The local game hook is unavailable. Start the Asset Studio server and reload.');
    await new Promise(r=>setTimeout(r,125));
  }
  api=frame.contentWindow.assetStreet;
  api.listen(event=>{
    if(event.type==='asset'&&plan){refresh(api.state());return;}
    if(event.type==='pick-building') {
      stageText();
      if(!event.building){report('No surveyed facade hit. Try another angle or use the building list.',true);return;}
      building=event.building;get('building').value=building;api.select(building);syncEdges(event.edge);
      report('Selected a surveyed face.');return;
    }
    if(event.type==='pick-position'){
      stageText();
      if(!Number.isFinite(event.x)||!active){report('No nearby ground hit. Try a point closer to the player.',true);return;}
      const item=stateFor(active);
      Object.assign(item,{x:event.x,y:event.y,z:event.z});
      delete item.anchor;
      delete item.replaces;
      apply();
    }
  });
}

async function load(keep=false) {
  if(busy||!api)return;
  busy=true;
  site.disabled=true;
  stageText('Loading street and surveyed footprints…');
  try {
    if(!keep) {
      const draft=localStorage.getItem('amd-street-draft:'+site.value);
      if(draft)plan=readPlan(JSON.parse(draft));
      else {
        const response=await fetch('/assets/street-compositions/'+site.value+'.json');
        if(!response.ok)throw new Error('The selected street composition could not be read.');
        plan=readPlan(await response.json());
      }
      active='';building='';
    }
    const state=await api.load(plan);
    setBuildings(state);
    refresh(state);
    report(`${buildings.length} surveyed footprints loaded.`);
  } catch(e){report(e.message,true);}
  finally{busy=false;site.disabled=false;stageText();}
}

function snap(item) {
  const b=baseBuilding();
  if(!b || catalogue[item.asset].role!=='facade')throw new Error('Choose a surveyed building and a facade asset first.');
  const p=b.ring[+get('edge').value],q=b.ring[(+get('edge').value+1)%b.ring.length];
  const span=Math.hypot(p[0]-q[0],p[1]-q[1]);
  Object.assign(item,api.snap({
    building:b.id,edge:+get('edge').value,along:+get('along').value,
    y:item.y,width:Math.min(item.width,Math.max(.12,(span-.25)/4)),depth:item.depth,asset:item.asset,
  }));
}
get('building').addEventListener('change',()=>{building=get('building').value;api.select(building);syncEdges();});
get('pick-building').onclick=()=>{
  api.pick('building');stageText('Click an existing facade in the game.');
};
get('pick-position').onclick=()=>{
  api.pick('position');stageText('Click the ground to place the selected asset.');
};
get('edit').onsubmit=(event)=>{
  event.preventDefault();
  const item=stateFor(active);
  if(!item)return;
  const x=Number(get('x').value),z=Number(get('z').value),yaw=Number(get('yaw').value);
  if(x!==item.x||z!==item.z||yaw!==item.yaw) {
    delete item.anchor;delete item.replaces;
  }
  for(const f of fields)item[f]=numerical.has(f)?Number(get(f).value):get(f).value;
  apply();
};
get('attach').onclick=()=>{
  try{snap(stateFor(active));apply();}catch(e){report(e.message,true);}
};
get('remove').onclick=()=>{
  if(!active)return;
  plan.items=plan.items.filter(p=>p.id!==active);active='';apply();
};
get('add').onclick=()=>{
  if(!plan)return;
  const asset=get('asset').value;
  const angle=Math.atan2(plan.view.face[1]-plan.view.z,plan.view.face[0]-plan.view.x);
  const item={id:'asset-'+crypto.randomUUID(),asset,provenance:'Artist-authored',notes:'',
    x:+(plan.view.x+8*Math.cos(angle)).toFixed(2),y:0,z:+(plan.view.z+8*Math.sin(angle)).toFixed(2),yaw:0,width:1,depth:1};
  if(baseBuilding()&&catalogue[asset].role==='facade')snap(item);
  plan.items.push(item);active=item.id;apply();
};
get('items').onchange=()=>{active=get('items').value;refresh(api.state());};
get('baseline').onclick=()=>{api.baseline(true);refresh(api.state());report('Baseline loaded at the current player camera.');};
get('candidate').onclick=()=>{api.baseline(false);refresh(api.state());report('Proposal loaded at the current player camera.');};
get('clearance').onchange=()=>{api.clearance(get('clearance').checked);refresh(api.state());};
get('reset').onclick=()=>load(true);
get('save').onclick=()=>{
  if(!plan)return;
  try{localStorage.setItem('amd-street-draft:'+site.value,JSON.stringify(readPlan(plan)));report('Draft saved in this browser.');}
  catch(e){report(e.message,true);}
};
get('export').onclick=()=>{
  if(!plan)return;
  try{
    const copy=readPlan(plan),href=URL.createObjectURL(new Blob([JSON.stringify(copy,null,2)+'\n'],{type:'application/json'}));
    const link=document.createElement('a');link.href=href;link.download=copy.id+'.json';link.click();setTimeout(()=>URL.revokeObjectURL(href),50);
    report('Exported the version 1 composition.');
  }catch(e){report(e.message,true);}
};
get('import').onchange=async()=>{
  const selected=get('import').files[0];
  if(!selected)return;
  try {
    if(selected.size>256000)throw Error('Street composition files are limited to 256 KB.');
    plan=readPlan(JSON.parse(await selected.text()));
    active='';building='';
    await load(true);
  } catch(e){report(e.message,true);}
  finally{get('import').value='';}
};
site.onchange=()=>load();
initCatalogue();
await apiReady().then(()=>load()).catch(e=>report(e.message,true));
