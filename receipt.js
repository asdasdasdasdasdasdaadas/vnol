'use strict';
// Автоматическая проверка PDF-чека о переводе на карту автора долга.
// Сверяем: последние 4 цифры карты получателя, сумму, дату (не раньше публикации долга и не старше
// RECEIPT_MAX_DAYS), что перевод не отклонён. Номер операции / отпечаток чека нужны, чтобы один чек
// нельзя было засчитать дважды. Подделку PDF это не исключает — это проверка, а не банковское подтверждение.

const { pdfText } = require('./pdftext');

const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const MSK = 3 * 36e5;

// Текст без пробелов (переводы строк оставляем): PDF банков часто рвут слова и числа пробелами
const compact = (t) => t.replace(/[ \t   ]+/g, '').toLowerCase();

function findAmount(c) {
  const num = '(\\d+)(?:[.,](\\d{1,2}))?';
  const kw = /(?<!комиссия)(?:суммаперевода|суммаоперации|суммаплатежа|суммасписания|суммазачисления|сумма|итого|списано|переведено|зачислено)[:]?\n?/g;
  let m;
  while ((m = kw.exec(c))) {
    const after = c.slice(m.index + m[0].length, m.index + m[0].length + 24);
    if (/^комисс/.test(after)) continue;
    const v = after.match(new RegExp(`^${num}(?:₽|руб|rub|р\\.|р(?![а-я])|\\n|$)`));
    if (v) return Number(v[1]) + (v[2] ? Number(v[2].padEnd(2, '0')) / 100 : 0);
  }
  // запасной путь: единственная ненулевая сумма с ₽ / руб
  const all = new Set();
  for (const a of c.matchAll(new RegExp(`${num}(?:₽|руб|rub)`, 'g'))) {
    const v = Number(a[1]) + (a[2] ? Number(a[2].padEnd(2, '0')) / 100 : 0);
    if (v > 0) all.add(v);
  }
  return all.size === 1 ? [...all][0] : null;
}

// Все суммы с ₽/руб в чеке (у разных банков подписи стоят то до, то после значения)
function allAmounts(c) {
  const out = new Set();
  for (const a of c.matchAll(/(\d+)(?:[.,](\d{1,2}))?(?:₽|руб|rub)/g)) {
    const v = Number(a[1]) + (a[2] ? Number(a[2].padEnd(2, '0')) / 100 : 0);
    if (v > 0) out.add(Math.floor(v));
  }
  return [...out];
}

function findWhen(c) {
  let y, mo, d, rest;
  let m = c.match(/(\d{2})\.(\d{2})\.(\d{4})/);
  if (m) { d = +m[1]; mo = +m[2]; y = +m[3]; rest = c.slice(m.index + m[0].length); }
  else if ((m = c.match(new RegExp(`(\\d{1,2})(${MONTHS.join('|')})(\\d{4})`)))) { d = +m[1]; mo = MONTHS.indexOf(m[2]) + 1; y = +m[3]; rest = c.slice(m.index + m[0].length); }
  else if ((m = c.match(/(\d{4})-(\d{2})-(\d{2})/))) { y = +m[1]; mo = +m[2]; d = +m[3]; rest = c.slice(m.index + m[0].length); }
  else return null;
  if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && y >= 2020 && y <= 2100)) return null;
  const t = rest.slice(0, 40).match(/(\d{2}):(\d{2})(?::(\d{2}))?/);
  const hasTime = !!t && +t[1] < 24 && +t[2] < 60;
  const at = Date.UTC(y, mo - 1, d, hasTime ? +t[1] : 12, hasTime ? +t[2] : 0, hasTime && t[3] ? +t[3] : 0) - MSK; // время в чеках — московское
  return { at, hasTime, stamp: `${y}-${mo}-${d}${hasTime ? ` ${t[0]}` : ''}` };
}

function findOpId(text) {
  const c = text.replace(/[ \t   ]+/g, '');
  const m = c.match(/(?:номер(?:документа|операции|квитанции|транзакции|платежа|перевода)|идентификатор(?:операции|платежа|перевода)?|квитанция|№операции|№документа|№квитанции|кодоперации|idоперации|идентификаторсбп)[:№#n\n]*([a-z0-9][a-z0-9\-]{5,40})/i);
  return m ? m[1].toUpperCase() : null;
}

function last4s(c) {
  const out = new Set();
  for (const m of c.matchAll(/(?:[*•·xх]{2,}|\.{3,})(\d{4})(?!\d)/gi)) out.add(m[1]);
  return out;
}

// pdf: Buffer; opts: { last4, notBefore (мс), now, maxDays }
function checkReceipt(pdf, { last4, notBefore = 0, now = Date.now(), maxDays = 3 }) {
  let text;
  try { text = pdfText(pdf); } catch (e) { return { error: e.message || 'Не получилось прочитать PDF' }; }
  if (text.replace(/\s/g, '').length < 20) return { error: 'В PDF нет текста — нужен чек, скачанный из приложения банка, а не скриншот или скан' };
  const c = compact(text);
  if (/(отклон|отменен|отменён|неуспеш|невыполн|непроведен|непрошел|непрошёл|ошибка|вобработке|ожидаетподтвержд)/.test(c)) {
    return { error: 'Чек не подтверждает успешный перевод. Если перевод ещё в обработке — приложи чек, когда он пройдёт' };
  }
  const cards = last4s(c);
  if (!cards.size) return { error: 'В чеке не видно карту получателя. Переводи по номеру карты и приложи чек этого перевода' };
  if (!cards.has(String(last4))) return { error: `В чеке другая карта получателя — нужен перевод на карту •••• ${last4}` };
  const amount = findAmount(c);
  if (!amount) return { error: 'Не нашли в чеке сумму перевода' };
  const when = findWhen(c);
  if (!when) return { error: 'Не нашли в чеке дату перевода' };
  const day = 864e5;
  if (when.at > now + (when.hasTime ? 36e5 : day)) return { error: 'Дата в чеке — в будущем' };
  if (when.at < now - maxDays * day) return { error: `Чек старше ${maxDays} дней — принимаем только свежие переводы` };
  if (when.at < notBefore - (when.hasTime ? 10 * 60e3 : day)) return { error: 'Перевод сделан раньше, чем опубликован долг' };
  const opId = findOpId(text);
  if (!opId && !when.hasTime) return { error: 'В чеке нет ни номера операции, ни времени — такой чек не можем засчитать' };
  return { amount: Math.floor(amount), opId, at: when.at, fingerprint: `${last4}|${Math.round(amount * 100)}|${when.stamp}` };
}

// Автомодерация: вердикт по чеку.
//   reject — в чеке явное противоречие (другая карта, перевод не прошёл, старая дата) — не засчитываем;
//   flag   — чек не удалось разобрать полностью — засчитываем, но кладём в очередь админу;
//   ok     — карта, сумма и дата сошлись.
// opts: { last4, notBefore, now, maxDays }
function moderateReceipt(pdf, { last4, notBefore = 0, now = Date.now(), maxDays = 3 }) {
  let text;
  try { text = pdfText(pdf); } catch (e) { return { verdict: 'flag', reason: 'PDF не читается: ' + (e.message || 'ошибка') }; }
  if (text.replace(/\s/g, '').length < 20) return { verdict: 'flag', reason: 'В PDF нет текста (скан или картинка)' };
  const c = compact(text);
  if (/(отклон|отменен|отменён|неуспеш|невыполн|непроведен|непрошел|непрошёл|ошибкаперевода|вобработке|ожидаетподтвержд)/.test(c)) {
    return { verdict: 'reject', reason: 'Чек не подтверждает успешный перевод. Если перевод ещё в обработке — приложи чек, когда он пройдёт' };
  }
  const flags = [];
  const cards = last4s(c);
  if (cards.size && !cards.has(String(last4))) return { verdict: 'reject', reason: `В чеке другая карта получателя — нужен перевод на карту •••• ${last4}` };
  if (!cards.size) flags.push('не видно карту получателя');
  const amount = findAmount(c);
  const amounts = allAmounts(c);
  if (!amount && !amounts.length) flags.push('не нашли сумму');
  const when = findWhen(c);
  if (when) {
    const day = 864e5;
    if (when.at > now + (when.hasTime ? 36e5 : day)) return { verdict: 'reject', reason: 'Дата в чеке — в будущем' };
    if (when.at < now - maxDays * day) return { verdict: 'reject', reason: `Чек старше ${maxDays} дней — принимаем только свежие переводы` };
    if (when.at < notBefore - (when.hasTime ? 10 * 60e3 : day)) return { verdict: 'reject', reason: 'Перевод сделан раньше, чем опубликован долг' };
  } else flags.push('не нашли дату');
  const opId = findOpId(text);
  // отпечаток перевода: карта + точное время (с секундами), а без времени — ещё и сумма
  const fp = when && (when.hasTime ? `${last4}|${when.stamp}` : amount ? `${last4}|${Math.round(amount * 100)}|${when.stamp}` : null);
  const out = { amount: amount ? Math.floor(amount) : null, amounts, opId, at: when ? when.at : null, fingerprint: fp };
  return flags.length ? { verdict: 'flag', reason: 'Чек разобран не полностью: ' + flags.join(', '), ...out } : { verdict: 'ok', ...out };
}

module.exports = { checkReceipt, moderateReceipt, pdfText, allAmounts };
