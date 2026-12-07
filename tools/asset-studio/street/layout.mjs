export const provenance = [
  'Surveyed', 'Reference-derived', 'Artist-authored', 'Procedurally generated', 'Approximate',
];

export const catalogue = Object.freeze({
  PolGround: { label:'Stone plinth and pol door', family:'Historic', role:'facade' },
  PolDoor: { label:'Carved timber otla door', family:'Historic', role:'facade' },
  PolEnclosed: { label:'Enclosed timber oriel', family:'Historic', role:'facade' },
  PolGallery: { label:'Open iron gallery', family:'Historic', role:'facade' },
  PolShutters: { label:'Offset shutters', family:'Historic', role:'facade' },
  PolEaves: { label:'Channel-tile eaves', family:'Historic', role:'facade' },
  PolShop: { label:'Timber counter and canopy', family:'Shopfront', role:'facade' },
  DisplayShop: { label:'Shop display and door', family:'Shopfront', role:'facade' },
  SnackShop: { label:'Snack counter', family:'Shopfront', role:'facade' },
  ServiceShutter: { label:'Closed shop shutter', family:'Shopfront', role:'facade' },
  ApartmentPortal: { label:'Apartment entrance', family:'Residential', role:'facade' },
  SteelLoggia: { label:'Offset balcony', family:'Residential', role:'facade' },
  CourtWall: { label:'Brick and iron wall', family:'Enclosure', role:'solid' },
  CourtEntry: { label:'Open gate posts', family:'Enclosure', role:'gate' },
  CourtCabin: { label:'Guard cabin', family:'Enclosure', role:'solid' },
  PavedCourt: { label:'Paved forecourt', family:'Ground', role:'surface', width:4, depth:4 },
  ParkingPair: { label:'Two marked parking bays', family:'Ground', role:'surface', width:5, depth:4.8 },
  EntrancePath: { label:'Paver footpath', family:'Ground', role:'surface', width:1.8, depth:4 },
  PlantingBed: { label:'Planted drainage bed', family:'Landscaping', role:'surface', width:2.4, depth:1.3 },
  TreePit: { label:'Tree surround', family:'Landscaping', role:'surface' },
  CivicSeat: { label:'Paving-side bench', family:'Furniture', role:'solid' },
  PaintedBench: { label:'Painted wooden bench', family:'Furniture', role:'solid' },
  Condenser: { label:'Wall condenser', family:'Furniture', role:'facade' },
});

const names = Object.keys(catalogue);
const bounded = (value,min,max) => Number.isFinite(value) && value >= min && value <= max;
const text = (value,max) => typeof value === 'string' && value.length <= max;

export function readPlan(value) {
  if (!value || value.version !== 1 || value.units !== 'metres' || !text(value.id, 80) ||
      !/^[a-z0-9-]+$/.test(value.id) || !text(value.name, 110) || !text(value.notes, 2000) ||
      !Array.isArray(value.items) || value.items.length > 150)
    throw new Error('Use a version 1 street composition in metres, with up to 150 items.');
  const { view } = value;
  if (!view || !bounded(view.x,-25000,25000) || !bounded(view.z,-25000,25000) ||
      !Array.isArray(view.face) || view.face.length !== 2 || !view.face.every(v=>bounded(v,-25000,25000)) ||
      Math.hypot(view.x-view.face[0],view.z-view.face[1]) < .1 || !bounded(view.pitch,-.65,.65))
    throw new Error('Enter a valid street camera facing a second point.');
  const ids = new Set();
  const items = value.items.map(p => {
    if (!p || !names.includes(p.asset) || !text(p.id,80) || !/^[a-z0-9-]+$/.test(p.id) || ids.has(p.id) ||
      !provenance.includes(p.provenance) || !text(p.notes,500) ||
      !bounded(p.x,-25000,25000) || !bounded(p.z,-25000,25000) || !bounded(p.y,-8,90) ||
      !bounded(p.yaw,-360,360) || !bounded(p.width,.12,9) || !bounded(p.depth,.09,9) ||
      Math.hypot(p.x-view.x,p.z-view.z)>155)
      throw new Error(`Check item "${p?.id || 'unnamed'}": supported asset, unique ID, dimensions and site bounds required.`);
    if (p.anchor && (!text(p.anchor.building,120) || !Array.isArray(p.anchor.edge) ||
        p.anchor.edge.length !== 4 || !p.anchor.edge.every(v=>bounded(v,-25000,25000)) ||
        !bounded(p.anchor.along,0,1) || typeof p.replaces !== 'boolean'))
      throw new Error(`Check the surveyed facade anchor for "${p.id}".`);
    if (p.replaces && (!p.anchor || catalogue[p.asset].role !== 'facade'))
      throw new Error(`A replacement requires a facade model and a surveyed anchor ("${p.id}").`);
    ids.add(p.id);
    const {id,asset,notes,x,y,z,yaw,width,depth}=p;
    const item={id,asset,provenance:p.provenance,notes,x,y,z,yaw,width,depth};
    if (p.anchor) { item.anchor={building:p.anchor.building,edge:[...p.anchor.edge],along:p.anchor.along}; item.replaces=p.replaces; }
    return item;
  });
  return {version:1, units:'metres', id:value.id, name:value.name, notes:value.notes,
    view:{x:view.x,z:view.z,face:[...view.face],pitch:view.pitch}, items};
}

export function worldCorners(p, size, scale = 1) {
  const angle = p.yaw*Math.PI/180, co = Math.cos(angle), si = Math.sin(angle);
  const transform = (x,z) => [p.x+x*co-z*si,p.z+x*si+z*co];
  const x0=size.minX*p.width*scale, x1=size.maxX*p.width*scale;
  const z0=size.minZ*p.depth*scale, z1=size.maxZ*p.depth*scale;
  return [transform(x0,z0),transform(x1,z0),transform(x1,z1),transform(x0,z1)];
}

function orientation(a,b,c) {
  return (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
}
export function segmentCrosses(a,b,c,d) {
  const u=orientation(a,b,c), v=orientation(a,b,d), w=orientation(c,d,a), t=orientation(c,d,b);
  return u*v < -1e-9 && w*t < -1e-9;
}
export function polygonContains(vertices,x,z) {
  let inside=false;
  for(let i=0,j=vertices.length-1;i<vertices.length;j=i++){
    const a=vertices[i],b=vertices[j];
    if((a[1]>z)!==(b[1]>z) && x < (b[0]-a[0])*(z-a[1])/(b[1]-a[1])+a[0]) inside=!inside;
  }
  return inside;
}
