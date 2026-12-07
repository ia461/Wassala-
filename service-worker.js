// Service Worker ديال وصالة — v3 (نسخة النساء + 3 لغات)
// - الصفحة (index.html): network-first → ديما تجيب آخر نسخة، والكاش غير إذا ماكانش النت
// - الأيقونات والـ manifest: cache-first
// - Firebase / الخرائط / Nominatim / OSRM / Chargily: ما نتدخلوش (داتا حية)
// كل مرة تبدل index.html وترفعو، بدّل CACHE_NAME (v3, v4...) باش يتمسح الكاش القديم.

const CACHE_NAME = 'wassala-shell-v4';
const APP_SHELL = [
  './',
  './index.html',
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
