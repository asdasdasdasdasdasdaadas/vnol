// The preview and the exported PNG use the same canvas. Nothing is uploaded.
const chalet = new URL('./chalet.webp', import.meta.url).href;
const gold = '#ffe1a6';
const ivory = '#fff9ed';
const dark = '#201525';

function star(ctx, x, y, r) {
  ctx.save();
  ctx.translate(x, y);
  ctx.beginPath();
  ctx.moveTo(0, -r);
  for (let i = 0; i < 4; i++) {
    ctx.quadraticCurveTo(.085 * r, -.085 * r, r, 0);
    ctx.rotate(Math.PI / 2);
  }
  ctx.fill();
  ctx.restore();
}

// A title can include a single long word. Fit it without truncating its ending.
function headline(ctx, text) {
  let size = 130;
  let lines;
  for (; size >= 42; size -= 4) {
    ctx.font = `${size}px Georgia, serif`;
    lines = [];
    let line = '';
    for (const word of text.trim().split(/\s+/)) {
      if (ctx.measureText(line + ' ' + word).width > 890 && line) {
        lines.push(line);
        line = '';
      }
      if (line) line += ' ';
      for (const ch of word) {
        if (ctx.measureText(line + ch).width > 890) {
          lines.push(line);
          line = '';
        }
        line += ch;
      }
    }
    lines.push(line);
    if (lines.length * size * 1.06 < 458) break;
  }
  ctx.fillStyle = ivory;
  lines.forEach((line, i) => {
    ctx.fillText(line, 540, 1045 + (i - (lines.length - 1) / 2) * size * 1.06, 890);
  });
}

async function prepareCard(canvas, ui, wish, title, badge) {
  const scene = new Image();
  scene.src = chalet;
  const template = document.createElement('template');
  if (wish) template.innerHTML = ui.art(wish);
  const ornament = new Image();
  ornament.src = template.content.querySelector('img')?.getAttribute('src') ||
    new URL('./charms/5.webp', import.meta.url).href;
  await Promise.allSettled([
    scene.decode(), ornament.decode(),
    document.fonts.load('600 60px Unbounded', 'в ноль.'),
    document.fonts.load('500 55px Inter', 'Желание № 0142')
  ]);

  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  ctx.fillStyle = dark;
  ctx.fillRect(0, 0, w, h);
  if (scene.naturalWidth) {
    const srcWidth = scene.naturalHeight * w / h;
    ctx.drawImage(scene, scene.naturalWidth - srcWidth, 0, srcWidth, scene.naturalHeight, 0, 0, w, h);
  }
  const veil = ctx.createLinearGradient(0, 0, 0, h);
  veil.addColorStop(0, '#150e20bc');
  veil.addColorStop(.32, '#35142920');
  veil.addColorStop(.54, '#200f20b0');
  veil.addColorStop(1, '#170e24d9');
  ctx.fillStyle = veil;
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = '#ffe1a684';
  ctx.lineWidth = 3;
  ctx.strokeRect(44, 44, w - 88, h - 88);
  ctx.fillStyle = gold;
  for (const [x,y,r] of [[44,44,33],[44,1876,33],[1036,44,33],[1036,1876,33],
    [300,580,48],[780,461,37],[244,508,16],[809,640,21],[540,1580,33]]) {
    star(ctx, x, y, r);
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = '#241127cd';
  ctx.shadowBlur = 16;
  ctx.shadowOffsetY = 8;
  ctx.fillStyle = ivory;
  ctx.font = '600 60px Unbounded, sans-serif';
  ctx.fillText('в ноль.', 540, 185);
  ctx.fillStyle = gold;
  ctx.font = 'italic 84px Georgia, serif';
  ctx.fillText('Ёлка желаний', 540, 290);

  if (ornament.naturalWidth) {
    const k = 392 / Math.max(ornament.naturalWidth, ornament.naturalHeight);
    const ow = ornament.naturalWidth * k, oh = ornament.naturalHeight * k;
    ctx.drawImage(ornament, 540 - ow / 2, 579 - oh / 2, ow, oh);
  } else {
    ctx.shadowBlur = 32;
    ctx.shadowColor = '#fbae52';
    star(ctx, 540, 579, 148);
    star(ctx, 677, 498, 52);
    star(ctx, 423, 685, 39);
  }
  ctx.shadowColor = '#140d18';
  ctx.shadowBlur = 23;
  headline(ctx, title);
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.fillStyle = '#fff1cf';
  ctx.font = '500 59px Inter, sans-serif';
  const width = Math.min(900, ctx.measureText(badge).width + 122);
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(540 - width / 2, 1320, width, 131, 66);
  else ctx.rect(540 - width / 2, 1320, width, 131);
  ctx.fill();
  ctx.fillStyle = '#7c202e';
  ctx.fillText(badge, 540, 1388, width - 86);
  ctx.fillStyle = ivory;
  ctx.font = '500 41px Inter, sans-serif';
  ctx.fillText('Ёлка желаний  ·  Новый год 2027', 540, 1713);
  return new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
}

export function share(ui, wish, back) {
  const title = wish ? ui.title(wish).replace(/\s+/g, ' ').trim() : 'Я чей-то Тайный Санта';
  const id = wish ? ui.num(wish.id) : '';
  const badge = wish ? 'Желание № ' + id : 'Подарок вручён';
  const url = new URL(location.pathname, location.origin);
  url.hash = wish ? ui.hashFor(wish) : 'feed';
  const lead = wish?.state === 'received' ? 'Ещё одно желание сбылось!' :
    wish?.state === 'sent' ? 'Подарок уже в пути!' :
    wish?.state === 'reserved' ? 'Для этого желания нашёлся Тайный Санта!' : 'Кто станет Тайным Сантой?';
  const text = wish ? `${lead} ✨\n\n«${title}»\n\nЁлка желаний · № ${id}` :
    'В этом году я чей-то Тайный Санта ✨\n\nВыбери игрушку на «Ёлке желаний» и подари кому-нибудь праздник.';
  const post = text + '\nв ноль.\n' + url.href;

  ui.sheet({
    label: wish ? badge : 'Тайный Санта',
    title: 'Поделиться',
    back,
    body: `<div class="sh-wrap">
      <div class="sh-switch" role="group" aria-label="Формат публикации">
        <button type="button" data-sh="story" aria-pressed="true">Сторис</button>
        <button type="button" data-sh="threads" aria-pressed="false">Threads</button>
      </div>
      <div class="sh-art">
        <canvas width="1080" height="1920" role="img" aria-label="${ui.esc(title + '. ' + badge)}"></canvas>
        <p class="sh-caption">PNG · 1080 × 1920</p>
      </div>
      <div class="sh-post" hidden>
        <p>${ui.esc(post)}</p>
        <small>Скопируйте текст и вставьте его в Threads.</small>
      </div>
      <label class="sh-manual field" hidden>Скопируйте вручную<textarea readonly></textarea></label>
    </div>`,
    footer: `<div class="sh-actions">
      <button class="btn primary" type="button" data-sh="save" disabled>${ui.icon('download')} Скачать сторис</button>
      <button class="btn secondary" type="button" data-sh="link">${ui.icon('link')} Скопировать ссылку</button>
      <p class="sh-caption">${ui.live?'Ссылка откроет ёлку желаний':wish?.id===2027?'Демо · Ссылка содержит копию желания без адресов ПВЗ. Статус не обновляется.':'Демо · Для открытия ссылки нужен доступ к сайту.'}</p>
    </div>`
  });

  const root = document.getElementById('modal');
  const art = root.querySelector('.sh-art');
  const canvas = art.querySelector('canvas');
  const threads = root.querySelector('.sh-post');
  const manual = root.querySelector('.sh-manual');
  const save = root.querySelector('[data-sh="save"]');
  const link = root.querySelector('[data-sh="link"]');
  const tabs = root.querySelectorAll('.sh-switch button');
  let blob;
  function update() {
    save.disabled = !art.hidden && !blob;
    save.innerHTML = art.hidden ? ui.icon('copy') + ' Скопировать текст' : ui.icon('download') + ' Скачать сторис';
  }
  async function copy(value, confirm) {
    try {
      await navigator.clipboard.writeText(value);
      if (save.isConnected) ui.notice(confirm);
    } catch {
      if (!save.isConnected) return;
      manual.hidden = false;
      const field = manual.querySelector('textarea');
      field.value = value;
      field.focus();
      field.select();
      field.scrollIntoView({block: 'nearest'});
    }
  }
  for (const tab of tabs) {
    tab.onclick = () => {
      for (const option of tabs) option.setAttribute('aria-pressed', String(tab === option));
      art.hidden = tab.dataset.sh !== 'story';
      threads.hidden = !art.hidden;
      manual.hidden = true;
      update();
    };
  }
  link.onclick = () => copy(url.href, 'Ссылка скопирована');
  save.onclick = () => {
    if (art.hidden) return copy(post, 'Текст для Threads скопирован');
    if (!blob) return;
    const anchor = document.createElement('a');
    anchor.href = URL.createObjectURL(blob);
    anchor.download = wish ? 'vnol-' + id + '.png' : 'vnol-santa.png';
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(anchor.href), 60000);
  };

  prepareCard(canvas, ui, wish, title, badge).catch(() => null).then(file => {
    if (!canvas.isConnected) return;
    blob = file;
    if (!blob) {
      art.querySelector('.sh-caption').textContent = 'Не удалось создать PNG. Можно поделиться ссылкой или текстом.';
    }
    update();
  });
}
