'use strict';
// Web Push без внешних библиотек: VAPID (RFC 8292) + шифрование содержимого aes128gcm (RFC 8291).
// Ключи VAPID создаются при первом запуске и хранятся в базе (таблица kv).

const crypto = require('node:crypto');

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const fromB64u = (s) => Buffer.from(String(s), 'base64url');

// Куда разрешено отправлять пуши: только адреса настоящих push-сервисов браузеров (защита от SSRF —
// иначе через «подписку» можно было бы заставить сервер ходить по любому адресу).
const PUSH_HOSTS = (process.env.PUSH_HOSTS || 'fcm.googleapis.com,.push.services.mozilla.com,.notify.windows.com,web.push.apple.com,.push.apple.com')
  .split(',').map((h) => h.trim()).filter(Boolean);
function allowedEndpoint(endpoint) {
  let u;
  try { u = new URL(endpoint); } catch { return false; }
  const local = process.env.PUSH_HOSTS && (u.hostname === '127.0.0.1' || u.hostname === 'localhost'); // только для тестов
  if (u.protocol !== 'https:' && !local) return false;
  return PUSH_HOSTS.some((h) => (h.startsWith('.') ? u.hostname.endsWith(h) : u.hostname === h));
}

function createPush({ db, kvGet, kvSet, subject }) {
  db.exec(`CREATE TABLE IF NOT EXISTS push_subs (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`);

  // VAPID-ключи: создаём один раз
  let pem = kvGet('vapid_private');
  if (!pem) {
    const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    kvSet('vapid_private', pem);
  }
  const vapidKey = crypto.createPrivateKey(pem);
  const jwk = crypto.createPublicKey(vapidKey).export({ format: 'jwk' });
  const publicKey = b64u(Buffer.concat([Buffer.from([4]), fromB64u(jwk.x), fromB64u(jwk.y)])); // 65 байт, несжатый

  const jwtCache = new Map();
  function vapidAuth(endpoint) {
    const aud = new URL(endpoint).origin;
    const c = jwtCache.get(aud);
    if (c && c.exp - 3600 > Date.now() / 1000) return c.header;
    const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
    const unsigned = `${b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))}.${b64u(JSON.stringify({ aud, exp, sub: subject }))}`;
    const sig = crypto.sign('sha256', Buffer.from(unsigned), { key: vapidKey, dsaEncoding: 'ieee-p1363' });
    const header = `vapid t=${unsigned}.${b64u(sig)}, k=${publicKey}`;
    jwtCache.set(aud, { exp, header });
    return header;
  }

  // RFC 8291: шифруем содержимое ключами подписки браузера
  function encrypt(payload, p256dh, authSecret) {
    const uaPublic = fromB64u(p256dh), auth = fromB64u(authSecret);
    const ecdh = crypto.createECDH('prime256v1');
    const asPublic = ecdh.generateKeys();
    const shared = ecdh.computeSecret(uaPublic);
    const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
    const prkKey = hmac(auth, shared);
    const ikm = hmac(prkKey, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]));
    const salt = crypto.randomBytes(16);
    const prk = hmac(salt, ikm);
    const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
    const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
    const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
    const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
    const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
    return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
  }

  async function sendOne(sub, message) {
    const res = await fetch(sub.endpoint, {
      method: 'POST',
      headers: {
        Authorization: vapidAuth(sub.endpoint),
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: '86400',
        Urgency: 'normal',
      },
      body: encrypt(JSON.stringify(message), sub.p256dh, sub.auth),
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 404 || res.status === 410) { // подписка больше не действует
      db.prepare('DELETE FROM push_subs WHERE id = ?').run(sub.id);
    } else if (!res.ok) {
      console.error(`push ${new URL(sub.endpoint).host}: ${res.status} ${(await res.text().catch(() => '')).slice(0, 200)}`);
    }
    return res.status;
  }

  // Не ждём отправки: уведомление не должно тормозить оплату или вывод
  function notifyUser(userId, { title, body, url = '/', tag }) {
    if (!userId) return;
    if (process.env.PUSH_DEBUG === '1') console.error(`push-debug ${userId} ${title} | ${body}`); // для тестов
    const subs = db.prepare('SELECT * FROM push_subs WHERE user_id = ?').all(userId);
    for (const sub of subs) {
      sendOne(sub, { title, body, url, tag }).catch((e) => console.error('push:', e.message));
    }
  }

  function subscribe(userId, sub) {
    const endpoint = String(sub?.endpoint || '');
    const p256dh = String(sub?.keys?.p256dh || ''), auth = String(sub?.keys?.auth || '');
    if (endpoint.length > 1000 || !allowedEndpoint(endpoint)) return 'Этот браузер не поддерживается';
    if (fromB64u(p256dh).length !== 65 || fromB64u(auth).length !== 16) return 'Неверная подписка';
    if (db.prepare('SELECT COUNT(*) AS c FROM push_subs WHERE user_id = ?').get(userId).c >= 10) {
      db.prepare('DELETE FROM push_subs WHERE id = (SELECT id FROM push_subs WHERE user_id = ? ORDER BY id LIMIT 1)').run(userId);
    }
    db.prepare(`INSERT INTO push_subs (user_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`)
      .run(userId, endpoint, p256dh, auth, Date.now());
    return null;
  }
  function unsubscribe(userId, endpoint) {
    db.prepare('DELETE FROM push_subs WHERE user_id = ? AND endpoint = ?').run(userId, String(endpoint || ''));
  }
  const hasSubs = (userId) => !!db.prepare('SELECT 1 FROM push_subs WHERE user_id = ? LIMIT 1').get(userId);

  return { publicKey, notifyUser, subscribe, unsubscribe, hasSubs };
}

module.exports = { createPush, allowedEndpoint };
