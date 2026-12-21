const batchSize = 12;
const plural = new Intl.PluralRules('ru');
const wishesLabel = n => ({ one: 'желание', few: 'желания' })[plural.select(n)] || 'желаний';
const normalize = text => String(text).toLocaleLowerCase('ru').replace(/ё/g, 'е').trim();
const stage = wish => ['waiting', 'received'].includes(wish.state) ? wish.state : 'active';

export function explore(ui) {
  const root = document.querySelector('#content');
  const { esc, num, icon } = ui;
  let filter = 'waiting', city = '', query = '', limit = batchSize;

  function heading(title) {
    return `<div class="ex-navigation">
      <a class="ex-back" href="#feed">${icon('arrow')} К ёлке</a>
      <button class="ex-create" data-action="create">${icon('plus')} ${ui.free?.()?'Первое желание · Бесплатно':'Загадать желание · 199 ₽'}</button>
    </div><h1 class="ex-title">${title}</h1>`;
  }

  function card(wish, showStatus) {
    return `<li><button class="ex-card" data-action="select" data-id="${esc(wish.id)}">
      <span class="ex-art" aria-hidden="true">${ui.art(wish)}</span>
      <span class="ex-copy">
        <span class="ex-meta">№ ${num(wish.id)}${showStatus ? `<span class="ex-tag">${esc(ui.status(wish))}</span>` : ''}</span>
        <strong>${esc(ui.title(wish))}</strong>
        <span class="ex-author">${esc(wish.name)} · ${esc(wish.city)}</span>
      </span>
      ${icon('chevron')}
    </button></li>`;
  }

  function matches(wish, term, number) {
    if (filter !== 'all' && stage(wish) !== filter) return false;
    if (city && wish.city !== city) return false;
    if (!term) return true;
    if (number !== null) return number === Number(wish.id);
    return normalize([ui.title(wish), wish.story, wish.name, wish.city].join(' ')).includes(term);
  }

  function results() {
    const term = normalize(query);
    const number = /^[№#]?\s*\d+$/.test(term) ? Number(term.replace(/\D/g, '')) : null;
    const wishes = ui.all();
    const rows = wishes.filter(wish => matches(wish, term, number));
    const outsideFilters = number !== null && !rows.length && wishes.find(w => Number(w.id) === number);
    if (outsideFilters) {
      root.querySelector('[data-ex-count]').textContent = 'Найдено вне фильтров';
      root.querySelector('[data-ex-results]').innerHTML = `<ul class="ex-grid">${card(outsideFilters, true)}</ul>`;
      return;
    }
    const remaining = rows.length - limit;
    root.querySelector('[data-ex-count]').textContent = rows.length + ' ' + wishesLabel(rows.length);
    root.querySelector('[data-ex-results]').innerHTML = rows.length ? `
      <ul class="ex-grid">${rows.slice(0, limit).map(w => card(w, filter === 'all')).join('')}</ul>
      ${remaining > 0 ? `<button class="ex-more" data-ex-more>Показать ещё ${Math.min(remaining, batchSize)} ${icon('plus')}</button>` : ''}
    ` : `<div class="ex-empty">
      ${icon('search')}<h2>Ничего не нашлось</h2>
      <p>Попробуйте другой запрос или посмотрите все желания.</p>
      <button class="ex-more" data-ex-reset>Все желания</button>
    </div>`;
  }

  function list() {
    const cities = [...new Set(ui.all().map(w => w.city))].sort((a, b) => a.localeCompare(b, 'ru'));
    if (!cities.includes(city)) city = '';
    root.innerHTML = `<section class="ex-wrap">
      ${heading('Все <em>желания</em>')}
      <div class="ex-filters">
        <div class="ex-tabs" role="group" aria-label="Статус желания">
          ${[['waiting', 'Ждут Санту'], ['all', 'Все'], ['active', 'С Сантой'], ['received', 'Получили']]
            .filter(([key]) => key !== 'active' || filter === key || ui.all().some(w => stage(w) === key))
            .map(([key, text]) => `<button data-ex-tab="${key}" aria-pressed="${filter === key}">${text}</button>`).join('')}
        </div>
        <label class="ex-search">
          ${icon('search')}<input type="search" value="${esc(query)}" placeholder="Текст или №" aria-label="Поиск по тексту, имени или номеру желания" enterkeyhint="search" maxlength="100">
        </label>
        <label class="ex-city">
          ${icon('pin')}<select aria-label="Город">
            <option value="">Все города</option>
            ${cities.map(c => `<option value="${esc(c)}" ${city === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
          </select>
          ${icon('chevron')}
        </label>
      </div>
      <div class="ex-matches"><span data-ex-count role="status"></span>
        <button data-ex-reset ${city || query ? '' : 'hidden'}>${icon('close')} Сбросить</button>
      </div>
      <div data-ex-results></div>
    </section>`;
    results();
  }

  function stats() {
    const rows = ui.all();
    const counts = { waiting: 0, active: 0, received: 0 };
    for (const w of rows) counts[stage(w)]++;
    const received = rows.filter(w => stage(w) === 'received');
    const metrics = [
      ['waiting', 'Ждут Санту', 'heart'],
      ['active', 'Санта нашёлся', 'gift'],
      ['received', 'Подарок получен', 'check']
    ];
    root.innerHTML = `<section class="ex-wrap">
      ${heading('Статистика')}
      <div class="ex-report">
        <a class="ex-total" href="#list" data-ex-group="all">
          <strong>${rows.length}</strong><span>${wishesLabel(rows.length)} на ёлке ${icon('arrow')}</span>
        </a>
        <div class="ex-counts">
          ${metrics.map(([key, label, symbol]) => {
            const count = counts[key];
            const body = `${icon(symbol)}<span>${label}</span><strong>${count}</strong>`;
            return count
              ? `<a href="#list" data-ex-group="${key}">${body}${icon('chevron')}</a>`
              : `<div>${body}</div>`;
          }).join('')}
        </div>
      </div>
      <p class="ex-note">Желание считается исполненным после подтверждения получателя.</p>
      ${received.length ? `<div class="ex-section-title">
        <h2>Исполненные желания</h2>
        ${received.length > 3 ? `<a href="#list" data-ex-group="received">Все ${icon('arrow')}</a>` : ''}
      </div><ul class="ex-grid">${received.slice(-3).reverse().map(w => card(w, false)).join('')}</ul>` : ''}
    </section>`;
  }

  function changeCriteria() {
    limit = batchSize;
    root.querySelector('.ex-matches button').hidden = !(city || query);
    results();
  }
  root.addEventListener('input', event => {
    if (event.target.matches('.ex-search input')) {
      query = event.target.value;
      changeCriteria();
    }
  });
  root.addEventListener('change', event => {
    if (event.target.matches('.ex-city select')) {
      city = event.target.value;
      changeCriteria();
    }
  });
  root.addEventListener('click', event => {
    const button = event.target.closest('button, a');
    if (!button) return;
    if (button.hasAttribute('data-ex-tab')) {
      filter = button.dataset.exTab;
      root.querySelectorAll('[data-ex-tab]').forEach(tab => tab.setAttribute('aria-pressed', tab === button));
      changeCriteria();
    } else if (button.hasAttribute('data-ex-more')) {
      const firstNewRow = limit;
      limit += batchSize;
      results();
      root.querySelectorAll('.ex-card')[firstNewRow]?.focus({ preventScroll: true });
    } else if (button.hasAttribute('data-ex-reset') || button.hasAttribute('data-ex-group')) {
      const fromReport = button.dataset.exGroup;
      filter = fromReport || (button.closest('.ex-empty') ? 'all' : filter);
      city = query = '';
      limit = batchSize;
      if (!fromReport) {
        list();
        root.querySelector('[data-ex-tab][aria-pressed="true"]').focus({ preventScroll: true });
      }
    }
  });

  return { list, stats };
}
