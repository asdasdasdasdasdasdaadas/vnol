import {names as charms} from './ornaments.js';
import {mountOrnament} from './viewer.js';

const services = [
  ['Ozon', 'OZ', 'ozon'],
  ['Wildberries', 'WB', 'wb'],
  ['Яндекс Маркет', 'Я', 'market'],
  ['СДЭК', 'C', 'cdek']
];
const samples = ['Зимняя ул., 12', 'ул. Снежная, 5', 'ул. Лесная, 17', 'Еловый пер., 8'];
const steps = [
  ['Игрушка', 'Выберите игрушку', 'Написать желание'],
  ['Желание', 'Что вам подарить?', 'Выбрать пункт выдачи'],
  ['Доставка', 'Где заберёте подарок?', 'Проверить желание'],
  ['Публикация', 'Всё верно?', 'Разместить за 199 ₽ · демо']
];
const maxLinks = 3;

function parseProduct(value) {
  // Marketplace apps sometimes copy a short description alongside their URL.
  const text = value.match(/https:\/\/[^\s]+/i)?.[0] || value.trim();
  if (!text || /\s/.test(text) || /^\w+:(?!\/\/)/.test(text)) return null;
  try {
    const url = new URL(text.includes('://') ? text : 'https://' + text);
    if (url.protocol !== 'https:' || !url.hostname.includes('.') || url.username || url.password) return null;
    const host = url.hostname.replace(/^www\./, '');
    const market = /(^|\.)ozon\.(ru|by|kz|com)$/.test(host) ? 'Ozon'
      : /(^|\.)(wildberries|wb)\.ru$/.test(host) ? 'Wildberries'
      : /(^|\.)(market\.yandex\.ru|ya\.cc)$/.test(host) ? 'Яндекс Маркет'
      : host;
    return { market, url: url.href };
  } catch {
    return null;
  }
}

export function createFlow(ui) {
  const { esc, icon } = ui;
  let draft;
  function reset() { draft = null; }
  function start() {
    draft ??= {
      page: 0, charm: 0, name: ui.user()?.name || '', city: '', title: '', story: '', links: [],
      products: [], selected: new Set(), addresses: {}, consent: false
    };
    show(draft.page);
  }

  function show(page, editing = false) {
    draft.page = page;
    const [label, title, rawAction] = steps[page];
    const action = ui.live && page===3 ? (ui.free()?'Опубликовать бесплатно':'Перейти к оплате · 199 ₽') : rawAction;
    const [fields, setup] = [picker, wishFields, deliveryFields, preview][page](editing);
    const withModel = page === 0 || page === 3;
    const previousCharm = draft.charm;
    const stepLabel = `Шаг ${page + 1} из ${steps.length}`;
    const progress = steps.map((_, n) => '<i' + (n <= page ? ' class="cr-done"' : '') + '></i>').join('');
    ui.sheet({
      label: editing ? 'Замена' : withModel ? stepLabel : `${stepLabel} · ${label}`, title,
      hero: withModel ? `<div class="postcard cr-stage"><div class="turntable">${ui.art(draft)}</div></div>` : '',
      mount: withModel ? mountPreview : undefined,
      body: `<form class="cr-form stack" id="cr-form" autocomplete="off" novalidate>
        <div class="cr-progress" aria-hidden="true">${progress}</div>
        ${fields}
        <p id="cr-error" role="alert" hidden></p>
      </form>`,
      footer: `<button class="btn primary cr-next" type="submit" form="cr-form">${editing ? 'Сохранить выбор' : action} ${icon(page === 3 ? (ui.free?.()?'sparkles':'lock') : 'arrow')}</button>`,
      back: editing ? () => { draft.charm = previousCharm; show(3); } : page > 0 ? () => show(page - 1) : undefined
    });
    const form = document.getElementById('cr-form');
    if(ui.live && page===3 && !ui.free() && !ui.canPay()){
      const button=document.querySelector('.cr-next');
      button.disabled=true;
      button.textContent='Приём оплаты временно недоступен';
    }
    if(ui.live)form.querySelectorAll('.cr-sample-line').forEach(el=>el.hidden=true);
    const error = form.querySelector('#cr-error');
    function clearError() {
      error.hidden = true;
      error.textContent = '';
      form.querySelectorAll('[aria-invalid]').forEach(el => {
        el.removeAttribute('aria-invalid');
        el.removeAttribute('aria-describedby');
      });
    }
    function invalid(input, message) {
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-describedby', 'cr-error');
      const parent = input.closest('.cr-error-target') || input;
      parent.after(error);
      error.textContent = message;
      error.hidden = false;
      input.focus();
      input.scrollIntoView({block: 'nearest'});
    }
    form.oninput = clearError;
    const submit = setup(form, invalid, clearError);
    form.onsubmit = event => {
      event.preventDefault();
      event.stopPropagation();
      clearError();
      submit();
    };
  }

  function mountPreview(pane) {
    const stage = pane.querySelector('.cr-stage');
    const grid = pane.querySelector('.cr-charms');
    let release = mountOrnament(pane, draft.charm);
    if (grid) grid.onclick = event => {
      const choice = event.target.closest('[data-charm]');
      if (!choice || choice.getAttribute('aria-pressed') === 'true') return;
      grid.querySelector('[aria-pressed="true"]').setAttribute('aria-pressed', 'false');
      choice.setAttribute('aria-pressed', 'true');
      draft.charm = Number(choice.dataset.charm);
      pane.querySelector('.cr-current').textContent = charms[draft.charm];
      release?.();
      stage.innerHTML = `<div class="turntable">${ui.art(draft)}</div>`;
      release = mountOrnament(pane, draft.charm);
      pane.querySelector('.sheet-scroll').scrollTop = 0;
    };
    return () => release?.();
  }

  function picker(editing) {
    const fields = `
      <div class="cr-caption"><strong class="cr-current" aria-live="polite">${charms[draft.charm]}</strong>
        <small>Покрутите игрушку пальцем</small></div>
      <div class="cr-charms" role="group" aria-label="Игрушки на ёлку">
        ${charms.map((name, i) => `<button type="button" data-charm="${i}" aria-label="${name}"
          aria-pressed="${i === draft.charm}" title="${name}">${ui.art({charm:i})}</button>`).join('')}
      </div>`;
    return [fields, () => () => show(editing ? 3 : 1)];
  }

  const sampleButton = (text) => `<button type="button" class="cr-sample" data-cr="fill">${icon('edit')}${text}</button>`;
  function wishFields() {
    const fields = `
      <div class="cr-sample-line"><small>Демо · без личных данных</small>${sampleButton('Заполнить примером')}</div>
      <label class="field cr-error-target">Желание
        <input name="title" required maxlength="70" placeholder="Например, плед в клетку" value="${esc(draft.title)}">
      </label>
      <label class="field">
        <span class="cr-between">Пара слов Санте <small>Необязательно</small></span>
        <textarea name="story" rows="2" maxlength="400" placeholder="Что для вас важно? Цвет, размер или история желания…">${esc(draft.story)}</textarea>
      </label>
      <div class="cr-pair cr-error-target">
        <label class="field">Имя на ёлке<input name="name" required maxlength="30" placeholder="Саша" value="${esc(draft.name)}"></label>
        <label class="field">Город<input name="city" required maxlength="50" placeholder="Казань" value="${esc(draft.city)}"></label>
      </div>
      <div class="cr-links">
        <div data-cr="links"></div>
        <button type="button" class="cr-add" data-cr="add"></button>
      </div>`;
    return [fields, (form, invalid, clearError) => {
      const field = name => form.elements.namedItem(name);
      const links = form.querySelector('[data-cr="links"]');
      const add = form.querySelector('[data-cr="add"]');
      const redrawLinks = () => {
        links.innerHTML = draft.links.map((link, i) => `
          <div class="cr-link cr-error-target">
            <label class="field">Ссылка на товар ${i+1}
              <input name="link${i}" value="${esc(link)}" type="url" inputmode="url" autocapitalize="off" spellcheck="false" placeholder="Вставьте ссылку на товар">
            </label>
            <button type="button" aria-label="Убрать ссылку ${i+1}" data-remove="${i}">${icon('close')}</button>
          </div>`).join('');
        add.hidden = draft.links.length >= maxLinks;
        add.innerHTML = draft.links.length ? icon('plus') + 'Ещё один вариант' : icon('link') + 'Добавить ссылку на товар';
      };
      redrawLinks();
      form.addEventListener('input', ({target}) => {
        if (target.name.startsWith('link')) draft.links[Number(target.name.slice(4))] = target.value;
        else draft[target.name] = target.value;
      });
      add.onclick = () => {
        clearError();
        const empty = draft.links.findIndex(link => !link.trim());
        if (empty === -1) {
          draft.links.push('');
          redrawLinks();
        }
        field('link' + (empty === -1 ? draft.links.length - 1 : empty)).focus();
      };
      links.onclick = event => {
        const remove = event.target.closest('[data-remove]');
        if (!remove) return;
        clearError();
        draft.links.splice(Number(remove.dataset.remove), 1);
        redrawLinks();
        add.focus();
      };
      form.querySelector('[data-cr="fill"]').onclick = () => {
        for (const [key, value] of Object.entries({
          title:'Тёплый плед в клетку', story:'Люблю читать у окна. Буду рада мягкому пледу в красную клетку.',
          name:'Саша', city:'Казань'
        })) {
          draft[key] = field(key).value.trim() || value;
          field(key).value = draft[key];
        }
        if (!draft.links.some(link => link.trim())) {
          draft.links = ['https://www.ozon.ru/search/?text=' + encodeURIComponent(draft.title)];
          redrawLinks();
        }
        clearError();
      };
      return () => {
        for (const [name, text] of [['title','Напишите, что хотите получить.'],['name','Укажите имя или псевдоним.'],['city','Укажите город получения.']]) {
          draft[name] = field(name).value.trim();
          if (!draft[name]) return invalid(field(name), text);
        }
        draft.story = field('story').value.trim();
        const products = [];
        for (let i=0; i<draft.links.length; i++) {
          const value = field('link'+i).value.trim();
          if (!value) continue;
          const product = parseProduct(value);
          if (!product || (ui.live && (!['Ozon','Wildberries','Яндекс Маркет'].includes(product.market) || product.url.length>2048))) return invalid(field('link'+i), 'Проверьте ссылку. Например, https://ozon.ru/…');
          if (products.some(p => p.url === product.url)) return invalid(field('link'+i), 'Эта ссылка уже добавлена.');
          products.push(product);
        }
        draft.products = products;
        draft.links = products.map(p => p.url);
        show(2);
      };
    }];
  }

  function deliveryFields() {
    const fields = `
      <div class="cr-sample-line"><small>${icon('pin')}${esc(draft.city)}</small>${sampleButton('Подставить пример')}</div>
      <p class="cr-note">Выберите один или несколько пунктов выдачи. ${ui.live?'Укажите адрес пункта выдачи, без домашних адресов и телефонов.':'Для демо используйте вымышленные адреса.'}</p>
      <div class="cr-services">
        ${services.map(([service, mark, code], i) => {
          const checked = draft.selected.has(service);
          return `<div class="cr-service ${checked ? 'cr-open' : ''}">
            <label class="cr-service-label">
              <span class="cr-mark cr-${code}" aria-hidden="true">${mark}</span>
              ${service}
              <input type="checkbox" name="carrier" value="${service}" data-index="${i}" aria-controls="cr-address-${i}" ${checked?'checked':''}>
            </label>
            <label class="field cr-address cr-error-target" id="cr-address-${i}" ${checked?'':'hidden'}>
              Адрес ПВЗ ${service}
              <input name="address${i}" placeholder="Улица и номер дома" maxlength="180" required value="${esc(draft.addresses[service] || '')}" ${checked?'':'disabled'}>
            </label>
          </div>`;
        }).join('')}
      </div>
      <label class="check cr-error-target"><input type="checkbox" required name="consent" ${draft.consent?'checked':''}>
        <span>Разрешаю показать адреса ПВЗ только моему Санте.</span>
      </label>`;
    return [fields, (form, invalid, clearError) => {
      const selectors = Array.from(form.querySelectorAll('[name="carrier"]'));
      const consent = form.elements.consent;
      const address = i => form.elements.namedItem('address' + i);
      const update = (selector, i) => {
        const checked = selector.checked;
        const service = selector.value;
        if (checked) draft.selected.add(service);
        else draft.selected.delete(service);
        selector.closest('.cr-service').classList.toggle('cr-open', checked);
        address(i).closest('label').hidden = !checked;
        address(i).disabled = !checked;
        draft.consent = consent.checked = false;
      };
      selectors.forEach((selector, i) => {
        selector.onchange = () => update(selector, i);
        address(i).oninput = () => {
          draft.addresses[selector.value] = address(i).value;
          draft.consent = consent.checked = false;
        };
      });
      consent.onchange = () => { draft.consent = consent.checked; };
      form.querySelector('[data-cr="fill"]').onclick = () => {
        if (!draft.selected.size) {
          const preferred = services.findIndex(([service]) => draft.products.some(p => p.market === service));
          const i = Math.max(0, preferred);
          selectors[i].checked = true;
          update(selectors[i], i);
        }
        selectors.forEach((selector,i) => {
          if (selector.checked && !address(i).value.trim()) {
            address(i).value = samples[i];
            draft.addresses[selector.value] = samples[i];
          }
        });
        clearError();
      };
      return () => {
        if (!draft.selected.size) return invalid(selectors[0], 'Выберите хотя бы одну службу доставки.');
        for (const [i, selector] of selectors.entries()) {
          if (!selector.checked) continue;
          const value = address(i).value.trim();
          if (!value) return invalid(address(i), 'Укажите улицу и номер дома для ПВЗ.');
          draft.addresses[selector.value] = value;
        }
        if (!consent.checked) return invalid(consent, 'Чтобы Санта смог отправить подарок, ему нужен адрес ПВЗ.');
        show(3);
      };
    }];
  }

  function preview() {
    const edit = (page, label) => `<button type="button" class="cr-edit" data-edit="${page}" aria-label="${label}">${icon('edit')}</button>`;
    const fields = `
      <button type="button" class="cr-change" data-edit="0">${icon('edit')} Изменить игрушку · ${charms[draft.charm]}</button>
      <div class="cr-preview">
        <div class="cr-between">
          <small>${esc(draft.name)} · ${esc(draft.city)}</small>${edit(1,'Изменить желание')}
        </div>
        <h3>${esc(draft.title)}</h3>
        ${draft.story ? `<p>${esc(draft.story)}</p>` : ''}
        ${draft.products.map(p => `<div class="cr-product">${icon('link')} <strong>${esc(p.market)}</strong><span>${esc(p.url)}</span></div>`).join('')}
        <div class="cr-private">
          <div class="cr-between"><small>${icon('lock')}Только для Санты</small>${edit(2,'Изменить пункты выдачи')}</div>
          ${[...draft.selected].map(service => `<p>${service} · ${esc(draft.addresses[service])}</p>`).join('')}
        </div>
      </div>
      <div class="cr-payment">
        <div class="cr-between"><strong>Размещение на ёлке</strong><strong>${ui.free?.()?'Бесплатно':'199 ₽'}</strong></div>
        <small>${ui.free?.()?'Бесплатно только первое желание на всей ёлке. Если вас опередят, мы покажем цену 199 ₽ до оплаты.':'Т-Бизнес · разовый платёж без подписки'}</small>
      </div>
      <label class="check cr-error-target"><input type="checkbox" name="public" required><span>Разрешаю опубликовать имя, город, желание и ссылки.</span></label>
      <label class="check cr-error-target"><input type="checkbox" name="terms" required><span>Принимаю условия публикации и понимаю, что публикация не гарантирует подарок.</span></label>
      ${ui.live?'<a href="/winter/terms" target="_blank">Условия публикации и возврата</a>':ui.demo('В демо деньги не спишутся. Желание увидите только вы.')}`;
    return [fields, (form, invalid) => {
      form.querySelectorAll('[data-edit]').forEach(button => {
        button.onclick = () => show(Number(button.dataset.edit), button.dataset.edit === '0');
      });
      return () => {
        for (const input of form.querySelectorAll('input')) {
          if (!input.checked) return invalid(input, 'Подтвердите условие, чтобы продолжить.');
        }
        const {name, city, title, story, selected} = draft;
        const carriers = [...selected];
        const addresses = Object.fromEntries(carriers.map(service => [service, draft.addresses[service]]));
        const products = {};
        draft.products.forEach((p, i) => {
          products['custom'+i] = {...p, name: draft.products.length === 1 ? title : 'Вариант ' + (i+1), price: 'На сайте магазина'};
        });
        if(ui.live)return ui.publish({name,city,title,story,addresses,charm:draft.charm,urls:draft.products.map(p=>p.url),consent:draft.consent,public:true,terms:true});
        ui.publish({id: 2027, charm: draft.charm, name, city, title, story, items: Object.keys(products), carriers, addresses, state: 'waiting'}, products);
        reset();
      };
    }];
  }

  return {start, reset};
}
