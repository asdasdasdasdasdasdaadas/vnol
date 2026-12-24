'use strict';

const { createHash } = require('node:crypto');

// Москва живёт по UTC+03:00; считаем границы суток на сервере, независимо
// от часового пояса системы и браузера. Все реальные отметки времени — UTC ms.
const DAY_MS = 864e5;
const MSK_OFFSET_MS = 3 * 36e5;
const VISIT_GAP_MS = 30 * 60e3;
const HEARTBEAT_WRITE_MS = 60e3;
const MAX_ACTIVE_CACHE = 100_000;
const MAX_DAILY_TABS = 500_000;
const moscowDayStart = (now = Date.now()) => Math.floor((now + MSK_OFFSET_MS) / DAY_MS) * DAY_MS - MSK_OFFSET_MS;
const moscowDate = (time) => new Date(time + MSK_OFFSET_MS).toISOString().slice(0, 10);
function moscowPeriods(now = Date.now()) {
  const today = moscowDayStart(now);
  // Настоящие календарные дни, включая текущий неполный день.
  return { today, week: today - 6 * DAY_MS, month: today - 29 * DAY_MS, all: 0 };
}

// Источник — уже существующий случайный идентификатор видимой вкладки.
// Не храним IP, UA, аккаунт, URL или исходный идентификатор. Хэш меняется
// каждый московский день. После завершения дня остаются только суммы.
function createTraffic(db, { clock = Date.now } = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS site_traffic_meta (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      started_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS site_traffic_days (
      day_start INTEGER PRIMARY KEY,
      visits INTEGER NOT NULL DEFAULT 0,
      tabs INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS site_traffic_active (
      day_start INTEGER NOT NULL,
      tab_hash TEXT NOT NULL,
      last_seen INTEGER NOT NULL,
      PRIMARY KEY (day_start, tab_hash)
    );
  `);
  db.prepare('INSERT OR IGNORE INTO site_traffic_meta (id, started_at) VALUES (1, ?)').run(clock());
  const startedAt = db.prepare('SELECT started_at FROM site_traffic_meta WHERE id = 1').get().started_at;
  const getTab = db.prepare('SELECT last_seen FROM site_traffic_active WHERE day_start = ? AND tab_hash = ?');
  const insertTab = db.prepare('INSERT INTO site_traffic_active (day_start, tab_hash, last_seen) VALUES (?, ?, ?)');
  const touch = db.prepare('UPDATE site_traffic_active SET last_seen = ? WHERE day_start = ? AND tab_hash = ?');
  const addDay = db.prepare(`INSERT INTO site_traffic_days (day_start, visits, tabs) VALUES (?, 1, ?)
    ON CONFLICT(day_start) DO UPDATE SET visits = visits + 1, tabs = tabs + excluded.tabs`);
  const getDay = db.prepare('SELECT tabs FROM site_traffic_days WHERE day_start = ?');
  const deleteOld = db.prepare('DELETE FROM site_traffic_active WHERE day_start < ?');
  const getDays = db.prepare('SELECT day_start, visits, tabs FROM site_traffic_days WHERE day_start BETWEEN ? AND ? ORDER BY day_start');
  const cache = new Map();
  let cacheDay = null;
  const updateCache = (hash, item) => {
    cache.delete(hash); // LRU: не держим в памяти все встреченные за день метки
    if (cache.size >= MAX_ACTIVE_CACHE) cache.delete(cache.keys().next().value);
    cache.set(hash, item);
  };
  const cleanup = (now = clock()) => {
    const start = moscowDayStart(now);
    if (cacheDay !== null && cacheDay < start) { cache.clear(); cacheDay = start; }
    return deleteOld.run(start);
  };
  cleanup();

  function record(tabId, now = clock()) {
    if (!/^[a-f0-9]{16,32}$/.test(tabId)) return false;
    const start = moscowDayStart(now);
    if (cacheDay !== start) { cache.clear(); cacheDay = start; }
    const hash = createHash('sha256').update(`${start}|${tabId}`).digest('hex');
    const hot = cache.get(hash);
    // Не пишем каждое 30-секундное "я тут". Свежую активность держим в RAM;
    // последний сигнал восстанавливается после рестарта с погрешностью < 1 мин.
    // Начало/повторный визит всегда сохраняются синхронно, в том числе в полночь.
    if (hot && now >= hot.lastSeen && now - hot.lastSeen < VISIT_GAP_MS && now - hot.persistedAt < HEARTBEAT_WRITE_MS) {
      updateCache(hash, { ...hot, lastSeen: now });
      return true;
    }
    // Счётчики записываются вместе с отметкой активности. Перезапуск сервера
    // не создаёт ещё один визит в пределах тех же суток.
    db.exec('BEGIN IMMEDIATE');
    try {
      const prev = getTab.get(start, hash);
      if (!prev) {
        if ((getDay.get(start)?.tabs || 0) >= MAX_DAILY_TABS) {
          db.exec('COMMIT');
          return false;
        }
        insertTab.run(start, hash, now);
        addDay.run(start, 1);
      } else if (now >= Math.max(prev.last_seen, hot?.lastSeen || 0)) {
        touch.run(now, start, hash);
        if (now - Math.max(prev.last_seen, hot?.lastSeen || 0) >= VISIT_GAP_MS) addDay.run(start, 0);
      } else {
        db.exec('COMMIT');
        return true;
      }
      db.exec('COMMIT');
      updateCache(hash, { lastSeen: now, persistedAt: now });
      return true;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  function daily(now = clock(), count = 30) {
    const today = moscowDayStart(now);
    const from = today - (count - 1) * DAY_MS;
    const firstDay = moscowDayStart(startedAt);
    const rows = new Map(getDays.all(from, today).map(r => [r.day_start, r]));
    return {
      timezone: 'Europe/Moscow', startedAt, now,
      days: Array.from({ length: count }, (_, i) => {
        const start = from + i * DAY_MS, row = rows.get(start);
        const available = start >= firstDay;
        return { date: moscowDate(start), visits: available ? row?.visits || 0 : null,
          tabs: available ? row?.tabs || 0 : null, partial: available && (start === today || (start === firstDay && startedAt > start)),
          capped: (row?.tabs || 0) >= MAX_DAILY_TABS };
      }),
    };
  }
  return { record, daily, cleanup };
}

module.exports = { createTraffic, moscowDayStart, moscowDate, moscowPeriods, DAY_MS, MSK_OFFSET_MS };
