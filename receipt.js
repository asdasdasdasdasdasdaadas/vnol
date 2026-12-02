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
    const v = after.match(new RegExp(`^${num}(?:₽|руб|rub|rur|р\\.|р(?![а-я])|\\n|$)`));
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
  const m = c.match(/(?:номер(?:документа|операции|квитанции|транзакции|платежа|перевода)|идентификатор(?:операции|платежа|перевода)?|квитанция|№операции|№документа|№квитанции|кодоперации|id\\n?операции|идентификаторсбп)[:№#n\n]*([a-z0-9][a-z0-9\-]{5,40})(?![a-z0-9\-*•·x])/i);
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

// ================= Автомодерация =================
// Главный принцип: ОТКАЗ — только при явном противоречии (карта получателя другая, перевод отклонён,
// перевод раньше публикации долга, этот перевод уже засчитан). Всё, что не удалось уверенно разобрать
// (другая вёрстка, нет карты, перевод по СБП, скриншот, старая дата, чужой часовой пояс), — засчитываем,
// но кладём в очередь админу. Так настоящий чек не «застревает».

// Пробелы всех видов (обычный, неразрывный, узкие — банки любят их в суммах «1 000,00»)
const SPACES = /[ \t   -​  　]+/g;
const squash = (t) => t.replace(SPACES, "").toLowerCase().replace(/ё/g, "е");
const isFiller = (l) => !l || /^[.\-–—_=·•*]+$/.test(l); // пустые строки и «точки-разделители»

// Маски карт: **** 1234, •• 1234, 2200 70** **** 1234, XXXX1234, …1234, *1234
const MASK = /(?:[*•·∙●xх…]+|\.{3,})(\d{4})(?!\d)/g;
const SENDER = /(отправител|откуда|откого|списан|скарты|сосчет|источник|плательщ|счетотправ|картаотправ|отправка|снят)/;
const RECIPIENT = /(получател|куда|кому|накарту|зачислен|бенефициар|картаполуч|наименованиеполуч)/;
const roleOf = (l) => !l ? null : SENDER.test(l) ? "sender" : RECIPIENT.test(l) ? "recipient" : null;

// Карты в чеке с ролью: подпись бывает в той же строке, строкой выше или (в некоторых банках) строкой ниже
function cardsIn(lines) {
  const out = [];
  lines.forEach((line, i) => {
    for (const m of line.matchAll(MASK)) {
      let role = roleOf(line.slice(0, m.index));
      if (!role) { for (let j = i - 1; j >= 0 && j >= i - 3; j--) { if (isFiller(lines[j])) continue; role = roleOf(lines[j]); break; } }
      if (!role) { for (let j = i + 1; j < lines.length && j <= i + 3; j++) { if (isFiller(lines[j])) continue; role = roleOf(lines[j]); break; } }
      out.push({ last4: m[1], role });
    }
    // «Карта получателя: 1234» без маски
    const bare = line.match(/(?:картаполучателя|номеркартыполучателя|наkарту|накарту)[:№]*(\d{4})$/);
    if (bare) out.push({ last4: bare[1], role: "recipient" });
  });
  return out;
}

// Все суммы с валютой: «1 000,00 ₽», «1000 руб.», «1000.00 RUB», «1000 р.»
function allAmounts(c) {
  const out = new Set();
  for (const a of c.matchAll(/(\d{1,9})(?:[.,](\d{1,2}))?(?:₽|руб|rub|rur|р\.|р(?![а-я]))/g)) {
    const v = Number(a[1]);
    if (v > 0) out.add(v);
  }
  return [...out];
}

// Даты: 02.12.2026, 02.12.26, 02/12/2026, 2026-12-02, «2 декабря 2026», «2 дек. 2026», «2 декабря, 09:08» (без года)
const MON = [["январ", "янв"], ["феврал", "фев"], ["март", "мар"], ["апрел", "апр"], ["мая", "май"], ["июн"], ["июл"], ["август", "авг"], ["сентябр", "сент", "сен"], ["октябр", "окт"], ["ноябр", "ноя"], ["декабр", "дек"]];
const MON_RE = MON.flat().sort((a, b) => b.length - a.length).join("|");
const monthOf = (w) => MON.findIndex((v) => v.some((x) => w.startsWith(x))) + 1;
function allDates(c, now) {
  const found = [];
  const push = (idx, len, y, mo, d) => {
    if (y < 100) y += 2000;
    if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && y >= 2020 && y <= 2100)) return;
    const near = c.slice(Math.max(0, idx - 12), idx) + "|" + c.slice(idx + len, idx + len + 24);
    const t = near.match(/(?:^|[^\d])([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?/);
    const at = Date.UTC(y, mo - 1, d, t ? +t[1] : 12, t ? +t[2] : 0, t && t[3] ? +t[3] : 0) - MSK;
    found.push({ at, hasTime: !!t, hasSec: !!(t && t[3]), stamp: y + "-" + mo + "-" + d + (t ? " " + t[1].padStart(2, "0") + ":" + t[2] + (t[3] ? ":" + t[3] : "") : "") });
  };
  for (const m of c.matchAll(/(?<!\d)(\d{1,2})[./](\d{1,2})[./](\d{4}|\d{2})(?!\d)/g)) push(m.index, m[0].length, +m[3], +m[2], +m[1]);
  for (const m of c.matchAll(/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g)) push(m.index, m[0].length, +m[1], +m[2], +m[3]);
  for (const m of c.matchAll(new RegExp("(?<!\\d)(\\d{1,2}) ?(" + MON_RE + ")[а-я]*\\.?,? ?(\\d{4})?(?: ?г\\.?| ?года)?", "g"))) {
    let y = m[3] ? +m[3] : new Date(now + MSK).getUTCFullYear();
    // без года и «в будущем» — значит, прошлый год (чек от 31 декабря, приложен 1 января)
    if (!m[3] && Date.UTC(y, monthOf(m[2]) - 1, +m[1]) - MSK > now + 864e5) y -= 1;
    push(m.index, m[0].length, y, monthOf(m[2]), +m[1]);
  }
  return found;
}
// Дата операции — самая поздняя правдоподобная (в подвале бывают даты лицензий, договоров и т. п.)
function pickWhen(c, now) {
  const all = allDates(c, now).filter((d) => d.at <= now + 14 * 36e5); // часовые пояса до МСК+9 и время устройства
  if (!all.length) return null;
  const timed = all.filter((d) => d.hasTime);
  return (timed.length ? timed : all).sort((a, b) => b.at - a.at)[0];
}

function opIdOf(text) {
  const c = text.replace(SPACES, "");
  const m = c.match(/(?:номер(?:документа|операции|квитанции|транзакции|платежа|перевода|чека)(?:вбанке)?|идентификатор(?:операции|платежа|перевода)?(?:всбп)?|квитанция|№операции|№документа|№квитанции|№чека|кодоперации|id\n?операции|идентификаторсбп|operationid|transactionid)[:№#n\n]*([a-z0-9][a-z0-9\-]{5,40})(?![a-z0-9\-*•·x])/i);
  return m ? m[1].toUpperCase() : null;
}

// Явно неуспешный перевод — только по статусу или однозначной фразе (в мелком тексте банков слова «отмена», «ошибка» встречаются и в успешных чеках)
const FAILED = /(статус(?:операции|перевода|платежа)?[:\n]*(?:отклон|отменен|неуспеш|неисполн|невыполн|ошибка|отказ)|(?:операция|перевод|платеж)(?:был[аио]?)?(?:отклонен|отменен|неисполнен|невыполнен|непроведен|непрошел)|отказвпроведении)/;
const PENDING = /(статус(?:операции|перевода|платежа)?[:\n]*(?:вобработке|обрабатывается|ожида|создан|впроцессе))/;

// file: Buffer; opts: { last4, notBefore (мс), now, maxDays, kind: "pdf" | "image" }
// Текст «вразрядку» (Озон Банк и др.): «П е р е в о д 0 2 . 1 2 . 2 0 2 6» — склеиваем такие строки
function unspace(text) {
  return text.split("\n").map((l) => {
    const t = l.trim().split(/ +/);
    if (t.length < 5 || t.filter((x) => x.length === 1).length / t.length < 0.7) return l;
    // склеиваем, но дату и время разделяем: «02.12.202619:43» → «02.12.2026 19:43»
    return t.join("").replace(/(\d{1,2}[./]\d{1,2}[./]\d{4})(?=\d{1,2}:\d{2})/g, "$1 ");
  }).join("\n");
}

function moderateReceipt(file, { last4, notBefore = 0, now = Date.now(), maxDays = 3, kind = "pdf" } = {}) {
  if (kind === "image") return { verdict: "flag", reason: "Чек картинкой — проверит модератор", amounts: [] };
  let text;
  try { text = pdfText(file); } catch (e) { return { verdict: "flag", reason: "PDF не читается (" + (e.message || "ошибка") + ")", amounts: [] }; }
  if (text.replace(/\s/g, "").length < 20) return { verdict: "flag", reason: "В PDF нет текста (скан или картинка)", amounts: [] };
  text = unspace(text);
  const c = squash(text);
  const lines = c.split("\n");
  if (FAILED.test(c)) return { verdict: "reject", reason: "В чеке написано, что перевод не прошёл. Если деньги всё-таки ушли — приложи чек успешного перевода" };

  const flags = [];
  if (PENDING.test(c)) flags.push("перевод ещё в обработке");

  // Карта получателя
  const cards = cardsIn(lines);
  const mine = cards.some((x) => x.last4 === String(last4) && x.role !== "sender");
  const recipients = cards.filter((x) => x.role === "recipient");
  if (!mine && cards.some((x) => x.last4 === String(last4) && x.role === "sender")) {
    return { verdict: "reject", reason: "Это чек перевода С карты •••• " + last4 + ", а нужен перевод НА неё" };
  }
  if (!mine) {
    if (recipients.length) return { verdict: "reject", reason: "В чеке другая карта получателя (•••• " + recipients[0].last4 + "), а у этого долга — •••• " + last4 + ". Проверь, что переводишь на карту со страницы долга" };
    flags.push(cards.length ? "карта получателя не подписана (в чеке есть •••• " + [...new Set(cards.map((x) => x.last4))].join(", ") + ")" : "в чеке не видно карту получателя (возможно, перевод по СБП)");
  }

  // Сумма
  let amount = findAmount(c);
  let amounts = allAmounts(c);
  if (amount && !amounts.includes(Math.floor(amount))) amounts.push(Math.floor(amount));
  // Комиссия: если в чеке есть и сумма, и «итого = сумма + комиссия» — засчитываем только сумму (комиссию автор не получил)
  let withFee = null;
  const fm = c.match(/комисси[яи](?:банка)?[:\n]*(\d{1,9})(?:[.,](\d{1,2}))?(?:₽|руб|rub|rur|р)/);
  const fee = fm ? Math.floor(Number(fm[1])) : 0;
  const feeExact = fm ? Number(fm[1]) + (fm[2] ? Number(fm[2].padEnd(2, "0")) / 100 : 0) : 0;
  if (fee > 0) {
    // пара «итого = сумма + комиссия» — только по точным суммам с копейками (100 и 50,95 — не пара)
    const exact = [...c.matchAll(/(\d{1,9})(?:[.,](\d{1,2}))?(?:₽|руб|rub|rur|р\.|р(?![а-я]))/g)].map((a) => Number(a[1]) + (a[2] ? Number(a[2].padEnd(2, "0")) / 100 : 0));
    const total = amounts.find((t) => t - fee > 0 && amounts.includes(t - fee) && exact.some((x) => Math.floor(x) === t && exact.some((y) => Math.abs(x - feeExact - y) < 0.005)));
    if (total) { withFee = total; amounts = amounts.filter((x) => x !== total); if (Math.floor(amount) === total) amount = total - fee; }
    else {
      // Пары нет. Если сумма подписана как сумма перевода («Сумма», «Сумма перевода») — комиссия сверху, сумму не трогаем.
      // Если сумма без подписи (ЮMoney: «148 ₽» и ниже «Комиссия: 48 ₽») или это «Итого/Списано» — в ней уже комиссия: засчитываем без неё.
      const isTransfer = /сумма(?:перевода|операции|платежа)?[:\n]*\d/.test(c) && !/(итого|списано|всего|кспис)[:\n]*\d/.test(c);
      const rest = amounts.filter((x) => x !== fee);
      const t = rest.length ? Math.max(...rest) : 0;
      if (!isTransfer && t > fee) { withFee = t; amount = t - fee; amounts = [...rest.filter((x) => x !== t), t - fee, fee]; }
    }
  }
  if (!amounts.length) flags.push("не нашли сумму");

  // Дата
  // даты ищем в тексте с пробелами: без них «02.12.2026 09:15» слипается в «02.12.202609:15»
  const when = pickWhen(text.toLowerCase().replace(/ё/g, "е").replace(SPACES, " "), now);
  const day = 864e5;
  if (!when) flags.push("не нашли дату");
  else {
    const grace = when.hasTime ? 2 * 36e5 : day; // часовые пояса и время в чеке без секунд
    if (when.at < notBefore - grace) return { verdict: "reject", reason: "Перевод сделан раньше, чем опубликован этот долг" };
    if (when.at < now - maxDays * day) flags.push("перевод старше " + maxDays + " дней");
  }

  const opId = opIdOf(text);
  // Отпечаток перевода: карта + время с секундами; без секунд — ещё и сумма (двое могут перевести в одну минуту)
  const fp = when && when.hasTime ? last4 + "|" + when.stamp + (when.hasSec ? "" : "|" + (amount || amounts[0] || "")) : null;
  const out = { amount: amount ? Math.floor(amount) : amounts.length === 1 ? amounts[0] : null, amounts, withFee, opId, at: when ? when.at : null, fingerprint: fp };
  return flags.length ? { verdict: "flag", reason: "Проверить: " + flags.join("; "), ...out } : { verdict: "ok", ...out };
}

// Картинка-чек (скриншот): определяем по первым байтам
function imageKind(buf) {
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (buf.subarray(4, 8).toString("latin1") === "ftyp" && /^(heic|heix|hevc|mif1|msf1|avif)/.test(buf.subarray(8, 12).toString("latin1"))) return "image/heic";
  return null;
}

module.exports = { checkReceipt, moderateReceipt, pdfText, allAmounts, imageKind };
