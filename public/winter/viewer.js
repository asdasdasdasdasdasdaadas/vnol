import * as T from './three.js';
import {lightScene,ornament} from './ornaments.js';

const motion=matchMedia('(prefers-reduced-motion: reduce)');
const TAU=2*Math.PI, frameSize=1.52;
const {clamp,lerp}=T.MathUtils;
let studio,flyBack;

// The whole catalogue uses a single small WebGL canvas. The tree is paused
// behind the dialog, and this scene only renders while the model changes.
function makeStudio(){
 const scene=new T.Scene(),half=frameSize/2;
 const camera=new T.OrthographicCamera(-half,half,half,-half,.1,12);
 camera.position.z=5;
 const renderer=new T.WebGLRenderer({alpha:true,antialias:true});
 renderer.setSize(512,512,false);
 const canvas=renderer.domElement;
 canvas.className='close-up';
 canvas.setAttribute('aria-hidden','true');
 lightScene(scene);
 return {canvas,scene,render:()=>renderer.render(scene,camera)};
}

export function returnOrnament(){
 return flyBack?.()??false;
}

export function mountOrnament(pane,type,origin){
 const modal=pane.closest('dialog'),slot=pane.querySelector('.turntable');
 const scroll=pane.querySelector('.sheet-scroll');
 try{studio??=makeStudio()}catch{return} // Keep the illustration if WebGL is unavailable.
 const {scene,canvas,render}=studio;
 const model=ornament(type);
 scene.add(model);
 const still=slot.querySelector('img');
 const initialWidth=window.innerWidth,initialHeight=window.innerHeight;
 let frame=0,drag,yaw=0,pitch=0,roll=0,closing=false,flying=false;

 function draw(){
  model.rotation.set(pitch,yaw,roll,'YXZ');
  if(!model.material.map)return;
  render();
  still.hidden=true;
  canvas.hidden=false;
 }
 function settled(){
  flying=false;
  canvas.style.cssText='';
  slot.append(canvas);
  slot.classList.add('ready');
  draw();
 }
 function stop(){
  cancelAnimationFrame(frame);
  if(flying&&!closing)settled();
 }
 function orientation(){
  const deg=Math.round((yaw%TAU+TAU)%TAU*360/TAU)%360;
  slot.setAttribute('aria-valuenow',deg);
  slot.setAttribute('aria-valuetext',deg+'°');
 }
 // Animate a live model above the dialog's scroll clip. Coordinates and
 // pixels per world unit come from the exact hook under the pointer.
 function travel(from,to,duration,done){
  const a=yaw,b=pitch,c=roll;
  const target=a+Math.atan2(Math.sin(to.yaw-a),Math.cos(to.yaw-a));
  flying=true;
  modal.append(canvas);
  canvas.style.cssText='position:fixed;top:0;left:0;z-index:6;transform-origin:0 0;width:512px;height:512px';
  const start=performance.now();
  function tick(now){
   const t=clamp((now-start)/duration,0,1);
   const k=1-(1-t)**4*(1+4*t),arc=Math.sin(Math.PI*k);
   const diameter=frameSize*lerp(from.unit,to.unit,k);
   const x=lerp(from.x,to.x,k),y=lerp(from.y,to.y,k)-arc*24;
   canvas.style.transform=`translate3d(${x-diameter/2}px,${y-diameter/2}px,0) scale(${diameter/512})`;
   yaw=lerp(a,target,k)+arc*.36;
   pitch=lerp(b,to.pitch,k);
   roll=lerp(c,to.roll,k)-arc*.055;
   draw();
   if(t<1)frame=requestAnimationFrame(tick);
   else {flying=false;done()}
  }
  tick(start);
 }
 function center(){
  const r=slot.getBoundingClientRect();
  return {x:r.x+r.width/2,y:r.y+r.height/2,unit:r.height,yaw:0,pitch:0,roll:0};
 }

 // Horizontal motion spins around the hanger. A small vertical tilt
 // relaxes on release. Vertical touch gestures can scroll the sheet.
 function coast(speed){
  if(motion.matches){pitch=0;draw();orientation();return}
  let last=performance.now();
  function tick(now){
   const dt=clamp(now-last,0,50);last=now;
   const decay=Math.exp(-dt/185);
   yaw+=speed*185*(1-decay);
   speed*=decay;
   pitch*=Math.exp(-dt/105);
   if(Math.abs(pitch)<.001)pitch=0;
   draw();
   if(Math.abs(speed)>.00009||pitch)frame=requestAnimationFrame(tick);
   else orientation();
  }
  frame=requestAnimationFrame(tick);
 }
 function rotateTo(target){
  if(closing)return;
  stop();
  const angle=yaw,tilt=pitch,start=performance.now();
  function tick(now){
   const k=motion.matches?1:1-(1-clamp((now-start)/285,0,1))**3;
   yaw=lerp(angle,target,k);pitch=tilt*(1-k);
   draw();
   if(k<1)frame=requestAnimationFrame(tick);
   else orientation();
  }
  tick(start);
 }
 slot.setAttribute('role','slider');
 slot.setAttribute('aria-label',model.name+'. Вращайте пальцем или стрелками');
 slot.setAttribute('aria-valuemin','0');
 slot.setAttribute('aria-valuemax','360');
 slot.tabIndex=0;
 slot.onkeydown=e=>{
  const keys={ArrowLeft:-TAU/12,ArrowRight:TAU/12,ArrowUp:TAU/12,ArrowDown:-TAU/12,
   Home:-yaw%TAU,End:TAU-yaw%TAU};
  if(!Object.hasOwn(keys,e.key))return;
  e.preventDefault();
  rotateTo(yaw+keys[e.key]);
 };
 for(const sign of [-1,1]){
  const button=document.createElement('button');
  button.className='turn-arrow';
  button.setAttribute('aria-label',sign<0?'Повернуть игрушку влево':'Повернуть игрушку вправо');
  button.innerHTML='<svg viewBox="0 0 38 26" aria-hidden="true"><path d="M10 4C-2 11 7 19 32 19m-6-6 6 6-7 5"/></svg>';
  button.onclick=()=>rotateTo(yaw+sign*TAU/8);
  slot.parentElement.append(button);
 }
 slot.onpointerdown=e=>{
  if(!e.isPrimary||e.button!==0||closing)return;
  stop();
  slot.setPointerCapture(e.pointerId);
  slot.classList.add('turning');
  drag={id:e.pointerId,x:e.clientX,y:e.clientY,pitch,t:e.timeStamp,speed:0,scale:Math.PI/slot.clientWidth};
 };
 slot.onpointermove=e=>{
  if(!drag||drag.id!==e.pointerId)return;
  const delta=(e.clientX-drag.x)*drag.scale;
  yaw+=delta;
  pitch=clamp(drag.pitch+(e.clientY-drag.y)*drag.scale*.36,-.4,.4);
  drag.speed=lerp(drag.speed,delta/Math.max(8,e.timeStamp-drag.t),.65);
  drag.t=e.timeStamp;drag.x=e.clientX;
  draw();orientation();
 };
 slot.onpointerup=slot.onpointercancel=slot.onlostpointercapture=e=>{
  if(e.type==='lostpointercapture'&&e.target!==slot)return;
  if(!drag||drag.id!==e.pointerId)return;
  const fling=e.type==='pointerup'&&e.timeStamp-drag.t<90?clamp(drag.speed,-.016,.016):0;
  drag=null;
  slot.classList.remove('turning');
  coast(fling);
 };
 canvas.hidden=true;
 model.material.addEventListener('painted',draw);
 orientation();
 if(origin&&!motion.matches&&model.material.map){
  modal.classList.add('from-tree');
  yaw=origin.yaw;pitch=origin.pitch;roll=origin.roll;
  travel(origin,center(),540,settled);
 }else settled();
 const interrupt=()=>{if(flying&&!closing){yaw=pitch=roll=0;stop()}};
 scroll.addEventListener('scroll',interrupt);
 window.addEventListener('resize',interrupt);
 flyBack=()=>{
  if(closing)return true;
  if(!origin||motion.matches||flying||scroll.scrollTop>4||window.innerWidth!==initialWidth||
   window.innerHeight!==initialHeight||!model.material.map)return false;
  closing=true;
  drag=null;
  stop();
  modal.classList.add('to-tree');
  travel(center(),origin,330,()=>modal.close());
  return true;
 };
 return ()=>{
  flyBack=null;
  cancelAnimationFrame(frame);
  drag=null;
  scroll.removeEventListener('scroll',interrupt);
  window.removeEventListener('resize',interrupt);
  model.material.removeEventListener('painted',draw);
  scene.remove(model);
  canvas.remove();
  modal.classList.remove('from-tree','to-tree');
 };
}
