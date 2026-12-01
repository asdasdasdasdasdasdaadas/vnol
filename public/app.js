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

// Предупреждение для тех, кого уговаривают «вставить код в консоль»
console.log('%cСтоп!', 'color:#1fa35b;font:600 48px sans-serif');
console.log('%cЕсли кто-то попросил вставить сюда код — это мошенники. Так могут украсть доступ к твоему аккаунту.', 'font:16px sans-serif');

async function api(path, body) {
  const r = await fetch('/api' + path, body
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' }
    : { credentials: 'same-origin' });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || 'Ошибка'), { status: r.status });
  return data;
}
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 3200);
}

let me = null, fee = 100, minPay = 10, current = null, helpMode = false;

async function loadMe() {
  const r = await api('/me');
  me = r.user; fee = r.fee || fee; minPay = r.minPay || minPay;
  const nav = $('#nav');
  nav.innerHTML = me
    ? `<a href="#/me">${esc(me.name)}</a><button id="out">Выйти</button><a class="cta" href="#/new">Выложить долг</a>`
    : `<button id="loginBtn">Войти</button><a class="cta" href="#/new">Выложить долг</a>`;
  if (me) $('#out').onclick = async () => { await api('/logout', {}); await loadMe(); history.replaceState(null, '', '#/'); current = null; route(); };
  else $('#loginBtn').onclick = () => openAuth({ mode: 'login' });
}
async function loadStats() {
  try {
    const s = await api('/stats');
    $('#stats').textContent = `${rub(s.paid)} ₽ погашено · ${s.closed} ${plural(s.closed, 'долг', 'долга', 'долгов')} в ноль`;
  } catch {}
}

/* ---------- Окно входа / регистрации ---------- */
const dlg = $('#auth');
let authMode = 'login', authThen = null, authCancel = null;

function setAuthMode(mode) {
  authMode = mode;
  const reg = mode === 'register';
  $('#authTitle').textContent = reg ? 'Новый аккаунт' : 'С возвращением';
  $('#nameRow').hidden = !reg;
  $('#authForm').password.autocomplete = reg ? 'new-password' : 'current-password';
  $('#authSubmit').textContent = reg ? 'Создать аккаунт' : 'Войти';
  $('#authHint').textContent = reg ? 'Пароль — от 8 символов' : '';
  $('#authErr').textContent = '';
  dlg.querySelectorAll('.tabs button').forEach((b) => {
    b.classList.toggle('on', b.dataset.mode === mode);
    b.setAttribute('aria-selected', b.dataset.mode === mode);
  });
}
// openAuth({ mode, reason, then, cancel }) — then вызывается после успешного входа
function openAuth({ mode = 'login', reason = '', then = null, cancel = null } = {}) {
  authThen = then; authCancel = cancel;
  $('#authReason').textContent = reason;
  setAuthMode(mode);
  if (!dlg.open) dlg.showModal();
  setTimeout(() => (mode === 'register' ? $('#authForm').name : $('#authForm').email).focus(), 30);
}
function closeAuth(ok) {
  if (dlg.open) dlg.close();
  const fn = ok ? authThen : authCancel;
  authThen = authCancel = null;
  if (fn) fn();
}
dlg.querySelectorAll('.tabs button').forEach((b) => b.onclick = () => setAuthMode(b.dataset.mode));
$('#authClose').onclick = () => closeAuth(false);
dlg.addEventListener('cancel', (e) => { e.preventDefault(); closeAuth(false); });
dlg.addEventListener('click', (e) => { if (e.target === dlg) closeAuth(false); });
$('#authForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target, btn = $('#authSubmit');
  const data = { email: f.email.value.trim(), password: f.password.value };
  if (authMode === 'register') data.name = f.name.value.trim();
  if (authMode === 'register' && data.name.length < 2) return ($('#authErr').textContent = 'Как тебя зовут?');
  if (!data.email.includes('@')) return ($('#authErr').textContent = 'Проверь почту');
  if (data.password.length < (authMode === 'register' ? 8 : 1)) return ($('#authErr').textContent = authMode === 'register' ? 'Пароль — от 8 символов' : 'Введи пароль');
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

/* ---------- Экран долга ---------- */
function renderDebt(d) {
  current = d;
  if (!d) {
    view.innerHTML = `<div class="empty"><h1 class="page-h display">Все долги <em>в ноль.</em></h1>
      <p class="lead">Открытых долгов нет. Можно выложить свой.</p><a class="btn" href="#/new">Выложить долг</a></div>`;
    return;
  }
  const left = Math.max(0, d.amount - d.paid), pct = Math.min(100, d.paid / d.amount * 100);
  const closed = left <= 0;
  const own = me && me.id === d.user_id;
  history.replaceState(null, '', '#/d/' + d.id);
  view.innerHTML = `<div class="debt">
    ${helpMode ? `<div class="meta helpnote"><span class="ava">1</span><b>Помоги любому долгу от ${fee} ₽</b><span>— и выложишь свой</span></div>`
      : `<div class="meta"><span class="ava">${esc((d.author || '?')[0])}</span><b>${esc(d.author)}</b><span>долг №${d.id}</span></div>`}
    <div class="amount display">${closed ? '<span class="zero">0</span>' : rub(left)}<span class="cur"> ₽</span></div>
    <div class="of">${closed ? 'закрыт полностью' : `осталось из ${rub(d.amount)} ₽`}</div>
    <div class="bar"><i></i></div>
    <div class="barnote"><span>погашено ${Math.floor(pct)}%</span><span>${d.helpers ? `${d.helpers} ${plural(d.helpers, 'человек помог', 'человека помогли', 'человек помогли')}` : d.paid ? '' : 'будь первым, кто поможет'}</span></div>
    <h1 class="title display">${esc(d.title)}</h1>
    <p class="story">${esc(d.story)}</p>
    ${closed ? '' : own ? '<p class="mine">Это твой долг. Поделись ссылкой — так закроется быстрее.</p>' : `
    <div class="pay">
      ${[100, 500, 1000].filter((v) => v <= left).map((v) => `<button class="chip" data-v="${v}">${rub(v)} ₽</button>`).join('')}
      <input class="input-sum" id="sum" inputmode="numeric" maxlength="9" placeholder="своя сумма" aria-label="Своя сумма">
      <button class="btn" id="payBtn">Погасить</button>
    </div>`}
    <div class="flip">
      <button id="rndBtn">Случайный ↻</button>
      <button id="nextBtn" class="primary">Следующий долг →</button>
    </div>
    <span class="hint"><kbd>→</kbd> следующий &nbsp; <kbd>R</kbd> случайный</span>
  </div>`;
  const bar = view.querySelector('.bar i');
  bar.style.width = '0';
  requestAnimationFrame(() => requestAnimationFrame(() => { bar.style.width = pct + '%'; }));

  view.querySelector('.story').onclick = (e) => e.currentTarget.classList.toggle('open');
  $('#nextBtn').onclick = nextDebt;
  $('#rndBtn').onclick = randomDebt;
  const sum = $('#sum');
  if (!sum) return;
  view.querySelectorAll('.chip').forEach((c) => c.onclick = () => {
    view.querySelectorAll('.chip').forEach((x) => x.classList.remove('on'));
    c.classList.add('on'); sum.value = c.dataset.v;
  });
  sum.oninput = () => { sum.value = sum.value.replace(/\D/g, '').slice(0, 9); view.querySelectorAll('.chip').forEach((x) => x.classList.toggle('on', x.dataset.v === sum.value)); };
  sum.onkeydown = (e) => { if (e.key === 'Enter') pay(); };
  $('#payBtn').onclick = pay;
}

// Помочь можно и без входа
async function pay() {
  const amount = Number($('#sum').value);
  if (!amount) return toast('Выбери сумму');
  if (amount < minPay) return toast(`Минимум ${minPay} ₽`);
  const btn = $('#payBtn'); btn.disabled = true;
  try {
    const r = await api(`/debts/${current.id}/pay`, { amount });
    if (r.paymentUrl) { // настоящая оплата через Anore
      store.set('helpFlow', helpMode ? '1' : '');
      location.href = r.paymentUrl; return;
    }
    afterPaid({ debt: r.debt, amount: r.paid, earnedPost: r.earnedPost, guest: r.guest });
  } catch (e) { toast(e.message); btn.disabled = false; }
}

async function afterPaid({ debt, amount, earnedPost, guest, help = helpMode }) {
  const hadRight = me && me.canPost;
  if (earnedPost && me) await loadMe();
  loadStats();
  if (help && earnedPost && me) { helpMode = false; toast('Спасибо! Теперь выложи свой долг'); location.hash = '#/new'; return; }
  helpMode = false;
  renderDebt(debt);
  const thanks = debt.paid >= debt.amount ? 'Долг в ноль. Ты закрыл его 🎉' : `+${rub(amount)} ₽. Спасибо!`;
  if (guest && earnedPost) toast(`${thanks} Хочешь выложить свой долг — зарегистрируйся, помощь засчитается`);
  else toast(earnedPost && !hadRight ? `${thanks} Теперь можешь выложить свой долг` : thanks);
}

async function nextDebt() { renderDebt((await api('/debts/next?after=' + (current?.id || 0))).debt); }
async function randomDebt() { renderDebt((await api('/debts/random?exclude=' + (current?.id || 0))).debt); }

document.addEventListener('keydown', (e) => {
  if (dlg.open || !/^#\/(d\/\d+)?$/.test(location.hash || '#/') || e.target.closest('input,textarea')) return;
  if (e.key === 'ArrowRight') nextDebt();
  if (['r', 'R', 'к', 'К'].includes(e.key)) randomDebt();
});

/* ---------- Выложить долг: помощь → форма ---------- */
async function newView() {
  if (!me) {
    if (!current) await randomDebt();
    return openAuth({
      mode: 'register',
      reason: 'Чтобы выложить долг, нужен аккаунт — это 20 секунд.',
      then: () => newView(),
      cancel: () => { if (location.hash === '#/new') history.replaceState(null, '', current ? '#/d/' + current.id : '#/'); },
    });
  }
  if (!me.canPost) { helpMode = true; current = null; return randomDebt(); }
  history.replaceState(null, '', '#/new');
  view.innerHTML = `<div class="narrow">
    <div class="steps"><span class="done">1 · Помог ✓</span><span class="on">2 · Долг</span></div>
    <h1 class="page-h display">Твой долг<em>.</em></h1>
    <form id="f">
      <label>Сколько, ₽<input class="field big" name="amount" inputmode="numeric" maxlength="12" placeholder="25 000" required></label>
      <label>Что за долг<input class="field" name="title" maxlength="80" placeholder="Например: кредитка после переезда" required></label>
      <label>История<textarea class="field" name="story" maxlength="1000" placeholder="Коротко и честно: откуда долг и зачем нужна помощь" required></textarea></label>
      <div class="err" id="err"></div>
      <button class="btn">Выложить</button>
    </form></div>`;
  const amt = $('[name=amount]');
  amt.oninput = () => { const v = amt.value.replace(/\D/g, '').slice(0, 8); amt.value = v ? rub(Number(v)) : ''; };
  $('#f').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    const data = { title: f.title.value, story: f.story.value, amount: Number(f.amount.value.replace(/\D/g, '')) };
    try {
      const r = await api('/debts', data);
      await loadMe(); loadStats(); toast('Долг опубликован');
      location.hash = '#/d/' + r.id;
    } catch (err) { $('#err').textContent = err.message; }
  };
}

/* ---------- Кабинет ---------- */
async function meView() {
  if (!me) { await randomDebt(); return openAuth({ mode: 'login', then: () => { location.hash = '#/me'; route(); } }); }
  const r = await api('/my');
  const total = r.debts.reduce((s, d) => s + Math.max(0, d.amount - d.paid), 0);
  view.innerHTML = `
    <h1 class="page-h display">${esc(me.name)}<em>.</em></h1>
    <div class="stats">
      <div class="stat"><b>${rub(r.given)} ₽</b><span>ты погасил другим</span></div>
      <div class="stat"><b>${rub(total)} ₽</b><span>осталось по твоим долгам</span></div>
    </div>
    <div class="section-h">Мои долги</div>
    <div class="list">${r.debts.length ? r.debts.map((d) => `
      <a class="row" href="#/d/${d.id}">
        <h3>${esc(d.title)}</h3>
        <div class="sum">${d.paid >= d.amount ? '<span class="zero">в ноль.</span>' : rub(d.amount - d.paid) + ' ₽'}</div>
        <div class="bar"><i data-w="${Math.min(100, d.paid / d.amount * 100)}"></i></div>
      </a>`).join('') : '<p class="lead">Ты ещё не выкладывал долгов. <a href="#/new">Выложить</a></p>'}</div>`;
  view.querySelectorAll('.bar i[data-w]').forEach((i) => { i.style.width = Number(i.dataset.w) + '%'; });
}

/* ---------- Возврат с оплаты ---------- */
async function paidView(id) {
  view.innerHTML = `<div class="debt"><div class="amount mid display">Проверяем<span class="cur">…</span></div>
    <p class="of">ждём подтверждение оплаты, это пара секунд</p></div>`;
  for (let i = 0; i < 60; i++) {
    if (location.hash !== '#/paid/' + id) return;
    let r; try { r = await api('/invoices/' + id); } catch { break; }
    if (r.status === 'paid') {
      const help = store.get('helpFlow'); store.del('helpFlow');
      return afterPaid({ debt: r.debt, amount: r.amount, earnedPost: r.earnedPost, guest: r.guest, help: !!help });
    }
    if (r.status === 'expired' || r.status === 'failed') {
      view.innerHTML = `<div class="debt"><h1 class="page-h display">Оплата не прошла<em>.</em></h1>
        <p class="lead center">Деньги не списаны. Можно попробовать ещё раз.</p>
        <a class="btn" href="#/d/${Number(r.debt.id)}">Вернуться к долгу</a></div>`;
      return;
    }
    await new Promise((res) => setTimeout(res, 3000));
  }
  view.innerHTML = `<div class="debt"><h1 class="page-h display">Ещё обрабатывается<em>.</em></h1>
    <p class="lead center">Как только платёж подтвердится, он появится на долге.</p>
    <a class="btn" href="#/">На главную</a></div>`;
}

/* ---------- Роутер ---------- */
async function route() {
  const h = location.hash || '#/';
  helpMode = false;
  document.body.classList.toggle('on-debt', /^#\/(d\/\d+)?$/.test(h) || h === '#/new');
  window.scrollTo(0, 0);
  let m;
  if (h === '#/login' || h === '#/register') {
    history.replaceState(null, '', '#/');
    await randomDebt();
    if (!me) openAuth({ mode: h.slice(2) });
    return;
  }
  if (h === '#/new') return newView();
  if (h === '#/me') return meView();
  if ((m = h.match(/^#\/paid\/(\d{1,12})$/))) return paidView(m[1]);
  if ((m = h.match(/^#\/d\/(\d{1,12})$/))) {
    if (current && current.id === Number(m[1]) && view.querySelector('.amount')) return;
    try { return renderDebt((await api('/debts/' + m[1])).debt); } catch { return nextDebt(); }
  }
  current = null; return randomDebt();
}
window.addEventListener('hashchange', route);
{ const pm = location.pathname.match(/^\/paid\/(\d{1,12})$/); if (pm) history.replaceState(null, '', '/#/paid/' + pm[1]); }
loadMe().then(route); loadStats();
})();
