const fs = require('node:fs');
const path = require('node:path');
const { views } = require('./views.cjs');
const holdouts = require('./holdouts.json');
const { routes } = require('./clips.cjs');
const out = path.resolve(__dirname,'../../../docs/graphics/phase14');
const file = path.join(out,'comparison.html');

const referenceSites = {
  'bhadra-street':'historic', 'bhadra-return':'historic', 'bhadra-evening':'historic',
  bopal:'bopal', 'bopal-street':'bopal', 'bopal-return':'bopal', 'bopal-court':'bopal',
  chandkheda:'chandkheda', 'chandkheda-street':'chandkheda', 'chandkheda-return':'chandkheda', 'chandkheda-court':'chandkheda',
  'navrangpura-street':'mixed', 'mixed-use-return':'mixed', 'naranpura-street':'mixed',
};
const character = new Set(['hero','auto','player-profile','player-outfit','seated-auto','seated-scooter','market-people']);
const independent = new Set(holdouts.map(v=>v.id));
const cameras = views.map(v=>{
  const reference=referenceSites[v.id];
  const holdout=independent.has(v.id);
  const group=reference?'Reference environments':holdout?'Independent streets':character.has(v.id)?'Character and vehicles':'Inherited views';
  return {id:v.id,name:v.name,time:v.time,holdout,group,reference};
});
cameras.sort((a,b)=>(a.id==='bhadra-street'?-1:b.id==='bhadra-street'?1:0));
const streetRecord=path.join(out,'frontage-playthrough.json');
const streetClips=fs.existsSync(streetRecord)?JSON.parse(fs.readFileSync(streetRecord)).observations:[];
const data={cameras,clips:[...routes,...streetClips].map(({id,label})=>({id,label}))};
const html=fs.readFileSync(file,'utf8');
const start='/* REVIEW DATA */ ';
const end=' /* END REVIEW DATA */';
if(!html.includes(start)||!html.includes(end))throw Error('Comparison data markers missing');
fs.writeFileSync(file,html.replace(/\/\* REVIEW DATA \*\/ .*? \/\* END REVIEW DATA \*\//s,start+JSON.stringify(data)+end));
