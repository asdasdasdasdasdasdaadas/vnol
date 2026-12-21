const paths = {
  arrow:'M4 12h16m-7-7 7 7-7 7',
  chevron:'m9 5 7 7-7 7',
  back:'M20 12H4m7-7-7 7 7 7',
  plus:'M4 12h16M12 4v16',
  check:'m4 12 5 5L20 6',
  close:'M5 5l14 14M19 5 5 19',
  gift:'M3 8h18v4H3zM5 12v9h14v-9M12 8v13M12 8S4 9 5 5s6-2 7 3c1-5 6-7 7-3s-7 3-7 3Z',
  pin:'M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 0 1 16 0ZM15 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  link:'m9 15 6-6m-5.5-2 3-3a5.3 5.3 0 0 1 7.5 7.5l-3 3m-2.5 2.5-3 3A5.3 5.3 0 0 1 4 12.5l3-3',
  edit:'m15 5 4 4M3 21l5-1L21 7l-4-4L4 16z',
  lock:'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 5v2',
  search:'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0Zm-2 5.5 5 5',
  heart:'M12 21S2 15 2 8a5.5 5.5 0 0 1 10-3 5.5 5.5 0 0 1 10 3c0 7-10 13-10 13Z',
  clock:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 6v6l4 2',
  sparkles:'M9 4q1 8 7 9-6 1-7 9-1-8-7-9 6-1 7-9ZM18 2v7m-3.5-3.5h7M19 15v6m-3-3h6',
  copy:'M9 9h12v12H9zM15 6V3H3v12h3',
  download:'M12 3v12m-5-5 5 5 5-5M4 15v6h16v-6',
  share:'M12 15V2m-5 5 5-5 5 5M7 10H4v11h16V10h-3',
  external:'M14 4h6v6m0-6L9 15M9 5H4v15h15v-5',
  shuffle:'M3 6h2q3 0 7 6t7 6h2m-3-3 3 3-3 3M3 18h2q2 0 4-3m6-6q2-3 4-3h2m-3-3 3 3-3 3',
  eye:'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  hidden:'M3 3l18 18M6 7l-4 5s4 7 10 7q2 0 4-1M10 5c7-1 12 7 12 7l-3 4',
  user:'M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21a8 8 0 0 1 16 0',
  upload:'M12 16V3m-5 5 5-5 5 5M4 16v5h16v-5',
  trash:'M3 6h18m-15 0 1 15h10l1-15M9 6V3h6v3m-5 4v7m4-7v7',
  mail:'M3 5h18v14H3zM3 6l9 7 9-7',
};
export const icon = name => `<svg class="glyph" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
export const $ = (selector,root=document) => root.querySelector(selector);
export const esc = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const num = id => String(id).padStart(4,'0');
export const title = w => w.title.trim().replace(/\s+/g,' ');
export const status = w => ({received:'Подарок получен',sent:'В пути',waiting:'Ждёт Санту',reserved:'Санта нашёлся'})[w.state];
export const art = w => `<img alt="" src="/winter/charms/${w.charm ?? w.id%18}.webp" width="128" height="128">`;
export const demo = text => `<p class="demo-note">${esc(text)}</p>`;
export const modal = $('#modal');
const pane = $('#modal-content');
let noticeTimer;
export function notice(text){
  const target = modal.open ? $('.notice',modal) : $('#toast');
  clearTimeout(noticeTimer);
  for(const el of document.querySelectorAll('.notice'))el.classList.remove('show');
  target.textContent=text;
  target.classList.add('show');
  noticeTimer=setTimeout(()=>target.classList.remove('show'),2800);
}
let unmount;
function clearSheet(){
  unmount?.();
  unmount=null;
}
modal.addEventListener('close',()=>{if(!modal.open)clearSheet()});
export function sheet({label='Ёлка желаний',title,description,body='',footer='',back,hero,tools='',mount}){
  clearSheet();
  $('.notice',modal).classList.remove('show');
  modal.classList.toggle('is-letter',!!hero);
  pane.innerHTML=`
   <div class="sheet-nav">
     ${back?`<button class="circle" aria-label="Назад" data-back>${icon('back')}</button>`:''}
     <span>${label}</span>
     ${tools}<button class="circle" aria-label="Закрыть" data-action="close">${icon('close')}</button>
   </div>
   <div class="sheet-scroll">
    ${hero||''}
    <div class="sheet-main">
     <h2 id="modal-title" tabindex="-1">${title}</h2>
     ${description?`<p class="description">${description}</p>`:''}
     ${body}
    </div>
   </div>
   ${footer?`<div class="sheet-foot">${footer}</div>`:''}`;
  if(back)$('[data-back]',pane).onclick=back;
  if(!modal.open)modal.showModal();
  // Keep the keyboard closed on phones unless a screen explicitly asks for it.
  ($('[autofocus]',pane)||$('#modal-title')).focus({preventScroll:true});
  const scroll=$('.sheet-scroll',pane);
  scroll.scrollTop=0;
  if(hero)scroll.onscroll=()=>$('.sheet-nav',pane).classList.toggle('scrolled',scroll.scrollTop>44);
  unmount=mount?.(pane);
}
export function summary(w){
  return `<div class="summary">${art(w)}<div><strong>${esc(title(w))}</strong><small>${esc(w.name)} · ${esc(w.city)} · № ${num(w.id)}</small></div></div>`;
}
