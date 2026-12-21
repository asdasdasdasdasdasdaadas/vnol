import * as T from './three.js';

// Sculpt in the coordinate system of the painted enamel (320 x 320).
// The painting provides colour only. All silhouettes, including the reverse,
// are made of opaque closed solids with their own lighting and depth.
const {PI, sin, cos}=Math, TAU=2*PI;
export const names=['Сердце','Колокольчик','Звезда','Шар','Кристалл','Подарок','Капля','Фонарик','Снежинка','Юла','Конфета','Шишка','Снеговик','Мишка','Домик','Леденец','Мухомор','Пряник'];
export const shapeCount=names.length;
const sizes=[1.26,1.21,1.24,1.25,1.22,1.22,1.24,1.22,1.26,1.19,1.21,1.22,1.22,1.25,1.23,1.25,1.20,1.20];
const necks=[73,77,74,64,56,72,54,54,54,68,104,75,49,59,58,52,64,51];
const cache=new Map();

class Sculpture {
 positions=[]; uv=[]; faces=[]; finishes=[];
 point(x,y,z,u=x,v=y,finish=null,amount=0){
  this.positions.push(x-160,160-y,z);
  this.uv.push(u/320,1-v/320);
  if(finish)this.finishes.push(finish.r,finish.g,finish.b,amount);
  else this.finishes.push(0,0,0,0);
  return this.positions.length/3-1;
 }
 // Connect closed cross-sections; the end sections shrink to a single pole.
 sweep(count,steps,sample){
  let prev;
  for(let i=0;i<=steps;i++){
   const row=[];
   for(let j=0;j<count;j++){
    const pole=i===0||i===steps;
    row.push(pole&&j?row[0]:this.point(...sample(i,j*TAU/count,j)));
   }
   if(prev)for(let j=0;j<count;j++){
    const k=(j+1)%count;
    if(prev[j]!==prev[k])this.faces.push(prev[j],row[j],prev[k]);
    if(row[j]!==row[k])this.faces.push(prev[k],row[j],row[k]);
   }
   prev=row;
  }
 }
 // Rows give height, horizontal and depth radii, and optional centre offsets.
 // A superellipse makes rounded rectangular sections for boxes and roofs.
 turn(rows,segments=40,power=1,phase=0,wrap=true){
  const curve=u=>power===1?u:Math.sign(u)*Math.pow(Math.abs(u),power);
  this.sweep(segments,rows.length-1,(i,a)=>{
   const [y,w,d=w,x=160,z=0]=rows[i];
   const angle=a+phase;
   let u=x+w*curve(wrap?repeatPainting(angle):sin(angle));
   // Keep the chalet's windows off its sloping roof. The side of each
   // slope samples the snow along the eaves, away from the chimney.
   if(wrap==='chalet'&&y<=202){
    u=x+w*curve(sin(angle));
    if(Math.abs(sin(angle))>.707)
     u=x+Math.sign(sin(angle))*(Math.max(0,w-12)+10*curve(cos(angle)));
   }
   return [x+w*curve(sin(angle)),y,z+d*curve(cos(angle)),u];
  });
 }
 oval(x,y,z,w,h,d,steps=12,wrap=false,paintX=x,finish=null){
  this.sweep(steps*2,steps,(i,a)=>{
   const t=PI*i/steps;
   const u=wrap?repeatPainting(a):sin(a)*(1-.09*sin(a)**16);
   const face=cos(a)*sin(t),v=y-h*cos(t);
   return [x+w*sin(a)*sin(t),v,z+d*face,paintX+w*u*sin(t),v,finish,
    1-T.MathUtils.smoothstep(face,.02,.6)];
  });
 }
 coated(tint,x,y,z,w,h,d){
  this.oval(x,y,z,w,h,d,16,false,x,new T.Color(tint));
 }
 // A relief with a curved front and back meeting around a shaped rim.
 // The perimeter is clockwise in the card's x/y coordinates.
 relief(outline,x,y,z,depth,power=1){
  const points=outline.map(([u,v])=>new T.Vector2(u,v));
  if(!T.ShapeUtils.isClockWise(points))points.reverse();
  this.sweep(points.length,16,(i,a,j)=>{
   const p=points[j], t=PI*i/16, r=Math.pow(sin(t),power);
   const paint=r-.17*r**32;
   return [x+(p.x-x)*r,y+(p.y-y)*r,z+depth*cos(t),x+(p.x-x)*paint,y+(p.y-y)*paint];
  });
 }
 tube(path,r){
  const curve=new T.CatmullRomCurve3(path.map(([x,y,z])=>new T.Vector3(x,y,z)));
  this.sweep(16,58,(i,a)=>{
   const t=T.MathUtils.clamp((i-1)/56,0,1);
   const p=curve.getPoint(t), dir=curve.getTangent(t);
   const radius=i===0||i===58?0:r;
   return [p.x+dir.y*radius*sin(a),p.y-dir.x*radius*sin(a),p.z+radius*cos(a)];
  });
 }
 geometry(){
  const g=new T.BufferGeometry();
  g.setAttribute('position',new T.Float32BufferAttribute(this.positions,3));
  g.setAttribute('uv',new T.Float32BufferAttribute(this.uv,2));
  if(this.finishes.some(v=>v))g.setAttribute('finish',new T.Float32BufferAttribute(this.finishes,4));
  g.setIndex(this.faces);
  g.computeVertexNormals();
  return g;
 }
}

// Fold the motif at the diagonal meridians, so a side gets its own full
// sweep of enamel instead of stretching the last texel across the surface.
function repeatPainting(a){
 return Math.sign(sin(2*a))*Math.min(Math.abs(sin(a)),Math.abs(cos(a)));
}

// Both loops, a separate knot and curled tails stand proud of the body.
function ribbon(b,x,y,z,w,h,length){
 for(const s of [-1,1]){
  const loop=[[0,0],[.49,-.89],[.72,-1],[.84,-.94],[.96,-.52],[1,.02],
   [.97,.29],[.88,.49],[.68,.56],[.47,.52]].map(([u,v])=>[x+s*w*u,y+h*v]);
  b.relief(loop,x+s*w*.61,y-h*.15,z,29);
  const tail=[[.08,0],[.56,.27],[1,.73],[.83,.77],[.74,1],[.38,.52]]
   .map(([u,v])=>[x+s*length*1.21*u,y+length*v]);
  b.relief(tail,x+s*.65*length,y+.52*length,z+1,15);
 }
 b.oval(x,y,z+21,19,22,20);
}

function sculpt(type){
 const b=new Sculpture();
 switch(type){
  case 0:{ // Heart: curved lobes, pointed base and raised beading.
   const side=[[160,90],[175,79],[196,73],[215,73],[235,79],[253,92],[266,109],
    [273,132],[273,154],[268,179],[258,198],[242,219],[216,244],[183,273],[164,294]];
   const rim=[...side,[160,296],...side.slice(1).reverse().map(([x,y])=>[320-x,y])];
   b.relief(rim,160,159,0,80);
   b.oval(160,89,0,28,25,23);
   for(let i=0;i<11;i++){
    const y=151+i*11;
    b.oval(164,y,79*Math.sqrt(1-((y-159)/137)**2),3.4,3.4,4,6);
   }
   break;
  }
  case 1: // Bell, rolled rim, clapper and velvet bow
   b.turn([[67,0],[74,30],[93,53],[121,66],[148,71],[190,75],[218,82],
    [246,96],[256,102],[266,104],[274,98],[277,94],[276,84],[267,66],[264,0]]);
   b.oval(159,280,20,22,22,22);
   ribbon(b,160,94,58,98,46,102);
   break;
  case 2:{
   const star=[];
   for(let j=0;j<10;j++){
    const a=PI*j/5,r=j%2?70:145;
    for(const da of [-.043,.043])star.push([160+r*sin(a+da),179-r*cos(a+da)*.96]);
   }
   b.relief(star,160,179,0,52,1.65);
   b.oval(160,179,50,24,25,17);
   break;
  }
  case 3:
   b.oval(161,172,0,114,113,114,28,true);
   b.oval(162,157,113,9,9,6);
   b.oval(161,282,0,12,11,12);
   break;
  case 4: // Cut emerald, with a ridge around its widest point
   b.turn([[46,0],[52,20],[140,97],[148,101],[155,98],[282,10],[293,0]],8,1,0,false);
   break;
  case 5:
   b.turn([[65,0],[79,20,23],[98,75,69],[108,108,90],[118,114,95],[156,114,95],[163,111,92],
    [167,107,88],[256,107,88],[272,102,84],[280,91,73],[281,0]],40,.21);
   ribbon(b,160,88,77,107,52,84);
   break;
  case 6:
   b.turn([[43,0],[48,21],[65,31],[92,61],[108,74],[128,82],[147,85],[167,81],
    [189,73],[212,57],[246,31],[268,19],[291,12],[300,0]]);
   break;
  case 7: // Six panes and stepped roof of the lantern
   b.turn([[44,0],[55,35],[108,103],[114,105],[120,103],[126,92],[136,87],
    [241,87],[248,94],[257,94],[266,88],[269,54],[283,41],[291,20],[304,0]],6,1,PI/6,false);
   break;
  case 8:{
   // Six independent cut-glass stems and four crystals on each stem.
   for(let j=0;j<6;j++){
    const a=j*PI/3;
    const local=(x,y)=>[160+x*cos(a)+y*sin(a),160+x*sin(a)-y*cos(a)];
    const stem=[[0,j===0?122:142],[-13,116],[-11,38],[-16,12],[0,1],[16,12],[11,38],[13,116]];
    b.relief(stem.map(p=>local(...p)),...local(0,72),0,18);
    for(const s of [-1,1])for(const y of [30,65]){
     const leaf=[[4,y],[2,y+26],[32,y+49],[38,y+46],[34,y+23]];
     b.relief(leaf.map(([u,v])=>local(s*u,v)),...local(s*18,y+26),0,12);
    }
   }
   b.oval(160,161,0,27,27,22,8);
   break;
  }
  case 9:
   b.turn([[57,0],[65,24],[84,35],[91,47],[99,61],[118,92],[141,116],[156,122],
    [175,122],[193,116],[212,97],[246,42],[252,32],[271,20],[300,11],[308,0]]);
   break;
  case 10:
   b.oval(158,178,0,76,78,74,16,true);
   for(const s of [-1,1]){
    b.sweep(40,12,(i,a)=>{
     const x=160+s*(66+i*6.3);
     const r=i===0||i===12?0:(24+i*4.3)*(1+.13*cos(10*a));
     return [x,178-s*r*sin(a),r*cos(a)*.79,x,178-s*r*repeatPainting(a)];
    });
   }
   break;
  case 11:{
   const rows=[[63,0],[76,40],[101,74],[136,93],[166,97],[201,87],[243,66],[277,38],[305,0]];
   b.turn(rows);
   for(let i=1;i<rows.length-1;i++){
    const [y,r]=rows[i],n=Math.ceil(r/10)+2;
    for(let j=0;j<n;j++){
     const a=TAU*(j+i*.5)/n;
     b.oval(160+r*.88*sin(a),y+3,r*.88*cos(a),21,21,21,8,false,160+r*.54*sin(2*a));
    }
   }
   break;
  }
  case 12: // Snowman
   b.coated(0xffeac6,161,235,0,93,78,86);
   b.coated(0xffeac6,161,133,0,58,48,56);
   b.turn([[42,0],[45,54],[50,56],[97,46],[103,70],[114,75],[125,68],[128,0]]);
   b.oval(161,176,0,65,24,65,16,true);
   b.oval(170,133,55,11,8,18);
   b.coated(0xffeac6,90,204,16,30,22,29);
   b.relief([[112,175],[158,180],[142,270],[74,250]],120,225,76,15);
   for(const y of [217,248,280])b.oval(177,y,84-(y-235)**2*.007,10,10,8,8);
   break;
  case 13:{ // Teddy bear
   const honey=0xb5753e;
   b.coated(honey,161,221,0,85,79,77);
   b.coated(honey,161,104,0,65,56,62);
   b.coated(0xd89a55,161,259,-64,23,23,22);
   b.oval(164,125,54,29,23,23);
   b.oval(165,116,74,10,7,7,8);
   b.oval(160,160,0,70,25,68,16,true);
   for(const s of [-1,1]){
    b.coated(honey,160+s*53,78,0,28,30,28);
    b.oval(160+s*25,104,57,6,6,6,8);
    b.coated(honey,160+s*70,207,9,34,40,34);
    b.coated(honey,160+s*78,262,47,39,47,39);
    b.oval(160+s*78,264,78,29,36,10);
   }
   b.relief([[119,173],[166,174],[168,262],[122,263],[101,224]],140,211,67,17);
   break;
  }
  case 14: // Snow-covered gable and projecting window
   b.turn([[46,0],[50,12,67],[61,29,70],[159,124,77],[182,132,78],[196,128,75],
    [202,115,69],[208,104,64],[282,104,64],[290,123,75],[299,126,75],[308,118,69],[309,0]],40,.19,0,'chalet');
   b.turn([[48,0,0,110],[50,23,22,110],[63,23,22,110],[70,18,19,110],[143,18,19,110],[144,0,0,110]],20,.33);
   b.oval(162,159,86,24,23,10);
   for(const x of [58,261])b.turn([[204,0,0,x,66],[261,24,25,x,66],[288,30,30,x,66],[293,0,0,x,66]],20);
   break;
  case 15:
   b.tube([[99,131,0],[112,92,0],[140,74,0],[172,78,0],[191,100,0],[185,143,0],[175,284,0]],26);
   b.oval(99,131,0,25,23,25);
   b.oval(175,284,0,26,26,26);
   ribbon(b,188,175,35,81,47,92);
   break;
  case 16:
   b.turn([[57,0],[62,31],[72,57],[92,83],[121,105],[145,115],[159,117],
    [170,114],[183,101],[194,73],[195,43],[206,42],[235,51],[268,59],[284,54],[302,39],[309,0]]);
   break;
  case 17:
   b.coated(0xb76021,157,101,0,60,57,32);
   b.coated(0xb76021,159,194,0,70,70,33);
   for(const s of [-1,1]){
    b.coated(0xb76021,158+s*69,158,0,49,37,30);
    b.coated(0xb76021,159+s*52,257,0,47,47,30);
    b.oval(158+s*17,149,29,20,19,12);
   }
   for(const y of [179,204,228])b.oval(159,y,31,9,9,7,7);
   break;
 }
 return b.geometry();
}

// Continue the outermost enamel colour over the UV seams. This keeps dark
// transparent pixels from the card's margins out of the mipmaps at small sizes.
function enamel(image){
 const canvas=document.createElement('canvas');
 const w=canvas.width=image.width,h=canvas.height=image.height;
 const ctx=canvas.getContext('2d');
 ctx.drawImage(image,0,0);
 const pixels=ctx.getImageData(0,0,w,h).data;
 const rgba=new Uint32Array(pixels.buffer),queue=new Uint32Array(w*h);
 let end=0;
 for(let i=0;i<w*h;i++){
  if(pixels[i*4+3]>165){pixels[i*4+3]=255;queue[end++]=i}
  else rgba[i]=0;
 }
 for(let j=0;j<end;j++){
  const i=queue[j];
  if(i>=w&&!rgba[i-w]){rgba[i-w]=rgba[i];queue[end++]=i-w}
  if(i+w<w*h&&!rgba[i+w]){rgba[i+w]=rgba[i];queue[end++]=i+w}
  if(i%w&&!rgba[i-1]){rgba[i-1]=rgba[i];queue[end++]=i-1}
  if((i+1)%w&&!rgba[i+1]){rgba[i+1]=rgba[i];queue[end++]=i+1}
 }
 const map=new T.DataTexture(new Uint8Array(pixels.buffer),w,h);
 map.flipY=true;
 map.colorSpace=T.SRGBColorSpace;
 map.generateMipmaps=true;
 map.minFilter=T.LinearMipmapLinearFilter;
 map.magFilter=T.LinearFilter;
 map.anisotropy=4;
 map.needsUpdate=true;
 return map;
}

const metal=new T.MeshPhongMaterial({color:0xeaa43e,specular:0xffdf94,shininess:38,emissive:0x58300e});
// Shared flared brass cap with two rolled borders and an eyelet.
const capProfile=[[0,0],[19,0],[23,1],[23,4],[21,6],[18,21],[20,22],[20,25],[0,25]];
const mount=new T.Mesh(new T.LatheGeometry(capProfile.map(([r,y])=>new T.Vector2(r,y)),20),metal);
const eyelet=new T.Mesh(new T.TorusGeometry(12,3.4,8,24),metal);
eyelet.position.y=35;
mount.add(eyelet);
const thread=new T.CylinderGeometry(1.55,1.55,1,6);

// The card depicts only the front of each figurine. Give its sides and
// reverse their own enamel finish, with fine speckles fixed to the surface.
function glazedBack(shader){
 const varyings='varying vec4 coat; varying vec3 localPoint;\n';
 shader.vertexShader=varyings+'attribute vec4 finish;\n'+shader.vertexShader.replace(
  '#include <begin_vertex>','#include <begin_vertex>\ncoat=finish; localPoint=position;');
 shader.fragmentShader=varyings+`
  float grain(vec3 p){
   vec3 a=fract(floor(p)*vec3(.1031,.1030,.0973));
   a+=dot(a,a.yzx+33.33);
   return fract((a.x+a.y)*a.z);
  }
 `+shader.fragmentShader.replace('#include <map_fragment>',`
  #include <map_fragment>
  #ifdef USE_MAP
   float glint=grain(localPoint*.55);
   float glaze=.93+.21*grain(localPoint*.22)+.34*(glint-.5);
   vec3 enamelColor=coat.rgb*glaze+smoothstep(.979,1.,glint)*vec3(.47,.31,.17);
   diffuseColor.rgb=mix(diffuseColor.rgb,enamelColor,coat.a);
  #endif
 `).replace('#include <emissivemap_fragment>','totalEmissiveRadiance *= diffuseColor.rgb;')
   .replace('#include <specularmap_fragment>','float specularStrength = .22 + .8*diffuseColor.r;');
}

function make(type){
 const material=new T.MeshPhongMaterial({color:0xf5bb52,specular:0x967250,shininess:55,emissive:0x452507});
 const body=new T.Mesh(sculpt(type),material);
 if(body.geometry.hasAttribute('finish'))material.onBeforeCompile=glazedBack;
 body.name=names[type];
 // Favour the decorated front of figurines while round baubles turn further.
 body.userData.yaw=[1,7,12,13,14,15,17].includes(type)?.44:.68;
 const cap=mount.clone();
 cap.position.y=160-necks[type];
 body.add(cap);
 const scale=sizes[type]/320;
 const chain=new T.Mesh(thread,metal);
 chain.scale.y=.71/scale-cap.position.y-46;
 chain.position.y=.71/scale-chain.scale.y/2;
 body.add(chain);
 body.scale.setScalar(scale);
 new T.ImageLoader().load(new URL('./charms/'+type+'.webp',import.meta.url).href,image=>{
  const map=enamel(image);
  material.map=material.emissiveMap=material.specularMap=map;
  material.color.setHex(0xffffff);
  material.emissive.setHex(0xfffaf6);
  material.emissiveIntensity=.38;
  material.needsUpdate=true;
  material.dispatchEvent({type:'painted'});
 });
 return body;
}

// Models and textures are shared even after the wish on a hook changes.
export function ornament(type){
 if(!cache.has(type))cache.set(type,make(type));
 return cache.get(type).clone();
}

export function lightScene(scene){
 scene.add(new T.HemisphereLight(0xfff8ee,0x765034,1.11));
 for(const [x,y,z,tint,power] of [[-5,9,6,0xfff5df,1.98],[4,4,-3,0xffc777,2],[4,3,6,0xffeed9,.59]]){
  const light=new T.DirectionalLight(tint,power);
  light.position.set(x,y,z);scene.add(light);
 }
}
