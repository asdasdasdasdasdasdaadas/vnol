'use strict';
// Картинки-превью долгов для соцсетей и мессенджеров (og:image, 1200×630) без зависимостей:
// готовый фон og/base.png + атлас глифов og/atlas.png (собираются tools/og-build.mjs),
// текст и полоска прогресса рисуются здесь в RGB-буфер и кодируются в PNG через zlib.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function decodePng(buf) {
  if (!buf.subarray(0, 8).equals(SIG)) throw new Error('not png');
  let p = 8, w = 0, h = 0, depth = 0, type = 0, inter = 0; const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), t = buf.toString('latin1', p + 4, p + 8), d = buf.subarray(p + 8, p + 8 + len);
    if (t === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); depth = d[8]; type = d[9]; inter = d[12]; }
    else if (t === 'IDAT') idat.push(d);
    else if (t === 'IEND') break;
    p += 12 + len;
  }
  const ch = { 0: 1, 2: 3, 4: 2, 6: 4 }[type];
  if (depth !== 8 || !ch || inter) throw new Error('unsupported png');
  const raw = zlib.inflateSync(Buffer.concat(idat)), stride = w * ch, data = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), row = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? data[row + x - ch] : 0, b = y ? data[row - stride + x] : 0, c = x >= ch && y ? data[row - stride + x - ch] : 0;
      let v = src[x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      data[row + x] = v & 255;
    }
  }
  return { w, h, ch, data };
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0); out.write(type, 4, 'latin1'); data.copy(out, 8);
  out.writeUInt32BE(zlib.crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

// ch: 1 — оттенки серого, 3 — RGB. Фильтр Sub на каждой строке: фон с градиентом сжимается хорошо
function encodePng(w, h, data, ch = 3) {
  const stride = w * ch, raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    const o = y * (stride + 1), row = y * stride; raw[o] = 1;
    for (let x = 0; x < stride; x++) raw[o + 1 + x] = (data[row + x] - (x >= ch ? data[row + x - ch] : 0)) & 255;
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = ch === 1 ? 0 : 2;
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 7 })), chunk('IEND', Buffer.alloc(0))]);
}

const W = 1200, H = 630, X0 = 86, X1 = W - 86;
const INK = [20, 21, 18], SOFT = [61, 63, 57], MUTED = [142, 143, 135], GREEN = [31, 163, 91], LINE = [226, 225, 216];
let assets = null;
function load() {
  if (assets) return assets;
  const dir = path.join(__dirname, 'og');
  const base = decodePng(fs.readFileSync(path.join(dir, 'base.png')));
  const atlas = decodePng(fs.readFileSync(path.join(dir, 'atlas.png')));
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'atlas.json'), 'utf8'));
  return (assets = { base, atlas, meta });
}

function canvas() {
  const { base } = load(), px = Buffer.alloc(W * H * 3);
  if (base.ch === 3) base.data.copy(px); else for (let i = 0; i < W * H; i++) for (let c = 0; c < 3; c++) px[i * 3 + c] = base.data[i * base.ch + c];
  return px;
}

const blend = (px, i, col, a) => { if (a <= 0) return; if (a >= 1) { px[i] = col[0]; px[i + 1] = col[1]; px[i + 2] = col[2]; return; }
  for (let c = 0; c < 3; c++) px[i + c] = Math.round(px[i + c] + (col[c] - px[i + c]) * a); };

const norm = (s) => String(s).replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').replace(/[‘‚]/g, '’').replace(/ /g, ' ').trim();
const glyphs = (font) => load().meta.fonts[font].glyphs;
const known = (font, s) => { const g = glyphs(font); return [...norm(s)].map((ch) => g[ch] ? ch : /[«»“”„"]/.test(ch) ? '"' : ' ').join('').replace(/ {2,}/g, ' ').trim(); };
function measure(font, s, track = 0) {
  const g = glyphs(font); let w = 0;
  for (const ch of s) { const q = g[ch] || g[' ']; w += q[6] + track; }
  return Math.max(0, w - track);
}
function text(px, font, s, x, y, col, track = 0) {
  const { atlas, meta } = load(), g = meta.fonts[font].glyphs, A = atlas.data, AW = atlas.w, AC = atlas.ch;
  let pen = x;
  for (const ch of s) {
    const q = g[ch] || g[' '];
    const [gx, gy, gw, gh, ox, oy, adv] = q, bx = Math.round(pen) + ox, by = Math.round(y) + oy;
    for (let yy = 0; yy < gh; yy++) {
      const ty = by + yy; if (ty < 0 || ty >= H) continue;
      for (let xx = 0; xx < gw; xx++) {
        const tx = bx + xx; if (tx < 0 || tx >= W) continue;
        const a = A[((gy + yy) * AW + gx + xx) * AC] / 255;
        if (a) blend(px, (ty * W + tx) * 3, col, a);
      }
    }
    pen += adv + track;
  }
  return pen;
}
// Полоска со скруглёнными краями и сглаживанием по краю
function pill(px, x, y, w, h, col) {
  if (w <= 0) return;
  const r = h / 2;
  for (let ty = Math.floor(y); ty < Math.ceil(y + h); ty++) for (let tx = Math.floor(x); tx < Math.ceil(x + w); tx++) {
    const cx = Math.min(Math.max(tx + 0.5, x + r), x + w - r), cy = y + r;
    const d = Math.hypot(tx + 0.5 - cx, ty + 0.5 - cy);
    const a = Math.min(1, Math.max(0, r - d + 0.5)) * Math.min(1, Math.max(0, Math.min(tx + 1, x + w) - Math.max(tx, x)));
    if (ty >= 0 && ty < H && tx >= 0 && tx < W) blend(px, (ty * W + tx) * 3, col, a);
  }
}

// Знак ₽ в геометрии Unbounded (в самом шрифте его нет): стойка, чаша, две перекладины; сглаживание 4×4
function rubleSize(capH) { return { t: capH * 0.2, bw: capH * 0.66, ext: capH * 0.2 }; }
function ruble(px, x, base, capH, col) {
  const { t, bw, ext } = rubleSize(capH), top = base - capH, bh = capH * 0.62, R = bh / 2;
  const sx = x + ext, cx = sx + bw - R, cy = top + R;
  const inBowl = (u, v) => {
    const outer = (u >= sx && u <= cx && v >= top && v <= top + bh) || (u > cx && Math.hypot(u - cx, v - cy) <= R);
    const inner = (u >= sx + t && u <= cx && v >= top + t && v <= top + bh - t) || (u > cx && Math.hypot(u - cx, v - cy) <= R - t);
    return outer && !inner;
  };
  const b2 = top + capH * 0.76;
  const inside = (u, v) => (u >= sx && u <= sx + t && v >= top && v <= base) || inBowl(u, v)
    || (u >= x && u <= sx + t && v >= top + bh - t && v <= top + bh)
    || (u >= x && u <= sx + bw * 0.62 && v >= b2 - t * 0.42 && v <= b2 + t * 0.42);
  for (let ty = Math.floor(top); ty <= Math.ceil(base); ty++) for (let tx = Math.floor(x); tx <= Math.ceil(sx + bw); tx++) {
    let n = 0;
    for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) if (inside(tx + (a + 0.5) / 4, ty + (b + 0.5) / 4)) n++;
    if (n && ty >= 0 && ty < H && tx >= 0 && tx < W) blend(px, (ty * W + tx) * 3, col, n / 16);
  }
  return sx + bw;
}
const capOf = (font) => glyphs(font)['1'][3] - 4;

// Перенос по словам в maxLines строк с многоточием
function wrap(font, s, maxW, maxLines) {
  const words = known(font, s).split(' '), lines = [];
  let cur = '';
  for (let i = 0; i < words.length; i++) {
    let wd = words[i];
    while (measure(font, wd) > maxW) { // очень длинное слово — режем
      let k = wd.length; while (k > 1 && measure(font, wd.slice(0, k)) > maxW) k--;
      if (cur) { lines.push(cur); cur = ''; }
      lines.push(wd.slice(0, k)); wd = wd.slice(k);
    }
    const t = cur ? cur + ' ' + wd : wd;
    if (measure(font, t) <= maxW) cur = t; else { lines.push(cur); cur = wd; }
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    let last = lines[maxLines - 1];
    while (last && measure(font, last + '…') > maxW) last = / /.test(last) ? last.replace(/\s*\S+$/, '') : last.slice(0, -1);
    lines.length = maxLines; lines[maxLines - 1] = last.replace(/[\s,.;:—–-]+$/, '') + '…';
  }
  return lines;
}

const rub = (n) => Math.round(n).toLocaleString('ru-RU').replace(/ |,| /g, ' ');
const plural = (n, a, b, c) => { const m10 = n % 10, m100 = n % 100; return m10 === 1 && m100 !== 11 ? a : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? b : c; };

// d: { id, title, amount, paid, helpers, closed_early_at, orig_amount }
function renderDebt(d, host = 'vnol.org') {
  const px = canvas();
  const left = Math.max(0, d.amount - d.paid), closed = left <= 0, pct = Math.min(100, d.paid / d.amount * 100);
  // справа сверху — адрес страницы
  const url = `${host}/d/${d.id}`;
  text(px, 'text', url, X1 - measure('text', url), 108, MUTED);
  const lines = wrap('title', known('title', d.title || '') || 'Долг', X1 - X0, 2);
  // высота блока: заголовок, подпись, сумма, полоска, итоги — центрируем по вертикали между логотипом и низом
  const LH = 58, blockH = lines.length * LH + 22 + 48 + 104 + 44 + 18 + 54, top = 140 + Math.max(0, (H - 140 - 36 - blockH) / 2);
  let y = top + 44;
  for (const l of lines) { text(px, 'title', l, X0, y, INK); y += LH; }
  y += 22;
  const label = closed ? (d.closed_early_at ? `закрыт досрочно · собрали ${rub(d.amount)} из ${rub(d.orig_amount || d.amount)} ₽` : `закрыт в ноль · собрали ${rub(d.amount)} ₽`) : `осталось из ${rub(d.amount)} ₽`;
  text(px, 'text', label, X0, y, MUTED);
  y += 48 + 82;
  const num = rub(left);
  let font = 'amount', track = -3.5;
  const full = (f, tr) => measure(f, num, tr) + measure(f, ' ') * 0.8 + rubleSize(capOf(f)).bw + rubleSize(capOf(f)).ext;
  if (full(font, track) > X1 - X0) { font = 'amountS'; track = -2.4; }
  const end = text(px, font, num, X0, y, closed ? GREEN : INK, track);
  ruble(px, end - track + measure(font, ' ') * 0.75, y, capOf(font), GREEN);
  y += 44;
  pill(px, X0, y, X1 - X0, 18, LINE);
  pill(px, X0, y, Math.max(18, (X1 - X0) * pct / 100), 18, GREEN);
  y += 18 + 50;
  text(px, 'textB', `погашено ${Math.floor(pct)}%`, X0, y, SOFT);
  const n = d.helpers || 0;
  const who = n ? `${n} ${plural(n, 'человек помог', 'человека помогли', 'человек помогли')}` : 'будь первым, кто поможет';
  text(px, 'text', who, X1 - measure('text', who), y, SOFT);
  return encodePng(W, H, px, 3);
}

module.exports = { decodePng, encodePng, renderDebt };
