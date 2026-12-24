import * as view from './ui.js';
import {wishes,products} from './examples.js';
import {demoWish} from './stream.js';
import {explore} from './explore.js';
import {createFlow} from './create.js';
import {share} from './share.js';
import {mountOrnament,returnOrnament} from './viewer.js';
import {wishHash,readShared} from './wish-link.js';

const {$,esc,num,title,icon,art,sheet,modal,notice,summary,demo,status}=view;
let user=null,own=null,base='#feed',current,active,authDone;
const gifts=new Map();
const publishButton=$('.publish'),publishLabel=publishButton.innerHTML;
const initial=wishes.length;
const shapes=[13,1,0,3,14,2,15,4,7,8,16,12,17,6,5,10,9,11];
wishes.forEach((w,i)=>w.charm=shapes[i]);
let serial=0;
const append=()=>{
 while(wishes.some(w=>w.id===3000+serial))serial++;
 wishes.push({...demoWish(serial),charm:shapes[(initial+serial)%shapes.length]});
 serial++;
};
for(let i=0;i<115;i++)append();
const all=()=>own?[own,...wishes]:wishes;
const hashFor=w=>wishHash(w,w.links??products);
const ui={...view,select,all,user:()=>user,publish,hashFor};
const pages=explore(ui),creator=createFlow(ui);
const btn=(action,text,kind='primary')=>`<button type="button" class="btn ${kind}" data-action="${action}">${text}</button>`;
const submit=(id,text)=>`<button class="btn primary" type="submit" form="${id}">${text}</button>`;
const label=w=>'Желание № '+num(w.id);
const admin=()=>demo('Демо · Данные остаются в этой вкладке до перезагрузки.');
window.winter={openWish,source(i){if(i===wishes.length){append();totals()}return wishes[i]}};
const randomBox=$('.random-wish'),randomOpen=$('.random-open'),randomMore=$('.random-more');
let featured;
function pickWish(){
 const available=wishes.filter(w=>w.state==='waiting');
 const others=available.filter(w=>w!==featured&&w.title!==featured?.title);
 const pool=others.length?others:available.filter(w=>w!==featured);
 featured=pool[Math.floor(Math.random()*pool.length)]??available[0];
 randomBox.hidden=!featured;
 randomMore.hidden=available.length<2;
 if(!featured)return;
 randomOpen.innerHTML=art(featured)+`<span><small>${esc(featured.name)} · ${esc(featured.city)}</small><strong>${esc(title(featured))}</strong></span>`;
}
randomOpen.onclick=()=>select(featured.id);
randomMore.innerHTML=icon('shuffle');
randomMore.onclick=pickWish;
function totals(){
 const rows=all(),n=rows.length;
 $('#noun').textContent=({one:'желание',few:'желания'})[new Intl.PluralRules('ru').select(n)]||'желаний';
 $('#total').textContent=n;
 $('#done').textContent=rows.filter(w=>w.state==='received').length;
 $('#waiting').textContent=rows.filter(w=>w.state==='waiting').length;
 $('.top aside [data-action=account]').classList.toggle('busy',!!gifts.size||!!own);
}
function update(){
 totals();
 if(featured?.state!=='waiting')pickWish();
 publishButton.innerHTML=own?`${icon('sparkles')} Моё желание <span>№ ${num(own.id)}</span>`:publishLabel;
 if(base==='#list')pages.list();
 if(base==='#stats')pages.stats();
 window.dispatchEvent(new Event('winter-refresh'));
}
function close(){
 if(!returnOrnament())modal.close();
 if(location.hash.startsWith('#wish-'))history.replaceState(null,'',base);
}
function route(){
 window.winter.target=null;
 window.dispatchEvent(new Event('winter-route'));
 modal.close();
 const hash=location.hash;
 base=['#list','#stats'].includes(hash)?hash:'#feed';
 document.querySelectorAll('.top nav a').forEach(a=>{const on=a.getAttribute('href')===base;if(on)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current')});
 $('#home').hidden=base!=='#feed';
 $('#content').replaceChildren();
 update();
 if(hash.startsWith('#wish-')){
  const id=Number(hash.slice(6));
  if(Number.isSafeInteger(id)&&id>=3000&&id<103000&&!all().some(w=>w.id===id)){
   const w=demoWish(id-3000);
   w.charm=shapes[(initial+id-3000)%shapes.length];
   wishes.push(w);
   totals();
  }
  let wish=all().find(w=>w.id===id);
  if(hash.startsWith('#wish-2027~'))wish=own&&hashFor(own)===hash?own:readShared(hash);
  if(!wish)return notice('Желание не найдено. Проверьте ссылку.');
  window.winter.target=wish;
  window.dispatchEvent(new Event('winter-focus'));
  // A link still opens the card if WebGL could not start.
  const fallback=()=>{
   if(window.winter.target===wish&&!window.winter.treeReady){
    window.winter.target=null;
    openWish(wish);
   }
  };
  if(document.readyState==='complete')fallback();
  else window.addEventListener('load',fallback,{once:true});
 }
 window.scrollTo(0,0);
}
function select(id,origin){
 openWish(all().find(w=>w.id===Number(id)),origin);
}
function openWish(wish,origin){
 current=wish;
 if(!current)return notice('Такого желания нет в этой демоверсии');
 history.replaceState(null,'',hashFor(current));
 letter(origin);
}
function items(w){
 if(!w.items.length)return '';
 return `<div class="items">${w.items.map(key=>{
 const p=(w.links??products)[key];
 const inner=`${p.image?`<img src="/winter/${p.image}.svg" alt="">`:icon('link')}<span>${esc(p.name)}<small>${esc(p.market)}</small></span><b>${esc(p.price)}</b>`;
 return p.url?`<a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">${inner}${icon('external')}</a>`:`<div>${inner}</div>`;
 }).join('')}</div>`;
}
function letter(origin){
 const w=current,waiting=w.state==='waiting'&&w!==own;
 const action=w===own||w.state==='received'?btn('share',icon('share')+' Поделиться'):waiting?btn('give',icon('gift')+' Стать Сантой'):btn('track','Мой подарок '+icon('arrow'));
 sheet({label:label(w),title:esc(title(w)),
 tools:w===own||w.state==='received'?'':`<button class="circle" aria-label="Поделиться" data-action="share">${icon('share')}</button>`,
 hero:`<div class="postcard"><div class="turntable">${art(w)}</div></div>`,
 mount:pane=>mountOrnament(pane,w.charm??w.id%shapes.length,origin?.unit?origin:null),
 body:`<div class="byline">${esc(w.name)} · ${esc(w.city)} <span>${w===own?'Моё желание':status(w)}</span></div>
 ${w.story?`<p class="story">${esc(w.story)}</p>`:''}
 ${w.state==='received'?'':items(w)+`<div class="delivery-line">${icon('pin')}<span>ПВЗ · ${w.carriers.map(esc).join(' / ')}</span></div>`}`,
 footer:action+`<div class="below">${waiting?'<small>Без регистрации</small>':''}${btn('next','Другое желание '+icon('shuffle'),'text')}</div>`});
}
function next(){
 const options=wishes.filter(w=>w!==current&&w.state==='waiting');
 const different=options.filter(w=>w.charm!==current.charm);
 const pool=different.length?different:options;
 if(pool.length)select(pool[Math.floor(Math.random()*pool.length)].id);
}
const address=(w,c)=>w.city+', '+({'Ozon':'Зимняя ул., 12','СДЭК':'Еловый пер., 8','Wildberries':'ул. Снежная, 5','Яндекс Маркет':'ул. Лесная, 17'})[c];
function give(){
 if(current===own||current.state!=='waiting')return letter();
 const w=current;
 sheet({label:label(w),title:'Куда отправите подарок?',back:letter,
 body:`${summary(w)}<form id="reserve" class="stack">
 <div class="options">${w.carriers.map((c,i)=>`<label><input type="radio" name="carrier" value="${esc(c)}" ${i?'':'checked'}>${esc(c)}</label>`).join('')}</div>
 <p class="muted">${icon('lock')} Адрес пункта выдачи откроется после бронирования. Получатель не увидит ваше имя.</p>
 ${demo('Демо · Бронь можно снять в кабинете. Заказ и доставку вы оплачиваете в магазине.')}</form>`,
 footer:submit('reserve','Забронировать на 48 часов')});
 $('#reserve').onsubmit=e=>{
 e.preventDefault();
 if(w.state!=='waiting')return;
 w.state='reserved';active={wish:w,carrier:new FormData(e.target).get('carrier'),until:Date.now()+172800000};
 gifts.set(w.id,active);update();track();
 };
}
function track(){
 const {wish:w,carrier,until,proof}=active;
 current=w;
 const done=w.state==='received',sent=w.state==='sent';
 const date=new Date(until).toLocaleString('ru-RU',{day:'numeric',month:'long',hour:'2-digit',minute:'2-digit'});
 const steps=['Бронь','Отправка','Получение'];
 sheet({label:label(w),title:done?'Подарок получен!':sent?'Подарок в пути':'Вы — Тайный Санта!',
 back:()=>openWish(w),body:`${summary(w)}
 <div class="progress">${steps.map((text,i)=>`<span class="${i<=(done?2:sent?1:0)?'lit':''}">${text}</span>`).join('')}</div>
 ${done?'<p>Спасибо, что исполнили желание. Подарок учтён в статистике.</p>':sent?`<div class="panel">${esc(carrier)} · № ${esc(proof.tracking)}<br><small>${esc(proof.file)}</small></div>
 <p class="muted">Ждём подтверждения от получателя. Только после этого желание считается исполненным.</p>`:
 `<div class="panel"><span class="eyebrow">Демо-ПВЗ · ${esc(carrier)}</span><strong>${esc(address(w,carrier))}</strong>${btn('copy-address',icon('copy')+' Скопировать адрес','text')}</div>
 ${items(w)}<p class="muted">Бронь до ${date}. Оформите доставку в магазине и подтвердите отправку здесь. Вернуться к брони можно через кабинет.</p>`}
 ${demo('Демо · Адрес вымышленный. Не отправляйте настоящий заказ.')}`,
 footer:done?btn('share-gift','Поделиться радостью'):sent?btn('recipient','Посмотреть как получатель · демо','secondary'):btn('shipping',icon('upload')+' Подтвердить отправку')+btn('cancel','Снять бронь','text')});
}
function shipping(){
 sheet({label:label(active.wish),title:'Подтверждение отправки',back:track,
 body:`<form id="proof" class="stack">
 <label class="field">Номер заказа или отправления<input name="tracking" maxlength="80" required pattern=".*\\S.*" autocomplete="off" placeholder="Например, 1042-27"></label>
 <label class="upload">${icon('upload')}<span>Прикрепить чек или скриншот</span><small>JPG, PNG, WebP или PDF · до 5 МБ</small><input type="file" accept="image/png,image/jpeg,image/webp,application/pdf"></label>
 <p class="muted">Скройте личные данные и коды выдачи. Подтверждение предназначено только для получателя и модератора.</p>
 ${btn('sample','Заполнить примером','secondary')}${demo('Демо · Используйте тестовые данные. Файл никуда не отправляется.')}</form>`,
 footer:submit('proof','Подтвердить отправку')});
 const form=$('#proof'),input=$('input[type=file]',form);
 let file;
 function show(name){file=name;$('.upload span').textContent=name||'Прикрепить чек или скриншот'}
 input.onchange=()=>{
 const f=input.files[0];show('');
 if(!f)return;
 if(!['image/jpeg','image/png','image/webp','application/pdf'].includes(f.type)||!f.size||f.size>5242880){
 input.value='';return notice('Выберите изображение или PDF до 5 МБ');
 }
 show(f.name);
 };
 $('[data-action=sample]',form).onclick=()=>{input.value='';form.elements.tracking.value='1042-27';show('Пример чека.pdf')};
 form.onsubmit=e=>{
 e.preventDefault();
 if(!file)return notice('Приложите подтверждение или заполните пример');
 active.proof={file,tracking:form.elements.tracking.value.trim()};
 active.wish.state='sent';update();track();
 };
}
function recipient(){
 sheet({label:'Демо · Роль получателя',title:'Подарок уже у вас?',back:track,
 body:summary(active.wish)+`<p>Отправление № ${esc(active.proof.tracking)}</p>${demo('В сервисе подтвердить получение сможет только автор желания.')}`,
 footer:btn('received','Да, подарок получен')+btn('problem','Есть проблема','text')});
}
function search(){
 sheet({label:'Ёлка желаний',title:'Найти желание',body:`<form class="row" id="lookup"><input aria-label="Номер желания" inputmode="numeric" placeholder="Номер, например 0142" maxlength="12" required autofocus><button class="btn primary">Найти</button></form><div id="matches" aria-live="polite"></div>`});
 const input=$('#lookup input');
 const find=()=>all().find(w=>w.id===Number(input.value.replace(/\\D/g,'')));
 input.oninput=()=>{
 const w=find();
 $('#matches').innerHTML=w?`<button data-action="select" data-id="${w.id}">${summary(w)}</button>`:'';
 };
 $('#lookup').onsubmit=e=>{e.preventDefault();const w=find();if(w)select(w.id);else $('#matches').textContent='Ничего не нашли. Проверьте номер или попробуйте 0142.'};
}


function password(name='password',label='Пароль'){
 return `<label class="field">${label}<span class="password"><input type="password" name="${name}" minlength="8" maxlength="128" placeholder="Не менее 8 символов" required autocomplete="new-password"><button type="button" aria-label="Показать пароль" data-action="eye">${icon('eye')}</button></span></label>`;
}
function auth(mode='login'){
 const reg=mode==='register',forgot=mode==='forgot',reset=mode==='reset';
 sheet({label:authDone===creator.start?'Создание желания':'Личный кабинет',title:({register:'Создайте аккаунт',login:'С возвращением',forgot:'Восстановить доступ',reset:'Новый пароль'})[mode],
 description:reg?'Аккаунт нужен для публикации. Дарить можно без регистрации.':forgot?'Укажите почту, на которую зарегистрирован аккаунт.':'',
 back:forgot||reset?()=>auth():null,
 body:`<form id="auth" class="stack" autocomplete="off">
 ${reg?'<label class="field">Имя или псевдоним<input name="nickname" maxlength="30" required placeholder="Саша" pattern=".*\\\\S.*"></label>':''}
 ${reset?'':'<label class="field">Почта<input name="email" required type="email" placeholder="santa@example.com"></label>'}
 ${forgot?'':password()}${reset?password('repeat','Повторите пароль'):''}
 ${reg?'<label class="check"><input type="checkbox" required>Мне есть 18 лет. Принимаю правила участия.</label><label class="check"><input type="checkbox" required>Согласен на обработку персональных данных.</label>':''}
 ${!reg&&!forgot&&!reset?btn('forgot','Забыли пароль?','text'):''}
 ${demo('Демо · Не вводите настоящие пароли. Письма не отправляются.')}
 </form>`,footer:submit('auth',({login:'Войти',register:'Создать аккаунт',forgot:'Получить ссылку',reset:'Сохранить пароль'})[mode])+
 (forgot||reset?'':`<div class="below">${btn('demo-login','Войти в демо','text')}${btn(reg?'login':'register',reg?'Уже есть аккаунт':'Регистрация','text')}</div>`)});
 $('#auth').onsubmit=e=>{
 e.preventDefault();const data=new FormData(e.target);
 if(forgot)return sheet({label:'Демо · Восстановление',title:'Проверьте почту',description:'В демоверсии можно сразу перейти к смене пароля.',back:()=>auth('forgot'),footer:btn('reset','Сменить пароль')});
 if(reset){
 if(data.get('password')!==data.get('repeat'))return notice('Пароли не совпадают');
 auth();return notice('Пример завершён. Настоящий пароль не менялся.');
 }
 login(data.get('nickname')?.trim()||'Саша');
 };
}
function login(name='Саша'){
 user={name};const next=authDone;authDone=null;(next||account)();
}
function account(){
 if(!user&&!gifts.size){authDone=account;return auth()}
 const entries=Array.from(gifts.values()).reverse();
 sheet({label:'Мой кабинет',title:esc(user?.name||'Тайный Санта'),
 body:`<div class="stack">
 ${entries.length?`<div class="eyebrow">Я дарю</div>${entries.map(({wish:w})=>`<button class="gift-card" data-action="track" data-id="${w.id}">${summary(w)}<span>${w.state==='reserved'?'К отправке':status(w)} ${icon('chevron')}</span></button>`).join('')}`:btn('browse',icon('gift')+' Выбрать подарок','secondary')}
 <div class="eyebrow">Моё желание</div>${own?`<button data-action="select" data-id="${own.id}">${summary(own)}</button>`:btn('create','Загадать желание · 50 ₽')}
 ${admin()}</div>`,
 footer:user?`<div class="below">${btn('logout','Выйти','text')}${btn('delete-account',icon('trash')+' Удалить аккаунт','text')}</div>`:btn('login','Войти в аккаунт','secondary')});
}
function clearState(){
 for(const {wish} of gifts.values())if(wish.state!=='received')wish.state='waiting';
 if(own)own.state='removed';
 for(const k of Object.keys(products))if(k.startsWith('custom'))delete products[k];
 gifts.clear();active=null;own=null;user=null;authDone=null;creator.reset();close();update();
}
function publish(w,items){
 own=w;Object.assign(products,items);
 history.replaceState(null,'','#feed');
 route();
 window.dispatchEvent(new CustomEvent('winter-created',{detail:w}));
}
window.addEventListener('winter-hung',()=>{
 if(own&&base==='#feed'&&!modal.open)notice('Желание на ёлке! Демо · Деньги не списаны.');
});
function removeAccount(){
 sheet({label:'Личный кабинет',title:'Удалить аккаунт?',back:account,
 description:'Исчезнут ваш профиль, черновик, желание и история подарков. Активные брони будут сняты.',
 body:admin(),footer:btn('account','Оставить аккаунт')+btn('confirm-delete','Удалить демо-аккаунт','text')});
}
function cancel(){
 sheet({label:label(active.wish),title:'Снять бронь?',body:summary(active.wish)+'<p>Желание снова станет доступно другим Сантам.</p>',back:track,
 footer:btn('track','Оставить бронь')+btn('release','Снять бронь','text')});
}
function navigate(hash){
 close();
 if(location.hash===hash)route();else location.hash=hash;
}
const actions={
 close,search,account,give,next,shipping,cancel,recipient,
 select:b=>select(b.dataset.id),browse:()=>navigate('#feed'),
 'my-wish':()=>select(own.id),
 share:()=>share(ui,current,letter),'share-gift':()=>share(ui,null,track),
 create:()=>{if(own)return select(own.id);if(user)return creator.start();authDone=creator.start;auth('register')},
 login:()=>auth(),register:()=>auth('register'),forgot:()=>auth('forgot'),reset:()=>auth('reset'),
 'demo-login':()=>login(),
 eye:b=>{
 const input=b.previousElementSibling,show=input.type==='password';
 input.type=show?'text':'password';b.innerHTML=icon(show?'hidden':'eye');b.setAttribute('aria-label',show?'Скрыть пароль':'Показать пароль');
 },
 'delete-account':removeAccount,'confirm-delete':()=>{clearState();notice('Демо-аккаунт удалён')},
 logout:()=>{clearState();notice('Демосеанс завершён')},
 track:b=>{active=gifts.get(Number(b.dataset.id)||current?.id)||active;if(active)track()},
 release:()=>{
 const w=active.wish;w.state='waiting';gifts.delete(w.id);active=null;update();select(w.id);notice('Бронь снята');
 },
 'copy-address':async()=>{try{await navigator.clipboard.writeText(address(active.wish,active.carrier));notice('Адрес скопирован')}catch{notice('Выделите адрес и скопируйте вручную')}},
 received:()=>{if(active.wish.state==='sent'){active.wish.state='received';update();track()}},
 problem:()=>{
 sheet({label:'Демо · Поддержка',title:'Что случилось?',back:recipient,body:'<form id="problem"><label class="field">Опишите проблему<textarea required maxlength="1000" placeholder="Не получается забрать подарок…"></textarea></label></form>'+admin(),footer:submit('problem','Отправить · демо')});
 $('#problem').onsubmit=e=>{e.preventDefault();track();notice('Демо · Сообщение не отправлялось')};
 },
 rules:()=>sheet({title:'Как это работает',body:`<div class="stack"><h3>Хочу подарить</h3><p>Нажмите на игрушку, выберите пункт выдачи и забронируйте желание на 48 часов. Регистрация не нужна. Оформите заказ в магазине и приложите подтверждение в кабинете. Получатель отметит, когда заберёт подарок.</p><h3>Хочу загадать</h3><p>Создайте аккаунт, расскажите о желании и укажите удобные ПВЗ. Первое желание на всей ёлке бесплатно, остальные — по 50 ₽. Подарок не гарантирован.</p>${admin()}</div>`,footer:btn('browse','К ёлке')}),
 legal:()=>sheet({title:'О проекте',body:`<div class="stack"><p>ИП Горин Кирилл Николаевич</p><p>Макет для участников старше 18 лет. Оферта, правила и политика обработки данных пока не опубликованы. Оплата и отправка данных отключены.</p><a class="btn secondary" href="https://vnol.org" rel="noopener noreferrer" target="_blank">в ноль. ${icon('external')}</a></div>`})
};
document.addEventListener('click',e=>{
 const b=e.target.closest('[data-action]');
 if(b)actions[b.dataset.action]?.(b);
});
modal.addEventListener('cancel',e=>{e.preventDefault();close()});
modal.addEventListener('click',e=>{
 if(e.target!==modal)return;
 const r=modal.getBoundingClientRect();
 if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)close();
});
window.addEventListener('hashchange',route);
route();
