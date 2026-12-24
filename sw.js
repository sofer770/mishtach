/* עלה סטודיו: עובד גם בלי השרת המקומי, מהעותק השמור */
const V = 'mishtach-v108';
const VEND = 'mishtach-vendor-1';
const FONTS = 'mishtach-fonts';
const CORE = ['./', './index.html', './ai-worker.js', './canvas.webmanifest', './icons/icon-192.png', './icons/icon-512.png', './icons/maskable-512.png', './icons/logo-mark.png', './icons/favicon-64.png', './icons/apple-touch-icon.png', './icons/tabler.json', './config.js', './track.js'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(V).then((c) => c.addAll(CORE.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((ks) => Promise.all(ks.filter((k) => k !== V && k !== FONTS && k !== VEND).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

/* בידוד בין-מקורות: מאפשר לכלי ה-AI לרוץ על כמה ליבות במקביל (מהיר יותר) */
function iso(r) {
  if (!r || r.type === 'opaque' || r.status === 0) return r;
  const h = new Headers(r.headers); h.set('Cross-Origin-Opener-Policy', 'same-origin'); h.set('Cross-Origin-Embedder-Policy', 'credentialless'); h.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
}
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url);
  if (u.origin === location.origin && req.mode === 'navigate' && /\.html$/.test(u.pathname) && !/\/index\.html$/.test(u.pathname)) return; // דפים נפרדים באתר (כמו דף איסוף הצילומים): ישר מהשרת, לא האפליקציה
  if (u.origin === location.origin && /\/(login|admin|reset|to-shadar)\.html$|\.gs$/.test(u.pathname)) return; // דפי הכניסה והמנהל: ישר מהשרת, בלי בידוד
  if (u.origin === location.origin && /\.webmanifest$/.test(u.pathname)) { e.respondWith(fetch(req, { cache: 'no-cache' }).catch(() => caches.match(req, { ignoreSearch: true }))); return; }
  if (u.origin === location.origin && /\/config\.js$/.test(u.pathname)) { e.respondWith(fetch(req).then(async (r) => { if (r.ok) { const c = await caches.open(V); await c.put('./config.js', r.clone()); } return r; }).catch(() => caches.match('./config.js'))); return; }
  if (u.origin === location.origin && u.searchParams.has('v-check')) return; // בדיקת גרסה: ישר מהשרת
  if (u.origin === location.origin && (u.pathname.includes('/vendor/') || /\/photos\/[^/]+\.(jpe?g|webp)$/.test(u.pathname))) { // רכיבים וצילומים שלא משתנים: נשמרים פעם אחת
    e.respondWith((async () => { const c = await caches.open(VEND); const hit = await c.match(req, { ignoreSearch: true }); if (hit) return iso(hit); const r = await fetch(req); if (r.ok) await c.put(req, r.clone()); return iso(r); })());
    return;
  }
  if (u.origin === location.origin) {
    const key = req.mode === 'navigate' ? './index.html' : req;
    /* הדף והקוד נבדקים תמיד מול השרת (no-cache: בדיקה קלה, 304 כשאין שינוי), כדי שעותק ישן ממטמון הדפדפן לא ידרוס גרסה חדשה */
    const fresh = req.mode === 'navigate' ? new Request('./index.html', { cache: 'no-cache' }) : /\.(html|js|json|webmanifest)$/.test(u.pathname) ? new Request(req, { cache: 'no-cache' }) : req;
    const net = fetch(fresh).then(async (r) => {
      if (r.ok) { const c = await caches.open(V); await c.put(key, r.clone()); }
      return r;
    }).catch(() => null);
    e.waitUntil(net);
    e.respondWith((async () => {
      const hit = await caches.match(key, { ignoreSearch: true });
      if (hit) return iso(hit);
      const r = await net;
      return r ? iso(r.clone()) : new Response('עלה סטודיו לא זמין כרגע', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    })());
  } else if (/^fonts\.(googleapis|gstatic)\.com$/.test(u.hostname)) {
    e.respondWith((async () => {
      const c = await caches.open(FONTS);
      const hit = await c.match(req);
      if (hit) return hit;
      try { const r = await fetch(req); if (r.ok || r.type === 'opaque') await c.put(req, r.clone()); return r; }
      catch (x) { return new Response('', { status: 504 }); }
    })());
  }
});
