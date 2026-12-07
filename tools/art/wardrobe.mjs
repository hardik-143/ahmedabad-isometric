// An original sleeveless band-collar waistcoat and pocket welts.
// Patterns are in bind-pose metres. Only the fitted additions are written to the GLB.
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { MeshoptEncoder, MeshoptDecoder } from 'meshoptimizer';
import { fittedSurface } from './skin-fit.mjs';
await Promise.all([MeshoptEncoder.ready,MeshoptDecoder.ready]);
const io=new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({'meshopt.decoder':MeshoptDecoder,'meshopt.encoder':MeshoptEncoder});
const src=await io.read(process.argv[2]),doc=new Document(),scene=doc.createScene(),buffer=doc.createBuffer();
const fit=name=>fittedSurface(src.getRoot().listMeshes().find(m=>m.getName()===name).listPrimitives()[0]);
const shirt=fit('Ch12_Shirt');
function piece(name,roughness) {
  const xyz=[], colors=[], indices=[], joints=[], weights=[];
  function grid(rows,cols,point,reverse=false) {
    const offset=xyz.length/3;
    for(let i=0;i<=rows;i++)for(let j=0;j<=cols;j++) {
      const [x,y,z,bind,color]=point(i/rows,j/cols,i,j);
      xyz.push(x,y,z);joints.push(...bind.j);weights.push(...bind.w);
      for(let k=0;k<3;k++) {const t=((color>>(16-k*8))&255)/255;colors.push(t<=.04045?t/12.92:((t+.055)/1.055)**2.4);}
      if(i&&j){const d=offset+i*(cols+1)+j,c=d-1,b=d-cols-1,a=b-1;indices.push(...(reverse?[a,c,b,b,c,d]:[a,b,c,b,d,c]));}
    }
  }
  function close(){
    const normals=new Float32Array(xyz.length);
    for(let t=0;t<indices.length;t+=3) {
      const [a,b,c]=indices.slice(t,t+3).map(i=>3*i);
      const u=[0,1,2].map(i=>xyz[b+i]-xyz[a+i]),v=[0,1,2].map(i=>xyz[c+i]-xyz[a+i]);
      for(const i of [a,b,c]){normals[i]+=u[1]*v[2]-u[2]*v[1];normals[i+1]+=u[2]*v[0]-u[0]*v[2];normals[i+2]+=u[0]*v[1]-u[1]*v[0];}
    }
    for(let i=0;i<normals.length;i+=3){const len=Math.hypot(normals[i],normals[i+1],normals[i+2])||1;for(let k=0;k<3;k++)normals[i+k]/=len;}
    const acc=(type,array)=>doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);
    const p=doc.createPrimitive().setAttribute('POSITION',acc('VEC3',new Float32Array(xyz))).setAttribute('NORMAL',acc('VEC3',normals))
      .setAttribute('COLOR_0',acc('VEC3',new Float32Array(colors))).setAttribute('JOINTS_0',acc('VEC4',new Uint16Array(joints)))
      .setAttribute('WEIGHTS_0',acc('VEC4',new Float32Array(weights))).setIndices(acc('SCALAR',new Uint16Array(indices)))
      .setMaterial(doc.createMaterial(name).setDoubleSided(true).setRoughnessFactor(roughness));
    scene.addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(p)));
  }
  return {grid,close};
}
const jacket=piece('Ch12_Waistcoat',.88);
const cloth=0x6b7471, facing=0x515952, seam=0x878b7f;
function hemPoint(t,u,side,half) {
  const x=(.003+u*(.141+.014*Math.sin(t*Math.PI)-.023*Math.max(0,t-.67)*3))*half;
  const shoulder=1.512-.058*Math.exp(-((x/.059)**2))-.078*Math.max(0,(Math.abs(x)-.093)/.048);
  const bottom=1.013+.017*Math.max(0,1-Math.abs(x)/.031);
  const y=bottom+(shoulder-bottom)*t;
  const b=shirt(x,y,side);return [x,y,b.z+side*(.014+.003*Math.sin(u*10+t*1.8)**2),b,cloth];
}
for(const side of [1,-1])for(const half of [-1,1]) {
  jacket.grid(28,18,(t,u,i,j)=>{const p=hemPoint(t,u,side,half);p[4]=i===0||j===18?facing:(side===1&&j===0?seam:cloth);return p;},side*half<0);
}
for(const half of [-1,1]) {
  // Side darts stop below the armhole. Shoulder yokes close over the shirt.
  jacket.grid(16,6,(t,u)=>{const a=hemPoint(t*.79,1,1,half),b=hemPoint(t*.79,1,-1,half);return [a[0]+half*.008*Math.sin(Math.PI*u),a[1],a[2]*(1-u)+b[2]*u,u<.5?a[3]:b[3],facing];},half>0);
  jacket.grid(8,16,(t,u)=>{const a=hemPoint(1,u,1,half),b=hemPoint(1,u,-1,half);return [a[0],a[1]+.005*Math.sin(t*Math.PI),a[2]*(1-t)+b[2]*t,t<.5?a[3]:b[3],cloth];},half<0);
}
function panel(x,y,offset,colour){const b=shirt(x,y,1);return [x,y,b.z+offset,b,colour];}
for(const [x,y,w] of [[-.083,1.32,.074],[-.084,1.12,.088],[.082,1.12,.088]])jacket.grid(3,12,(v,u)=>panel(x+w*(u-.5),y+v*.012+.008*(u-.5),.023,v>.65?seam:facing));
for(let i=0;i<6;i++)jacket.grid(3,12,(r,t)=>panel(.006+.005*r*Math.cos(t*Math.PI*2),1.071+i*.066+.005*r*Math.sin(t*Math.PI*2),.024+.0015*(1-r),r<.5?0x51402e:0xa18e6b));
for(const half of [-1,1]) jacket.grid(5,18,(v,u)=>{
  const x=half*(.011+.057*u),y=1.447+.046*u+v*.016;
  return panel(x,y,.016+.003*v,v>.85?seam:cloth);
},half<0);
jacket.close();
doc.createExtension(EXTMeshoptCompression).setRequired(true);
await io.write(process.argv[3],doc);
