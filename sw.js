/* Service Worker — أوتو زد للأقساط */
const VER = 'kz30-1';
const SHELL = ['./', './index.html', './manifest.json', './icon-192.png', './icon-512.png'];
self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(VER).then(function (c) {
    return Promise.all(SHELL.map(function (u) { return c.add(new Request(u, { cache: 'reload' })).catch(function () {}); }));
  }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== VER; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('message', function (e) { if (e.data === 'skip-waiting' || (e.data && e.data.type === 'SKIP_WAITING')) self.skipWaiting(); });
self.addEventListener('fetch', function (e) {
  const req = e.request; if (req.method !== 'GET') return;
  let u; try { u = new URL(req.url); } catch (err) { return; }
  if (u.origin !== self.location.origin) return;
  const isDoc = req.mode === 'navigate' || u.pathname.endsWith('/') || u.pathname.endsWith('/index.html');
  if (isDoc) {
    e.respondWith(fetch(new Request(req.url, { cache: 'no-store', credentials: 'same-origin' })).then(function (res) {
      try { if (res && res.ok) { res.clone().text().then(function (txt) { if (txt && /<\/html>\s*$/i.test(txt)) { caches.open(VER).then(function (c) { c.put('./index.html', new Response(txt, { status: 200, headers: res.headers })); }); } }).catch(function () {}); } } catch (err) {}
      return res;
    }).catch(function () { return caches.match('./index.html').then(function (hit) { return hit || caches.match('./') || new Response('offline', { status: 503, headers: { 'Content-Type': 'text/plain' } }); }); }));
    return;
  }
  e.respondWith(caches.match(req).then(function (hit) { if (hit) return hit; return fetch(req).then(function (res) { if (res && res.status === 200) { const copy = res.clone(); caches.open(VER).then(function (c) { c.put(req, copy); }); } return res; }); }));
});
