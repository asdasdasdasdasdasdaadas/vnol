import * as T from './three.js';
const {sin,cos,PI}=Math, tau=2*PI;
const v=(x,y,z)=>new T.Vector3(x,y,z);
const at=(a,r,y)=>v(sin(a)*r,y,cos(a)*r);
let seed=2027;
const rnd=()=> (seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296;
const color=hex=>new T.Color(hex);
const gold=0xe9a33e,red=0x990721,ivory=0xeace9e;
const radius=y=>.22+(8.83-y)*.388;

// Combine small geometries into a single indexed mesh per material.
class Batch {
 p=[];c=[];idx=[];
 vertex(pt,tint){
  this.p.push(pt.x,pt.y,pt.z);
  this.c.push(tint.r,tint.g,tint.b);
  return this.p.length/3-1;
 }
 add(geo,hex,pos,angle=0){
  const n=this.p.length/3;
  geo.rotateY(angle).translate(...pos.toArray());
  const tint=color(hex);
  for(let i=0;i<geo.attributes.position.count;i++)
   this.vertex(v().fromBufferAttribute(geo.attributes.position,i),tint);
  for(const i of geo.index.array)this.idx.push(n+i);
  geo.dispose();
 }
 mesh(lit=true){
  const g=new T.BufferGeometry();
  g.setAttribute('position',new T.Float32BufferAttribute(this.p,3));
  g.setAttribute('color',new T.Float32BufferAttribute(this.c,3));
  g.setIndex(this.idx);
  if(lit)g.computeVertexNormals();
  const Material=lit?T.MeshPhongMaterial:T.MeshBasicMaterial;
  return new T.Mesh(g,new Material({vertexColors:true,side:T.DoubleSide,...(lit?{specular:0x432813,shininess:22}:{})}));
 }
}
function foliage(breeze,compact){
 const crown=new T.Group(),tips=new Batch(),flex=[];
 let core=new Batch();
 let b=core;
 // Snow follows the direction and pitch of the outer shoots.
 function snow(start,axis,u,l,light){
  const n=7, m=6;
  for(let i=0;i<=n;i++){
   const t=i/n,bulge=Math.sin(t*PI)**.45*(.87+.2*rnd());
   const mid=start.clone().addScaledVector(axis,t*(l+.12));
   for(let j=0;j<=m;j++){
    const a=PI*j/m;
    const p=mid.clone().addScaledVector(u,.205*bulge*cos(a));
    p.y+=.08+bulge*(.15*sin(a)+.045*rnd());
    const c=color(0x778797).lerp(color(0xfff5e6),sin(a)).multiplyScalar(light);
    const k=b.vertex(p,c);
    if(i&&j)b.idx.push(k-m-2,k-m-1,k,k,k-1,k-m-2);
   }
  }
 }
 const up=v(0,1,0);
 // Each spray has a woody centre and a helix of tapered needles.
 function spray(start,dir,l,brightness,frost){
  const axis=dir.clone().normalize(),u=axis.clone().cross(up).normalize(),w=u.clone().cross(axis);
  const end=start.clone().addScaledVector(axis,l);
  const base=color(0x0b2a2a).multiplyScalar(brightness);
  const j=b.vertex(start.clone().addScaledVector(u,-.037),base);
  b.vertex(start.clone().addScaledVector(u,.037),base);b.vertex(end,base);
  b.idx.push(j,j+1,j+2);
  if(frost&&l>.26)snow(start,axis,u,l,brightness);
  const count=Math.floor(l*(compact&&b===core?27:60));
  for(let i=0;i<count;i++){
   const t=i/count,a=i*2.4;
   const side=u.clone().multiplyScalar(cos(a)).addScaledVector(w,sin(a));
   const width=side.clone().cross(axis).multiplyScalar((.018+rnd()*.014)*(compact&&b===core?1.6:1));
   const p=start.clone().lerp(end,t);
   const q=p.clone().addScaledVector(axis,.08+rnd()*.085).addScaledVector(side,(.145+.125*rnd())*(1-.55*t));
   q.y+=.045;
   const snowy=frost&&side.y>.34&&t>.25;
   const tip=color(snowy?0xe0efea:[0x477453,0x30624e,0x548960,0x245347,0x799f69][i%5])
    .multiplyScalar(brightness*(.35+.6*rnd()+.26*side.y));
   const k=b.vertex(p.clone().sub(width),snowy?tip:base);
   b.vertex(p.add(width),snowy?tip:base);b.vertex(q,tip);
   b.idx.push(k,k+1,k+2);
  }
 }
 for(let layer=0;layer<20;layer++){
  // Flush layers in small batches instead of retaining the entire crown as JS numbers.
  if(layer&&layer%3===0){
   crown.add(core.mesh(false));
   b=core=new Batch();
  }
  const y=1.14+layer*.393, r=radius(y), n=Math.round(6+3.4*r);
  for(let j=0;j<n;j++){
   const a=tau*(j+.16*rnd())/n+layer*2.4;
   const length=r*(.82+.21*rnd());
   const low=y+(rnd()-.5)*.28;
   const brightness=.7+rnd()*.54;
   // Long terminal shoots break up the silhouette at the ends of the boughs.
   if(layer<17){
    const extension=.47+.36*rnd();
    b=tips;
    for(let k=-1;k<2;k++){
     const start=at(a,length-.24,low);
     const axis=at(a+k*.38,1,.28+.21*rnd()).normalize();
     spray(start,axis,extension,brightness,rnd()<(k===0?.74:.36));
     // Keep the root rigid. Snow and needles share the bend of their own shoot.
     const point=v();
     while(flex.length/2<b.p.length/3){
      const distance=point.fromArray(b.p,flex.length/2*3).sub(start).dot(axis);
      const weight=T.MathUtils.smoothstep(distance/extension,.34,1);
      flex.push(weight,low*1.7+start.x*.95-start.z*.6+k*.12);
     }
    }
   }
   b=core;
   const steps=Math.ceil(length*3.2);
   for(let s=0;s<steps;s++){
    const t=s/steps, root=at(a,length*t,low+.49*(1-t)**2);
    for(const sign of [-1,0,1]){
     const dir=at(a+sign*(.53+.39*rnd()),1,.1+.32*rnd()+.35*t);
     const len=Math.min(.91,length*(1-t)*.94+.14)*(.82+rnd()*.24);
     spray(root,dir,len,brightness*(.19+.81*t),t>.51&&rnd()<.28);
     if(sign&&len>.43){
      for(const z of [-1,1]){
       const p=root.clone().addScaledVector(dir,.42*len);
       spray(p,at(a+sign*.76+z*.65,1,.28+rnd()*.61),len*.62,brightness*(.29+.74*t),t>.49&&rnd()<.108);
      }
     }
    }
   }
  }
 }
 spray(v(0,8.35,0),v(.01,1,0),.61,.91,false);
 const ends=tips.mesh(false);
 ends.geometry.setAttribute('flex',new T.Float32BufferAttribute(flex,2));
 ends.material.onBeforeCompile=shader=>{
  shader.uniforms.breeze=breeze;
  shader.vertexShader='attribute vec2 flex; uniform vec2 breeze;\n'+shader.vertexShader.replace('#include <begin_vertex>', `
   vec3 transformed=position;
   float phase=breeze.x*2.1+flex.y;
   float drift=flex.x*breeze.y*(sin(phase)+.27*sin(phase*1.83));
   transformed.y+=.043*drift;
   transformed.x+=.016*drift;
  `);
 };
 crown.add(core.mesh(false),ends);
 return crown;
}

// Curved satin loops, crossed ribbon and a slightly wider lid on each parcel.
function parcel(batch,origin,angle,w,d,h,paper,ribbon){
 const up=v(0,1,0);
 const local=(x,y,z)=>v(x,y,z).applyAxisAngle(up,angle).add(origin);
 const box=(width,height,depth,x,y,z,c)=>batch.add(new T.BoxGeometry(width,height,depth),c,local(x,y,z),angle);
 const lid=h*.21, band=Math.min(w,d)*.157;
 box(w,h-lid,d,0,(h-lid)*.5,0,paper);
 box(w+.024,.028,d+.024,0,h-lid,0,color(paper).multiplyScalar(.35));
 box(w+.057,lid,d+.057,0,h-lid*.5+.014,0,color(paper).multiplyScalar(1.19));
 for(const sign of [-1,1]){
  box(band,h,.014,0,h*.5,sign*d*.5,ribbon);
  box(.014,h,band,sign*w*.5,h*.5,0,ribbon);
  box(band,lid,.014,0,h-lid*.5+.014,sign*(d*.5+.029),ribbon);
  box(.014,lid,band,sign*(w*.5+.029),h-lid*.5+.014,0,ribbon);
 }
 box(w+.06,.018,band,0,h+.022,0,ribbon);
 box(band,.019,d+.06,0,h+.023,0,ribbon);
 const size=Math.min(w,d);
 for(const sign of [-1,1]){
  for(const twist of [0,1]){
   for(let i=0;i<=20;i++){
    const t=i/20,arc=sin(t*PI);
    for(const edge of [-1,1]){
     const x=sign*(.045+.343*arc);
     const y=.063+arc*(.145+.116*cos(PI*t));
     const z=.081*edge+.054*sin(t*tau);
     const p=local((twist?z:x)*size,h+.03+y*size,(twist?x:z)*size);
     const k=batch.vertex(p,color(ribbon).multiplyScalar(.77+.23*cos(t*tau)));
     if(i&&edge===1)batch.idx.push(k-3,k-2,k,k,k-1,k-3);
    }
   }
  }
 }
 batch.add(new T.SphereGeometry(size*.097,12,8),ribbon,local(0,h+.12*size,0));
}
function presents(){
 const boxes=new Batch();
 const papers=[0x9a0d21,0x184333,0x64152a];
 for(let i=0;i<3;i++){
  const a=i*tau/3+.08, base=at(a,2.12,0);
  const place=(x,z)=>base.clone().add(at(a,z,0)).add(at(a+PI/2,x,0));
  parcel(boxes,place(-.51,0),a-.16,1.17,.91,.77,papers[i],gold);
  parcel(boxes,place(.67,.12),a+.24,.76,.71,.57,ivory,red);
  parcel(boxes,place(.01,.93),a-.11,.83,.56,.34,papers[(i+1)%3],ivory);
 }
 const mesh=boxes.mesh();
 mesh.material.specular.setHex(0x332011);
 return mesh;
}
function bow(b,origin,a,size,hex){
 const local=(x,y,z)=>v(x,y,z).multiplyScalar(size).applyAxisAngle(v(0,1,0),a).add(origin);
 for(const sign of [-1,1]){
  for(const tail of [false,true]){
   for(let i=0;i<=24;i++){
    const t=i/24;
    for(const edge of [-1,1]){
     const p=tail?local(sign*(.08+.39*t+.095*edge),-.74*t+.045*edge*t,.065*sin(t*7)+t*.22):
      local(sign*(.05+.47*sin(PI*t)),sin(PI*t)*(.12+edge*.185),.15*sin(t*tau));
     const k=b.vertex(p,color(hex).multiplyScalar(.73+.24*cos(7*t)));
     if(i&&edge===1)b.idx.push(k-3,k-2,k,k,k-1,k-3);
    }
   }
  }
 }
 b.add(new T.SphereGeometry(size*.13,10,7),hex,origin);
}
function star(b){
 // Two faceted faces meeting at a shared rim.
 for(const side of [-1,1]){
  const center=b.vertex(v(0,9.71,.235*side),color(0xffed96));
  for(let i=0;i<=10;i++){
   const a=i*PI/5,r=i%2?.24:.57;
   const k=b.vertex(v(r*sin(a),9.71+r*cos(a),0),color(i%2?0xff9918:0xffe78a));
   if(i)b.idx.push(center,k-1,k);
  }
 }
}
export function buildTree(compact=false){
 seed=2027;
 const tree=new T.Group(), trim=new Batch(), lights=[];
 const breeze={value:new T.Vector2()};
 tree.add(foliage(breeze,compact));
 trim.add(new T.CylinderGeometry(.065,.24,9.55,12),0x492a11,v(0,4.775,0));
 for(let row=0;row<6;row++){
  const y=1.53+row*1.22,n=9-row;
  for(let i=0;i<n*19;i++){
   const a=tau*i/(n*19)+.39*row;
   const h=y+.15*cos(i*tau/19);
   const p=at(a,radius(h)+.275,h);
   trim.add(new T.SphereGeometry(i%3?.025:.039,6,4),gold,p);
  }
 }
 for(let i=0;i<215;i++){
  const y=1+7.86*(1-Math.sqrt((i+.5)/215)),a=2.4*i;
  const p=at(a,radius(y)+.21+rnd()*.12,y);
  lights.push(p);
  trim.add(new T.SphereGeometry(.037,6,5),0xffed97,p);
 }
 for(let i=0;i<9;i++){
  const y=1.65+6.85*(1-Math.sqrt((i+.18)/9)),a=i*2.4+.68;
  bow(trim,at(a,radius(y)+.36,y),a,.71,red);
 }
 const crown=new Batch();
 star(crown);
 const topper=crown.mesh();
 const decorations=trim.mesh();
 tree.add(topper,decorations,presents());
 const floor=new T.Mesh(new T.PlaneGeometry(9,9),new T.ShaderMaterial({
  transparent:true,depthWrite:false,
  vertexShader:'varying vec2 p;void main(){p=uv-.5;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
  fragmentShader:'varying vec2 p;void main(){gl_FragColor=vec4(.01,.05,.14,.86*(1.-smoothstep(.19,.5,length(p))));}'
 }));
 floor.rotation.x=-PI/2;tree.add(floor);
 return {tree,lights,topper,breeze};
}

// Fixed attachment points. A new ornament occupies a hook only when it comes into view.
export const hooks=[
 [-.48,7.77],[.76,6.99],[-.87,6.15],[.16,5.63],[1,4.78],[-.4,4.36],
 [.42,3.54],[-1.02,2.95],[.04,2.03],[.84,1.81],[3.6,7.3],[2.35,6.4],
 [4,5.57],[3.04,4.98],[2.08,4.08],[3.75,3.41],[2.64,2.64],[3.33,1.65],
].map(([a,y])=>({a,position:at(a,radius(y)+.63,y)}));

