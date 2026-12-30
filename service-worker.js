// Service Worker ديال وصالة — v3 (نسخة النساء + 3 لغات)
// - الصفحة (index.html): network-first → ديما تجيب آخر نسخة، والكاش غير إذا ماكانش النت
// - الأيقونات والـ manifest: cache-first
// - Firebase / الخرائط / Nominatim / OSRM / Chargily: ما نتدخلوش (داتا حية)
// كل مرة تبدل index.html وترفعو، بدّل CACHE_NAME (v3, v4...) باش يتمسح الكاش القديم.

const CACHE_NAME = 'wassala-shell-v19';
const APP_SHELL = [
  './',
  './index.html',
  './member-card.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((c) => c.addAll(APP_SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;      // خدمات خارجية
  if (url.pathname.startsWith('/.netlify/')) return;    // Netlify Functions (Chargily)

  // الصفحة: network-first
  if (req.mode === 'navigate' || url.pathname.endsWith('/index.html') || url.pathname === '/') {
    event.respondWith(
      fetch(req)
        .then((resp) => {
          if (resp && resp.ok) {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((c) => c.put('./index.html', copy));
          }
          return resp;
        })
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  // ملفات ثابتة: cache-first
  event.respondWith(
    caches.match(req).then((cached) => cached || fetch(req).then((resp) => {
      if (resp && resp.ok) {
        const copy = resp.clone();
        caches.open(CACHE_NAME).then((c) => c.put(req, copy));
      }
      return resp;
    }))
  );
});

// ===== إشعارات push (FCM data messages) =====
self.addEventListener('push', (event) => {
  let d = {};
  try { const j = event.data ? event.data.json() : {}; d = j.data || j.notification || j; } catch (e) {}
  const title = d.title || 'Wassala';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
      if (cs.some((c) => c.visibilityState === 'visible')) return; // التطبيق مفتوح: التنبيه داخلو
      return self.registration.showNotification(title, {
        body: d.body || '', tag: 'wassala-ride', renotify: true,
        vibrate: [300, 120, 300], icon: 'icons/icon-192.png', badge: 'icons/icon-72.png',
      });
    })
  );
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
      for (const c of cs) { if ('focus' in c) return c.focus(); }
      return self.clients.openWindow('./');
    })
  );
});
