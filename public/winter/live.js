import * as view from './ui.js';
import {explore} from './explore.js';
import {createFlow} from './create.js';
import {share} from './share.js';
import {mountOrnament,returnOrnament} from './viewer.js';
import '../presence.js';

window.vnolPresence();

const {$,esc,num,title,icon,art,sheet,modal,notice,summary,status}=view;
let state={},wishes=[],current,base='#feed',own,user;
const ui={...view,live:true,all:()=>wishes,user:()=>user,free:()=>state.free,canPay:()=>state.pay,publish,hashFor:w=>'#wish-'+w.id};
const creator=createFlow(ui),pages=explore(ui);
const btn=(action,text,kind='primary')=>`<button type="button" class="btn ${kind}" data-action="${action}">${text}</button>`;
const submit=(id,text)=>`<button type="submit" class="btn primary" form="${id}">${text}</button>`;
const label=w=>'Желание № '+num(w.id);
const main=$('.publish'),initial=main.innerHTML;

async function api(path,body){
 const r=await fetch('/api/'+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
 const data=await r.json();
 if(!r.ok)throw Object.assign(Error(data.error||'Не удалось выполнить запрос'),{priceChanged:data.priceChanged});
 return data;
}
async function run(fn){
 try{await fn()}catch(err){notice(err.message||'Нет связи с сервером')}
}
function bind(id,action){
 const form=$('#'+id);
 form.onsubmit=e=>{
  e.preventDefault();
  const button=$(`button[form="${id}"]`);
  if(button.disabled)return;
  button.disabled=true;
  run(()=>action(Object.fromEntries(new FormData(form)))).finally(()=>button.disabled=false);
 };
}
function source(i,seen,exclude){
 for(let j=0;j<wishes.length;j++){
  const w=wishes[(i+j)%wishes.length];
  if(w!==exclude&&!seen.has(w)&&w.state==='waiting')return w;
 }
}
source.live=true;
window.winter={live:true,source,openWish};
const randomBox=$('.random-wish'),randomOpen=$('.random-open'),randomMore=$('.random-more');
const intro=$('.copy p'),originalIntro=intro.innerHTML;
let featured;
function pickWish(){
 const options=wishes.filter(w=>!w.mine&&w.state==='waiting');
 const rest=options.filter(w=>w!==featured);
 featured=rest[Math.floor(Math.random()*rest.length)]||options[0];
 intro.innerHTML=state.free?'Первое желание на всей ёлке — бесплатно. <br>Каждое следующее — 50 ₽.':options.length?originalIntro:!wishes.length?'На ёлке пока нет желаний.':'Сейчас все желания нашли Санту.';
 randomBox.hidden=!featured;
 randomMore.hidden=options.length<2;
 if(featured)randomOpen.innerHTML=art(featured)+`<span><small>${esc(featured.name)} · ${esc(featured.city)}</small><strong>${esc(title(featured))}</strong></span>`;
}
randomOpen.onclick=()=>openWish(featured);
randomMore.innerHTML=icon('shuffle');
randomMore.onclick=pickWish;
async function load(){
 state=await api('winter');
 user=state.user;
 wishes=state.wishes;
 own=wishes.find(w=>w.mine);
 main.innerHTML=own?`${icon('sparkles')} Моё желание <span>№ ${num(own.id)}</span>`:state.pending?'Проверить оплату':state.free?initial.replace('50 ₽','0 ₽'):initial;
 $('#total').textContent=wishes.length;
 $('#noun').textContent=({one:'желание',few:'желания'})[new Intl.PluralRules('ru').select(wishes.length)]||'желаний';
 $('#done').textContent=wishes.filter(w=>w.state==='received').length;
 $('#waiting').textContent=wishes.filter(w=>w.state==='waiting').length;
 $('.hint').hidden=!wishes.some(w=>w.state==='waiting');
 $('.top aside [data-action=account]').classList.toggle('busy',!!own||state.pending||wishes.some(w=>w.gift));
 pickWish();
 window.dispatchEvent(new Event('winter-reload'));
 if(base==='#list')pages.list();
 if(base==='#stats')pages.stats();
}
function close(){
 if(!returnOrnament())modal.close();
 if(location.hash.startsWith('#wish-'))history.replaceState(null,'',base);
}
function route(){
 modal.close();
 window.dispatchEvent(new Event('winter-route'));
 base=['#list','#stats'].includes(location.hash)?location.hash:'#feed';
 document.querySelectorAll('.top nav a').forEach(a=>{const on=a.getAttribute('href')===base;if(on)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current')});
 $('#home').hidden=base!=='#feed';
 $('#content').replaceChildren();
 if(base==='#list')pages.list();
 if(base==='#stats')pages.stats();
 window.scrollTo(0,0);
 if(location.hash.startsWith('#wish-')){
  const w=wishes.find(w=>w.id===Number(location.hash.slice(6)));
  if(!w)return notice('Желание не найдено');
  if(!window.winter.treeReady)return openWish(w);
  window.winter.target=w;
  window.dispatchEvent(new Event('winter-focus'));
 }
}
function select(id){openWish(wishes.find(w=>w.id===Number(id)))}
function openWish(w,origin){
 if(!w)return notice('Желание не найдено');
 current=w;
 history.replaceState(null,'',ui.hashFor(w));
 const gift=w.gift;
 const actions=w.mine&&w.state==='sent'?btn('receive','Подтвердить получение'):
   gift&&w.state==='reserved'?btn('shipping','Подтвердить отправку')+btn('release','Снять бронь','text'):
   !w.mine&&w.state==='waiting'?btn('reserve','Стать Сантой'):btn('share','Поделиться');
 sheet({label:label(w),title:esc(title(w)),
  tools:`<button class="circle" aria-label="Поделиться" data-action="share">${icon('share')}</button>`,
  hero:`<div class="postcard"><div class="turntable">${art(w)}</div></div>`,
  mount:p=>mountOrnament(p,w.charm,origin),
  body:`<div class="byline">${esc(w.name)} · ${esc(w.city)} <span>${status(w)}</span></div>
  <p class="story">${esc(w.story)}</p>
  ${w.links.length?'<div class="items">'+w.links.map(p=>`<a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">${icon('link')}<span>${esc(p.name)}<small>${esc(p.market)}</small></span>${icon('external')}</a>`).join('')+'</div>':''}
  <p class="delivery-line">${icon('pin')} ${esc(w.carriers.join(' / '))}</p>
  ${gift?.address?`<div class="panel">${esc(gift.carrier)} · ${esc(gift.address)}<small>Бронь до ${new Date(gift.until).toLocaleString('ru-RU')}</small></div>`:''}
  ${w.tracking?`<div class="panel">Отправление ${esc(w.tracking)}<a href="/api/winter/${w.id}/proof">Скачать подтверждение</a></div>`:''}`,
  footer:actions+(wishes.some(v=>v!==w&&v.state==='waiting'&&!v.mine)?btn('next','Другое желание '+icon('shuffle'),'text'):'')});
}
async function mutate(op,data={}){
 const id=current.id;
 await api('winter/'+id+'/'+op,data);
 await load();select(id);
}
function reserve(){
 sheet({title:'Куда отправите подарок?',back:()=>openWish(current),
 body:summary(current)+`<form id="reserve" class="options">${current.carriers.map(c=>`<label><input required name="carrier" type="radio" value="${esc(c)}">${esc(c)}</label>`).join('')}</form>
 <p class="demo-note">Доставку оплачивает Санта. Адрес ПВЗ откроется после бронирования. Без входа бронь доступна только в этом браузере до очистки cookie.</p>`,
 footer:submit('reserve','Забронировать на 48 часов')});
 bind('reserve',data=>mutate('reserve',data));
}
function shipping(){
 sheet({title:'Подтверждение отправки',back:()=>openWish(current),
 body:`<form id="shipment" class="stack"><label class="field">Номер отправления<input required name="tracking" maxlength="80"></label>
 <label class="field">Чек или скриншот до 3 МБ<input type="file" name="file" required accept="image/jpeg,image/png,application/pdf"></label>
 <small>Файл увидит получатель. Скройте персональные данные и коды выдачи.</small></form>`,footer:submit('shipment','Подтвердить отправку')});
 bind('shipment',async({tracking,file})=>{
  if(file.size>3145728)throw Error('Максимальный размер файла — 3 МБ');
  const data=await new Promise((resolve,reject)=>{
   const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);reader.onerror=reject;reader.readAsDataURL(file);
  });
  await mutate('ship',{tracking,file:data});
 });
}
function auth(mode='login',creating=false){
 const reg=mode==='register',forgot=mode==='forgot';
 sheet({title:reg?'Регистрация в «в ноль.»':forgot?'Восстановить пароль':'Войти в «в ноль.»',
 body:`<form id="auth" class="stack">${reg?'<label class="field">Имя<input name="name" required minlength="2" maxlength="30"></label>':''}
 <label class="field">Почта<input required name="email" type="email" autocomplete="email"></label>
 ${forgot?'':`<label class="field">Пароль<input required name="password" type="password" minlength="8" autocomplete="${reg?'new-password':'current-password'}"></label>`}
 ${reg?'<label class="check"><input type="checkbox" required><span>Мне есть 18 лет. Принимаю <a href="/offer" target="_blank">оферту</a></span></label><label class="check"><input type="checkbox" required><span>Согласен на <a href="/consent" target="_blank">обработку данных</a></span></label>':''}</form>`,
 footer:submit('auth',reg?'Создать аккаунт':forgot?'Получить ссылку':'Войти')+`<div class="below">${btn('switch',reg||forgot?'Войти':'Регистрация','text')}${reg||forgot?'':btn('forgot','Забыли пароль?','text')}</div>`});
 $('[data-action=switch]').onclick=()=>auth(reg||forgot?'login':'register',creating);
 if(!reg&&!forgot)$('[data-action=forgot]').onclick=()=>auth('forgot',creating);
 bind('auth',async data=>{
  await api(forgot?'password/forgot':mode,{...data,adult:reg,consent:reg});
  if(forgot){close();return notice('Если почта зарегистрирована, на неё придёт ссылка.')}
  await load();
  if(creating&&(own||state.pending))await check();else if(creating)create();else account();
 });
}
function account(){
 const mine=wishes.filter(w=>w.mine||w.gift);
 if(!user&&!mine.length)return auth();
 sheet({title:user?esc(user.name):'Мои подарки',body:`<div class="stack">
 ${state.pending?btn('check','Проверить оплату','secondary'):''}
 ${mine.map(w=>`<button data-action="select" data-id="${w.id}">${summary(w)}${status(w)}</button>`).join('')}
 ${!own&&!state.pending?btn('create',state.free?'Первое желание · Бесплатно':'Загадать желание · 50 ₽'):''}
 <a href="/">Перейти на «в ноль.»</a></div>`,
 footer:user?btn('logout','Выйти','secondary')+btn('delete','Удалить аккаунт','text'):btn('login','Войти')});
}
function remove(){
 sheet({title:'Удалить аккаунт «в ноль.»?',back:account,description:'Это общий аккаунт. Желание будет удалено, вы потеряете доступ к долгам и истории. Действие необратимо.',
 body:'<form id="remove"><label class="field">Текущий пароль<input name="password" type="password" required></label></form>',footer:submit('remove','Удалить аккаунт навсегда')});
 bind('remove',async data=>{await api('account/delete',data);location.replace('/winter/')});
}
function create(){
 if(!user)return auth('register',true);
 if(own)return openWish(own);
 if(state.pending)return check();
 creator.start();
}
async function publish(data){
 const button=$('.cr-next');
 if(button.disabled)return;
 button.disabled=true;
 try{
  if(state.free){
   await api('winter/free',data);
   creator.reset();
   await load();
   return showPublished();
  }
  const {url}=await api('winter/pay',data);
  location.assign(url);
 }catch(e){
  button.disabled=false;
  if(e.priceChanged){
   try{await load()}catch{return notice('Обновите страницу для проверки цены')}
   if(button.isConnected)creator.start();
  }
  notice(e.message);
 }
}
async function check(){
 if(!user)return auth('login',true);
 await api('winter/status',{});
 await load();
 showPublished();
}
function showPublished(){
 if(own){
  history.replaceState(null,'','/winter/#feed');
  route();
  if(window.winter.treeReady&&own.state==='waiting')window.dispatchEvent(new CustomEvent('winter-created',{detail:own}));
  else openWish(own);
  return;
 }
 if(state.pending)return sheet({title:'Ждём подтверждения банка',description:'Если вы уже оплатили, проверьте статус через минуту. Повторно платить не нужно.',
 footer:btn('check','Проверить статус')+(state.checkout?`<a class="btn secondary" href="${esc(state.checkout)}">Вернуться к оплате · ${state.checkoutPrice} ₽</a>`:'')});
 sheet({title:'Желание не опубликовано',description:'Нет активного заказа. Если деньги списались, обратитесь в поддержку.',footer:btn('create','Создать желание')+btn('legal','Контакты','text')});
}
function search(){
 sheet({title:'Найти желание',body:'<form id="lookup"><label class="field">Номер желания<input required autofocus name="id" inputmode="numeric" pattern="[0-9]+"></label></form>',footer:submit('lookup','Найти')});
 bind('lookup',({id})=>select(id));
}
function legal(){
 sheet({title:'Документы и контакты',body:'<div class="stack"><a href="/winter/terms" target="_blank">Условия публикации, возврат и контакты</a><a href="/offer" target="_blank">Оферта</a><a href="/privacy" target="_blank">Политика конфиденциальности</a><a href="/consent" target="_blank">Обработка данных</a></div>'});
}
const actions={
 create,close,account,login:()=>auth(),delete:remove,check,search,legal,
 logout:async()=>{await api('logout',{});location.replace('/winter/')},
 select:b=>select(b.dataset.id),reserve,release:()=>mutate('release'),shipping,
 receive:()=>sheet({title:'Подарок уже у вас?',description:'После подтверждения мы удалим файл отправки и отметим желание исполненным.',back:()=>openWish(current),footer:btn('received','Да, я получил подарок')}),
 received:()=>mutate('receive'),
 share:()=>share(ui,current,()=>openWish(current)),
 next:()=>{const list=wishes.filter(w=>w!==current&&!w.mine&&w.state==='waiting');openWish(list[Math.floor(Math.random()*list.length)])},
 rules:()=>sheet({title:'Как это работает',body:'<div class="stack"><p>Выберите игрушку и забронируйте желание на 48 часов. Дарить можно без регистрации.</p><p>Закажите подарок в выбранный ПВЗ. Приложите подтверждение отправки и номер заказа. Желание исполнено, когда получатель это подтвердит.</p><p>После входа можно разместить одно желание на аккаунт. Только первое желание на всей ёлке бесплатно. Остальные — по 50 ₽. Подарок не гарантирован.</p></div>',footer:btn('create','Загадать желание')+btn('legal','Условия','text')})
};
document.addEventListener('click',e=>{
 const b=e.target.closest('[data-action]');
 if(b)run(()=>actions[b.dataset.action]?.(b));
});
modal.oncancel=e=>{e.preventDefault();close()};
modal.onclick=e=>{
 if(e.target!==modal)return;
 const r=modal.getBoundingClientRect();
 if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)close();
};
window.addEventListener('winter-hung',()=>notice('Ваше желание на ёлке!'));
window.addEventListener('hashchange',route);
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()});
run(async()=>{
 await load();
 try{await import('./tree.js')}catch(e){console.warn(e);$('.hint').hidden=true}
 route();
 if(new URLSearchParams(location.search).has('pay')){
  history.replaceState(null,'','/winter/#feed');
  await check();
 }
});
