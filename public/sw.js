'use strict';
// Service worker «в ноль.»: только показывает уведомления. Ничего не кэширует.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch { m = { title: 'в ноль.', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(m.title || 'в ноль.', {
    body: m.body || '',
    icon: '/apple-touch-icon.png',
    badge: '/favicon.svg',
    tag: m.tag || undefined,
    renotify: !!m.tag,
    data: { url: typeof m.url === 'string' && m.url.startsWith('/') ? m.url : '/' }, // только свои адреса
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/', self.location.origin).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).origin === self.location.origin) { await w.focus(); return w.navigate(url).catch(() => {}); }
    }
    return self.clients.openWindow(url);
  })());
});
