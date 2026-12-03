'use strict';
// Письма через SMTP без зависимостей: порт 465 — сразу TLS, иначе (587/25) — STARTTLS. AUTH PLAIN/LOGIN.
// Настройки в /etc/vnol/vnol.env: SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM.
const net = require('node:net');
const tls = require('node:tls');
const crypto = require('node:crypto');

const CFG = {
  host: (process.env.SMTP_HOST || '').trim(),
  port: Number(process.env.SMTP_PORT) || 465,
  user: (process.env.SMTP_USER || '').trim(),
  pass: process.env.SMTP_PASS || '',
  from: (process.env.SMTP_FROM || process.env.SMTP_USER || '').trim(),
  name: (process.env.SMTP_FROM_NAME || 'в ноль.').trim(),
  insecure: process.env.SMTP_INSECURE === '1', // только для локальной проверки с тестовым сервером
};
const enabled = () => !!(CFG.host && CFG.from);

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const header = (s) => /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`;
const wrap76 = (s) => s.replace(/.{1,76}/g, '$&\r\n');

function message({ to, subject, text, html }) {
  const domain = CFG.from.split('@')[1] || 'localhost';
  const id = `<${crypto.randomUUID()}@${domain}>`;
  const boundary = 'b' + crypto.randomBytes(12).toString('hex');
  const head = [
    `From: ${header(CFG.name)} <${CFG.from}>`, `To: <${to}>`, `Subject: ${header(subject)}`,
    `Date: ${new Date().toUTCString()}`, `Message-ID: ${id}`, 'MIME-Version: 1.0', 'Auto-Submitted: auto-generated',
  ];
  if (!html) return [...head, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', wrap76(b64(text))].join('\r\n');
  return [...head, `Content-Type: multipart/alternative; boundary="${boundary}"`, '',
    `--${boundary}`, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', wrap76(b64(text)),
    `--${boundary}`, 'Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: base64', '', wrap76(b64(html)),
    `--${boundary}--`, ''].join('\r\n');
}

// Диалог с SMTP-сервером: читаем ответы построчно (многострочные «250-…» склеиваем)
function session(sock) {
  let buf = '', waiter = null, err = null;
  const lines = [];
  const pump = () => {
    if (!waiter) return;
    if (err) { const w = waiter; waiter = null; return w.reject(err); }
    const i = lines.findIndex((l) => /^\d{3} /.test(l) || /^\d{3}$/.test(l));
    if (i < 0) return;
    const got = lines.splice(0, i + 1), w = waiter; waiter = null;
    w.resolve({ code: Number(got[i].slice(0, 3)), text: got.join('\n') });
  };
  const onData = (d) => { buf += d.toString('utf8'); let k; while ((k = buf.indexOf('\r\n')) >= 0) { lines.push(buf.slice(0, k)); buf = buf.slice(k + 2); } pump(); };
  const onErr = (e) => { err = e; pump(); };
  const attach = (s) => { s.on('data', onData); s.on('error', onErr); s.on('close', () => onErr(new Error('smtp closed'))); };
  attach(sock);
  return {
    read: () => new Promise((resolve, reject) => { waiter = { resolve, reject }; pump(); }),
    attach, detach: (s) => { s.removeListener('data', onData); s.removeListener('error', onErr); s.removeAllListeners('close'); },
  };
}

async function send({ to, subject, text, html }) {
  if (!enabled()) throw new Error('smtp off');
  if (!/^[^\s@<>]+@[^\s@<>]+$/.test(to)) throw new Error('bad rcpt');
  const tlsOpts = { ...(net.isIP(CFG.host) ? {} : { servername: CFG.host }), rejectUnauthorized: !CFG.insecure, minVersion: 'TLSv1.2' };
  let sock = await new Promise((resolve, reject) => {
    const s = CFG.port === 465 ? tls.connect({ host: CFG.host, port: CFG.port, ...tlsOpts }, () => resolve(s)) : net.connect(CFG.port, CFG.host, () => resolve(s));
    s.once('error', reject);
    s.setTimeout(20000, () => s.destroy(new Error('smtp timeout')));
  });
  let io = session(sock);
  const cmd = async (line, ok) => {
    if (line != null) sock.write(line + '\r\n');
    const r = await io.read();
    if (!ok.includes(r.code)) throw new Error(`smtp ${r.code}: ${r.text.slice(0, 200)}`);
    return r;
  };
  try {
    await cmd(null, [220]);
    const helo = 'vnol';
    let ehlo = await cmd(`EHLO ${helo}`, [250]);
    if (CFG.port !== 465) {
      if (!/STARTTLS/i.test(ehlo.text)) throw new Error('no STARTTLS');
      await cmd('STARTTLS', [220]);
      io.detach(sock);
      sock = await new Promise((resolve, reject) => { const s = tls.connect({ socket: sock, ...tlsOpts }, () => resolve(s)); s.once('error', reject); });
      sock.setTimeout(20000, () => sock.destroy(new Error('smtp timeout')));
      io = session(sock);
      ehlo = await cmd(`EHLO ${helo}`, [250]);
    }
    if (CFG.user) {
      if (/AUTH[ =][^\n]*PLAIN/i.test(ehlo.text)) await cmd(`AUTH PLAIN ${b64(`\0${CFG.user}\0${CFG.pass}`)}`, [235]);
      else { await cmd('AUTH LOGIN', [334]); await cmd(b64(CFG.user), [334]); await cmd(b64(CFG.pass), [235]); }
    }
    await cmd(`MAIL FROM:<${CFG.from}>`, [250]);
    await cmd(`RCPT TO:<${to}>`, [250, 251]);
    await cmd('DATA', [354]);
    const body = message({ to, subject, text, html }).replace(/^\./gm, '..');
    await cmd(body + '\r\n.', [250]);
    sock.write('QUIT\r\n');
  } finally { setTimeout(() => sock.destroy(), 500).unref(); }
}

module.exports = { send, enabled };
