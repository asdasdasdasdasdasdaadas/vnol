import * as T from './three.js';
import {WishStream} from './stream.js';
import {buildTree,hooks} from './model.js';
import {ornament,shapeCount,lightScene} from './ornaments.js';

const canvas=document.querySelector('#tree'),stage=canvas.parentElement,overlay=document.querySelector('#balls');
const fx=document.createElement('canvas'),ctx=fx.getContext('2d');
fx.style.cssText='position:absolute;inset:0;width:100%;height:100%;pointer-events:none';
stage.insertBefore(fx,overlay);
const scene=new T.Scene(),camera=new T.PerspectiveCamera(28,1,.1,65);
camera.position.set(0,6.6,22);
camera.lookAt(0,5,0);
const renderer=new T.WebGLRenderer({canvas,alpha:true,antialias:true});
const {tree,lights,topper,breeze}=buildTree();
scene.add(tree);
lightScene(scene);
const point=new T.Vector3(),stars=Array.from({length:158},()=>[Math.random(),Math.random(),Math.random()]);
const reduced=matchMedia('(prefers-reduced-motion: reduce)');
let width,height,cx,dirty=true,drag,swiped=false,velocity=0;
const balls=new Map();
const stream=new WishStream(window.winter.source);
function invalidate(){dirty=true}
function leave(i){
 const {ball,button}=balls.get(i);
 ball.material.removeEventListener('painted',invalidate);
 tree.remove(ball);
 button.remove();balls.delete(i);
}
function enter(i,wish,index){
 const taken=new Set([...balls.values()].map(item=>item.design));
 let design=wish.charm??(index%shapeCount);
 if(!window.winter.live&&placement?.wish!==wish){
  if(placement)taken.add(placement.wish.charm);
  while(taken.has(design))design=(design+1)%shapeCount;
 }
 wish.charm=design;
 const ball=ornament(design),button=document.createElement('button');
 if(!ball.material.map)ball.material.addEventListener('painted',invalidate);
 ball.position.copy(hooks[i].position);
 button.setAttribute('aria-label',ball.name+' · Желание № '+wish.id+' · '+wish.name+', '+wish.city);
 const open=()=>{
  if(placement&&!placement.hung)return;
  const rect=button.getBoundingClientRect();
  const p=ball.getWorldPosition(new T.Vector3()).applyMatrix4(camera.matrixWorldInverse);
  const origin={
   x:rect.x+rect.width/2,y:rect.y+rect.height/2,
   unit:height*camera.projectionMatrix.elements[5]/(-2*p.z),
   yaw:ball.rotation.y+tree.rotation.y+Math.atan2(p.x,-p.z),
   pitch:Math.atan2(-p.y,-p.z)-camera.rotation.x,
   roll:ball.rotation.z,
  };
  velocity=0;
  // Leave the branch empty behind the travelling ornament. The normal
  // frame loop resumes with the ornament in place once the dialog closes.
  ball.visible=false;
  renderer.render(scene,camera);
  ball.visible=true;
  dirty=true;
  window.winter.openWish(wish,origin);
 };
 button.onclick=open;
 overlay.append(button);tree.add(ball);balls.set(i,{ball,button,design,open});
}
let placement;
const smooth=(x,a,b)=>T.MathUtils.smoothstep(x,a,b);
function turnTo(wish,focus=false){
 // Bring a new branch out from the far side at a comfortable viewing height.
 const start=tree.rotation.y;
 const score=h=>Math.cos(start+h.a)+.13*Math.abs(h.position.y-5);
 const hook=hooks.reduce((best,h,i)=>score(h)<score(hooks[best])?i:best,0);
 const a=start+hooks[hook].a;
 const turn=Math.atan2(-Math.sin(a),Math.cos(a));
 placement={wish,hook,start,turn,elapsed:0,hung:false,focus};
 velocity=swing=swingSpeed=0;
 drag=null;dirty=true;
}
window.addEventListener('winter-created',({detail})=>turnTo(detail));
window.addEventListener('winter-route',()=>{
 if(placement?.baseScale)balls.get(placement.hook)?.ball.scale.setScalar(placement.baseScale);
 placement=null;dirty=true;
});
function followLink(){
 const wish=window.winter.target;
 window.winter.target=null;
 if(wish)turnTo(wish,true);
}

function placeOrnament(ball,t){
 const land=smooth(t,1610,2480);
 const rise=smooth(t,1140,1690);
 const seconds=Math.max(0,t-2480)/1000;
 const sway=.22*Math.exp(-3.4*seconds)*Math.sin(10*seconds);
 const scale=rise*(2.12-1.12*land);
 ball.scale.setScalar(placement.baseScale*scale);
 ball.rotation.y+=(1-land)*(.6-1.6*rise+smooth(t,1530,2130));
 ball.rotation.z=-.14*(1-land)+sway;
 // Work in camera-facing axes so the toy approaches in front of the needles.
 const x=(1-land)*(.65-.9*rise)+.71*Math.sin(sway);
 const z=(1-land)*2.45;
 const a=tree.rotation.y;
 ball.position.x+=x*Math.cos(a)-z*Math.sin(a);
 ball.position.z+=x*Math.sin(a)+z*Math.cos(a);
 ball.position.y+=(1-land)*(1.4+.65*rise)+.71*(1-Math.cos(sway));
}

function sparkle([x,y,z],t){
 const size=height*camera.projectionMatrix.elements[5]/(2*(camera.position.z-z));
 ctx.save();
 ctx.globalCompositeOperation='lighter';
 for(let i=0;i<32;i++){
  const p=(t-(i<12?1190:2370)-(i*71%250))/810;
  if(p<=0||p>=1)continue;
  const angle=i*2.4, r=size*(.38+(.54+i%5*.12)*Math.sqrt(p));
  const u=x+r*Math.cos(angle),v=y+r*Math.sin(angle)+size*(p*p*.53-.35);
  const s=size*(.06+i%4*.026)*Math.sin(Math.PI*p);
  ctx.globalAlpha=.9*Math.sin(Math.PI*p);
  ctx.drawImage(glow,u-s*2,v-s*2,s*4,s*4);
  ctx.fillStyle='#fff4be';
  ctx.fillRect(u-.6,v-s,1.2,s*2);ctx.fillRect(u-s,v-.6,s*2,1.2);
 }
 ctx.restore();
}
window.addEventListener('winter-reload',()=>{
 for(const i of balls.keys())leave(i);
 stream.visible.clear();placement=null;dirty=true;
});
window.addEventListener('winter-refresh',()=>{dirty=true});
new ResizeObserver(()=>{
 width=stage.clientWidth;height=stage.clientHeight;
 if(!width||!height)return;
 const mobile=matchMedia('(max-width:850px)').matches;
 cx=width*(mobile?.5:.7);
 const dpr=Math.min(devicePixelRatio,2);
 renderer.setPixelRatio(dpr);renderer.setSize(width,height,false);
 fx.width=width*dpr;fx.height=height*dpr;ctx.setTransform(dpr,0,0,dpr,0,0);
 camera.fov=2*Math.atan(Math.max(11.98,8.86*height/(width*(mobile?1:.58)))/44)*180/Math.PI;
 camera.setViewOffset(width,height,width*.5-cx,height*.045,width,height);
 dirty=true;
}).observe(stage);

function project(p){
 point.copy(p).applyMatrix4(tree.matrixWorld);
 const z=point.z;
 point.project(camera);
 return [(1+point.x)*width/2,(1-point.y)*height/2,z];
}
const glow=document.createElement('canvas');glow.width=glow.height=128;
const g=glow.getContext('2d'),gradient=g.createRadialGradient(64,64,0,64,64,64);
for(const [t,col] of [[0,'#ffffff'],[.09,'#fffada'],[.17,'#ffcd69ed'],[.32,'#ffb33475'],[.67,'#ff951325'],[1,'#ff950000']])gradient.addColorStop(t,col);
g.fillStyle=gradient;g.fillRect(0,0,128,128);
let projected=[],last=0;
let swing=0,swingSpeed=0;
function frame(time){
 requestAnimationFrame(frame);
 if(document.getElementById("modal").open)return;
 if(!height||!width||(!placement&&!dirty&&!velocity&&(reduced.matches||time-last<41)))return;
 const dt=Math.min(45,time-last);last=time;
 if(placement&&!placement.focus&&placement.wish.state!=='waiting')placement=null;
 if(placement){
  const p=placement;
  p.elapsed=reduced.matches?4000:p.elapsed+dt;
  tree.rotation.y=p.start+p.turn*smooth(p.elapsed,80,p.focus?1400:1560);
  dirty=true;
 }
 if(velocity){
  tree.rotation.y+=velocity*dt;velocity*=Math.exp(-dt/135);
  if(Math.abs(velocity)<.00012)velocity=0;
  dirty=true;
 }
 breeze.value.set(time*.001,reduced.matches?0:.8+.2*Math.sin(time*.00093));
 if(!reduced.matches){
  const step=dt*.001;
  swingSpeed-=(swing*42+swingSpeed*3.7)*step;
  swing+=swingSpeed*step;
  dirty=true;
 }
 if(dirty){
  stream.update(hooks,tree.rotation.y,leave,enter,placement);
  topper.rotation.y=-tree.rotation.y+.37*Math.sin(tree.rotation.y);
  for(const [i,{ball}] of balls){
   const angle=tree.rotation.y+hooks[i].a;
   ball.rotation.order='YXZ';
   ball.rotation.y=-tree.rotation.y+ball.userData.yaw*Math.sin(angle)+swing*.6;
   ball.rotation.z=reduced.matches?0:swing;
   const reveal=T.MathUtils.smoothstep(Math.cos(angle),0,.36);
   ball.position.copy(hooks[i].position);
   const distance=.76+.24*reveal-.044*Math.sin(angle)**2;
   ball.position.x*=distance;ball.position.z*=distance;
   // Move the centre along the pendulum arc around the hanging thread.
   const offset=.71*Math.sin(ball.rotation.z);
   ball.position.x+=offset*Math.cos(ball.rotation.y);
   ball.position.z-=offset*Math.sin(ball.rotation.y);
   ball.position.y+=.71*(1-Math.cos(ball.rotation.z));
   if(i===placement?.hook&&!placement.focus){
    placement.baseScale??=ball.scale.x;
    placeOrnament(ball,placement.elapsed);
   }
  }
  renderer.render(scene,camera);
  const silhouettes=[];
  for(const {ball,button} of balls.values()){
   const [x,y,z]=project(ball.position);
   button.hidden=z<.15||ball.scale.x===0;
   const size=height*camera.projectionMatrix.elements[5]/(2*(camera.position.z-z));
   silhouettes.push([x,y,z,size*.52]);
   button.style.transform='translate('+x+'px,'+y+'px) scale('+Math.max(1,size/44)+')';
   button.style.zIndex=Math.round(z*10)+1;
  }
  projected=lights.map(project).filter(([x,y,z])=>z>.32&&
   !silhouettes.some(([u,v,depth,r])=>depth>z&&(u-x)**2+(v-y)**2<r*r));
  const [x,y]=project(new T.Vector3(0,9.71,0));
  projected.push([x,y,1,3]);
  dirty=false;
 }
 ctx.clearRect(0,0,width,height);
 ctx.fillStyle='#fffbec';
 for(const [u,v,s] of stars){
  ctx.globalAlpha=.12+.48*s;
  ctx.beginPath();ctx.arc(cx+(u-.5)*Math.min(width,height*1.14)+Math.sin(time*.0004+v*60)*9,
    (height*v+time*.015*(.4+s))%height,.4+s**3*1.9,0,Math.PI*2);ctx.fill();
 }
 for(const [x,y,z,factor=1] of projected){
  const pulse=.78+.22*Math.sin(time*.002+x*.24+y);
  const r=Math.min(height,width)*.037*pulse*factor;
  ctx.globalAlpha=pulse*Math.min(1,z*1.6);
  ctx.drawImage(glow,x-r,y-r,r*2,r*2);
 }
 if(placement){
  const item=balls.get(placement.hook);
  if(placement.focus){
   const t=placement.elapsed;
   if(item&&t>1060&&!reduced.matches)sparkle(project(item.ball.position),t+130);
   if(item&&t>=1500&&(item.ball.material.map||t>=3200)){
    placement=null;
    item.open();
   }
   return;
  }
  if(item&&!reduced.matches)sparkle(project(item.ball.position),placement.elapsed);
  if(!placement.hung&&placement.elapsed>=2480){
   placement.hung=true;
   window.dispatchEvent(new Event('winter-hung'));
  }
  if(placement.elapsed>=3650){placement=null;dirty=true}
 }
}
window.winter.treeReady=true;
window.addEventListener('winter-focus',followLink);
followLink();
requestAnimationFrame(frame);
stage.onpointerdown=e=>{
 if(!e.isPrimary||placement&&!placement.hung)return;
 placement=null;
 swiped=false;velocity=0;drag={start:e.clientX,x:e.clientX,time:e.timeStamp,speed:0};
 // Move capture to the stage once dragging, so removing a hook cannot end a swipe.
};
stage.onpointermove=e=>{
 if(!drag||!e.isPrimary)return;
 if(!e.buttons){drag=null;return}
 if(!swiped&&Math.abs(e.clientX-drag.start)>6){stage.setPointerCapture(e.pointerId);swiped=true}
 if(!swiped)return;
 const delta=(e.clientX-drag.x)*4.6/Math.min(width,height);
 tree.rotation.y+=delta;dirty=true;
 swingSpeed=T.MathUtils.clamp(swingSpeed-delta*2.4,-1.55,1.55);
 drag.speed=delta/Math.max(10,e.timeStamp-drag.time);
 drag.x=e.clientX;drag.time=e.timeStamp;
};
stage.onpointerup=e=>{
 if(drag&&swiped&&!reduced.matches&&e.timeStamp-drag.time<90)velocity=T.MathUtils.clamp(drag.speed,-.005,.005);
 drag=null;
};
stage.onpointercancel=stage.onlostpointercapture=()=>drag=null;
stage.addEventListener('click',e=>{if(swiped&&e.detail)e.stopPropagation()},true);
canvas.onkeydown=e=>{
 if(placement)return;
 if(['ArrowLeft','ArrowRight'].includes(e.key)){
  e.preventDefault();tree.rotation.y+=e.key==='ArrowRight'?.45:-.45;dirty=true;
 }
};
