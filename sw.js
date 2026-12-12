/* Service Worker — أوتو زد للأقساط
   بيخلي التطبيق يفتح من غير نت، والبيانات نفسها بتتخزن في IndexedDB جوه الصفحة. */
const VER = 'kz29-2';
const SHELL = ['./', './index.html', './manifest.json', './icon-192.png', './icon-512.png'];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(VER).then(function (c) {
      return Promise.all(SHELL.map(function (u) {
        return c.add(new Request(u, { cache: 'reload' })).catch(function () {});
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== VER; }).map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('message', function (e) {
  if (e.data === 'skip-waiting' || (e.data && e.data.type === 'SKIP_WAITING')) self.skipWaiting();
});

self.addEventListener('fetch', function (e) {
  const req = e.request;
  if (req.method !== 'GET') return;
  let u;
  try { u = new URL(req.url); } catch (err) { return; }
  if (u.origin !== self.location.origin) return;              // Supabase/الخطوط: سيبها للشبكة
  if (u.pathname.indexOf('/autoz-installments-demo') !== 0 && u.origin === self.location.origin && self.registration.scope.indexOf(u.pathname) !== 0) {
    /* نطاق مختلف: سيبها */
  }
  const isDoc = req.mode === 'navigate' || u.pathname.endsWith('/') || u.pathname.endsWith('/index.html');
  if (isDoc) {
    // الصفحة: شبكة الأول، ولو مفيش نت نرجّع النسخة المتخزنة
    e.respondWith(
      fetch(req).then(function (res) {
        /* بنحفظ الصفحة بس لو نزلت كاملة — صفحة ناقصة في الكاش = شاشة فاضية */
        try {
          if (res && res.ok) {
            res.clone().text().then(function (txt) {
              if (txt && /<\/html>\s*$/i.test(txt)) {
                caches.open(VER).then(function (c) { c.put('./index.html', new Response(txt, { status: 200, headers: res.headers })); });
              }
            }).catch(function () {});
          }
        } catch (err) {}
        return res;
      }).catch(function () {
        return caches.match('./index.html').then(function (hit) {
          return hit || caches.match('./') || new Response('offline', { status: 503, headers: { 'Content-Type': 'text/plain' } });
        });
      })
    );
    return;
  }
  // أي ملف تاني من نفس الموقع: الكاش الأول
  e.respondWith(
    caches.match(req).then(function (hit) {
      if (hit) return hit;
      return fetch(req).then(function (res) {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(VER).then(function (c) { c.put(req, copy); });
        }
        return res;
      });
    })
  );
});
