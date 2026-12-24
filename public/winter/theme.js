'use strict';
// Local UI preference, no remotely hosted script, no account data.
(function(){
 const root=document.documentElement;
 const media=matchMedia('(prefers-color-scheme: dark)');
 let saved='';try{saved=localStorage.getItem('vnol-theme')||'';}catch{}
 const sun='<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42m0-14.14-1.42 1.42m-11.3 11.3-1.42 1.42"/></svg>';
 const moon='<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.9 14.4A9.1 9.1 0 0 1 9.6 3.1a9 9 0 1 0 11.3 11.3Z"/></svg>';
 function apply(value){root.dataset.theme=value;const m=document.querySelector('meta[name=theme-color]');if(m)m.content=value==='dark'?'#000000':'#f5f5f7';const b=document.getElementById('themeSwitch');if(!b)return;const d=value==='dark';b.innerHTML=d?sun:moon;b.setAttribute('aria-label','Тёмная тема');b.setAttribute('aria-pressed',String(d));b.title=d?'Включить светлую тему':'Включить тёмную тему';}
 const initial=()=> saved==='light'||saved==='dark'?saved:media.matches?'dark':'light';
 apply(initial());
 document.addEventListener('DOMContentLoaded',()=>{apply(initial());const b=document.getElementById('themeSwitch');if(!b)return;b.addEventListener('click',()=>{saved=root.dataset.theme==='dark'?'light':'dark';try{localStorage.setItem('vnol-theme',saved);}catch{}apply(saved);b.classList.remove('theme-turn');void b.offsetWidth;b.classList.add('theme-turn');});});
 media.addEventListener?.('change',()=>{if(!saved)apply(initial());});
})();
;(()=>{const root=document.documentElement,v=window.visualViewport;
  let raf=0,last=0;
  function size(){raf=0;const h=Math.round(v?v.height:innerHeight);if(v&&v.scale!==1)return;if(h===last)return;last=h;
    if(!window.CSS||!CSS.supports('height:100dvh'))root.style.setProperty('--vnol-visible-height',h+'px');
    root.style.setProperty('--sheet-space',h+'px');
  }
  function queue(){if(!raf)raf=requestAnimationFrame(size)}size();(v||window).addEventListener('resize',queue,{passive:true});
})();
