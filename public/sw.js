// My Library service worker: lets the app open offline and load fast.
const VERSION = 'ml-v27';
// Two lasting caches: the page itself, and the app's files (each file name changes when its content changes).
const SHELL = 'ml-shell';
const ASSETS = 'ml-assets';
const KEEP = [SHELL, ASSETS, 'ml-share'];
self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(['./index.html', './manifest.webmanifest', './icons/icon-192.png'])).catch(() => {}));
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (!KEEP.includes(k)) await caches.delete(k); // older ml-vNN caches
    // keep the files cache from growing forever: drop the oldest entries beyond 400
    const c = await caches.open(ASSETS); const keys = await c.keys();
    for (const k of keys.slice(0, Math.max(0, keys.length - 400))) await c.delete(k);
    await self.clients.claim();
  })());
});
async function tellPages(msg) { for (const c of await self.clients.matchAll({ type: 'window' })) c.postMessage(msg); }

// The page's own code and styles, saved before a new version takes over: the next opening then has everything on the
// device. (Before, only the page was saved, and the first opening after an update waited for the code to download.)
async function saveMainFiles(text) {
  const files = [...text.matchAll(/(?:src|href)="(?:\.\/|\/)?(assets\/[^"]+\.(?:js|css))"/g)].map((x) => new URL('/' + x[1], self.location.origin).href);
  if (!files.length) throw new Error('not the app page');
  const cache = await caches.open(ASSETS);
  await Promise.all([...new Set(files)].map(async (f) => {
    if (await cache.match(f, { ignoreVary: true })) return;
    const r = await fetch(f, { credentials: 'same-origin' });
    if (!r.ok || !/javascript|css/.test(r.headers.get('content-type') || '')) throw new Error('could not save ' + f);
    await cache.put(f, r);
  }));
}

// Opening the app: show the saved copy straight away (no waiting for the internet), then fetch the newest
// version in the background; if it changed, the page is told so it can offer "Reload".
async function openApp(e) {
  const cache = await caches.open(SHELL);
  const saved = await cache.match('./index.html');
  const savedText = saved ? saved.clone().text() : Promise.resolve(null); // read now: the saved copy itself goes to the page
  const fresh = fetch(e.request.url, { cache: 'no-store', credentials: 'same-origin' }).then(async (r) => {
    if (r.ok && r.type === 'basic') {
      const text = await r.clone().text();
      const old = await savedText;
      if (old !== null && old !== text) await saveMainFiles(text); // if this fails, the version on the device stays in use
      await cache.put('./index.html', r.clone());
      if (old !== null && old !== text) await tellPages({ type: 'ml-update' });
    }
    return r;
  });
  if (saved) { e.waitUntil(fresh.catch(() => {})); return saved; }
  return fresh.catch(() => new Response('<h1 style="font-family:sans-serif">Offline</h1><p>Open the app once while online.</p>', { headers: { 'content-type': 'text/html; charset=utf-8' } }));
}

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
    // pages that carry a one-off request (a shared book) still go to the network first
    if (url.search.includes('shared=')) { e.respondWith(fetch(req).catch(() => caches.match('./index.html'))); return; }
    e.respondWith(openApp(e));
    return;
  }
  if ((sameOrigin && url.pathname.startsWith('/assets/')) || fonts || (sameOrigin && (url.pathname.startsWith('/icons/') || url.pathname.startsWith('/pdfjs/') || url.pathname.startsWith('/ocr/')))) {
    e.respondWith(caches.match(req, { ignoreVary: true }).then((hit) => hit || fetch(req).then((r) => { if (r.ok || r.type === 'opaque') { const copy = r.clone(); caches.open(ASSETS).then((c) => c.put(req, copy)); } return r; })));
  }
});
