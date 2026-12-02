'use strict';
// Достаёт текст из PDF без внешних библиотек — хватает для банковских чеков.
// Умеет: потоки FlateDecode, потоки объектов (ObjStm), шрифты с ToUnicode (1 и 2 байта),
// простые шрифты с /Differences (в т.ч. кириллица afii100xx / uniXXXX) и cp1251 без таблиц.
// Не умеет: зашифрованные PDF и картинки (сканы) — для них вернёт пустой текст / ошибку.

const zlib = require('node:zlib');

const MAX_OBJECTS = 20000;
const MAX_INFLATED = 20 * 1024 * 1024; // суммарно — защита от «zip-бомб»

function inflate(buf, budget) {
  const opts = { maxOutputLength: Math.max(1, budget.left) };
  let out;
  try { out = zlib.inflateSync(buf, opts); } catch {
    try { out = zlib.inflateSync(buf, { ...opts, finishFlush: zlib.constants.Z_SYNC_FLUSH }); } catch { return null; }
  }
  budget.left -= out.length;
  if (budget.left < 0) throw new Error('PDF слишком большой');
  return out;
}

// Все объекты: номер → { dict: строка словаря (latin1), data: Buffer потока | null }
function readObjects(pdf) {
  const s = pdf.toString('latin1');
  if (!s.startsWith('%PDF-')) throw new Error('Это не PDF');
  if (/\/Encrypt\s/.test(s)) throw new Error('PDF защищён паролем — нужен обычный чек из приложения банка');
  const budget = { left: MAX_INFLATED };
  const objs = new Map();
  const re = /(\d+)\s+(\d+)\s+obj\b/g;
  let m, count = 0;
  while ((m = re.exec(s))) {
    if (++count > MAX_OBJECTS) break;
    const start = m.index + m[0].length;
    const end = s.indexOf('endobj', start);
    if (end < 0) break;
    let body = s.slice(start, end);
    let data = null;
    const si = body.search(/\bstream(\r\n|\n|\r)/);
    if (si >= 0) {
      const dict = body.slice(0, si);
      const ds = start + si + body.slice(si).match(/^stream(\r\n|\n|\r)/)[0].length;
      let de = s.indexOf('endstream', ds);
      if (de < 0 || de > end) de = end;
      let raw = pdf.subarray(ds, de);
      // хвостовой перевод строки перед endstream
      if (raw.length && raw[raw.length - 1] === 0x0a) raw = raw.subarray(0, -1);
      if (raw.length && raw[raw.length - 1] === 0x0d) raw = raw.subarray(0, -1);
      data = decodeStream(dict, raw, budget);
      body = dict;
    }
    objs.set(Number(m[1]), { dict: body, data });
    re.lastIndex = end;
  }
  // потоки объектов: внутри лежат обычные словари (шрифты и т.п.)
  for (const [, o] of [...objs]) {
    if (!o.data || !/\/Type\s*\/ObjStm\b/.test(o.dict)) continue;
    const n = Number((o.dict.match(/\/N\s+(\d+)/) || [])[1] || 0);
    const first = Number((o.dict.match(/\/First\s+(\d+)/) || [])[1] || 0);
    const t = o.data.toString('latin1');
    const head = t.slice(0, first).trim().split(/\s+/).map(Number);
    for (let i = 0; i < n && i * 2 + 1 < head.length; i++) {
      const num = head[i * 2], off = first + head[i * 2 + 1];
      const next = i + 1 < n && i * 2 + 3 < head.length ? first + head[i * 2 + 3] : t.length;
      if (!objs.has(num)) objs.set(num, { dict: t.slice(off, next), data: null });
    }
  }
  return objs;
}

function decodeStream(dict, raw, budget) {
  const f = (dict.match(/\/Filter\s*(\[[^\]]*\]|\/\w+)/) || [])[1] || '';
  const filters = f.match(/\/\w+/g) || [];
  let out = raw;
  for (const name of filters) {
    if (name === '/FlateDecode' || name === '/Fl') { out = inflate(out, budget); if (!out) return null; }
    else return null; // картинки (DCT и т.п.) и экзотика нам не нужны
  }
  return out;
}

const refOf = (str, key) => { const m = str.match(new RegExp(`/${key}\\s+(\\d+)\\s+\\d+\\s+R`)); return m ? Number(m[1]) : null; };

// ToUnicode CMap → { bytes: 1|2, map: Map(code → строка) }
function parseCMap(text) {
  const map = new Map();
  const hexStr = (h) => {
    let out = '';
    for (let i = 0; i + 3 < h.length + 1; i += 4) {
      const c = parseInt(h.slice(i, i + 4).padEnd(4, '0'), 16);
      if (!Number.isNaN(c)) out += String.fromCharCode(c);
    }
    return out;
  };
  let bytes = 1;
  const cs = text.match(/begincodespacerange\s*<([0-9a-fA-F]+)>/);
  if (cs && cs[1].length >= 4) bytes = 2;
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const p of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) {
      if (p[1].length >= 4) bytes = 2;
      map.set(parseInt(p[1], 16), hexStr(p[2]));
    }
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const p of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<[0-9a-fA-F]*>|\[[^\]]*\])/g)) {
      const lo = parseInt(p[1], 16), hi = parseInt(p[2], 16);
      if (p[1].length >= 4) bytes = 2;
      if (hi - lo > 65535) continue;
      if (p[3][0] === '[') {
        const items = [...p[3].matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => hexStr(x[1]));
        items.forEach((v, i) => map.set(lo + i, v));
      } else {
        const base = p[3].slice(1, -1);
        const start = parseInt(base.slice(-4) || '0', 16), prefix = hexStr(base.slice(0, -4));
        for (let c = lo; c <= hi; c++) map.set(c, prefix + String.fromCharCode(start + (c - lo)));
      }
    }
  }
  return { bytes, map };
}

// Имена глифов из /Differences → символы (латиница, цифры, кириллица afii, uniXXXX)
const AFII = {};
'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ'.split('').forEach((ch, i) => { AFII[`afii${10017 + i}`] = ch; });
'абвгдеёжзийклмнопрстуфхцчшщъыьэюя'.split('').forEach((ch, i) => { AFII[`afii${10065 + i}`] = ch; });
const GLYPH = {
  space: ' ', period: '.', comma: ',', colon: ':', semicolon: ';', hyphen: '-', minus: '-', endash: '–', emdash: '—',
  numbersign: '#', asterisk: '*', slash: '/', parenleft: '(', parenright: ')', at: '@', percent: '%', plus: '+',
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9',
  quotedbl: '"', quoteright: "'", quotesingle: "'", underscore: '_', bullet: '•', periodcentered: '·', numero: '№', afii61352: '№',
  nbspace: ' ', uni00A0: ' ', ruble: '₽', uni20BD: '₽', guillemotleft: '«', guillemotright: '»',
};
function glyphChar(name) {
  if (AFII[name]) return AFII[name];
  if (GLYPH[name]) return GLYPH[name];
  if (/^uni[0-9A-Fa-f]{4}$/.test(name)) return String.fromCharCode(parseInt(name.slice(3), 16));
  if (/^[A-Za-z]$/.test(name)) return name;
  return '';
}

const cp1251 = (() => { try { return new TextDecoder('windows-1251'); } catch { return null; } })();

function fontDecoder(objs, fontNum) {
  const f = objs.get(fontNum);
  if (!f) return null;
  const tu = refOf(f.dict, 'ToUnicode');
  if (tu && objs.get(tu)?.data) return { kind: 'cmap', ...parseCMap(objs.get(tu).data.toString('latin1')) };
  // Type0 без ToUnicode прочитать нельзя
  if (/\/Subtype\s*\/Type0/.test(f.dict)) return { kind: 'none' };
  let encDict = f.dict;
  const encRef = refOf(f.dict, 'Encoding');
  if (encRef && objs.get(encRef)) encDict = objs.get(encRef).dict;
  const diff = encDict.match(/\/Differences\s*\[([\s\S]*?)\]/);
  if (diff) {
    const map = new Map();
    let code = 0;
    for (const t of diff[1].match(/\d+|\/[^\s/\[\]]+/g) || []) {
      if (/^\d+$/.test(t)) code = Number(t);
      else { const ch = glyphChar(t.slice(1)); if (ch) map.set(code, ch); code++; }
    }
    return { kind: 'diff', bytes: 1, map };
  }
  return { kind: 'plain' };
}

// Шрифты по именам ресурсов (/F1 → номер объекта шрифта). Имена собираем по всему файлу.
function fontNames(objs) {
  const names = new Map();
  const add = (str) => { for (const p of str.matchAll(/\/([^\s/<>\[\]()]+)\s+(\d+)\s+\d+\s+R/g)) if (!names.has(p[1])) names.set(p[1], Number(p[2])); };
  for (const [, o] of objs) {
    const inline = o.dict.match(/\/Font\s*<<([\s\S]*?)>>/);
    if (inline) add(inline[1]);
    const ref = refOf(o.dict, 'Font');
    if (ref && objs.get(ref)) add(objs.get(ref).dict);
  }
  return names;
}

// Лексер контент-потока
function* tokens(s) {
  let i = 0;
  const n = s.length;
  while (i < n) {
    const c = s[i];
    if (c === '%') { while (i < n && s[i] !== '\n' && s[i] !== '\r') i++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (c === '(') { // литеральная строка
      let depth = 1, out = ''; i++;
      while (i < n && depth) {
        const ch = s[i];
        if (ch === '\\') {
          const nx = s[i + 1];
          const esc = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\' }[nx];
          if (esc !== undefined) { out += esc; i += 2; continue; }
          if (/[0-7]/.test(nx)) { const o = s.slice(i + 1, i + 4).match(/^[0-7]{1,3}/)[0]; out += String.fromCharCode(parseInt(o, 8) & 255); i += 1 + o.length; continue; }
          if (nx === '\r' || nx === '\n') { i += 2; if (nx === '\r' && s[i] === '\n') i++; continue; }
          i++; continue;
        }
        if (ch === '(') depth++;
        else if (ch === ')' && --depth === 0) { i++; break; }
        out += ch; i++;
      }
      yield { t: 'str', v: out }; continue;
    }
    if (c === '<' && s[i + 1] !== '<') {
      const e = s.indexOf('>', i);
      const h = s.slice(i + 1, e < 0 ? n : e).replace(/\s+/g, '');
      let out = '';
      for (let k = 0; k < h.length; k += 2) out += String.fromCharCode(parseInt(h.slice(k, k + 2).padEnd(2, '0'), 16));
      i = e < 0 ? n : e + 1;
      yield { t: 'str', v: out }; continue;
    }
    if (c === '<' || c === '>') { i += 2; yield { t: 'op', v: c + c }; continue; }
    if (c === '[' || c === ']') { i++; yield { t: c }; continue; }
    if (c === '/') { let j = i + 1; while (j < n && !/[\s/<>\[\]()%{}]/.test(s[j])) j++; yield { t: 'name', v: s.slice(i + 1, j) }; i = j; continue; }
    if (/[-+.\d]/.test(c)) { let j = i + 1; while (j < n && /[.\d]/.test(s[j])) j++; yield { t: 'num', v: Number(s.slice(i, j)) }; i = j; continue; }
    let j = i; while (j < n && !/[\s/<>\[\]()%{}]/.test(s[j])) j++;
    if (j === i) { i++; continue; }
    const op = s.slice(i, j); i = j;
    if (op === 'BI') { const e = s.indexOf('EI', i); i = e < 0 ? n : e + 2; continue; } // встроенная картинка
    yield { t: 'op', v: op };
  }
}

function decodeBytes(str, dec) {
  if (!dec || dec.kind === 'plain') {
    if (cp1251 && /[\x80-\xff]/.test(str)) return cp1251.decode(Buffer.from(str, 'latin1'));
    return str;
  }
  if (dec.kind === 'none') return '';
  let out = '';
  if (dec.bytes === 2) {
    for (let i = 0; i + 1 < str.length; i += 2) {
      const code = (str.charCodeAt(i) << 8) | str.charCodeAt(i + 1);
      out += dec.map.get(code) ?? '';
    }
  } else {
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      out += dec.map.get(code) ?? (dec.kind === 'diff' ? (code < 128 ? str[i] : (cp1251 ? cp1251.decode(Buffer.from([code])) : '')) : '');
    }
  }
  return out;
}

function contentText(stream, fonts) {
  let out = '', font = null, lastY = null, stack = [];
  let y = 0, lineGap = 0;
  const brk = (ny) => {
    if (lastY !== null && Math.abs(ny - lastY) > 1) out += '\n';
    else if (out && !/\s$/.test(out)) out += ' ';
    lastY = ny;
  };
  for (const tk of tokens(stream)) {
    if (tk.t !== 'op') { stack.push(tk); if (stack.length > 64) stack.shift(); continue; }
    const op = tk.v, a = stack; stack = [];
    if (op === 'Tf') { const nm = a.find((x) => x.t === 'name'); font = nm ? fonts.get(nm.v) : null; }
    else if (op === 'Tm') { const nums = a.filter((x) => x.t === 'num'); if (nums.length >= 6) y = nums[5].v; }
    else if (op === 'Td' || op === 'TD') { const nums = a.filter((x) => x.t === 'num'); if (nums.length >= 2) { y += nums[1].v; if (op === 'TD') lineGap = -nums[1].v; } }
    else if (op === 'TL') { const nums = a.filter((x) => x.t === 'num'); if (nums.length) lineGap = nums[0].v; }
    else if (op === 'T*') y -= lineGap || 1;
    else if (op === 'BT') { y = 0; }
    else if (op === 'Tj' || op === "'" || op === '"') {
      if (op !== 'Tj') y -= lineGap || 1;
      const s = a.filter((x) => x.t === 'str').pop();
      if (s) { brk(y); out += decodeBytes(s.v, font); }
    } else if (op === 'TJ') {
      brk(y);
      let inArr = false;
      for (const x of a) {
        if (x.t === '[') inArr = true;
        else if (x.t === ']') inArr = false;
        else if (inArr && x.t === 'str') out += decodeBytes(x.v, font);
        else if (inArr && x.t === 'num' && x.v < -180 && !/\s$/.test(out)) out += ' ';
      }
    }
  }
  return out;
}

// Главная функция: Buffer PDF → текст
function pdfText(pdf) {
  const objs = readObjects(pdf);
  const names = fontNames(objs);
  const fonts = new Map();
  for (const [nm, num] of names) { const d = fontDecoder(objs, num); if (d) fonts.set(nm, d); }
  const parts = [];
  for (const [, o] of objs) {
    if (!o.data || /\/Type\s*\/(ObjStm|XRef|Metadata)\b/.test(o.dict) || /\/Subtype\s*\/Image/.test(o.dict)) continue;
    if (/\/Length1|\/Length2|\/Subtype\s*\/(Type1C|CIDFontType0C|OpenType)/.test(o.dict)) continue; // файлы шрифтов
    const s = o.data.toString('latin1');
    if (!/\bBT\b/.test(s) || !/(Tj|TJ|')\s/.test(s)) continue;
    parts.push(contentText(s, fonts));
  }
  return parts.join('\n').replace(/[   ]/g, ' ').replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').trim();
}

module.exports = { pdfText };
