// Service worker: keeps the app shell opening without signal, and shows reminders.
// The API is never cached: data always comes from the server, and a failed save says so.
const SHELL = 'shell-v7';
const FILES = ['/', '/privacy', '/styles.css', '/app.js', '/estimate.js', '/native.js', '/sketch.js', '/figures.js', '/icon.svg', '/manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== SHELL && key !== 'exercises') await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/mcp' || url.pathname.startsWith('/.well-known/')) return;
  // Exercise photos never change: keep each one after its first view.
  if (url.pathname.startsWith('/exercises/')) {
    event.respondWith(caches.open('exercises').then(async (c) => (await c.match(req)) || fetch(req).then((res) => { if (res.ok) c.put(req, res.clone()); return res; })));
    return;
  }
  // The shell: the network first so updates land at once, the saved copy when there is no signal.
  // Pages are kept under their own path (the privacy page); any other address opens the app.
  const key = req.mode === 'navigate' ? (FILES.includes(url.pathname) ? url.pathname : '/') : req;
  event.respondWith(fetch(req).then((res) => {
    // Clone now: once the page has the response its body is read, and a later clone() throws.
    if (res.ok && (req.mode === 'navigate' || FILES.includes(url.pathname) || url.pathname.endsWith('.js'))) {
      const copy = res.clone();
      event.waitUntil(caches.open(SHELL).then((c) => c.put(key, copy)));
    }
    return res;
  }).catch(async () => (await caches.match(key)) || Response.error()));
});

self.addEventListener('push', (event) => {
  event.waitUntil((async () => {
    let note = { title: 'All For One', body: 'Time to check in.' };
    try { const res = await fetch('/api/nudge', { credentials: 'include' }); if (res.ok) note = await res.json(); } catch { /* fall back to the generic words */ }
    await self.registration.showNotification(note.title, { body: note.body, icon: '/icon.svg', badge: '/icon.svg', tag: 'nudge' });
  })());
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window' });
    if (open.length) return open[0].focus();
    return self.clients.openWindow('/');
  })());
});
