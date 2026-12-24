// «в ноль.» — платформа, где люди выкладывают долги, а другие гасят их частями.
// Без зависимостей: Node 22.5+ (node:http, node:sqlite, node:crypto).
// Запуск: node server.js  →  http://localhost:3000
// Помощь переводится напрямую автору. Платные услуги сайта проходят через Т-Банк.
//
// Принцип безопасности: браузеру не доверяем ничего. Всё, что можно поменять через
// консоль (суммы, id, права, статусы), сервер проверяет и считает сам.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { legalPage, operator, CONSENT_VERSION } = require('./legal');
const { createPush } = require('./push');
const { moderateReceipt, imageKind } = require('./receipt');
const { createTraffic, moscowPeriods, moscowDate, DAY_MS, MSK_OFFSET_MS } = require('./site-analytics');
const { renderDebt: renderOg, renderWidget } = require('./og');
const mail = require('./mail');

try { process.loadEnvFile(path.join(__dirname, '.env')); } catch {}

// ---------- Настройки ----------
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';          // на сервере за Caddy — 127.0.0.1
const PUBLIC_URL = (process.env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const IS_HTTPS = PUBLIC_URL.startsWith('https://');
// HTTP development copies are not indexable; canonical HTTPS production stays indexable.
const SEO_NOINDEX = !IS_HTTPS;
const TRUST_PROXY = process.env.TRUST_PROXY === '1'; // включить, если сайт стоит за nginx / Cloudflare
const TG = {                                    // уведомления в Telegram-канал (необязательно)
  token: process.env.TG_BOT_TOKEN || '',          // токен бота от @BotFather
  chat: (process.env.TG_CHAT_ID || '').trim(),    // ТОЛЬКО канал: @username или -100…
  api: process.env.TG_API || 'https://api.telegram.org',
};
const ENTRY_DEBT_ID = Number(process.env.ENTRY_DEBT_ID) || 1; // первая помощь (право выложить свой долг) — этому долгу
// Какой доле людей вместо долга №ENTRY_DEBT_ID показывать для первой помощи случайный долг (0.5 = половине)
const ENTRY_RANDOM_SHARE = Math.min(1, Math.max(0, Number(process.env.ENTRY_RANDOM_SHARE ?? 0.5)));
const POST_FEE = 100;          // минимальная помощь чужому долгу, которая даёт право выложить свой, ₽
const MIN_PAY = 10;            // минимальный платёж, ₽
// Помощь — переводом на карту автора + PDF-чек (проверяется автоматически)
const RECEIPT_MAX_DAYS = Number(process.env.RECEIPT_MAX_DAYS) || 3; // чеки старше — не принимаем
const MAX_RECEIPT = 3 * 1024 * 1024; // размер PDF
const RECEIPT_KEEP_DAYS = 90; // столько хранится файл чека: его видят автор долга (история помощи) и модератор
const MAX_DEBT = 10_000_000;   // максимальная сумма долга, ₽
const MAX_OPEN_DEBTS = 1;      // у одного аккаунта — один открытый долг
const REPORTS_TO_HIDE = Number(process.env.REPORTS_TO_HIDE) || 5; // столько разных жалоб — и долг скрыт до проверки
const ADMIN_EMAILS = new Set((process.env.ADMIN_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean));
const SESSION_TTL = 30 * 864e5;
const PUBLIC_DIR = path.join(__dirname, 'public');

// ---------- База ----------
const db = new DatabaseSync(process.env.DB_FILE || path.join(__dirname, 'data.db'));
db.function('ulower', { deterministic: true }, (v) => String(v ?? '').toLowerCase()); // lower() в SQLite не знает кириллицу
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
    earn_post INTEGER NOT NULL DEFAULT 0,         -- 0 не в счёт · 1 копится к праву выложить долг · 2 сразу даёт право (закрыл долг)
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
  CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);
  CREATE TABLE IF NOT EXISTS guest_links (gid TEXT NOT NULL, user_id INTEGER NOT NULL, PRIMARY KEY (gid, user_id)); -- браузер ↔ аккаунты, входившие с него
  CREATE TABLE IF NOT EXISTS consents (           -- журнал согласий (152-ФЗ): кто, на что, какую редакцию, откуда
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL,                     -- без REFERENCES: журнал остаётся и после удаления аккаунта
    kind TEXT NOT NULL,                           -- pd · public · adult · truth · own_card · offer
    version TEXT NOT NULL,
    ref_id INTEGER,                               -- долг или вывод, к которому относится согласие
    ip TEXT, ua TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS entry_picks (        -- какой долг показали человеку для «первой помощи»: 50% — №1, 50% — случайный
    k TEXT PRIMARY KEY,                           -- u:<id пользователя> или g:<метка гостя>
    debt_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS reports (            -- жалобы на долги
    id INTEGER PRIMARY KEY,
    debt_id INTEGER NOT NULL REFERENCES debts(id),
    reporter TEXT NOT NULL,                       -- u:<id> или g:<метка гостя> — одна жалоба от одного человека
    reason TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (debt_id, reporter)
  );
`);
try { db.exec('ALTER TABLE debts ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0'); } catch {}   // 0 виден · 1 скрыт админом · 2 скрыт жалобами · 3 автор удалил аккаунт
try { db.exec('ALTER TABLE users ADD COLUMN deleted_at INTEGER'); } catch {}
try { db.exec('ALTER TABLE invoices ADD COLUMN wish TEXT'); } catch {}   // пожелание автору долга (необязательно)
try { db.exec('ALTER TABLE payments ADD COLUMN wish TEXT'); } catch {}   // показывается на странице долга только после оплаты

// Миграция: помощь долгу №1 теперь копится (35 + 65 = право выложить долг)
try { db.exec('ALTER TABLE invoices ADD COLUMN credit_used INTEGER NOT NULL DEFAULT 0'); } catch {}
if (!db.prepare("SELECT 1 FROM kv WHERE k = 'mig_credit'").get()) {
  db.exec('UPDATE invoices SET credit_used = 1 WHERE id IN (SELECT invoice_id FROM fees WHERE invoice_id IS NOT NULL)');
  // старые мелкие помощи долгу №1 (меньше 100 ₽) тоже начинают копиться
  db.prepare("UPDATE invoices SET earn_post = 1 WHERE debt_id = ? AND earn_post = 0 AND status = 'paid' AND credit_used = 0")
    .run(Number(process.env.ENTRY_DEBT_ID) || 1);
  db.prepare("INSERT INTO kv (k, v) VALUES ('mig_credit', '1')").run();
}

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// ---------- Уведомления в Telegram ----------
const kvGet = (k) => db.prepare('SELECT v FROM kv WHERE k = ?').get(k)?.v;
const kvSet = (k, v) => db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, String(v));
const tgEsc = (v) => String(v ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const uid = (id) => `пользователь #${id}`; // в Telegram — только номера, без имён и почт
const rubTg = (n) => Math.round(n).toLocaleString('ru-RU').replace(/[\s,]/g, ' ');
const tgQueue = [];
// Шлём ТОЛЬКО в канал из TG_CHAT_ID: @username канала или его id вида -100…
// Личные чаты (положительный id) и обычные группы не принимаем — чтобы статистика не ушла постороннему.
const TG_CHAT_OK = /^@[A-Za-z0-9_]{5,32}$/.test(TG.chat) || /^-100\d{5,}$/.test(TG.chat);
const tgChat = TG_CHAT_OK ? TG.chat : '';
db.prepare("DELETE FROM kv WHERE k = 'tg_chat'").run(); // старая автопривязка больше не используется
if (TG.token && !tgChat) console.error(TG.chat
  ? `telegram: TG_CHAT_ID=${TG.chat} — это не канал. Нужен @username канала или id вида -100…`
  : 'telegram: не задан TG_CHAT_ID — уведомления не отправляются. Добавь бота админом в канал и пропиши TG_CHAT_ID (подсказка с id появится в логе)');
async function tgCall(method, body) {
  const r = await fetch(`${TG.api}/bot${TG.token}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000),
  });
  const data = await r.json().catch(() => ({}));
  if (!data.ok) throw Object.assign(new Error(`Telegram ${r.status}: ${data.description || ''}`), { retryAfter: data.parameters?.retry_after });
  return data.result;
}
// Не ждём Telegram: кладём в очередь, отправляем по одному (у Telegram лимит ~20 сообщений в минуту в канал)
function notify(text) {
  if (!TG.token || !tgChat) return;
  tgQueue.push(text);
  if (tgQueue.length > 200) tgQueue.shift();
}
let tgBusy = false;
async function tgPump() {
  if (tgBusy || !tgChat || !tgQueue.length) return;
  tgBusy = true;
  try {
    await tgCall('sendMessage', { chat_id: tgChat, text: tgQueue[0], parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
    tgQueue.shift();
  } catch (e) {
    console.error('tg:', e.message);
    if (e.retryAfter) await new Promise((r) => setTimeout(r, e.retryAfter * 1000));
    else if (/\b(400|403)\b/.test(e.message)) tgQueue.shift(); // сообщение не пройдёт никогда — не застреваем
  } finally { tgBusy = false; }
}
// Канал не задан: ничего не привязываем, только пишем в лог id каналов, куда бота добавили админом — для подсказки
async function tgHint() {
  try {
    const ups = await tgCall('getUpdates', { timeout: 0, allowed_updates: ['my_chat_member'] });
    for (const u of ups) {
      const m = u.my_chat_member;
      if (m && m.chat.type === 'channel' && m.new_chat_member?.status === 'administrator') {
        console.log(`telegram: бота добавили админом в канал «${m.chat.title}» — пропиши TG_CHAT_ID=${m.chat.id} и перезапусти сайт`);
      }
    }
    if (ups.length) await tgCall('getUpdates', { offset: ups[ups.length - 1].update_id + 1, timeout: 0, allowed_updates: ['my_chat_member'] }).catch(() => {});
  } catch (e) { console.error('tg:', e.message); }
}
if (TG.token && tgChat) {
  setInterval(() => { tgPump(); }, 1500).unref();
  setTimeout(() => { notify(`✅ Сайт запущен, уведомления «${SITE_TITLE}» идут в этот канал.`); sendDailyStats(true); }, 1000).unref();
}
if (TG.token && !tgChat) { setInterval(tgHint, 30e3).unref(); setTimeout(tgHint, 2000).unref(); }
const SITE_TITLE = 'в ноль.';

// ---------- Уведомления в браузере (Web Push) ----------
const push = createPush({ db, kvGet, kvSet,
  subject: process.env.OPERATOR_EMAIL ? `mailto:${process.env.OPERATOR_EMAIL.trim()}` : (IS_HTTPS ? PUBLIC_URL : 'mailto:admin@vnol.org') });
try { db.exec('ALTER TABLE debts ADD COLUMN card TEXT'); } catch {}
try { db.exec('ALTER TABLE users ADD COLUMN bonus INTEGER NOT NULL DEFAULT 0'); } catch {}
// ₽ к праву выложить долг, добавленные админом
try { db.exec('ALTER TABLE fees ADD COLUMN granted_by INTEGER'); } catch {} // право выдал админ (id), а не заработано помощью // карта автора для переводов (показывается всем)
// Один раз: напомнить авторам открытых долгов без карты, что её нужно указать
setTimeout(() => {
  if (kvGet('card_push_sent')) return;
  kvSet('card_push_sent', String(Date.now()));
  for (const d of db.prepare('SELECT id, user_id FROM debts WHERE card IS NULL AND paid < amount AND hidden = 0').all()) {
    push.notifyUser(d.user_id, { title: 'Укажи карту для переводов', body: 'Теперь помощь приходит прямо на твою карту. Без неё твой долг не получит переводов', url: `/d/${d.id}`, tag: `card-${d.id}` });
  }
}, 8000).unref();
db.exec(`CREATE TABLE IF NOT EXISTS receipts (      -- принятые чеки: чтобы один чек нельзя было засчитать дважды
  id INTEGER PRIMARY KEY,
  debt_id INTEGER NOT NULL,
  invoice_id INTEGER,
  sha TEXT NOT NULL UNIQUE,                         -- sha256 файла
  op_key TEXT UNIQUE,                               -- последние 4 цифры карты + номер операции из чека
  fingerprint TEXT NOT NULL UNIQUE,                 -- карта + сумма + дата/время из чека
  amount INTEGER NOT NULL,
  paid_at INTEGER,
  created_at INTEGER NOT NULL
)`);
// Автомодерация чеков: ok · flag (засчитан, ждёт админа; файл хранится до решения, не дольше 30 дней) · reverted (зачисление отменено)
try { db.exec("ALTER TABLE receipts ADD COLUMN status TEXT NOT NULL DEFAULT 'ok'"); } catch {}
try { db.exec('ALTER TABLE receipts ADD COLUMN reason TEXT'); } catch {}
try { db.exec('ALTER TABLE receipts ADD COLUMN pdf BLOB'); } catch {}
try { db.exec('ALTER TABLE receipts ADD COLUMN asked INTEGER'); } catch {}
try { db.exec('ALTER TABLE receipts ADD COLUMN reviewed_at INTEGER'); } catch {}
try { db.exec('ALTER TABLE receipts ADD COLUMN mime TEXT'); } catch {} // application/pdf или картинка (скриншот чека)
db.exec('CREATE INDEX IF NOT EXISTS receipts_status ON receipts(status)');
// Доказательства к долгу: фото и скриншоты, которые автор показывает всем (картинки перекодированы в браузере — без EXIF и геометок)
db.exec(`CREATE TABLE IF NOT EXISTS proofs (
  id INTEGER PRIMARY KEY,
  debt_id INTEGER NOT NULL,
  mime TEXT NOT NULL,
  data BLOB NOT NULL,
  created_at INTEGER NOT NULL
); CREATE INDEX IF NOT EXISTS proofs_debt ON proofs(debt_id)`);
const MAX_PROOF = 2 * 1024 * 1024, MAX_PROOFS = 8, PROOF_MIME = ['image/jpeg', 'image/png', 'image/webp'];
const rubPush = (n) => Math.round(n).toLocaleString('ru-RU').replace(/[\s,]/g, ' ');
function statsText() {
  const day = Date.now() - 864e5;
  const one = (sql, ...a) => db.prepare(sql).get(...a).v;
  const users = one('SELECT COUNT(*) AS v FROM users'), usersDay = one('SELECT COUNT(*) AS v FROM users WHERE created_at > ?', day);
  const open = one('SELECT COUNT(*) AS v FROM debts WHERE paid < amount'), closed = one('SELECT COUNT(*) AS v FROM debts WHERE paid >= amount');
  const debtsDay = one('SELECT COUNT(*) AS v FROM debts WHERE created_at > ?', day);
  const raised = one('SELECT COALESCE(SUM(amount),0) AS v FROM payments'), raisedDay = one('SELECT COALESCE(SUM(amount),0) AS v FROM payments WHERE created_at > ?', day);
  const paysDay = one('SELECT COUNT(*) AS v FROM payments WHERE created_at > ?', day);
  return `📊 <b>Статистика</b>\n\n👤 Пользователей: <b>${users}</b> (+${usersDay} за сутки)\n📝 Долгов открыто: <b>${open}</b>, закрыто: ${closed} (+${debtsDay} новых)\n` +
    `💸 Собрано переводами всего: <b>${rubTg(raised)} ₽</b>\n   за сутки: ${rubTg(raisedDay)} ₽ (${paysDay} пополн.)`;
}
// Сводка раз в день в 21:00 по Москве
function sendDailyStats(force) {
  if (!TG.token) return;
  const msk = new Date(Date.now() + 3 * 36e5);
  const today = msk.toISOString().slice(0, 10);
  if (!force && (msk.getUTCHours() < 21 || kvGet('tg_stats_day') === today)) return;
  if (!force) kvSet('tg_stats_day', today);
  notify(statsText());
}
if (TG.token) setInterval(() => sendDailyStats(false), 60e3).unref();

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

// Зачисляет оплаченный счёт ровно один раз: деньги на долг + право на публикацию
// Право выложить долг: помощь (долгу №ENTRY_DEBT_ID) копится, как только набралось POST_FEE ₽ — одно право.
// Вызывать внутри транзакции.
function grantFees(userId) {
  const pool = db.prepare("SELECT id, amount, earn_post FROM invoices WHERE user_id = ? AND status = 'paid' AND earn_post > 0 AND credit_used = 0 ORDER BY id").all(userId);
  // баланс от админа: каждые POST_FEE ₽ — отдельное право, остаток копится вместе с помощью
  let bonus = db.prepare('SELECT bonus FROM users WHERE id = ?').get(userId)?.bonus || 0;
  while (bonus >= POST_FEE) {
    db.prepare('INSERT INTO fees (user_id, created_at) VALUES (?, ?)').run(userId, Date.now());
    bonus -= POST_FEE;
  }
  let acc = bonus, batch = [];
  for (const inv of PAID_POST ? [] : pool) {
    acc += inv.amount; batch.push(inv.id);
    if (acc >= POST_FEE || inv.earn_post === 2) {
      db.prepare('INSERT OR IGNORE INTO fees (user_id, invoice_id, created_at) VALUES (?, ?, ?)').run(userId, inv.id, Date.now());
      db.prepare('DELETE FROM entry_picks WHERE k = ?').run(`u:${userId}`); // следующий раз — снова 50 на 50
      db.prepare(`UPDATE invoices SET credit_used = 1 WHERE id IN (${batch.map(() => '?').join(',')})`).run(...batch);
      acc = 0; batch = []; bonus = 0;
    }
  }
  db.prepare('UPDATE users SET bonus = ? WHERE id = ?').run(bonus, userId);
}
// Сколько уже накоплено к праву выложить долг (аккаунт или гость)
function creditOf(userId, guestId) {
  if (PAID_POST) return 0;
  const where = userId ? 'user_id = ?' : 'user_id IS NULL AND guest_id = ?';
  const key = userId || guestId;
  if (!key) return 0;
  const r = db.prepare(`SELECT COALESCE(SUM(amount),0) AS s, MAX(earn_post) AS m FROM invoices WHERE ${where} AND status = 'paid' AND earn_post > 0 AND credit_used = 0`).get(key);
  const bonus = userId ? db.prepare('SELECT bonus FROM users WHERE id = ?').get(userId)?.bonus || 0 : 0;
  return r.m === 2 ? POST_FEE : Math.min(r.s + bonus, POST_FEE);
}
// Заработал ли этот счёт право (для ответа после оплаты)
function earnedBy(inv) {
  if (PAID_POST) return false;
  if (!inv.earn_post || inv.status !== 'paid') return false;
  if (inv.user_id) return !!db.prepare('SELECT 1 FROM fees WHERE invoice_id = ?').get(inv.id);
  return creditOf(null, inv.guest_id) >= POST_FEE; // гость: засчитается после регистрации
}

function settleInvoice(invId) {
  const done = tx(() => {
    const changed = db.prepare("UPDATE invoices SET status = 'paid', paid_at = ? WHERE id = ? AND status != 'paid'").run(Date.now(), invId).changes;
    if (!changed) return null;
    const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invId);
    db.prepare('INSERT INTO payments (invoice_id, debt_id, user_id, guest_id, amount, wish, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(inv.id, inv.debt_id, inv.user_id, inv.guest_id, inv.amount, inv.wish || null, Date.now());
    db.prepare('UPDATE debts SET paid = paid + ? WHERE id = ?').run(inv.amount, inv.debt_id);
    if (inv.earn_post && inv.user_id) grantFees(inv.user_id);
    return inv;
  });
  if (!done) return;
  const d = db.prepare('SELECT * FROM debts WHERE id = ?').get(done.debt_id);
  const who = done.user_id ? uid(done.user_id) : 'гость';
  const left = Math.max(0, d.amount - d.paid);
  notify(`💸 <b>Пополнение +${rubTg(done.amount)} ₽</b>\nДолг №${d.id} «${tgEsc(d.title)}» (автор #${d.user_id})\nОт: ${who}\n` +
    (done.wish ? `💬 «${tgEsc(done.wish)}»\n` : '') +
    (left ? `Осталось: ${rubTg(left)} ₽ из ${rubTg(d.amount)} ₽` : '🎉 Долг закрыт в ноль!') + `\n${PUBLIC_URL}/d/${d.id}`);
  // автору — каждое пополнение (по его ссылке — отдельным текстом, на финишной прямой — с просьбой поделиться);
  // помогавшим — когда долг почти закрыт и когда закрыт
  const before = d.paid - done.amount, near = left > 0 && before < d.amount * 0.9 && d.paid >= d.amount * 0.9;
  push.notifyUser(d.user_id, !left
    ? { title: 'Твой долг в ноль! 🎉', body: `«${d.title}» закрыт полностью. Спасибо всем, кто помог`, url: `/d/${d.id}`, tag: `debt-${d.id}` }
    : near ? { title: `Осталось меньше 10% 🔥 +${rubPush(done.amount)} ₽`, body: `До нуля ${rubPush(left)} ₽ — поделись ссылкой ещё раз, это последний рывок`, url: `/d/${d.id}`, tag: `debt-${d.id}` }
    : done.ref ? { title: `По твоей ссылке помогли: +${rubPush(done.amount)} ₽`, body: `Делиться работает! Осталось ${rubPush(left)} ₽ из ${rubPush(d.amount)} ₽`, url: `/d/${d.id}`, tag: `debt-${d.id}` }
    : { title: `+${rubPush(done.amount)} ₽ на твой долг`, body: done.wish ? `«${done.wish}» · осталось ${rubPush(left)} ₽` : `«${d.title}» — осталось ${rubPush(left)} ₽ из ${rubPush(d.amount)} ₽`, url: `/d/${d.id}`, tag: `debt-${d.id}` });
  if (near) {
    const hs = db.prepare('SELECT DISTINCT user_id FROM payments WHERE debt_id = ? AND user_id IS NOT NULL AND user_id != ? AND user_id != ?').all(d.id, d.user_id, done.user_id || 0);
    for (const h of hs) push.notifyUser(h.user_id, { title: 'Почти в ноль 🔥', body: `«${d.title}», которому ты помог: осталось ${rubPush(left)} ₽. Добьём?`, url: `/d/${d.id}`, tag: `closed-${d.id}` });
  }
  if (!left) {
    indexNow(`/d/${d.id}`, `/p/${d.user_id}`);
    const helpers = db.prepare('SELECT DISTINCT user_id FROM payments WHERE debt_id = ? AND user_id IS NOT NULL AND user_id != ?').all(d.id, d.user_id);
    for (const h of helpers) push.notifyUser(h.user_id, { title: 'Долг закрыт в ноль 🎉', body: `«${d.title}» — ты помог его закрыть`, url: `/d/${d.id}`, tag: `closed-${d.id}` });
  }
}

// Отменить зачисление по чеку (фейк): снять сумму с долга, убрать платёж и неиспользованное право
function revertReceipt(rc) {
  return tx(() => {
    const inv = rc.invoice_id && db.prepare('SELECT * FROM invoices WHERE id = ?').get(rc.invoice_id);
    const pay = inv && db.prepare('SELECT * FROM payments WHERE invoice_id = ?').get(inv.id);
    if (pay) {
      db.prepare('DELETE FROM payments WHERE id = ?').run(pay.id);
      db.prepare('UPDATE debts SET paid = MAX(0, paid - ?) WHERE id = ?').run(pay.amount, pay.debt_id);
    }
    let feeKept = false;
    if (inv) {
      db.prepare("UPDATE invoices SET status = 'reverted', earn_post = 0 WHERE id = ?").run(inv.id);
      const fee = db.prepare('SELECT * FROM fees WHERE invoice_id = ?').get(inv.id);
      if (fee && fee.used_by_debt == null) db.prepare('DELETE FROM fees WHERE id = ?').run(fee.id);
      else if (fee) feeKept = true;
    }
    db.prepare("UPDATE receipts SET status = 'reverted', pdf = NULL, reviewed_at = ? WHERE id = ?").run(Date.now(), rc.id);
    return { amount: pay ? pay.amount : 0, feeKept };
  });
}
// Спорные чеки храним не дольше 30 дней
setInterval(() => { db.prepare('UPDATE receipts SET pdf = NULL WHERE pdf IS NOT NULL AND created_at < ?').run(Date.now() - RECEIPT_KEEP_DAYS * 864e5); }, 36e5).unref();

// Гость помог, потом вошёл или зарегистрировался — привязываем его помощь к аккаунту
function claimGuest(userId, guestId) {
  if (!guestId) return;
  tx(() => {
    db.prepare('UPDATE invoices SET user_id = ? WHERE guest_id = ? AND user_id IS NULL').run(userId, guestId);
    db.prepare('UPDATE payments SET user_id = ? WHERE guest_id = ? AND user_id IS NULL').run(userId, guestId);
    db.prepare("UPDATE winter_wishes SET santa=? WHERE santa=? AND owner<>? AND paid IN ('free','confirmed')").run('u'+userId,'g'+guestId,userId);
    grantFees(userId);
  });
}

db.exec(`CREATE TABLE IF NOT EXISTS password_resets ( -- ссылки «забыл пароль»: храним только хэш токена
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  used_at INTEGER
)`);
const RESET_TTL = 60 * 60 * 1000; // ссылка живёт час

// Ссылки авторов «?r=<код>»: считаем переходы (уникальные за день) и помощь от пришедших по ссылке
db.exec(`CREATE TABLE IF NOT EXISTS ref_visits (
  user_id INTEGER NOT NULL,   -- чья ссылка
  debt_id INTEGER NOT NULL,   -- на какой долг вела (0 — визитка /p)
  vh TEXT NOT NULL,           -- хэш посетителя (IP + браузер), без самих данных
  day INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, vh, day)
)`);
try { db.exec('ALTER TABLE invoices ADD COLUMN ref INTEGER'); } catch {}
try { db.exec('ALTER TABLE debts ADD COLUMN nudged_at INTEGER'); } catch {}
const REF_SALT = crypto.randomBytes(16).toString('hex'); // хэши посетителей нельзя сопоставить между перезапусками
const refCode = (userId) => Number(userId).toString(36);
const refUser = (code) => typeof code === 'string' && /^[0-9a-z]{1,8}$/.test(code) ? parseInt(code, 36) : 0;
const BOT_UA = /bot|crawl|spider|slurp|preview|facebookexternalhit|vkshare|telegram|whatsapp|curl|wget|python|headless/i;
function trackRef(req, res, url, debtId) {
  const uidR = refUser(url.searchParams.get('r'));
  if (!uidR || BOT_UA.test(String(req.headers['user-agent'] || ''))) return;
  if (!db.prepare('SELECT 1 FROM users WHERE id = ? AND deleted_at IS NULL').get(uidR)) return;
  if (currentUser(req)?.id === uidR) return; // сам по своей ссылке — не считаем
  const d = debtId ? db.prepare('SELECT user_id FROM debts WHERE id = ?').get(debtId) : null;
  const vh = sha256(`${REF_SALT}|${clientIp(req)}|${req.headers['user-agent'] || ''}`).slice(0, 24);
  db.prepare('INSERT OR IGNORE INTO ref_visits (user_id, debt_id, vh, day, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(uidR, d && d.user_id === uidR ? debtId : 0, vh, Math.floor(Date.now() / 864e5), Date.now());
  addCookie(res, cookie('ref', refCode(uidR), 30 * 86400)); // помощь в течение 30 дней засчитаем ссылке
}
function refStats(userId) {
  const now = Date.now();
  const v = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(created_at > ?), 0) AS week FROM ref_visits WHERE user_id = ?').get(now - 7 * 864e5, userId);
  const h = db.prepare(`SELECT COUNT(DISTINCT COALESCE('u' || p.user_id, 'g' || p.guest_id)) AS people, COALESCE(SUM(p.amount), 0) AS sum
    FROM payments p JOIN invoices i ON i.id = p.invoice_id JOIN debts d ON d.id = p.debt_id WHERE i.ref = 1 AND d.user_id = ?`).get(userId);
  return { code: refCode(userId), visits: v.n, week: v.week, helpers: h.people, sum: h.sum };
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
  // метка браузера: по ней узнаём автора, даже если он вышел и пытается погасить свой долг «гостем»
  let gid = guestIdOf(req);
  if (!gid) { gid = crypto.randomBytes(16).toString('hex'); addCookie(res, cookie('gid', gid, 365 * 86400)); }
  db.prepare('INSERT OR IGNORE INTO guest_links (gid, user_id) VALUES (?, ?)').run(gid, userId);
  // гость уже копил на показанный ему долг — после входа продолжаем с тем же долгом
  db.prepare("INSERT OR IGNORE INTO entry_picks (k, debt_id, created_at) SELECT ?, debt_id, created_at FROM entry_picks WHERE k = ?").run(`u:${userId}`, `g:${gid}`);
  claimGuest(userId, gid);
}

// ---------- Платная проверка долга администрацией (эквайринг Т-Банка) ----------
// Автор платит — модератор проверяет историю, подтверждения и карту. Проверенный долг получает
// галочку «Проверено» и стоит выше непроверенных в списке. Отказ — без возврата денег (работа модератора уже сделана).
// Перед оплатой автор прикладывает данные для модератора — их видят только автор и админ, после решения они удаляются.
try { db.exec('ALTER TABLE debts ADD COLUMN verified_at INTEGER'); } catch {}   // когда проверен; NULL — не проверен
try { db.exec('ALTER TABLE debts ADD COLUMN verify_state TEXT'); } catch {}     // pending — оплачен и ждёт модератора · rejected — отклонён
try { db.exec('ALTER TABLE debts ADD COLUMN verify_note TEXT'); } catch {}      // причина отказа — видит только автор
try { db.exec('ALTER TABLE debts ADD COLUMN verify_comment TEXT'); } catch {}   // пояснение автора для модератора
// Досрочное закрытие, отчёт о закрытии, правка в первые 24 часа
for (const c of ['orig_amount INTEGER', 'closed_early_at INTEGER', 'done_text TEXT', 'done_at INTEGER', 'edited_at INTEGER']) { try { db.exec('ALTER TABLE debts ADD COLUMN ' + c); } catch {} }
db.exec(`CREATE TABLE IF NOT EXISTS done_photos (id INTEGER PRIMARY KEY, debt_id INTEGER NOT NULL, mime TEXT NOT NULL, data BLOB NOT NULL, created_at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS done_photos_debt ON done_photos(debt_id)`);
const MAX_DONE_PHOTOS = 4, EDIT_WINDOW = 864e5;
db.exec(`CREATE TABLE IF NOT EXISTS vdocs (       -- данные для проверки: видят только автор и админ, удаляются после решения
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  debt_id INTEGER NOT NULL,
  mime TEXT NOT NULL,
  data BLOB NOT NULL,
  created_at INTEGER NOT NULL
)`);
const MAX_VDOC = 3 * 1024 * 1024, MAX_VDOCS = 6, VDOC_MIME = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
const VDOC_KEEP_DAYS = 7; // не оплатил проверку за неделю — данные удаляем
setInterval(() => { db.prepare("DELETE FROM vdocs WHERE created_at < ? AND debt_id NOT IN (SELECT id FROM debts WHERE verify_state = 'pending')").run(Date.now() - VDOC_KEEP_DAYS * 864e5); }, 36e5).unref();
// «Важная помощь»: сообщество голосует, какой из проверенных долгов закрывать вместе. Один голос на человека.
db.exec(`CREATE TABLE IF NOT EXISTS votes (
  user_id INTEGER PRIMARY KEY,   -- один активный голос на аккаунт: новый выбор переносит голос
  debt_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL
)`);
const IMPORTANT_OK = 'd.verified_at IS NOT NULL AND d.paid < d.amount AND d.hidden = 0 AND d.card IS NOT NULL';
const vdocIds = (debtId) => db.prepare('SELECT id, mime FROM vdocs WHERE debt_id = ? ORDER BY id').all(debtId);
db.exec(`CREATE TABLE IF NOT EXISTS promos (      -- платежи за проверку
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL UNIQUE,
  payment_id TEXT,
  debt_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  kind TEXT NOT NULL,                 -- verify
  amount INTEGER NOT NULL,            -- в копейках
  status TEXT NOT NULL DEFAULT 'new', -- new · authorized · confirmed · refunded · canceled
  bank_status TEXT,
  created_at INTEGER NOT NULL,
  paid_at INTEGER
)`);
const TBANK = {
  key: (process.env.TBANK_TERMINAL_KEY || '').trim(),
  password: (process.env.TBANK_PASSWORD || '').trim(),
  api: (process.env.TBANK_API || 'https://securepay.tinkoff.ru/v2').replace(/\/$/, ''),
  taxation: (process.env.TBANK_TAXATION || '').trim(), // usn_income и т.п. — если подключена онлайн-касса Т-Банка, к платежу прикладывается чек
};
const winter = require('./winter')({db,tx,tbank,TBANK,PUBLIC_URL,send,limited,logConsent,notify});
// Unified reporting only. Winter orders never grant rights to publish a debt.
db.exec(`CREATE TEMP VIEW admin_payments AS
 SELECT id,kind,amount,status,bank_status,debt_id,user_id,created_at,paid_at FROM promos
 UNION ALL
 SELECT id,'winter',amount,
   CASE paid WHEN 'pending' THEN 'new' WHEN 'failed' THEN 'canceled'
     WHEN 'deleted' THEN CASE WHEN paid_at IS NULL THEN 'canceled' ELSE 'confirmed' END ELSE paid END,
   NULL,NULL,owner,created,paid_at
 FROM winter_wishes WHERE order_id LIKE 'tree-%'`);
const VERIFY_ON = !!(TBANK.key && TBANK.password);
const VERIFY_PRICE = Number(process.env.VERIFY_PRICE) || 99;
// Платная публикация: вместо помощи чужому долгу можно оплатить публикацию — защита от спама и фейков
const PUBLISH_PRICE = Number(process.env.PUBLISH_PRICE) || 189;
const TIP_MIN = 10, TIP_MAX = 5000; // чаевые сайту: границы суммы в рублях
const THREADS_PRICE = Number(process.env.THREADS_PRICE) || 55; // бейдж профиля Threads на странице долга
try { db.exec('ALTER TABLE debts ADD COLUMN threads TEXT'); } catch {}       // ник в Threads (оплаченный бейдж)
try { db.exec('ALTER TABLE promos ADD COLUMN meta TEXT'); } catch {}       // данные покупки: для бейджа — ник
// Ник Threads: принимаем @ник, ник или ссылку на профиль threads.net / threads.com
function cleanThreads(v) {
  let t = String(v || '').trim().replace(/^https?:\/\/(www\.)?threads\.(net|com)\//i, '').replace(/^@/, '').replace(/[/?#].*$/, '').replace(/^@/, '');
  return /^[A-Za-z0-9._]{1,30}$/.test(t) && !/^\.|\.$/.test(t) ? t.toLowerCase() : null;
}
// Публикация только платная (когда подключён эквайринг): помощь другим долгам больше не даёт права выложить свой.
// Уже заработанные раньше права и права, выданные админом, остаются в силе.
const PAID_POST = VERIFY_ON && process.env.PAID_POST !== '0';
try { db.exec('ALTER TABLE fees ADD COLUMN promo_id INTEGER'); } catch {} // право куплено (платёж promos.id)
// Подпись запросов и уведомлений Т-Банка: значения полей верхнего уровня (кроме Token и вложенных объектов) + Password,
// отсортированные по имени поля, склеиваются и хэшируются SHA-256
function tbankToken(obj) {
  const o = { ...obj, Password: TBANK.password };
  delete o.Token;
  return crypto.createHash('sha256').update(Object.keys(o).sort()
    .filter((k) => o[k] !== null && o[k] !== undefined && typeof o[k] !== 'object')
    .map((k) => String(o[k])).join('')).digest('hex');
}
async function tbank(method, params) {
  const body = { TerminalKey: TBANK.key, ...params };
  body.Token = tbankToken(body);
  try {
    const r = await fetch(`${TBANK.api}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15e3) });
    return await r.json();
  } catch (e) { console.error('tbank', method, e.message); return null; }
}

// ---------- HTTP-хелперы ----------
const SECURITY_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'self'", "script-src 'self'", "style-src 'self'",
    "font-src 'self'", "img-src 'self' data:", "connect-src 'self'",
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
function readRaw(req, max = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > max) { req.pause(); reject(Object.assign(new Error('too large'), { status: 413 })); return; }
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
  SELECT d.id, d.title, d.story, d.amount, MIN(d.paid, d.amount) AS paid, d.created_at, d.user_id, d.hidden, d.card,
         u.name AS author, d.verified_at, NULLIF(d.verify_state, 'rejected') AS verify_state,
         (SELECT group_concat(id) FROM (SELECT id FROM proofs WHERE debt_id = d.id ORDER BY id)) AS proofs,
         d.threads, d.orig_amount, d.closed_early_at, d.done_text, d.done_at, d.edited_at,
         (SELECT group_concat(id) FROM (SELECT id FROM done_photos WHERE debt_id = d.id ORDER BY id)) AS done_photos,
         (SELECT COUNT(DISTINCT COALESCE('u' || p.user_id, 'g' || p.guest_id)) FROM payments p WHERE p.debt_id = d.id) AS helpers
  FROM debts d JOIN users u ON u.id = d.user_id`;
// Показываем только долги с картой для переводов: без неё помочь нельзя. Автор и админ видят свой долг всегда.
const OPEN = 'd.paid < d.amount AND d.hidden = 0 AND d.card IS NOT NULL';
const PUBLIC_OPEN = OPEN + " AND d.user_id NOT IN (SELECT id FROM users WHERE deleted_at IS NOT NULL OR email LIKE 'demo%@vnol.local')";
// Темы историй для рекомендаций «похожая история»
const REC_TAGS = [
  ['med', /лечен|операц|больниц|лекарств|врач|болезн|здоров|онколог|рак\b/i],
  ['mfo', /микрозайм|мфо|\bзайм|займ/i],
  ['bank', /кредит|ипотек|рассрочк|банк/i],
  ['home', /жкх|коммунал|аренд|квартир|съём|съем|жиль/i],
  ['kids', /реб[её]н|дет[еяи]|сын|доч|малыш/i],
  ['work', /сокращ|уволи|без работ|зарплат|потерял работ/i],
  ['court', /коллектор|пристав|суд|исполнител/i],
  ['study', /уч[её]б|универ|институт|колледж|курс/i],
];
const REC_NAMES = { med: 'лечение', mfo: 'микрозаймы', bank: 'кредит', home: 'жильё', kids: 'дети', work: 'потеря работы', court: 'коллекторы и суды', study: 'учёба' };
// Тематические страницы /tema/<slug> — под поисковые запросы, с живыми долгами этой темы
const TOPICS = [
  { slug: 'mikrozaymy', tag: 'mfo', name: 'Микрозаймы', phrase: 'Помогите закрыть микрозайм',
    h1: 'Помощь с микрозаймами', title: 'Помощь с микрозаймами — закрыть займ в МФО вместе · в ноль.',
    desc: 'Люди, которые попали в долговую яму с микрозаймами, и те, кто помогает им закрыть долг. Переводы напрямую, от 10 ₽, без процентов.',
    intro: ['Микрозайм «до зарплаты» легко взять и тяжело отдать: проценты начисляются каждый день, а новый займ часто берут, чтобы закрыть старый.',
      'По закону ставка по потребительскому микрозайму не может быть выше 0,8% в день, а вся переплата — больше 130% от суммы займа. Если МФО насчитала больше — это повод написать претензию и жалобу в Банк России.'],
    tips: ['Не берите новый займ, чтобы закрыть старый — долг только растёт.', 'Попросите МФО о реструктуризации или рассрочке письменно.', 'Сверьте переплату с лимитом 130% и требуйте пересчёт, если она больше.'] },
  { slug: 'kredity', tag: 'bank', name: 'Кредиты', phrase: 'Помогите закрыть кредит',
    h1: 'Помощь с кредитами', title: 'Помощь с кредитом — как закрыть кредит, если нечем платить · в ноль.',
    desc: 'Истории людей, которые не тянут платежи по кредиту или кредитке. Помоги закрыть долг частями — напрямую на карту автора.',
    intro: ['Потеря дохода, болезнь или просто слишком много кредитов — и платежи перестают сходиться с зарплатой.',
      'Банки идут навстречу чаще, чем кажется: реструктуризация, отсрочка или кредитные каникулы. Главное — обратиться до серьёзной просрочки.'],
    tips: ['Напишите в банк заявление на реструктуризацию — лучше до просрочки.', 'Закрывайте сначала самые дорогие долги, например кредитку.', 'Если долгов много, узнайте о банкротстве — в том числе внесудебном через МФЦ.'] },
  { slug: 'kollektory', tag: 'court', name: 'Коллекторы и суды', phrase: 'Помогите закрыть долг у коллекторов',
    h1: 'Долг у коллекторов и приставов', title: 'Звонят коллекторы — что делать и как закрыть долг · в ноль.',
    desc: 'Если долг передали коллекторам или приставам. Истории людей, которым звонят каждый день, и помощь, чтобы закрыть долг в ноль.',
    intro: ['Когда долг уходит коллекторам или приставам, к деньгам добавляется давление: звонки, письма, списания с карты.',
      'Закон о защите прав должников (230-ФЗ) ограничивает, как часто и в какое время коллекторы могут выходить на связь, и запрещает угрозы. О нарушениях можно жаловаться в ФССП.'],
    tips: ['Записывайте звонки и сохраняйте сообщения.', 'Уточните у пристава, какие доходы нельзя списывать, и подайте заявление о сохранении прожиточного минимума.', 'О нарушениях коллекторов жалуйтесь в ФССП и Банк России.'] },
  { slug: 'lechenie', tag: 'med', name: 'Лечение', phrase: 'Помогите с долгом на лечение',
    h1: 'Долги из-за лечения', title: 'Долги на лечение и операции — помочь закрыть · в ноль.',
    desc: 'Люди, которые влезли в долги ради лечения, операции или лекарств для себя и близких. Помоги закрыть долг — от 10 ₽.',
    intro: ['Болезнь не ждёт зарплаты. Операцию, лекарства или реабилитацию часто оплачивают в кредит, а потом остаются с долгом.',
      'За платное лечение можно вернуть налоговый вычет — 13% от расходов в пределах лимита. Это реальные деньги на погашение долга.'],
    tips: ['Оформите налоговый вычет за лечение и лекарства.', 'Узнайте, положено ли лечение по ОМС или квоте — иногда платить не нужно.', 'Сохраняйте договоры и чеки из клиники.'] },
  { slug: 'zhkh', tag: 'home', name: 'ЖКХ и жильё', phrase: 'Помогите закрыть долг за жильё',
    h1: 'Долги за ЖКХ и жильё', title: 'Долг за коммуналку и аренду — помощь, чтобы закрыть · в ноль.',
    desc: 'Долги за коммунальные услуги, аренду и жильё. Истории людей и помощь сообщества, чтобы закрыть долг до нуля.',
    intro: ['Долг за коммуналку растёт тихо — пени, а потом ограничение услуг или суд.',
      'Управляющие компании и ресурсники часто соглашаются на рассрочку, а если платежи за ЖКУ слишком велики для семейного бюджета, можно оформить субсидию.'],
    tips: ['Попросите управляющую компанию о рассрочке письменно.', 'Проверьте, положена ли вам субсидия на оплату ЖКУ.', 'Проверьте начисления и пени — ошибки бывают.'] },
  { slug: 'deti', tag: 'kids', name: 'Семьи с детьми', phrase: 'Помогите семье закрыть долг',
    h1: 'Помощь семьям с детьми', title: 'Помощь семьям с детьми закрыть долги · в ноль.',
    desc: 'Истории родителей, которые залезли в долги ради детей. Помоги семье закрыть долг — напрямую, от 10 ₽.',
    intro: ['Одежда к школе, лечение, кружки, просто еда до зарплаты — родители часто берут займы ради детей.',
      'Семьям с детьми положены пособия и выплаты, а детские пособия по закону нельзя списывать в счёт долгов.'],
    tips: ['Проверьте на Госуслугах, какие выплаты вам положены.', 'Детские пособия нельзя списывать по долгам — если списали, требуйте вернуть.', 'Не берите микрозаймы «на детей» — ищите рассрочку.'] },
  { slug: 'poterya-raboty', tag: 'work', name: 'Потеря работы', phrase: 'Помогите закрыть долг после потери работы',
    h1: 'Долги после потери работы', title: 'Потерял работу и нечем платить долги — помощь · в ноль.',
    desc: 'Сокращение, увольнение, задержка зарплаты — и долги, которые нечем платить. Помоги человеку закрыть долг и встать на ноги.',
    intro: ['Пока ищешь новую работу, платежи по долгам никто не отменял.',
      'Сообщите кредиторам о потере дохода сразу: с документом о сокращении проще договориться об отсрочке. Встаньте на учёт в центре занятости — это пособие и помощь с работой.'],
    tips: ['Встаньте на учёт в центре занятости.', 'Сообщите банку о потере дохода и попросите отсрочку.', 'Составьте список долгов и платите сначала самые дорогие.'] },
  { slug: 'ucheba', tag: 'study', name: 'Учёба', phrase: 'Помогите закрыть долг за учёбу',
    h1: 'Долги за учёбу', title: 'Долг за учёбу или курсы — помочь закрыть · в ноль.',
    desc: 'Долги за обучение, университет и курсы. Помоги человеку закрыть долг и доучиться.',
    intro: ['Учёба — вложение в будущее, но кредит на неё приходится платить уже сейчас.',
      'За обучение, как и за лечение, можно вернуть налоговый вычет. А по образовательному кредиту с господдержкой условия мягче обычного.'],
    tips: ['Оформите налоговый вычет за обучение.', 'Узнайте про рассрочку оплаты у вуза или школы.', 'Если курсы не оказали услугу — требуйте возврат по договору.'] },
];
const TOPIC_BY_TAG = Object.fromEntries(TOPICS.map((t) => [t.tag, t]));
const TOPIC_BY_SLUG = Object.fromEntries(TOPICS.map((t) => [t.slug, t]));
const debtTopic = (d) => { const t = REC_TAGS.find(([, re]) => re.test(`${d.title} ${d.story}`)); return t ? TOPIC_BY_TAG[t[0]] || null : null; };
const topicRef = (t) => t && { slug: t.slug, name: t.name, phrase: t.phrase };
function topicDebts(t, closed = false) {
  const re = REC_TAGS.find(([k]) => k === t.tag)[1];
  const rows = db.prepare(`${DEBT_SELECT} WHERE d.hidden = 0 AND d.card IS NOT NULL AND u.deleted_at IS NULL AND u.email NOT LIKE 'demo%@vnol.local' AND ${closed ? 'd.paid >= d.amount' : 'd.paid < d.amount'}
    ORDER BY ${closed ? 'd.id DESC' : '(d.verified_at IS NOT NULL) DESC, (d.amount - MIN(d.paid, d.amount)) ASC'} LIMIT 3000`).all();
  return rows.filter((d) => re.test(`${d.title} ${d.story}`)).map((d) => ({ ...d, card: undefined, story: d.story.slice(0, 220) }));
}
// IndexNow: сразу сообщаем Яндексу (и другим поисковикам) о новых и изменённых страницах
const INDEXNOW_ON = !SEO_NOINDEX && /^https:\/\//.test(PUBLIC_URL) && !/localhost|127\.0\.0\.1/.test(PUBLIC_URL) && process.env.INDEXNOW !== '0';
let INDEXNOW_KEY = process.env.INDEXNOW_KEY || kvGet('indexnow_key');
if (!INDEXNOW_KEY) { INDEXNOW_KEY = crypto.randomBytes(16).toString('hex'); kvSet('indexnow_key', INDEXNOW_KEY); }
const indexQueue = new Set(); let indexTimer = null;
function indexNow(...paths) {
  if (!INDEXNOW_ON) return;
  for (const p of paths) { if (!p) continue; if(/^\/(d|p)\//.test(p)){for(const x of ['/','/catalog','/stats'])indexQueue.add(PUBLIC_URL+x);}else if(/^\/(?:tema(?:\/[a-z-]+)?|stats|catalog|mission|winter\/?)?$/.test(p))indexQueue.add(PUBLIC_URL+p); }
  if (!indexTimer) { indexTimer = setTimeout(flushIndexNow, 30000); indexTimer.unref?.(); }
}
async function flushIndexNow() {
  indexTimer = null;
  const urlList = [...indexQueue].slice(0, 1000); indexQueue.clear();
  if (!urlList.length) return;
  try {
    const r = await fetch('https://yandex.com/indexnow', { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' }, signal: AbortSignal.timeout(10000),
      body: JSON.stringify({ host: new URL(PUBLIC_URL).host, key: INDEXNOW_KEY, keyLocation: `${PUBLIC_URL}/${INDEXNOW_KEY}.txt`, urlList }) });
    if (!r.ok && r.status !== 202) console.error('indexnow', r.status);
  } catch (e) { console.error('indexnow', e.message); }
}
// Ответы на частые вопросы — на странице миссии и в разметке FAQPage
const MISSION_FAQ = [
  ['Сайт берёт комиссию с помощи?', 'Нет. Помощь переводится напрямую на карту автора долга, сайт не держит чужие деньги и не берёт процент. Сайт зарабатывает только на платных услугах для авторов: публикации, проверке и бейдже.'],
  ['Как понять, что история настоящая?', 'Публикация платная — это отсекает спам. Истории с галочкой «Проверено администрацией» модератор проверил вручную по документам и карте автора. Закрытые долги показывают отчёт автора.'],
  ['Сколько можно перевести?', 'Любую сумму от 10 ₽, без регистрации. К переводу прикладывается чек из банка — после проверки чека помощь засчитывается в долг.'],
  ['Как выложить свой долг?', 'Зарегистрируйся, оплати публикацию, расскажи историю и укажи карту для переводов. Первые 24 часа, пока нет пополнений, долг можно исправить.'],
];
const unusedFee = (userId) => db.prepare('SELECT id FROM fees WHERE user_id = ? AND used_by_debt IS NULL LIMIT 1').get(userId);
// Если помогать некому (все чужие долги закрыты) — публикация бесплатна
// Помочь можно только долгу, у которого автор указал карту
const PAYABLE = ' AND card IS NOT NULL';
const nobodyToHelp = (userId) => !db.prepare(`SELECT 1 FROM debts WHERE paid < amount AND hidden = 0 AND user_id != ?${PAYABLE} LIMIT 1`).get(userId);
const publicDebt = (id) => db.prepare(`${DEBT_SELECT} WHERE d.id = ?`).get(id);
// Долг, которому идёт первая помощь (дающая право выложить свой). Если он закрыт или свой — подходит любой.
// Долг для «первой помощи» (она даёт право выложить свой). Половине людей показываем долг №ENTRY_DEBT_ID,
// половине — случайный открытый чужой долг. Выбор запоминаем за человеком, пока он не заработает право
// (или пока этот долг не закроется), — засчитывается помощь именно показанному долгу.
const ENTRY_OK = `paid < amount AND hidden = 0${PAYABLE} AND user_id != ? AND user_id NOT IN (SELECT user_id FROM guest_links WHERE gid = ?)`;
// Временный режим из админки: на время все (и новые, и уже получившие долг) идут в первую помощь одному долгу
function entryBoost() {
  try { const b = JSON.parse(kvGet('entry_boost') || 'null'); return b && b.until > Date.now() ? b : null; } catch { return null; }
}
// Режим «Важная помощь»: первая помощь идёт долгу, который выбрало сообщество (наверху страницы /important)
const IMPORTANT_ORDER = '(SELECT COUNT(*) FROM votes v WHERE v.debt_id = d.id) DESC, (d.amount - MIN(d.paid, d.amount)) ASC, d.id';
const importantTop = (extra = '', args = []) => db.prepare(`SELECT d.* FROM debts d WHERE ${IMPORTANT_OK}${extra} ORDER BY ${IMPORTANT_ORDER} LIMIT 1`).get(...args);
const MSK = 3 * 36e5;
// Цель дня работает всегда: закрыть долг, который сейчас наверху «Важной помощи» (выбор сообщества).
// Считаем, сколько ему собрали с полуночи по Москве. Кнопка в админке дополнительно ведёт туда всю первую помощь.
function dayGoal() {
  const d = importantTop();
  if (!d) return null;
  const dayStart = Math.floor((Date.now() + MSK) / 864e5) * 864e5 - MSK;
  const t = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS sum, COUNT(DISTINCT COALESCE(\'u\' || user_id, \'g\' || guest_id)) AS people FROM payments WHERE debt_id = ? AND created_at >= ?').get(d.id, dayStart);
  const b = entryBoost();
  return { id: d.id, title: d.title, amount: d.amount, paid: Math.min(d.paid, d.amount), left: Math.max(0, d.amount - d.paid),
    today: t.sum, todayN: t.n, people: t.people, endsAt: dayStart + 864e5, boosted: !!(b && b.mode === 'important') };
}
function entryDebt(userId, gid) {
  const key = userId ? `u:${userId}` : gid ? `g:${gid}` : null;
  const args = [userId || 0, gid || ''];
  const okDebt = (id) => db.prepare(`SELECT * FROM debts WHERE id = ? AND ${ENTRY_OK}`).get(id, ...args);
  const pick = key && db.prepare('SELECT debt_id FROM entry_picks WHERE k = ?').get(key);
  const boost = entryBoost();
  const boosted = boost && (boost.mode === 'important'
    ? importantTop(` AND d.user_id != ? AND d.user_id NOT IN (SELECT user_id FROM guest_links WHERE gid = ?)`, args)
    : okDebt(boost.id));
  if (boosted) {
    if (key && (!pick || pick.debt_id !== boosted.id)) db.prepare('INSERT INTO entry_picks (k, debt_id, created_at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET debt_id = excluded.debt_id, created_at = excluded.created_at').run(key, boosted.id, Date.now());
    return boosted;
  }
  const kept = pick && okDebt(pick.debt_id);
  if (kept) return kept;
  const first = okDebt(ENTRY_DEBT_ID);
  const random = () => db.prepare(`SELECT * FROM debts WHERE id != ? AND ${ENTRY_OK} ORDER BY RANDOM() LIMIT 1`).get(ENTRY_DEBT_ID, ...args);
  const d = first && crypto.randomInt(1_000_000) >= ENTRY_RANDOM_SHARE * 1_000_000 ? first : (random() || first);
  if (d && key) db.prepare('INSERT INTO entry_picks (k, debt_id, created_at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET debt_id = excluded.debt_id, created_at = excluded.created_at').run(key, d.id, Date.now());
  return d || null;
}
const isAdmin = (user) => !!user && ADMIN_EMAILS.has(db.prepare('SELECT email FROM users WHERE id = ?').get(user.id)?.email);
// Скрытый долг видят только автор и админ; остальным — «нет такого долга»
const visibleDebt = (id, user) => { const d = publicDebt(id); return d && ((!d.hidden && d.card) || (user && (d.user_id === user.id || isAdmin(user)))) ? d : null; };
// Журнал согласий: что, какую редакцию, когда, с какого IP и браузера
function logConsent(req, userId, kinds, refId = null) {
  const st = db.prepare('INSERT INTO consents (user_id, kind, version, ref_id, ip, ua, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  for (const k of kinds) st.run(userId, k, CONSENT_VERSION, refId, clientIp(req), cleanText(req.headers['user-agent'], 300), Date.now());
}
// Пожелание: коротко, без ссылок и контактов (иначе это превратится в рекламу)
const WISH_MAX = 140;
function cleanWish(v) {
  const w = cleanText(v, WISH_MAX).replace(/\s+/g, ' ');
  if (!w) return { wish: null };
  if (/https?:|www\.|t\.me|\b[a-z0-9-]+\.(ru|com|org|net|me|io|рф|su|cc|xyz)\b|@[a-z0-9_]{4,}|\+?\d[\d\s()-]{8,}\d/i.test(w)) return { error: 'В пожелании нельзя оставлять ссылки и контакты' };
  return { wish: w };
}
const REPORT_REASONS = { fake: 'Выдуманная история / мошенничество', personal: 'Чужие личные данные', offensive: 'Оскорбления или угрозы', spam: 'Реклама или спам', other: 'Другое' };
const openDebtOf = (userId) => db.prepare('SELECT id FROM debts WHERE user_id = ? AND paid < amount ORDER BY id LIMIT 1').get(userId);

// Счёт на помощь долгу. Помощь от POST_FEE ₽ (или закрытие долга целиком) даёт право выложить свой долг один раз —
// но только если это долг, который сайт предложил для первой помощи (пока он открыт)
function newInvoice(user, guestId, d, amount, wish) {
  const left = d.amount - d.paid;
  // К праву выложить свой долг копится помощь любому чужому долгу (раньше — только «назначенному», и люди теряли право)
  const earnPost = amount >= left ? 2 : 1;
  return Number(db.prepare('INSERT INTO invoices (user_id, guest_id, debt_id, amount, earn_post, wish, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(user ? user.id : null, guestId, d.id, amount, earnPost, wish || null, Date.now()).lastInsertRowid);
}
// Номер карты: 16–19 цифр и верная контрольная сумма
function cleanCard(v) {
  const c = String(v ?? '').replace(/[\s-]/g, '');
  return /^\d{16,19}$/.test(c) && luhn(c) ? c : null;
}
function luhn(num) {
  let sum = 0;
  for (let i = 0; i < num.length; i++) {
    let d = num.charCodeAt(num.length - 1 - i) - 48;
    if (i % 2) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

// ---------- Сейчас онлайн ----------
// Каждая открытая вкладка раз в 30 секунд присылает случайную метку. Храним только в памяти:
// метка → время последнего сигнала. Для суточной статистики сохраняются только
// агрегаты и временные хэши вкладок по текущим московским суткам.
const ONLINE_TTL = 75e3;
const online = new Map();
const traffic = createTraffic(db);
// Встроенные браузеры мессенджеров считаем, а явные роботы/предпросмотры — нет.
const PING_BOT_UA = /bot|crawl|spider|slurp|preview|facebookexternalhit|vkshare|curl|wget|python|headless/i;
setInterval(() => { try { traffic.cleanup(); } catch (err) { console.error('traffic cleanup:', err.message); } }, 36e5).unref();
function onlineCount() {
  const cut = Date.now() - ONLINE_TTL;
  for (const [k, t] of online) if (t < cut) online.delete(k);
  return online.size;
}
setInterval(onlineCount, 60e3).unref();

// Раз в час: автору долга, которому 3 дня никто не помогал, — мягкое напоминание поделиться (не чаще раза в неделю)
function nudgeQuiet() {
  const now = Date.now(), q = 3 * 864e5;
  const rows = db.prepare(`SELECT d.id, d.user_id, d.title, d.amount, d.paid FROM debts d WHERE ${OPEN} AND d.created_at < ?
    AND (d.nudged_at IS NULL OR d.nudged_at < ?) AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.debt_id = d.id AND p.created_at > ?) LIMIT 50`).all(now - q, now - 7 * 864e5, now - q);
  for (const d of rows) {
    db.prepare('UPDATE debts SET nudged_at = ? WHERE id = ?').run(now, d.id);
    const st = refStats(d.user_id);
    push.notifyUser(d.user_id, { title: 'Твоему долгу давно не помогали', body: `Поделись ссылкой ещё раз — в сторис, чатах, профиле.${st.visits ? ` По твоей ссылке уже пришли ${st.visits}` : ''}`, url: `/d/${d.id}`, tag: `nudge-${d.id}` });
  }
}
setInterval(nudgeQuiet, 36e5).unref();

// ---------- API ----------
async function api(req, res, url) {
  const ip = clientIp(req);
  const route = `${req.method} ${url.pathname}`;

  if (limited(`ip:${ip}`, 240, 60e3)) return tooMany(res);
  if (req.method !== 'GET' && req.method !== 'POST') return send(res, 405, { error: 'Метод не поддерживается' });

  let raw = Buffer.alloc(0);
  if (req.method === 'POST') {
    try { raw = await readRaw(req, /^\/api\/winter\/\d+\/ship$/.test(url.pathname) ? 4200000 : /^\/api\/debts\/\d{1,12}\/receipt$/.test(url.pathname) ? Math.ceil(MAX_RECEIPT * 4 / 3) + 4096 : /^\/api\/debts\/\d{1,12}\/proofs$/.test(url.pathname) ? Math.ceil(MAX_PROOF * 4 / 3) + 4096 : /^\/api\/debts\/\d{1,12}\/vdocs$/.test(url.pathname) ? Math.ceil(MAX_VDOC * 4 / 3) + 4096 : MAX_BODY); } catch (e) { return send(res, e.status || 400, { error: 'Слишком большой запрос' }, { Connection: 'close' }); }
  }

  // Уведомления Т-Банка о статусе платежа (HTTP-вебхук): проверяем подпись, отвечаем «OK»
  if (route === 'POST /api/pay/tbank') {
    let n; try { n = JSON.parse(raw.toString('utf8')); } catch { n = null; }
    const ok = VERIFY_ON && n && typeof n.Token === 'string' && n.TerminalKey === TBANK.key && /^[0-9a-f]{64}$/.test(n.Token)
      && crypto.timingSafeEqual(Buffer.from(n.Token), Buffer.from(tbankToken(n)));
    if (!ok) { res.writeHead(403, { 'Content-Type': 'text/plain' }); return res.end('bad token'); }
    if (String(n.OrderId).startsWith('tree-')) {
      const handled = winter.bank(n);
      res.writeHead(handled ? 200 : 409, {'Content-Type':'text/plain'});
      return res.end(handled ? 'OK' : 'order mismatch');
    }
    const p = db.prepare('SELECT * FROM promos WHERE order_id = ?').get(String(n.OrderId));
    if (p) {
      const st = String(n.Status);
      const done = tx(() => {
        const cur = db.prepare('SELECT * FROM promos WHERE id = ?').get(p.id);
        db.prepare('UPDATE promos SET bank_status = ?, payment_id = COALESCE(payment_id, ?) WHERE id = ?').run(st, String(n.PaymentId ?? ''), p.id);
        const final = cur.status === 'confirmed' || cur.status === 'refunded';
        if (st === 'CONFIRMED' && n.Success !== false && Number(n.Amount) === cur.amount && !final && cur.kind === 'post') {
          db.prepare("UPDATE promos SET status = 'confirmed', paid_at = ? WHERE id = ?").run(Date.now(), p.id);
          db.prepare('INSERT INTO fees (user_id, promo_id, created_at) VALUES (?, ?, ?)').run(cur.user_id, p.id, Date.now());
          return 'post';
        }
        if (st === 'CONFIRMED' && n.Success !== false && Number(n.Amount) === cur.amount && !final && cur.kind === 'tip') {
          db.prepare("UPDATE promos SET status = 'confirmed', paid_at = ? WHERE id = ?").run(Date.now(), p.id);
          return 'tip';
        }
        if (st === 'CONFIRMED' && n.Success !== false && Number(n.Amount) === cur.amount && !final && cur.kind === 'threads') {
          db.prepare("UPDATE promos SET status = 'confirmed', paid_at = ? WHERE id = ?").run(Date.now(), p.id);
          const before = db.prepare('SELECT threads FROM debts WHERE id = ?').get(cur.debt_id);
          db.prepare('UPDATE debts SET threads = ? WHERE id = ?').run(cur.meta || '', cur.debt_id);
          return before && before.threads !== null ? 'tdouble' : 'threads';
        }
        if (st === 'CONFIRMED' && n.Success !== false && Number(n.Amount) === cur.amount && !final) {
          db.prepare("UPDATE promos SET status = 'confirmed', paid_at = ? WHERE id = ?").run(Date.now(), p.id);
          const before = db.prepare('SELECT verified_at, verify_state FROM debts WHERE id = ?').get(cur.debt_id);
          db.prepare("UPDATE debts SET verify_state = 'pending', verify_note = NULL WHERE id = ? AND verified_at IS NULL").run(cur.debt_id);
          return before && (before.verified_at || before.verify_state === 'pending') ? 'double' : 'paid';
        }
        if (st === 'AUTHORIZED' && cur.status === 'new') db.prepare("UPDATE promos SET status = 'authorized' WHERE id = ?").run(p.id);
        if (['REFUNDED', 'PARTIAL_REFUNDED', 'REVERSED'].includes(st) && cur.status === 'confirmed') {
          db.prepare("UPDATE promos SET status = 'refunded' WHERE id = ?").run(p.id);
          if (cur.kind === 'threads') { db.prepare('UPDATE debts SET threads = NULL WHERE id = ?').run(cur.debt_id); return 'refund'; }
          if (cur.kind === 'tip') return 'refund';
          if (cur.kind === 'post') db.prepare('DELETE FROM fees WHERE promo_id = ? AND used_by_debt IS NULL').run(p.id); // вернули деньги — право забираем, если не использовано
          db.prepare("UPDATE debts SET verify_state = NULL WHERE id = ? AND verify_state = 'pending'").run(cur.debt_id); // вернули, не проверив
          return 'refund';
        }
        if (['CANCELED', 'REJECTED', 'DEADLINE_EXPIRED', 'AUTH_FAIL', 'REVERSED'].includes(st) && !final) db.prepare("UPDATE promos SET status = 'canceled' WHERE id = ?").run(p.id);
        return null;
      });
      if (done === 'paid') notify(`🔎 <b>Оплачена проверка</b> долга №${p.debt_id} · ${p.amount / 100} ₽ · ${uid(p.user_id)}\nПроверить: ${PUBLIC_URL}/#/admin`);
      if (done === 'threads') notify(`🧵 <b>Оплачен бейдж Threads</b> к долгу №${p.debt_id} · ${p.amount / 100} ₽ · ${uid(p.user_id)}\n${PUBLIC_URL}/d/${p.debt_id}`);
      if (done === 'tdouble') notify(`⚠️ <b>Повторная оплата бейджа Threads</b> к долгу №${p.debt_id} · ${p.amount / 100} ₽ — бейдж уже был. Верни платёж ${p.payment_id || n.PaymentId} в кабинете Т-Банка`);
      if (done === 'tip') notify(`💛 <b>Чаевые сайту</b> · ${p.amount / 100} ₽ · ${p.user_id ? uid(p.user_id) : 'гость'}${p.debt_id ? ` · после перевода в долг №${p.debt_id}` : ''}`);
      if (done === 'post') notify(`💳 <b>Оплачена публикация</b> · ${p.amount / 100} ₽ · ${uid(p.user_id)}`);
      if (done === 'double') notify(`⚠️ <b>Повторная оплата проверки</b> долга №${p.debt_id} · ${p.amount / 100} ₽ — долг уже на проверке или проверен. Верни платёж ${p.payment_id || n.PaymentId} в кабинете Т-Банка`);
      if (done === 'refund') notify(`↩️ <b>Возврат</b> за ${p.kind === 'post' ? 'публикацию' : p.kind === 'tip' ? 'чаевые сайту' : p.kind === 'threads' ? `бейдж Threads долга №${p.debt_id}` : `проверку долга №${p.debt_id}`}: ${p.amount / 100} ₽`);
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end('OK');
  }

  if (req.method === 'POST') {
    if (!String(req.headers['content-type'] || '').startsWith('application/json')) return send(res, 415, { error: 'Нужен JSON' });
    if (!sameOrigin(req)) return send(res, 403, { error: 'Запрос с чужого сайта' });
  }
  const body = parseJSON(raw);
  const user = currentUser(req);
  const needAuth = () => send(res, 401, { error: 'Нужно войти' });

  if (url.pathname === '/api/winter' || url.pathname.startsWith('/api/winter/')) {
    let gid = guestIdOf(req);
    if (!gid && route==='GET /api/winter') {
      gid=crypto.randomBytes(16).toString('hex');
      addCookie(res,cookie('gid',gid,365*86400));
    }
    return winter.api(req,res,route,body,user,gid);
  }

  if (route === 'POST /api/register') {
    if (limited(`reg:${ip}`, 5, 36e5)) return tooMany(res);
    const name = cleanText(body.name, 40);
    const email = cleanText(body.email, 254).toLowerCase();
    const pw = typeof body.password === 'string' ? body.password : '';
    if (name.length < 2) return send(res, 400, { error: 'Как тебя зовут?' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return send(res, 400, { error: 'Проверь почту' });
    if (pw.length < 8 || pw.length > 128) return send(res, 400, { error: 'Пароль — от 8 символов' });
    if (body.consent !== true) return send(res, 400, { error: 'Нужно согласие на обработку персональных данных' });
    if (body.adult !== true) return send(res, 400, { error: 'Подтверди, что тебе есть 18 лет, и прими оферту' });
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) return send(res, 409, { error: 'Такая почта уже есть — войди' });
    const r = db.prepare('INSERT INTO users (name, email, pass, created_at) VALUES (?, ?, ?, ?)').run(name, email, hashPassword(pw), Date.now());
    logConsent(req, Number(r.lastInsertRowid), ['pd', 'adult', 'offer']);
    startSession(req, res, Number(r.lastInsertRowid));
    notify(`🆕 <b>Регистрация</b>: ${uid(r.lastInsertRowid)}`);
    return send(res, 200, { ok: true });
  }

  // Забыл пароль: шлём на почту одноразовую ссылку. Ответ одинаковый, есть такая почта или нет
  if (route === 'POST /api/password/forgot') {
    const email = cleanText(body.email, 254).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return send(res, 400, { error: 'Проверь почту' });
    if (!mail.enabled()) return send(res, 503, { error: `Восстановление по почте пока не работает — напиши нам${operator().email ? ` на ${operator().email}` : ''}, поможем вручную` });
    if (limited(`forgot:${ip}`, 5, 36e5) || limited(`forgot:${email}`, 3, 36e5)) return tooMany(res);
    const u = db.prepare('SELECT id, name FROM users WHERE email = ? AND deleted_at IS NULL').get(email);
    if (u) {
      const token = crypto.randomBytes(32).toString('hex');
      db.prepare('DELETE FROM password_resets WHERE user_id = ? OR created_at < ?').run(u.id, Date.now() - 7 * 864e5);
      db.prepare('INSERT INTO password_resets (token_hash, user_id, created_at) VALUES (?, ?, ?)').run(sha256(token), u.id, Date.now());
      const link = `${PUBLIC_URL}/#/reset/${token}`;
      const text = `${u.name}, привет!\n\nКто-то (надеемся, ты) попросил сменить пароль на сайте «в ноль.».\nЗадать новый пароль: ${link}\n\nСсылка работает час и только один раз. Если это был не ты — просто ничего не делай, пароль останется прежним.\n\n— в ноль.`;
      const html = `<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#141512;max-width:520px">
<p>${escHtml(u.name)}, привет!</p><p>Кто-то (надеемся, ты) попросил сменить пароль на сайте «в ноль.».</p>
<p><a href="${escHtml(link)}" style="display:inline-block;background:#1fa35b;color:#fff;text-decoration:none;padding:12px 22px;border-radius:999px;font-weight:bold">Задать новый пароль</a></p>
<p style="color:#8e8f87;font-size:14px">Ссылка работает час и только один раз. Если это был не ты — просто ничего не делай, пароль останется прежним.</p><p>— в ноль.</p></div>`;
      mail.send({ to: email, subject: 'Новый пароль для «в ноль.»', text, html }).catch((e) => console.error('mail', e.message));
    }
    return send(res, 200, { ok: true });
  }

  if (route === 'POST /api/password/reset') {
    if (limited(`reset:${ip}`, 10, 36e5)) return tooMany(res);
    const token = typeof body.token === 'string' && /^[a-f0-9]{64}$/.test(body.token) ? body.token : '';
    const pw = typeof body.password === 'string' ? body.password : '';
    const r = token && db.prepare('SELECT r.user_id, r.created_at, r.used_at FROM password_resets r JOIN users u ON u.id = r.user_id WHERE r.token_hash = ? AND u.deleted_at IS NULL').get(sha256(token));
    if (!r || r.used_at || Date.now() - r.created_at > RESET_TTL) return send(res, 400, { error: 'Ссылка устарела или уже использована — запроси новую' });
    if (pw.length < 8 || pw.length > 128) return send(res, 400, { error: 'Пароль — от 8 символов' });
    tx(() => {
      db.prepare('UPDATE users SET pass = ? WHERE id = ?').run(hashPassword(pw), r.user_id);
      db.prepare('UPDATE password_resets SET used_at = ? WHERE token_hash = ?').run(Date.now(), sha256(token));
      db.prepare('DELETE FROM password_resets WHERE user_id = ? AND used_at IS NULL').run(r.user_id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(r.user_id); // выходим везде: вдруг пароль утёк
    });
    startSession(req, res, r.user_id);
    notify(`🔐 <b>Пароль сменён по ссылке из письма</b>: ${uid(r.user_id)}`);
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
    notify(`🔑 <b>Вход</b>: ${uid(u.id)}`);
    return send(res, 200, { ok: true });
  }

  // Уведомления в браузере
  if (route === 'GET /api/push/key') return send(res, 200, { key: push.publicKey, on: user ? push.hasSubs(user.id) : false });
  if (route === 'POST /api/push/subscribe') {
    if (!user) return needAuth();
    if (limited(`push:${user.id}`, 20, 36e5)) return tooMany(res);
    const err = push.subscribe(user.id, body.subscription);
    if (err) return send(res, 400, { error: err });
    push.notifyUser(user.id, { title: 'Уведомления включены ✓', body: 'Напишем, когда тебе помогут, откроется вывод или придёт выплата', url: '/#/me', tag: 'hello' });
    return send(res, 200, { ok: true });
  }
  if (route === 'POST /api/push/unsubscribe') {
    if (!user) return needAuth();
    push.unsubscribe(user.id, body.endpoint);
    return send(res, 200, { ok: true });
  }

  if (route === 'POST /api/logout') {
    const token = parseCookies(req).sid;
    if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
    addCookie(res, cookie('sid', '', 0));
    return send(res, 200, { ok: true });
  }

  if (route === 'GET /api/me') {
    const cfg = { fee: POST_FEE, minPay: MIN_PAY, verifyPrice: VERIFY_ON ? VERIFY_PRICE : null, threadsPrice: VERIFY_ON ? THREADS_PRICE : null, publishPrice: VERIFY_ON ? PUBLISH_PRICE : null, paidPost: PAID_POST, tip: VERIFY_ON ? { min: TIP_MIN, max: TIP_MAX, email: !!TBANK.taxation } : null, mailOn: mail.enabled(), goal: dayGoal() };
    if (!user) {
      let gid = guestIdOf(req);
      if (!gid) { gid = crypto.randomBytes(16).toString('hex'); addCookie(res, cookie('gid', gid, 365 * 86400)); } // чтобы выбранный долг не менялся
      const mineIds = gid ? db.prepare('SELECT user_id FROM guest_links WHERE gid = ?').all(gid).map((r) => r.user_id) : [];
      return send(res, 200, { user: null, ...cfg, entryId: entryDebt(0, gid)?.id || null, credit: creditOf(null, gid), mineIds });
    }
    const open = openDebtOf(user.id);
    return send(res, 200, { user: { id: user.id, name: user.name, openDebt: open ? open.id : null, admin: isAdmin(user) || undefined,
      canPost: !open && (!!unusedFee(user.id) || (!PAID_POST && nobodyToHelp(user.id))) }, ...cfg, entryId: entryDebt(user.id)?.id || null, credit: creditOf(user.id) });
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
    if (body.consentPublic !== true) return send(res, 400, { error: 'Нужно согласие на публикацию данных о долге' });
    if (body.truth !== true) return send(res, 400, { error: 'Подтверди, что тебе есть 18 и история правдива' });
    const card = cleanCard(body.card);
    if (!card) return send(res, 400, { error: 'Проверь номер карты — на неё будут приходить переводы' });
    if (body.cardPublic !== true) return send(res, 400, { error: 'Нужно согласие показывать номер карты на странице долга' });
    const id = tx(() => {
      if (db.prepare('SELECT COUNT(*) AS c FROM debts WHERE user_id = ? AND paid < amount').get(user.id).c >= MAX_OPEN_DEBTS) return -1;
      const fee = unusedFee(user.id);
      if (!fee && (PAID_POST || !nobodyToHelp(user.id))) return null;
      const r = db.prepare('INSERT INTO debts (user_id, title, story, amount, card, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(user.id, title, story, amount, card, Date.now());
      if (fee) db.prepare('UPDATE fees SET used_by_debt = ? WHERE id = ? AND used_by_debt IS NULL').run(r.lastInsertRowid, fee.id);
      return Number(r.lastInsertRowid);
    });
    if (id === -1) return send(res, 400, { error: 'У тебя уже есть открытый долг. Новый можно выложить, когда этот закроется (или удали его, пока нет пополнений)' });
    if (!id) return send(res, 402, { error: PAID_POST ? `Сначала оплати публикацию — ${PUBLISH_PRICE} ₽` : `Сначала помоги любому чужому долгу от ${POST_FEE} ₽ — и сможешь выложить свой` });
    logConsent(req, user.id, ['public', 'truth', 'card_public'], id);
    indexNow(`/d/${id}`, `/p/${user.id}`, (() => { const t = debtTopic({ title, story }); return t && `/tema/${t.slug}`; })());
    notify(`📝 <b>Новый долг №${id}</b> на ${rubTg(amount)} ₽\n«${tgEsc(title)}» · ${uid(user.id)}\n${PUBLIC_URL}/d/${id}`);
    return send(res, 200, { id });
  }

  // Следующий открытый долг после id (по кругу); свои долги в ленте не показываем
  if (route === 'GET /api/debts/next') {
    const after = toInt(url.searchParams.get('after')) || 0;
    const uid = user ? user.id : 0;
    const d = db.prepare(`${DEBT_SELECT} WHERE ${OPEN} AND d.user_id != ? AND d.id > ? ORDER BY d.id LIMIT 1`).get(uid, after)
      || db.prepare(`${DEBT_SELECT} WHERE ${OPEN} AND d.user_id != ? ORDER BY d.id LIMIT 1`).get(uid)
      || db.prepare(`${DEBT_SELECT} WHERE ${OPEN} ORDER BY d.id LIMIT 1`).get(); // чужих нет — покажем хотя бы свой
    return send(res, 200, { debt: d || null });
  }

  if (route === 'GET /api/debts/random') {
    if(url.searchParams.get('deck')==='1'){
      const seen=[...new Set(String(url.searchParams.get('seen')||'').slice(0,1600).split(',').filter(x=>/^\d{1,12}$/.test(x)).map(Number))].slice(0,100);
      const args=[user?.id||0,...seen],where=seen.length?'AND d.id NOT IN ('+seen.map(()=>'?').join(',')+')':'';
      const pick=db.prepare(`SELECT d.id FROM debts d JOIN users u ON u.id=d.user_id WHERE ${PUBLIC_OPEN} AND u.deleted_at IS NULL AND d.user_id != ? ${where}
        ORDER BY RANDOM() LIMIT 1`).get(...args);
      const d=pick?publicDebt(pick.id):null;
      return send(res,200,{debt:d||null});
    }
    const exclude = toInt(url.searchParams.get('exclude')) || 0;
    const uid = user ? user.id : 0;
    const d = db.prepare(`${DEBT_SELECT} WHERE ${OPEN} AND d.user_id != ? AND d.id != ? ORDER BY RANDOM() LIMIT 1`).get(uid, exclude)
      || db.prepare(`${DEBT_SELECT} WHERE ${OPEN} AND d.user_id != ? ORDER BY RANDOM() LIMIT 1`).get(uid)
      || db.prepare(`${DEBT_SELECT} WHERE ${OPEN} ORDER BY RANDOM() LIMIT 1`).get();
    return send(res, 200, { debt: d || null });
  }

  if (route === 'POST /api/ping') {
    const id = String(body.id || '');
    if (/^[a-f0-9]{16,32}$/.test(id) && (online.has(id) || online.size < 100_000)) {
      const now = Date.now();
      online.set(id, now);
      if (!isAdmin(user) && !PING_BOT_UA.test(String(req.headers['user-agent'] || ''))) {
        try { traffic.record(id, now); } catch (err) { console.error('traffic:', err.message); }
      }
    }
    return send(res, 200, { online: onlineCount() });
  }
  if (route === 'GET /api/online') return send(res, 200, { online: onlineCount() });

  if (route === 'GET /api/stats') {
    const s = db.prepare(`SELECT COALESCE(SUM(MIN(paid, amount)),0) AS paid,
      COALESCE(SUM(CASE WHEN paid >= amount THEN 1 ELSE 0 END),0) AS closed FROM debts`).get();
    if (url.searchParams.get('full') !== '1') return send(res, 200, s);
    return send(res, 200, { ...s, ...fullStats() });
  }

  if (route === 'GET /api/my') {
    if (!user) return needAuth();
    const debts = db.prepare(`${DEBT_SELECT} WHERE d.user_id = ? ORDER BY d.id DESC`).all(user.id);
    const given = db.prepare('SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE user_id = ?').get(user.id).s;
    const helpCount=db.prepare('SELECT COUNT(*) AS c FROM payments WHERE user_id=?').get(user.id).c;
    return send(res, 200, { debts, given, helpCount, now: Date.now() });
  }

  if (route === 'GET /api/my/help') {
    if(!user)return needAuth();
    const limit=12,total=db.prepare('SELECT COUNT(*) AS c FROM payments WHERE user_id=?').get(user.id).c;
    const page=Math.max(0,Math.min(Math.max(0,Math.ceil(total/limit)-1),toInt(url.searchParams.get('page'))||0));
    const visible="d.hidden=0 AND d.card IS NOT NULL AND u.deleted_at IS NULL"+" AND u.email NOT LIKE 'demo%@vnol.local'";
    const rows=db.prepare(`SELECT p.amount,p.created_at,
      CASE WHEN ${visible} THEN d.id ELSE NULL END AS debtId,
      CASE WHEN ${visible} THEN d.title ELSE NULL END AS title
      FROM payments p JOIN debts d ON d.id=p.debt_id JOIN users u ON u.id=d.user_id
      WHERE p.user_id=? ORDER BY p.created_at DESC,p.id DESC LIMIT ? OFFSET ?`).all(user.id,limit,page*limit);
    return send(res,200,{rows,total,limit,page});
  }

  let m;
  if (req.method === 'GET' && (m = url.pathname.match(/^\/api\/debts\/(\d{1,12})$/))) {
    const d = visibleDebt(Number(m[1]), user);
    if (d && user && d.user_id === user.id) Object.assign(d, db.prepare('SELECT verify_state, verify_note FROM debts WHERE id = ?').get(d.id), { vdocs: vdocIds(d.id) }); // отказ видит только автор
    if (d) { const g = dayGoal(); if (g && g.id === d.id) d.goal = g; d.topic = topicRef(debtTopic(d)); }
    return d ? send(res, 200, { debt: d }) : send(res, 404, { error: 'Нет такого долга' });
  }

  // Чек о переводе на карту автора (PDF). Проверяется сразу; прошёл — помощь засчитана.
  if (req.method === 'POST' && (m = url.pathname.match(/^\/api\/debts\/(\d{1,12})\/receipt$/))) {
    if (limited(`rc:${ip}`, 20, 36e5) || (user && limited(`rc:u${user.id}`, 20, 36e5))) return tooMany(res);
    let guestId = null;
    if (!user) {
      guestId = guestIdOf(req);
      if (!guestId) { guestId = crypto.randomBytes(16).toString('hex'); addCookie(res, cookie('gid', guestId, 365 * 86400)); }
    }
    const d = db.prepare('SELECT * FROM debts WHERE id = ?').get(Number(m[1]));
    if (!d || d.hidden) return send(res, 404, { error: 'Нет такого долга' });
    if ((user && d.user_id === user.id) || (!user && db.prepare('SELECT 1 FROM guest_links WHERE gid = ? AND user_id = ?').get(guestId, d.user_id))) {
      return send(res, 400, { error: 'Свой долг пополнить нельзя' });
    }
    if (!d.card) return send(res, 400, { error: 'Автор ещё не указал карту для переводов' });
    const left = d.amount - d.paid;
    if (left <= 0) return send(res, 400, { error: 'Этот долг уже в ноль' });
    const w = cleanWish(body.wish);
    if (w.error) return send(res, 400, { error: w.error });
    const pdf = typeof body.pdf === 'string' ? Buffer.from(body.pdf.replace(/^data:[^,]*,/, ''), 'base64') : null;
    if (!pdf || pdf.length < 100) return send(res, 400, { error: 'Прикрепи чек перевода — PDF или скриншот' });
    if (pdf.length > MAX_RECEIPT) return send(res, 400, { error: 'Файл больше 3 МБ — это точно чек?' });
    const sha = crypto.createHash('sha256').update(pdf).digest('hex');
    if (db.prepare('SELECT 1 FROM receipts WHERE sha = ?').get(sha)) return send(res, 409, { error: 'Этот чек уже засчитан' });
    const img = imageKind(pdf);
    const mime = img || (pdf.subarray(0, 1024).includes('%PDF') ? 'application/pdf' : null);
    if (!mime) return send(res, 400, { error: 'Не похоже на чек: нужен PDF из приложения банка или скриншот (JPG, PNG, HEIC)' });
    // Автомодерация: явное противоречие — отказ; не разобрали — засчитываем, но в очередь админу
    const last4 = d.card.slice(-4);
    let r; try { r = moderateReceipt(pdf, { last4, notBefore: d.created_at, maxDays: RECEIPT_MAX_DAYS, kind: img ? 'image' : 'pdf' }); } catch (e) { r = { verdict: 'flag', reason: 'Ошибка разбора: ' + e.message }; }
    if (r.verdict === 'reject') {
      notify(`🧾 <b>Чек отклонён</b> · долг №${d.id}\n${tgEsc(r.reason)}`);
      return send(res, 400, { error: r.reason });
    }
    const asked = toInt(body.amount);
    // Сумма: если указанная есть среди сумм в чеке — берём её; иначе сумма из чека главнее (указал больше — засчитываем по чеку)
    const inReceipt = (r.amounts || []).includes(asked);
    const feeTotal = r.withFee && asked === r.withFee; // указал «итого» с комиссией банка — автору пришла сумма без неё
    let sum = feeTotal ? r.amount : asked > 0 && inReceipt ? asked : r.amount ? (asked > 0 ? Math.min(asked, r.amount) : r.amount) : asked > 0 ? asked : 0;
    if (asked > 0 && r.verdict === 'ok' && !inReceipt && !feeTotal && r.amount !== asked) { r.verdict = 'flag'; r.reason = `Указано ${asked} ₽, а в чеке такой суммы нет — засчитано ${sum} ₽`; }
    if (!sum) return send(res, 400, { error: 'Укажи, сколько ты перевёл' });
    if (sum < MIN_PAY) return send(res, 400, { error: `Минимум ${MIN_PAY} ₽` });
    if (sum > 10_000_000) return send(res, 400, { error: 'Проверь сумму' });
    const opKey = r.opId ? `${last4}|${r.opId}` : null;
    let fingerprint = r.fingerprint || `sha:${sha}`;
    // Тот же номер операции — точно повтор (отказ). Совпали только карта и время — похоже на повтор, но может быть и другой человек: в очередь
    if (r.fingerprint && db.prepare('SELECT 1 FROM receipts WHERE fingerprint = ?').get(r.fingerprint)) {
      fingerprint = `${r.fingerprint}#${sha.slice(0, 12)}`;
      r.verdict = 'flag'; r.reason = (r.reason ? r.reason + '; ' : 'Проверить: ') + 'похожий перевод (та же карта и время) уже засчитан';
    }
    const flagged = r.verdict === 'flag';
    const amount = Math.min(sum, left);
    const invId = tx(() => {
      if (db.prepare('SELECT 1 FROM receipts WHERE sha = ? OR fingerprint = ? OR (op_key IS NOT NULL AND op_key = ?)').get(sha, fingerprint, opKey)) return null;
      const id = newInvoice(user, guestId, d, amount, w.wish);
      if (refUser(parseCookies(req).ref) === d.user_id) db.prepare('UPDATE invoices SET ref = 1 WHERE id = ?').run(id);
      db.prepare('INSERT INTO receipts (debt_id, invoice_id, sha, op_key, fingerprint, amount, paid_at, created_at, status, reason, pdf, asked, mime) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(d.id, id, sha, opKey, fingerprint, sum, r.at ?? null, Date.now(), flagged ? 'flag' : 'ok', r.reason || null, pdf, asked > 0 ? asked : null, mime);
      return id;
    });
    if (!invId) return send(res, 409, { error: 'Этот перевод уже засчитан' });
    settleInvoice(invId);
    if (flagged) notify(`⚠️ <b>Чек на проверку</b> · долг №${d.id} · +${rubTg(amount)} ₽\n${tgEsc(r.reason)}\nАдминка: ${PUBLIC_URL}/#/admin`);
    const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invId);
    return send(res, 200, { debt: publicDebt(d.id), paid: amount, receiptAmount: r.amount || null, receiptStatus: flagged ? 'flag' : 'ok', earnedPost: earnedBy(inv), credit: creditOf(user?.id, guestId), guest: !user });
  }


  // История своей помощи для карточек шеринга: только владелец аккаунта или
  // незарегистрированный отправитель с текущей cookie gid. Не отдаём чек,
  // имя автора, номер карты или номер операции.
  if (req.method === 'GET' && (m = url.pathname.match(/^\/api\/debts\/(\d{1,12})\/my-help$/))) {
    const gid = !user && guestIdOf(req);
    if (!user && !gid) return send(res, 200, { receipts: [] });
    const where = user ? 'i.user_id = ?' : 'i.user_id IS NULL AND i.guest_id = ?';
    const receipts = db.prepare(`SELECT r.id, r.status, i.amount, r.created_at AS createdAt
        FROM receipts r JOIN invoices i ON i.id = r.invoice_id
        WHERE r.debt_id = ? AND ${where}
        ORDER BY r.id DESC LIMIT 20`).all(Number(m[1]), user ? user.id : gid);
    return send(res, 200, { receipts });
  }

  // Автор сам решает публиковать прогресс и ссылку на свой публичный долг.
  // Спорные зачисления уже видны на сайте, но не выдаём их за проверенную помощь.
  if (req.method === 'GET' && (m = url.pathname.match(/^\/api\/debts\/(\d{1,12})\/share-progress$/))) {
    const d = user && db.prepare('SELECT id, user_id, amount, paid, orig_amount, closed_early_at FROM debts WHERE id = ? AND user_id = ? AND hidden = 0').get(Number(m[1]), user.id);
    if (!d) return send(res, 404, { error: 'Не найдено' });
    const pending = db.prepare("SELECT COALESCE(SUM(p.amount),0) AS sum FROM payments p JOIN receipts r ON r.invoice_id = p.invoice_id WHERE p.debt_id = ? AND r.status = 'flag'").get(d.id).sum;
    const amount = d.closed_early_at && d.orig_amount ? d.orig_amount : d.amount;
    return send(res, 200, { progress: { id: d.id, amount, paid: Math.min(amount, Math.max(0, d.paid - pending)), pending,
      closedEarly: !!d.closed_early_at, referral: refCode(user.id) } });
  }

  // Карта для переводов: указать / сменить (только автор, с паролем)
  if (req.method === 'POST' && (m = url.pathname.match(/^\/api\/debts\/(\d{1,12})\/card$/))) {
    if (!user) return needAuth();
    if (limited(`card:${user.id}`, 10, 36e5)) return tooMany(res);
    const d = db.prepare('SELECT * FROM debts WHERE id = ?').get(Number(m[1]));
    if (!d || d.user_id !== user.id) return send(res, 404, { error: 'Нет такого долга' });
    const u = db.prepare('SELECT pass FROM users WHERE id = ?').get(user.id);
    const pw = typeof body.password === 'string' ? body.password.slice(0, 128) : '';
    if (!checkPassword(pw, u.pass)) return send(res, 403, { error: 'Неверный пароль' });
    const card = cleanCard(body.card);
    if (!card) return send(res, 400, { error: 'Проверь номер карты' });
    if (body.cardPublic !== true) return send(res, 400, { error: 'Нужно согласие показывать номер карты на странице долга' });
    db.prepare('UPDATE debts SET card = ?, verified_at = NULL WHERE id = ?').run(card, d.id); // новую карту надо проверить заново
    logConsent(req, user.id, ['card_public'], d.id);
    notify(`💳 <b>Карта для переводов ${d.card ? 'изменена' : 'указана'}</b> · долг №${d.id} · ${uid(user.id)}`);
    return send(res, 200, { debt: publicDebt(d.id) });
  }

  // Удалить свой долг — только пока по нему нет ни одного пополнения. Право на публикацию возвращается.
  if (req.method === 'POST' && (m = url.pathname.match(/^\/api\/debts\/(\d{1,12})\/delete$/))) {
    if (!user) return needAuth();
    if (limited(`del:${user.id}`, 10, 36e5)) return tooMany(res);
    const r = tx(() => {
      const d = db.prepare('SELECT * FROM debts WHERE id = ?').get(Number(m[1]));
      if (!d || d.user_id !== user.id) return { s: 404, error: 'Нет такого долга' };
      if (d.paid > 0 || db.prepare('SELECT 1 FROM payments WHERE debt_id = ? LIMIT 1').get(d.id)) return { s: 400, error: 'По долгу уже есть пополнения — удалить нельзя' };
      if (db.prepare("SELECT 1 FROM invoices WHERE debt_id = ? AND status = 'new' AND created_at > ? LIMIT 1").get(d.id, Date.now() - 6 * 36e5)) {
        return { s: 409, error: 'Кто-то прямо сейчас оплачивает этот долг — попробуй позже' };
      }
      db.prepare('UPDATE fees SET used_by_debt = NULL WHERE used_by_debt = ?').run(d.id);
      db.prepare('DELETE FROM reports WHERE debt_id = ?').run(d.id);
      db.prepare('DELETE FROM proofs WHERE debt_id = ?').run(d.id);
      db.prepare('DELETE FROM done_photos WHERE debt_id = ?').run(d.id);
      db.prepare('DELETE FROM vdocs WHERE debt_id = ?').run(d.id);
      db.prepare('DELETE FROM invoices WHERE debt_id = ?').run(d.id);
      db.prepare('DELETE FROM debts WHERE id = ?').run(d.id);
      return { s: 200, d };
    });
    if (r.s !== 200) return send(res, r.s, { error: r.error });
    notify(`🗑 <b>Долг №${r.d.id} удалён</b> автором\n«${tgEsc(r.d.title)}» · ${uid(user.id)}`);
    return send(res, 200, { ok: true });
  }

  // Бейдж профиля Threads на странице долга: платно один раз на долг, потом ник можно менять бесплатно
  if (req.method === 'POST' && (m = url.pathname.match(/^\/api\/debts\/(\d{1,12})\/threads$/))) {
    if (!user) return needAuth();
    if (limited(`threads:${user.id}`, 20, 36e5)) return tooMany(res);
    const d = db.prepare('SELECT * FROM debts WHERE id = ?').get(Number(m[1]));
    if (!d || d.user_id !== user.id) return send(res, 404, { error: 'Нет такого долга' });
    if (d.threads && body.remove === true) { db.prepare('UPDATE debts SET threads = ? WHERE id = ?').run('', d.id); return send(res, 200, { debt: publicDebt(d.id) }); }
    const nick = cleanThreads(body.nick);
    if (!nick) return send(res, 400, { error: 'Укажи ник в Threads — например, @vnol.app или ссылку на профиль' });
    if (d.threads !== null) { // уже оплачено — смена ника бесплатно
      db.prepare('UPDATE debts SET threads = ? WHERE id = ?').run(nick, d.id);
      notify(`🧵 <b>Бейдж Threads изменён</b> у долга №${d.id}: @${tgEsc(nick)} · ${uid(user.id)}`);
      return send(res, 200, { debt: publicDebt(d.id) });
    }
    if (!VERIFY_ON) return send(res, 503, { error: 'Оплата пока недоступна' });
    if (d.hidden) return send(res, 400, { error: 'Долг скрыт' });
    const email = db.prepare('SELECT email FROM users WHERE id = ?').get(user.id)?.email;
    const amount = THREADS_PRICE * 100;
    const orderId = `t${Date.now().toString(36)}${crypto.randomBytes(4).toString('hex')}`;
    const desc = `Бейдж профиля Threads на странице долга №${d.id}`;
    const init = { Amount: amount, OrderId: orderId, Description: desc,
      NotificationURL: `${PUBLIC_URL}/api/pay/tbank`, SuccessURL: `${PUBLIC_URL}/d/${d.id}?pay=threads`, FailURL: `${PUBLIC_URL}/d/${d.id}?pay=fail` };
    const withReceipt = TBANK.taxation && email ? { Receipt: { Email: email, Taxation: TBANK.taxation,
      Items: [{ Name: desc, Price: amount, Quantity: 1, Amount: amount, Tax: 'none', PaymentMethod: 'full_payment', PaymentObject: 'service' }] } } : {};
    db.prepare("INSERT INTO promos (order_id, debt_id, user_id, kind, amount, meta, created_at) VALUES (?, ?, ?, 'threads', ?, ?, ?)").run(orderId, d.id, user.id, amount, nick, Date.now());
    const r = await tbank('Init', { ...init, ...withReceipt });
    if (!r?.Success || !r.PaymentURL) {
      db.prepare("UPDATE promos SET status = 'canceled', bank_status = ? WHERE order_id = ?").run(String(r?.ErrorCode || 'net'), orderId);
      if (r) console.error('tbank init', r.ErrorCode, r.Message, r.Details);
      return send(res, 502, { error: 'Банк не ответил — попробуй ещё раз чуть позже' });
    }
    db.prepare('UPDATE promos SET payment_id = ? WHERE order_id = ?').run(String(r.PaymentId), orderId);
    return send(res, 200, { url: r.PaymentURL });
  }

  // Проверка долга администрацией: автор оплачивает — получает ссылку на страницу оплаты Т-Банка
  if (req.method === 'POST' && (m = url.pathname.match(/^\/api\/debts\/(\d{1,12})\/verify$/))) {
    if (!VERIFY_ON) return send(res, 503, { error: 'Проверка пока недоступна' });
    if (!user) return needAuth();
    if (limited(`verify:${user.id}`, 10, 36e5)) return tooMany(res);
    const d = db.prepare('SELECT * FROM debts WHERE id = ?').get(Number(m[1]));
    if (!d || d.user_id !== user.id) return send(res, 404, { error: 'Нет такого долга' });
    if (d.verified_at) return send(res, 400, { error: 'Долг уже проверен' });
    if (d.verify_state === 'pending') return send(res, 400, { error: 'Долг уже на проверке' });
    if (d.hidden || !d.card || d.paid >= d.amount) return send(res, 400, { error: 'Проверить можно открытый долг с картой' });
    if (!vdocIds(d.id).length) return send(res, 400, { error: 'Сначала приложи данные для проверки' });
    db.prepare('UPDATE debts SET verify_comment = ? WHERE id = ?').run(cleanText(body.comment, 1000) || null, d.id);
    const email = db.prepare('SELECT email FROM users WHERE id = ?').get(user.id)?.email;
    const amount = VERIFY_PRICE * 100;
    const orderId = `v${Date.now().toString(36)}${crypto.randomBytes(4).toString('hex')}`;
    const desc = `Проверка долга №${d.id} администрацией`;
    const init = { Amount: amount, OrderId: orderId, Description: desc,
      NotificationURL: `${PUBLIC_URL}/api/pay/tbank`, SuccessURL: `${PUBLIC_URL}/d/${d.id}?pay=ok`, FailURL: `${PUBLIC_URL}/d/${d.id}?pay=fail` };
    // Чек 54-ФЗ — вложенный объект, в подпись не входит
    const withReceipt = TBANK.taxation && email ? { Receipt: { Email: email, Taxation: TBANK.taxation,
      Items: [{ Name: desc, Price: amount, Quantity: 1, Amount: amount, Tax: 'none', PaymentMethod: 'full_payment', PaymentObject: 'service' }] } } : {};
    db.prepare("INSERT INTO promos (order_id, debt_id, user_id, kind, amount, created_at) VALUES (?, ?, ?, 'verify', ?, ?)").run(orderId, d.id, user.id, amount, Date.now());
    const r = await tbank('Init', { ...init, ...withReceipt });
    if (!r?.Success || !r.PaymentURL) {
      db.prepare("UPDATE promos SET status = 'canceled', bank_status = ? WHERE order_id = ?").run(String(r?.ErrorCode || 'net'), orderId);
      if (r) console.error('tbank init', r.ErrorCode, r.Message, r.Details);
      return send(res, 502, { error: 'Банк не ответил — попробуй ещё раз чуть позже' });
    }
    db.prepare('UPDATE promos SET payment_id = ? WHERE order_id = ?').run(String(r.PaymentId), orderId);
    return send(res, 200, { url: r.PaymentURL });
  }

  // Данные для проверки: загрузить / удалить (автор, пока долг не на проверке), посмотреть (автор и админ)
  if (req.method === 'POST' && (m = url.pathname.match(/^\/api\/debts\/(\d{1,12})\/vdocs$/))) {
    if (!user) return needAuth();
    if (limited(`vdoc:${user.id}`, 30, 36e5)) return tooMany(res);
    const d = db.prepare('SELECT * FROM debts WHERE id = ?').get(Number(m[1]));
    if (!d || d.user_id !== user.id) return send(res, 404, { error: 'Нет такого долга' });
    if (d.verify_state === 'pending' || d.verified_at) return send(res, 400, { error: 'Долг уже на проверке или проверен' });
    const buf = typeof body.file === 'string' ? Buffer.from(body.file.replace(/^data:[^,]*,/, ''), 'base64') : null;
    if (!buf || buf.length < 100) return send(res, 400, { error: 'Прикрепи файл' });
    if (buf.length > MAX_VDOC) return send(res, 400, { error: 'Файл больше 3 МБ' });
    const mime = buf.subarray(0, 5).toString('latin1') === '%PDF-' ? 'application/pdf' : imageKind(buf);
    if (!VDOC_MIME.includes(mime)) return send(res, 400, { error: 'Нужна картинка или PDF' });
    const ok = tx(() => {
      if (vdocIds(d.id).length >= MAX_VDOCS) return false;
      db.prepare('INSERT INTO vdocs (debt_id, mime, data, created_at) VALUES (?, ?, ?, ?)').run(d.id, mime, buf, Date.now());
      return true;
    });
    if (!ok) return send(res, 400, { error: `Не больше ${MAX_VDOCS} файлов` });
    return send(res, 200, { vdocs: vdocIds(d.id) });
  }
  if (req.method === 'POST' && (m = url.pathname.match(/^\/api\/vdocs\/(\d{1,12})\/delete$/))) {
    if (!user) return needAuth();
    const v = db.prepare('SELECT v.id, v.debt_id, d.user_id, d.verify_state FROM vdocs v JOIN debts d ON d.id = v.debt_id WHERE v.id = ?').get(Number(m[1]));
    if (!v || v.user_id !== user.id) return send(res, 404, { error: 'Не найдено' });
    if (v.verify_state === 'pending') return send(res, 400, { error: 'Долг на проверке — файлы уже у модератора' });
    db.prepare('DELETE FROM vdocs WHERE id = ?').run(v.id);
    return send(res, 200, { vdocs: vdocIds(v.debt_id) });
  }
  if (req.method === 'GET' && (m = url.pathname.match(/^\/api\/vdocs\/(\d{1,12})$/))) {
    const v = user && db.prepare('SELECT v.*, d.user_id FROM vdocs v JOIN debts d ON d.id = v.debt_id WHERE v.id = ?').get(Number(m[1]));
    if (!v || !VDOC_MIME.includes(v.mime) || (v.user_id !== user.id && !isAdmin(user))) return send(res, 404, { error: 'Не найдено' });
    res.writeHead(200, { 'Content-Type': v.mime, 'Content-Length': v.data.length, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store',
      'Content-Security-Policy': "sandbox; default-src 'none'", 'Cross-Origin-Resource-Policy': 'same-origin',
      ...(v.mime === 'application/pdf' ? { 'Content-Disposition': `attachment; filename="debt-${v.debt_id}-${v.id}.pdf"` } : {}) });
    return res.end(v.data);
  }

  // Платная публикация: оплатить право выложить долг
  // Чаевые сайту после перевода: по желанию, сумма от 10 до 5000 ₽, оплата через эквайринг Т-Банка
  if (route === 'POST /api/tip') {
    if (!VERIFY_ON) return send(res, 503, { error: 'Оплата пока недоступна' });
    if (limited(`tip:${ip}`, 10, 36e5)) return tooMany(res);
    const rubles = toInt(body.amount);
    if (!(rubles >= TIP_MIN && rubles <= TIP_MAX)) return send(res, 400, { error: `Сумма от ${TIP_MIN} до ${TIP_MAX} ₽` });
    const d = db.prepare('SELECT id, hidden FROM debts WHERE id = ?').get(toInt(body.debtId));
    const debtId = d && !d.hidden ? d.id : 0;
    let email = user ? db.prepare('SELECT email FROM users WHERE id = ?').get(user.id)?.email : String(body.email || '').trim().toLowerCase().slice(0, 200);
    if (!user && email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return send(res, 400, { error: 'Проверь почту для чека' });
    if (TBANK.taxation && !email) return send(res, 400, { error: 'Укажи почту — пришлём чек' });
    const amount = rubles * 100;
    const orderId = `g${Date.now().toString(36)}${crypto.randomBytes(4).toString('hex')}`;
    const desc = 'Добровольная поддержка сайта «в ноль.»';
    const back = debtId ? `${PUBLIC_URL}/d/${debtId}` : `${PUBLIC_URL}/`;
    const withReceipt = TBANK.taxation && email ? { Receipt: { Email: email, Taxation: TBANK.taxation,
      Items: [{ Name: desc, Price: amount, Quantity: 1, Amount: amount, Tax: 'none', PaymentMethod: 'full_payment', PaymentObject: 'service' }] } } : {};
    db.prepare("INSERT INTO promos (order_id, debt_id, user_id, kind, amount, created_at) VALUES (?, ?, ?, 'tip', ?, ?)").run(orderId, debtId, user ? user.id : 0, amount, Date.now());
    const r = await tbank('Init', { Amount: amount, OrderId: orderId, Description: desc,
      NotificationURL: `${PUBLIC_URL}/api/pay/tbank`, SuccessURL: `${back}?pay=tip`, FailURL: `${back}?pay=fail`, ...withReceipt });
    if (!r?.Success || !r.PaymentURL) {
      db.prepare("UPDATE promos SET status = 'canceled', bank_status = ? WHERE order_id = ?").run(String(r?.ErrorCode || 'net'), orderId);
      if (r) console.error('tbank init', r.ErrorCode, r.Message, r.Details);
      return send(res, 502, { error: 'Банк не ответил — попробуй ещё раз чуть позже' });
    }
    db.prepare('UPDATE promos SET payment_id = ? WHERE order_id = ?').run(String(r.PaymentId), orderId);
    return send(res, 200, { url: r.PaymentURL });
  }

  if (route === 'POST /api/publish/pay') {
    if (!VERIFY_ON) return send(res, 503, { error: 'Оплата пока недоступна' });
    if (!user) return needAuth();
    if (limited(`pubpay:${user.id}`, 10, 36e5)) return tooMany(res);
    if (openDebtOf(user.id)) return send(res, 400, { error: 'У тебя уже есть открытый долг' });
    if (unusedFee(user.id)) return send(res, 400, { error: 'Ты уже можешь выложить долг — оплачивать не нужно' });
    const email = db.prepare('SELECT email FROM users WHERE id = ?').get(user.id)?.email;
    const amount = PUBLISH_PRICE * 100;
    const orderId = `p${Date.now().toString(36)}${crypto.randomBytes(4).toString('hex')}`;
    const desc = 'Публикация долга на сайте «в ноль.»';
    const withReceipt = TBANK.taxation && email ? { Receipt: { Email: email, Taxation: TBANK.taxation,
      Items: [{ Name: desc, Price: amount, Quantity: 1, Amount: amount, Tax: 'none', PaymentMethod: 'full_payment', PaymentObject: 'service' }] } } : {};
    db.prepare("INSERT INTO promos (order_id, debt_id, user_id, kind, amount, created_at) VALUES (?, 0, ?, 'post', ?, ?)").run(orderId, user.id, amount, Date.now());
    const r = await tbank('Init', { Amount: amount, OrderId: orderId, Description: desc,
      NotificationURL: `${PUBLIC_URL}/api/pay/tbank`, SuccessURL: `${PUBLIC_URL}/?pay=post`, FailURL: `${PUBLIC_URL}/?pay=fail`, ...withReceipt });
    if (!r?.Success || !r.PaymentURL) {
      db.prepare("UPDATE promos SET status = 'canceled', bank_status = ? WHERE order_id = ?").run(String(r?.ErrorCode || 'net'), orderId);
      if (r) console.error('tbank init', r.ErrorCode, r.Message, r.Details);
      return send(res, 502, { error: 'Банк не ответил — попробуй ещё раз чуть позже' });
    }
    db.prepare('UPDATE promos SET payment_id = ? WHERE order_id = ?').run(String(r.PaymentId), orderId);
    return send(res, 200, { url: r.PaymentURL });
  }

  // «Важная помощь»: кандидаты — проверенные открытые долги; первый — тот, за кого больше всего голосов
  // (при равенстве — кому осталось собрать меньше всего)
  if (route === 'GET /api/important') {
    const rows = db.prepare(`SELECT d.id, d.title, substr(d.story, 1, 400) AS story, d.amount, MIN(d.paid, d.amount) AS paid, d.created_at, d.verified_at, u.name AS author,
        (SELECT COUNT(*) FROM votes v WHERE v.debt_id = d.id) AS votes,
        (SELECT COUNT(DISTINCT COALESCE('u' || p.user_id, 'g' || p.guest_id)) FROM payments p WHERE p.debt_id = d.id) AS helpers
      FROM debts d JOIN users u ON u.id = d.user_id WHERE ${IMPORTANT_OK}
      ORDER BY votes DESC, (d.amount - MIN(d.paid, d.amount)) ASC, d.id LIMIT 30`).all();
    const voters = db.prepare(`SELECT COUNT(*) AS n FROM votes v JOIN debts d ON d.id = v.debt_id WHERE ${IMPORTANT_OK}`).get().n;
    const mine = user ? db.prepare('SELECT debt_id FROM votes WHERE user_id = ?').get(user.id)?.debt_id || null : null;
    const closed = db.prepare(`SELECT d.id, d.title, d.amount FROM debts d WHERE d.verified_at IS NOT NULL AND d.paid >= d.amount AND d.hidden = 0
      AND EXISTS (SELECT 1 FROM votes v WHERE v.debt_id = d.id) ORDER BY d.id DESC LIMIT 5`).all();
    return send(res, 200, { featured: rows[0] || null, candidates: rows, voters, mine, closed, goal: dayGoal(), now: Date.now() });
  }
  if (req.method === 'POST' && (m = url.pathname.match(/^\/api\/debts\/(\d{1,12})\/vote$/))) {
    if (!user) return needAuth();
    if (limited(`vote:${user.id}`, 30, 36e5)) return tooMany(res);
    const d = db.prepare(`SELECT d.* FROM debts d WHERE d.id = ? AND ${IMPORTANT_OK}`).get(Number(m[1]));
    if (!d) return send(res, 400, { error: 'Голосовать можно только за открытый проверенный долг' });
    if (d.user_id === user.id) return send(res, 400, { error: 'За свой долг голосовать нельзя' });
    const cur = db.prepare('SELECT debt_id FROM votes WHERE user_id = ?').get(user.id);
    if (cur && cur.debt_id === d.id) db.prepare('DELETE FROM votes WHERE user_id = ?').run(user.id); // повторное нажатие — снять голос
    else db.prepare('INSERT INTO votes (user_id, debt_id, created_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET debt_id = excluded.debt_id, created_at = excluded.created_at').run(user.id, d.id, Date.now());
    return send(res, 200, { mine: cur && cur.debt_id === d.id ? null : d.id });
  }

  // Все долги списком: сортировка по сумме, собранному, свежести; открытые или закрытые
  if (route === 'GET /api/debts') {
    const q = url.searchParams;
    const order = { amount: 'd.amount DESC, d.id DESC', paid: 'MIN(d.paid, d.amount) DESC, d.id DESC', new: 'd.id DESC', left: '(d.amount - MIN(d.paid, d.amount)) ASC, d.id DESC' }[q.get('sort')] || 'd.id DESC';
    const closed = q.get('status') === 'closed';
    const ord = closed ? order : '(d.verified_at IS NOT NULL) DESC, ' + order; // проверенные администрацией — выше
    const baseWhere = closed ? 'd.paid >= d.amount AND d.hidden = 0 AND d.card IS NOT NULL AND u.deleted_at IS NULL' + " AND u.email NOT LIKE 'demo%@vnol.local'" : PUBLIC_OPEN;
    const search=String(q.get('q')||'').trim().slice(0,80).toLowerCase();
    const where=baseWhere+(search?" AND instr(ulower(d.title || ' ' || d.story || ' ' || u.name),?) > 0":'');
    const params=search?[search]:[];
    const limit = Math.max(1,Math.min(20,toInt(q.get('limit'))||20)), offset = Math.max(0, Math.min(10_000, toInt(q.get('offset')) || 0));
    const rows = db.prepare(`SELECT d.id, d.title, substr(d.story, 1, 160) AS story, d.amount, MIN(d.paid, d.amount) AS paid, d.created_at, u.name AS author, d.verified_at,
        (SELECT COUNT(DISTINCT COALESCE('u' || p.user_id, 'g' || p.guest_id)) FROM payments p WHERE p.debt_id = d.id) AS helpers,
        (SELECT COUNT(*) FROM proofs pr WHERE pr.debt_id = d.id) AS proofs
      FROM debts d JOIN users u ON u.id = d.user_id WHERE ${where} ORDER BY ${ord} LIMIT ? OFFSET ?`).all(...params,limit + 1, offset);
    const total = db.prepare(`SELECT COUNT(*) AS c FROM debts d JOIN users u ON u.id=d.user_id WHERE ${where}`).get(...params).c;
    return send(res, 200, { debts: rows.slice(0, limit), more: rows.length > limit, total, now: Date.now() });
  }

  // Правка долга: только автор, пока нет ни одного пополнения и не прошло 24 часа с публикации
  if (req.method === 'POST' && (m = url.pathname.match(/^\/api\/debts\/(\d{1,12})\/edit$/))) {
    if (!user) return needAuth();
    if (limited(`edit:${user.id}`, 20, 36e5)) return tooMany(res);
    const d = db.prepare('SELECT * FROM debts WHERE id = ?').get(Number(m[1]));
    if (!d || d.user_id !== user.id) return send(res, 404, { error: 'Нет такого долга' });
    if (Date.now() - d.created_at > EDIT_WINDOW) return send(res, 400, { error: 'Править можно только в первые 24 часа после публикации' });
    if (d.paid > 0 || db.prepare('SELECT 1 FROM payments WHERE debt_id = ? LIMIT 1').get(d.id)) return send(res, 400, { error: 'По долгу уже есть пополнения — править нельзя' });
    if (db.prepare("SELECT 1 FROM invoices WHERE debt_id = ? AND status = 'new' AND created_at > ? LIMIT 1").get(d.id, Date.now() - 6 * 36e5)) return send(res, 409, { error: 'Кто-то прямо сейчас помогает этому долгу — править нельзя' });
    const title = cleanText(body.title, 80), story = cleanText(body.story, 1000), amount = toInt(body.amount);
    if (title.length < 3) return send(res, 400, { error: 'Напиши, что за долг' });
    if (story.length < 10) return send(res, 400, { error: 'Расскажи историю чуть подробнее' });
    if (!(amount >= 100 && amount <= MAX_DEBT)) return send(res, 400, { error: 'Сумма от 100 ₽ до 10 млн ₽' });
    if (title === d.title && story === d.story && amount === d.amount) return send(res, 200, { debt: publicDebt(d.id) });
    // проверка администрацией подтверждала старые данные — после правки галочку снимаем
    db.prepare('UPDATE debts SET title = ?, story = ?, amount = ?, edited_at = ?, verified_at = NULL WHERE id = ?').run(title, story, amount, Date.now(), d.id);
    indexNow(`/d/${d.id}`);
    notify(`✏️ <b>Долг №${d.id} изменён</b> автором · ${uid(user.id)}\n${d.amount !== amount ? `Сумма: ${rubTg(d.amount)} → ${rubTg(amount)} ₽\n` : ''}«${tgEsc(title)}»\n${PUBLIC_URL}/d/${d.id}`);
    return send(res, 200, { debt: publicDebt(d.id) });
  }

  // Досрочное закрытие: автор сам закрыл остаток (или долг списали) — сбор останавливается на собранной сумме
  if (req.method === 'POST' && (m = url.pathname.match(/^\/api\/debts\/(\d{1,12})\/close$/))) {
    if (!user) return needAuth();
    const r = tx(() => {
      const d = db.prepare('SELECT * FROM debts WHERE id = ?').get(Number(m[1]));
      if (!d || d.user_id !== user.id) return { s: 404, error: 'Нет такого долга' };
      if (d.paid >= d.amount) return { s: 400, error: 'Долг уже закрыт' };
      if (d.paid <= 0) return { s: 400, error: 'Пополнений ещё не было — такой долг можно просто удалить' };
      db.prepare('UPDATE debts SET orig_amount = amount, amount = paid, closed_early_at = ? WHERE id = ?').run(Date.now(), d.id);
      db.prepare('DELETE FROM votes WHERE debt_id = ?').run(d.id);
      return { s: 200, d };
    });
    if (r.s !== 200) return send(res, r.s, { error: r.error });
    indexNow(`/d/${r.d.id}`, `/p/${user.id}`);
    notify(`🏁 <b>Долг №${r.d.id} закрыт досрочно</b> на ${rubTg(r.d.paid)} из ${rubTg(r.d.amount)} ₽ · ${uid(user.id)}\n${PUBLIC_URL}/d/${r.d.id}`);
    return send(res, 200, { debt: publicDebt(r.d.id) });
  }

  // Отчёт о закрытии: автор закрытого долга рассказывает всем, что долг правда погашен (текст + до 4 фото)
  // Ссылка автора: переходы и помощь от пришедших по ней
  if (route === 'GET /api/me/refs') {
    if (!user) return needAuth();
    return send(res, 200, refStats(user.id));
  }

  if (req.method === 'POST' && (m = url.pathname.match(/^\/api\/debts\/(\d{1,12})\/done$/))) {
    if (!user) return needAuth();
    if (limited(`done:${user.id}`, 30, 36e5)) return tooMany(res);
    const d = db.prepare('SELECT * FROM debts WHERE id = ?').get(Number(m[1]));
    if (!d || d.user_id !== user.id) return send(res, 404, { error: 'Нет такого долга' });
    if (d.paid < d.amount) return send(res, 400, { error: 'Отчёт можно написать, когда долг закрыт' });
    if (body.image !== undefined) {
      const buf = typeof body.image === 'string' ? Buffer.from(body.image.replace(/^data:[^,]*,/, ''), 'base64') : null;
      if (!buf || buf.length < 100) return send(res, 400, { error: 'Прикрепи картинку' });
      if (buf.length > MAX_PROOF) return send(res, 400, { error: 'Картинка больше 2 МБ' });
      const mime = imageKind(buf);
      if (!PROOF_MIME.includes(mime)) return send(res, 400, { error: 'Нужна картинка JPG, PNG или WebP' });
      const ok = tx(() => {
        if (db.prepare('SELECT COUNT(*) AS c FROM done_photos WHERE debt_id = ?').get(d.id).c >= MAX_DONE_PHOTOS) return false;
        db.prepare('INSERT INTO done_photos (debt_id, mime, data, created_at) VALUES (?, ?, ?, ?)').run(d.id, mime, buf, Date.now());
        return true;
      });
      if (!ok) return send(res, 400, { error: `Не больше ${MAX_DONE_PHOTOS} фото — удали лишнее` });
      return send(res, 200, { debt: publicDebt(d.id) });
    }
    const text = cleanText(body.text, 1000);
    if (text.length < 10) return send(res, 400, { error: 'Напиши пару предложений: как закрыл долг и что изменилось' });
    db.prepare('UPDATE debts SET done_text = ?, done_at = ? WHERE id = ?').run(text, d.done_at || Date.now(), d.id);
    indexNow(`/d/${d.id}`);
    if (!d.done_text) {
      const hs = db.prepare('SELECT DISTINCT user_id FROM payments WHERE debt_id = ? AND user_id IS NOT NULL AND user_id != ?').all(d.id, d.user_id);
      for (const h of hs) push.notifyUser(h.user_id, { title: 'Автор рассказал, как закрыл долг', body: `«${d.title}» — отчёт и спасибо тем, кто помог`, url: `/d/${d.id}`, tag: `done-${d.id}` });
    }
    if (!d.done_text) notify(`🧾 <b>Отчёт о закрытии долга №${d.id}</b> · ${uid(user.id)}\n${PUBLIC_URL}/d/${d.id}`);
    return send(res, 200, { debt: publicDebt(d.id) });
  }
  if (req.method === 'POST' && (m = url.pathname.match(/^\/api\/donephotos\/(\d{1,12})\/delete$/))) {
    if (!user) return needAuth();
    const ph = db.prepare('SELECT p.id, p.debt_id, d.user_id FROM done_photos p JOIN debts d ON d.id = p.debt_id WHERE p.id = ?').get(Number(m[1]));
    if (!ph || (ph.user_id !== user.id && !isAdmin(user))) return send(res, 404, { error: 'Не найдено' });
    db.prepare('DELETE FROM done_photos WHERE id = ?').run(ph.id);
    return send(res, 200, { debt: publicDebt(ph.debt_id) });
  }
  if (req.method === 'GET' && (m = url.pathname.match(/^\/api\/donephotos\/(\d{1,12})$/))) {
    const ph = db.prepare('SELECT id, debt_id, mime, data FROM done_photos WHERE id = ?').get(Number(m[1]));
    if (!ph || !PROOF_MIME.includes(ph.mime) || !visibleDebt(ph.debt_id, user)) return send(res, 404, { error: 'Не найдено' });
    res.writeHead(200, { 'Content-Type': ph.mime, 'Content-Length': ph.data.length, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=3600',
      'Content-Security-Policy': "sandbox; default-src 'none'", 'Cross-Origin-Resource-Policy': 'same-origin' });
    return res.end(ph.data);
  }

  // Темы и визитки авторов
  if (route === 'GET /api/topics') {
    return send(res, 200, { topics: TOPICS.map((t) => ({ slug: t.slug, name: t.name, h1: t.h1, desc: t.desc, open: topicDebts(t).length })) });
  }
  if (req.method === 'GET' && (m = url.pathname.match(/^\/api\/topics\/([a-z-]{2,40})$/))) {
    const t = TOPIC_BY_SLUG[m[1]];
    if (!t) return send(res, 404, { error: 'Нет такой темы' });
    const closed = topicDebts(t, true);
    return send(res, 200, { topic: { slug: t.slug, name: t.name, h1: t.h1, desc: t.desc, intro: t.intro, tips: t.tips }, debts: topicDebts(t).slice(0, 60),
      closed: closed.slice(0, 6), closedCount: closed.length, others: TOPICS.filter((x) => x !== t).map((x) => ({ slug: x.slug, name: x.name })) });
  }
  if (req.method === 'GET' && (m = url.pathname.match(/^\/api\/authors\/(\d{1,12})$/))) {
    const a = authorCard(Number(m[1]));
    return a ? send(res, 200, { author: a }) : send(res, 404, { error: 'Нет такой страницы' });
  }
  if (route === 'GET /api/faq') return send(res, 200, { faq: MISSION_FAQ });

  // Рекомендации на странице долга: похожая история, почти закрытый, ещё без помощи, выбор сообщества
  if (req.method === 'GET' && (m = url.pathname.match(/^\/api\/debts\/(\d{1,12})\/recs$/))) {
    const cur = db.prepare('SELECT id, user_id, title, story FROM debts WHERE id = ?').get(Number(m[1]));
    if (!cur) return send(res, 404, { error: 'Нет такого долга' });
    const me = user ? user.id : 0;
    const pool = db.prepare(`${DEBT_SELECT} WHERE ${OPEN} AND d.id != ? AND d.user_id != ? AND d.user_id != ? ORDER BY d.id DESC LIMIT 300`).all(cur.id, cur.user_id, me);
    const tags = (d) => new Set(REC_TAGS.filter(([, re]) => re.test(d.title + ' ' + d.story)).map(([t]) => t));
    const mine = tags(cur), used = new Set(), out = [];
    const take = (d, reason, kind) => { if (d && !used.has(d.id) && out.length < 4) { used.add(d.id); out.push({ ...d, reason, kind, card: undefined, story: d.story.slice(0, 160) }); } };
    const g = dayGoal();
    if (g && g.id !== cur.id) take(pool.find((d) => d.id === g.id), 'Выбор сообщества', 'goal');
    const similar = pool.map((d) => { const t = tags(d); let n = 0; for (const x of t) if (mine.has(x)) n++; return [d, n, t]; })
      .filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1] || (b[0].verified_at ? 1 : 0) - (a[0].verified_at ? 1 : 0) || a[0].amount - a[0].paid - (b[0].amount - b[0].paid));
    if (similar[0]) { const t = [...similar[0][2]].find((x) => mine.has(x)); take(similar[0][0], `Похожая: ${REC_NAMES[t]}`, 'similar'); }
    take(pool.filter((d) => d.paid > 0 && !used.has(d.id)).sort((a, b) => (a.amount - a.paid) - (b.amount - b.paid))[0], 'Осталось чуть-чуть', 'almost');
    const fresh = pool.filter((d) => d.paid === 0 && !used.has(d.id));
    take(fresh[crypto.randomInt(Math.max(1, fresh.length))], 'Ещё никто не помог', 'first');
    const rest = pool.filter((d) => !used.has(d.id));
    while (out.length < 4 && rest.length) take(rest.splice(crypto.randomInt(rest.length), 1)[0], 'Может откликнуться', 'random');
    return send(res, 200, { recs: out });
  }

  // Доказательства к долгу: добавить (автор), удалить (автор или админ), посмотреть (все, кто видит долг)
  if (req.method === 'POST' && (m = url.pathname.match(/^\/api\/debts\/(\d{1,12})\/proofs$/))) {
    if (!user) return needAuth();
    if (limited(`proof:${user.id}`, 30, 36e5)) return tooMany(res);
    const d = db.prepare('SELECT * FROM debts WHERE id = ?').get(Number(m[1]));
    if (!d || d.user_id !== user.id) return send(res, 404, { error: 'Нет такого долга' });
    const buf = typeof body.image === 'string' ? Buffer.from(body.image.replace(/^data:[^,]*,/, ''), 'base64') : null;
    if (!buf || buf.length < 100) return send(res, 400, { error: 'Прикрепи картинку' });
    if (buf.length > MAX_PROOF) return send(res, 400, { error: 'Картинка больше 2 МБ' });
    const mime = imageKind(buf);
    if (!PROOF_MIME.includes(mime)) return send(res, 400, { error: 'Нужна картинка JPG, PNG или WebP' });
    const ok = tx(() => {
      if (db.prepare('SELECT COUNT(*) AS c FROM proofs WHERE debt_id = ?').get(d.id).c >= MAX_PROOFS) return false;
      db.prepare('INSERT INTO proofs (debt_id, mime, data, created_at) VALUES (?, ?, ?, ?)').run(d.id, mime, buf, Date.now());
      return true;
    });
    if (!ok) return send(res, 400, { error: `Не больше ${MAX_PROOFS} доказательств к одному долгу — удали лишнее` });
    notify(`📎 <b>Доказательство к долгу №${d.id}</b> · ${uid(user.id)}\n${PUBLIC_URL}/d/${d.id}`);
    return send(res, 200, { debt: publicDebt(d.id) });
  }
  if (req.method === 'POST' && (m = url.pathname.match(/^\/api\/proofs\/(\d{1,12})\/delete$/))) {
    if (!user) return needAuth();
    const pr = db.prepare('SELECT p.id, p.debt_id, d.user_id FROM proofs p JOIN debts d ON d.id = p.debt_id WHERE p.id = ?').get(Number(m[1]));
    if (!pr || (pr.user_id !== user.id && !isAdmin(user))) return send(res, 404, { error: 'Не найдено' });
    db.prepare('DELETE FROM proofs WHERE id = ?').run(pr.id);
    return send(res, 200, { debt: publicDebt(pr.debt_id) });
  }
  if (req.method === 'GET' && (m = url.pathname.match(/^\/api\/proofs\/(\d{1,12})$/))) {
    const pr = db.prepare('SELECT id, debt_id, mime, data FROM proofs WHERE id = ?').get(Number(m[1]));
    if (!pr || !PROOF_MIME.includes(pr.mime) || !visibleDebt(pr.debt_id, user)) return send(res, 404, { error: 'Не найдено' });
    res.writeHead(200, { 'Content-Type': pr.mime, 'Content-Length': pr.data.length, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=3600',
      'Content-Security-Policy': "sandbox; default-src 'none'", 'Cross-Origin-Resource-Policy': 'same-origin' });
    return res.end(pr.data);
  }

  // История помощи для автора долга (и админа): суммы, пожелания, статус и файл чека
  if (req.method === 'GET' && (m = url.pathname.match(/^\/api\/debts\/(\d{1,12})\/history$/))) {
    if (!user) return needAuth();
    const d = db.prepare('SELECT id, user_id FROM debts WHERE id = ?').get(Number(m[1]));
    if (!d || (d.user_id !== user.id && !isAdmin(user))) return send(res, 404, { error: 'Нет такого долга' });
    const rows = db.prepare(`SELECT p.id, p.amount, p.wish, p.created_at, r.id AS rid, r.status, r.amount AS receipt_amount, r.paid_at,
        r.pdf IS NOT NULL AS hasFile, r.mime
      FROM payments p LEFT JOIN receipts r ON r.invoice_id = p.invoice_id WHERE p.debt_id = ? ORDER BY p.id DESC LIMIT 500`).all(d.id);
    const reverted = db.prepare(`SELECT id AS rid, amount, created_at, 'reverted' AS status FROM receipts WHERE debt_id = ? AND status = 'reverted' ORDER BY id DESC LIMIT 100`).all(d.id);
    return send(res, 200, { rows, reverted, keepDays: RECEIPT_KEEP_DAYS, now: Date.now() });
  }
  if (req.method === 'GET' && (m = url.pathname.match(/^\/api\/debts\/(\d{1,12})\/receipts\/(\d{1,12})$/))) {
    if (!user) return needAuth();
    const rc = db.prepare('SELECT r.id, r.pdf, r.mime, d.user_id FROM receipts r JOIN debts d ON d.id = r.debt_id WHERE r.id = ? AND r.debt_id = ?').get(Number(m[2]), Number(m[1]));
    if (!rc || (rc.user_id !== user.id && !isAdmin(user))) return send(res, 404, { error: 'Не найдено' });
    if (!rc.pdf) return send(res, 404, { error: 'Файл чека уже удалён' });
    const mt = rc.mime || 'application/pdf';
    res.writeHead(200, { 'Content-Type': mt, 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': `inline; filename="receipt-${rc.id}.${{ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic' }[mt] || 'pdf'}"`, 'Cache-Control': 'no-store', 'Content-Security-Policy': "sandbox; default-src 'none'" });
    return res.end(rc.pdf);
  }

  // Пожелания к долгу (без имён — только текст, сумма и время)
  if (req.method === 'GET' && (m = url.pathname.match(/^\/api\/debts\/(\d{1,12})\/wishes$/))) {
    const d = visibleDebt(Number(m[1]), user);
    if (!d) return send(res, 404, { error: 'Нет такого долга' });
    const wishes = db.prepare('SELECT id, wish AS text, amount, created_at FROM payments WHERE debt_id = ? AND wish IS NOT NULL ORDER BY id DESC LIMIT 30').all(d.id);
    return send(res, 200, { wishes, now: Date.now() });
  }
  // Модерация: убрать пожелание
  if (req.method === 'POST' && (m = url.pathname.match(/^\/api\/admin\/wishes\/(\d{1,12})\/delete$/))) {
    if (!isAdmin(user)) return send(res, 404, { error: 'Не найдено' });
    db.prepare('UPDATE payments SET wish = NULL WHERE id = ?').run(Number(m[1]));
    return send(res, 200, { ok: true });
  }

  // Пожаловаться на долг — можно и без аккаунта. Одна жалоба от человека; набралось REPORTS_TO_HIDE — долг скрыт до проверки.
  if (req.method === 'POST' && (m = url.pathname.match(/^\/api\/debts\/(\d{1,12})\/report$/))) {
    if (limited(`rep:${ip}`, 10, 36e5)) return tooMany(res);
    const reason = REPORT_REASONS[body.reason] ? body.reason : null;
    if (!reason) return send(res, 400, { error: 'Выбери причину' });
    const d = db.prepare('SELECT * FROM debts WHERE id = ? AND hidden = 0').get(Number(m[1]));
    if (!d) return send(res, 404, { error: 'Нет такого долга' });
    let reporter;
    if (user) reporter = `u:${user.id}`;
    else {
      let gid = guestIdOf(req);
      if (!gid) { gid = crypto.randomBytes(16).toString('hex'); addCookie(res, cookie('gid', gid, 365 * 86400)); }
      reporter = `g:${gid}`;
    }
    if (user && d.user_id === user.id) return send(res, 400, { error: 'Это твой долг' });
    const note = cleanText(body.note, 300);
    const r = db.prepare('INSERT OR IGNORE INTO reports (debt_id, reporter, reason, created_at) VALUES (?, ?, ?, ?)')
      .run(d.id, reporter, note ? `${reason}: ${note}` : reason, Date.now());
    if (!r.changes) return send(res, 200, { ok: true, already: true });
    const n = db.prepare('SELECT COUNT(*) AS c FROM reports WHERE debt_id = ?').get(d.id).c;
    const hide = n >= REPORTS_TO_HIDE && db.prepare('UPDATE debts SET hidden = 2 WHERE id = ? AND hidden = 0').run(d.id).changes;
    notify(`🚩 <b>Жалоба на долг №${d.id}</b> (${n})\n«${tgEsc(d.title)}»\nПричина: ${tgEsc(REPORT_REASONS[reason])}${note ? `\n${tgEsc(note)}` : ''}` +
      (hide ? '\n⛔️ Долг скрыт до проверки' : '') + `\n${PUBLIC_URL}/d/${d.id}`);
    return send(res, 200, { ok: true });
  }

  // Админка: найти пользователя по почте, выдать право выложить долг, добавить на баланс
  // Админка: очередь чеков автомодерации
  if (route === 'GET /api/admin/receipts') {
    if (!isAdmin(user)) return send(res, 404, { error: 'Не найдено' });
    const status = ['flag', 'ok', 'reverted'].includes(url.searchParams.get('status')) ? url.searchParams.get('status') : 'flag';
    const total=db.prepare('SELECT COUNT(*) AS n FROM receipts WHERE status=?').get(status).n;
    const limit=Math.min(200,Math.max(1,toInt(url.searchParams.get('limit'))||200));
    const page=Math.min(Math.max(0,toInt(url.searchParams.get('page'))||0),Math.max(0,Math.ceil(total/limit)-1));
    const rows = db.prepare(`SELECT r.id, r.debt_id, d.title, r.amount, r.asked, r.reason, r.status, r.created_at, r.paid_at, r.pdf IS NOT NULL AS hasPdf,
        i.user_id, u.email, i.amount AS credited
      FROM receipts r JOIN debts d ON d.id = r.debt_id LEFT JOIN invoices i ON i.id = r.invoice_id LEFT JOIN users u ON u.id = i.user_id
      WHERE r.status = ? ORDER BY r.id DESC LIMIT ? OFFSET ?`).all(status,limit,page*limit);
    const counts = Object.fromEntries(db.prepare('SELECT status, COUNT(*) AS c FROM receipts GROUP BY status').all().map((x) => [x.status, x.c]));
    return send(res, 200, { rows, counts, total, page, limit });
  }
  if (req.method === 'GET' && (m = url.pathname.match(/^\/api\/admin\/receipts\/(\d{1,12})\/pdf$/))) {
    if (!isAdmin(user)) return send(res, 404, { error: 'Не найдено' });
    const rc = db.prepare('SELECT pdf, mime FROM receipts WHERE id = ?').get(Number(m[1]));
    if (!rc || !rc.pdf) return send(res, 404, { error: 'Файл не сохранён' });
    const mt = rc.mime || 'application/pdf';
    res.writeHead(200, { 'Content-Type': mt, 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': `inline; filename="receipt-${m[1]}.${{ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic' }[mt] || 'pdf'}"`, 'Cache-Control': 'no-store', 'Content-Security-Policy': "sandbox; default-src 'none'" });
    return res.end(Buffer.from(rc.pdf));
  }
  if (req.method === 'POST' && (m = url.pathname.match(/^\/api\/admin\/receipts\/(\d{1,12})\/(ok|revert)$/))) {
    if (!isAdmin(user)) return send(res, 404, { error: 'Не найдено' });
    const rc = db.prepare('SELECT * FROM receipts WHERE id = ?').get(Number(m[1]));
    if (!rc) return send(res, 404, { error: 'Нет такого чека' });
    if (rc.status === 'reverted') return send(res, 400, { error: 'Зачисление уже отменено' });
    if (m[2] === 'ok') {
      db.prepare("UPDATE receipts SET status = 'ok', reviewed_at = ? WHERE id = ?").run(Date.now(), rc.id);
      return send(res, 200, { ok: true });
    }
    const out = revertReceipt(rc);
    notify(`↩️ <b>Зачисление по чеку отменено</b> · долг №${rc.debt_id} · −${rubTg(out.amount)} ₽ · админ ${uid(user.id)}${out.feeKept ? '\n⚠️ право выложить долг уже использовано' : ''}`);
    return send(res, 200, { ok: true, ...out });
  }

  // Админка: список долгов с почтами авторов и суммами (топ по собранному, новые и т. п.)
  if (route === 'GET /api/admin/debts') {
    if (!isAdmin(user)) return send(res, 404, { error: 'Не найдено' });
    const now = Date.now(), dayStart = moscowPeriods(now).today;
    const sort = { paid: 'paid DESC, d.id DESC', new: 'd.id DESC', amount: 'd.amount DESC, d.id DESC', left: '(d.amount - MIN(d.paid, d.amount)) DESC, d.id DESC', last: 'last_at DESC NULLS LAST, d.id DESC' }[url.searchParams.get('sort')] || 'paid DESC, d.id DESC';
    const status = url.searchParams.get('status') || 'all';
    const where = [];
    const args = [];
    if (status === 'open') where.push('d.paid < d.amount AND d.hidden = 0');
    else if (status === 'closed') where.push('d.paid >= d.amount');
    else if (status === 'hidden') where.push('d.hidden != 0');
    else if (status === 'nocard') where.push('d.card IS NULL AND d.paid < d.amount');
    const q = String(url.searchParams.get('q') || '').trim().toLowerCase().slice(0, 100);
    if (q) {
      const id = /^№?\d{1,12}$/.test(q) ? Number(q.replace('№', '')) : 0;
      where.push('(ulower(u.email) LIKE ? OR ulower(d.title) LIKE ? OR d.id = ?)');
      args.push(`%${q}%`, `%${q}%`, id);
    }
    const criterion=where.length?'WHERE '+where.join(' AND '):'';
    const total=db.prepare(`SELECT COUNT(*) AS n FROM debts d JOIN users u ON u.id=d.user_id ${criterion}`).get(...args).n;
    const limit=Math.min(200,Math.max(1,toInt(url.searchParams.get('limit'))||200));
    const page=Math.min(Math.max(0,toInt(url.searchParams.get('page'))||0),Math.max(0,Math.ceil(total/limit)-1));
    const rows = db.prepare(`SELECT d.id, d.title, d.amount, MIN(d.paid, d.amount) AS paid, d.created_at, d.hidden, CASE WHEN d.card IS NOT NULL THEN substr(d.card,-4) ELSE NULL END AS card_last4, d.user_id,
        u.name AS author, u.email,
        (SELECT COUNT(*) FROM payments p WHERE p.debt_id = d.id) AS payments,
        (SELECT COUNT(DISTINCT COALESCE('u' || p.user_id, 'g' || p.guest_id)) FROM payments p WHERE p.debt_id = d.id) AS helpers,
        (SELECT MAX(p.created_at) FROM payments p WHERE p.debt_id = d.id) AS last_at,
        (SELECT COALESCE(SUM(p.amount), 0) FROM payments p WHERE p.debt_id = d.id AND p.created_at >= ? AND p.created_at <= ?) AS day
      FROM debts d JOIN users u ON u.id = d.user_id
      ${criterion} ORDER BY ${sort} LIMIT ? OFFSET ?`).all(dayStart, now, ...args,limit,page*limit);
    const sum = db.prepare(`SELECT COUNT(*) AS debts, SUM(paid < amount AND hidden = 0) AS open, SUM(paid >= amount) AS closed,
      SUM(hidden != 0) AS hidden, SUM(card IS NULL AND paid < amount) AS nocard, COALESCE(SUM(MIN(paid, amount)), 0) AS raisedAll FROM debts`).get();
    const pay = db.prepare('SELECT COALESCE(SUM(amount), 0) AS total, COUNT(*) AS n, COALESCE(SUM(CASE WHEN created_at BETWEEN ? AND ? THEN amount END), 0) AS day, SUM(created_at BETWEEN ? AND ?) AS dayN FROM payments').get(dayStart, now, dayStart, now);
    const users = db.prepare('SELECT COUNT(*) AS c, SUM(created_at BETWEEN ? AND ?) AS day FROM users WHERE deleted_at IS NULL').get(dayStart, now);
    return send(res, 200, { rows, total, page, limit, timezone: 'Europe/Moscow', date: moscowDate(now), dayStart, now,
      summary: { ...sum, raised: sum.raisedAll, payments: pay.n, raisedDay: pay.day, paymentsDay: pay.dayN || 0, users: users.c, usersDay: users.day || 0 } });
  }

  // Админка: анонимная посещаемость сайта по дням, включая ёлку желаний.
  if (route === 'GET /api/admin/traffic') {
    if (!isAdmin(user)) return send(res, 404, { error: 'Не найдено' });
    return send(res, 200, traffic.daily());
  }

  if (route === 'GET /api/admin/winter') {
    if (!isAdmin(user)) return send(res, 404, { error: 'Не найдено' });
    return send(res, 200, winter.admin(url.searchParams));
  }

  // Админка: статистика оплат услуг сайта (публикация, проверка)
  if (route === 'GET /api/admin/payments') {
    if (!isAdmin(user)) return send(res, 404, { error: 'Не найдено' });
    const now = Date.now(), day = DAY_MS;
    const since = moscowPeriods(now);
    const kinds = ['post', 'verify', 'threads', 'tip', 'winter'];
    const periods = {};
    for (const [k, t] of Object.entries(since)) {
      const rows = db.prepare(`SELECT kind, COUNT(*) AS n, COALESCE(SUM(amount), 0) AS sum FROM admin_payments WHERE status = 'confirmed' AND paid_at BETWEEN ? AND ? GROUP BY kind`).all(t, now);
      periods[k] = { n: 0, sum: 0, ...Object.fromEntries(kinds.map((x) => [x, { n: 0, sum: 0 }])) };
      for (const r of rows) { if (periods[k][r.kind]) periods[k][r.kind] = { n: r.n, sum: r.sum / 100 }; periods[k].n += r.n; periods[k].sum += r.sum / 100; }
    }
    const refunds = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS sum FROM admin_payments WHERE status = 'refunded'").get();
    // конверсия: сколько начатых оплат доведены до конца (за 30 дней)
    const funnel = db.prepare("SELECT COUNT(*) AS started, COALESCE(SUM(status IN ('confirmed', 'refunded')), 0) AS paid FROM admin_payments WHERE created_at BETWEEN ? AND ?").get(since.month, now);
    const unusedPosts = db.prepare('SELECT COUNT(*) AS n FROM fees WHERE promo_id IS NOT NULL AND used_by_debt IS NULL').get().n;
    const pendingVerify = db.prepare("SELECT COUNT(*) AS n FROM debts WHERE verify_state = 'pending'").get().n;
    // ряды для графиков по московскому времени: 30 дней, 48 часов, распределение по часам суток (30 дней)
    const msk = MSK_OFFSET_MS, hour = 36e5;
    const series = (unit, count) => {
      const cur = Math.floor((now + msk) / unit), from = (cur - count + 1) * unit - msk;
      const rows = db.prepare("SELECT CAST((paid_at + ?) / ? AS INTEGER) AS b, kind, COUNT(*) AS n, SUM(amount) AS sum FROM admin_payments WHERE status = 'confirmed' AND paid_at BETWEEN ? AND ? GROUP BY b, kind").all(msk, unit, from, now);
      return Array.from({ length: count }, (_, i) => {
        const b = cur - count + 1 + i, o = { t: b * unit, n: 0, sum: 0, post: 0, verify: 0, threads: 0, tip: 0, winter: 0 };
        for (const r of rows) if (r.b === b) { o.n += r.n; o.sum += r.sum / 100; if (r.kind in o) o[r.kind] += r.sum / 100; }
        return o;
      });
    };
    const byDay = series(day, 30), byHour = series(hour, 48);
    const hr = db.prepare("SELECT CAST(((paid_at + ?) % ?) / ? AS INTEGER) AS h, COUNT(*) AS n, SUM(amount) AS sum FROM admin_payments WHERE status = 'confirmed' AND paid_at BETWEEN ? AND ? GROUP BY h").all(msk, day, hour, since.month, now);
    const hourOfDay = Array.from({ length: 24 }, (_, h) => { const r = hr.find((x) => x.h === h); return { h, n: r ? r.n : 0, sum: r ? r.sum / 100 : 0 }; });
    const recent = db.prepare(`SELECT id, kind, amount / 100 AS amount, status, bank_status, debt_id, user_id, created_at, paid_at FROM admin_payments
      WHERE status != 'new' OR created_at > ? ORDER BY COALESCE(paid_at, created_at) DESC LIMIT 30`).all(now - day);
    return send(res, 200, { periods, timezone: 'Europe/Moscow', date: moscowDate(now), dayStart: since.today, refunds: { n: refunds.n, sum: refunds.sum / 100 }, funnel, unusedPosts, pendingVerify, byDay, byHour, hourOfDay, recent,
      prices: { post: PUBLISH_PRICE, verify: VERIFY_PRICE, threads: THREADS_PRICE, tip: null, winter: winter.amount / 100 }, on: VERIFY_ON, paidPost: PAID_POST, now });
  }

  // Админка: очередь оплаченных проверок
  if (route === 'GET /api/admin/verify') {
    if (!isAdmin(user)) return send(res, 404, { error: 'Не найдено' });
    const rows = db.prepare(`SELECT d.id, d.title, SUBSTR(d.story, 1, 600) AS story, d.amount, MIN(d.paid, d.amount) AS paid, d.created_at, d.hidden, u.name AS author,
        (SELECT COUNT(*) FROM proofs pr WHERE pr.debt_id = d.id) AS proofs,
        (SELECT MAX(paid_at) FROM promos p WHERE p.debt_id = d.id AND p.status = 'confirmed') AS paid_at, d.verify_comment AS comment
      FROM debts d JOIN users u ON u.id = d.user_id WHERE d.verify_state = 'pending' ORDER BY paid_at LIMIT 200`).all();
    for (const r of rows) r.vdocs = vdocIds(r.id);
    return send(res, 200, { rows, now: Date.now() });
  }
  if (req.method === 'POST' && (m = url.pathname.match(/^\/api\/admin\/verify\/(\d{1,12})$/))) {
    if (!isAdmin(user)) return send(res, 404, { error: 'Не найдено' });
    const d = db.prepare('SELECT * FROM debts WHERE id = ?').get(Number(m[1]));
    if (!d) return send(res, 404, { error: 'Нет такого долга' });
    if (body.ok) {
      db.prepare('UPDATE debts SET verified_at = ?, verify_state = NULL, verify_note = NULL, verify_comment = NULL WHERE id = ?').run(Date.now(), d.id);
      db.prepare('DELETE FROM vdocs WHERE debt_id = ?').run(d.id); // данные больше не нужны
      notify(`✅ <b>Долг №${d.id} проверен</b> · админ ${uid(user.id)}\n${PUBLIC_URL}/d/${d.id}`);
      push.notifyUser(d.user_id, { title: 'Долг проверен ✓', body: 'Теперь у него галочка «Проверено» и он выше в списке', url: `/d/${d.id}`, tag: `verified-${d.id}` });
      return send(res, 200, { ok: true });
    }
    const note = cleanText(body.note, 300);
    if (!note) return send(res, 400, { error: 'Напиши автору, что не так' });
    db.prepare("UPDATE debts SET verified_at = NULL, verify_state = 'rejected', verify_note = ?, verify_comment = NULL WHERE id = ?").run(note, d.id);
    db.prepare('DELETE FROM vdocs WHERE debt_id = ?').run(d.id);
    notify(`❌ <b>Долг №${d.id} не прошёл проверку</b> · админ ${uid(user.id)}\n${PUBLIC_URL}/d/${d.id}`);
    push.notifyUser(d.user_id, { title: 'Проверка не пройдена', body: note.slice(0, 120), url: `/d/${d.id}`, tag: `verified-${d.id}` });
    return send(res, 200, { ok: true });
  }

  // Админка: первая помощь — временно 100% на один долг
  if (route === 'GET /api/admin/entry' || route === 'POST /api/admin/entry') {
    if (!isAdmin(user)) return send(res, 404, { error: 'Не найдено' });
    if (req.method === 'POST') {
      const hours = Number(body.hours);
      if (!hours) kvSet('entry_boost', 'null');
      else if (body.mode === 'important') {
        if (!(hours > 0 && hours <= 72)) return send(res, 400, { error: 'Часов — от 0,5 до 72' });
        const top = importantTop();
        if (!top) return send(res, 400, { error: 'Нет открытых проверенных долгов — нечего выбирать' });
        kvSet('entry_boost', JSON.stringify({ mode: 'important', until: Date.now() + Math.round(hours * 36e5), by: user.id }));
        notify(`💗 <b>Первая помощь → «Важная помощь»</b> на ${hours} ч (сейчас долг №${top.id}) · админ ${uid(user.id)}\n${PUBLIC_URL}/important`);
      } else {
        const id = toInt(body.id);
        if (!(hours > 0 && hours <= 72)) return send(res, 400, { error: 'Часов — от 0,5 до 72' });
        const d = db.prepare('SELECT * FROM debts WHERE id = ?').get(id);
        if (!d || d.hidden || !d.card || d.paid >= d.amount) return send(res, 400, { error: 'Долг должен быть открыт, не скрыт и с картой' });
        kvSet('entry_boost', JSON.stringify({ id, until: Date.now() + Math.round(hours * 36e5), by: user.id }));
        notify(`🎯 <b>Первая помощь</b>: 100% на долг №${id} на ${hours} ч · админ ${uid(user.id)}\n${PUBLIC_URL}/d/${id}`);
      }
    }
    const b = entryBoost();
    const bid = b && (b.mode === 'important' ? importantTop()?.id : b.id);
    const bd = bid && db.prepare('SELECT id, title, amount, MIN(paid, amount) AS paid FROM debts WHERE id = ?').get(bid);
    return send(res, 200, { boost: b ? { ...b, id: bid || null, title: bd?.title, amount: bd?.amount, paid: bd?.paid } : null, goal: dayGoal(), defaultId: ENTRY_DEBT_ID, randomShare: ENTRY_RANDOM_SHARE, now: Date.now() });
  }

  if (route === 'POST /api/admin/user' || route === 'POST /api/admin/grant' || route === 'POST /api/admin/balance') {
    if (!isAdmin(user)) return send(res, 404, { error: 'Не найдено' });
    const email = String(body.email || '').trim().toLowerCase();
    const u = email && db.prepare('SELECT id, name, email, created_at, bonus FROM users WHERE email = ? AND deleted_at IS NULL').get(email);
    if (!u) return send(res, 404, { error: 'Нет пользователя с такой почтой' });
    if (route === 'POST /api/admin/grant') {
      const n = toInt(body.count ?? 1);
      if (!(n >= 1 && n <= 10)) return send(res, 400, { error: 'Можно выдать от 1 до 10 прав' });
      tx(() => { for (let i = 0; i < n; i++) db.prepare('INSERT INTO fees (user_id, granted_by, created_at) VALUES (?, ?, ?)').run(u.id, user.id, Date.now()); });
      notify(`🎁 <b>Право выложить долг выдано</b> ×${n} · ${uid(u.id)} · админ ${uid(user.id)}`);
      push.notifyUser(u.id, { title: 'Можно выложить долг', body: 'Тебе выдали право выложить свой долг — без помощи другим', url: '/#/new', tag: 'grant' });
    } else if (route === 'POST /api/admin/balance') {
      const a = toInt(body.amount);
      if (!(a >= 1 && a <= 1_000_000)) return send(res, 400, { error: 'Сумма от 1 до 1 000 000 ₽' });
      const before = db.prepare("SELECT COUNT(*) AS c FROM fees WHERE user_id = ? AND used_by_debt IS NULL").get(u.id).c;
      tx(() => { db.prepare('UPDATE users SET bonus = bonus + ? WHERE id = ?').run(a, u.id); grantFees(u.id); });
      const got = db.prepare("SELECT COUNT(*) AS c FROM fees WHERE user_id = ? AND used_by_debt IS NULL").get(u.id).c - before;
      notify(`💰 <b>Баланс +${rubTg(a)} ₽</b> · ${uid(u.id)} · админ ${uid(user.id)}${got ? ` · прав выложить долг: +${got}` : ''}`);
      if (got) push.notifyUser(u.id, { title: 'Можно выложить долг', body: 'Тебе пополнили баланс — можно выложить свой долг', url: '/#/new', tag: 'grant' });
    }
    const open = db.prepare('SELECT id FROM debts WHERE user_id = ? AND paid < amount LIMIT 1').get(u.id);
    const fees = db.prepare('SELECT COUNT(*) AS c FROM fees WHERE user_id = ? AND used_by_debt IS NULL').get(u.id).c;
    return send(res, 200, { user: { id: u.id, name: u.name, email: u.email, created_at: u.created_at,
      credit: creditOf(u.id), fees, openDebt: open ? open.id : null,
      debts: db.prepare('SELECT COUNT(*) AS c FROM debts WHERE user_id = ?').get(u.id).c,
      given: db.prepare('SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE user_id = ?').get(u.id).s,
      canPost: !open && (fees > 0 || (!PAID_POST && nobodyToHelp(u.id))) }, fee: POST_FEE });
  }

  // Модерация: скрыть или вернуть долг (только для почт из ADMIN_EMAILS)
  if (req.method === 'POST' && (m = url.pathname.match(/^\/api\/admin\/debts\/(\d{1,12})\/hide$/))) {
    if (!isAdmin(user)) return send(res, 404, { error: 'Не найдено' });
    const d = db.prepare('SELECT * FROM debts WHERE id = ?').get(Number(m[1]));
    if (!d || d.hidden === 3) return send(res, 404, { error: 'Нет такого долга' });
    const hide = body.hidden === true;
    db.prepare('UPDATE debts SET hidden = ? WHERE id = ?').run(hide ? 1 : 0, d.id);
    if (!hide) db.prepare('DELETE FROM reports WHERE debt_id = ?').run(d.id); // проверили — старые жалобы больше не считаем
    notify(`${hide ? '⛔️' : '✅'} <b>Долг №${d.id} ${hide ? 'скрыт' : 'возвращён'}</b> модератором ${uid(user.id)}\n${PUBLIC_URL}/d/${d.id}`);
    return send(res, 200, { ok: true, debt: publicDebt(d.id) });
  }

  // Удалить аккаунт: имя, почта и пароль стираются; долги без пожертвований удаляются, остальные скрываются
  if (route === 'POST /api/account/delete') {
    if (!user) return needAuth();
    if (limited(`acdel:${user.id}`, 5, 36e5)) return tooMany(res);
    const u = db.prepare('SELECT pass FROM users WHERE id = ?').get(user.id);
    const pw = typeof body.password === 'string' ? body.password.slice(0, 128) : '';
    if (!checkPassword(pw, u.pass)) return send(res, 403, { error: 'Неверный пароль' });
    const r = tx(() => {
      const debts = db.prepare('SELECT * FROM debts WHERE user_id = ?').all(user.id);
      for (const d of debts) {
        if (db.prepare('SELECT 1 FROM payments WHERE debt_id = ? LIMIT 1').get(d.id)) {
          db.prepare('UPDATE debts SET hidden = 3 WHERE id = ?').run(d.id);
        } else {
          db.prepare('DELETE FROM reports WHERE debt_id = ?').run(d.id);
          db.prepare('DELETE FROM invoices WHERE debt_id = ?').run(d.id);
          db.prepare('UPDATE fees SET used_by_debt = NULL WHERE used_by_debt = ?').run(d.id);
          db.prepare('DELETE FROM debts WHERE id = ?').run(d.id);
        }
      }
      winter.erase(user.id);
      db.prepare('UPDATE users SET name = ?, email = ?, pass = ?, deleted_at = ? WHERE id = ?')
        .run('Удалённый пользователь', `deleted-${user.id}@deleted.invalid`, hashPassword(crypto.randomUUID()), Date.now(), user.id);
      for (const t of ['sessions', 'push_subs', 'guest_links', 'password_resets']) db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).run(user.id);
      db.prepare('DELETE FROM vdocs WHERE debt_id IN (SELECT id FROM debts WHERE user_id = ?)').run(user.id);
      db.prepare('DELETE FROM votes WHERE user_id = ?').run(user.id); // данные для проверки — личные
      return { ok: true, n: debts.length };
    });
    if (r.error) return send(res, 400, { error: r.error });
    addCookie(res, cookie('sid', '', 0));
    notify(`👋 <b>Аккаунт удалён</b>: ${uid(user.id)}`);
    return send(res, 200, { ok: true });
  }

  send(res, 404, { error: 'Не найдено' });
}

// ---------- SEO: страницы с готовыми мета-тегами ----------
const SITE_NAME = 'в ноль.';
const SITE_DESC = 'Сообщество взаимной помощи: взрослые люди рассказывают о долгах, а участники помогают посильными переводами напрямую авторам. Можно начать с суммы от 10 ₽. Помощь не гарантирована.';
const escHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rubFmt = (n) => Math.round(n).toLocaleString('ru-RU').replace(/\u00a0|,/g, ' ');
const clip = (t, n) => { t = String(t).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : t; };

const crumbs = (...items) => ({ '@context': 'https://schema.org', '@type': 'BreadcrumbList',
  itemListElement: [['в ноль.', '/'], ...items].map(([name, p], n) => ({ '@type': 'ListItem', position: n + 1, name, item: PUBLIC_URL + p })) });
function seoHead({ title, description, pathName = '/', noindex = false, type = 'website', jsonld, image = '/og.png' }) {
  const url = PUBLIC_URL + pathName;noindex=noindex||SEO_NOINDEX;
  const tags = [
    `<title>${escHtml(title)}</title>`,
    `<meta name="description" content="${escHtml(description)}">`,
    noindex ? '<meta name="robots" content="noindex, follow">' : '<meta name="robots" content="index, follow, max-image-preview:large">',
    `<link rel="canonical" href="${escHtml(url)}">`,
    `<meta property="og:type" content="${type}">`,
    `<meta property="og:site_name" content="${SITE_NAME}">`,
    '<meta property="og:locale" content="ru_RU">',
    `<meta property="og:title" content="${escHtml(title)}">`,
    `<meta property="og:description" content="${escHtml(description)}">`,
    `<meta property="og:url" content="${escHtml(url)}">`,
    `<meta property="og:image" content="${escHtml(PUBLIC_URL + image)}">`,
    '<meta property="og:image:width" content="1200">',
    '<meta property="og:image:height" content="630">',
    '<meta property="og:image:alt" content="в ноль. — сообщество взаимной помощи">',
    '<meta name="twitter:card" content="summary_large_image">',
    `<meta name="twitter:title" content="${escHtml(title)}">`,
    `<meta name="twitter:description" content="${escHtml(description)}">`,
    `<meta name="twitter:image" content="${escHtml(PUBLIC_URL + image)}">`,
  ];
  for (const j of [].concat(jsonld || [])) tags.push(`<script type="application/ld+json">${JSON.stringify(j).replace(/</g, '\\u003c')}</script>`);
  return tags.join('\n');
}

// Визитка автора /p/<id>: имя, бейдж Threads и все его видимые долги (ссылку ставят в шапку профиля)
function authorCard(id) {
  const u = db.prepare('SELECT id, name FROM users WHERE id = ? AND deleted_at IS NULL').get(id);
  if (!u) return null;
  const debts = db.prepare(`${DEBT_SELECT} WHERE d.user_id = ? AND d.hidden = 0 AND d.card IS NOT NULL ORDER BY (d.paid < d.amount) DESC, d.id DESC LIMIT 50`).all(id)
    .map((d) => ({ ...d, card: undefined }));
  if (!debts.length) return null;
  const threads = debts.find((d) => d.threads)?.threads || null;
  return { id: u.id, name: u.name, threads, debts, raised: debts.reduce((a, d) => a + d.paid, 0), helpers: debts.reduce((a, d) => a + (d.helpers || 0), 0) };
}
// Публичная статистика: сколько раз помогли и сколько денег (без имён и почт)
function fullStats() {
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const now = Date.now(), day = 864e5;
  const tot = one('SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS sum, COALESCE(MAX(amount),0) AS max FROM payments');
  const helpers = one("SELECT COUNT(DISTINCT COALESCE('u' || user_id, 'g' || guest_id)) AS n FROM payments").n;
  const debts = one('SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN paid >= amount THEN 1 ELSE 0 END),0) AS closed FROM debts');
  const today = one('SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS sum FROM payments WHERE created_at BETWEEN ? AND ?', moscowPeriods(now).today, now);
  // по дням за 14 дней (по Москве)
  const msk = 3 * 36e5, start = Math.floor((now + msk) / day) * day - msk - 13 * day;
  const rows = db.prepare('SELECT CAST((created_at + ?) / ? AS INTEGER) AS d, COUNT(*) AS n, SUM(amount) AS sum FROM payments WHERE created_at >= ? GROUP BY d').all(msk, day, start);
  const byDay = Array.from({ length: 14 }, (_, i) => {
    const d = Math.floor((start + msk) / day) + i, r = rows.find((x) => x.d === d);
    return { date: new Date(d * day).toISOString().slice(0, 10), n: r ? r.n : 0, sum: r ? r.sum : 0 };
  });
  const recent = db.prepare(`SELECT p.amount, p.created_at, d.id AS debt_id, d.title FROM payments p JOIN debts d ON d.id = p.debt_id AND d.hidden = 0
    ORDER BY p.id DESC LIMIT 6`).all();
  // насколько открытые долги близки к нулю (без динамики по дням)
  const OPENV = 'paid < amount AND hidden = 0 AND card IS NOT NULL';
  const progress = one(`SELECT COUNT(*) AS open, COALESCE(SUM(paid = 0), 0) AS none, COALESCE(SUM(paid > 0 AND paid * 2 < amount), 0) AS started,
      COALESCE(SUM(paid * 2 >= amount AND paid * 10 < amount * 9), 0) AS half, COALESCE(SUM(paid * 10 >= amount * 9), 0) AS almost,
      COALESCE(SUM(amount - paid), 0) AS left FROM debts WHERE ${OPENV}`);
  const closest = db.prepare(`SELECT id, title, amount, paid, amount - paid AS left FROM debts WHERE ${OPENV} AND paid > 0 ORDER BY (amount - paid) ASC, id LIMIT 3`).all();
  // доля проверенных администрацией историй среди видимых
  const ver = one('SELECT COUNT(*) AS n, COALESCE(SUM(verified_at IS NOT NULL), 0) AS v FROM debts WHERE hidden = 0 AND card IS NOT NULL');
  return { donations: tot.n, raised: tot.sum, biggest: tot.max, avg: tot.n ? Math.round(tot.sum / tot.n) : 0, helpers,
    debts: debts.n, debtsClosed: debts.closed, today, byDay, recent, now, progress, closest,
    verified: ver.v, verifiable: ver.n, verifiedPct: ver.n ? Math.round(ver.v / ver.n * 100) : 0 };
}

const LEGAL_PAGES = new Set(['/privacy', '/offer', '/consent', '/consent-public']);
// Реквизиты в подвале: «ИП Иванов И. И. · ИНН … · ОГРНИП … · почта» — из OPERATOR_*
function operatorLine() {
  const op = operator();
  const bits = [op.name, op.inn && `ИНН ${op.inn}`, op.ogrn && `ОГРНИП ${op.ogrn}`].filter(Boolean).map(escHtml);
  if (op.email) bits.push(`<a href="mailto:${escHtml(op.email)}">${escHtml(op.email)}</a>`);
  return bits.length ? `<span class="f-op">${bits.join(' · ')}</span>` : '';
}
const SITE_PUBLIC_NAV = '<nav class="seo-links" aria-label="Разделы сайта"><a href="/catalog">Каталог историй</a><a href="/tema">Темы историй</a><a href="/stats">Статистика</a><a href="/mission">Как это работает</a></nav>';
const NOINDEX_HTML = 'noindex, follow';
const privatePublicPath = p => /^\/(?:admin|me|new|login|register|reset)(?:\/|$)/.test(p);
const listed = (items) => items.length ? `<ul class="seo-list" data-nosnippet>${items.map(d=>`<li><a href="/d/${d.id}">История №${d.id}</a></li>`).join('')}</ul>` : '<p>Пока нет опубликованных историй.</p>';
const publicListing = (filter=OPEN) => db.prepare(`SELECT d.id FROM debts d JOIN users u ON u.id=d.user_id WHERE ${filter} AND u.deleted_at IS NULL AND u.email NOT LIKE 'demo%@vnol.local' ORDER BY d.id DESC LIMIT 20`).all();
function renderPage(req, res, url) {
  let status = 200, head, body = '', noindex=false, privateCache=false;
  const p = url.pathname.replace(/\/+$/, '') || '/';
  let m;
  if (url.searchParams.has('r')) { const dm = p.match(/^\/d\/(\d{1,12})$/); try { trackRef(req, res, url, dm ? Number(dm[1]) : 0); } catch (e) { console.error('ref', e.message); } }
  if(p==='/important'){res.writeHead(308,{Location:'/catalog'+url.search,'Cache-Control':'public,max-age=300'});return res.end();}
  if (p === '/index.html' || (p!==url.pathname && p!=='/' && !privatePublicPath(p))) {res.writeHead(308,{Location:(p==='/index.html'?'/':p)+url.search,'Cache-Control':'public, max-age=300'});return res.end();}
  if (p === '/') {
    const latest = publicListing();
    head = seoHead({
      title: 'в ноль. — взаимная помощь людям с долгами', description: SITE_DESC,
      jsonld: { '@context': 'https://schema.org', '@type': 'WebSite', name: SITE_NAME, url: PUBLIC_URL + '/', description: SITE_DESC, inLanguage: 'ru' },
    });
    body = `<section class="seo-pre"><h1 class="page-h display">Помощь людям с долгами</h1><p class="lead">${escHtml(SITE_DESC)}</p><p>Выбери историю, ознакомься с ней и реши, хочешь ли помочь. Деньги перечисляются непосредственно автору, а сумма помощи учитывается после проверки чека. Сервис не является кредитором, не обещает погашение долга и не переводит деньги автоматически.</p>${SITE_PUBLIC_NAV}<h2>Открытые истории</h2>${listed(latest)}</section>`;
  } else if (p==='/catalog') {
    const title='Каталог историй помощи';
    const description='Каталог опубликованных историй: открытые и закрытые долги. Выберите историю и сумму помощи самостоятельно; перевод идёт напрямую автору.';
    head=seoHead({title:title+' · в ноль.',description,pathName:p,jsonld:crumbs([title,p])});
    body=`<section class="seo-pre"><h1 class="page-h display">${title}</h1><p class="lead">${description}</p>${SITE_PUBLIC_NAV}<h2>Недавние открытые истории</h2>${listed(publicListing())}</section>`;
  } else if ((m = p.match(/^\/d\/(\d{1,12})$/))) {
    const d=visibleDebt(Number(m[1]),null), mine=d?null:visibleDebt(Number(m[1]),currentUser(req));
    noindex=true;privateCache=!!mine;
    if(!d&&!mine){status=404;head=seoHead({title:'История не найдена · в ноль.',description:'Ссылка больше недоступна. Посмотрите публичный каталог.',pathName:p,noindex:true});body='<section class="seo-not-found"><h1>История не найдена</h1><p>Возможно, она была удалена или скрыта.</p><a href="/catalog">Все долги</a></section>';}
    else if(!d){head=seoHead({title:'История доступна владельцу · в ноль.',description:'Приватная страница.',pathName:p,noindex:true});body='<section class="seo-pre"><h1>Страница автора</h1><p>Войдите в свой профиль, чтобы открыть историю.</p></section>';}
    else {
      const left=Math.max(0,d.amount-d.paid),closed=left===0,tp=debtTopic(d);
      head=seoHead({title:`История №${d.id} — ${closed?'долг закрыт':'можно помочь'} · в ноль.`,
        description:closed?'История закрыта. В каталоге есть другие открытые истории.':'Открытая история взаимной помощи. Узнайте подробности на сайте и выбирайте посильную сумму добровольно.',
        pathName:`/d/${d.id}`,noindex:true,image:'/og.png'});
      body=`<article class="debt seo-pre" data-nosnippet><div class="amount display">${rubFmt(left)} ₽</div><div class="of">${closed?'закрыт полностью':`осталось из ${rubFmt(d.amount)} ₽`}</div><h1 class="title display">${escHtml(d.title)}</h1><p class="story">${escHtml(d.story)}</p><p>${tp?`<a href="/tema/${tp.slug}">Другие истории: ${escHtml(tp.name)}</a> · `:''}<a href="/p/${d.user_id}">Все долги автора</a></p></article>`;
    }
  } else if (LEGAL_PAGES.has(p)) {
    const doc = legalPage(p.slice(1), { site: new URL(PUBLIC_URL).host, url: PUBLIC_URL });
    head = seoHead({ title: doc.title, description: doc.description, pathName: p });
    body = `<article class="legal">${doc.html}</article>`;
  } else if (p === '/tema') {
    head = seoHead({ title: 'Темы долгов — микрозаймы, кредиты, лечение, ЖКХ · в ноль.', pathName: '/tema',
      description: 'Долги по темам: микрозаймы, кредиты, коллекторы, лечение, ЖКХ, семьи с детьми. Выбери тему и помоги закрыть чужой долг — от 10 ₽.',
      jsonld: crumbs(['Темы', '/tema']) });
    body = `<section class="seo-pre"><h1 class="page-h display">Темы долгов</h1><ul class="seo-list">${TOPICS.map((t) => `<li><a href="/tema/${t.slug}">${escHtml(t.h1)}</a></li>`).join('')}</ul></section>`;
  } else if ((m = p.match(/^\/tema\/([a-z-]{2,40})$/)) && TOPIC_BY_SLUG[m[1]]) {
    const t=TOPIC_BY_SLUG[m[1]], re=REC_TAGS.find(([k])=>k===t.tag)[1];
    const list=db.prepare(`SELECT d.id,d.title,d.story FROM debts d JOIN users u ON u.id=d.user_id WHERE ${OPEN} AND u.deleted_at IS NULL AND u.email NOT LIKE 'demo%@vnol.local' ORDER BY d.id DESC LIMIT 3000`).all().filter(d=>re.test(d.title+' '+d.story)).slice(0,20);
    head = seoHead({ title: t.title, description: t.desc, pathName: p,
      jsonld: crumbs(['Темы', '/tema'], [t.name, p]) });
    body = `<section class="seo-pre"><h1 class="page-h display">${escHtml(t.h1)}</h1>${t.intro.map((x) => `<p>${escHtml(x)}</p>`).join('')}
<ul>${t.tips.map((x) => `<li>${escHtml(x)}</li>`).join('')}</ul>
${listed(list.filter(x=>!String(x.email||'').endsWith('@vnol.local')).slice(0,20))}</section>`;
  } else if ((m=p.match(/^\/p\/(\d{1,12})$/))) {
    const a=authorCard(Number(m[1]));noindex=true;
    if(!a){status=404;head=seoHead({title:'Профиль не найден · в ноль.',description:'Этот профиль больше не доступен.',pathName:p,noindex:true});body='<section class="seo-not-found"><h1>Профиль не найден</h1><a href="/catalog">Все долги</a></section>';}
    else{head=seoHead({title:`Публичные истории автора №${a.id} · в ноль.`,description:'Истории, которыми автор поделился с сообществом.',pathName:p,noindex:true});body=`<section class="seo-pre" data-nosnippet><h1 class="page-h display">${escHtml(a.name)}</h1>${listed(a.debts)}</section>`;}
  } else if (p === '/mission') {
    head = seoHead({ title: 'Миссия — в ноль.', pathName: '/mission',
      jsonld: crumbs(['Миссия','/mission']),
      description: 'Зачем существует «в ноль.»: чтобы никто не оставался с долгом один на один. Помощь напрямую на карту автора, без процентов, с проверкой чеков, проверенными историями и отчётами о закрытии.' });
    body = `<section class="seo-pre"><h1 class="page-h display">Миссия «в ноль.»</h1>
<p class="lead">Чтобы никто не оставался с долгом один на один. Люди помогают друг другу закрыть долги — напрямую на карту автора, без процентов и посредников.</p>
${MISSION_FAQ.map(([q, a]) => `<h2>${escHtml(q)}</h2><p>${escHtml(a)}</p>`).join('')}</section>`;
  } else if (p === '/stats') {
    const st = fullStats();
    head = seoHead({ title: `Статистика — ${rubFmt(st.raised)} ₽ собрано · в ноль.`, pathName: '/stats',
      description: `Вместе собрали ${rubFmt(st.raised)} ₽ за ${st.donations} пожертвований. ${st.debtsClosed} долгов закрыто в ноль.` });
    body = `<section class="seo-pre"><h1 class="page-h display">Вместе собрали ${rubFmt(st.raised)} ₽</h1>
<p class="lead">${st.donations} пожертвований · ${st.helpers} человек помогли · ${st.debtsClosed} долгов закрыто в ноль</p></section>`;
  } else if(privatePublicPath(p)){
    noindex=true;privateCache=true;head=seoHead({title:'Личный раздел · в ноль.',description:'Личный раздел сервиса. Войдите в профиль, чтобы продолжить.',pathName:p,noindex:true});body='<section class="seo-pre"><h1>Личный раздел</h1><p>Войдите в профиль, чтобы продолжить.</p></section>';
  } else {
    status=404;noindex=true;head=seoHead({title:'Страница не найдена · в ноль.',description:'Такого адреса нет. Откройте каталог.',pathName:p,noindex:true});body='<section class="seo-not-found"><h1>Страница не найдена</h1><p>Проверьте ссылку.</p><a href="/catalog">Все долги</a></section>';
  }
  const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8')
    .replace('<html lang="ru">',`<html lang="ru" data-seo-preview="${SEO_NOINDEX?'1':'0'}" data-winter-enabled="${winter.enabled()?'1':'0'}">`)
    .replace('<!--WINTER_LINK-->', '')
    .replace('<!--SEO-->', head).replace('<!--PRERENDER-->', body).replace('<!--OPERATOR-->', operatorLine());
  res.writeHead(status, {'Content-Type':'text/html; charset=utf-8','Cache-Control':privateCache?'private, no-store':'no-cache',...(privateCache?{'Vary':'Cookie'}:{}),...((noindex||SEO_NOINDEX||status!==200)?{'X-Robots-Tag':NOINDEX_HTML}:{})});
  res.end(req.method === 'HEAD' ? undefined : html);
}

function robots(res) {
  res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'public, max-age=300'});
  res.end(SEO_NOINDEX?'User-agent: *\nDisallow: /\n':`User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${PUBLIC_URL}/sitemap.xml\n`);
}
function sitemap(res) {
  const paths=SEO_NOINDEX?[]:['/','/catalog','/tema',...TOPICS.map(t=>'/tema/'+t.slug),'/mission','/stats','/offer','/privacy','/consent','/consent-public',...(winter.enabled()?['/winter/','/winter/terms']:[])];
  const urls=paths.map(p=>`<url><loc>${escHtml(PUBLIC_URL+p)}</loc></url>`);
  res.writeHead(200,{'Content-Type':'application/xml; charset=utf-8','Cache-Control':'public, max-age=300',...(SEO_NOINDEX?{'X-Robots-Tag':NOINDEX_HTML}:{})});
  res.end(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`);
}
// Картинка-превью долга для соцсетей (1200×630): «осталось N ₽» и прогресс. Рисуется сервером, кэш в памяти
const ogCache = new Map();
// w = true — виджет-полоска для авторов (вставляют к себе картинкой, обновляется сама)
function ogDebt(req, res, id, w = false) {
  const d = db.prepare(`${DEBT_SELECT} WHERE d.id = ? AND d.hidden = 0 AND d.card IS NOT NULL AND u.deleted_at IS NULL AND u.email NOT LIKE 'demo%@vnol.local'`).get(id);
  res.setHeader('X-Robots-Tag','noindex');
  if (!d) { res.writeHead(302, { Location: '/og.png', 'Cache-Control':'no-store' }); return res.end(); }
  const key = `${w ? 'w' : 'd'}${d.id}|${d.paid}|${d.amount}|${d.helpers}|${d.closed_early_at || ''}|${d.title}`;
  let png = ogCache.get(key);
  if (!png) {
    try { png = (w ? renderWidget : renderOg)(d, new URL(PUBLIC_URL).host); } catch (e) { console.error('og', e.message); res.writeHead(302, { Location: '/og.png' }); return res.end(); }
    const pre = key.slice(0, key.indexOf('|') + 1);
    for (const k of ogCache.keys()) if (k.startsWith(pre)) ogCache.delete(k);
    ogCache.set(key, png);
    if (ogCache.size > 300) ogCache.delete(ogCache.keys().next().value);
  }
  const etag = `"${crypto.createHash('sha1').update(key).digest('base64url').slice(0, 20)}"`;
  // виджет висит на чужих страницах — кэш короткий, чтобы прогресс обновлялся
  const cc = w ? 'public, max-age=300' : 'public, max-age=600';
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ETag: etag, 'Cache-Control': cc }); return res.end(); }
  res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': png.length, 'Cache-Control': cc, ETag: etag, 'Cross-Origin-Resource-Policy': 'cross-origin' });
  return res.end(req.method === 'HEAD' ? undefined : png);
}

// ---------- Статика ----------
const TYPES = { '.webp': 'image/webp', '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2' };
function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  if(url.pathname==='/winter/terms' && winter.enabled()){
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-cache',...(SEO_NOINDEX?{'X-Robots-Tag':NOINDEX_HTML}:{})});
    return res.end(req.method==='HEAD'?undefined:`<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#ffffff">
    ${seoHead({title:'Условия публикации · Ёлка желаний',description:'Правила участия, публикации желания, передачи подарка и обращения в поддержку.',pathName:'/winter/terms'})}<link rel="stylesheet" href="/fonts/fonts.css"><link rel="stylesheet" href="/winter/style.css"><link rel="stylesheet" href="/winter/night.css"><link rel="stylesheet" href="/winter/vnol.css?v=11.4"><script src="/winter/theme.js?v=11.4"></script></head>
    <body><header class="top winter-terms-head"><a class="brand" href="/">в ноль.</a><aside><a href="/winter/">К ёлке</a><button type="button" class="theme-switch" id="themeSwitch" aria-label="Тёмная тема"></button></aside></header><main class="winter-terms"><article><p class="winter-terms-k">Условия участия · 18+</p><h1>Ёлка желаний</h1>
    <h2>Публикация и стоимость</h2><p>Участие с 18 лет. На аккаунт можно разместить одно желание. Только самое первое желание на всей ёлке публикуется бесплатно. Каждое следующее стоит 50 ₽ и появляется после подтверждения оплаты банком. Покупка и доставка подарка в цену не входят. Подарок не гарантирован.</p>
    <h2>Данные и доставка</h2><p>Имя, город, текст, ссылки и статус желания общедоступны. Указывайте только пункты выдачи. Адрес выбранного пункта доступен забронировавшему желание Санте на время брони до 48 часов. Для отправки нужны номер и подтверждающий документ без личных данных. Их видит получатель. После подтверждения получения файл и адреса удаляются из карточки.</p>
    <h2>Поддержка и возврат</h2><p>По вопросам размещения, удаления данных или возврата напишите оператору, указав почту аккаунта и дату оплаты. Не отправляйте реквизиты карты. При полном возврате публикация снимается.</p>
    <p>${operatorLine()}</p></article></main><footer class="bottom"><a href="/offer">Оферта</a><a href="/privacy">Конфиденциальность</a><a href="/winter/">Ёлка</a><span>18+</span></footer></body></html>`);

  }
  // Optional seasonal design preview. Keep the usual homepage unless explicitly enabled.
  if (url.pathname === '/winter' || url.pathname === '/winter/' || url.pathname === '/winter/index.html' ||
      (url.pathname === '/' && process.env.WINTER_PREVIEW === '1')) {
    if(!winter.enabled() && process.env.WINTER_PREVIEW!=='1'){res.writeHead(404);return res.end();}
    const live=winter.enabled(),noindex=!live||SEO_NOINDEX;
    if(live&&url.pathname!=='/winter/'){res.writeHead(308,{Location:'/winter/'+url.search,'Cache-Control':'public,max-age=300'});return res.end();}
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store',...(noindex?{'X-Robots-Tag':NOINDEX_HTML}:{})});
    const page=fs.readFileSync(path.join(PUBLIC_DIR,'winter/index.html'),'utf8').replace(/<title>.*?<\/title>/,seoHead({title:'Ёлка желаний — Тайный Санта · в ноль.',description:'Новогодний обмен подарками: выберите желание, станьте Тайным Сантой или разместите своё. Подарок не гарантирован. Условия и правила участия на сайте.',pathName:'/winter/',noindex,jsonld:crumbs(['Ёлка желаний','/winter/'])})).replace('id="content"','id="content" data-nosnippet').replace('id="balls"','id="balls" data-nosnippet').replace('class="random-wish"','class="random-wish" data-nosnippet');
    const html=live?page.replace('/winter/app.js','/winter/live.js').replace('<script type="module" src="/winter/tree.js"></script>','').replace('Демо · 18+','18+').replace('class="brand" href="#feed"','class="brand" href="/"'):page;
    return res.end(req.method==='HEAD'?undefined:html);
  }
  if (url.pathname === `/${INDEXNOW_KEY}.txt`) { res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end(INDEXNOW_KEY); }
  if (url.pathname === '/robots.txt') return robots(res);
  if (url.pathname === '/sitemap.xml') return sitemap(res);
  const og = url.pathname.match(/^\/og\/([dw])\/(\d{1,12})\.png$/);
  if (og) return ogDebt(req, res, Number(og[2]), og[1] === 'w');
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch { res.writeHead(400); return res.end(); }
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep) && file !== PUBLIC_DIR) { res.writeHead(403); return res.end(); }
  const ext = path.extname(file);
  // файлы подтверждения домена (Mail.ru, Яндекс, Google) — отдаём как есть, а не страницей сайта
  if (/^\/(mailru-domain|yandex_|google)[\w-]*\.html$/.test(url.pathname) && fs.existsSync(file)) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    return res.end(fs.readFileSync(file));
  }
  if (ext === '.html' || !ext || path.basename(file).startsWith('.') || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    return renderPage(req, res, url); // страницы сайта — с мета-тегами под каждую
  }
  res.writeHead(200, { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': ext === '.woff2' ? 'public, max-age=31536000, immutable' : ext === '.png' || ext === '.svg' ? 'public, max-age=86400' : 'no-cache' });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

// Разовая починка: помощь по чекам не «назначенному» долгу не копилась к праву — засчитываем её задним числом
if (!kvGet('mig_anydebt')) {
  tx(() => {
    const users = db.prepare(`SELECT DISTINCT i.user_id FROM invoices i JOIN receipts r ON r.invoice_id = i.id JOIN debts d ON d.id = i.debt_id
      WHERE i.status = 'paid' AND i.earn_post = 0 AND i.credit_used = 0 AND i.user_id IS NOT NULL AND d.user_id != i.user_id`).all();
    db.exec(`UPDATE invoices SET earn_post = 1 WHERE status = 'paid' AND earn_post = 0 AND credit_used = 0
      AND id IN (SELECT invoice_id FROM receipts WHERE invoice_id IS NOT NULL)
      AND (user_id IS NULL OR user_id != (SELECT user_id FROM debts WHERE debts.id = invoices.debt_id))`);
    for (const u of users) grantFees(u.user_id);
    kvSet('mig_anydebt', String(users.length));
  });
}

const server = http.createServer((req, res) => {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  let url;
  try { url = new URL(req.url, 'http://x'); } catch { res.writeHead(400); return res.end(); }
  if (url.pathname.startsWith('/api/')) {
    res.setHeader('X-Robots-Tag','noindex, nofollow');
    api(req, res, url).catch((e) => { console.error(e); if (!res.headersSent) send(res, 500, { error: 'Что-то сломалось' }); });
  } else serveStatic(req, res, url);
});
server.headersTimeout = 15000;
server.requestTimeout = 20000;
if (!operator().email) console.error('оферта/политика: не заполнены реквизиты OPERATOR_NAME / OPERATOR_INN / OPERATOR_EMAIL — см. .env.example');
server.listen(PORT, HOST, () => console.log(`в ноль. → http://localhost:${PORT} · помощь: переводом на карту + PDF-чек`));
