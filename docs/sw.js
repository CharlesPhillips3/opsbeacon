// OpsBeacon service worker: makes the console installable and fast to open.
// App files: served from cache, refreshed in the background. GitHub API calls: never cached.
const VERSION = '2.0.0';
const CACHE = `opsbeacon-${VERSION}`;
const PRECACHE = [
  "./",
  "index.html",
  "manifest.webmanifest",
  "css/app.css",
  "img/logo.svg",
  "img/icon-192.png",
  "img/icon-512.png",
  "img/apple-touch-icon.png",
  "js/app.js",
  "js/calendar.js",
  "js/demo.js",
  "js/github.js",
  "js/model.js",
  "js/store.js",
  "js/template-bundle.js",
  "js/ui.js",
  "js/version.js",
  "js/views/clients.js",
  "js/views/dashboard.js",
  "js/views/device.js",
  "js/views/devices.js",
  "js/views/help.js",
  "js/views/kb.js",
  "js/views/reports.js",
  "js/views/scripts.js",
  "js/views/settings.js",
  "js/views/setup.js",
  "js/views/ticket.js",
  "js/views/tickets.js",
  "js/views/time.js"
];

self.addEventListener('install', (ev) => {
  ev.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).catch(() => {}));
});

self.addEventListener('activate', (ev) => {
  ev.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('opsbeacon-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('message', (ev) => { if (ev.data === 'skip-waiting') self.skipWaiting(); });

self.addEventListener('fetch', (ev) => {
  const req = ev.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return; // API calls go straight to GitHub
  if (req.mode === 'navigate') {
    ev.respondWith(fetch(req).then((res) => { const copy = res.clone(); caches.open(CACHE).then((c) => c.put('index.html', copy)); return res; })
      .catch(() => caches.match('index.html')));
    return;
  }
  ev.respondWith(caches.open(CACHE).then(async (cache) => {
    const hit = await cache.match(req);
    const fresh = fetch(req).then((res) => { if (res.ok) cache.put(req, res.clone()); return res; }).catch(() => hit);
    return hit || fresh;
  }));
});
