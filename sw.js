// Network first, always asking the server whether a file changed (GitHub Pages lets browsers reuse
// files for 10 minutes, which would mix old and new ones); the saved copy lets the app open offline.
const CACHE = 'pulse-cruise-21';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'live.js', 'ble.js', 'protocol.js', 'controller.js', 'steps.js', 'watts.js', 'fit.js', 'sync.js', 'totals.js', 'history.js', 'trends.js', 'programs.js', 'zones.js', 'storage.js', 'charts.js', 'past.js', 'simulator.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))); self.skipWaiting(); });
self.addEventListener('activate', (e) => e.waitUntil(caches.keys()
  .then((all) => Promise.all(all.filter((k) => k.startsWith('pulse-cruise-') && k !== CACHE).map((k) => caches.delete(k))))
  .then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request.url, { cache: 'no-cache' }).then((r) => {
    if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(e.request, copy))); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
