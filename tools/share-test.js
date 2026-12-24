'use strict';
// Run: node --test tools/share-test.js
// Only synthetic data in an isolated in-memory app; no bank or production calls.
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const http = require('node:http');
const path = require('node:path');

test('sharing: receipt review, guest/account privacy and confirmed progress', { timeout: 20000 }, async (t) => {
  const host = '127.0.0.1';
  const probe = http.createServer();
  probe.listen(0, host);
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const origin = 'http://' + host + ':' + port;
  const app = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: { PATH: process.env.PATH, HOST: host, PORT: String(port), DB_FILE: ':memory:',
      INDEXNOW: '0', NO_DEMO: '1', ADMIN_EMAILS: 'share-admin@example.org',
      TG_BOT_TOKEN: '', TG_CHAT_ID: '', TBANK_TERMINAL_KEY: '', TBANK_PASSWORD: '', PUBLIC_URL: origin },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(() => app.kill());
  await Promise.race([once(app.stdout, 'data'), once(app, 'exit').then(() => { throw Error('server failed'); })]);
  function client() {
    const jar = new Map();
    return async (route = 'me', body, expected = 200) => {
      const res = await fetch(origin + '/api/' + route, {
        method: body ? 'POST' : 'GET',
        headers: { Origin: origin, Cookie: [...jar.values()].join('; '), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      for (const c of res.headers.getSetCookie()) jar.set(c.split('=')[0], c.split(';')[0]);
      const raw = await res.text();
      assert.equal(res.status, expected, route + ' ' + raw.slice(0, 180));
      return JSON.parse(raw);
    };
  }
  const owner = client(), donor = client(), stranger = client(), admin = client();
  const password = 'share-test-2026';
  await owner('register', { name: 'Автор', email: 'share-author@example.org', password, adult: true, consent: true });
  await admin('register', { name: 'Админ', email: 'share-admin@example.org', password, adult: true, consent: true });
  await donor(); await stranger();
  const { id } = await owner('debts', {
    title: 'Тест', story: 'Синтетическая история для теста', amount: 1000,
    card: '4111111111111111', consentPublic: true, truth: true, cardPublic: true,
  });
  const debt = 'debts/' + id + '/';
  // Deliberately incomplete image fixture: exercises the manual moderation queue.
  const fixture = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(250, 42)]).toString('base64');
  const r = await donor(debt + 'receipt', { pdf: fixture, amount: 100 });
  assert.equal(r.receiptStatus, 'flag');
  assert.equal(r.paid, 100);
  const history = await donor(debt + 'my-help');
  assert.equal(history.receipts.length, 1);
  assert.equal(history.receipts[0].status, 'flag');
  assert.deepEqual(Object.keys(history.receipts[0]).sort(), ['amount', 'createdAt', 'id', 'status']);
  const rid = history.receipts[0].id;
  assert.deepEqual(await stranger(debt + 'my-help'), { receipts: [] });
  assert.deepEqual(await owner(debt + 'my-help'), { receipts: [] });
  assert.deepEqual(await admin(debt + 'my-help'), { receipts: [] });
  await stranger(debt + 'share-progress', undefined, 404);
  const initial = { id, amount: 1000, paid: 0, pending: 100, closedEarly: false, referral: '1' };
  assert.deepEqual((await owner(debt + 'share-progress')).progress, initial);
  await admin('admin/receipts/' + rid + '/ok', {});
  assert.equal((await donor(debt + 'my-help')).receipts[0].status, 'ok');
  assert.deepEqual((await owner(debt + 'share-progress')).progress, { ...initial, paid: 100, pending: 0 });
  await donor('register', { name: 'Помощник', email: 'share-donor@example.org', password, adult: true, consent: true });
  assert.equal((await donor(debt + 'my-help')).receipts[0].status, 'ok');
  await donor('logout', {});
  assert.deepEqual(await donor(debt + 'my-help'), { receipts: [] });
  await donor('login', { email: 'share-donor@example.org', password });
  await admin('admin/receipts/' + rid + '/revert', {});
  assert.equal((await donor(debt + 'my-help')).receipts[0].status, 'reverted');
  assert.deepEqual((await owner(debt + 'share-progress')).progress, { ...initial, pending: 0 });
});
