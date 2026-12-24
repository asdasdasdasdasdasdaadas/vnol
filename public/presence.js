'use strict';

// Общий сигнал видимой вкладки для основного сайта и ёлки желаний.
// Метка случайна, не связана с аккаунтом и хранится только в sessionStorage.
window.vnolPresence = (onOnline) => {
  const tabId = (() => {
    try {
      const v = sessionStorage.getItem('tabId');
      if (v && /^[a-f0-9]{16,32}$/.test(v)) return v;
    } catch {}
    const v = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');
    try { sessionStorage.setItem('tabId', v); } catch {}
    return v;
  })();
  const ping = async () => {
    if (document.visibilityState !== 'visible') return;
    try {
      const r = await fetch('/api/ping', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin', body: JSON.stringify({ id: tabId }) });
      if (r.ok && onOnline) onOnline((await r.json()).online);
    } catch {}
  };
  ping();
  setInterval(ping, 30e3);
  document.addEventListener('visibilitychange', ping);
};
