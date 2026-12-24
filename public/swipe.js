'use strict';
(function(root){
 const clamp=(n,lo,hi)=>Math.max(lo,Math.min(hi,n));
 const interact='a,button,input,textarea,select,summary,[contenteditable=true],[role=button],[role=link],[role=slider]';
 const intent=(dx,dy,w,ms,v)=>{
  if(!Number.isFinite(dx+dy+w+ms)||w<=0||Math.abs(dx)<1.07*Math.abs(dy))return null;
  const px=Math.abs(dx),speed=Number.isFinite(v)?(Math.sign(v)===Math.sign(dx)?Math.abs(v):0):ms>0?px/ms:0;
  return px>=clamp(w*.115,40,58)||(px>=19&&speed>=.48)?(dx<0?'skip':'help'):null;
 };
 const stageOf=c=>c.closest?.('.swipe-stage');
 function paint(c,x,y,committed=false,angle=0){
  // The card never chases its own moving hitbox: pointer coordinates are in viewport space.
  c.style.transform='translate3d('+x+'px,'+y+'px,0) rotate('+angle+'deg)';
  const stage=stageOf(c);if(stage){if(Math.abs(x)>1){stage.dataset.gesture=x<0?'skip':'help';stage.dataset.ready=String(committed)}else{delete stage.dataset.gesture;delete stage.dataset.ready}}
 }
 function feedbackOff(c){const stage=stageOf(c);if(stage){delete stage.dataset.gesture;delete stage.dataset.ready}}
 function clear(c){c.classList.remove('dragging','gripped');c.style.removeProperty('transform');c.style.removeProperty('transform-origin');feedbackOff(c)}
 function offset(c){try{const m=new root.DOMMatrix(root.getComputedStyle(c).transform);return [m.m41,m.m42]}catch{return [0,0]}}
 function bind(card,decide,enabled=()=>true){
  card._vnolUnbind?.();let d=null,rAF=0,ignoreClick=false,cleanup=[],timer=0;const now=()=>performance.now();
  function listen(target,name,fn,opts){target.addEventListener(name,fn,opts);cleanup.push(()=>target.removeEventListener(name,fn,opts))}
  const stop=()=>{if(rAF)cancelAnimationFrame(rAF);rAF=0};
  const release=id=>{try{if(card.hasPointerCapture(id))card.releasePointerCapture(id)}catch{}};
  function ignore(){ignoreClick=true;clearTimeout(timer);timer=setTimeout(()=>ignoreClick=false,120)}
  function cancel(){if(d){const id=d.id;d=null;release(id)}stop();clear(card);if(ignoreClick)ignore()}
  function remember(e){const t=now();d.dx=e.clientX-d.x;d.dy=e.clientY-d.y;d.samples.push([t,d.dx]);while(d.samples.length>2&&d.samples[1][0]<t-85)d.samples.shift()}
  function velocity(h){const r=h.samples[0];return (h.dx-r[1])/Math.max(1,now()-r[0])}
  function show(h){const x=h.baseX+h.dx,y=h.baseY+(h.touch?h.dy*.19:h.dy);paint(card,x,y,!!intent(h.dx,h.dy,h.w,now()-h.start,velocity(h)))}
  function move(e){if(!d||d.id!==e.pointerId)return;if(!enabled()){cancel();return}
   if(!d.touch&&e.buttons===0){finish(e);return} // defensive recovery if mouse-up was outside the window
   const seq=typeof e.getCoalescedEvents==='function'?e.getCoalescedEvents():[];remember(seq.length?seq[seq.length-1]:e);
   if(d.touch&&!d.active){if(Math.abs(d.dy)>7&&Math.abs(d.dy)>1.3*Math.abs(d.dx)){cancel();return}if(Math.abs(d.dx)<2)return;d.active=true}
   if(Math.abs(d.dx)+Math.abs(d.dy)>2){ignoreClick=true;card.classList.remove('gripped');card.classList.add('dragging')}
   // Mouse is direct-manipulation: update in the actual event. A frame only batches dense touch input.
   if(!d.touch){show(d);return}if(!rAF)rAF=requestAnimationFrame(()=>{rAF=0;if(d)show(d)})
  }
  function finish(e){if(!d||e.pointerId!==d.id)return;remember(e);const h=d,choice=h.active&&enabled()?intent(h.dx,h.dy,h.w,now()-h.start,velocity(h)):null;
   d=null;release(h.id);stop();if(choice){show(h);card.classList.remove('gripped');if(choice==='skip'){feedbackOff(card);card.classList.add('dragging');decide(choice)}else{clear(card);decide(choice)}}else clear(card);
   if(ignoreClick)ignore()
  }
  listen(card,'pointerdown',e=>{
   if(!e.isPrimary){cancel();return}
   if(d||e.button!==0||!enabled()||e.target.closest?.(interact))return;
   const touch=e.pointerType==='touch'||e.pointerType==='pen';if(touch&&(e.clientX<16||e.clientX>root.innerWidth-16))return;
   if(!touch)e.preventDefault();
   const [baseX,baseY]=offset(card),t=now();stageOf(card)?._wheelInterrupt?.();
   d={id:e.pointerId,x:e.clientX,y:e.clientY,dx:0,dy:0,w:card.clientWidth,start:t,samples:[[t,0]],active:!touch,touch,baseX,baseY};
   // Immediately freeze the exact currently rendered position and capture. No dead zone.
   card.classList.add('dragging','gripped');paint(card,baseX,baseY);
   try{card.setPointerCapture(e.pointerId)}catch{}
  });
  // Root capture listens even if the pointer leaves the moving card (or capture is unavailable).
  listen(root,'pointermove',move,{passive:true,capture:true});listen(root,'pointerup',finish,true);listen(root,'pointercancel',cancel,true);
  // Fallback supports constrained WebViews and unit fixtures; stop double accounting in browsers.
  listen(card,'lostpointercapture',e=>{if(d?.id===e.pointerId)cancel()});
  listen(root,'pointerdown',e=>{if(d&&!e.isPrimary)cancel()},true);
  listen(card,'click',e=>{if(ignoreClick&&!e.target.closest?.(interact)){ignoreClick=false;e.preventDefault();e.stopPropagation()}},true);
  listen(root,'blur',cancel);listen(root,'pagehide',cancel);
  card._vnolCancel=cancel;card._vnolPointer=()=>!!d;
  card._vnolUnbind=()=>{cancel();clearTimeout(timer);cleanup.forEach(fn=>fn());delete card._vnolUnbind;delete card._vnolPointer;delete card._vnolCancel};
  return card._vnolUnbind
 }
 function bindTrackpad(stage,active,decide){
  // Capture globally, not on the card: the wheel can be over blank space, header or footer.
  if(stage._wheelUnbind)return stage._wheelUnbind;
  let from=null,dx=0,dy=0,start=0,last=0,width=0,locked=false,timer=0,frame=0;
  const reset=()=>{clearTimeout(timer);if(frame)cancelAnimationFrame(frame);frame=0;if(from?.isConnected&&!from._vnolPointer?.())clear(from);from=null;dx=0;dy=0;locked=false};
  function show(){if(from?.isConnected)paint(from,dx,0,Math.abs(dx)>=clamp(width*.11,40,54))}
  function choose(){if(!from||locked)return;const ms=Math.max(1,performance.now()-start),choice=intent(dx,dy,width,ms);if(!choice){reset();return}const old=from;locked=true;show();from=null;if(choice==='skip'){feedbackOff(old);old.classList.add('dragging')}else clear(old);decide(old,choice)}
  function idle(){if(locked)reset();else{choose();if(locked)timer=setTimeout(reset,310)}}
  const doc=root.document;
  function wheel(e){
   if(!stage.isConnected||!doc?.body?.classList.contains('swipe-home')||doc.querySelector('dialog[open]')||e.ctrlKey||e.metaKey||e.altKey)return;
   const unit=e.deltaMode===1?16:e.deltaMode===2?stage.clientWidth:1;
   let x=e.deltaX*unit,y=e.deltaY*unit;if(e.shiftKey&&Math.abs(x)<.1){x=y;y=0}
   const target=e.target;
   // Vertical scrolling, text fields, pinch-to-zoom, and dialogs remain native.
   if(Math.abs(x)<1.18*Math.abs(y)||Math.abs(x)<.12)return;
   if(!locked&&target.closest?.(interact+',dialog,[data-native-scroll]')){if(from)reset();return}
   if(locked){e.preventDefault();clearTimeout(timer);timer=setTimeout(reset,310);return}
   const card=active();if(!card||card._vnolPointer?.()||card.classList.contains('dragging')&&card!==from)return;
   const t=performance.now();if(from&&(from!==card||t-last>270))reset();
   if(!from){from=card;width=card.clientWidth;start=t;dx=0;dy=0}
   last=t;e.preventDefault();dx-=x;dy+=y;from.classList.add('dragging');
   if(!frame)frame=requestAnimationFrame(()=>{frame=0;show()});
   clearTimeout(timer);
   if(Math.abs(dx)>=clamp(width*.11,44,60))choose();
   timer=setTimeout(idle,locked?310:110)
  }
  root.addEventListener('wheel',wheel,{capture:true,passive:false});
  root.addEventListener('blur',reset);stage._wheelInterrupt=()=>{if(from&&!locked)reset()};stage._wheelUnbind=()=>{reset();root.removeEventListener('wheel',wheel,true);root.removeEventListener('blur',reset);delete stage._wheelUnbind;delete stage._wheelInterrupt};
  return stage._wheelUnbind
 }
 const api={intent,bind,bindTrackpad};if(typeof module!=='undefined')module.exports=api;else root.VNOLSwipe=api;
})(typeof window!=='undefined'?window:globalThis);
