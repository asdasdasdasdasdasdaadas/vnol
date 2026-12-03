// Сборка ресурсов для картинок-превью долгов (og:image): фон 1200×630 и атлас глифов Unbounded/Inter.
// Запускать вручную, когда меняется дизайн карточки: node tools/og-build.mjs
// Нужен Google Chrome (headless). Результат — og/base.png, og/atlas.png, og/atlas.json; их коммитим,
// сервер дальше рисует превью сам, без браузера и зависимостей (см. og.js).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { decodePng, encodePng } = require(path.join(ROOT, 'og.js'));
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'og-'));
const font = (f) => `data:font/woff2;base64,${fs.readFileSync(path.join(ROOT, 'public/fonts', f)).toString('base64')}`;
const FACES = `
@font-face { font-family: Inter; font-weight: 400 600; src: url(${font('inter-cyrillic.woff2')}); unicode-range: U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116; }
@font-face { font-family: Inter; font-weight: 400 600; src: url(${font('inter-latin.woff2')}); unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+20BD, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD; }
@font-face { font-family: Unbounded; font-weight: 400 600; src: url(${font('unbounded-cyrillic.woff2')}); unicode-range: U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116; }
@font-face { font-family: Unbounded; font-weight: 400 600; src: url(${font('unbounded-latin.woff2')}); unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+20BD, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD; }`;
const chrome = (file, args) => execFileSync(CHROME, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1',
  '--default-background-color=00000000', '--virtual-time-budget=4000', '--force-color-profile=srgb', ...args, 'file://' + file], { maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] });

// 1) Фон: цвет сайта, мягкое зелёное пятно справа сверху, логотип
const baseHtml = path.join(TMP, 'base.html');
fs.writeFileSync(baseHtml, `<!doctype html><meta charset="utf-8"><style>${FACES}
html, body { margin: 0; width: 1200px; height: 630px; overflow: hidden; background: #f8f7f3; }
body { position: relative; background: radial-gradient(circle at 1130px -40px, rgba(31,163,91,.20), rgba(31,163,91,0) 420px), #f8f7f3; }
.logo { position: absolute; left: 86px; top: 70px; font: 600 34px Unbounded; letter-spacing: -0.04em; color: #141512; }
.logo b { color: #1fa35b; }
</style><div class="logo">в ноль<b>.</b></div>`);
chrome(baseHtml, ['--window-size=1200,630', `--screenshot=${path.join(TMP, 'base.png')}`]);
const base = decodePng(fs.readFileSync(path.join(TMP, 'base.png')));
const rgb = Buffer.alloc(1200 * 630 * 3);
for (let i = 0; i < 1200 * 630; i++) for (let c = 0; c < 3; c++) rgb[i * 3 + c] = base.data[i * base.ch + c];
fs.writeFileSync(path.join(ROOT, 'og/base.png'), encodePng(1200, 630, rgb, 3));

// 2) Атлас: белые глифы на чёрном; метрики пишем в DOM (первый запуск), картинку снимаем вторым запуском
const CYR = 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯабвгдеёжзийклмнопрстуфхцчшщъыьэюя';
const ASCII = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join('');
const FULL = ASCII + CYR + '«»—–…№₽‘’“”„•×·−→';
const FONTS = [
  { key: 'amount', css: '600 112px Unbounded, Inter', chars: '0123456789 ₽' },
  { key: 'amountS', css: '600 76px Unbounded, Inter', chars: '0123456789 ₽' },
  { key: 'logo', css: '600 36px Unbounded', chars: 'в ноль.' },
  { key: 'title', css: '600 46px Inter', chars: FULL },
  { key: 'text', css: '400 30px Inter', chars: FULL },
  { key: 'textB', css: '600 30px Inter', chars: FULL },
];
const atlasJs = `(async () => {
  const FONTS = ${JSON.stringify(FONTS)}, W = 2048, PAD = 2;
  for (const f of FONTS) await document.fonts.load(f.css, f.chars);
  const c = document.createElement('canvas'), ctx = c.getContext('2d');
  const out = { W, fonts: {} }, plan = [];
  let x = 0, y = 0, rowH = 0;
  for (const f of FONTS) {
    ctx.font = f.css;
    const asc = ctx.measureText('Ау').fontBoundingBoxAscent, desc = ctx.measureText('Ау').fontBoundingBoxDescent;
    const g = {};
    for (const ch of f.chars) {
      const m = ctx.measureText(ch);
      const l = Math.ceil(m.actualBoundingBoxLeft), r = Math.ceil(m.actualBoundingBoxRight), a = Math.ceil(m.actualBoundingBoxAscent), d = Math.ceil(m.actualBoundingBoxDescent);
      const w = ch === ' ' ? 0 : l + r + PAD * 2, h = ch === ' ' ? 0 : a + d + PAD * 2;
      if (x + w > W) { x = 0; y += rowH + 1; rowH = 0; }
      g[ch] = [x, y, w, h, -(l + PAD), -(a + PAD), +m.width.toFixed(3)];
      if (w) plan.push([f.css, ch, x + PAD + l, y + PAD + a]);
      x += w + 1; rowH = Math.max(rowH, h);
    }
    out.fonts[f.key] = { css: f.css, ascent: Math.round(asc), descent: Math.round(desc), glyphs: g };
  }
  out.H = y + rowH + 1;
  c.width = W; c.height = out.H;
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, out.H); ctx.fillStyle = '#fff'; ctx.textBaseline = 'alphabetic';
  for (const [css, ch, px, py] of plan) { ctx.font = css; ctx.fillText(ch, px, py); }
  document.body.append(c);
  document.getElementById('m').textContent = JSON.stringify(out);
})();`;
const atlasHtml = path.join(TMP, 'atlas.html');
fs.writeFileSync(atlasHtml, `<!doctype html><meta charset="utf-8"><style>${FACES} html, body { margin: 0; background: #000; } canvas { display: block; } pre { display: none; }</style><pre id="m"></pre><script>${atlasJs}</script>`);
const dom = chrome(atlasHtml, ['--dump-dom']).toString('utf8');
const meta = JSON.parse(dom.match(/<pre id="m">([\s\S]*?)<\/pre>/)[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
chrome(atlasHtml, [`--window-size=${meta.W},${meta.H}`, `--screenshot=${path.join(TMP, 'atlas.png')}`]);
const shot = decodePng(fs.readFileSync(path.join(TMP, 'atlas.png')));
const gray = Buffer.alloc(meta.W * meta.H);
for (let yy = 0; yy < meta.H; yy++) for (let xx = 0; xx < meta.W; xx++) gray[yy * meta.W + xx] = shot.data[(yy * shot.w + xx) * shot.ch];
fs.writeFileSync(path.join(ROOT, 'og/atlas.png'), encodePng(meta.W, meta.H, gray, 1));
fs.writeFileSync(path.join(ROOT, 'og/atlas.json'), JSON.stringify(meta));
fs.rmSync(TMP, { recursive: true, force: true });
console.log(`og/base.png 1200×630, og/atlas.png ${meta.W}×${meta.H}, глифов: ${Object.values(meta.fonts).reduce((n, f) => n + Object.keys(f.glyphs).length, 0)}`);
