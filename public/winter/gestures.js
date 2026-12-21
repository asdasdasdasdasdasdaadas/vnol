// One capture owner for the whole gesture, even when a branch leaves the screen.
export function treeGestures(stage,{start,move,end,tap}){
 let drag=null;
 function cancel(){drag=null}
 stage.onpointerdown=e=>{
  if(!e.isPrimary||e.button!==0||!start())return;
  drag={id:e.pointerId,x:e.clientX,y:e.clientY,time:e.timeStamp,turned:false,
   target:e.target.closest('button'),slop:e.pointerType==='mouse'?5:10};
  // A touch starts with implicit capture on the canvas or ornament. That
  // element's lostpointercapture bubbles here when capture moves to the stage.
  if(stage.setPointerCapture)stage.setPointerCapture(e.pointerId);
 };
 function update(e){
  const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
  if(!drag.turned){
   if(Math.abs(dx)<=drag.slop||Math.abs(dx)<Math.abs(dy))return;
   drag.turned=true;
  }
  if(!dx)return;
  move(dx,Math.max(10,e.timeStamp-drag.time));
  drag.x=e.clientX;
  drag.time=e.timeStamp;
 }
 stage.onpointermove=e=>{
  if(!drag||drag.id!==e.pointerId)return;
  if(e.pointerType==='mouse'&&!e.buttons)return cancel();
  update(e);
 };
 stage.onpointerup=e=>{
  if(!drag||drag.id!==e.pointerId)return;
  update(e);
  const last=drag;
  cancel();
  if(last.turned)end(e.timeStamp-last.time);
  else if(last.target?.isConnected&&Math.abs(e.clientY-last.y)<=last.slop)tap(last.target);
 };
 stage.onpointercancel=e=>{if(drag?.id===e.pointerId)cancel()};
 stage.onlostpointercapture=e=>{if(e.target===stage&&drag?.id===e.pointerId)cancel()};
 // Pointer taps are handled on release. Retain keyboard and accessibility clicks.
 stage.addEventListener('click',e=>{if(e.detail)e.stopPropagation()},true);
 return cancel;
}
