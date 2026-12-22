// MedBase Mobile — Service Worker（ADR-013）
// - 頁面（navigation）：網路優先，離線時用快取的 index.html，讓新部署能立即生效
// - /assets/*（檔名含雜湊）：快取優先，內容不會變
// - /api/*：一律走網路、不快取（含個人資料與密碼）
// 資料的離線快取由 App 自己存在 IndexedDB，不經過這裡
const CACHE = 'medbase-v3';
const SHELL = ['/', '/manifest.json', '/icon-192.png', /* APP_FILES */];
const CAT = [/* CAT_FILES */];

async function cacheCat(download) {
  if (!CAT.length) return false;
  const cache = await caches.open(CACHE);
  await Promise.all(CAT.map(async url => {
    const hit = await cache.match(url, { ignoreVary: true });
    if (hit?.ok && !hit.headers.get('content-type')?.includes('text/html')) return;
    if (!download) throw new Error('not cached');
    const res = await fetch(url);
    if (!res.ok || res.headers.get('content-type')?.includes('text/html')) throw new Error('asset missing');
    await cache.put(url, res);
  }));
  return true;
}
self.addEventListener('message', event => {
  if (!['check-cat','cache-cat'].includes(event.data?.type) || !event.ports[0]) return;
  event.waitUntil(cacheCat(event.data.type === 'cache-cat').catch(() => false)
    .then(ready => event.ports[0].postMessage(ready)));
});

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/downloads/')) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).then(async res => {
        if (res.ok && res.headers.get('content-type')?.includes('text/html')) {
          const cache = await caches.open(CACHE);
          await cache.put('/', res.clone()).catch(() => {});
        }
        return res;
      }).catch(() => caches.match('/', { cacheName: CACHE, ignoreVary: true }))
    );
    return;
  }

  if (url.pathname.startsWith('/assets/') || ['/icon-192.png', '/manifest.json'].includes(url.pathname)) {
    event.respondWith(
      // 預載與頁面請求的 Origin 標頭可能不同，僅同源公開靜態檔共用快取。
      caches.match(req, { cacheName: CACHE, ignoreVary: true }).then(hit => hit || fetch(req).then(async res => {
        // 舊檔名的檔案已不存在時，Vercel 會回 index.html：不能把它當程式檔快取起來
        const type = res.headers.get('content-type') || '';
        if (res.ok && !type.includes('text/html')) {
          const cache = await caches.open(CACHE);
          await cache.put(req, res.clone()).catch(() => {});
        }
        return res;
      }))
    );
  }
});
