'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { createTraffic, moscowDayStart, moscowDate, moscowPeriods, DAY_MS } = require('../site-analytics');

test('Moscow midnight and inclusive 7/30-day period starts', () => {
  const midnight = Date.parse('2026-12-24T21:00:00.000Z');
  assert.equal(moscowDate(midnight - 1), '2026-12-24');
  assert.equal(moscowDate(midnight), '2026-12-25');
  assert.equal(moscowDayStart(midnight - 1), midnight - DAY_MS);
  assert.equal(moscowDayStart(midnight), midnight);
  assert.deepEqual(moscowPeriods(midnight + 100), {
    today: midnight, week: midnight - 6 * DAY_MS, month: midnight - 29 * DAY_MS, all: 0,
  });
});

test('daily visit counts deduplicate, split at Moscow midnight and preserve aggregates', () => {
  const db = new DatabaseSync(':memory:');
  const start = Date.parse('2026-12-24T20:45:00.000Z'); // 23:45 MSK
  let now = start;
  try {
    let traffic = createTraffic(db, { clock: () => now });
    const tab = 'a'.repeat(24), other = 'b'.repeat(24);
    assert.equal(traffic.record('bad'), false);
    assert.equal(traffic.daily(now, 2).days[0].visits, null);
    traffic.record(tab);
    now += 30e3;
    traffic.record(tab);
    traffic.record(other);
    assert.equal(traffic.daily(now, 1).days[0].visits, 2);
    assert.equal(traffic.daily(now, 1).days[0].tabs, 2);
    // 30-second heartbeat is cached, not written to disk.
    assert.equal(db.prepare('SELECT MIN(last_seen) AS n FROM site_traffic_active').get().n, start);
    now = Date.parse('2026-12-24T21:00:00.000Z');
    traffic.record(tab); // same tab, new Moscow day
    now += 29 * 60e3;
    traffic.record(tab); // activity within 30 min
    now += 30 * 60e3;
    traffic.record(tab); // repeat visit, same unique tab
    assert.deepEqual(traffic.daily(now, 3).days.map(d => [d.date, d.visits, d.tabs]), [
      ['2026-12-23', null, null], ['2026-12-24', 2, 2], ['2026-12-25', 2, 1],
    ]);
    // Simulate process restart; no new visit within half an hour.
    traffic = createTraffic(db, { clock: () => now });
    now += 30e3;
    traffic.record(tab);
    assert.equal(traffic.daily(now, 1).days[0].visits, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM site_traffic_active').get().n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM site_traffic_days').get().n, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM site_traffic_active WHERE tab_hash = ?').get(tab).n, 0);
    // Exact in-process 30-minute threshold uses even the cached heartbeat.
    now += 20e3;
    traffic.record(tab);
    now += 29 * 60e3 + 45e3;
    traffic.record(tab);
    assert.equal(traffic.daily(now, 1).days[0].visits, 2);
    now += 30 * 60e3;
    traffic.record(tab);
    assert.equal(traffic.daily(now, 1).days[0].visits, 3);
    // Persistent storage remains bounded by daily cap; existing tabs still count.
    db.prepare('UPDATE site_traffic_days SET tabs = 500000').run();
    assert.equal(traffic.record('c'.repeat(24)), false);
    assert.equal(traffic.daily(now, 1).days[0].capped, true);
  } finally { db.close(); }
});

async function getPort() {
  const socket = net.createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return port;
}

test('admin routes: real HTTP, same Moscow day for money/people/debts and traffic', { timeout: 20000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vnol-admin-'));
  const file = path.join(tmp, 'test.sqlite'), preload = path.join(tmp, 'clock.cjs');
  const now = Date.parse('2026-12-24T21:15:00.000Z'), day = moscowDayStart(now), starts = moscowPeriods(now);
  fs.writeFileSync(preload, 'Date.now = () => ' + now + ';\n');
  const port = await getPort(), base = 'http://127.0.0.1:' + port;
  const child = spawn(process.execPath, ['--require', preload, 'server.js'], {
    cwd: path.join(__dirname, '..'), env: { ...process.env, PORT: String(port), HOST: '127.0.0.1',
      PUBLIC_URL: base, DB_FILE: file, NO_DEMO: '1', ADMIN_EMAILS: 'test-admin@example.invalid',
      TG_BOT_TOKEN: '', TG_CHAT_ID: '', TBANK_TERMINAL_KEY: '', TBANK_PASSWORD: '', WINTER_LIVE: '1', WINTER_PAYMENTS: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', d => { log += d; }); child.stderr.on('data', d => { log += d; });
  const fetchApi = (route, body, cookie, headers = {}) => fetch(base + '/api' + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'User-Agent': 'Mozilla/5.0 TestBrowser', ...(cookie ? { Cookie: cookie } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  try {
    for (let i = 0; ; i++) {
      if (child.exitCode !== null || i >= 100) throw new Error('Server did not start: ' + log);
      if (await fetchApi('/online').then(r => r.status === 200, () => false)) break;
      await new Promise(r => setTimeout(r, 50));
    }
    const register = async (name, email) => {
      const r = await fetchApi('/register', { name, email, password: 'test-password-123', consent: true, adult: true });
      assert.equal(r.status, 200);
      return r.headers.getSetCookie().map(x => x.split(';')[0]).join('; ');
    };
    const admin = await register('Тест админ', 'test-admin@example.invalid');
    const ordinary = await register('Тест пользователь', 'test-user@example.invalid');
    assert.equal((await fetchApi('/admin/traffic')).status, 404);
    assert.equal((await fetchApi('/admin/traffic', undefined, ordinary)).status, 404);
    const db = new DatabaseSync(file);
    try {
      db.exec('PRAGMA busy_timeout = 3000');
      const debtor = db.prepare('INSERT INTO users (name,email,pass,created_at) VALUES (?,?,?,?)')
        .run('Тест долг', 'debtor@example.invalid', 'unused', day - 1).lastInsertRowid;
      db.prepare('INSERT INTO users (name,email,pass,created_at) VALUES (?,?,?,?)')
        .run('Тест ровно в полночь', 'midnight@example.invalid', 'unused', day);
      const did = db.prepare('INSERT INTO debts (user_id,title,story,amount,paid,created_at) VALUES (?,?,?,?,?,?)')
        .run(debtor, 'Тестовый долг', 'Тестовый текст истории', 1000, 600, day - DAY_MS).lastInsertRowid;
      for (const [amount, time] of [[100, day - 1], [200, day], [300, now]]) {
        db.prepare('INSERT INTO payments (debt_id,amount,created_at) VALUES (?,?,?)').run(did, amount, time);
      }
      let i = 0;
      for (const [amount, time] of [[100, starts.month - 1], [200, starts.month], [300, starts.week - 1],
        [400, starts.week], [500, day - 1], [600, day], [700, now], [800, now + 1]]) {
        db.prepare("INSERT INTO promos (order_id, debt_id, user_id, kind, amount, status, created_at, paid_at) VALUES (?,?,?,'post',?,'confirmed',?,?)")
          .run('fixture-' + ++i, did, debtor, amount * 100, time, time);
      }
      db.prepare("INSERT INTO winter_wishes (owner,order_id,paid,info,pickup,created,paid_at,amount) VALUES (?,?,'confirmed','{}','{}',?,?,?)")
        .run(debtor, 'tree-fixture-admin', day, day, 5000);
    } finally { db.close(); }
    const debts = await fetchApi('/admin/debts', undefined, admin).then(r => r.json());
    assert.equal(debts.date, '2026-12-25');
    assert.equal(debts.summary.raisedDay, 500);
    assert.equal(debts.summary.paymentsDay, 2);
    assert.equal(debts.summary.usersDay, 3);
    assert.equal(debts.rows[0].day, 500);
    const payments = await fetchApi('/admin/payments', undefined, admin).then(r => r.json());
    assert.equal(payments.periods.today.sum, 1350);
    assert.equal(payments.periods.today.winter.sum, 50);
    assert.equal(payments.periods.week.sum, 2250);
    assert.equal(payments.periods.month.sum, 2750);
    assert.equal(payments.byDay.at(-1).sum, payments.periods.today.sum);
    assert.equal(payments.byDay.reduce((s, d) => s + d.sum, 0), payments.periods.month.sum);
    assert.equal(payments.hourOfDay.reduce((s, d) => s + d.sum, 0), payments.periods.month.sum);
    assert.equal((await fetchApi('/admin/payments', undefined, ordinary)).status, 404);
    const tab = 'a'.repeat(24);
    for (let i = 0; i < 3; i++) assert.equal((await fetchApi('/ping', { id: tab })).status, 200);
    await fetchApi('/ping', { id: 'b'.repeat(24) }, ordinary);
    await fetchApi('/ping', { id: 'c'.repeat(24) }, admin);
    await fetchApi('/ping', { id: 'd'.repeat(24) }, undefined, { 'User-Agent': 'googlebot' });
    const trafficRes = await fetchApi('/admin/traffic', undefined, admin);
    assert.equal(trafficRes.headers.get('cache-control'), 'no-store');
    const data = await trafficRes.json();
    assert.equal(data.days.length, 30);
    assert.equal(data.days.at(-2).visits, null);
    assert.deepEqual([data.days.at(-1).visits, data.days.at(-1).tabs], [2, 2]);
    assert.equal(JSON.stringify(data).includes(tab), false);
    assert.equal((await fetchApi('/ping', { id: 'e'.repeat(24) }, undefined, { Origin: 'https://example.invalid' })).status, 403);
    assert.match(await fetch(base + '/winter/').then(r => r.text()), /\/winter\/live\.js/);
    assert.match(await fetch(base + '/winter/live.js').then(r => r.text()), /vnolPresence\(\)/);
    assert.match(await fetch(base + '/').then(r => r.text()), /\/presence\.js/);
  } finally {
    if (child.exitCode === null) { const exit = once(child, 'exit'); child.kill(); await exit; }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
