'use strict';
// «в ноль.» — фронтенд. Всё, что здесь можно поменять через консоль, сервер всё равно проверяет сам.

(() => {
const $ = (s) => document.querySelector(s);
const view = $('#view');
const rub = (n) => Math.round(n).toLocaleString('ru-RU').replace(/,/g, ' ');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plural = (n, one, few, many) => {
  const m10 = n % 10, m100 = n % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
};
const store = {
  get: (k) => { try { return sessionStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { sessionStorage.setItem(k, v); } catch {} },
  del: (k) => { try { sessionStorage.removeItem(k); } catch {} },
};

const keep = { // localStorage — переживает закрытие вкладки
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
};

// Плашка про cookie: только необходимые, без рекламы и сторонних счётчиков.
(() => {
  if (keep.get('cookieOk')) return;
  const box = document.createElement('div');
  box.className = 'cookie'; box.setAttribute('role', 'region'); box.setAttribute('aria-label', 'Cookie');
  box.innerHTML = `<p>Только нужные cookie: для входа и учёта помощи. Анонимный счётчик посещений без сторонней аналитики. <a href="/privacy#cookie" target="_blank" rel="noopener">Подробнее</a></p>
    <button type="button" class="btn" id="cookieOk">Понятно</button>`;
  document.body.append(box);
  requestAnimationFrame(() => box.classList.add('show'));
  document.getElementById('cookieOk').onclick = () => { keep.set('cookieOk', '1'); box.classList.remove('show'); setTimeout(() => box.remove(), 300); };
})();

// Предупреждение для тех, кого уговаривают «вставить код в консоль»
console.log('%cСтоп!', 'color:#1fa35b;font:600 48px sans-serif');
console.log('%cЕсли кто-то попросил вставить сюда код — это мошенники. Так могут украсть доступ к твоему аккаунту.', 'font:16px sans-serif');

async function api(path, body) {
  const r = await fetch('/api' + path, body
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' }
    : { credentials: 'same-origin' });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || (r.status === 413 ? 'Файл слишком большой' : r.status === 429 ? 'Слишком часто — попробуй чуть позже' : `Ошибка ${r.status}`)), { status: r.status });
  return data;
}
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 3200);
}

const fmtCard = (c) => String(c || '').replace(/(\d{4})(?=\d)/g, '$1 ');
let verifyPrice = null, publishPrice = null, paidPost = false, threadsPrice = null, tipCfg = null;
const VERIFIED_ICON = '<svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true"><path d="M10 1.8l2.1 1.6 2.6-.2.8 2.5 2.2 1.4-.9 2.5.9 2.5-2.2 1.4-.8 2.5-2.6-.2L10 18.2l-2.1-1.6-2.6.2-.8-2.5-2.2-1.4.9-2.5-.9-2.5 2.2-1.4.8-2.5 2.6.2z" fill="currentColor"/><path d="M6.6 10.2l2.3 2.3 4.5-4.7" fill="none" stroke="#fff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>';
let me = null, fee = 100, minPay = 10, current = null, helpMode = false, entryId = null, credit = 0, mineIds = [];

async function loadMe() {
  const r = await api('/me');
  me = r.user; fee = r.fee || fee; minPay = r.minPay || minPay; entryId = r.entryId || null; credit = r.credit || 0; mineIds = r.mineIds || []; verifyPrice = r.verifyPrice || null; threadsPrice = r.threadsPrice || null; publishPrice = r.publishPrice || null; paidPost = !!r.paidPost; tipCfg = r.tip || null;
  const profile=$('#headerProfile'), login=$('#loginBtn');
  profile.hidden=!me; login.hidden=!!me;
  if(me){const chars=String(me.name||'').trim().split(/\s+/).filter(Boolean).map(w=>Array.from(w)[0]);profile.textContent=(chars.slice(0,2).join('')||'П').toUpperCase();}
  document.querySelectorAll('.mast-season').forEach(el=>{el.hidden=document.documentElement.dataset.winterEnabled!=='1'});
}
$('#loginBtn').onclick=()=>openAuth({mode:'login'});
const siteDetails=$('#siteDetails');
$('#footDocs').onclick=e=>{if(typeof siteDetails.showModal!=='function')return;e.preventDefault();siteDetails.showModal();};
$('#siteDetailsClose').onclick=()=>siteDetails.close();
siteDetails.addEventListener('click',e=>{if(e.target===siteDetails)siteDetails.close()});

/* ---------- Окно входа / регистрации ---------- */
const dlg = $('#auth');
let authMode = 'login', authThen = null, authCancel = null;

let resetToken = '';
// Режимы окна: login · register · forgot (прислать ссылку) · reset (новый пароль по ссылке из письма)
function setAuthMode(mode) {
  authMode = mode;
  const reg = mode === 'register', forgot = mode === 'forgot', reset = mode === 'reset';
  $('#authTitle').textContent = reg ? 'Новый аккаунт' : forgot ? 'Восстановить пароль' : reset ? 'Новый пароль' : 'С возвращением';
  $('#authTabs').hidden = forgot || reset;
  $('#nameRow').hidden = !reg;
  $('#regChecks').hidden = !reg;
  $('#emailRow').hidden = reset;
  $('#passRow').hidden = forgot;
  $('#forgotBtn').hidden = mode !== 'login';
  $('#passLabel').textContent = reset ? 'Новый пароль' : 'Пароль';
  $('#authForm').password.autocomplete = reg || reset ? 'new-password' : 'current-password';
  $('#authSubmit').textContent = reg ? 'Создать аккаунт' : forgot ? 'Прислать ссылку' : reset ? 'Сохранить и войти' : 'Войти';
  // статичные строки без пользовательских данных
  $('#authHint').innerHTML = reg ? 'Пароль — от 8 символов. Как мы храним данные — в <a href="/privacy" target="_blank">политике</a>.'
    : forgot ? 'Пришлём на почту ссылку, по ней задашь новый пароль. <button type="button" class="linkbtn inline" id="backLogin">Вспомнил пароль</button>'
    : reset ? 'От 8 символов. После смены выйдем из аккаунта на других устройствах.' : '';
  const back = $('#backLogin'); if (back) back.onclick = () => setAuthMode('login');
  $('#authErr').textContent = '';
  dlg.querySelectorAll('.tabs button').forEach((b) => {
    b.classList.toggle('on', b.dataset.mode === mode);
    b.setAttribute('aria-selected', b.dataset.mode === mode);
  });
}
$('#forgotBtn').onclick = () => { setAuthMode('forgot'); $('#authForm').email.focus(); };
// openAuth({ mode, reason, then, cancel }) — then вызывается после успешного входа
function openAuth({ mode = 'login', reason = '', then = null, cancel = null } = {}) {
  authThen = then; authCancel = cancel;
  $('#authReason').textContent = reason;
  setAuthMode(mode);
  if (!dlg.open) dlg.showModal();
  setTimeout(() => (mode === 'register' ? $('#authForm').name : mode === 'reset' ? $('#authForm').password : $('#authForm').email).focus(), 30);
}
function closeAuth(ok) {
  if (dlg.open) dlg.close();
  const fn = ok ? authThen : authCancel;
  authThen = authCancel = null;
  if (fn) fn();
  else if (ok && current && document.body.classList.contains('swipe-home')) { if (me?.id === current.user_id) nextSwipe(false); else renderSwipeHome(current); }
  else if (ok && current && view.querySelector('.amount')) renderDebt(current, location.pathname === '/' ? '/' : undefined); // вошёл со страницы долга — показать её «своими» глазами (свой долг, история помощи)
}
dlg.querySelectorAll('.tabs button').forEach((b) => b.onclick = () => setAuthMode(b.dataset.mode));
$('#authClose').onclick = () => closeAuth(false);
dlg.addEventListener('cancel', (e) => { e.preventDefault(); closeAuth(false); });
dlg.addEventListener('click', (e) => { if (e.target === dlg) closeAuth(false); });
$('#authForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target, btn = $('#authSubmit');
  if (authMode === 'forgot' || authMode === 'reset') return passwordFlow(f, btn);
  const data = { email: f.email.value.trim(), password: f.password.value };
  if (authMode === 'register') data.name = f.name.value.trim();
  if (authMode === 'register' && data.name.length < 2) return ($('#authErr').textContent = 'Как тебя зовут?');
  if (!data.email.includes('@')) return ($('#authErr').textContent = 'Проверь почту');
  if (data.password.length < (authMode === 'register' ? 8 : 1)) return ($('#authErr').textContent = authMode === 'register' ? 'Пароль — от 8 символов' : 'Введи пароль');
  if (authMode === 'register') {
    data.consent = f.consent.checked; data.adult = f.adult.checked;
    if (!data.consent) return ($('#authErr').textContent = 'Нужно согласие на обработку данных');
    if (!data.adult) return ($('#authErr').textContent = 'Подтверди, что тебе есть 18, и прими оферту');
  }
  btn.disabled = true;
  try {
    await api(authMode === 'register' ? '/register' : '/login', data);
    f.password.value = '';
    await loadMe();
    toast(authMode === 'register' ? `Привет, ${me.name}!` : 'Ты вошёл');
    closeAuth(true);
  } catch (err) {
    $('#authErr').textContent = err.message;
    if (err.status === 409) setTimeout(() => { setAuthMode('login'); $('#authErr').textContent = 'Эта почта уже зарегистрирована — введи пароль'; f.password.focus(); }, 0);
  } finally { btn.disabled = false; }
};

async function passwordFlow(f, btn) {
  const err = $('#authErr');
  if (authMode === 'forgot') {
    const email = f.email.value.trim();
    if (!email.includes('@')) return (err.textContent = 'Проверь почту');
    btn.disabled = true;
    try {
      await api('/password/forgot', { email });
      err.textContent = '';
      $('#authHint').textContent = `Если аккаунт с почтой ${email} есть, письмо уже летит. Проверь «Спам», если не видно пару минут. Ссылка работает час.`;
    } catch (e) { err.textContent = e.message; } finally { btn.disabled = false; }
    return;
  }
  const password = f.password.value;
  if (password.length < 8) return (err.textContent = 'Пароль — от 8 символов');
  btn.disabled = true;
  try {
    await api('/password/reset', { token: resetToken, password });
    resetToken = ''; f.password.value = '';
    await loadMe();
    toast('Пароль сменён — ты вошёл');
    closeAuth(true);
  } catch (e) { err.textContent = e.message; } finally { btn.disabled = false; }
}

/* ---------- Экран долга ---------- */
// Адрес страницы: долги живут по /d/<id> (их видят поисковики), остальное — через #/
function currentRoute() {
  const h = location.hash;
  if (h==='#cookie'&&/^\/privacy\/?$/.test(location.pathname))return '#/legal';
  if (h === '#/') return '#/';
  if (h && h !== '#') return h;
  const direct = location.pathname.match(/^\/(stats|mission|important|catalog|admin|me|new|login|register)\/?$/);if(direct)return '#/'+(direct[1]==='catalog'?'list':direct[1]);
  if (/^\/mission\/?$/.test(location.pathname)) return '#/mission';
  { const t = location.pathname.match(/^\/(tema(?:\/[a-z-]{2,40})?|p\/\d{1,12})\/?$/); if (t) return '#/' + t[1]; }
  if (/^\/(offer|privacy|consent|consent-public)\/?$/.test(location.pathname)) return '#/legal';
  const m = location.pathname.match(/^\/d\/(\d{1,12})\/?$/);
  return m ? '#/d/' + m[1] : /^\/(?:index\.html)?$/.test(location.pathname)?'#/':'#/404';
}

// path — какой адрес показать: '/d/<id>' (по умолчанию) или '/' для ленты, чтобы обновление страницы давало новый случайный долг
function renderDebt(d, path) {
  if (path === '/' && !helpMode) return renderSwipeHome(d);
  document.body.classList.remove('swipe-home'); document.body.classList.add('flow-page');document.documentElement.classList.add('flow-page');
  if(d)applyPageRobots('#/d/'+d.id);
  const fromSwipe = history.state?.swipe === true && current?.id === d?.id;
  current = d;
  if (!d) {
    view.innerHTML = `<div class="empty"><h1 class="page-h display">Все долги <em>в ноль.</em></h1>
      <p class="lead">Открытых долгов нет. Можно выложить свой.</p><a class="btn" href="#/new">Выложить долг</a></div>`;
    return;
  }
  const left = Math.max(0, d.amount - d.paid), pct = Math.min(100, d.paid / d.amount * 100);
  const closed = left <= 0;
  const own = me && me.id === d.user_id;
  const ownGuest = !me && mineIds.includes(d.user_id); // вышел из аккаунта, но это его долг
  history.replaceState(fromSwipe ? {swipe:true} : null, '', path ?? '/d/' + d.id);
  document.title = left ? `${d.topic ? d.topic.phrase : 'Помогите закрыть долг'}: ${d.title} — осталось ${rub(left)} ₽ · в ноль.` : `${d.title} — закрыт в ноль · в ноль.`;
  const shareIcon='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3m-4 4 4-4 4 4M5 11v9h14v-9"/></svg>';
  const flagIcon='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 21V4m0 1c5-5 9 5 14 0v11c-5 5-9-5-14 0"/></svg>';
  const fundingLabel=closed?'Долг закрыт':'Осталось погасить';
  view.innerHTML = `<article class="debt debt-detail" aria-labelledby="ddTitle">
    <div class="dd-toolbar">${fromSwipe?'<button type="button" class="swipe-return dd-back" id="swipeReturn">К карточке</button>':'<a class="dd-back" href="/">← К карточкам</a>'}
      <div class="dd-tools">${own?'':`<button type="button" id="shareOther" aria-label="Поделиться" title="Поделиться в Threads / Instagram">${shareIcon}<span>Поделиться</span></button>`}${me?.admin?`<button type="button" id="modBtn">${d.hidden?'Вернуть':'Скрыть'}</button>`:own?'':`<button type="button" id="repBtn" aria-label="Пожаловаться" title="Пожаловаться на долг">${flagIcon}<span>Пожаловаться</span></button>`}</div>
    </div>
    ${helpMode&&!own?`<p class="dd-helpnote">${credit>0?`Ты уже помог на ${rub(credit)} ₽. Ещё ${rub(Math.max(minPay,fee-credit))} ₽ — и откроется публикация.`:`Помоги любой истории от ${fee} ₽, чтобы выложить свою.`}</p>`:''}
    ${d.hidden?`<p class="hidden-note">${d.hidden===2?'Долг скрыт по жалобам до проверки модератором.':d.hidden===3?'Автор удалил аккаунт.':'Долг скрыт модератором.'} Другие его не видят${own?', вывод пока недоступен. Вопросы — в поддержку':''}.</p>`:''}
    <div class="dd-layout">
      <div class="dd-heading">
        <p class="dd-id">История № ${d.id}</p>
        <h1 class="title" id="ddTitle">${esc(d.title)}</h1>
        <div class="dd-author"><a href="/p/${d.user_id}" class="dd-author-link"><span class="dd-avatar" aria-hidden="true">${esc((d.author||'?')[0])}</span><b>${esc(d.author||'Автор')}</b></a>${d.verified_at?`<button class="verified dd-verified" type="button" id="verBadge">${VERIFIED_ICON} Проверено</button>`:'<span class="dd-unverified">Без проверки</span>'}</div>
      </div>
      <aside class="dd-funding" aria-label="Прогресс и помощь">
        <p class="dd-funding-label">${fundingLabel}</p>
        <div class="amount dd-amount" data-digits="${String(Math.round(left)).length}">${rub(left)}<span class="cur">₽</span></div>
        <div class="of">${closed?(d.closed_early_at?`Закрыт досрочно · собрали ${rub(d.amount)} из ${rub(d.orig_amount)} ₽`:`Погашено ${rub(d.amount)} ₽`):`Собрано ${rub(d.paid)} из ${rub(d.amount)} ₽`}</div>
        <div class="bar" role="progressbar" aria-label="Погашено" aria-valuenow="${Math.floor(pct)}" aria-valuemin="0" aria-valuemax="100"><i></i></div>
        <div class="barnote"><span>${Math.floor(pct)}%</span><span>${d.helpers?`${d.helpers} ${plural(d.helpers,'человек помог','человека помогли','человек помогли')}`:d.paid?'':'Пока никто не помог'}</span></div>
        ${ownGuest?`<p class="mine">Это твой долг. <button class="linkbtn inline" id="ownLogin">Войди</button>, чтобы управлять им.</p>`:own?'<div id="payoutBox"></div>':closed?'<p class="dd-state">Сбор завершён.</p>':d.hidden?'<p class="dd-state">Помощь временно недоступна.</p>':!d.card?'<p class="nocard">Автор ещё не указал карту для переводов.</p>':`
        <div class="pay dd-pay"><div class="dd-presets">${[...new Set([...(helpMode&&credit>0&&credit<fee?[Math.max(minPay,fee-credit)]:[]),100,500,1000])].filter(v=>v<=left).slice(0,3).map(v=>`<button type="button" class="chip" data-v="${v}" aria-pressed="false">${rub(v)} ₽</button>`).join('')}</div>
          <label class="dd-custom-label" for="sum">Сумма помощи</label><div class="dd-input"><input class="input-sum" id="sum" inputmode="numeric" maxlength="12" placeholder="Своя сумма" aria-label="Своя сумма"><span aria-hidden="true">₽</span></div>
          <button class="btn" type="button" id="payBtn">Помочь</button>
          <p class="dd-pay-note">Перевод напрямую автору, без комиссии сервиса.</p>
          <button class="dd-wish-link" id="wishOpen" type="button" aria-expanded="false">+ Добавить пожелание</button>
          <input class="wish-in" id="wish" maxlength="140" placeholder="Пожелание автору — имя скрыто" aria-label="Пожелание автору" hidden>
        </div>`}
        ${!own&&!ownGuest&&!d.hidden?'<section class="my-help" id="myHelp" aria-label="Моя помощь" hidden></section>':''}
      </aside>
      <div class="dd-story">
        <h2>История автора</h2><p class="story">${esc(d.story)}</p>
        ${d.threads?threadsBadge(d.threads):''}
        <div class="debt-links">${d.topic?`<a class="topic-chip" href="/tema/${d.topic.slug}">${esc(d.topic.name)} →</a>`:''}<a class="topic-chip" href="/p/${d.user_id}">Другие долги автора →</a></div>
        ${proofsHtml(d,own)}${doneHtml(d,own,closed)}
        <div class="wishes" id="wishes" hidden></div>
      </div>
    </div>
    <div class="dd-browse"><span>Посмотреть другие истории</span><div><button type="button" id="rndBtn">Случайная ↻</button><button type="button" id="nextBtn">Следующая →</button></div></div>
  </article>
  <section class="recs dd-recs" id="recs" hidden></section>`;
  if ($('#swipeReturn')) { $('#swipeReturn').insertAdjacentHTML('afterbegin', iconUndo); $('#swipeReturn').onclick = () => { renderSwipeHome(d); window.scrollTo(0,0); document.querySelector('main')?.scrollTo(0,0); }; }
  loadRecs(d);
  const bar = view.querySelector('.bar i');
  bar.style.width = '0';
  requestAnimationFrame(() => requestAnimationFrame(() => { bar.style.width = pct + '%'; }));

  if (own) loadPayout(d);
  else if ($('#myHelp')) loadMyHelp(d);
  loadWishes(d);
  // поле пожелания встаёт на место «пузыря» с пожеланиями — страница не растёт
  if ($('#wishOpen')) $('#wishOpen').onclick = () => {
    const w = $('#wish'), open = w.hidden;
    w.hidden = !open; $('#wishOpen').classList.toggle('on', open);$('#wishOpen').setAttribute('aria-expanded',String(open));$('#wishOpen').textContent=open?'Убрать пожелание':'+ Добавить пожелание';

    if (open) w.focus();
  };
  if ($('#wish')) $('#wish').onkeydown = (e) => { if (e.key === 'Enter') pay(); };
  if ($('#repBtn')) $('#repBtn').onclick = () => openReport(d);
  if ($('#shareOther')) $('#shareOther').onclick = () => openShare({kind:'other',debt:d});
  if ($('#modBtn')) $('#modBtn').onclick = () => moderate(d);
  wireProofs(d, own); wireDone(d, own);
  if ($('#verBadge')) $('#verBadge').onclick = () => toast('Модератор проверил историю, подтверждения и что карта принадлежит автору');
  if ($('#ownLogin')) $('#ownLogin').onclick = () => openAuth({ mode: 'login', then: () => renderDebt(d) });
  const browse=async(mode)=>{const prev=$('#nextBtn'),rnd=$('#rndBtn');if(prev.disabled||rnd.disabled)return;prev.disabled=rnd.disabled=true;try{const r=await api('/debts/'+(mode==='next'?'next?after=':'random?exclude=')+d.id);if(current!==d)return;if(r.debt&&r.debt.id!==d.id){history.pushState(null,'','/d/'+r.debt.id);renderDebt(r.debt);window.scrollTo(0,0);}else toast('Других открытых историй пока нет');}catch(e){toast(e.message)}finally{prev.disabled=rnd.disabled=false;}};
  $('#nextBtn').onclick=()=>browse('next');
  $('#rndBtn').onclick=()=>browse('random');
  const sum = $('#sum');
  if (!sum) return;
  view.querySelectorAll('.chip[data-v]').forEach((c) => c.onclick = () => {
    view.querySelectorAll('.chip[data-v]').forEach(x=>{x.classList.toggle('on',x===c);x.setAttribute('aria-pressed',String(x===c))});
    sum.value = rub(Number(c.dataset.v));
  });
  sum.oninput = () => { const digits=sum.value.replace(/\D/g,'').slice(0,9);sum.value=digits?rub(Number(digits)):'';view.querySelectorAll('.chip[data-v]').forEach(x=>{const on=Number(x.dataset.v)===Number(digits);x.classList.toggle('on',on);x.setAttribute('aria-pressed',String(on))}); };
  sum.onkeydown = (e) => { if (e.key === 'Enter') pay(); };
  $('#payBtn').onclick = pay;
}

// Удалить свой долг можно, пока по нему нет пополнений
// Рекомендации под долгом: выбор сообщества, похожая история, почти закрытый, ещё без помощи
const REC_IC = { similar: '≈', almost: '◔', first: '✦', random: '↻' };
async function loadRecs(d) {
  let r; try { r = await api(`/debts/${d.id}/recs`); } catch { return; }
  const box = $('#recs');
  if (!box || current !== d || !r.recs.some(x=>x.kind!=='goal')) return;
  box.innerHTML = `<div class="recs-h"><span class="section-h">Другие истории</span><span>По теме и прогрессу</span></div>
    <div class="recs-row">${r.recs.filter(x=>x.kind!=='goal').map((x) => {
      const left = Math.max(0, x.amount - x.paid), pct = Math.min(100, x.paid / x.amount * 100);
      return `<a class="rec rec-${x.kind}" href="#/d/${x.id}">
        <span class="rec-tag"><i>${REC_IC[x.kind] || '•'}</i>${esc(x.reason)}</span>
        <b>${esc(x.title)}</b>
        <p>${esc(x.story)}${x.story.length >= 160 ? '…' : ''}</p>
        <span class="rec-bar"><u data-w="${pct.toFixed(1)}"></u></span>
        <span class="rec-foot"><span>осталось <b>${rub(left)} ₽</b></span>${x.verified_at ? `<span class="rec-v">${VERIFIED_ICON}</span>` : ''}</span>
      </a>`;
    }).join('')}</div>`;
  box.hidden = false;
  requestAnimationFrame(() => requestAnimationFrame(() => box.querySelectorAll('.rec-bar u').forEach((u) => { u.style.width = u.dataset.w + '%'; })));
}
// Бейдж профиля Threads: платная услуга автора — ссылка на живой профиль рядом с долгом
const THREADS_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle cx="12" cy="12" r="3.6" fill="none" stroke="currentColor" stroke-width="2"/><path d="M15.6 12v1.3a2.6 2.6 0 0 0 5.2 0V12A8.8 8.8 0 1 0 17 19.2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
const threadsBadge = (nick) => `<a class="th-badge" href="https://www.threads.com/@${encodeURIComponent(nick)}" target="_blank" rel="noopener nofollow ugc"><span class="th-ava"><i>${esc(nick[0].toUpperCase())}</i></span><span class="th-txt"><small>Автор в Threads</small><b>@${esc(nick)}</b></span><span class="th-go">Открыть<svg viewBox="0 0 20 20" width="13" height="13" aria-hidden="true"><path d="M7 13l6-6M8 7h5v5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></span></a>`;
function threadsBox(d) {
  if (d.threads != null) return `<div class="th-box on"><div><b>${THREADS_ICON} Бейдж Threads${d.threads ? `: @${esc(d.threads)}` : ' скрыт'}</b><span>Ник можно поменять бесплатно</span></div>
    <form class="th-form" id="thForm"><input class="field" name="nick" placeholder="@ник или ссылка на профиль" value="${d.threads ? '@' + esc(d.threads) : ''}" autocomplete="off"><button class="btn ghost">Сохранить</button>${d.threads ? '<button class="btn ghost" type="button" id="thOff">Скрыть</button>' : ''}</form></div>`;
  if (!threadsPrice) return '';
  return `<div class="th-box"><div><b>${THREADS_ICON} Бейдж профиля Threads — ${threadsPrice} ₽</b>
      <span>Рядом с долгом появится ссылка на твой профиль: люди видят живого человека, могут подписаться и следить, как закрывается долг. Таким историям доверяют и помогают охотнее.</span></div>
    <form class="th-form" id="thForm"><input class="field" name="nick" placeholder="@ник или ссылка на профиль" autocomplete="off" required><button class="btn">Подключить за ${threadsPrice} ₽</button></form>
    <p class="th-note">Один раз на этот долг, ник потом меняется бесплатно. Оплата картой через Т-Банк.</p></div>`;
}
function wireThreads(d) {
  const f = $('#thForm');
  if (!f) return;
  f.onsubmit = async (e) => {
    e.preventDefault();
    const btn = f.querySelector('button'); btn.disabled = true;
    try {
      const r = await api(`/debts/${d.id}/threads`, { nick: f.nick.value });
      if (r.url) { location.href = r.url; return; }
      toast('Сохранено'); renderDebt(r.debt);
    } catch (err) { toast(err.message); btn.disabled = false; }
  };
  if ($('#thOff')) $('#thOff').onclick = async () => { try { const r = await api(`/debts/${d.id}/threads`, { remove: true }); toast('Бейдж скрыт'); renderDebt(r.debt); } catch (err) { toast(err.message); } };
}
// Отчёт о закрытии: автор рассказывает всем, что долг правда погашен
const doneIds = (d) => String(d.done_photos || '').split(',').filter(Boolean).map(Number);
function doneHtml(d, own, closed) {
  if (!closed) return '';
  const ids = doneIds(d), has = d.done_text || ids.length;
  if (!has && !own) return '';
  const dt = d.done_at ? new Date(d.done_at).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' }) : '';
  return `<div class="done" id="done">
    <div class="done-h"><span class="done-ic">✓</span><div><b>${has ? 'Отчёт автора: долг погашен' : 'Расскажи, что долг правда закрыт'}</b>
      <span>${has ? (dt ? `опубликован ${dt}` : 'фото и пару слов от автора') : 'Отчёт увидят все, кто помогал, — это лучшее «спасибо» и доверие к следующим историям'}</span></div></div>
    ${d.done_text ? `<p class="done-text">${esc(d.done_text)}</p>` : ''}
    ${ids.length || own ? `<div class="proofs-row done-row">${ids.map((id) => `<a class="proof" href="/api/donephotos/${id}" target="_blank" rel="noopener"><img src="/api/donephotos/${id}" alt="Фото к отчёту" loading="lazy">${own ? `<button type="button" class="done-del" data-id="${id}" aria-label="Удалить фото">×</button>` : ''}</a>`).join('')}
      ${own && ids.length < 4 ? `<label class="proof proof-add" title="Добавить фото: справка о закрытии, выписка, скриншот"><input type="file" id="doneIn" accept="image/*" hidden><span>+</span><small>фото</small></label>` : ''}</div>` : ''}
    ${own ? `<form class="done-form" id="doneForm"${d.done_text ? ' hidden' : ''}><textarea class="field" name="text" maxlength="1000" rows="4" placeholder="Как закрыл долг, что изменилось, пару слов тем, кто помог">${esc(d.done_text || '')}</textarea>
      <p class="proofs-note">Лучшее подтверждение — справка банка о закрытии, выписка с нулевым остатком или скриншот из приложения. Закрой номера договоров и чужие данные.</p>
      <button class="btn">${d.done_text ? 'Сохранить' : 'Опубликовать отчёт'}</button></form>
      ${d.done_text ? '<button class="linkbtn" type="button" id="doneEdit">Изменить текст</button>' : ''}` : ''}
  </div>`;
}
function wireDone(d, own) {
  if (!own || !$('#done')) return;
  const f = $('#doneForm');
  if (f) f.onsubmit = async (e) => {
    e.preventDefault();
    try { const r = await api(`/debts/${d.id}/done`, { text: f.text.value }); toast('Отчёт опубликован — спасибо!'); renderDebt(r.debt); } catch (err) { toast(err.message); }
  };
  if ($('#doneEdit')) $('#doneEdit').onclick = () => { f.hidden = false; $('#doneEdit').hidden = true; f.text.focus(); };
  const inp = $('#doneIn');
  if (inp) inp.onchange = async () => {
    const file = inp.files[0]; inp.value = '';
    if (!file) return;
    const lab = inp.closest('.proof-add'); lab.classList.add('busy');
    try { const r = await api(`/debts/${d.id}/done`, { image: await readUrl(await reencode(file)) }); toast('Фото добавлено — видно всем'); renderDebt(r.debt); }
    catch (err) { toast(err.message); lab.classList.remove('busy'); }
  };
  $('#done').querySelectorAll('.done-del').forEach((b) => b.onclick = async (e) => {
    e.preventDefault(); e.stopPropagation();
    if (!confirm('Удалить это фото из отчёта?')) return;
    try { const r = await api(`/donephotos/${b.dataset.id}/delete`, {}); renderDebt(r.debt); } catch (err) { toast(err.message); }
  });
}
// Досрочное закрытие: сбор останавливается на собранной сумме
async function closeEarly(d) {
  if (!confirm(`Закрыть долг досрочно?\n\nСбор остановится на ${rub(d.paid)} ₽ из ${rub(d.amount)} ₽ — больше переводов не будет. Отменить нельзя.\n\nПодходит, если остаток ты закрыл сам или долг списали.`)) return;
  try { const r = await api(`/debts/${d.id}/close`, {}); await loadMe(); toast('Долг закрыт — напиши отчёт, это важно тем, кто помог'); renderDebt(r.debt); setTimeout(() => $('#done')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 300); }
  catch (e) { toast(e.message); }
}
// Правка: первые 24 часа и пока нет пополнений
const canEdit = (d) => d.paid === 0 && !d.helpers && Date.now() - d.created_at < 864e5;
const editDlg = document.createElement('dialog');
editDlg.className = 'dlg edit-dlg';
document.body.append(editDlg);
function openEdit(d) {
  const left = Math.max(1, Math.round((d.created_at + 864e5 - Date.now()) / 36e5));
  editDlg.innerHTML = `<form class="edit-form" id="editForm">
    <div class="edit-top"><b>Изменить долг</b><button type="button" class="dlg-x" id="editX" aria-label="Закрыть">×</button></div>
    <p class="edit-note">Можно ещё ~${left} ч и только пока нет пополнений.${d.verified_at ? ' <b>Галочка «Проверено» снимется</b> — данные изменятся.' : ''}</p>
    <label>Что за долг<input class="field" name="title" maxlength="80" value="${esc(d.title)}" required></label>
    <label>Сумма, ₽<input class="field" name="amount" inputmode="numeric" value="${d.amount}" required></label>
    <label>История<textarea class="field" name="story" maxlength="1000" rows="7" required>${esc(d.story)}</textarea></label>
    <p class="err" id="editErr"></p>
    <button class="btn">Сохранить</button>
  </form>`;
  const f = $('#editForm');
  $('#editX').onclick = () => editDlg.close();
  f.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await api(`/debts/${d.id}/edit`, { title: f.title.value, story: f.story.value, amount: Number(String(f.amount.value).replace(/\D/g, '')) });
      editDlg.close(); toast('Сохранено'); renderDebt(r.debt);
    } catch (err) { $('#editErr').textContent = err.message; }
  };
  editDlg.showModal();
}
editDlg.addEventListener('click', (e) => { if (e.target === editDlg) editDlg.close(); });
async function deleteDebt(d) {
  if (!confirm(`Удалить долг «${d.title}»? Право выложить долг вернётся.`)) return;
  try {
    await api(`/debts/${d.id}/delete`, {});
    await loadMe();  toast('Долг удалён');
    current = null; history.replaceState(null, '', '/'); route();
  } catch (e) { toast(e.message); }
}

// Помочь можно и без входа
async function pay() {
  const amount = Number($('#sum').value.replace(/\D/g,''));
  if (amount && amount < minPay) return toast(`Минимум ${minPay} ₽`);
  if(amount>Math.max(0,current.amount-current.paid))return toast(`Осталось погасить ${rub(Math.max(0,current.amount-current.paid))} ₽`);
  return openXfer(current, amount);
}

async function afterPaid({ debt, amount, earnedPost, guest, receiptStatus, help = helpMode }) {
  const hadRight = me && me.canPost;
  await loadMe();

  const nextNew = !!(help && earnedPost && me);
  helpMode = !!help && !earnedPost && credit > 0 && credit < fee; // не добрал до права — оставляем подсказку «докинь ещё»
  renderDebt(debt);
  if (receiptStatus !== 'ok') {
    toast('Чек отправлен на проверку. Карточка помощи появится после подтверждения.');
    return;
  }
  const note = guest && earnedPost ? 'Хочешь выложить свой долг — зарегистрируйся, помощь засчитается'
    : earnedPost && !hadRight ? 'Теперь можешь выложить свой долг'
    : credit > 0 && credit < fee && (!me || !me.canPost) ? `Ещё ${rub(fee - credit)} ₽ любому долгу — и сможешь выложить свой` : '';
  tipOffer(debt, amount);
  await showThanks({ amount, closed: false, note });
  // Даже если помощь дала право выложить долг, сначала даём поделиться.
  if (nextNew) shareDlg.addEventListener('close', () => {
    if (current === debt && view.querySelector('.debt')) location.hash = '#/new';
  }, { once: true });
  openShare({ kind: 'paid', amount });
}

/* ---------- Чаевые сайту после перевода: по желанию, ничего не выбрано заранее ---------- */
function tipOffer(debt, amount) {
  if (!tipCfg || !amount || Number(keep.get('tipSkip')) > Date.now() - 7 * 864e5) return;
  const anchor = view.querySelector('.flip');
  if (!anchor || current !== debt) return;
  const pct = Math.min(tipCfg.max, Math.max(tipCfg.min, Math.round(amount / 10)));
  const opts = [...new Set([pct, 50, 100])].filter((v) => v >= tipCfg.min && v <= tipCfg.max).sort((a, b) => a - b);
  const box = document.createElement('div');
  box.className = 'tip-box'; box.id = 'tipBox';
  box.innerHTML = `<b>Поддержать сам сайт?</b>
    <p>Переводы авторам идут напрямую, сайт с них ничего не берёт. Если хочешь — помоги оплатить сервер и модерацию. Это по желанию.</p>
    <div class="tip-opts">${opts.map((v) => `<button type="button" class="chip" data-v="${v}">${rub(v)} ₽${v === pct ? ' · 10%' : ''}</button>`).join('')}</div>
    ${!me && tipCfg.email ? '<input class="field tip-mail" type="email" placeholder="Почта для чека" autocomplete="email" maxlength="200" aria-label="Почта для чека">' : ''}
    <div class="tip-act"><button type="button" class="btn" id="tipPay" disabled>Выбери сумму</button><button type="button" class="linkbtn" id="tipSkip">Не сейчас</button></div>
    <small>Оплата картой через Т-Банк${tipCfg.email ? ", чек придёт на почту" : ""}. <a href="/offer" target="_blank" rel="noopener">Оферта, п. 5в</a></small>`;
  anchor.before(box);
  let sum = 0;
  const payBtn = box.querySelector('#tipPay');
  box.querySelectorAll('.chip').forEach((c) => c.onclick = () => {
    box.querySelectorAll('.chip').forEach((x) => x.classList.toggle('on', x === c));
    sum = Number(c.dataset.v); payBtn.disabled = false; payBtn.textContent = `Поддержать на ${rub(sum)} ₽`;
  });
  box.querySelector('#tipSkip').onclick = () => { keep.set('tipSkip', String(Date.now())); box.remove(); };
  payBtn.onclick = async () => {
    if (!sum) return;
    const mail = box.querySelector('.tip-mail');
    payBtn.disabled = true;
    try {
      const r = await api('/tip', { debtId: debt.id, amount: sum, ...(mail ? { email: mail.value.trim() } : {}) });
      location.href = r.url;
    } catch (e) { toast(e.message); payBtn.disabled = false; }
  };
}

/* ---------- Пожелания на странице долга ---------- */
let wishTimer = null;
async function loadWishes(d) {
  clearInterval(wishTimer);
  let r; try { r = await api(`/debts/${d.id}/wishes`); } catch { return; }
  const box = $('#wishes');
  if (!box || current !== d || !r.wishes.length) return;
  const list = r.wishes, skew = Date.now() - r.now;
  let i = 0;
  const QUOTE = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M9.5 6C6.5 7 5 9.4 5 12.6V18h5.5v-5.5H8c0-2 .8-3.3 2.4-4.1L9.5 6Zm9 0c-3 1-4.5 3.4-4.5 6.6V18h5.5v-5.5H17c0-2 .8-3.3 2.4-4.1L18.5 6Z" fill="currentColor"/></svg>';
  box.innerHTML = `<span class="wish-ico">${QUOTE}</span><div class="wish-body"></div>${list.length > 1 ? '<div class="wish-dots" aria-hidden="true"></div>' : ''}`;
  const body = box.querySelector('.wish-body'), dots = box.querySelector('.wish-dots');
  const show = () => {
    const n = i % list.length, w = list[n];
    body.innerHTML = `<p class="wish-q">${esc(w.text)}</p>
      <div class="wish-meta"><b>+${rub(w.amount)} ₽</b><span>${ago(Date.now() - skew - w.created_at)}</span>${me?.admin ? `<button class="wish-del" title="Убрать пожелание" aria-label="Убрать пожелание">убрать</button>` : ''}</div>`;
    body.classList.remove('in'); void body.offsetWidth; body.classList.add('in');
    if (dots) { // не больше 5 точек: «окно» вокруг текущего
      const k = Math.min(5, list.length), start = Math.max(0, Math.min(n - 2, list.length - k));
      dots.innerHTML = Array.from({ length: k }, (_, t) => `<i class="${start + t === n ? 'on' : ''}"></i>`).join('');
    }
    const del = body.querySelector('.wish-del');
    if (del) del.onclick = async (e) => {
      e.stopPropagation();
      if (!confirm('Убрать это пожелание?')) return;
      try { await api(`/admin/wishes/${w.id}/delete`, {}); toast('Пожелание убрано'); loadWishes(d); } catch (err) { toast(err.message); }
    };
  };
  box.hidden = false; if (!$('#wish')?.hidden) box.classList.add('away'); box.title = list.length > 1 ? 'Нажми — следующее пожелание' : '';
  box.onclick = () => { i++; show(); };
  show();
  if (list.length > 1) wishTimer = setInterval(() => { if (!box.isConnected) return clearInterval(wishTimer); i++; show(); }, 6000);
}

/* ---------- Благодарность после пожертвования ---------- */
const THANKS = [
  'Ты только что сделал чей-то день легче',
  'Вот так долги и превращаются в ноль',
  'Минус одна тревога у живого человека',
  'Маленькая сумма — большое дело',
  'Кто-то сегодня выдохнет. Благодаря тебе',
  'Добро возвращается. Проверено',
  'Ты не прошёл мимо. Это редкость',
  'Ещё на шаг ближе к нулю',
  'Мир стал чуть легче. Спасибо тебе',
  'Это правда важно. Спасибо',
];
function showThanks({ amount, closed, note }) {
  let k = Math.floor(Math.random() * THANKS.length);
  const last = Number(store.get('thanksLast'));
  if (k === last) k = (k + 1) % THANKS.length; // не повторяем подряд одну и ту же
  store.set('thanksLast', String(k));
  const el = document.createElement('div');
  el.className = 'thanks'; el.setAttribute('role', 'status');
  el.innerHTML = `<div class="thanks-in">
      <div class="thanks-sum display">+${rub(amount)}<span class="cur"> ₽</span></div>
      <p class="thanks-phrase display">${closed ? 'Долг в ноль. Это ты поставил точку 🎉' : THANKS[k]}</p>
      ${note ? `<p class="thanks-note">${esc(note)}</p>` : ''}
      <span class="thanks-tap">нажми, чтобы продолжить</span>
    </div>${Array.from({ length: 18 }, (_, n) => `<i class="spark" data-n="${n}"></i>`).join('')}`;
  el.querySelectorAll('.spark').forEach((s) => {
    s.style.left = Math.random() * 100 + '%';
    s.style.animationDelay = (Math.random() * 0.8).toFixed(2) + 's';
    s.style.animationDuration = (2 + Math.random() * 1.6).toFixed(2) + 's';
    const z = 6 + Math.random() * 10; s.style.width = s.style.height = z + 'px';
  });
  document.body.append(el);
  requestAnimationFrame(() => el.classList.add('show'));
  return new Promise((resolve) => {
    let done = false;
    const close = () => {
      if (done) return; done = true;
      el.classList.remove('show'); setTimeout(() => el.remove(), 350);
      document.removeEventListener('keydown', close); resolve();
    };
    el.onclick = close;
    setTimeout(() => document.addEventListener('keydown', close), 300);
    setTimeout(close, note ? 4200 : 3200);
  });
}

// Свайп-лента: история навигации хранится в текущей вкладке; не платим по жесту.
const swipeSeen = new Set(), swipeHistory = [], swipeForward=[];
let deckLast=null;
let swipeBusy = false, swipeEpoch = 0, swipePreload = null;
const reduceSwipeMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
function getSwipeNext() {
  if(swipeForward.length)return Promise.resolve({debt:swipeForward[swipeForward.length-1],forward:true});
  const ids = [...swipeSeen].slice(-100), key = String(me?.id || 0) + ':' + ids.join(',');
  if (ids.length >= 100) return Promise.resolve({debt:null});
  if (swipePreload?.key === key) return swipePreload.promise;
  const entry={key,promise:api('/debts/random?deck=1&seen=' + ids.join(','))};
  swipePreload=entry;
  entry.promise.catch(()=>{if(swipePreload===entry)swipePreload=null;});
  return entry.promise;
}
function waitSwipeTransition(card, maxMs=280) {
  if (!card || reduceSwipeMotion()) return Promise.resolve();
  return new Promise(resolve => {
    let timer;const end=e=>{if(e&&e.target!==card)return;clearTimeout(timer);card.removeEventListener('transitionend',end);resolve();};
    card.addEventListener('transitionend',end);timer=setTimeout(end,maxMs);
  });
}
const iconSkip = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M11 18l-6-6 6-6"/></svg>';
const iconHeart = '<svg width="27" height="27" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.8 9c0 4.5-8.8 10-8.8 10S3.2 13.5 3.2 9a4.7 4.7 0 0 1 8.8-2.2A4.7 4.7 0 0 1 20.8 9Z"/></svg>';
const iconUndo = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 5 5 10l5 5M5 10h8a6 6 0 0 1 6 6v2"/></svg>';
function amountCQ(value){const n=String(Math.round(Math.abs(Number(value)||0))).length;return (100/(n*.66+Math.floor((n-1)/3)*.28+.79)).toFixed(2);}
function makeSwipeCard(d) {
  const left=Math.max(0,d.amount-d.paid),pct=d.amount?Math.max(0,Math.min(100,d.paid/d.amount*100)):0;
  const template=document.createElement('template');
  const community=d.helpers?d.helpers+' '+plural(d.helpers,'человек помог','человека помогли','человек помогли'):'Пока никто не помог';
  template.innerHTML=`<article class="swipe-card" data-nosnippet id="swipeCard" aria-labelledby="swipeTitle">
    <div class="swipe-person"><div class="swipe-avatar" aria-hidden="true">${esc((d.author||'?')[0])}</div><div class="author-name"><b>${esc(d.author || 'Автор')}</b><div class="swipe-badge${d.verified_at ? ' checked' : ''}">${d.verified_at ? VERIFIED_ICON + ' Проверено' : 'Без проверки'}</div></div></div>
    <div class="ledger-num">№ ${d.id}</div>
    <div class="swipe-money">
      <div class="debt-kicker">Осталось погасить</div>
      <div class="swipe-amount display">${rub(left)}<small>₽</small></div>
      <div class="swipe-progress"><div class="meter-legend"><span>Погашено <b>${rub(d.paid)} ₽</b></span><b>${Math.floor(pct)}%</b></div><div class="swipe-progress-bar" role="progressbar" aria-label="Погашено" aria-valuenow="${Math.floor(pct)}" aria-valuemin="0" aria-valuemax="100"><i></i></div><div class="meter-total"><span>Всего ${rub(d.amount)} ₽</span></div></div>
    </div>
    <div class="swipe-story"><h1 id="swipeTitle" class="display">${esc(d.title)}</h1><p>${esc(d.story)}</p></div>
    <div class="swipe-card-foot"><span class="swipe-community"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M22 21v-2a4 4 0 0 0-3-3.9M15 3.1a4 4 0 0 1 0 7.8"/><circle cx="9" cy="7" r="4"/></svg>${esc(community)}</span><button type="button" class="swipe-textlink" data-story-details>Вся история <span aria-hidden="true">↗</span></button></div>
  </article>`;
  const card=template.content.firstElementChild;card.dataset.storyId=String(d.id);
  const money=card.querySelector('.swipe-amount');money.style.setProperty('--amt-cq',amountCQ(left)+'cqw');money.style.setProperty('--amt-vw',(amountCQ(left)*.68).toFixed(2)+'vw');
  card.querySelector('.swipe-progress-bar i').style.width=pct+'%';
  return card;
}
function renderSwipeHome(d, prepared=null) {
  document.body.classList.remove('flow-page');document.documentElement.classList.remove('flow-page');
  current=d;deckLast=d;
  history.replaceState({deck:true},'','/');
  document.body.classList.add('swipe-home');
  document.title='в ноль. — помощь людям с долгами';applyPageRobots('#/');
  const recent=swipeHistory.length;
  if (!d) {
    view.querySelector('.swipe-stage')?._wheelUnbind?.();for(const c of view.querySelectorAll('.swipe-card'))c._vnolUnbind?.();
    const seenAny=swipeSeen.size>0;
    view.innerHTML = `<div class="swipe-empty"><span class="swipe-k">ИСТОРИИ</span><h1 class="display">${seenAny?'На сегодня всё.':'Пока нет историй.'}</h1><p class="lead">${seenAny?'Ты дошёл до конца ленты. Любую историю можно найти в каталоге.':'Новые истории появятся здесь. Можно вернуться позже.'}</p><button class="btn" id="swipeReset">Начать снова</button>${recent ? '<button class="swipe-textlink" id="swipeEmptyBack">Предыдущая история</button>' : ''}<a class="swipe-textlink" href="/catalog">Все долги</a></div>`;
    $('#swipeReset').onclick = () => { swipeSeen.clear(); swipeHistory.length=0;swipeForward.length=0;swipePreload=null;nextSwipe(false); };
    if ($('#swipeEmptyBack')) $('#swipeEmptyBack').onclick = () => renderSwipeHome(swipeHistory.pop());
    return;
  }

  swipeSeen.add(d.id);
  const left=Math.max(0,d.amount-d.paid);
  const helpable=!!d.card && left>0 && !d.hidden && me?.id!==d.user_id && !mineIds.includes(d.user_id);
  if (!view.querySelector('.swipe-layout')) {
  view.innerHTML = `<div class="swipe-layout">
    <section class="swipe-stage" aria-label="Лента историй">
      <div class="swipe-viewport"><div class="swipe-stack">

      </div></div>
      <div class="swipe-actions">
        <button class="swipe-action ghost" id="swipeSkip" type="button">${iconSkip}<span>Дальше</span></button>
        <button class="swipe-action undo" id="swipeBack" type="button" aria-label="Вернуться к предыдущей истории" title="Предыдущая история" ${recent ? '' : 'disabled'}>${iconUndo}</button>
        <button class="swipe-action primary" id="swipeHelp" type="button">${iconHeart}<span>${helpable ? 'Помочь' : 'Открыть'}</span></button>
      </div>
      <p class="swipe-hint"><span class="touch-tip">Листай влево · Вправо, чтобы помочь</span><span class="pointer-tip"><kbd>←</kbd> Дальше <span aria-hidden="true">·</span> <kbd>→</kbd> Помочь <span aria-hidden="true">·</span> Можно листать трекпадом</span></p>
      <p class="swipe-sr" role="status" aria-live="polite">${esc(d.title)}, осталось ${rub(left)} рублей</p>
    </section>
  </div>`;

  }
  const stack=view.querySelector('.swipe-stack');
  const card=prepared||makeSwipeCard(d);
  card.id='swipeCard';card.querySelector('h1').id='swipeTitle';card.setAttribute('aria-labelledby','swipeTitle');
  card.classList.remove('swipe-incoming','swipe-outgoing','deck-under','dragging','gripped');card.style.removeProperty('transform');card.style.removeProperty('visibility');card.style.removeProperty('opacity');
  card.removeAttribute('aria-hidden');card.removeAttribute('inert');card.removeAttribute('aria-busy');
  if(stack.firstElementChild!==card||stack.children.length!==1){for(const c of stack.querySelectorAll('.swipe-card'))if(c!==card)c._vnolUnbind?.();stack.replaceChildren(card)}
  if(typeof card.querySelector('.swipe-progress-bar i').animate==='function'&&!reduceSwipeMotion()){
    const bar=card.querySelector('.swipe-progress-bar i');bar.animate([{transform:'scaleX(.88)'},{transform:'scaleX(1)'}],{duration:420,easing:'cubic-bezier(.15,.75,.22,1)'});
  }
  const status=view.querySelector('.swipe-sr[role=status]');
  status.textContent=d.title+', осталось '+rub(left)+' рублей';
  $('#swipeSkip').disabled=false;
  $('#swipeBack').disabled=!recent;
  $('#swipeHelp').disabled=false;
  $('#swipeHelp span').textContent=helpable?'Помочь':'Открыть';
  const openDetails=()=>{
    if(swipeBusy)return;
    view.querySelector('.swipe-stage')?._wheelUnbind?.();card._vnolUnbind?.();history.pushState({swipe:true},'','/d/'+d.id);renderDebt(d);
    window.scrollTo(0,0);document.querySelector('main')?.scrollTo(0,0);
  };
  const help=()=>helpable?openSwipeAmount(d):openDetails();
  $('#swipeHelp').onclick=()=>{if(!swipeBusy)help()};
  const readButton=card.querySelector('[data-story-details]');
  readButton.onclick=()=>openDeckStory(d,readButton,openDetails);
  view.querySelector('.swipe-stage').removeAttribute('aria-busy');
  $('#swipeSkip').onclick=()=>nextSwipe(true);
  $('#swipeBack').onclick=()=>previousSwipe();
  const commitGesture=decision=>{
    if(decision==='skip')return nextSwipe(true);
    if(swipeBusy)return;
    if(card.isConnected&&current?.id===d.id)help();
  };
  const enabled=()=>!swipeBusy&&card.isConnected&&document.body.classList.contains('swipe-home')&&!document.querySelector('dialog[open]');
  card._deckGesture={enabled,commitGesture};
  window.VNOLSwipe.bind(card,commitGesture,enabled);
  window.VNOLSwipe.bindTrackpad(view.querySelector('.swipe-stage'),()=>{const active=stack.querySelector('#swipeCard');return active?._deckGesture?.enabled()?active:null},(active,choice)=>active._deckGesture.commitGesture(choice));
  const prefetch=getSwipeNext(),prefetchEntry=swipePreload;
  prefetch.then(result=>{
    if(current!==d||!card.isConnected||swipeBusy||currentRoute()!=='#/')return;
    if(!result.forward&&swipePreload!==prefetchEntry)return;
    const under=result.debt?makeSwipeCard(result.debt):Object.assign(document.createElement('article'),{className:'swipe-card deck-end',innerHTML:'<span>ЛЕНТА</span><strong>Истории закончились</strong><p>Все истории можно найти в каталоге.</p>'});
    under.removeAttribute('id');under.querySelector('h1')?.removeAttribute('id');under.removeAttribute('aria-labelledby');
    under.classList.add('deck-under');under.setAttribute('aria-hidden','true');under.setAttribute('inert','');
    if(prefetchEntry&&!result.forward&&result.debt)prefetchEntry.card=under;
    stack.prepend(under);
  }).catch(()=>{});

}
async function animateSwipeSwap(old,next,direction) {
  if(!old||!old.isConnected||!next)return;
  const stack=old.parentElement;
  for(const other of stack.querySelectorAll('.deck-under'))if(other!==next)other.remove();
  next.classList.remove('deck-under');next.classList.add('swipe-incoming');next.id='swipeIncoming';
  if(next.querySelector('h1')){next.querySelector('h1').id='swipeIncomingTitle';next.setAttribute('aria-labelledby','swipeIncomingTitle');}
  next.setAttribute('aria-hidden','true');next.setAttribute('inert','');
  old.classList.add('swipe-outgoing');old.setAttribute('aria-busy','true');
  if(next.parentElement!==stack)stack.prepend(next);
  if(reduceSwipeMotion()||typeof old.animate!=='function')return;
  const start=old.style.transform||getComputedStyle(old).transform,from=start==='none'?'translate3d(0,0,0)':start;
  let rendered={m41:0,m42:0};try{rendered=new DOMMatrix(getComputedStyle(old).transform)}catch{}const w=old.offsetWidth;
  const exitX=direction*(Math.max(Math.abs(rendered.m41),w)+Math.min(120,w*.18)),exitY=rendered.m42*.65;
  // The next actual story stays at full opacity at all times. Only the front canvas leaves.
  const exit=old.animate([{transform:from,opacity:1,offset:0},{transform:'translate3d('+exitX+'px,'+exitY+'px,0) rotate('+(direction*3)+'deg)',opacity:0,offset:1}],{duration:Math.round(Math.max(155,Math.min(285,280-100*Math.abs(rendered.m41)/Math.max(w,1)))),easing:'cubic-bezier(.12,.75,.25,1)',fill:'forwards'});
  let timer;try{await Promise.race([exit.finished.catch(()=>{}),new Promise(r=>{timer=setTimeout(r,370)})]);}finally{clearTimeout(timer);old.style.visibility='hidden';exit.cancel();}

}
function disableSwipeControls() {
 view.querySelector('.swipe-stage')?.setAttribute('aria-busy','true');
}
async function previousSwipe(){
 if(swipeBusy||!swipeHistory.length)return;
 swipeBusy=true;const epoch=++swipeEpoch,old=$('#swipeCard'),d=swipeHistory[swipeHistory.length-1],next=makeSwipeCard(d);
 disableSwipeControls();
 try{await animateSwipeSwap(old,next,1);if(epoch!==swipeEpoch||currentRoute()!=='#/')return;swipeForward.push(current);swipeHistory.pop();swipePreload=null;renderSwipeHome(d,next);}
 finally{if(epoch===swipeEpoch)swipeBusy=false;}
}
function openDeckStory(d,trigger,details){
  if(swipeBusy||document.querySelector('dialog[open]'))return;
  const dialog=document.createElement('dialog');dialog.className='reading-sheet';if(typeof dialog.showModal!=='function'){details();return;}
  dialog.setAttribute('aria-labelledby','readHeading');
  dialog.innerHTML=`<div class="reading-inner"><div class="reading-top"><span>ИСТОРИЯ № ${d.id}</span><button type="button" class="read-close" aria-label="Закрыть историю" autofocus>×</button></div><h2 id="readHeading">${esc(d.title)}</h2><p class="read-by">${esc(d.author||'Автор')}</p><p class="read-story">${esc(d.story)}</p><button class="read-full" type="button">Открыть страницу долга <span aria-hidden="true">↗</span></button></div>`;
  document.body.append(dialog);
  dialog.querySelector('.read-close').onclick=()=>dialog.close();
  dialog.querySelector('.read-full').onclick=()=>{dialog.close();details()};
  dialog.addEventListener('click',e=>{if(e.target===dialog)dialog.close()});
  dialog.addEventListener('close',()=>{dialog.remove();if(trigger.isConnected)trigger.focus({preventScroll:true})},{once:true});dialog.showModal();
}
// Gesture only opens an amount chooser; an explicit second action opens the original transfer flow.
function openSwipeAmount(d) {
  if (swipeBusy || document.querySelector('dialog[open]') || current?.id !== d.id) return;
  const left = Math.max(0, d.amount-d.paid);
  if (!d.card || d.hidden || left <= 0 || me?.id === d.user_id || mineIds.includes(d.user_id)) return;
  if (left < minPay) { toast('Остаток меньше минимальной суммы помощи'); return; }
  const opts = [...new Set([minPay,100,500,1000])].filter(n => n<=left);
  const el=document.createElement('dialog'); el.className='swipe-sheet';if(typeof el.showModal!=='function'){toast('Для выбора суммы открой историю в современном браузере');return;} el.setAttribute('aria-labelledby','swipeSheetTitle');
  el.innerHTML=`<div class="swipe-sheet-inner"><button type="button" class="swipe-sheet-close" aria-label="Закрыть" autofocus>×</button><span class="swipe-sheet-eyebrow">СУММА ПОМОЩИ</span><h2 class="display" id="swipeSheetTitle">Сколько хочешь<br>перевести?</h2><p class="swipe-sheet-debt">${esc(d.title)} · осталось ${rub(left)} ₽</p><form novalidate><div class="swipe-sheet-options">${opts.map(n=>`<button type="button" data-amount="${n}">${rub(n)} ₽</button>`).join('')}</div><label class="swipe-sheet-label">Своя сумма<div class="swipe-sheet-field"><input type="text" name="sum" inputmode="numeric" autocomplete="off" placeholder="0" maxlength="15" aria-label="Своя сумма помощи" required><b aria-hidden="true">₽</b></div></label><p class="swipe-sheet-error" role="alert"></p><button type="submit" class="swipe-sheet-continue" disabled>Продолжить</button><p class="swipe-sheet-note">${'На следующем шаге будут реквизиты автора. Сайт не списывает деньги.'}</p></form></div>`;
  document.body.append(el);
  const form=el.querySelector('form'), input=form.elements.sum, submit=form.querySelector('[type=submit]'), err=form.querySelector('.swipe-sheet-error');
  function validate() { const n=Number(input.value.replace(/\D/g,'')); const valid=Number.isSafeInteger(n)&&n>=minPay&&n<=left;err.textContent=input.value&&!valid?(n<minPay?'Минимум '+rub(minPay)+' ₽':'Осталось только '+rub(left)+' ₽'):'';input.setAttribute('aria-invalid',String(!!input.value&&!valid));submit.disabled=!valid; submit.textContent=valid?'Продолжить с '+rub(n)+' ₽':'Продолжить'; form.querySelectorAll('[data-amount]').forEach(b=>{const on=+b.dataset.amount===n;b.classList.toggle('on',on);b.setAttribute('aria-pressed',String(on))}); return valid?n:0; }
  function formatSum(){const raw=input.value,caret=input.selectionStart??raw.length, before=raw.slice(0,caret).replace(/\D/g,'').length;const digits=raw.replace(/\D/g,'').slice(0,12);const out=digits?digits.replace(/\B(?=(\d{3})+(?!\d))/g,' '):'';if(raw!==out){input.value=out;let index=0,count=0;while(index<out.length&&count<before){if(/\d/.test(out[index]))count++;index++;}try{input.setSelectionRange(index,index)}catch{}}}
  input.oninput=()=>{formatSum();validate();};
  form.querySelectorAll('[data-amount]').forEach(b=>b.onclick=()=>{input.value=b.dataset.amount;formatSum();err.textContent='';validate();});
  form.onsubmit=e=>{e.preventDefault();const n=validate();if(!n){err.textContent='Укажи сумму от '+rub(minPay)+' до '+rub(left)+' ₽';return;} if(current?.id!==d.id){el.close();return;} history.replaceState({swipe:true},'',location.pathname); el.close(); openXfer(d,n);};
  el.querySelector('.swipe-sheet-close').onclick=()=>el.close();
  el.addEventListener('click',e=>{if(e.target===el) el.close();});
  el.addEventListener('close',()=>el.remove(),{once:true});
  el.showModal();
}
async function nextSwipe(push=true) {
 if(swipeBusy)return;
 swipeBusy=true;
 const epoch=++swipeEpoch,before=current,old=$('#swipeCard');
 disableSwipeControls();
 try{
   const promise=getSwipeNext(), entry=swipePreload;
   const {debt,forward}=await promise;
   if(epoch!==swipeEpoch||currentRoute()!=='#/')return;
   const under=old?.parentElement?.querySelector('.deck-under');const next=debt?((under?.dataset.storyId===String(debt.id)?under:null)||(!forward&&entry?.card)||makeSwipeCard(debt)):null;
   if(old&&(next||under))await animateSwipeSwap(old,next||under,-1);
   if(epoch!==swipeEpoch||currentRoute()!=='#/')return;
   swipePreload=null;
   if(forward)swipeForward.pop();
   if(push&&before)swipeHistory.push(before);
   renderSwipeHome(debt,next);
 }catch(e){
   if(epoch===swipeEpoch&&currentRoute()==='#/'){if(before)renderSwipeHome(before);else{view.innerHTML='<div class="swipe-empty"><h1>Не удалось загрузить истории</h1><p>Проверь соединение и попробуй снова.</p><button type="button" class="btn" id="retryDeck">Повторить</button></div>';$('#retryDeck').onclick=()=>nextSwipe(false)}toast('Не удалось загрузить историю. Попробуй ещё раз.');}
 }finally{if(epoch===swipeEpoch)swipeBusy=false;}
}
async function nextDebt() {
  if (!helpMode) { history.replaceState(null,'','/'); return nextSwipe(false); }
  renderDebt((await api('/debts/next?after=' + (current?.id || 0))).debt, '/');
}
async function randomDebt() {
  if (!helpMode) { history.replaceState(null,'','/'); return nextSwipe(false); }
  renderDebt((await api('/debts/random?exclude=' + (current?.id || 0))).debt, '/');
}
document.addEventListener('keydown', (e) => {
  if (e.repeat || (e.target.closest('button,a')&&!e.target.closest('.swipe-actions')) || document.querySelector('dialog[open]') || !/^#\/(d\/\d+)?$/.test(currentRoute()) || e.target.closest('input,textarea,select,[contenteditable=true],nav') || e.altKey || e.ctrlKey || e.metaKey) return;
  if (document.body.classList.contains('swipe-home')) {
    if (e.key === 'ArrowLeft' || ['r','R','к','К'].includes(e.key)) { e.preventDefault(); nextSwipe(true); }
    if (e.key === 'ArrowRight') { e.preventDefault(); $('#swipeHelp')?.click(); }
    return;
  }
  if (e.key === 'ArrowRight') {e.preventDefault();$('#nextBtn')?.click();}
  if (['r','R','к','К'].includes(e.key)) {e.preventDefault();$('#rndBtn')?.click();}
});

/* ---------- Вывод собранного автору долга ---------- */
const OWN_ACTIONS = (d) => `<div class="own-actions"><button class="btn ghost share-own" id="shareOwn"><svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M10 2.5v10M6 6.5l4-4 4 4M4 11v4.5A1.5 1.5 0 0 0 5.5 17h9a1.5 1.5 0 0 0 1.5-1.5V11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>${d.paid > 0 ? 'Поделиться прогрессом' : 'Поделиться долгом'}</button>${BELL_HTML}${d.paid === 0 ? '<button class="btn ghost bell del" type="button" id="delBtn" title="Удалить долг (пока нет пополнений)" aria-label="Удалить долг"><svg viewBox="0 0 20 20" width="17" height="17" aria-hidden="true"><path d="M4 6h12M8 6V4.5h4V6M6 6l.7 10h6.6L14 6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg><span></span></button>' : ''}</div>`;
function wireOwnActions(d, box) {
  const share = $('#shareOwn');
  share.hidden = !!d.hidden;
  share.onclick = async () => {
    if (d.hidden) return;
    if (!d.paid) return openShare({ kind: 'new', debt: d });
    share.disabled = true;
    try {
      const { progress } = await api(`/debts/${d.id}/share-progress`);
      if (share.isConnected && current === d) await openShare({ kind: 'own', progress });
    } catch (e) { toast(e.message); }
    finally { share.disabled = false; }
  };
  wireBell(box.querySelector('.bell:not(.del)'));
  if ($('#delBtn')) $('#delBtn').onclick = () => deleteDebt(d);
}
// Свой долг: карта для переводов и действия
async function loadPayout(d) {
  const box = $('#payoutBox');
  if (!box) return;
  {
    box.innerHTML = `<div class="payout">
        <div class="card-box"><span>${d.card ? `Переводы приходят на карту <b>•••• ${esc(d.card.slice(-4))}</b>` : '<b>Укажи карту</b> — без неё помочь твоему долгу нельзя'}</span>
        <button class="btn${d.card ? ' ghost' : ''}" id="cardBtn">${d.card ? 'Сменить карту' : 'Указать карту'}</button></div>
      </div>
      <p class="payout-note">${d.card ? `Собрано ${rub(d.paid)} ₽ — засчитаны переводы с проверенными чеками.` : 'Люди будут переводить помощь напрямую тебе и прикладывать чек — сайт проверит его сам.'}</p>
      ${d.paid < d.amount && (canEdit(d) || d.paid > 0) ? `<div class="own-manage">
        ${canEdit(d) ? `<button class="btn ghost" type="button" id="editBtn">✏️ Изменить долг</button><span>можно ещё ${Math.max(1, Math.round((d.created_at + 864e5 - Date.now()) / 36e5))} ч, пока нет пополнений</span>` : ''}
        ${d.paid > 0 ? `<button class="btn ghost" type="button" id="closeBtn">🏁 Закрыть досрочно</button><span>если остаток закрыл сам или долг списали</span>` : ''}
      </div>` : ''}
      ${OWN_ACTIONS(d)}
      ${verifyHtml(d)}
      ${threadsBox(d)}
      <div class="ref-box" id="refBox"></div>
      ${d.paid > 0 || d.helpers ? '<button class="linkbtn hist-open" id="histBtn" type="button">История помощи и чеки</button><div class="hist" id="hist" hidden></div>' : ''}`;
    $('#cardBtn').onclick = () => openCard(d);
    if ($('#editBtn')) $('#editBtn').onclick = () => openEdit(d);
    if ($('#closeBtn')) $('#closeBtn').onclick = () => closeEarly(d);
    wireVerify(d); wireThreads(d);
    loadRefs(d);
    if ($('#histBtn')) $('#histBtn').onclick = () => toggleHistory(d);
    wireOwnActions(d, box);
  }
}

/* ---------- Своя ссылка: счётчик переходов, «поделиться», виджет ---------- */
const copyText = async (t, msg = 'Скопировано') => { try { await navigator.clipboard.writeText(t); toast(msg); } catch { toast(t); } };
async function loadRefs(d) {
  const box = $('#refBox');
  if (!box) return;
  let r; try { r = await api('/me/refs'); } catch { return; }
  if (!box.isConnected) return;
  const origin = location.origin, closed = d.paid >= d.amount, left = Math.max(0, d.amount - d.paid);
  const link = `${origin}/d/${d.id}?r=${r.code}`, card = `${origin}/p/${d.user_id}?r=${r.code}`;
  const msg = closed ? `Мой долг закрыт в ноль — спасибо всем, кто помог! Вот как это было:` : `Помогите закрыть мой долг: «${d.title}». Осталось ${rub(left)} ₽ — можно помочь от ${minPay} ₽, перевод напрямую мне.`;
  const enc = encodeURIComponent;
  const nets = [
    ['Telegram', `https://t.me/share/url?url=${enc(link)}&text=${enc(msg)}`],
    ['ВКонтакте', `https://vk.com/share.php?url=${enc(link)}&title=${enc(msg)}`],
    ['WhatsApp', `https://wa.me/?text=${enc(msg + ' ' + link)}`],
    ['Threads', `https://www.threads.net/intent/post?text=${enc(msg + ' ' + link)}`],
  ];
  const img = `${origin}/og/w/${d.id}.png`;
  const html = `<a href="${link}"><img src="${img}" width="600" alt="${esc(d.title)} — помочь на «в ноль.»"></a>`;
  const bb = `[url=${link}][img]${img}[/img][/url]`;
  const stat = r.visits ? `<b>${r.visits}</b> ${plural(r.visits, 'переход', 'перехода', 'переходов')}${r.week ? ` · ${r.week} за неделю` : ''}${r.helpers ? ` · помогли <b>${r.helpers}</b> ${plural(r.helpers, 'человек', 'человека', 'человек')} на <b>${rub(r.sum)} ₽</b>` : ''}` : 'пока никто — поделись первым';
  box.innerHTML = `<div class="ref-h"><b>Твоя ссылка</b><span>По ней видно, сколько людей ты привёл: ${stat}</span></div>
    <div class="au-copy"><code>${esc(link.replace(/^https?:\/\//, ''))}</code><button class="btn ghost" type="button" data-copy="link">Скопировать</button></div>
    <div class="ref-nets">${nets.map(([n, u]) => `<a class="chip" href="${esc(u)}" target="_blank" rel="noopener">${n}</a>`).join('')}<button class="chip" type="button" data-copy="msg">Текст + ссылка</button></div>
    <div class="ref-more">
      <div class="ref-card"><span>Визитка со всеми твоими долгами — для шапки Threads и Instagram:</span><div class="au-copy"><code>${esc(card.replace(/^https?:\/\//, ''))}</code><button class="btn ghost" type="button" data-copy="card">Скопировать</button></div></div>
      <details class="ref-widget"><summary>Виджет с прогрессом — для сайта, блога, форума</summary>
        <img src="/og/w/${d.id}.png?t=${d.paid}" alt="" width="600" height="170" loading="lazy">
        <p>Картинка сама обновляется после каждого пополнения, если вставить её по ссылке — на сайт, в блог, на форум. В Telegram и ВК она сохранится снимком на момент публикации.</p>
        <div class="ref-codes"><button class="btn ghost" type="button" data-copy="html">Код для сайта (HTML)</button><button class="btn ghost" type="button" data-copy="bb">Код для форума</button><button class="btn ghost" type="button" data-copy="img">Ссылка на картинку</button></div>
      </details>
    </div>`;
  const texts = { link, card, msg: `${msg} ${link}`, html, bb, img };
  box.querySelectorAll('[data-copy]').forEach((b) => b.onclick = () => copyText(texts[b.dataset.copy], b.dataset.copy === 'link' || b.dataset.copy === 'card' ? 'Ссылка скопирована' : 'Скопировано'));
}

// Ссылка на свою карточку не исчезает после перезагрузки; для гостя помощь
// хранится на сервере и привязана к уже существующей cookie gid.
async function loadMyHelp(d) {
  const box = $('#myHelp');
  if (!box) return;
  let r;
  try { r = await api(`/debts/${d.id}/my-help`); } catch { return; }
  if (current !== d || !box.isConnected) return;
  if (!r.receipts?.length) { box.hidden = true; box.replaceChildren(); return; }
  const rows = r.receipts;
  const pending = rows.some((r) => r.status === 'flag');
  box.innerHTML = `<div class="my-help-head"><b>Моя помощь</b>${pending ? '<button type="button" class="linkbtn inline" id="myHelpRefresh">Обновить статус</button>' : ''}</div>
    ${rows.map((r) => `<div class="my-help-row"><div><b>${rub(r.amount)} ₽</b><span>${r.status === 'ok' ? 'Чек принят' : r.status === 'flag' ? 'Чек на проверке' : 'Зачисление отменено'}</span></div>
      ${r.status === 'ok' ? `<button type="button" class="btn ghost" data-help-share="${r.id}">Поделиться</button>` : ''}</div>`).join('')}
    ${pending ? '<small>После подтверждения чека здесь появится карточка для публикации.</small>' : ''}`;
  box.hidden = false;
  box.querySelectorAll('[data-help-share]').forEach((b) => b.onclick = async () => {
    // Перед новой публикацией заново проверяем статус: зачисление могло быть отменено.
    b.disabled = true;
    try {
      const latest = await api(`/debts/${d.id}/my-help`);
      const receipt = latest.receipts.find((r) => String(r.id) === b.dataset.helpShare);
      if (!b.isConnected || current !== d) return;
      if (receipt?.status === 'ok') await openShare({ kind: 'paid', amount: receipt.amount });
      else { toast('Чек больше не подтверждён'); loadMyHelp(d); }
    } catch (e) { toast(e.message); }
    finally { b.disabled = false; }
  });
  if ($('#myHelpRefresh')) $('#myHelpRefresh').onclick = () => loadMyHelp(d);
}

/* ---------- Перевод на карту автора + PDF-чек ---------- */
const xferDlg = $('#xfer');
let xferDebt = null, xferPdf = null;
function openXfer(d, amount) {
  xferDebt = d; xferPdf = null;
  $('#xferTitle').textContent = amount ? `Переведи ${rub(amount)} ₽ автору` : 'Переведи автору любую сумму';
  $('#xferCard').textContent = fmtCard(d.card);
  $('#xferFileName').textContent = 'Выбрать чек (PDF или скриншот)';
  $('#xferDrop').classList.remove('has');
  $('#xferFile').value = '';
  $('#xferErr').textContent = '';
  $('#xferSubmit').disabled = true;
  $('#xferSubmit').textContent = 'Отправить чек';
  $('#xferSum').value = amount ? String(amount) : '';
  xferDlg.showModal();
}
const closeXfer = () => { if (xferDlg.open) xferDlg.close(); xferPdf = null; };
$('#xferClose').onclick = closeXfer;
xferDlg.addEventListener('cancel', (e) => { e.preventDefault(); closeXfer(); });
xferDlg.addEventListener('click', (e) => { if (e.target === xferDlg) closeXfer(); });
$('#xferMemoCopy').onclick = async () => {
  const t = $('#xferMemo').textContent;
  try { await navigator.clipboard.writeText(t); toast('Текст скопирован — вставь его в сообщение к переводу'); } catch { toast(t); }
};
$('#xferCopy').onclick = async () => {
  const num = (xferDebt?.card || '');
  try { await navigator.clipboard.writeText(num); toast('Номер карты скопирован'); }
  catch { toast(fmtCard(num)); }
};
// Чек: PDF из банка или скриншот. Большие картинки ужимаем в браузере (до ~2000 px, JPEG), чтобы влезли в 3 МБ
const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';
const isImg = (f) => /^image\//.test(f.type) || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name);
const readUrl = (blob) => new Promise((ok, no) => { const rd = new FileReader(); rd.onload = () => ok(String(rd.result)); rd.onerror = no; rd.readAsDataURL(blob); });
async function shrinkImage(file) {
  if (file.size <= 1.5 * 1024 * 1024 && /^image\/(jpeg|png|webp)$/.test(file.type)) return file;
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    const cv = document.createElement('canvas'); cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
    cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
    const out = await new Promise((ok) => cv.toBlob(ok, 'image/jpeg', 0.85));
    return out && out.size < file.size ? out : file;
  } catch { return file; } // например, HEIC в браузере без поддержки — отправим как есть
}
async function takeXferFile(file) {
  $('#xferErr').textContent = '';
  if (!file) return;
  if (!isPdf(file) && !isImg(file)) { $('#xferErr').textContent = 'Нужен чек: PDF из приложения банка или скриншот'; return; }
  let blob = file;
  if (isImg(file)) { $('#xferFileName').textContent = 'Готовим картинку…'; blob = await shrinkImage(file); }
  if (blob.size > 3 * 1024 * 1024) { $('#xferErr').textContent = 'Файл больше 3 МБ — пришли PDF-чек или скриншот поменьше'; $('#xferFileName').textContent = 'Выбрать чек'; return; }
  try {
    xferPdf = (await readUrl(blob)).replace(/^data:[^,]*,/, '');
    $('#xferFileName').textContent = (isPdf(file) ? '📄 ' : '🖼 ') + file.name;
    $('#xferDrop').classList.add('has');
    $('#xferSubmit').disabled = false;
  } catch { $('#xferErr').textContent = 'Не получилось открыть файл'; }
}
$('#xferFile').onchange = (e) => takeXferFile(e.target.files[0]);
const drop = $('#xferDrop');
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('drag'); });
drop.addEventListener('dragleave', () => drop.classList.remove('drag'));
drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('drag'); takeXferFile(e.dataTransfer.files[0]); });
$('#xferSubmit').onclick = async () => {
  if (!xferPdf || !xferDebt) return;
  const btn = $('#xferSubmit');
  const sum = Number($('#xferSum').value);
  if (!sum) { $('#xferErr').textContent = 'Укажи, сколько ты перевёл'; return $('#xferSum').focus(); }
  if (sum < minPay) { $('#xferErr').textContent = `Минимум ${minPay} ₽`; return; }
  btn.disabled = true; btn.textContent = 'Отправляем…'; $('#xferErr').textContent = '';
  try {
    const wish = ($('#wish')?.value || '').trim();
    const r = await api(`/debts/${xferDebt.id}/receipt`, wish ? { pdf: xferPdf, amount: sum, wish } : { pdf: xferPdf, amount: sum });
    closeXfer(); btn.disabled = false; btn.textContent = 'Отправить чек';
    afterPaid({ debt: r.debt, amount: r.paid, earnedPost: r.earnedPost, guest: r.guest, receiptStatus: r.receiptStatus });
  } catch (err) {
    $('#xferErr').textContent = err.message;
    btn.disabled = false; btn.textContent = 'Отправить чек';
  }
};

/* ---------- Карта автора для переводов ---------- */
const cardDlg = $('#cardDlg');
let cardDebt = null;
function openCard(d) {
  cardDebt = d;
  const f = $('#cardForm');
  f.card.value = ''; f.password.value = ''; f.cardPublic.checked = false;
  $('#cardErr').textContent = '';
  cardDlg.showModal();
  setTimeout(() => f.card.focus(), 30);
}
const closeCard = () => { if (cardDlg.open) cardDlg.close(); $('#cardForm').password.value = ''; };
$('#cardClose').onclick = closeCard;
cardDlg.addEventListener('cancel', (e) => { e.preventDefault(); closeCard(); });
cardDlg.addEventListener('click', (e) => { if (e.target === cardDlg) closeCard(); });
const cardMask = (e) => { const v = e.target.value.replace(/\D/g, '').slice(0, 19); e.target.value = v.replace(/(\d{4})(?=\d)/g, '$1 '); };
$('#cardForm').card.oninput = cardMask;
$('#cardForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target, btn = $('#cardSubmit');
  const card = f.card.value.replace(/\D/g, '');
  if (card.length < 16) return ($('#cardErr').textContent = 'Проверь номер карты');
  if (!f.password.value) return ($('#cardErr').textContent = 'Введи пароль');
  if (!f.cardPublic.checked) return ($('#cardErr').textContent = 'Без согласия номер не показать — а значит, и перевести не получится');
  btn.disabled = true;
  try {
    const r = await api(`/debts/${cardDebt.id}/card`, { card, password: f.password.value, cardPublic: true });
    closeCard();
    toast('Карта сохранена');
    if (current && current.id === cardDebt.id) renderDebt(r.debt);
  } catch (err) { $('#cardErr').textContent = err.message; }
  finally { btn.disabled = false; }
};

/* ---------- Жалоба и модерация ---------- */
const repDlg = $('#rep');
let repDebt = null;
function openReport(d) {
  repDebt = d;
  $('#repForm').reset(); $('#repErr').textContent = '';
  $('#repReason').textContent = `Долг №${d.id} «${d.title}». Что не так? Модератор проверит.`;
  repDlg.showModal();
}
const closeReport = () => { if (repDlg.open) repDlg.close(); };
$('#repClose').onclick = closeReport;
repDlg.addEventListener('click', (e) => { if (e.target === repDlg) closeReport(); });
$('#repForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target, reason = f.reason.value;
  if (!reason) return ($('#repErr').textContent = 'Выбери причину');
  $('#repSubmit').disabled = true;
  try {
    const r = await api(`/debts/${repDebt.id}/report`, { reason, note: f.note.value });
    closeReport(); toast(r.already ? 'Ты уже жаловался на этот долг' : 'Спасибо, жалоба отправлена');
  } catch (err) { $('#repErr').textContent = err.message; }
  finally { $('#repSubmit').disabled = false; }
};
async function moderate(d) {
  const hide = !d.hidden;
  if (!confirm(hide ? `Скрыть долг №${d.id} от всех?` : `Вернуть долг №${d.id} и сбросить жалобы?`)) return;
  try { const r = await api(`/admin/debts/${d.id}/hide`, { hidden: hide }); toast(hide ? 'Долг скрыт' : 'Долг возвращён'); renderDebt(r.debt); }
  catch (e) { toast(e.message); }
}

/* ---------- Выложить долг: помощь → форма ---------- */
async function newView() {
  if (!me) {
    if (!current) view.innerHTML='<p class="lead center">Сначала войди в профиль.</p>';
    return openAuth({
      mode: 'register',
      reason: 'Чтобы выложить долг, нужен аккаунт — это 20 секунд.',
      then: () => newView(),
      cancel: () => { if (location.hash === '#/new') location.hash='#/'; },
    });
  }
  if (me.openDebt) { toast('У тебя уже есть открытый долг — новый можно выложить, когда он закроется'); location.hash = '#/d/' + me.openDebt; return; }
  if (!me.canPost && paidPost) return publishChoice();
  if (!me.canPost) {
    helpMode = true; current = null;
    if (entryId) { try { return renderDebt((await api('/debts/' + entryId)).debt); } catch {} }
    return randomDebt();
  }
  history.replaceState(null, '', '/#/new');
  document.title = 'Выложить долг · в ноль.';
  document.body.classList.remove('on-debt'); // форма длиннее экрана — футер не прибиваем
  document.body.classList.add('draft-screen');
  view.innerHTML = `<section class="publish-screen" aria-labelledby="publish-heading">
    <ol class="publish-steps" aria-label="Этапы публикации"><li>1. Доступ открыт</li><li aria-current="step">2. История</li></ol>
    <h1 id="publish-heading">Новая история</h1>
    <form id="f">
      <label>Сколько, ₽<input class="field big" name="amount" inputmode="numeric" maxlength="12" placeholder="25 000" required></label>
      <label>Что за долг<input class="field" name="title" maxlength="80" placeholder="Например: кредитка после переезда" required></label>
      <label>История<textarea class="field" name="story" maxlength="1000" placeholder="Коротко и честно: откуда долг и зачем нужна помощь" required></textarea></label>
      ${'<label>Карта для переводов<input class="field" name="card" inputmode="numeric" autocomplete="cc-number" maxlength="23" placeholder="2200 0000 0000 0000" required></label>'}
      <div class="checks">
        <label class="check"><input type="checkbox" name="consentPublic"><span>Даю <a href="/consent-public" target="_blank">согласие на публикацию</a> имени и сведений о долге</span></label>
        <label class="check"><input type="checkbox" name="truth"><span>Мне есть 18, история правдива, долг мой</span></label>
        ${'<label class="check"><input type="checkbox" name="cardPublic"><span>Согласен, чтобы номер карты был виден на странице долга. Понимаю, что сайт только размещает мою историю и реквизиты и <a href="/offer" target="_blank">не принимает на себя риски</a> по моему счёту</span></label>'}
      </div>
      <div class="err" id="err"></div>
      <button class="btn">Выложить</button>
      <p class="form-note">Помощь приходит переводами прямо на твою карту — сайт деньги не принимает. Каждый перевод засчитывается по чеку. Условия — в <a href="/offer" target="_blank">оферте</a>.</p>
    </form><div class="publish-foot"><a href="/offer/">Оферта</a><a href="/privacy/">Конфиденциальность</a></div></section>`;
  const amt = $('[name=amount]');
  amt.oninput = () => { const v = amt.value.replace(/\D/g, '').slice(0, 8); amt.value = v ? rub(Number(v)) : ''; };
  if ($('#f').card) $('#f').card.oninput = cardMask;
  $('#f').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    const data = { title: f.title.value, story: f.story.value, amount: Number(f.amount.value.replace(/\D/g, '')), consentPublic: f.consentPublic.checked, truth: f.truth.checked };
    {
      data.card = f.card.value.replace(/\D/g, ''); data.cardPublic = f.cardPublic.checked;
      if (data.card.length < 16) return ($('#err').textContent = 'Укажи карту — на неё будут приходить переводы');
    }
    if (!data.consentPublic) return ($('#err').textContent = 'Нужно согласие на публикацию — иначе долг не показать');
    if (!data.truth) return ($('#err').textContent = 'Подтверди, что тебе есть 18 и история правдива');
    if (!data.cardPublic) return ($('#err').textContent = 'Без согласия номер карты не показать — а значит, и перевести не получится');
    try {
      const r = await api('/debts', data);
      await loadMe();  toast('Долг опубликован');
      location.hash = '#/d/' + r.id;
      try { const nd = (await api('/debts/' + r.id)).debt; setTimeout(() => {if(current?.id===nd.id&&currentRoute()==='#/d/'+nd.id)openShare({kind:'new',debt:nd})}, 700); } catch {}
    } catch (err) { $('#err').textContent = err.message; }
  };
}

/* ---------- Кабинет ---------- */
async function logoutFromProfile(){
  const b=$('#profileLogout');if(b)b.disabled=true;
  try{await disablePush().catch(()=>{});await api('/logout',{});await loadMe();history.replaceState(null,'','/');current=null;route()}catch(e){if(b)b.disabled=false;toast(e.message)}
}
async function meView() {
  if (!me) {view.innerHTML='<section class="profile-page profile-empty"><h1>Профиль</h1><p>Войди, чтобы управлять долгами и видеть свою помощь.</p><button id="profEnter" class="btn">Войти</button></section>';$('#profEnter').onclick=()=>openAuth({mode:'login',then:meView});return openAuth({mode:'login',then:meView,cancel:()=>{}});}
  const profileUser=me;
  view.innerHTML='<section class="profile-page profile-empty"><p>Загружаем профиль…</p></section>';
  let r;try{r=await api('/my')}catch(e){if(currentRoute()==='#/me'){view.innerHTML='<section class="profile-page profile-empty"><h1>Не удалось загрузить профиль</h1><button id="profRetry" class="btn">Попробовать снова</button></section>';$('#profRetry').onclick=meView;}return;}
  if(currentRoute()!=='#/me'||me?.id!==profileUser.id)return;
  const total=r.debts.reduce((s,d)=>s+Math.max(0,d.amount-d.paid),0), initials=String(me.name||'').trim().split(/\s+/).slice(0,2).map(w=>Array.from(w)[0]||'').join('').toUpperCase()||'П';
  const open=me.openDebt;
  history.replaceState(null,'','/me');applyPageRobots('#/me');document.title='Мой профиль · в ноль.';
  view.innerHTML=`<section class="profile-page">
    <div class="profile-head"><div class="profile-avatar" aria-hidden="true">${esc(initials)}</div><div class="profile-id"><p>Личный кабинет</p><h1>${esc(me.name)}</h1></div><a class="profile-primary" href="${open?'/d/'+open:'/new'}">${open?'Мой открытый долг':'+ Выложить долг'}</a></div>
    <div class="profile-metrics"><article><span>Ты помог другим</span><b>${rub(r.given)}<small>₽</small></b><small>Подтверждённые переводы</small></article><article><span>Осталось по твоим долгам</span><b>${rub(total)}<small>₽</small></b><small>${open?'Есть открытый долг':r.debts.length?'Нет открытых долгов':'Историй пока нет'}</small></article></div>
    <div class="profile-main"><div class="profile-tabs" role="group" aria-label="Твои истории и помощь"><button type="button" data-prof="debts" aria-pressed="true" class="on">Мои долги <span>${r.debts.length}</span></button><button type="button" data-prof="help" aria-pressed="false">Моя помощь <span>${r.helpCount||0}</span></button></div>
      <div class="profile-list" id="profDebts">${r.debts.length?r.debts.map(d=>{
        const left=Math.max(0,d.amount-d.paid),pct=d.amount?Math.min(100,d.paid/d.amount*100):0,status=d.hidden?'Скрыт':!left?'Закрыт':!d.card?'Нужна карта':d.verified_at?'Проверен':'Открыт';
        return `<a class="profile-debt" href="/d/${d.id}"><div><small>№ ${d.id} · ${status}</small><b>${esc(d.title)}</b></div><strong>${left?rub(left)+' ₽':'В ноль ✓'}</strong><div class="profile-progress" role="progressbar" aria-label="Погашено" aria-valuenow="${Math.floor(pct)}" aria-valuemin="0" aria-valuemax="100"><i data-w="${pct.toFixed(1)}"></i></div><small>${Math.floor(pct)}%</small></a>`;
      }).join(''):'<div class="profile-empty"><b>Пока нет твоих историй</b><p>Если тебе нужна помощь, расскажи о своём долге с помощью кнопки выше.</p></div>'}</div><div class="profile-list" id="profHelp" hidden></div>
    </div>
    <div class="profile-settings"><h2>Настройки</h2><div class="profile-setting"><div><b>Уведомления</b><span id="notifState">Проверяем…</span></div>${BELL_HTML}</div>${me.admin?'<a class="profile-setting profile-admin" href="/admin"><span><b>Управление сервисом</b><span>Админка · только для администратора</span></span><strong aria-hidden="true">→</strong></a>':''}<div class="profile-setting"><div><b>Аккаунт</b><span>Завершить текущий сеанс</span></div><button type="button" class="profile-logout" id="profileLogout">Выйти</button></div><button class="profile-delete" type="button" id="delAccBtn">Удалить аккаунт</button></div>
  </section>`;
  const root=view.querySelector('.profile-page'),help=$('#profHelp');let page=0,loaded=false;
  root.querySelectorAll('[data-w]').forEach(i=>i.style.width=i.dataset.w+'%');
  async function loadHelp(){
    help.innerHTML='<div class="profile-empty"><p>Загружаем помощь…</p></div>';
    try{
      const data=await api('/my/help?page='+page);if(!root.isConnected)return;
      help.innerHTML=data.rows.length?data.rows.map(x=>`<${x.debtId?'a':'div'} class="profile-transfer"${x.debtId?' href="/d/'+x.debtId+'"':''}><div><small>${new Date(x.created_at).toLocaleDateString('ru-RU',{timeZone:'Europe/Moscow'})} · Засчитано</small><b>${esc(x.title||'История недоступна')}</b></div><strong>${rub(x.amount)} ₽</strong></${x.debtId?'a':'div'}>`).join(''):'<div class="profile-empty"><b>Пока нет подтверждённых переводов</b><p>Когда помощь засчитают, она появится здесь.</p><a class="btn ghost" href="/">Выбрать историю</a></div>';
      if(data.total>data.limit){help.insertAdjacentHTML('beforeend',`<div class="profile-pages"><button type="button" id="phPrev" ${page===0?'disabled':''}>← Назад</button><span>${page+1} из ${Math.ceil(data.total/data.limit)}</span><button type="button" id="phNext" ${(page+1)*data.limit>=data.total?'disabled':''}>Далее →</button></div>`);$('#phPrev').onclick=()=>{page--;loadHelp()};$('#phNext').onclick=()=>{page++;loadHelp()};}
      loaded=true;
    }catch(e){if(root.isConnected){help.innerHTML='<div class="profile-empty"><p>Не удалось загрузить переводы.</p><button id="phRetry" class="btn ghost">Повторить</button></div>';$('#phRetry').onclick=loadHelp;}}
  }
  root.querySelectorAll('[data-prof]').forEach(b=>b.onclick=()=>{const showHelp=b.dataset.prof==='help';root.querySelectorAll('[data-prof]').forEach(x=>{x.classList.toggle('on',x===b);x.setAttribute('aria-pressed',String(x===b))});$('#profDebts').hidden=showHelp;help.hidden=!showHelp;if(showHelp&&!loaded)loadHelp();});
  $('#profileLogout').onclick=logoutFromProfile;
  $('#delAccBtn').onclick=()=>{$('#delAccErr').textContent='';$('#delAcc').showModal();setTimeout(()=>$('#delAccForm').password.focus(),30);};
  wireBell(root.querySelector('.bell'));
}

/* ---------- Админка: права и баланс по почте ---------- */
async function adminView() {
  if (!me) { await randomDebt(); return openAuth({ mode: 'login', then: () => { location.hash = '#/admin'; route(); } }); }
  if (!me.admin) { history.replaceState(null, '', '/'); return randomDebt(); }
  history.replaceState(null,'','/admin');applyPageRobots('#/admin');document.title='Управление · в ноль.';
  view.innerHTML = `
    <div class="adm-shell">
    <div class="adm-heading"><div><p class="adm-eyebrow">В ноль. / управление</p><h1 class="page-h display">Админка</h1></div><span class="adm-clock">МСК · UTC+3</span></div>
    <div class="adm-navigation" role="navigation" aria-label="Разделы управления">
      <button class="adm-nav active" data-panel="overview" aria-current="page">Обзор</button><button class="adm-nav" data-panel="traffic">Трафик</button><button class="adm-nav" data-panel="payments">Оплаты</button><button class="adm-nav" data-panel="moderation">Проверки <span id="admNavPending"></span></button><button class="adm-nav" data-panel="debts">Долги</button><button class="adm-nav" data-panel="users">Пользователи</button><button class="adm-nav" data-panel="tree">Ёлка</button>
    </div>
    <section class="adm-panel" data-section="overview">
      <h2 class="adm-title">Помощь людям</h2><p class="adm-state">Календарные сутки по Москве, с полуночи. Текущий день ещё не закончился.</p>
      <div class="adm-sum" id="admSum0"><p class="adm-state">Загружаем сводку…</p></div>
      <h2 class="adm-title">Оплаты сервиса</h2><p class="adm-state">Только подтверждённые оплаты услуг; переводы людям учитываются отдельно.</p><div class="adm-sum" id="admRevenue"><p class="adm-state">Загружаем оплаты…</p></div>
      <h2 class="adm-title">Требуют внимания</h2>
      <div class="adm-attention"><button type="button" class="adm-todo" data-go="moderation"><span>Чеки на проверке</span><strong id="admTodoRc">—</strong><small>Открыть очередь →</small></button><button type="button" class="adm-todo" data-go="moderation"><span>Проверка долгов</span><strong id="admTodoVer">—</strong><small>Открыть очередь →</small></button></div>
    </section>
    <section class="adm-panel" data-section="users" hidden><h2 class="adm-title">Найти пользователя</h2>
    <form class="adm-find" id="admFind">
      <input class="field" name="email" type="email" placeholder="Почта пользователя" autocomplete="off" required>
      <button class="btn">Найти</button>
    </form>
    <div class="err" id="admErr"></div>
    <div id="admUser"></div></section><section class="adm-panel" data-section="traffic" hidden>
    <div class="section-h adm-sec">Посещаемость</div>
    <section id="admTraffic" aria-label="Посещаемость сайта"><p class="adm-state">Загружаем посещаемость…</p></section>
    </section><section class="adm-panel" data-section="tree" hidden><div class="section-h adm-sec">Ёлка желаний <span class="adm-count" id="admTreeN"></span></div>
    <section id="admTree" aria-label="Ёлка желаний"></section>
    </section><section class="adm-panel" data-section="payments" hidden><div class="section-h adm-sec">Оплаты</div>
    <div class="adm-pay" id="admPay"></div>
    </section><section class="adm-panel" data-section="moderation" hidden><div class="section-h adm-sec">Проверка долгов <span class="adm-count" id="admVerN"></span></div>
    <div class="adm-verify" id="admVerify"></div>

    <div class="section-h adm-sec">Чеки</div>
    <div class="adm-chips" id="admRcTabs">
      <button class="chip on" data-v="flag">На проверке</button><button class="chip" data-v="ok">Принятые</button><button class="chip" data-v="reverted">Отменённые</button>
    </div>
    <div class="adm-list adm-rc" id="admRc"></div>
    </section><section class="adm-panel" data-section="debts" hidden>
    <div class="section-h adm-sec">Долги</div>
    <div class="adm-ctl">
      <div class="adm-chips" id="admSort">
        <button class="chip on" data-v="paid">Топ по собранному</button><button class="chip" data-v="last">Последние переводы</button><button class="chip" data-v="new">Новые</button><button class="chip" data-v="amount">Большие</button><button class="chip" data-v="left">Больше всего осталось</button>
      </div>
      <div class="adm-chips" id="admStatus">
        <button class="chip on" data-v="all">Все</button><button class="chip" data-v="open">Открытые</button><button class="chip" data-v="closed">Закрытые</button><button class="chip" data-v="hidden">Скрытые</button><button class="chip" data-v="nocard">Без карты</button>
      </div>
      <input class="field adm-q" id="admQ" placeholder="Поиск: почта, название или номер долга" autocomplete="off">
    </div>
    <div class="adm-list" id="admList"><p class="lead">Загружаем…</p></div></section>
    </div>`;
  const shell = view.querySelector('.adm-shell');
  const goPanel = (key) => {
    shell.querySelectorAll('[data-section]').forEach(p => { p.hidden = p.dataset.section !== key; });
    shell.querySelectorAll('.adm-nav').forEach(b => { const on=b.dataset.panel===key; b.classList.toggle('active',on); if(on)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current'); });
    const main = shell.closest('main'); if(main)main.scrollTo({top:0}); window.scrollTo({top:0});
  };
  shell.querySelectorAll('[data-panel],[data-go]').forEach(b => b.onclick=()=>goPanel(b.dataset.panel||b.dataset.go));
  const setAttention = (id,n) => {const e=shell.querySelector(id);if(e)e.textContent=String(n); const rc=shell.querySelector('#admTodoRc').textContent, ver=shell.querySelector('#admTodoVer').textContent;const badge=shell.querySelector('#admNavPending');badge.textContent= rc!=='—'&&ver!=='—'&&Number(rc)+Number(ver)>0 ? String(Number(rc)+Number(ver)) : '';};
  function paginate(box,r,change){
    if(r.total<=r.limit)return;
    const nav=document.createElement('nav');nav.className='adm-pagination';nav.setAttribute('aria-label','Страницы списка');
    nav.innerHTML=`<button type="button" data-prev ${r.page===0?'disabled':''}>← Назад</button><span aria-live="polite">${r.page*r.limit+1}–${Math.min(r.total,(r.page+1)*r.limit)} из ${r.total}</span><button type="button" data-next ${(r.page+1)*r.limit>=r.total?'disabled':''}>Далее →</button>`;
    nav.querySelector('[data-prev]').onclick=()=>change(r.page-1);nav.querySelector('[data-next]').onclick=()=>change(r.page+1);box.append(nav);
  }

  let email = '';
  const show = (r) => {
    const u = r.user; email = u.email;
    $('#admUser').innerHTML = `
      <div class="adm-card">
        <div class="adm-head"><b>${esc(u.name)}</b><span>${esc(u.email)} · #${u.id} · с ${new Date(u.created_at).toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow' })}</span></div>
        <div class="adm-grid">
          <div><b>${u.fees}</b><span>прав выложить долг</span></div>
          <div><b>${rub(u.credit)} ₽</b><span>баланс к праву (из ${rub(r.fee)} ₽)</span></div>
          <div><b>${rub(u.given)} ₽</b><span>помог другим</span></div>
          <div><b>${u.debts}</b><span>долгов всего</span></div>
        </div>
        <p class="adm-state">${u.openDebt ? `Есть открытый долг <a href="#/d/${u.openDebt}">№${u.openDebt}</a> — новый выложить нельзя, пока он не закроется.` : u.canPost ? 'Может выложить долг прямо сейчас.' : 'Пока не может выложить долг.'}</p>
        <div class="adm-act">
          <div class="adm-row"><span>Выложить долг без доната</span><input class="field" id="admCount" inputmode="numeric" value="1" maxlength="2" aria-label="Сколько прав"><button class="btn" id="admGrant">Выдать</button></div>
          <div class="adm-row"><span>Добавить на баланс, ₽</span><input class="field" id="admSum" inputmode="numeric" placeholder="${r.fee}" maxlength="7" aria-label="Сумма"><button class="btn" id="admBal">Добавить</button></div>
        </div>
        <p class="adm-hint">Каждые ${rub(r.fee)} ₽ баланса сразу превращаются в одно право выложить долг.</p>
      </div>`;
    const digits = (e) => { e.target.value = e.target.value.replace(/\D/g, ''); };
    $('#admCount').oninput = digits; $('#admSum').oninput = digits;
    $('#admGrant').onclick = () => act('/admin/grant', { email, count: Number($('#admCount').value) || 1 }, 'Право выдано', $('#admGrant'));
    $('#admBal').onclick = () => {
      const amount = Number($('#admSum').value);
      if (!amount) return toast('Укажи сумму');
      act('/admin/balance', { email, amount }, `Баланс +${rub(amount)} ₽`, $('#admBal'));
    };
  };
  const act = async (path, body, ok, btn) => {
    btn.disabled = true; $('#admErr').textContent = '';
    try { show(await api(path, body)); toast(ok); } catch (e) { $('#admErr').textContent = e.message; btn.disabled = false; }
  };
  $('#admFind').onsubmit = async (e) => {
    e.preventDefault(); $('#admErr').textContent = ''; $('#admUser').innerHTML = '';
    try { show(await api('/admin/user', { email: e.target.email.value.trim() })); } catch (err) { $('#admErr').textContent = err.message; }
  };
  // --- чеки автомодерации
  let rcStatus = 'flag',rcPage=0,rcRequest=0;
  const RC_ST = { flag: 'на проверке', ok: 'принят', reverted: 'зачисление отменено' };
  const loadRc = async () => {
    const seq=++rcRequest;let r;try{r=await api('/admin/receipts?status='+rcStatus+'&page='+rcPage+'&limit=12');}catch(e){if(shell.isConnected&&seq===rcRequest)$('#admRc').innerHTML=`<p class="err">${esc(e.message)}</p>`;return;}if(!shell.isConnected||seq!==rcRequest)return;rcPage=r.page;
    const n = r.counts.flag || 0; setAttention('#admTodoRc',n);
    view.querySelector('#admRcTabs [data-v="flag"]').textContent = n ? `На проверке · ${n}` : 'На проверке';
    $('#admRc').innerHTML = r.rows.length ? r.rows.map((c) => `<div class="adm-debt adm-rcrow" data-id="${c.id}">
        <div class="adm-main">
          <a class="adm-t" href="#/d/${c.debt_id}">+${rub(c.credited ?? c.amount)} ₽ → №${c.debt_id} · ${esc(c.title)}</a>
          <div class="adm-who">${c.email ? `от <button class="linkbtn inline adm-mail" data-e="${esc(c.email)}">${esc(c.email)}</button>` : 'от гостя'} · ${day(c.created_at)}${c.asked && c.asked !== c.amount ? ` · указал ${rub(c.asked)} ₽` : ''}</div>
          <div class="adm-meta"><span>${c.reason ? esc(c.reason) : 'карта, сумма и дата сошлись'}</span><span>${RC_ST[c.status]}</span></div>
          ${c.status === 'reverted' ? '' : `<div class="adm-rcact">
            ${c.hasPdf ? `<a class="btn ghost" href="/api/admin/receipts/${c.id}/pdf" target="_blank" rel="noopener">Открыть чек</a>` : ''}
            ${c.status === 'flag' ? '<button class="btn ghost" data-a="ok">Всё ок</button>' : ''}
            <button class="btn adm-danger" data-a="revert">Отменить зачисление</button>
          </div>`}
        </div>
      </div>`).join('') : `<p class="lead">${rcStatus === 'flag' ? 'Спорных чеков нет 🎉' : 'Пусто'}</p>`;
    paginate($('#admRc'),r,page=>{rcPage=page;loadRc()});
    view.querySelectorAll('#admRc .adm-mail').forEach((b) => b.onclick = () => {
      const f = $('#admFind'); f.email.value = b.dataset.e; goPanel('users'); f.requestSubmit(); window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    view.querySelectorAll('#admRc [data-a]').forEach((b) => b.onclick = async () => {
      const id = b.closest('.adm-rcrow').dataset.id;
      if (b.dataset.a === 'revert' && !confirm('Отменить зачисление? Сумма снимется с долга, право выложить долг (если ещё не использовано) заберётся.')) return;
      b.disabled = true;
      try { await api(`/admin/receipts/${id}/${b.dataset.a}`, {}); toast(b.dataset.a === 'ok' ? 'Чек принят' : 'Зачисление отменено'); loadRc(); loadDebts(); }
      catch (e) { toast(e.message); b.disabled = false; }
    });
  };
  view.querySelectorAll('#admRcTabs .chip').forEach((c) => c.onclick = () => {
    view.querySelectorAll('#admRcTabs .chip').forEach((x) => x.classList.toggle('on', x === c));
    rcStatus = c.dataset.v; rcPage=0; loadRc();
  });
  // --- список долгов
  const st = { sort: 'paid', status: 'all', q: '', page:0,limit:12 };let debtRequest=0;
  const HID = { 1: 'скрыт админом', 2: 'скрыт жалобами', 3: 'автор удалил аккаунт' };
  const day = (t) => new Date(t).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const loadDebts = async () => {
    const seq=++debtRequest,p=new URLSearchParams(st).toString();let r;try{r=await api('/admin/debts?'+p)}catch(e){if(shell.isConnected&&seq===debtRequest)$('#admList').innerHTML=`<p class="err">${esc(e.message)}</p>`;return;}if(!shell.isConnected||seq!==debtRequest)return;st.page=r.page;
    const s = r.summary;
    $('#admSum0').innerHTML = [
      [`${rub(s.raised)} ₽`, `собрано всего · ${rub(s.payments)} ${plural(s.payments,'перевод','перевода','переводов')}`],
      [`+${rub(s.raisedDay)} ₽`, `сегодня (МСК) · ${rub(s.paymentsDay)} ${plural(s.paymentsDay,'перевод','перевода','переводов')}`],
      [rub(s.debts), `долгов · открыто ${rub(s.open || 0)} · закрыто ${rub(s.closed || 0)}`],
      [rub(s.users), `пользователей · +${rub(s.usersDay)} сегодня (МСК)`],
    ].map(([b, t]) => `<div><b>${b}</b><span>${t}</span></div>`).join('');
    $('#admList').innerHTML = r.rows.length ? r.rows.map((d, i) => {
      const left = Math.max(0, d.amount - d.paid), pct = Math.min(100, d.paid / d.amount * 100);
      return `<div class="adm-debt${d.hidden ? ' is-hidden' : ''}">
        <div class="adm-n">${r.page*r.limit+i+1}</div>
        <div class="adm-main">
          <a class="adm-t" href="#/d/${d.id}">№${d.id} · ${esc(d.title)}</a>
          <div class="adm-who"><b>${esc(d.author)}</b> · <button class="linkbtn inline adm-mail" data-e="${esc(d.email)}">${esc(d.email)}</button></div>
          <div class="bar"><i data-w="${pct}"></i></div>
          <div class="adm-meta">
            <span><b>${rub(d.paid)} ₽</b> из ${rub(d.amount)} ₽${left ? ` · осталось ${rub(left)} ₽` : ' · <span class="zero">в ноль.</span>'}</span>
            <span>${d.helpers} чел. · ${d.payments} перев.${d.day ? ` · <b class="adm-up">+${rub(d.day)} ₽ сегодня</b>` : ''}</span>
            <span>создан ${day(d.created_at)}${d.last_at ? ` · последний перевод ${day(d.last_at)}` : ''}</span>
            <span>${d.card_last4 ? `карта •••• ${esc(d.card_last4)}` : '<b class="adm-warn">без карты</b>'}${d.hidden ? ` · <b class="adm-warn">${HID[d.hidden] || 'скрыт'}</b>` : ''}</span>
          </div>
        </div>
      </div>`;
    }).join('') : '<p class="lead">Ничего не нашли</p>';
    paginate($('#admList'),r,page=>{st.page=page;loadDebts()});
    view.querySelectorAll('#admList .bar i[data-w]').forEach((x) => { x.style.width = Number(x.dataset.w) + '%'; });
    view.querySelectorAll('.adm-mail').forEach((b) => b.onclick = () => {
      const f = $('#admFind'); f.email.value = b.dataset.e; goPanel('users'); f.requestSubmit(); window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  };
  const chips = (sel, key) => view.querySelectorAll(sel + ' .chip').forEach((c) => c.onclick = () => {
    view.querySelectorAll(sel + ' .chip').forEach((x) => x.classList.toggle('on', x === c));
    st[key] = c.dataset.v; st.page=0; loadDebts();
  });
  chips('#admSort', 'sort'); chips('#admStatus', 'status');
  let qt; $('#admQ').oninput = (e) => { clearTimeout(qt); qt = setTimeout(() => { st.q = e.target.value.trim(); st.page=0; loadDebts(); }, 300); };
  // Посещаемость: разные видимые вкладки и визиты по московским суткам.
  const trafficBox = $('#admTraffic');
  const yearDay = (value) => value.split('-').reverse().join('.');
  const shortDay = (value) => yearDay(value).slice(0, 5);
  const countText = (v) => v == null ? '—' : rub(v);
  let trafficRange=30;
  async function loadTraffic() {
    try {
      const r = await api('/admin/traffic');
      if (!trafficBox.isConnected) return;
      const rows=r.days.slice(-trafficRange), now=rows.at(-1), prev=r.days.at(-2);
      const observed = rows.filter(d => d.visits != null);
      const total = observed.reduce((sum, d) => sum + d.visits, 0);
      const max = Math.max(1, ...observed.map(d => d.visits));
      trafficBox.innerHTML = `
        <div class="adm-sum traffic-sum">
          <div><b>${countText(now.visits)}</b><span>визитов сегодня · ${shortDay(now.date)}</span></div>
          <div><b>${countText(now.tabs)}</b><span>разных вкладок сегодня</span></div>
          <div><b>${countText(prev.visits)}</b><span>визитов вчера · ${shortDay(prev.date)}</span></div>
          <div><b>${countText(observed.length ? total : null)}</b><span>визитов за ${observed.length} из ${trafficRange} дн.</span></div>
        </div>
        <div class="traffic-detail">
          <div class="traffic-top"><b>Календарные дни · МСК</b><div class="adm-chips" aria-label="Интервал посещаемости">${[7,14,30].map(n=>`<button type="button" class="chip ${n===trafficRange?'on':''}" data-range="${n}" aria-pressed="${n===trafficRange}">${n} дн.</button>`).join('')}</div>
            <button type="button" class="chip" id="trafficRefresh">Обновить</button></div>
          <div class="traffic-legend"><span>Визиты</span><span>Разные вкладки</span></div>
          <div class="traffic-chart-scroll"><div class="traffic-chart" aria-label="Посещаемость по дням">${rows.map((d, i) => {
            const label = `${yearDay(d.date)}: ${d.visits == null ? 'нет данных' : `${rub(d.visits)} визитов, ${rub(d.tabs)} вкладок`}`;
            return `<button type="button" data-i="${i}" aria-label="${esc(label)}" title="${esc(label)}" class="traffic-day${d.visits == null ? ' unavailable' : ''}" ${d.visits == null ? 'disabled' : ''}>
              <span class="traffic-bars"><i data-h="${(d.visits || 0) / max * 100}"></i><i data-h="${(d.tabs || 0) / max * 100}"></i></span>
              <small>${i % 5 === 0 || i === rows.length - 1 ? shortDay(d.date) : ' '}</small>
            </button>`;
          }).join('')}</div></div>
          <p class="traffic-pick" aria-live="polite"></p>
          <div class="traffic-table"><table><thead><tr><th scope="col">Дата</th><th scope="col">Визиты</th><th scope="col">Вкладки</th></tr></thead>
            <tbody>${rows.slice().reverse().map(d => `<tr><th scope="row">${yearDay(d.date)}${d.partial ? ' <small>неполный день</small>' : ''}</th><td>${countText(d.visits)}</td><td>${countText(d.tabs)}</td></tr>`).join('')}</tbody></table></div>
          <details class="adm-method"><summary>Как считаются посещения</summary><p class="adm-state">Сбор начался ${day(r.startedAt)} МСК. До этой даты — нет данных (—), не ноль. Учитываются сигналы, полученные сервером от видимых вкладок основного сайта и ёлки желаний, кроме авторизованных администраторов и распознанных роботов.</p>
          <p class="adm-state">Визит — первая активность за день или возврат после 30 минут без активности. Разные вкладки — отдельные случайные метки за день, не уникальные люди и не просмотры страниц.</p>
          </details>${rows.some(d => d.capped) ? '<p class="adm-state adm-warn">Достигнут суточный лимит учёта 500 000 разных вкладок. Часть визитов могла не попасть в статистику.</p>' : ''}
        </div>`;
      const pick = trafficBox.querySelector('.traffic-pick');
      const select = (d) => { pick.textContent = `${yearDay(d.date)} · ${countText(d.visits)} визитов · ${countText(d.tabs)} вкладок${d.partial ? ' · неполный день' : ''}`; };
      select(now);
      trafficBox.querySelectorAll('.traffic-day:not(:disabled)').forEach((b) => {
        const d = rows[Number(b.dataset.i)];
        b.onclick = b.onmouseenter = b.onfocus = () => select(d);
      });
      trafficBox.querySelectorAll('i[data-h]').forEach(i => { i.style.height = i.dataset.h + '%'; });
      const chartScroll = trafficBox.querySelector('.traffic-chart-scroll');
      chartScroll.scrollLeft = chartScroll.scrollWidth;
      trafficBox.querySelector('#trafficRefresh').onclick = loadTraffic;trafficBox.querySelectorAll('[data-range]').forEach(x=>x.onclick=()=>{trafficRange=Number(x.dataset.range);loadTraffic()});
    } catch (err) {
      if (trafficBox.isConnected) {
        trafficBox.innerHTML = `<p class="err">${esc(err.message)}</p><button class="btn ghost" type="button">Повторить</button>`;
        trafficBox.querySelector('button').onclick = loadTraffic;
      }
    }
  }
  loadTraffic();
  // Ёлка желаний
  const treeBox = $('#admTree');
  const stages = { waiting: 'Ждут Санту', reserved: 'Забронировано', sent: 'В пути', received: 'Получено' };
  let treeRequest = 0;
  async function loadTree(state = '', before = '') {
    const request = ++treeRequest;
    const query = new URLSearchParams({ state, before });
    try {
      const r = await api('/admin/winter?' + query);
      if (!treeBox.isConnected || request !== treeRequest) return;
      const c = r.counts;
      $('#admTreeN').textContent = c.total;
      if (!before) {
        treeBox.innerHTML = `
          <div class="adm-sum">${Object.entries(stages).map(([key, label]) =>
            `<div><b>${c[key]}</b><span>${label}</span></div>`).join('')}</div>
          <div class="ap-facts">
            <span>Бесплатно <b>${c.free}</b></span>
            <span>Платных публикаций <b>${c.confirmed}</b></span>
            <span>${!r.live ? 'Ёлка выключена' : r.payments ? 'Размещение · ' + rub(r.price) + ' ₽' : 'Оплата выключена'}</span>
            ${r.live ? '<a href="/winter/" target="_blank" rel="noopener">К ёлке ↗</a>' : ''}
          </div>
          <details ${state || treeBox.querySelector('details')?.open ? 'open' : ''}>
          <summary>Список желаний · ${c.total}</summary>
          <div class="adm-chips">${Object.entries({'':'Все', ...stages}).map(([key,label]) =>
            `<button class="chip ${key === state ? 'on' : ''}" data-stage="${key}">${label}</button>`).join('')}</div>
          <div class="adm-list"></div></details>`;
        treeBox.querySelectorAll('[data-stage]').forEach(b => b.onclick = () => loadTree(b.dataset.stage));
      }
      const list = treeBox.querySelector('.adm-list');
      list.querySelector('button')?.remove();
      list.insertAdjacentHTML('beforeend', r.wishes.map(w => `
        <div class="adm-debt">
          <img width="32" height="32" alt="" src="/winter/charms/${w.charm}.webp">
          <div class="adm-main">
            <a class="adm-t" href="/winter/#wish-${w.id}" target="_blank" rel="noopener">№${w.id} · ${esc(w.title)}</a>
            <div class="adm-who">${esc(w.name)} · ${esc(w.city)} · пользователь #${w.owner}</div>
            <div class="adm-meta"><b>${stages[w.state]}</b><span>${w.paid === 'free' ? 'Бесплатно' : rub(w.price) + ' ₽'} · ${day(w.paid_at || w.created)}</span></div>
          </div>
        </div>`).join('') || '<p class="adm-state">Желаний пока нет</p>');
      if (r.more) {
        const more = document.createElement('button');
        more.className = 'btn ghost';
        more.textContent = 'Показать ещё';
        more.onclick = () => loadTree(state, r.wishes.at(-1).id);
        list.append(more);
      }
    } catch (err) {
      if (request === treeRequest) treeBox.textContent = err.message;
    }
  }
  loadTree();
  const KIND = { post: 'Публикация', verify: 'Проверка', threads: 'Бейдж Threads', tip: 'Чаевые сайту', winter: 'Ёлка желаний' };
  const PST = { confirmed: ['оплачено', 'ok'], refunded: ['возврат', 'bad'], canceled: ['отменено', 'off'], authorized: ['резерв', 'wait'], new: ['не оплачено', 'off'] };
  api('/admin/payments').then((r) => {
    if(!shell.isConnected)return;const P = r.periods;
    $('#admRevenue').innerHTML=[['today','Сегодня (МСК)'],['week','За 7 дней'],['month','За 30 дней'],['all','За всё время']].map(([k,label])=>`<div><b>${rub(P[k].sum)} ₽</b><span>${label} · ${rub(P[k].n)} ${plural(P[k].n,'оплата','оплаты','оплат')}</span></div>`).join('');
    const conv = r.funnel.started ? Math.round(r.funnel.paid / r.funnel.started * 100) : 0;
    const per = (k, t) => `<div class="ap-card"><span>${t}</span><b>${rub(P[k].sum)} ₽</b><em>${P[k].n} ${plural(P[k].n, 'оплата', 'оплаты', 'оплат')}</em></div>`;
    $('#admPay').innerHTML = `${r.on ? '' : '<p class="adm-state">Эквайринг не подключён — нет ключей Т-Банка в vnol.env</p>'}
      <div class="ap-grid">${per('today', 'Сегодня · МСК')}${per('week', '7 календ. дней')}${per('month', '30 календ. дней')}${per('all', 'За всё время')}</div>
      <div class="ap-split">
        ${['post', 'verify', 'threads', 'tip', 'winter'].map((k) => `<div class="ap-kind"><div><b>${KIND[k]}</b><span>${r.prices[k] ? `${rub(r.prices[k])} ₽` : 'по желанию'}</span></div>
          <p>${rub(P.all[k].sum)} ₽ · ${P.all[k].n} ${plural(P.all[k].n, 'оплата', 'оплаты', 'оплат')}</p>
          <i class="ap-bar"><u data-w="${P.all.sum ? P.all[k].sum / P.all.sum * 100 : 0}"></u></i></div>`).join('')}
      </div>
      <div class="ap-facts">
        <span>Конверсия в оплату (30 календ. дней): <b>${conv}%</b> <small>${r.funnel.paid} из ${r.funnel.started}</small></span>
        <span>Ждут проверки: <b>${r.pendingVerify}</b></span>
        <span>Оплачено, но долг не выложен: <b>${r.unusedPosts}</b></span>
        <span>Возвраты: <b>${r.refunds.n}</b> <small>${rub(r.refunds.sum)} ₽</small></span>
      </div>
      <div class="ap-chartbox">
        <div class="adm-chips" id="apTabs"><button class="chip on" data-v="day">По дням · 30 дн</button><button class="chip" data-v="hour">По часам · 48 ч</button><button class="chip" data-v="hod">Время суток · 30 дн</button><span class="adm-state">МСК</span></div>
        <div class="ap-legend"><span class="ap-lp">Публикации</span><span class="ap-lv">Проверки</span><span class="ap-lt">Бейджи Threads</span><span class="ap-lg">Чаевые</span><span class="ap-lw">Ёлка</span></div>
        <div class="ap-chart" id="apChart"></div>
        <div class="ap-pick" id="apPick"></div>
        <div class="ap-table" id="apTable"></div>
      </div>
      <div class="ap-list">${r.recent.length ? r.recent.map((p) => `<div class="ap-row">
          <span class="ap-st ${(PST[p.status] || ['', ''])[1]}">${(PST[p.status] || [p.status])[0]}</span>
          <b>${KIND[p.kind] || esc(p.kind)}</b>${p.kind === 'winter' ? ` №${p.id}` : ''}${p.debt_id ? ` <a href="#/d/${p.debt_id}">№${p.debt_id}</a>` : ''}
          <span class="ap-u">${p.user_id ? `пользователь #${p.user_id}` : 'гость'}</span>
          <span class="ap-sum">${rub(p.amount)} ₽</span>
          <time>${ago(r.now - (p.paid_at || p.created_at))}</time></div>`).join('') : '<p class="adm-state">Оплат пока нет</p>'}</div>`;
    requestAnimationFrame(() => { $('#admPay').querySelectorAll('.ap-bar u').forEach((u) => { u.style.width = u.dataset.w + '%'; }); });
    // графики: по дням / по часам / по времени суток (МСК)
    const MON = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
    const dt = (t) => new Date(t);
    const fmt = {
      day: { list: r.byDay, tick: (d, i) => (i % 3 === 0 || i === r.byDay.length - 1) ? String(dt(d.t).getUTCDate()) : '', label: (d) => `${dt(d.t).getUTCDate()} ${MON[dt(d.t).getUTCMonth()]}` },
      hour: { list: r.byHour, tick: (d) => dt(d.t).getUTCHours() % 6 === 0 ? String(dt(d.t).getUTCHours()).padStart(2, '0') : '', label: (d) => `${dt(d.t).getUTCDate()} ${MON[dt(d.t).getUTCMonth()]}, ${String(dt(d.t).getUTCHours()).padStart(2, '0')}:00–${String((dt(d.t).getUTCHours() + 1) % 24).padStart(2, '0')}:00` },
      hod: { list: r.hourOfDay, tick: (d) => d.h % 3 === 0 ? String(d.h) : '', label: (d) => `${String(d.h).padStart(2, '0')}:00–${String((d.h + 1) % 24).padStart(2, '0')}:00, за 30 дней` },
    };
    const pickTxt = (f, d) => `<b>${f.label(d)}</b> · ${rub(d.sum)} ₽ · ${d.n} ${plural(d.n, 'оплата', 'оплаты', 'оплат')}${d.post != null && d.n ? ` <small>(публикации ${rub(d.post)} ₽, проверки ${rub(d.verify)} ₽${d.threads ? `, бейджи ${rub(d.threads)} ₽` : ''}${d.tip ? `, чаевые ${rub(d.tip)} ₽` : ''}${d.winter ? `, ёлка ${rub(d.winter)} ₽` : ''})</small>` : ''}`;
    const draw = (mode) => {
      const f = fmt[mode], L = f.list, max = Math.max(1, ...L.map((d) => d.sum));
      const tot = L.reduce((a, d) => ({ n: a.n + d.n, sum: a.sum + d.sum }), { n: 0, sum: 0 });
      $('#apChart').innerHTML = L.map((d, i) => {
        const hp = d.post != null ? d.post / max * 100 : d.sum / max * 100, hv = d.verify != null ? d.verify / max * 100 : 0, ht = d.threads ? d.threads / max * 100 : 0, hg = d.tip ? d.tip / max * 100 : 0;
        return `<div data-i="${i}"><b class="ap-stack"><i class="ap-w" data-h="${(d.winter || 0) / max * 100}"></i><i class="ap-g" data-h="${hg}"></i><i class="ap-t" data-h="${ht}"></i><i class="ap-v" data-h="${hv}"></i><i class="ap-p" data-h="${hp}"></i></b><span>${f.tick(d, i)}</span></div>`;
      }).join('');
      const best = L.reduce((a, d) => (d.sum > a.sum ? d : a), L[0]);
      const def = `Всего: <b>${rub(tot.sum)} ₽</b> · ${tot.n} ${plural(tot.n, 'оплата', 'оплаты', 'оплат')}${best && best.sum ? ` · пик — ${f.label(best)}, ${rub(best.sum)} ₽` : ''}`;
      $('#apPick').innerHTML = def;
      const rows = L.map((d, i) => [d, i]).filter(([d]) => d.n);
      if (mode !== 'hod') rows.reverse();
      $('#apTable').innerHTML = rows.length ? `<div class="ap-tr ap-th"><span>${mode === 'hod' ? 'Час' : mode === 'day' ? 'День' : 'Час'}</span><span>Оплат</span><span>Сумма</span></div>` + rows.map(([d]) => `<div class="ap-tr"><span>${f.label(d)}</span><span>${d.n}</span><span>${rub(d.sum)} ₽</span></div>`).join('') : '<p class="adm-state">За этот период оплат нет</p>';
      $('#apChart').querySelectorAll('[data-i]').forEach((el) => {
        const d = L[Number(el.dataset.i)];
        el.onmouseenter = el.onclick = () => { $('#apPick').innerHTML = pickTxt(f, d); };
        el.onmouseleave = () => { $('#apPick').innerHTML = def; };
      });
      requestAnimationFrame(() => $('#apChart').querySelectorAll('i[data-h]').forEach((i) => { i.style.height = i.dataset.h + '%'; }));
    };
    $('#apTabs').querySelectorAll('.chip').forEach((b) => b.onclick = () => {
      $('#apTabs').querySelectorAll('.chip').forEach((x) => x.classList.toggle('on', x === b)); draw(b.dataset.v);
    });
    draw('day');
  }).catch(err => { if ($('#admPay')) $('#admPay').textContent = err.message; });
  // Оплаченные проверки: одобрить (галочка) или отклонить (с причиной и автовозвратом)
  const REASONS = ['Документы не читаются', 'Документы не подтверждают долг', 'Сумма не совпадает с документами', 'Имя в документах не совпадает', 'Похоже на подделку'];
  const loadVerify = async () => {
    const r = await api('/admin/verify').catch(() => null);
    if (!r) return;
    setAttention('#admTodoVer',r.rows.length);
    $('#admVerN').textContent = r.rows.length ? r.rows.length : '';
    if (!r.rows.length) { $('#admVerify').innerHTML = '<p class="adm-state">Очередь пуста — всё проверено 🎉</p>'; return; }
    const d = r.rows[0];
    $('#admVerify').innerHTML = `<div class="mv-card" data-id="${d.id}">
        <div class="mv-top"><span class="mv-n">1 из ${r.rows.length}</span><a href="#/d/${d.id}" target="_blank" rel="noopener">открыть долг №${d.id} ↗</a></div>
        <h3>${esc(d.title)}</h3>
        <p class="mv-meta">${esc(d.author)} · долг <b>${rub(d.amount)} ₽</b>${d.hidden ? ' · <b>скрыт</b>' : ''}</p>
        ${d.story ? `<p class="mv-story">${esc(d.story)}</p>` : ''}
        ${d.comment ? `<p class="adm-vcom">Комментарий автора: ${esc(d.comment)}</p>` : ''}
        <div class="mv-docs">${d.vdocs.length ? d.vdocs.map((v, i) => v.mime === 'application/pdf'
          ? `<a class="mv-pdf" href="/api/vdocs/${v.id}" target="_blank" rel="noopener">PDF ${i + 1}<small>открыть</small></a>`
          : `<a href="/api/vdocs/${v.id}" target="_blank" rel="noopener"><img src="/api/vdocs/${v.id}" alt="Документ ${i + 1}" loading="lazy"></a>`).join('') : '<p class="adm-state">Документов нет</p>'}</div>
        <button class="btn mv-ok" data-ok="1">✓ Подтвердить — выдать галочку</button>
        <p class="mv-or">или отклонить одной кнопкой:</p>
        <div class="mv-reasons">${REASONS.map((t) => `<button class="chip" data-note="${esc(t)}">${esc(t)}</button>`).join('')}</div>
        <div class="mv-own"><input class="field" placeholder="своя причина — увидит автор" maxlength="300"><button class="btn ghost" data-own="1">Отклонить</button></div>
      </div>`;
    const card = $('#admVerify').querySelector('.mv-card');
    const decide = async (ok, note, btn) => {
      card.querySelectorAll('button').forEach((x) => { x.disabled = true; });
      try {
        await api(`/admin/verify/${d.id}`, { ok, note });
        toast(ok ? 'Галочка выдана ✓' : 'Отклонено, автор увидит причину');
        loadVerify();
      } catch (err) { toast(err.message); card.querySelectorAll('button').forEach((x) => { x.disabled = false; }); }
    };
    card.querySelector('[data-ok]').onclick = () => decide(true, '');
    card.querySelectorAll('[data-note]').forEach((b) => b.onclick = () => decide(false, b.dataset.note));
    card.querySelector('[data-own]').onclick = () => {
      const v = card.querySelector('.mv-own input').value.trim();
      if (!v) { toast('Напиши причину или выбери готовую'); return; }
      decide(false, v);
    };
  };
  loadVerify();
  loadDebts(); loadRc();

}

const delAccDlg = $('#delAcc');
const closeDelAcc = () => { if (delAccDlg.open) delAccDlg.close(); $('#delAccForm').password.value = ''; };
$('#delAccClose').onclick = closeDelAcc;
delAccDlg.addEventListener('click', (e) => { if (e.target === delAccDlg) closeDelAcc(); });
$('#delAccForm').onsubmit = async (e) => {
  e.preventDefault();
  const pw = e.target.password.value;
  if (!pw) return ($('#delAccErr').textContent = 'Введи пароль');
  $('#delAccSubmit').disabled = true;
  try {
    await disablePush().catch(() => {});
    await api('/account/delete', { password: pw });
    closeDelAcc(); await loadMe();  toast('Аккаунт удалён');
    current = null; history.replaceState(null, '', '/'); route();
  } catch (err) { $('#delAccErr').textContent = err.message; }
  finally { $('#delAccSubmit').disabled = false; }
};

/* ---------- «Похвастаться»: картинка для сторис Instagram / Threads ---------- */
const shareDlg = $('#share');
let shareData = null, shareFile = null, shareSequence = 0;
const SITE = location.host.replace(/^www\./, '');

// Переносит текст по словам в заданную ширину, не больше maxLines строк
function wrapLines(ctx, text, width, maxLines) {
  const words = String(text).split(/\s+/); const lines = []; let line = '';
  for (const w of words) {
    const t = line ? line + ' ' + w : w;
    if (ctx.measureText(t).width > width && line) { lines.push(line); line = w; } else line = t;
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) { lines.length = maxLines; lines[maxLines - 1] = lines[maxLines - 1].replace(/\s*\S*$/, '') + '…'; }
  return lines;
}
// Подбирает размер шрифта, чтобы строка влезла в ширину
function fitFont(ctx, text, weight, family, max, width) {
  let size = max;
  do { ctx.font = `${weight} ${size}px ${family}`; size -= 6; } while (ctx.measureText(text).width > width && size > 40);
  return size + 6;
}
async function drawCard({ kind, amount, debt, stats, progress }, seq) {
  const c = $('#shareCanvas'), ctx = c.getContext('2d'), W = 1080, H = 1920, P = 96;
  try { await Promise.all(['600 100px Unbounded', '500 100px Unbounded', '500 40px Inter', '400 40px Inter'].map((f) => document.fonts.load(f, 'в ноль. Я помог незнакомцу ₽ 0123456789'))); } catch {}
  if (seq !== shareSequence || !shareDlg.open) return;
  ctx.clearRect(0, 0, W, H);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  if (kind === 'paid' || kind === 'own') return drawParticipationCard(ctx, { kind, amount, progress }, W, H, P);
  ctx.fillStyle = '#f8f7f3'; ctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(W * 0.9, 120, 0, W * 0.9, 120, 900);
  glow.addColorStop(0, 'rgba(31,163,91,.28)'); glow.addColorStop(1, 'rgba(31,163,91,0)');
  ctx.fillStyle = glow; ctx.fillRect(0, 0, W, H);
  const glow2 = ctx.createRadialGradient(0, H, 0, 0, H, 800);
  glow2.addColorStop(0, 'rgba(31,163,91,.16)'); glow2.addColorStop(1, 'rgba(31,163,91,0)');
  ctx.fillStyle = glow2; ctx.fillRect(0, 0, W, H);
  ctx.textBaseline = 'alphabetic';

  // логотип
  ctx.fillStyle = '#141512'; ctx.font = '600 60px Unbounded'; ctx.fillText('в ноль', P, 190);
  const lw = ctx.measureText('в ноль').width;
  ctx.fillStyle = '#1fa35b'; ctx.beginPath(); ctx.arc(P + lw + 16, 180, 11, 0, Math.PI * 2); ctx.fill();

  if (kind === 'stats') return drawStats(ctx, stats, W, H, P);
  const left = Math.max(0, debt.amount - debt.paid), closed = left <= 0;
  const helpers = debt.helpers || 0;
  const head = kind === 'other' ? (closed ? 'Этот долг закрыли в ноль' : 'Помоги закрыть долг') : kind === 'own' ? (closed ? 'Мой долг в ноль 🎉' : 'Мне уже помогли') : kind === 'new' ? 'Я выложил свой долг' : closed ? 'Я закрыл чужой долг' : 'Я помог закрыть';
  const sub = kind === 'other' ? (closed ? 'всем миром 🎉' : `${debt.author}, долг №${debt.id}`) : kind === 'own' ? (helpers ? `${helpers} ${plural(helpers, 'человек', 'человека', 'человек')} — спасибо вам!` : 'спасибо всем, кто помог!')
    : kind === 'new' ? 'помоги закрыть его' : closed ? 'теперь он в ноль 🎉' : 'чужой долг';
  ctx.fillStyle = '#141512'; ctx.font = '500 64px Unbounded';
  ctx.fillText(head, P, 640);
  ctx.fillStyle = '#6d6e68'; ctx.font = '400 50px Inter'; ctx.fillText(sub, P, 715);

  // большая сумма
  const big = kind === 'other' ? rub(closed ? debt.amount : left) : (kind === 'new' ? '' : '+') + rub(kind === 'new' ? debt.amount : kind === 'own' ? debt.paid : amount);
  const size = fitFont(ctx, big + ' ₽', 600, 'Unbounded', 260, W - P * 2);
  ctx.font = `600 ${size}px Unbounded`;
  ctx.fillStyle = kind === 'new' || (kind === 'other' && !closed) ? '#141512' : '#1fa35b'; ctx.fillText(big, P, 760 + size);
  const bw = ctx.measureText(big + ' ').width;
  ctx.fillStyle = '#1fa35b'; ctx.fillText('₽', P + bw, 760 + size);

  // название долга
  let y = 760 + size + 130;
  ctx.fillStyle = '#141512'; ctx.font = '500 52px Inter';
  for (const l of wrapLines(ctx, `«${debt.title}»`, W - P * 2, 2)) { ctx.fillText(l, P, y); y += 66; }

  // прогресс
  y += 40;
  const pct = Math.min(1, debt.paid / debt.amount);
  ctx.fillStyle = '#e6e5df'; roundRect(ctx, P, y, W - P * 2, 22, 11); ctx.fill();
  if (pct > 0) { ctx.fillStyle = '#1fa35b'; roundRect(ctx, P, y, Math.max(22, (W - P * 2) * pct), 22, 11); ctx.fill(); }
  ctx.fillStyle = '#6d6e68'; ctx.font = '400 40px Inter';
  ctx.fillText(closed ? `закрыт полностью · ${rub(debt.amount)} ₽` : `осталось ${rub(left)} ₽ из ${rub(debt.amount)} ₽`, P, y + 88);

  // низ: призыв и адрес
  const link = `${SITE}/d/${debt.id}`;
  ctx.fillStyle = '#141512'; roundRect(ctx, P, H - 330, W - P * 2, 150, 75); ctx.fill();
  ctx.fillStyle = '#ffffff'; ctx.font = '500 46px Unbounded';
  const cta = closed ? `${SITE}` : link;
  const cw = ctx.measureText(cta).width;
  ctx.fillText(cta, (W - cw) / 2, H - 238);
  ctx.fillStyle = '#6d6e68'; ctx.font = '400 40px Inter';
  const t2 = kind === 'other' && !closed ? 'любая сумма от 10 ₽ — уже помощь' : kind === 'own' && !closed ? 'помоги закрыть — любая сумма от 10 ₽' : kind === 'new' ? 'любая сумма от 10 ₽ — уже помощь' : 'помоги и ты — от 10 ₽, без регистрации';
  ctx.fillText(t2, (W - ctx.measureText(t2).width) / 2, H - 100);
}
// Карточки участников: без имени, истории долга, номера карты и скриншота чека.
// У донора только подтверждённая сумма и сайт. У автора — текущий проверенный
// прогресс и публичный адрес его истории (ссылка с ref остаётся в подписи).
function drawParticipationCard(ctx, { kind, amount, progress }, W, H, P) {
  const donor = kind === 'paid', p = progress || {}, paid = donor ? amount : p.paid;
  const closed = !donor && !p.pending && !p.closedEarly && p.amount > 0 && paid >= p.amount;
  const pct = donor ? 0 : Math.min(100, Math.floor(100 * (paid || 0) / (p.amount || 1)));
  const bg = donor ? '#151a16' : '#f8f7f3', ink = donor ? '#fffdf7' : '#141512';
  const muted = donor ? '#b5c9bb' : '#5f6d60', green = donor ? '#a6f2b1' : '#13773f';
  const pale = donor ? '#26382d' : '#e4f2e7', accent = '#1fa35b';
  const width = W - P * 2;
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(W, 160, 0, W, 160, 900);
  glow.addColorStop(0, donor ? 'rgba(31,163,91,.34)' : 'rgba(31,163,91,.22)');
  glow.addColorStop(1, 'rgba(31,163,91,0)'); ctx.fillStyle = glow; ctx.fillRect(0, 0, W, H);
  // Фирменный логотип с точкой.
  ctx.fillStyle = ink; ctx.font = '600 60px Unbounded, sans-serif'; ctx.fillText('в ноль', P, 190);
  const logoW = ctx.measureText('в ноль').width;
  ctx.fillStyle = accent; ctx.beginPath(); ctx.arc(P + logoW + 18, 180, 12, 0, Math.PI * 2); ctx.fill();

  // Небольшой знак «проверено»/«мой прогресс» перед крупной типографикой.
  const badge = donor ? 'ЧЕК ПРИНЯТ' : 'МОЙ ПРОГРЕСС';
  ctx.font = '500 35px Inter, sans-serif';
  const bw = ctx.measureText(badge).width + 112;
  ctx.fillStyle = pale; roundRect(ctx, P, 288, bw, 78, 39); ctx.fill();
  ctx.fillStyle = green; ctx.beginPath(); ctx.arc(P + 40, 327, 12, 0, Math.PI * 2); ctx.fill();
  ctx.fillText(badge, P + 68, 340);

  const lines = donor ? ['Я помог', 'незнакомцу.'] : (p.closedEarly ? ['Мой долг', 'закрыт досрочно.'] : closed ? ['Мой долг', 'в ноль.'] : ['Мой долг', 'ближе к нулю.']);
  ctx.fillStyle = ink;
  const fs = Math.min(...lines.map((t) => fitFont(ctx, t, 600, 'Unbounded, sans-serif', 96, width)));
  ctx.font = `600 ${fs}px Unbounded, sans-serif`;
  lines.forEach((l, i) => ctx.fillText(l, P, 510 + i * 135, width));

  // Главное число — один чёткий акцент, без плюса/обещаний.
  const number = donor ? rub(paid) + ' ₽' : pct + '%';
  const numberSize = fitFont(ctx, number, 600, 'Unbounded, sans-serif', 245, width);
  ctx.font = `600 ${numberSize}px Unbounded, sans-serif`;
  ctx.fillStyle = green;
  ctx.fillText(number, P, 1000, width);
  ctx.fillStyle = muted; ctx.font = '400 48px Inter, sans-serif';
  ctx.fillText(donor ? 'зачтено в счёт чужого долга' : 'погашено по учтённой помощи', P, 1090, width);

  if (donor) {
    ctx.fillStyle = pale; roundRect(ctx, P, 1190, width, 198, 40); ctx.fill();
    ctx.fillStyle = green; ctx.font = '500 51px Inter, sans-serif'; ctx.fillText('Маленькая сумма.', P + 48, 1268, width - 96);
    ctx.fillStyle = ink; ctx.font = '500 51px Inter, sans-serif'; ctx.fillText('Большое дело.', P + 48, 1330, width - 96);
  } else {
    ctx.fillStyle = '#e1e8df'; roundRect(ctx, P, 1185, width, 30, 15); ctx.fill();
    if (pct > 0) { ctx.fillStyle = accent; roundRect(ctx, P, 1185, width * Math.min(1, paid / p.amount), 30, 15); ctx.fill(); }
    const received = `Собрано ${rub(paid)} ₽ из ${rub(p.amount)} ₽`;
    ctx.fillStyle = ink; ctx.font = `600 ${fitFont(ctx, received, 600, 'Inter, sans-serif', 54, width)}px Inter, sans-serif`;
    ctx.fillText(received, P, 1300, width);
    const note = p.closedEarly ? 'Остальное автор закрыл сам или долг списали' : closed ? 'Спасибо всем, кто помог!' : 'Не учитываем чеки, которые ждут проверки';
    ctx.fillStyle = muted; ctx.font = '400 39px Inter, sans-serif'; ctx.fillText(note, P, 1370, width);
  }

  // URL виден и в скриншоте. Для автора — только адрес уже публичной истории.
  const cta = !donor && !closed && !p.closedEarly ? 'Помоги закрыть до конца' : 'Помоги и ты';
  ctx.fillStyle = ink; ctx.font = '500 48px Inter, sans-serif'; ctx.fillText(cta, P, 1515, width);
  ctx.fillStyle = donor ? '#a6f2b1' : '#141512'; roundRect(ctx, P, 1570, width, 145, 72); ctx.fill();
  ctx.fillStyle = donor ? '#141512' : '#ffffff';
  const link = donor ? SITE : `${SITE}/d/${p.id}`;
  ctx.font = `500 ${fitFont(ctx, link, 500, 'Unbounded, sans-serif', 50, width - 80)}px Unbounded, sans-serif`;
  ctx.fillText(link, (W - ctx.measureText(link).width) / 2, 1660, width - 80);
  ctx.fillStyle = muted; ctx.font = '400 39px Inter, sans-serif';
  ctx.fillText('От 10 ₽ · напрямую · без регистрации', P, 1810, width);
}

// Карточка статистики: сколько собрали вместе + насколько долги близки к нулю
function drawStats(ctx, s, W, H, P) {
  ctx.fillStyle = '#141512'; ctx.font = '500 64px Unbounded'; ctx.fillText('Вместе собрали', P, 560);
  const big = rub(s.raised);
  const size = fitFont(ctx, big + ' ₽', 600, 'Unbounded', 250, W - P * 2);
  ctx.font = `600 ${size}px Unbounded`; ctx.fillStyle = '#1fa35b'; ctx.fillText(big + ' ₽', P, 600 + size);
  ctx.fillStyle = '#6d6e68'; ctx.font = '400 48px Inter';
  ctx.fillText(`${rub(s.donations)} ${plural(s.donations, 'пожертвование', 'пожертвования', 'пожертвований')} от ${rub(s.helpers)} ${plural(s.helpers, 'человека', 'человек', 'человек')}`, P, 600 + size + 90);
  // плитки
  let y = 600 + size + 170;
  const tiles = [[`${rub(s.debtsClosed)}`, 'долгов закрыто в ноль'], [`${rub(s.avg)} ₽`, 'средняя помощь']];
  const tw = (W - P * 2 - 30) / 2;
  tiles.forEach(([v, l], n) => {
    const x = P + n * (tw + 30);
    ctx.fillStyle = '#ffffff'; roundRect(ctx, x, y, tw, 200, 36); ctx.fill();
    ctx.fillStyle = '#141512'; ctx.font = `600 ${fitFont(ctx, v, 600, 'Unbounded', 72, tw - 80)}px Unbounded`; ctx.fillText(v, x + 40, y + 100);
    ctx.fillStyle = '#6d6e68'; ctx.font = '400 34px Inter'; ctx.fillText(l, x + 40, y + 155);
  });
  // насколько открытые долги близки к нулю
  y += 290;
  const pr = s.progress || { open: 0 };
  ctx.fillStyle = '#141512'; ctx.font = '500 46px Unbounded'; ctx.fillText('Близко к нулю', P, y);
  const parts = [['almost', '#1fa35b', 'почти закрыты'], ['half', '#6fcf97', 'больше половины'], ['started', '#bfe8cf', 'начали собирать'], ['none', '#e6e5df', 'ждут помощи']];
  let x = P; y += 40;
  parts.forEach(([k, c]) => { const w = pr.open ? (W - P * 2) * pr[k] / pr.open : 0; if (w > 0) { ctx.fillStyle = c; roundRect(ctx, x, y, Math.max(w, 6), 40, 12); ctx.fill(); x += w; } });
  y += 100; ctx.font = '400 34px Inter';
  parts.forEach(([k, c, t], n) => { const cx = P + (n % 2) * ((W - P * 2) / 2), cy = y + Math.floor(n / 2) * 56;
    ctx.fillStyle = c; ctx.beginPath(); ctx.arc(cx + 12, cy - 11, 12, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#6d6e68'; ctx.fillText(`${t}: ${rub(pr[k] || 0)}`, cx + 36, cy); });
  // низ
  ctx.fillStyle = '#141512'; roundRect(ctx, P, H - 330, W - P * 2, 150, 75); ctx.fill();
  ctx.fillStyle = '#ffffff'; ctx.font = '500 46px Unbounded';
  const cw = ctx.measureText(SITE).width; ctx.fillText(SITE, (W - cw) / 2, H - 238);
  ctx.fillStyle = '#6d6e68'; ctx.font = '400 40px Inter';
  const t2 = 'помоги и ты — от 10 ₽, без регистрации';
  ctx.fillText(t2, (W - ctx.measureText(t2).width) / 2, H - 100);
}
function roundRect(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h); }

function shareText() {
  const { kind, amount, debt, stats, progress } = shareData;
  const tracked = (path, campaign, referral) => {
    const url = new URL(path, location.origin);
    if (referral) url.searchParams.set('r', referral);
    url.searchParams.set('utm_source', 'share');
    url.searchParams.set('utm_medium', 'organic');
    url.searchParams.set('utm_campaign', campaign);
    return url.href;
  };
  if (kind === 'paid') return {
    text: `Я помог незнакомцу на ${rub(amount)} ₽ через «в ноль.». Давайте помогать друг другу — даже 10 ₽ имеют значение.`,
    url: tracked('/', 'help_card')
  };
  if (kind === 'own') {
    const p = progress, sum = `Собрано ${rub(p.paid)} ₽ из ${rub(p.amount)} ₽`;
    return { text: p.closedEarly ? `Мой долг закрыт досрочно. ${sum}. Спасибо тем, кто помог!`
      : p.paid >= p.amount && !p.pending ? 'Мой долг закрыт в ноль! Спасибо всем, кто помог 💚'
      : `Мой долг ближе к нулю. ${sum}. Помогите закрыть до конца.`,
      url: tracked(`/d/${p.id}`, 'progress_card', p.referral) };
  }
  if (kind === 'stats') return { text: `На «в ноль.» вместе уже собрали ${rub(stats.raised)} ₽ — ${rub(stats.donations)} ${plural(stats.donations, 'пожертвование', 'пожертвования', 'пожертвований')}, ${rub(stats.debtsClosed)} ${plural(stats.debtsClosed, 'долг закрыт', 'долга закрыто', 'долгов закрыто')} в ноль 💚`, url: `${location.origin}/stats` };
  const url = `${location.origin}/d/${debt.id}`;
  const t = kind === 'other' ? (debt.paid >= debt.amount ? `Этот долг закрыли в ноль всем миром 🎉 «${debt.title}»` : `Помогите закрыть долг «${debt.title}» — осталось ${rub(Math.max(0, debt.amount - debt.paid))} ₽. Любая сумма от 10 ₽ 🙏`)
    : `Выложил свой долг на «в ноль.» — помогите закрыть, любая сумма от 10 ₽ 🙏`;
  return { text: t, url };
}
function canShareNative(payload) {
  if (typeof navigator.share !== 'function') return false;
  try {
    return typeof navigator.canShare === 'function' ? navigator.canShare(payload) : !payload.files;
  } catch { return false; }
}
function nativePayload() {
  const { text, url } = shareText();
  if (shareFile && canShareNative({ files: [shareFile], text, url })) return { files: [shareFile], text, url };
  if (shareFile && canShareNative({ files: [shareFile], text: text + '\n' + url })) return { files: [shareFile], text: text + '\n' + url };
  return { text, url };
}
const setShareStatus = (msg = '') => { $('#shareStatus').textContent = msg; };
async function openShare(data) {
  const seq = ++shareSequence;
  shareData = data; shareFile = null;
  const { text, url } = shareText();
  $('#shareTitle').textContent = data.kind === 'paid' ? 'Ты помог!' : data.kind === 'own' ? 'Мой прогресс' : data.kind === 'stats' ? 'Поделись статистикой' : 'Расскажи друзьям';
  $('#shareReason').textContent = data.kind === 'paid' ? 'Расскажи о своём поступке. Имя получателя и чек не попадут в карточку.'
    : data.kind === 'own' ? 'Без имени и реквизитов на картинке. Ссылка ведёт на твой публичный долг.' : 'Поделись карточкой и ссылкой — пусть и другие узнают про «в ноль».';
  $('#sharePrivacy').textContent = data.kind === 'own' && data.progress.pending ? 'В прогрессе не учтено ' + rub(data.progress.pending) + ' ₽: чеки пока на проверке.' : '';
  $('#shareCaption').value = text + '\n' + url;
  $('#shareCanvas').hidden = true;
  $('#shareLoading').hidden = false;
  $('#shareSave').disabled = true;
  $('#shareNative').hidden = true;
  setShareStatus();
  if (!shareDlg.open) shareDlg.showModal();

  try {
    await drawCard(data, seq);
    if (seq !== shareSequence || !shareDlg.open) return;
    $('#shareCanvas').hidden = false;
    const blob = await new Promise((resolve) => $('#shareCanvas').toBlob(resolve, 'image/png'));
    if (seq !== shareSequence || !shareDlg.open) return;
    if (!blob || !blob.size) throw new Error('PNG не создан');
    shareFile = new File([blob], `v-nol-${data.kind === 'paid' ? 'help' : data.kind === 'own' ? 'progress' : data.kind}.png`, { type: 'image/png' });
    $('#shareSave').disabled = false;
  } catch {
    if (seq !== shareSequence || !shareDlg.open) return;
    setShareStatus('Не удалось подготовить PNG. Можно поделиться текстом и ссылкой.');
  } finally {
    if (seq === shareSequence && shareDlg.open) {
      $('#shareLoading').hidden = true;
      const payload = nativePayload();
      $('#shareNative').hidden = !canShareNative(payload);
      $('#shareNative').textContent = payload.files ? 'Поделиться карточкой' : 'Поделиться ссылкой';
    }
  }
}
$('#shareNative').onclick = async () => {
  // PNG уже подготовлен; вызов Web Share синхронно следует за нажатием,
  // чтобы не терять необходимую браузеру временную активацию пользователя.
  const payload = nativePayload();
  try { await navigator.share(payload); setShareStatus(''); }
  catch (e) { if (e.name !== 'AbortError') setShareStatus('Не удалось открыть меню. Скачай картинку и скопируй текст со ссылкой.'); }
};
$('#shareThreads').onclick = () => {
  const { text, url } = shareText();
  window.open(`https://www.threads.net/intent/post?text=${encodeURIComponent(`${text}\n${url}`)}`, '_blank', 'noopener');
  setShareStatus('В Threads откроется текст со ссылкой. Картинку можно скачать и прикрепить вручную.');
};
$('#shareSave').onclick = () => {
  if (!shareFile) return;
  const a = document.createElement('a');
  const url = URL.createObjectURL(shareFile);
  a.href = url; a.download = shareFile.name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  setShareStatus('Картинка готова для сторис и постов. При желании добавь ссылку на публикацию.');
};
$('#shareCopy').onclick = async () => {
  const field = $('#shareCaption');
  try { await navigator.clipboard.writeText(field.value); setShareStatus('Текст и ссылка скопированы.'); }
  catch { $('#shareCaptionBox').open = true; field.focus(); field.select(); setShareStatus('Текст выделен — скопируй его.'); }
};
shareDlg.addEventListener('close', () => { shareSequence++; shareData = null; shareFile = null; });
$('#shareClose').onclick = () => shareDlg.close();
shareDlg.addEventListener('click', (e) => { if (e.target === shareDlg) shareDlg.close(); });

/* ---------- Статистика ---------- */
const MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
function ago(ms) {
  const m = Math.floor(ms / 6e4);
  if (m < 1) return 'только что';
  if (m < 60) return `${m} мин назад`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} ${plural(h, 'час', 'часа', 'часов')} назад`;
  const d = Math.floor(h / 24);
  return `${d} ${plural(d, 'день', 'дня', 'дней')} назад`;
}
// Плавный счётчик для больших чисел
function countUp(el, to, suffix = '') {
  const t0 = performance.now(), dur = 1100;
  const step = (t) => {
    const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
    el.textContent = rub(to * e) + suffix;
    if (k < 1 && el.isConnected) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
// Зелёная точка «сейчас на сайте» на странице статистики
function paintOnline(n) {
  const el = $('#online');
  if (!el || !n) return;
  const b = el.querySelector('b'), prev = Number(b.textContent);
  el.hidden = false;
  if (prev !== n) { b.textContent = n; b.classList.remove('bump'); void b.offsetWidth; b.classList.add('bump'); }
  el.querySelector('span').textContent = plural(n, 'человек', 'человека', 'человек') + ' сейчас на сайте';
}
// Темы долгов: хаб /tema и страница темы /tema/<slug>
const debtCard = (x, extra = '') => {
  const left = Math.max(0, x.amount - x.paid), pct = Math.min(100, x.paid / x.amount * 100);
  return `<a class="rec tp-card" data-nosnippet href="/d/${x.id}">${extra}
    <b>${esc(x.title)}</b><p>${esc(x.story)}</p>
    <span class="rec-bar"><u data-w="${pct.toFixed(1)}"></u></span>
    <span class="rec-foot"><span>${left ? `осталось <b>${rub(left)} ₽</b>` : `<b>в ноль ✓</b> · ${rub(x.amount)} ₽`}</span>${x.verified_at ? `<span class="rec-v">${VERIFIED_ICON}</span>` : ''}</span></a>`;
};
const paintBars = () => requestAnimationFrame(() => requestAnimationFrame(() => view.querySelectorAll('.rec-bar u').forEach((u) => { u.style.width = u.dataset.w + '%'; })));
async function topicsView() {
  history.replaceState(null, '', '/tema');
  document.title = 'Темы долгов — микрозаймы, кредиты, лечение, ЖКХ · в ноль.';
  document.body.classList.remove('on-debt');
  let r; try { r = await api('/topics'); } catch { view.innerHTML = '<p class="lead center">Не получилось загрузить</p>'; return; }
  view.innerHTML = `<div class="topics">
    <div class="tp-hero"><span class="section-h">Темы</span><h1 class="display">С чем люди <em>не справляются</em> сами</h1>
      <p class="lead">Выбери тему и посмотри истории: сколько уже собрано и сколько осталось.</p></div>
    <div class="tp-grid">${r.topics.map((t) => `<a class="tp-tile" href="/tema/${t.slug}"><b>${esc(t.name)}</b><span>${esc(t.desc)}</span>
      <em>${t.open ? `${t.open} ${plural(t.open, 'открытый долг', 'открытых долга', 'открытых долгов')} →` : 'смотреть →'}</em></a>`).join('')}</div>
  </div>`;
}
async function topicView(slug) {
  document.body.classList.remove('on-debt');
  let r; try { r = await api('/topics/' + slug); } catch { view.innerHTML = '<p class="lead center">Такой темы нет</p>'; return; }
  const t = r.topic;
  history.replaceState(null, '', '/tema/' + t.slug);
  document.title = `${t.h1} · в ноль.`;
  view.innerHTML = `<div class="topics">
    <div class="crumbs"><a href="/">в ноль.</a><span>›</span><a href="/tema">Темы</a><span>›</span><span>${esc(t.name)}</span></div>
    <div class="tp-hero"><h1 class="display">${esc(t.h1)}</h1>${t.intro.map((x) => `<p class="lead">${esc(x)}</p>`).join('')}</div>
    <div class="tp-tips"><b>Что можно сделать самому</b><ul>${t.tips.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>
    <div class="recs-h tp-h"><span class="section-h">Им нужна помощь · ${r.debts.length}</span><span>переводы напрямую автору, от ${rub(minPay)} ₽</span></div>
    ${r.debts.length ? `<div class="tp-list">${r.debts.map((x) => debtCard(x)).join('')}</div>` : '<p class="lead">Сейчас открытых долгов по этой теме нет — <a href="/">помоги любому другому</a>.</p>'}
    ${r.closed.length ? `<div class="recs-h tp-h"><span class="section-h">Уже закрыли в ноль · ${r.closedCount}</span></div><div class="tp-list">${r.closed.map((x) => debtCard(x, x.done_text ? '<span class="rec-tag rec-almost-tag"><i>✓</i>Есть отчёт</span>' : '')).join('')}</div>` : ''}
    <div class="tp-others"><span class="section-h">Другие темы</span><div>${r.others.map((x) => `<a class="topic-chip" href="/tema/${x.slug}">${esc(x.name)}</a>`).join('')}</div></div>
  </div>`;
  paintBars();
}
// Визитка автора /p/<id>: ссылку ставят в шапку Threads / Instagram
async function authorView(id) {
  document.body.classList.remove('on-debt');
  let r; try { r = await api('/authors/' + id); } catch { view.innerHTML = '<p class="lead center">Такой страницы нет</p>'; return; }
  const a = r.author, own = me && me.id === a.id, open = a.debts.filter((d) => d.paid < d.amount), done = a.debts.filter((d) => d.paid >= d.amount);
  history.replaceState(null,'','/p/'+a.id);
  document.title = `${a.name} · в ноль.`;
  const link = `${location.host}/p/${a.id}`;
  view.innerHTML = `<div class="topics author">
    <div class="au-head"><span class="au-ava"><i>${esc(a.name[0].toUpperCase())}</i></span>
      <div><h1 class="display">${esc(a.name)}</h1><p>${open.length ? 'Закрывает долг вместе с сообществом «в ноль.»' : 'Закрыл долги вместе с сообществом «в ноль.»'}</p></div></div>
    ${a.threads ? threadsBadge(a.threads) : ''}
    <div class="ms-nums au-nums"><div><b>${rub(a.raised)} ₽</b><span>собрано</span></div><div><b>${rub(a.helpers)}</b><span>${plural(a.helpers, 'человек помог', 'человека помогли', 'человек помогли')}</span></div><div><b>${done.length}</b><span>${plural(done.length, 'долг закрыт', 'долга закрыто', 'долгов закрыто')}</span></div></div>
    ${own ? `<div class="au-own"><b>Это твоя визитка</b><span>Поставь ссылку в шапку профиля Threads или Instagram — подписчики сразу увидят твой долг и смогут помочь.</span>
      <div class="au-copy"><code>${esc(link)}</code><button class="btn" type="button" id="auCopy">Скопировать</button></div></div>` : ''}
    ${open.length ? `<div class="recs-h tp-h"><span class="section-h">Нужна помощь</span></div><div class="tp-list">${open.map((x) => debtCard(x)).join('')}</div>` : ''}
    ${done.length ? `<div class="recs-h tp-h"><span class="section-h">Закрыто в ноль</span></div><div class="tp-list">${done.map((x) => debtCard(x, x.done_text ? '<span class="rec-tag rec-almost-tag"><i>✓</i>Есть отчёт</span>' : '')).join('')}</div>` : ''}
  </div>`;
  if ($('#auCopy')) $('#auCopy').onclick = async () => { try { await navigator.clipboard.writeText('https://' + link); toast('Ссылка скопирована'); } catch { toast(link); } };
  paintBars();
}
// Миссия: зачем существует сайт и как всё устроено — для помощников и для авторов
async function missionView() {
  history.replaceState(null,'','/mission');document.title='Как это работает · в ноль.';
  document.body.classList.remove('on-debt');
  view.innerHTML='<section class="mission-page"><p>Загружаем…</p></section>';
  const [statsResult,faqResult]=await Promise.allSettled([api('/stats?full=1'),api('/faq')]);
  if(currentRoute()!=='#/mission')return;
  const st=statsResult.status==='fulfilled'?statsResult.value:null,faq=faqResult.status==='fulfilled'?faqResult.value.faq:[];
  const steps=[['Автор рассказывает историю','Указывает сумму долга, описание и свою карту. Другие видят историю и прогресс.'],['Ты выбираешь, кому помочь','Отправь любую посильную сумму от '+rub(minPay)+' ₽ напрямую автору. Регистрация для помощи не нужна.'],['Подтверди перевод','Приложи чек из банка. Сайт проверит его автоматически или передаст модератору. В прогресс идут только засчитанные переводы.'],['Следи за результатом','Когда долг закрыт, автор может поделиться подтверждением и итогом.']];
  const price=(v)=>v?rub(v)+' ₽':'';
  view.innerHTML=`<article class="mission-page">
    <div class="mission-hero"><div><p class="mission-kicker">Как это работает</p><h1>Вместе.<br>В ноль.</h1><p class="mission-lead">Долг не должен оставлять человека одного. Здесь люди сами выбирают, кому помочь, и переводят деньги напрямую.</p><div class="mission-actions"><a class="btn" href="/">Выбрать историю</a><a class="btn ghost" href="/new">Выложить долг</a></div></div><aside class="mission-principle"><span>Главный принцип</span><strong>0<small>₽</small></strong><b>Комиссия с помощи</b><p>Сервис не принимает деньги, которые ты переводишь автору.</p></aside></div>
    ${st?`<section class="mission-impact" aria-label="Общая статистика"><div><span>Вместе собрали</span><strong class="monetary">${rub(st.raised)} ₽</strong></div><div><span>Помогли</span><strong>${rub(st.helpers)}</strong><small>${plural(st.helpers,'человек','человека','человек')}</small></div><div><span>Закрыли</span><strong>${rub(st.debtsClosed)}</strong><small>${plural(st.debtsClosed,'долг','долга','долгов')}</small></div><a href="/stats">Вся статистика →</a></section>`:''}
    <section class="mission-section"><h2>Четыре простых шага.</h2><ol class="mission-steps">${steps.map(([t,d],i)=>`<li><span>0${i+1}</span><div><h3>${t}</h3><p>${d}</p></div></li>`).join('')}</ol></section>
    <section class="mission-section"><h2>Если нужен свой сбор.</h2><div class="mission-split"><div><h3>Размести историю</h3><p>${paidPost&&publishPrice?'Публикация стоит '+price(publishPrice)+' один раз.':paidPost?'Стоимость доступна при создании истории.':'Право на публикацию можно получить, помогая другим согласно условиям сервиса.'} Доступ к публикации не гарантирует, что долг закроется. Одновременно можно иметь один открытый долг.</p><a href="/new">Создать историю →</a></div><div><h3>Управляй долгом</h3><p>Первые 24 часа, пока нет переводов, историю можно исправить. Если остаток закрыт самостоятельно, можно завершить сбор досрочно. Добавь отчёт, чтобы поблагодарить помощников.</p><a href="/me">Открыть профиль →</a></div></div></section>
    <section class="mission-section"><h2>Доверие и безопасность.</h2><div class="mission-split"><div><h3>${VERIFIED_ICON} Проверка истории</h3><p>Модератор проверяет документы о долге и карту автора. Галочка показывает результат этой проверки, но не гарантирует возврат средств или закрытие долга.${verifyPrice?' Стоимость — '+price(verifyPrice)+'.':''}</p></div><div><h3>Жалобы</h3><p>Если история кажется подозрительной, нажми «Пожаловаться». Модератор рассмотрит сообщение и при необходимости скроет долг.</p></div><div><h3>Публичные данные</h3><p>Помощники остаются анонимными для других посетителей. Автору важно публиковать только необходимые сведения, закрыв личные данные в документах.</p></div><div><h3>На что живёт сервис</h3><p>Сайт зарабатывает на дополнительных услугах${threadsPrice?' — например, бейдж Threads '+price(threadsPrice):''}, публикациях при включённой плате и добровольных чаевых. Помощь переводится автору без комиссии сервиса.</p></div></div></section>
    ${faq.length?`<section class="mission-section"><h2>Частые вопросы.</h2><div class="mission-faq">${faq.map(([q,a])=>`<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join('')}</div></section>`:''}
    <section class="mission-end"><h2>Начни с малого.</h2><p>Отправлять деньги необязательно. Можно поделиться историей или познакомиться с сервисом.</p><div class="mission-actions"><a class="btn" href="/">К карточкам</a><a class="btn ghost" href="/catalog">Каталог</a><a class="btn ghost" href="/tema">Темы историй</a></div></section>
  </article>`;
}
async function statsView() {
  history.replaceState(null, '', '/stats');
  document.title = 'Статистика · в ноль.';
  let s;
  try { s = await api('/stats?full=1'); } catch { view.innerHTML = '<p class="lead center">Не получилось загрузить статистику</p>'; return; }
  const pr = s.progress || { open: 0, none: 0, started: 0, half: 0, almost: 0, left: 0 };
  const PG = [['almost', 'почти закрыты · 90%+', 'pg4'], ['half', 'больше половины', 'pg3'], ['started', 'начали собирать', 'pg2'], ['none', 'пока без поддержки', 'pg1']];
  view.innerHTML = `<div class="statpage stats-page-v4">
    <div class="stat-top"><div class="section-h">Статистика «в ноль.»</div><span class="online" id="online" hidden><i></i><b>0</b><span>сейчас на сайте</span></span></div>
    <div class="stats-tabs" role="tablist" aria-label="Разделы статистики"><button type="button" class="on" role="tab" data-stat="overview" aria-selected="true">Общее</button><button type="button" role="tab" data-stat="progress" aria-selected="false">Прогресс</button><button type="button" role="tab" data-stat="recent" aria-selected="false">Поступления</button></div><section class="stats-panel overview" id="statsOverview" data-panel="overview">
    <h1 class="big-sum display">Вместе собрали<br><em><span id="raisedNum">0</span>&nbsp;₽</em></h1>
    <p class="lead">за <b id="donNum">0</b> ${plural(s.donations, 'пожертвование', 'пожертвования', 'пожертвований')}</p>
    <div class="stats four">
      <div class="stat"><b>${rub(s.helpers)}</b><span>${plural(s.helpers, 'человек помог', 'человека помогли', 'человек помогли')}</span></div>
      <div class="stat"><b>${rub(s.debtsClosed)}<small> из ${rub(s.debts)}</small></b><span>долгов закрыто в ноль</span></div>
      <div class="stat"><b>${rub(s.avg)} ₽</b><span>средняя помощь</span></div>
      <div class="stat"><b>${rub(s.biggest)} ₽</b><span>самая большая помощь</span></div>
    </div>
    </section>
    <section class="stats-panel progress" data-panel="progress" hidden><div class="chartcard">
        <div class="chart-h"><span class="section-h">Насколько долги близки к нулю</span><span class="chart-sum">${rub(pr.open)} <small>${plural(pr.open, 'открытый', 'открытых', 'открытых')}</small></span></div>
        <div class="pg-bar">${PG.map(([k, , c]) => `<i class="${c}" data-w="${pr.open ? pr[k] / pr.open * 100 : 0}"></i>`).join('')}</div>
        <div class="pg-legend">${PG.map(([k, t, c]) => `<span><i class="${c}"></i>${t}<b>${rub(pr[k])}</b></span>`).join('')}</div>
        ${s.closest.length ? `<div class="pg-close"><span class="section-h">Ближе всего к нулю</span>${s.closest.map((d) => `<a href="#/d/${Number(d.id)}"><span>${esc(d.title)}</span><b>осталось ${rub(d.left)} ₽</b><i class="pg-mini"><u data-w="${Math.min(100, d.paid / d.amount * 100).toFixed(1)}"></u></i></a>`).join('')}</div>` : ''}
        <div class="chart-foot">до нуля всем открытым долгам осталось <b>${rub(pr.left)} ₽</b></div>
      </div></section>
      <section class="stats-panel recent" data-panel="recent" hidden><div class="chartcard"><div class="section-h">Последние пожертвования</div>
        <div class="feed">${s.recent.length ? s.recent.map((r) => `
          <a class="feed-row" href="#/d/${Number(r.debt_id)}"><b>+${rub(r.amount)} ₽</b><span>${esc(r.title)}</span><time>${ago(s.now - r.created_at)}</time></a>`).join('')
          : '<p class="lead">Пока пусто — <a href="#/">стань первым</a></p>'}</div>
      </div></section>
    <div class="center stat-actions"><a class="btn" href="#/">Помочь долгу</a><button class="btn ghost" id="shareStats" type="button"><svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M10 2.5v10M6 6.5l4-4 4 4M4 11v4.5A1.5 1.5 0 0 0 5.5 17h9a1.5 1.5 0 0 0 1.5-1.5V11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>Поделиться в Threads / Instagram</button></div>
  </div>`;
  const tabs=view.querySelectorAll('.stats-tabs button');
  tabs.forEach(b=>b.onclick=()=>{tabs.forEach(x=>{x.classList.toggle('on',x===b);x.setAttribute('aria-selected',String(x===b));});view.querySelectorAll('.stats-panel').forEach(p=>p.hidden=p.dataset.panel!==b.dataset.stat);document.querySelector('main')?.scrollTo(0,0);});
  $('#shareStats').onclick = () => openShare({ kind: 'stats', stats: s });
  countUp($('#raisedNum'), s.raised);
  api('/online').then((r) => paintOnline(r.online)).catch(() => {});
  countUp($('#donNum'), s.donations);
  requestAnimationFrame(() => requestAnimationFrame(() => {
    view.querySelectorAll('.pg-bar i, .pg-mini u').forEach((i) => { i.style.width = i.dataset.w + '%'; });
  }));
}

/* ---------- Уведомления в браузере ---------- */
const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const BELL_HTML = `<button class="btn ghost bell" type="button" aria-label="Уведомления" title="Уведомления"><svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M10 2.8a4.7 4.7 0 0 0-4.7 4.7v2.9L3.8 13.2h12.4l-1.5-2.8V7.5A4.7 4.7 0 0 0 10 2.8ZM8.2 15.6a1.9 1.9 0 0 0 3.6 0" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"/></svg><span></span></button>`;
let swReg = null;
async function getReg() {
  if (!swReg) swReg = await navigator.serviceWorker.register('/sw.js');
  return swReg;
}
// 'on' | 'off' | 'denied' | 'unsupported' | 'ios-install'
async function pushState() {
  if (!pushSupported) return isIOS && !standalone ? 'ios-install' : 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  try { return (await (await getReg()).pushManager.getSubscription()) ? 'on' : 'off'; } catch { return 'unsupported'; }
}
const b64uToBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
async function enablePush() {
  const st = await pushState();
  if (st === 'ios-install') return toast('На iPhone: «Поделиться» → «На экран „Домой“», открой сайт с иконки и включи уведомления там');
  if (st === 'unsupported') return toast('Этот браузер не умеет показывать уведомления');
  if (st === 'denied') return toast('Уведомления запрещены в настройках браузера — разреши их для этого сайта');
  if (await Notification.requestPermission() !== 'granted') return toast('Без разрешения браузера уведомления не придут');
  const reg = await getReg();
  await navigator.serviceWorker.ready;
  const { key } = await api('/push/key');
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(key) });
  await api('/push/subscribe', { subscription: sub.toJSON() });
  toast('Уведомления включены');
}
async function disablePush() {
  if (!pushSupported) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/');
    const sub = reg && await reg.pushManager.getSubscription();
    if (sub) { try { await api('/push/unsubscribe', { endpoint: sub.endpoint }); } catch {} await sub.unsubscribe(); }
  } catch {}
}
async function wireBell(btn) {
  if (!btn) return;
  const paint = async () => {
    const st = await pushState();
    btn.classList.toggle('on', st === 'on');
    const label = st === 'on' ? 'Уведомления включены' : st === 'denied' ? 'Уведомления запрещены' : 'Включить уведомления';
    btn.title = label; btn.setAttribute('aria-label', label);
    btn.querySelector('span').textContent = st === 'on' ? 'Выключить' : 'Включить';
    const note = $('#notifState');
    if (note) note.textContent = st === 'on' ? 'включены в этом браузере — напишем о пополнениях, закрытии долга и выплатах'
      : st === 'ios-install' ? 'на iPhone сначала добавь сайт на экран «Домой»'
      : st === 'denied' ? 'запрещены в настройках браузера' : st === 'unsupported' ? 'этот браузер их не поддерживает'
      : 'узнавай сразу, когда тебе помогли или пришла выплата';
  };
  btn.onclick = async () => {
    btn.disabled = true;
    try { (await pushState()) === 'on' ? (await disablePush(), toast('Уведомления выключены')) : await enablePush(); }
    catch (e) { toast(e.message || 'Не получилось включить уведомления'); }
    btn.disabled = false; paint();
  };
  paint();
}

/* ---------- Доказательства к долгу: фото и скриншоты, видны всем ---------- */
const MAX_PROOFS = 8;
const proofIds = (d) => String(d.proofs || '').split(',').filter(Boolean).map(Number);
function proofsHtml(d, own) {
  const ids = proofIds(d);
  if (!ids.length && !own) return '';
  return `<div class="proofs" id="proofs">
    ${ids.length ? `<span class="proofs-h">Подтверждения от автора</span>` : ''}
    <div class="proofs-row">
      ${ids.map((id) => `<button type="button" class="proof" data-id="${id}" aria-label="Открыть подтверждение"><img src="/api/proofs/${id}" alt="" loading="lazy" decoding="async"></button>`).join('')}
      ${own && ids.length < MAX_PROOFS ? `<label class="proof proof-add" title="Добавить фото или скриншот"><input type="file" id="proofIn" accept="image/*" hidden><span>+</span><small>${ids.length ? 'ещё' : 'фото'}</small></label>` : ''}
    </div>
    ${own && !ids.length ? '<p class="proofs-note">Добавь фото или скриншоты, которые подтверждают долг: письмо от банка, график платежей, квитанцию. Их увидят все — закрой номера договоров, адреса и чужие данные.</p>' : ''}
  </div>`;
}
function wireProofs(d, own) {
  view.querySelectorAll('.proof[data-id]').forEach((b) => b.onclick = () => openProof(d, Number(b.dataset.id), own || !!me?.admin));
  const inp = $('#proofIn');
  if (inp) inp.onchange = async () => {
    const f = inp.files[0]; inp.value = '';
    if (!f) return;
    const lab = inp.closest('.proof-add'); lab.classList.add('busy');
    try {
      const img = await reencode(f);
      const r = await api(`/debts/${d.id}/proofs`, { image: await readUrl(img) });
      toast('Добавлено — видно всем'); renderDebt(r.debt);
    } catch (e) { toast(e.message); lab.classList.remove('busy'); }
  };
}
// Перекодируем в JPEG: убираем EXIF (геометки, модель телефона) и уменьшаем до 1600 px
async function reencode(file) {
  if (!/^image\//.test(file.type) && !/\.(jpe?g|png|webp|heic|heif)$/i.test(file.name)) throw new Error('Нужна картинка — фото или скриншот');
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { throw new Error('Не получилось открыть картинку — сохрани её как JPG или PNG'); }
  const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const cv = document.createElement('canvas'); cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
  const ctx = cv.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height); ctx.drawImage(bmp, 0, 0, cv.width, cv.height);
  for (const q of [0.88, 0.75, 0.6]) {
    const out = await new Promise((ok) => cv.toBlob(ok, 'image/jpeg', q));
    if (out && out.size <= 1.9 * 1024 * 1024) return out;
  }
  throw new Error('Картинка слишком большая');
}
const proofDlg = document.createElement('dialog');
proofDlg.className = 'proof-dlg'; proofDlg.setAttribute('aria-label', 'Подтверждение долга');
proofDlg.innerHTML = '<button class="auth-close" type="button" aria-label="Закрыть">✕</button><img alt="Подтверждение долга"><div class="proof-bar"><button class="linkbtn" type="button" data-a="prev">←</button><span></span><button class="linkbtn" type="button" data-a="next">→</button><button class="linkbtn proof-del" type="button" data-a="del">Удалить</button></div>';
document.body.append(proofDlg);
proofDlg.onclick = (e) => { if (e.target === proofDlg) proofDlg.close(); };
proofDlg.querySelector('.auth-close').onclick = () => proofDlg.close();
function openProof(d, id, canDelete) {
  const ids = proofIds(d);
  let i = Math.max(0, ids.indexOf(id));
  const img = proofDlg.querySelector('img'), cnt = proofDlg.querySelector('.proof-bar span');
  const show = () => { img.src = '/api/proofs/' + ids[i]; cnt.textContent = ids.length > 1 ? `${i + 1} из ${ids.length}` : ''; };
  proofDlg.querySelectorAll('[data-a=prev],[data-a=next]').forEach((b) => { b.hidden = ids.length < 2; });
  proofDlg.querySelector('[data-a=prev]').onclick = () => { i = (i - 1 + ids.length) % ids.length; show(); };
  proofDlg.querySelector('[data-a=next]').onclick = () => { i = (i + 1) % ids.length; show(); };
  const del = proofDlg.querySelector('[data-a=del]');
  del.hidden = !canDelete;
  del.onclick = async () => {
    if (!confirm('Удалить это подтверждение?')) return;
    try { const r = await api(`/proofs/${ids[i]}/delete`, {}); proofDlg.close(); toast('Удалено'); renderDebt(r.debt); } catch (e) { toast(e.message); }
  };
  proofDlg.onkeydown = (e) => { if (e.key === 'ArrowRight' && ids.length > 1) { i = (i + 1) % ids.length; show(); } if (e.key === 'ArrowLeft' && ids.length > 1) { i = (i - 1 + ids.length) % ids.length; show(); } };
  show(); proofDlg.showModal();
}

/* ---------- История помощи для автора: кто сколько перевёл и чеки ---------- */
const dt = (ms) => new Date(ms).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
async function toggleHistory(d) {
  const box = $('#hist'), btn = $('#histBtn');
  if (!box.hidden) { box.hidden = true; btn.classList.remove('on'); return; }
  box.hidden = false; btn.classList.add('on');
  box.innerHTML = '<p class="hist-empty">Загружаю…</p>';
  let r; try { r = await api(`/debts/${d.id}/history`); } catch (e) { box.innerHTML = `<p class="hist-empty">${esc(e.message)}</p>`; return; }
  const items = [...r.rows, ...r.reverted].sort((a, b) => b.created_at - a.created_at);
  if (!items.length) { box.innerHTML = '<p class="hist-empty">Пока никто не помог</p>'; return; }
  const sum = r.rows.reduce((a, x) => a + x.amount, 0);
  const badge = (x) => x.status === 'reverted' ? '<span class="hist-b bad">отменён модератором</span>' : x.status === 'flag' ? '<span class="hist-b">на проверке</span>' : '';
  box.innerHTML = `<div class="hist-sum"><b>${rub(sum)} ₽</b> · ${r.rows.length} ${plural(r.rows.length, 'перевод', 'перевода', 'переводов')}</div>
    ${items.map((x) => `<div class="hist-row${x.status === 'reverted' ? ' off' : ''}">
      <div class="hist-top"><b>${x.status === 'reverted' ? '' : '+'}${rub(x.amount)} ₽</b>${badge(x)}<time>${dt(x.created_at)}</time>
        ${x.rid && x.hasFile ? `<a class="hist-rc" href="/api/debts/${d.id}/receipts/${x.rid}" target="_blank" rel="noopener">${/^image\//.test(x.mime || '') ? 'Скриншот' : 'Чек'}</a>` : x.rid ? '<span class="hist-rc none" title="Файл удалён">чек удалён</span>' : ''}</div>
      ${x.wish ? `<p class="hist-w">«${esc(x.wish)}»</p>` : ''}
    </div>`).join('')}
    <p class="hist-note">Файлы чеков хранятся ${r.keepDays} дней. Имена и почты жертвователей не показываем.</p>`;
}

/* ---------- Каталог: адаптивная пагинация и поиск ---------- */
const LIST_SORTS = [['new', 'Сначала новые'], ['left', 'Ближе к закрытию'], ['amount', 'Большие суммы'], ['paid', 'Больше собрано']];
async function listView() {
  current=null;
  history.replaceState(null,'','/catalog'); document.title='Каталог историй · в ноль.';
  const st={sort:store.get('listSort')||'new',status:store.get('listStatus')||'open',q:'',page:0,total:0};
  if(!LIST_SORTS.some(([k])=>k===st.sort))st.sort='new';
  if(!['open','closed'].includes(st.status))st.status='open';
  const arrow='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';
  view.innerHTML=`<section class="list-page catalog-page" aria-label="Каталог историй">
   <div class="catalog-heading"><div><h1>Истории<span>.</span></h1><p id="lsTotal" role="status" aria-live="polite">Загружаем истории…</p></div><a href="/" class="catalog-back">К карточкам ${arrow}</a></div>
   <div class="catalog-controls"><div class="catalog-status" id="lsStatus" role="group" aria-label="Статус истории"><button type="button" aria-pressed="${st.status==='open'}" class="${st.status==='open'?'on':''}" data-v="open">Нужна помощь</button><button type="button" aria-pressed="${st.status==='closed'}" class="${st.status==='closed'?'on':''}" data-v="closed">Закрытые</button></div>
   <div class="catalog-query"><form id="lsSearch" role="search"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/></svg><input id="lsQuery" type="search" maxlength="80" autocomplete="off" placeholder="Поиск" aria-label="Поиск по историям"><button id="lsClear" type="button" aria-label="Очистить поиск" hidden>×</button></form>
   <label class="catalog-sort"><span class="swipe-sr">Сортировка</span><select id="lsSort">${LIST_SORTS.map(([k,t])=>`<option value="${k}" ${k===st.sort?'selected':''}>${t}</option>`).join('')}</select><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="m5 8 5 5 5-5"/></svg></label></div></div>
   <div class="catalog-grid" id="lsRows" aria-busy="true"><div class="catalog-state"><p>Загружаем истории…</p></div></div>
   <div class="catalog-pagination"><button id="lsPrev" type="button" aria-label="Предыдущая страница" disabled>${arrow}<span>Назад</span></button><span id="lsPage" aria-live="polite"></span><button id="lsNext" type="button" aria-label="Следующая страница" disabled><span>Дальше</span>${arrow}</button></div>
  </section>`;
  const root=view.querySelector('.catalog-page'),box=$('#lsRows'),query=$('#lsQuery');
  let seq=0, size=1, columns=1,timer,observer;
  function geometry(){const cols=box.clientWidth>=670?2:1,compact=cols===1&&box.clientHeight>=246&&box.clientHeight<324,minH=cols===2?188:compact?118:157,rows=Math.max(1,Math.min(3,Math.floor((box.clientHeight+10)/(minH+10))));return {cols,limit:cols*rows,rows,compact};}
  function applyGeometry(){const {cols,limit,rows,compact}=geometry();box.style.setProperty('--cat-cols',cols);box.style.setProperty('--cat-rows',rows);box.dataset.density=compact?'compact':'normal';return {cols,limit};}
  function escapeStory(d){const paid=Math.max(0,Math.min(d.amount,d.paid)),left=Math.max(0,d.amount-paid),pct=d.amount?Math.min(100,Math.max(0,paid/d.amount*100)):0;const digits=String(left||d.amount).length;
   return `<a class="catalog-card" href="/d/${d.id}"><div class="catalog-person"><span>${esc(d.author||'Автор')}${d.verified_at?' <span class="catalog-verified" title="История проверена" aria-label="История проверена">'+VERIFIED_ICON+'</span>':''}</span><span>${left?'Осталось':'Закрыто'}</span></div><div class="catalog-money" data-digits="${digits}">${rub(left||d.amount)}<small>₽</small></div><div class="catalog-content"><h2>${esc(d.title)}</h2><p>${esc(d.story)}</p></div><div class="catalog-bottom"><div class="catalog-progress" role="progressbar" aria-label="Собрано" aria-valuenow="${Math.floor(pct)}" aria-valuemin="0" aria-valuemax="100"><span data-w="${pct.toFixed(1)}"></span></div><span class="catalog-pct">${Math.floor(pct)}%</span><span class="catalog-open" aria-hidden="true">${arrow}</span></div></a>`;
  }
  async function load(){
   const my=++seq, offset=st.page*size;
   $('#lsPrev').disabled=true;$('#lsNext').disabled=true;box.setAttribute('aria-busy','true');
   try{
    const r=await api('/debts?'+new URLSearchParams({sort:st.sort,status:st.status,offset:String(offset),limit:String(size),q:st.q}));
    if(!root.isConnected||my!==seq)return;
    st.total=r.total;const max=Math.max(0,Math.ceil(st.total/size)-1);
    if(st.page>max){st.page=max;return load();}
    $('#lsTotal').textContent=st.total?rub(st.total)+' '+plural(st.total,'история','истории','историй'):(st.q?'Ничего не найдено':'Пока нет историй');
    $('#lsPage').textContent=st.total?(st.page+1)+' из '+(max+1):'';
    box.innerHTML=r.debts.length?r.debts.map(escapeStory).join(''):`<div class="catalog-state"><b>${st.q?'Ничего не найдено':st.status==='closed'?'Здесь пока нет закрытых историй':'Пока нет открытых историй'}</b><p>${st.q?'Попробуй другой запрос или очисти поиск.':'Новые истории будут появляться здесь.'}</p>${st.q?'<button type="button" id="lsReset">Очистить поиск</button>':st.status==='closed'?'<button type="button" id="lsReset">Открытые истории</button>':''}</div>`;
    box.querySelectorAll('[data-w]').forEach(x=>x.style.width=x.dataset.w+'%');
    const reset=$('#lsReset');if(reset)reset.onclick=()=>{if(st.q){query.value='';doSearch();}else root.querySelector('[data-v=open]').click();};
    $('#lsPrev').disabled=st.page===0;$('#lsNext').disabled=st.page>=max;
   }catch(e){if(root.isConnected&&my===seq){box.innerHTML='<div class="catalog-state"><b>Не удалось загрузить истории</b><p>Проверь соединение и попробуй снова.</p><button id="lsRetry" type="button">Попробовать снова</button></div>';$('#lsRetry').onclick=load;$('#lsTotal').textContent='Ошибка загрузки';$('#lsPage').textContent='';}}
   finally{if(root.isConnected&&my===seq)box.removeAttribute('aria-busy');}
  }
  function doSearch(){clearTimeout(timer);const next=query.value.trim();$('#lsClear').hidden=!query.value;if(st.q===next)return;st.q=next;st.page=0;load();}
  query.oninput=()=>{$('#lsClear').hidden=!query.value;clearTimeout(timer);timer=setTimeout(doSearch,220)};
  $('#lsSearch').onsubmit=e=>{e.preventDefault();doSearch();query.blur()};
  $('#lsClear').onclick=()=>{query.value='';doSearch();query.focus()};
  $('#lsPrev').onclick=()=>{if(st.page>0){st.page--;load();}};
  $('#lsNext').onclick=()=>{if((st.page+1)*size<st.total){st.page++;load();}};
  $('#lsSort').onchange=e=>{st.sort=e.target.value;st.page=0;store.set('listSort',st.sort);load();};
  root.querySelectorAll('#lsStatus button').forEach(b=>b.onclick=()=>{if(st.status===b.dataset.v)return;st.status=b.dataset.v;st.page=0;store.set('listStatus',st.status);root.querySelectorAll('#lsStatus button').forEach(x=>{x.classList.toggle('on',x===b);x.setAttribute('aria-pressed',String(x===b))});load();});
  const first=applyGeometry();size=first.limit;columns=first.cols;
  const onResize=()=>{if(!root.isConnected){observer?.disconnect();removeEventListener('resize',onResize);clearTimeout(timer);return;}const firstIndex=st.page*size;const next=applyGeometry();if(next.limit!==size||next.cols!==columns){size=next.limit;columns=next.cols;st.page=Math.floor(firstIndex/size);load();}};
  if(window.ResizeObserver){observer=new ResizeObserver(onResize);observer.observe(box);}
  addEventListener('resize',onResize); root._catalogDispose=()=>{observer?.disconnect();removeEventListener('resize',onResize);clearTimeout(timer);seq++;};load();
}
/* ---------- Роутер ---------- */
let lastRouteForDialogs=null;
function applyPageRobots(h) {
  const publicPages=new Set(['#/','#/list','#/stats','#/mission','#/tema','#/legal']);
  const priv=!(publicPages.has(h)||/^#\/tema\/[a-z-]+$/.test(h));
  const preview=document.documentElement.dataset.seoPreview==='1';
  const robots=document.querySelector('meta[name=robots]');if(robots)robots.content=preview||priv?'noindex, follow':'index, follow, max-image-preview:large';
  const canonical=document.querySelector('link[rel=canonical]');
  if(canonical){const key=h==='#/list'?'/catalog':h==='#/legal'?location.pathname:h==='#/'?'/':h.slice(1);canonical.href=new URL(key,canonical.href||location.origin).href}
}
async function route() {
  const h=currentRoute();if(h==='#/important'){history.replaceState(null,'','/catalog');return route()}applyPageRobots(h);
  if(lastRouteForDialogs!==null&&lastRouteForDialogs!==h){document.querySelectorAll('dialog[open]').forEach(x=>x.close());}
  lastRouteForDialogs=h;view.querySelector('.catalog-page')?._catalogDispose?.();view.querySelector('.swipe-stage')?._wheelUnbind?.();for(const c of view.querySelectorAll('.swipe-card'))c._vnolUnbind?.();document.body.classList.remove('draft-screen');
  swipeEpoch++; swipeBusy = false; swipePreload=null; document.body.classList.remove('swipe-home');
  helpMode = false; document.body.classList.toggle('flow-page',h!=='#/'&&h!=='#/list');document.documentElement.classList.toggle('flow-page',h!=='#/'&&h!=='#/list');
  document.querySelectorAll('header .mast-link,header .mast-cta,header .header-profile').forEach(a=>{const on=a.getAttribute('href')===h.slice(1);a.classList.toggle('on',on);if(on)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');});
  document.body.classList.toggle('on-debt', /^#\/(d\/\d+)?$/.test(h) || h === '#/new');
  window.scrollTo(0, 0); document.querySelector('main')?.scrollTo(0,0);

  let m;
  { const t = h.match(/^#\/reset\/([a-f0-9]{64})$/); if (t) { // ссылка из письма: токен убираем из адресной строки и истории
    resetToken = t[1];
    history.replaceState(null, '', '/');
    await randomDebt();
    openAuth({ mode: 'reset' });
    return;
  } }
  if (h === '#/login' || h === '#/register') {
    history.replaceState(null, '', '/');
    await randomDebt();
    if (!me) openAuth({ mode: h.slice(2) });
    return;
  }
  if(h==='#/404'){if(!view.querySelector('.seo-not-found'))view.innerHTML='<section class="seo-not-found"><h1>Страница не найдена</h1><p>Проверь ссылку или перейди в каталог.</p><a class="btn" href="/catalog">Все долги</a></section>';return;}
  if (h === '#/new') return newView();
  if (h === '#/me') return meView();
  if (h === '#/stats') return statsView();
  if (h === '#/mission') return missionView();
  if (h === '#/tema') return topicsView();
  { const t = h.match(/^#\/tema\/([a-z-]{2,40})$/); if (t) return topicView(t[1]); }
  { const t = h.match(/^#\/p\/(\d{1,12})$/); if (t) return authorView(Number(t[1])); }
  if (h === '#/list') return listView();
  if (h === '#/admin') return adminView();
  if (h === '#/legal') { // текст оферты / политики отдаёт сервер — оставляем как есть
    if (!view.querySelector('.legal')) { history.replaceState(null, '', '/'); return randomDebt(); }
    return;
  }
  if ((m = h.match(/^#\/d\/(\d{1,12})$/))) {
    if (current && current.id === Number(m[1]) && view.querySelector('.amount')) return history.replaceState(null,'','/d/'+current.id);
    try { return renderDebt((await api('/debts/' + m[1])).debt); } catch {view.innerHTML='<section class="demo-document"><h1>История не найдена</h1><p>Возможно, её удалили или ссылка устарела.</p><a class="btn" href="/catalog">Посмотреть все долги</a></section>';return;}
  }
  if(h==='#/'&&history.state?.deck&&deckLast)return renderSwipeHome(deckLast);
  current = null; return randomDebt();
}
window.addEventListener('hashchange', route);
// Внутренние ссылки вида /tema/…, /p/…, /d/… — без перезагрузки страницы (а для поисковиков это обычные ссылки)
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href^="/"]');
  if (!a || a.target || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const u = new URL(a.href);
  if (!/^\/(tema(\/[a-z-]{2,40})?|p\/\d{1,12}|d\/\d{1,12}|mission|stats|catalog|important|admin|me|new|login|register)\/?$/.test(u.pathname)) return;
  e.preventDefault();
  history.pushState(null, '', u.pathname);
  route();
});
window.addEventListener('popstate', () => { if (!location.hash) route(); });
loadMe().then(route);

/* ---------- Сейчас онлайн и суточная посещаемость ---------- */
window.vnolPresence(paintOnline);

/* ---------- Проверка долга администрацией (оплата картой через Т-Банк) ---------- */
const VI = {
  shield: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.8 4.5 5.6v6c0 4.6 3.2 8.4 7.5 9.6 4.3-1.2 7.5-5 7.5-9.6v-6z" fill="currentColor"/><path d="m8.4 12.1 2.5 2.5 4.8-5" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  star: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
  up: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  heart: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7.5-4.4-7.5-10A4.3 4.3 0 0 1 12 7.4 4.3 4.3 0 0 1 19.5 10c0 5.6-7.5 10-7.5 10z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
  file: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h7l5 5v13H7z M14 3v5h5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>',
  upload: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10.5" width="14" height="9.5" rx="2" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>',
};
const vSteps = (at) => `<ol class="vsteps">${['Данные', 'Оплата', 'Проверка', 'Галочка'].map((t, i) => `<li class="${i < at ? 'done' : i === at ? 'now' : ''}"><i>${i < at ? '✓' : i + 1}</i><span>${t}</span></li>`).join('')}</ol>`;
function verifyHtml(d) {
  if (d.verified_at) return `<div class="vcard vdone">
      <div class="vhero"><span class="vshield">${VI.shield}</span><div><b>Долг проверен администрацией</b><span>с ${new Date(d.verified_at).toLocaleDateString('ru-RU')}</span></div></div>
      <p class="vmuted">Галочка видна всем, долг стоит выше непроверенных в списке. Если сменишь карту — проверку нужно будет пройти заново.</p>
    </div>`;
  if (d.verify_state === 'pending') return `<div class="vcard vwait">
      ${vSteps(2)}
      <div class="vhero"><span class="vshield wait">${VI.shield}</span><div><b>Долг на проверке</b><span>обычно до 24 часов</span></div></div>
      <p class="vmuted">Оплата получена, данные у модератора. Галочка появится сама — пришлём уведомление.</p>
    </div>`;
  if (!verifyPrice || d.hidden || !d.card || d.paid >= d.amount) return '';
  return `<div class="vcard">
    ${d.verify_state === 'rejected' ? `<div class="vrej"><b>Прошлая проверка не пройдена</b>${d.verify_note ? `<span>${esc(d.verify_note)}</span>` : ''}<em>Исправь и закажи снова.</em></div>` : ''}
    <div class="vhero">
      <span class="vshield">${VI.shield}</span>
      <div><b>Галочка «Проверено»</b><span>модератор вручную проверит долг</span></div>
      <span class="vprice">${rub(verifyPrice)} ₽</span>
    </div>
    <div class="vpreview" aria-hidden="true"><span class="vprev-l">Так увидят твой долг:</span><span class="verified">${VERIFIED_ICON}Проверено администрацией</span></div>
    <div class="vperks">
      <div><i>${VI.star}</i><b>Значок доверия</b><span>на странице долга и в списке</span></div>
      <div><i>${VI.up}</i><b>Выше в списке</b><span>перед непроверенными в любой сортировке</span></div>
      <div><i>${VI.heart}</i><b>Больше помощи</b><span>людям спокойнее переводить проверенному</span></div>
    </div>
    <button class="btn vgo" id="verifyOpen" type="button">Пройти проверку</button>
    <div class="vform" id="vform" hidden>
      ${vSteps(0)}
      <div class="vstep">
        <h3><i>1</i>Приложи данные для модератора</h3>
        <ul class="vneed">
          <li><b>Документ о долге</b> — договор, выписка, требование или скриншот из приложения банка / МФО с суммой</li>
          <li><b>Что карта твоя</b> — скриншот из приложения банка, где видны имя и последние цифры карты</li>
          <li><b>Если долг не на тебя</b> — чем подтверждается история</li>
        </ul>
        <label class="vdrop" id="vdrop">
          <input type="file" id="vdocIn" accept="image/*,application/pdf" multiple hidden>
          <span class="vdrop-ic">${VI.upload}</span>
          <b>Выбери или перетащи файлы</b>
          <span>фото или PDF, до 3 МБ, не больше 6</span>
        </label>
        <div class="vdocs" id="vdocs"></div>
        <p class="vsafe">${VI.lock}<span>Видит только модератор. Удаляем сразу после решения, а неоплаченные — через 7 дней. Серию и номер паспорта закрой.</span></p>
        <textarea class="field vcomment" id="vcomment" maxlength="1000" rows="3" placeholder="Пояснение для модератора — необязательно: кому должен, за что, что приложено"></textarea>
      </div>
      <div class="vstep">
        <h3><i>2</i>Оплати проверку</h3>
        <p class="vmuted">Модератор смотрит историю, данные и карту — обычно до 24 часов. <b>Если проверка не пройдена, деньги не возвращаются</b>: работа уже сделана. Причину покажем здесь.</p>
        <button class="btn" id="verifyBtn" type="button" disabled>Сначала приложи файл</button>
        <p class="vpay-note">Оплата картой на защищённой странице Т-Банка — сайт данные карты не видит</p>
        <p class="vbox-err" role="alert"></p>
      </div>
    </div>
  </div>`;
}
function wireVerify(d) {
  const btn = $('#verifyBtn');
  if (!btn) return;
  let docs = d.vdocs || [];
  const paint = () => {
    $('#vdocs').innerHTML = docs.map((v, i) => `<div class="vdoc">
        ${v.mime === 'application/pdf' ? `<span class="vdoc-ic">${VI.file}</span>` : `<img src="/api/vdocs/${v.id}" alt="">`}
        <span>${v.mime === 'application/pdf' ? 'PDF' : 'Фото'} ${i + 1}</span>
        <button type="button" data-id="${v.id}" aria-label="Удалить файл ${i + 1}">×</button></div>`).join('');
    $('#vdocs').querySelectorAll('button').forEach((b) => b.onclick = async () => {
      try { docs = (await api(`/vdocs/${b.dataset.id}/delete`, {})).vdocs; paint(); } catch (e) { toast(e.message); }
    });
    btn.disabled = !docs.length;
    btn.textContent = docs.length ? `Оплатить проверку ${rub(verifyPrice)} ₽` : 'Сначала приложи файл';
    $('#vdrop').hidden = docs.length >= 6;
    view.querySelectorAll('.vform .vsteps li').forEach((li, i) => { li.className = i === 0 ? (docs.length ? 'done' : 'now') : i === 1 && docs.length ? 'now' : ''; li.querySelector('i').textContent = i === 0 && docs.length ? '✓' : i + 1; });
  };
  paint();
  $('#verifyOpen').onclick = () => { $('#vform').hidden = false; $('#verifyOpen').hidden = true; $('#vform').scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  if (docs.length || d.verify_state === 'rejected') { $('#vform').hidden = false; $('#verifyOpen').hidden = true; }
  const upload = async (files) => {
    const drop = $('#vdrop'); drop.classList.add('busy'); $('.vbox-err').textContent = '';
    for (const f of [...files].slice(0, 6 - docs.length)) {
      try {
        const blob = f.type === 'application/pdf' ? f : await reencode(f);
        docs = (await api(`/debts/${d.id}/vdocs`, { file: await readUrl(blob) })).vdocs; paint();
      } catch (err) { $('.vbox-err').textContent = `${f.name}: ${err.message}`; }
    }
    drop.classList.remove('busy');
  };
  $('#vdocIn').onchange = (e) => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length) upload(fs); };
  const drop = $('#vdrop');
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files.length) upload(e.dataTransfer.files); };
  btn.onclick = async () => {
    btn.disabled = true; btn.textContent = 'Переходим к оплате…'; $('.vbox-err').textContent = '';
    try { location.href = (await api(`/debts/${d.id}/verify`, { comment: $('#vcomment').value })).url; }
    catch (e) { $('.vbox-err').textContent = e.message; paint(); }
  };
}

/* ---------- Выложить долг: оплата публикации ---------- */
function publishChoice() {
  history.replaceState(null, '', '/#/new');
  document.title = 'Выложить долг · в ноль.';
  document.body.classList.remove('on-debt');
  const I = {
    bot: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="8" width="14" height="11" rx="3" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M12 4.5V8M9.5 13h.01M14.5 13h.01M9.5 16.2h5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M4 4l16 16" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    eye: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" fill="none" stroke="currentColor" stroke-width="1.7"/><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>',
    hands: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7.5-4.4-7.5-10A4.3 4.3 0 0 1 12 7.4 4.3 4.3 0 0 1 19.5 10c0 5.6-7.5 10-7.5 10z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>',
  };
  view.innerHTML = `<div class="narrow paywall">
    <div class="pw-card">
      <div class="pw-glow" aria-hidden="true"></div>
      <span class="pw-kicker">Публикация долга</span>
      <h1 class="pw-h display">Выложи свой долг<br>за&nbsp;<em>${rub(publishPrice)}&nbsp;₽</em></h1>
      <p class="pw-sub">Один раз — и твоя история в ленте, пока долг не закроется в ноль.</p>
      <ul class="pw-list">
        <li><i>✓</i>Страница долга с историей, подтверждениями и картой для переводов</li>
        <li><i>✓</i>Место в ленте и в списке всех долгов</li>
        <li><i>✓</i>Переводы приходят напрямую тебе — сайт не берёт процент</li>
        <li><i>✓</i>Уведомления о каждой помощи и история с чеками</li>
      </ul>
      <button class="pw-btn" id="pcPay" type="button"><span>Оплатить ${rub(publishPrice)} ₽</span><span class="pw-arrow">→</span></button>
      <p class="pw-secure">${VI.lock}<span>Оплата картой на защищённой странице Т-Банка. Сайт данные карты не видит. Чек придёт на почту.</span></p>
      <p class="vbox-err pc-err" role="alert"></p>
    </div>
    <div class="pw-why">
      <h2>Почему публикация платная</h2>
      <p class="pw-why-lead">Это защита от спама. Когда выложить долг ничего не стоит, ленту за день заваливают выдуманными историями — и настоящим людям перестают верить.</p>
      <div class="pw-reasons">
        <div><span>${I.bot}</span><b>Нет фейкам</b><p>Мошеннику невыгодно платить за десятки выдуманных историй</p></div>
        <div><span>${I.eye}</span><b>Чистая лента</b><p>Меньше мусора — каждый долг видно, и модератор успевает проверять</p></div>
        <div><span>${I.hands}</span><b>Больше доверия</b><p>Людям спокойнее помогать, когда в ленте только настоящие истории</p></div>
      </div>
      <p class="pw-fine">${rub(publishPrice)} ₽ — плата сайту за размещение, она идёт на модерацию и сервер и не засчитывается в сумму долга. Не выложил долг после оплаты — вернём по письму в поддержку. <a href="/offer" target="_blank">Условия</a></p>
    </div>
  </div>`;
  $('#pcPay').onclick = async () => {
    const b = $('#pcPay'); b.disabled = true; b.querySelector('span').textContent = 'Переходим к оплате…'; $('.pc-err').textContent = '';
    try { location.href = (await api('/publish/pay', {})).url; }
    catch (e) { $('.pc-err').textContent = e.message; b.disabled = false; b.querySelector('span').textContent = `Оплатить ${rub(publishPrice)} ₽`; }
  };
}

// Возврат со страницы оплаты банка
{
  const q = new URLSearchParams(location.search).get('pay');
  if (q) {
    history.replaceState(null, '', location.pathname + location.hash);
    if (q === 'post') {
      // банк присылает подтверждение за секунды — ждём, пока появится право выложить долг
      (async () => {
        for (let i = 0; i < 10; i++) {
          await new Promise((r) => setTimeout(r, i ? 2000 : 900));
          try { await loadMe(); } catch {}
          if (me?.canPost) { toast('Оплата прошла — выкладывай долг'); location.hash = '#/new'; return; }
        }
        toast('Оплата обрабатывается — обнови страницу через минуту');
      })();
    } else if (q === 'threads') {
      // ждём вебхук банка и перерисовываем долг с бейджем
      (async () => {
        const id = Number((location.pathname.match(/^\/d\/(\d+)/) || [])[1]);
        for (let i = 0; i < 10 && id; i++) {
          await new Promise((r) => setTimeout(r, i ? 2000 : 900));
          try { const r = await api('/debts/' + id); if (r.debt.threads != null) { toast('Оплата прошла — бейдж Threads уже на странице'); return renderDebt(r.debt); } } catch {}
        }
        toast('Оплата обрабатывается — бейдж появится через минуту');
      })();
    } else if (q === 'tip') {
      setTimeout(() => toast('Спасибо, что поддержал сайт 💛'), 700);
    } else setTimeout(() => toast(q === 'ok' ? 'Оплата прошла — долг отправлен на проверку' : 'Оплата не прошла — деньги не списаны'), 700);
  }
}
})();
