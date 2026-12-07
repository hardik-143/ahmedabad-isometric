const byId=id=>document.getElementById(id);
const frame=byId('game');
const district=byId('district');
const toggle=byId('toggle');
const reset=byId('reset');
const status=byId('compare-status');
let api, baseline=false;

function updateMode() {
  toggle.textContent=baseline?'Showing Phase 1.4 layout':'Showing proposal';
  toggle.setAttribute('aria-pressed',String(!baseline));
}

async function load() {
  district.disabled=toggle.disabled=reset.disabled=true;
  status.textContent='Streaming the selected street…';
  try {
    const response=await fetch('/assets/street-compositions/'+district.value+'.json');
    if(!response.ok)throw Error('Street layout is unavailable.');
    await api.load(await response.json());
    api.baseline(baseline);
    updateMode();
    status.textContent='Click the game to walk and look around. Switch layouts to compare from your current position.';
    toggle.disabled=reset.disabled=false;
  } catch (error) {
    status.textContent=error.message;
  } finally {
    district.disabled=false;
  }
}

toggle.onclick=()=>{
  baseline=!baseline;
  api.baseline(baseline);
  updateMode();
};
reset.onclick=load;
district.onchange=load;
byId('focus').onclick=()=>{
  frame.focus();
  frame.contentWindow.focus();
};
const started=performance.now();
function ready(){
  api=frame.contentWindow.assetStreet;
  if(api)load();
  else if(performance.now()-started<65000)setTimeout(ready,250);
  else status.textContent='The live game did not finish loading.';
}
ready();
