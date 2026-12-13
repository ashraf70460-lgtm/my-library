// My Library service worker: lets the app open offline and load fast.
const VERSION = 'ml-v19';
const SHELL = ['./', './index.html', './manifest.webmanifest', './icons/icon-192.png'];
self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).catch(() => {})); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== 'ml-share').map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// Books shared to the app from another app (Android "Share" → My Library): keep them, then open the app to add them.
async function receiveShare(req) {
  try {
    const form = await req.formData();
    const cache = await caches.open('ml-share');
    let n = 0;
    for (const f of form.getAll('books')) {
      if (!f || typeof f === 'string') continue;
      await cache.put(`./shared/${Date.now()}-${n++}`, new Response(f, { headers: { 'x-name': encodeURIComponent(f.name || 'book'), 'content-type': f.type || 'application/octet-stream' } }));
    }
  } catch (err) { /* fall through to the app */ }
  return Response.redirect('./?shared=1', 303);
}
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method === 'POST' && new URL(req.url).pathname.endsWith('/share-target')) { e.respondWith(receiveShare(req)); return; }
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.pathname.startsWith('/api/')) return; // never cache library data
  const sameOrigin = url.origin === self.location.origin;
  const fonts = /fonts\.(googleapis|gstatic)\.com$/.test(url.hostname);
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).then((r) => { const copy = r.clone(); caches.open(VERSION).then((c) => c.put('./index.html', copy)); return r; }).catch(() => caches.match('./index.html')));
    return;
  }
  if ((sameOrigin && url.pathname.startsWith('/assets/')) || fonts || (sameOrigin && (url.pathname.startsWith('/icons/') || url.pathname.startsWith('/pdfjs/') || url.pathname.startsWith('/ocr/')))) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((r) => { if (r.ok || r.type === 'opaque') { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); } return r; })));
  }
});
