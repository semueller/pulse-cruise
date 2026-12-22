// Network first, so updates arrive at once; the saved copy lets the app open offline.
const CACHE = 'pulse-cruise-10';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'ble.js', 'protocol.js', 'controller.js', 'sync.js', 'totals.js', 'history.js', 'programs.js', 'zones.js', 'storage.js', 'charts.js', 'past.js', 'simulator.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(e.request, copy))); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
