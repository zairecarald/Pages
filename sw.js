// Grace service worker: the app opens offline. Pages are network-first (so updates arrive), everything else is cache-first.
const V = 'grace-v4';
const SHELL = ['grace.html', 'habit.html', 'grace-core.js', 'config.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon.svg'];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => Promise.allSettled(SHELL.map(u => c.add(u)))).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== V).map(x => caches.delete(x)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET') return;
  if (u.hostname.endsWith('.supabase.co') || u.hostname.endsWith('.wikipedia.org') || u.hostname === 'api.jikan.moe' || u.hostname === 'www.googleapis.com' || u.hostname === 'openlibrary.org') return;   // account and sync always go to the network
  const same = u.origin === location.origin;
  const page = r.mode === 'navigate' || (same && /\.(html|js|json|webmanifest)$/.test(u.pathname));
  if (page) {
    e.respondWith(fetch(r).then(res => { const c = res.clone(); caches.open(V).then(x => x.put(r, c)); return res; }).catch(() => caches.match(r, { ignoreSearch: true }).then(m => m || caches.match('grace.html'))));
    return;
  }
  e.respondWith(caches.match(r).then(m => m || fetch(r).then(res => { if (res.ok || res.type === 'opaque') { const c = res.clone(); caches.open(V).then(x => x.put(r, c)); } return res; })));
});
