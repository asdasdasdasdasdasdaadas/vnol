// «в ноль.» — платформа, где люди выкладывают долги, а другие гасят их частями.
// Без зависимостей: Node 22.5+ (node:http, node:sqlite, node:crypto).
// Запуск: node server.js  →  http://localhost:3000
// Оплата — Anore (https://anore.cc/docs). Настройки в .env (см. .env.example).
// Без ANORE_API_KEY сайт работает в демо-режиме: платёж засчитывается сразу.
//
// Принцип безопасности: браузеру не доверяем ничего. Всё, что можно поменять через
// консоль (суммы, id, права, статусы), сервер проверяет и считает сам.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

try { process.loadEnvFile(path.join(__dirname, '.env')); } catch {}

// ---------- Настройки ----------
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';          // на сервере за Caddy — 127.0.0.1
const PUBLIC_URL = (process.env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const IS_HTTPS = PUBLIC_URL.startsWith('https://');
const TRUST_PROXY = process.env.TRUST_PROXY === '1'; // включить, если сайт стоит за nginx / Cloudflare
const ANORE = {
  key: process.env.ANORE_API_KEY || '',          // an_test_… или an_live_…
  secret: process.env.ANORE_SECRET || '',        // SECRET_KEY кассы — проверка подписи вебхуков
  shopId: process.env.ANORE_SHOP_ID ? Number(process.env.ANORE_SHOP_ID) : undefined,
  base: process.env.ANORE_BASE || 'https://api.anore.cc/v1',
};
const POST_FEE = 100;          // минимальная помощь чужому долгу, которая даёт право выложить свой, ₽
const MIN_PAY = 10;            // минимальный платёж, ₽
const MAX_DEBT = 10_000_000;   // максимальная сумма долга, ₽
const MAX_OPEN_DEBTS = 3;      // сколько открытых долгов может быть у одного человека
const SESSION_TTL = 30 * 864e5;
const PUBLIC_DIR = path.join(__dirname, 'public');

// ---------- База ----------
const db = new DatabaseSync(process.env.DB_FILE || path.join(__dirname, 'data.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    pass TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (           -- храним только хэш токена
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS debts (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    title TEXT NOT NULL,
    story TEXT NOT NULL,
    amount INTEGER NOT NULL,
    paid INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS invoices (           -- счета на помощь долгу
    id INTEGER PRIMARY KEY,
    user_id INTEGER REFERENCES users(id),         -- NULL = гость
    guest_id TEXT,                                -- метка гостя из cookie
    debt_id INTEGER NOT NULL REFERENCES debts(id),
    amount INTEGER NOT NULL,
    earn_post INTEGER NOT NULL DEFAULT 0,         -- даст ли право выложить свой долг
    status TEXT NOT NULL DEFAULT 'new',           -- new · paid · expired · failed
    provider_id TEXT,
    checked_at INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    paid_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS invoices_guest ON invoices(guest_id);
  CREATE TABLE IF NOT EXISTS payments (           -- зачисленная помощь
    id INTEGER PRIMARY KEY,
    invoice_id INTEGER UNIQUE REFERENCES invoices(id),
    debt_id INTEGER NOT NULL REFERENCES debts(id),
    user_id INTEGER REFERENCES users(id),
    guest_id TEXT,
    amount INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS fees (               -- права на публикацию: 1 помощь = 1 публикация
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    invoice_id INTEGER UNIQUE REFERENCES invoices(id),
    used_by_debt INTEGER,                         -- NULL = ещё не использовано
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS webhook_deliveries (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL);
`);

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// ---------- Ограничение частоты запросов ----------
const buckets = new Map();
function limited(key, max, windowMs) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.reset < now) { b = { n: 0, reset: now + windowMs }; buckets.set(key, b); }
  return ++b.n > max;
}
setInterval(() => { const now = Date.now(); for (const [k, b] of buckets) if (b.reset < now) buckets.delete(k); }, 6e5).unref();

function clientIp(req) {
  if (TRUST_PROXY) {
    const xf = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (xf) return xf;
  }
  return req.socket.remoteAddress || 'unknown';
}

// ---------- Anore ----------
async function anore(method, apiPath, body) {
  const r = await fetch(ANORE.base + apiPath, {
    method,
    headers: { Authorization: `Bearer ${ANORE.key}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data.success === false) throw new Error(`Anore ${r.status}: ${JSON.stringify(data).slice(0, 200)}`);
  return data;
}
function verifyAnoreSignature(raw, signature) {
  if (!ANORE.secret || !signature) return false;
  const expected = Buffer.from(crypto.createHmac('sha256', ANORE.secret).update(raw).digest('hex'));
  const got = Buffer.from(String(signature).trim().toLowerCase());
  return expected.length === got.length && crypto.timingSafeEqual(expected, got);
}

// Зачисляет оплаченный счёт ровно один раз: деньги на долг + право на публикацию
function settleInvoice(invId) {
  tx(() => {
    const changed = db.prepare("UPDATE invoices SET status = 'paid', paid_at = ? WHERE id = ? AND status != 'paid'").run(Date.now(), invId).changes;
    if (!changed) return;
    const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invId);
    db.prepare('INSERT INTO payments (invoice_id, debt_id, user_id, guest_id, amount, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(inv.id, inv.debt_id, inv.user_id, inv.guest_id, inv.amount, Date.now());
    db.prepare('UPDATE debts SET paid = paid + ? WHERE id = ?').run(inv.amount, inv.debt_id);
    if (inv.earn_post && inv.user_id) {
      db.prepare('INSERT OR IGNORE INTO fees (user_id, invoice_id, created_at) VALUES (?, ?, ?)').run(inv.user_id, inv.id, Date.now());
    }
  });
}

// Спрашиваем у Anore статус счёта (не чаще раза в 3 секунды на счёт — так требует Anore)
async function checkInvoice(inv) {
  if (!ANORE.key || !inv.provider_id || inv.status !== 'new') return;
  db.prepare('UPDATE invoices SET checked_at = ? WHERE id = ?').run(Date.now(), inv.id);
  try {
    const p = await anore('GET', `/payments/${encodeURIComponent(inv.provider_id)}`);
    if (p.status === 'paid' && Number(p.rubAmount ?? p.amount) >= inv.amount) settleInvoice(inv.id);
    else if (p.status === 'expired' || p.status === 'canceled') db.prepare("UPDATE invoices SET status = 'expired' WHERE id = ? AND status = 'new'").run(inv.id);
  } catch (e) { console.error(`check inv_${inv.id}:`, e.message); }
}

// Фоновая сверка: раз в минуту проверяем неоплаченные счета.
// Благодаря ей оплата засчитается, даже если вебхук не настроен и человек закрыл вкладку.
let reconciling = false;
async function reconcile() {
  if (!ANORE.key || reconciling) return;
  reconciling = true;
  try {
    const now = Date.now();
    // счёт в Anore живёт 4 часа; через 6 часов без оплаты считаем его истёкшим
    db.prepare("UPDATE invoices SET status = 'expired' WHERE status = 'new' AND created_at < ?").run(now - 6 * 36e5);
    const due = db.prepare(`SELECT * FROM invoices WHERE status = 'new' AND provider_id IS NOT NULL AND checked_at < ?
      ORDER BY checked_at LIMIT 20`).all(now - 50e3);
    for (const inv of due) {
      await checkInvoice(inv);
      await new Promise((r) => setTimeout(r, 1000));
    }
  } finally { reconciling = false; }
}
setInterval(() => { reconcile().catch((e) => console.error('reconcile:', e)); }, Number(process.env.RECONCILE_MS) || 60e3).unref();

// Гость помог, потом вошёл или зарегистрировался — привязываем его помощь к аккаунту
function claimGuest(userId, guestId) {
  if (!guestId) return;
  tx(() => {
    db.prepare('UPDATE invoices SET user_id = ? WHERE guest_id = ? AND user_id IS NULL').run(userId, guestId);
    db.prepare('UPDATE payments SET user_id = ? WHERE guest_id = ? AND user_id IS NULL').run(userId, guestId);
    db.prepare(`INSERT OR IGNORE INTO fees (user_id, invoice_id, created_at)
      SELECT ?, id, ? FROM invoices WHERE user_id = ? AND guest_id = ? AND status = 'paid' AND earn_post = 1`)
      .run(userId, Date.now(), userId, guestId);
  });
}

// ---------- Пароли, сессии, cookie ----------
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${crypto.scryptSync(pw, salt, 64).toString('hex')}`;
}
function checkPassword(pw, stored) {
  const [salt, hash] = stored.split(':');
  return crypto.timingSafeEqual(crypto.scryptSync(pw, salt, 64), Buffer.from(hash, 'hex'));
}
const DUMMY_HASH = hashPassword(crypto.randomUUID());
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function parseCookies(req) {
  const out = {};
  for (const p of String(req.headers.cookie || '').split(';')) {
    const i = p.indexOf('=');
    if (i > 0) { try { out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); } catch {} }
  }
  return out;
}
function cookie(name, value, maxAgeSec) {
  return `${name}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}${IS_HTTPS ? '; Secure' : ''}`;
}
function addCookie(res, c) {
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', prev ? [].concat(prev, c) : c);
}
function currentUser(req) {
  const token = parseCookies(req).sid;
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const row = db.prepare(`SELECT u.id, u.name, s.created_at FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ?`).get(sha256(token));
  if (!row || Date.now() - row.created_at > SESSION_TTL) return null;
  return { id: row.id, name: row.name };
}
function guestIdOf(req) {
  const g = parseCookies(req).gid;
  return g && /^[a-f0-9]{32}$/.test(g) ? g : null;
}
function startSession(req, res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at) VALUES (?, ?, ?)').run(sha256(token), userId, Date.now());
  db.prepare('DELETE FROM sessions WHERE created_at < ?').run(Date.now() - SESSION_TTL);
  addCookie(res, cookie('sid', token, SESSION_TTL / 1000));
  claimGuest(userId, guestIdOf(req));
}

// ---------- HTTP-хелперы ----------
const SECURITY_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'self'", "script-src 'self'", "style-src 'self' https://fonts.googleapis.com",
    'font-src https://fonts.gstatic.com', "img-src 'self' data:", "connect-src 'self'",
    "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'", "object-src 'none'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  ...(IS_HTTPS ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
};
function send(res, status, data, extra = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra });
  res.end(JSON.stringify(data));
}
const tooMany = (res) => send(res, 429, { error: 'Слишком часто. Подожди немного' }, { 'Retry-After': '60' });

const MAX_BODY = 16 * 1024;
function readRaw(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { req.pause(); reject(Object.assign(new Error('too large'), { status: 413 })); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
function parseJSON(buf) {
  try { const v = JSON.parse(buf.toString('utf8') || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }
  catch { return {}; }
}
// Защита от CSRF: POST принимаем только JSON и только со своего сайта
function sameOrigin(req) {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const origin = req.headers.origin;
  if (!origin) return true; // не браузер (curl и т.п.) — у него нет чужих cookie
  try {
    const host = new URL(origin).host;
    return host === req.headers.host || host === new URL(PUBLIC_URL).host;
  } catch { return false; }
}
// Чистим текст: убираем управляющие символы и «переворачивающие» юникод-символы, обрезаем длину
const cleanText = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‪-‮⁦-⁩]/g, '').trim().slice(0, max);
const toInt = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.floor(n) : NaN; };

const DEBT_SELECT = `
  SELECT d.id, d.title, d.story, d.amount, MIN(d.paid, d.amount) AS paid, d.created_at, d.user_id,
         u.name AS author,
         (SELECT COUNT(DISTINCT COALESCE('u' || p.user_id, 'g' || p.guest_id)) FROM payments p WHERE p.debt_id = d.id) AS helpers
  FROM debts d JOIN users u ON u.id = d.user_id`;
const OPEN = 'd.paid < d.amount';
const unusedFee = (userId) => db.prepare('SELECT id FROM fees WHERE user_id = ? AND used_by_debt IS NULL LIMIT 1').get(userId);
// Если помогать некому (все чужие долги закрыты) — публикация бесплатна
const nobodyToHelp = (userId) => !db.prepare('SELECT 1 FROM debts WHERE paid < amount AND user_id != ? LIMIT 1').get(userId);
const publicDebt = (id) => db.prepare(`${DEBT_SELECT} WHERE d.id = ?`).get(id);

// ---------- API ----------
async function api(req, res, url) {
  const ip = clientIp(req);
  const route = `${req.method} ${url.pathname}`;

  if (limited(`ip:${ip}`, 240, 60e3)) return tooMany(res);
  if (req.method !== 'GET' && req.method !== 'POST') return send(res, 405, { error: 'Метод не поддерживается' });

  let raw = Buffer.alloc(0);
  if (req.method === 'POST') {
    try { raw = await readRaw(req); } catch (e) { return send(res, e.status || 400, { error: 'Слишком большой запрос' }, { Connection: 'close' }); }
  }

  // Вебхук Anore (необязателен — есть фоновая сверка, но с ним оплата засчитывается мгновенно)
  if (route === 'POST /api/anore/webhook') {
    if (!verifyAnoreSignature(raw, req.headers['anore-signature'])) return send(res, 401, { error: 'bad signature' });
    const body = parseJSON(raw);
    const delivery = cleanText(req.headers['anore-delivery-id'], 200);
    if (delivery && db.prepare('SELECT 1 FROM webhook_deliveries WHERE id = ?').get(delivery)) return send(res, 200, { ok: true });
    const m = /^inv_(\d+)$/.exec(String(body.orderId || ''));
    const inv = m && db.prepare('SELECT * FROM invoices WHERE id = ?').get(Number(m[1]));
    if (inv && inv.provider_id && inv.provider_id === String(body.id)) {
      if (body.event === 'payment.succeeded' && Number(body.rubAmount ?? body.amount) >= inv.amount) settleInvoice(inv.id);
      if (body.event === 'payment.expired' || body.event === 'payment.canceled') db.prepare("UPDATE invoices SET status = 'expired' WHERE id = ? AND status = 'new'").run(inv.id);
    }
    if (delivery) db.prepare('INSERT OR IGNORE INTO webhook_deliveries (id, created_at) VALUES (?, ?)').run(delivery, Date.now());
    return send(res, 200, { ok: true });
  }

  if (req.method === 'POST') {
    if (!String(req.headers['content-type'] || '').startsWith('application/json')) return send(res, 415, { error: 'Нужен JSON' });
    if (!sameOrigin(req)) return send(res, 403, { error: 'Запрос с чужого сайта' });
  }
  const body = parseJSON(raw);
  const user = currentUser(req);
  const needAuth = () => send(res, 401, { error: 'Нужно войти' });

  if (route === 'POST /api/register') {
    if (limited(`reg:${ip}`, 5, 36e5)) return tooMany(res);
    const name = cleanText(body.name, 40);
    const email = cleanText(body.email, 254).toLowerCase();
    const pw = typeof body.password === 'string' ? body.password : '';
    if (name.length < 2) return send(res, 400, { error: 'Как тебя зовут?' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return send(res, 400, { error: 'Проверь почту' });
    if (pw.length < 8 || pw.length > 128) return send(res, 400, { error: 'Пароль — от 8 символов' });
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) return send(res, 409, { error: 'Такая почта уже есть — войди' });
    const r = db.prepare('INSERT INTO users (name, email, pass, created_at) VALUES (?, ?, ?, ?)').run(name, email, hashPassword(pw), Date.now());
    startSession(req, res, Number(r.lastInsertRowid));
    return send(res, 200, { ok: true });
  }

  if (route === 'POST /api/login') {
    const email = cleanText(body.email, 254).toLowerCase();
    if (limited(`login:${ip}`, 20, 9e5) || limited(`login:${email}`, 8, 9e5)) return tooMany(res);
    const pw = typeof body.password === 'string' ? body.password.slice(0, 128) : '';
    const u = db.prepare('SELECT id, pass FROM users WHERE email = ?').get(email);
    const ok = checkPassword(pw, u ? u.pass : DUMMY_HASH); // одинаковое время ответа, есть такая почта или нет
    if (!u || !ok) return send(res, 401, { error: 'Неверная почта или пароль' });
    startSession(req, res, u.id);
    return send(res, 200, { ok: true });
  }

  if (route === 'POST /api/logout') {
    const token = parseCookies(req).sid;
    if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
    addCookie(res, cookie('sid', '', 0));
    return send(res, 200, { ok: true });
  }

  if (route === 'GET /api/me') {
    const cfg = { fee: POST_FEE, minPay: MIN_PAY };
    if (!user) return send(res, 200, { user: null, ...cfg });
    return send(res, 200, { user: { id: user.id, name: user.name, canPost: !!unusedFee(user.id) || nobodyToHelp(user.id) }, ...cfg });
  }

  // Публикация долга
  if (route === 'POST /api/debts') {
    if (!user) return needAuth();
    if (limited(`post:${user.id}`, 5, 864e5)) return tooMany(res);
    const title = cleanText(body.title, 80);
    const story = cleanText(body.story, 1000);
    const amount = toInt(body.amount);
    if (title.length < 3) return send(res, 400, { error: 'Напиши, что за долг' });
    if (story.length < 10) return send(res, 400, { error: 'Расскажи историю чуть подробнее' });
    if (!(amount >= 100 && amount <= MAX_DEBT)) return send(res, 400, { error: 'Сумма от 100 ₽ до 10 млн ₽' });
    if (db.prepare('SELECT COUNT(*) AS c FROM debts WHERE user_id = ? AND paid < amount').get(user.id).c >= MAX_OPEN_DEBTS) {
      return send(res, 400, { error: `Можно держать не больше ${MAX_OPEN_DEBTS} открытых долгов` });
    }
    const id = tx(() => {
      const fee = unusedFee(user.id);
      if (!fee && !nobodyToHelp(user.id)) return null;
      const r = db.prepare('INSERT INTO debts (user_id, title, story, amount, created_at) VALUES (?, ?, ?, ?, ?)').run(user.id, title, story, amount, Date.now());
      if (fee) db.prepare('UPDATE fees SET used_by_debt = ? WHERE id = ? AND used_by_debt IS NULL').run(r.lastInsertRowid, fee.id);
      return Number(r.lastInsertRowid);
    });
    if (!id) return send(res, 402, { error: `Сначала помоги чужому долгу от ${POST_FEE} ₽` });
    return send(res, 200, { id });
  }

  // Следующий открытый долг после id (по кругу); свои долги в ленте не показываем
  if (route === 'GET /api/debts/next') {
    const after = toInt(url.searchParams.get('after')) || 0;
    const uid = user ? user.id : 0;
    const d = db.prepare(`${DEBT_SELECT} WHERE ${OPEN} AND d.user_id != ? AND d.id > ? ORDER BY d.id LIMIT 1`).get(uid, after)
      || db.prepare(`${DEBT_SELECT} WHERE ${OPEN} AND d.user_id != ? ORDER BY d.id LIMIT 1`).get(uid);
    return send(res, 200, { debt: d || null });
  }

  if (route === 'GET /api/debts/random') {
    const exclude = toInt(url.searchParams.get('exclude')) || 0;
    const uid = user ? user.id : 0;
    const d = db.prepare(`${DEBT_SELECT} WHERE ${OPEN} AND d.user_id != ? AND d.id != ? ORDER BY RANDOM() LIMIT 1`).get(uid, exclude)
      || db.prepare(`${DEBT_SELECT} WHERE ${OPEN} AND d.user_id != ? ORDER BY RANDOM() LIMIT 1`).get(uid);
    return send(res, 200, { debt: d || null });
  }

  if (route === 'GET /api/stats') {
    const s = db.prepare(`SELECT COALESCE(SUM(MIN(paid, amount)),0) AS paid,
      COALESCE(SUM(CASE WHEN paid >= amount THEN 1 ELSE 0 END),0) AS closed FROM debts`).get();
    return send(res, 200, s);
  }

  if (route === 'GET /api/my') {
    if (!user) return needAuth();
    const debts = db.prepare(`${DEBT_SELECT} WHERE d.user_id = ? ORDER BY d.id DESC`).all(user.id);
    const given = db.prepare('SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE user_id = ?').get(user.id).s;
    return send(res, 200, { debts, given });
  }

  let m;
  if (req.method === 'GET' && (m = url.pathname.match(/^\/api\/debts\/(\d{1,12})$/))) {
    const d = publicDebt(Number(m[1]));
    return d ? send(res, 200, { debt: d }) : send(res, 404, { error: 'Нет такого долга' });
  }

  // Помочь долгу — можно и без аккаунта
  if (req.method === 'POST' && (m = url.pathname.match(/^\/api\/debts\/(\d{1,12})\/pay$/))) {
    if (limited(`pay:${ip}`, 10, 60e3) || (user && limited(`pay:u${user.id}`, 10, 60e3))) return tooMany(res);
    let guestId = null;
    if (!user) {
      guestId = guestIdOf(req);
      if (!guestId) { guestId = crypto.randomBytes(16).toString('hex'); addCookie(res, cookie('gid', guestId, 365 * 86400)); }
    }
    const since = Date.now() - 4 * 36e5;
    const pending = user
      ? db.prepare("SELECT COUNT(*) AS c FROM invoices WHERE user_id = ? AND status = 'new' AND created_at > ?").get(user.id, since).c
      : db.prepare("SELECT COUNT(*) AS c FROM invoices WHERE guest_id = ? AND status = 'new' AND created_at > ?").get(guestId, since).c;
    if (pending >= 5) return send(res, 429, { error: 'Уже есть 5 неоплаченных счетов — оплати их или подожди' });

    const d = db.prepare('SELECT * FROM debts WHERE id = ?').get(Number(m[1]));
    if (!d) return send(res, 404, { error: 'Нет такого долга' });
    if (user && d.user_id === user.id) return send(res, 400, { error: 'Свой долг гасить нельзя' });
    const left = d.amount - d.paid;
    if (left <= 0) return send(res, 400, { error: 'Этот долг уже в ноль' });
    const asked = toInt(body.amount);
    if (!(asked >= MIN_PAY)) return send(res, 400, { error: `Минимум ${MIN_PAY} ₽` });
    const amount = Math.min(asked, left);
    // Помощь от POST_FEE ₽ (или закрытие долга целиком) даёт право выложить свой долг один раз
    const earnPost = amount >= POST_FEE || amount === left ? 1 : 0;
    const invId = Number(db.prepare('INSERT INTO invoices (user_id, guest_id, debt_id, amount, earn_post, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(user ? user.id : null, guestId, d.id, amount, earnPost, Date.now()).lastInsertRowid);

    if (!ANORE.key) { // демо-режим
      settleInvoice(invId);
      return send(res, 200, { debt: publicDebt(d.id), paid: amount, earnedPost: !!earnPost, guest: !user });
    }
    try {
      const p = await anore('POST', '/payments', {
        amount,
        currency: 'RUB',
        description: `Помощь долгу №${d.id} · в ноль.`,
        orderId: `inv_${invId}`,
        ...(ANORE.shopId ? { shopId: ANORE.shopId } : {}),
        successurl: `${PUBLIC_URL}/paid/${invId}`,
        failurl: `${PUBLIC_URL}/paid/${invId}`,
        getbackurl: `${PUBLIC_URL}/`,
        // callbackUrl не передаём: Anore разрешает задавать адрес вебхука только в кабинете
        // (кабинет → Вебхуки → https://<домен>/api/anore/webhook)
      });
      if (typeof p.paymentUrl !== 'string' || !/^https?:\/\//.test(p.paymentUrl)) throw new Error('bad paymentUrl');
      db.prepare('UPDATE invoices SET provider_id = ? WHERE id = ?').run(String(p.id), invId);
      return send(res, 200, { paymentUrl: p.paymentUrl, invoice: invId });
    } catch (e) {
      console.error(e);
      db.prepare("UPDATE invoices SET status = 'failed' WHERE id = ?").run(invId);
      return send(res, 502, { error: 'Платёжка сейчас недоступна, попробуй позже' });
    }
  }

  // Статус счёта — только своего (по аккаунту или по метке гостя)
  if (req.method === 'GET' && (m = url.pathname.match(/^\/api\/invoices\/(\d{1,12})$/))) {
    let inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(Number(m[1]));
    const gid = guestIdOf(req);
    const mine = inv && ((user && inv.user_id === user.id) || (gid && inv.guest_id === gid));
    if (!mine) return send(res, 404, { error: 'Нет такого платежа' });
    if (inv.status === 'new' && Date.now() - inv.checked_at >= 3000) {
      await checkInvoice(inv);
      inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(inv.id);
    }
    return send(res, 200, { status: inv.status, amount: inv.amount, earnedPost: !!inv.earn_post, guest: !inv.user_id, debt: publicDebt(inv.debt_id) });
  }

  send(res, 404, { error: 'Не найдено' });
}

// ---------- Статика ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png' };
function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch { res.writeHead(400); return res.end(); }
  let file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep) && file !== PUBLIC_DIR) { res.writeHead(403); return res.end(); }
  if (path.basename(file).startsWith('.') || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(PUBLIC_DIR, 'index.html'); // SPA
  const ext = path.extname(file);
  res.writeHead(200, { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

// ---------- Демо-данные ----------
if (db.prepare('SELECT COUNT(*) AS c FROM debts').get().c === 0 && process.env.NO_DEMO !== '1') {
  const demo = [
    ['Аня', 'Кредитка после переезда', 'Переехала в другой город под новую работу, а работа отвалилась через месяц. Залог, первый месяц, билеты — всё на кредитке.', 48000, 12500],
    ['Тимур', 'Ремонт машины, на которой работаю', 'Таксую. Встал двигатель — без машины нет дохода. Взял в долг у брата, хочу отдать до Нового года.', 63000, 31000],
    ['Оля', 'Микрозайм, который вырос втрое', 'Брала 15 тысяч на лекарства маме. Сейчас уже 41. Да, глупо. Хочу закрыть и забыть.', 41000, 5200],
    ['Денис', 'Учёба в колледже', 'Последний год платного обучения. Работаю по вечерам, не хватает на последний семестр.', 27500, 19800],
    ['Маша', 'Ветеринарка для кота', 'Кот съел нитку. Операция, стационар, два дня реанимации. Кот жив, долг — тоже.', 35000, 8000],
  ];
  demo.forEach(([name, title, story, amount, paid], i) => {
    const u = db.prepare('INSERT INTO users (name, email, pass, created_at) VALUES (?, ?, ?, ?)').run(name, `demo${i}@vnol.local`, hashPassword(crypto.randomUUID()), Date.now());
    db.prepare('INSERT INTO debts (user_id, title, story, amount, paid, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(u.lastInsertRowid, title, story, amount, paid, Date.now() - (demo.length - i) * 864e5);
  });
}

const server = http.createServer((req, res) => {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  let url;
  try { url = new URL(req.url, 'http://x'); } catch { res.writeHead(400); return res.end(); }
  if (url.pathname.startsWith('/api/')) {
    api(req, res, url).catch((e) => { console.error(e); if (!res.headersSent) send(res, 500, { error: 'Что-то сломалось' }); });
  } else serveStatic(req, res, url);
});
server.headersTimeout = 15000;
server.requestTimeout = 20000;
server.listen(PORT, HOST, () => console.log(`в ноль. → http://localhost:${PORT} · оплата: ${ANORE.key ? (ANORE.key.startsWith('an_test_') ? 'Anore (тест)' : 'Anore') : 'демо-режим'}`));
