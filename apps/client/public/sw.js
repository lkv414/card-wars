// Service Worker for Card Wars v4
// Provides offline shell caching and static asset caching.

const CACHE_VERSION = 'v4.0.0';
const CACHE_NAME = `card-wars-${CACHE_VERSION}`;
const CONTENT_CACHE_NAME = 'card-wars-content-v1';
const THUMBS_CACHE_NAME = 'card-wars-thumbs-v1';
const MAX_CONTENT_CACHE_ENTRIES = 2500;

async function safeCachePut(cache, req, res) {
  try {
    const cc = res.headers.get('cache-control') || '';
    if (cc.includes('no-store')) return;
    await cache.put(req, res);
  } catch {
    // ignore quota errors
  }
}

async function trimContentCache(cache) {
  try {
    const keys = await cache.keys();
    if (keys.length > MAX_CONTENT_CACHE_ENTRIES) {
      const excess = keys.length - MAX_CONTENT_CACHE_ENTRIES;
      await Promise.all(keys.slice(0, excess).map((k) => cache.delete(k)));
    }
  } catch {
    // ignore trim errors
  }
}

const CORE_ASSETS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-192.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
  '/content/other/card-back-6cefc0e.webp',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then(async (cache) => {
        await Promise.allSettled(CORE_ASSETS.map((url) => cache.add(url)));
      })
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.map((key) => {
            if (
              key !== CACHE_NAME &&
              key !== CONTENT_CACHE_NAME &&
              key !== THUMBS_CACHE_NAME
            ) {
              return caches.delete(key);
            }
            return undefined;
          })
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;

  // Only cache GET requests
  if (req.method !== 'GET') {
    return;
  }

  const url = new URL(req.url);

  // Ignore non-http(s) schemes (e.g. chrome-extension:)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return;
  }

  // Bypass WebSockets and server-side RPC/API endpoints
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/ws') ||
    req.headers.get('Upgrade') === 'websocket'
  ) {
    return;
  }

  // 1. Navigation requests (HTML documents) -> Network First with Offline Shell Fallback
  if (req.mode === 'navigate') {
    // In local development, never cache index.html in Service Worker so chunk hashes update immediately
    if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') {
      event.respondWith(fetch(req));
      return;
    }

    event.respondWith(
      fetch(req)
        .then((networkRes) => {
          if (networkRes && networkRes.status === 200) {
            const copy = networkRes.clone();
            caches.open(CACHE_NAME).then((cache) => safeCachePut(cache, req, copy));
          }
          return networkRes;
        })
        .catch(async () => {
          const cached = await caches.match(req);
          if (cached) return cached;
          const shell = await caches.match('/index.html');
          return shell || new Response('Offline', { status: 503 });
        })
    );
    return;
  }

  // 2. Vite hashed assets (/assets/...) -> Cache First (immutable)
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req)
          .then((networkRes) => {
            if (networkRes && networkRes.status === 200) {
              const ct = networkRes.headers.get('content-type') || '';
              if (ct.includes('text/html')) {
                return new Response('Asset not found', { status: 404, statusText: 'Not Found' });
              }
              const copy = networkRes.clone();
              caches.open(CACHE_NAME).then((cache) => safeCachePut(cache, req, copy));
            }
            return networkRes;
          })
          .catch(() => new Response('Offline', { status: 503 }));
      })
    );
    return;
  }

  // 3. Lightweight WebP thumbnails & LQIP previews (/content-thumbs/...) -> Cache First (no low eviction cap)
  if (url.pathname.startsWith('/content-thumbs/')) {
    event.respondWith(
      caches.open(THUMBS_CACHE_NAME).then(async (thumbsCache) => {
        const cached = await thumbsCache.match(req);
        if (cached) return cached;
        return fetch(req)
          .then((networkRes) => {
            if (networkRes && networkRes.status === 200) {
              const ct = networkRes.headers.get('content-type') || '';
              if (ct.includes('text/html')) {
                return new Response('Not found', { status: 404 });
              }
              safeCachePut(thumbsCache, req, networkRes.clone());
            }
            return networkRes;
          })
          .catch(() => new Response('Offline', { status: 503 }));
      })
    );
    return;
  }

  // 3b. Content art scans & portraits (/content/...) -> Cache First in bounded content cache (2500 entries)
  if (url.pathname.startsWith('/content/')) {
    event.respondWith(
      caches.open(CONTENT_CACHE_NAME).then(async (contentCache) => {
        const cached = await contentCache.match(req);
        if (cached) return cached;
        return fetch(req)
          .then((networkRes) => {
            if (networkRes && networkRes.status === 200) {
              const ct = networkRes.headers.get('content-type') || '';
              if (ct.includes('text/html')) {
                return new Response('Not found', { status: 404 });
              }
              safeCachePut(contentCache, req, networkRes.clone()).then(() => trimContentCache(contentCache));
            }
            return networkRes;
          })
          .catch(() => new Response('Offline', { status: 503 }));
      })
    );
    return;
  }

  // 4. Web App Manifest -> Network First so display/orientation updates apply immediately
  if (url.pathname === '/manifest.webmanifest') {
    event.respondWith(
      fetch(req)
        .then((networkRes) => {
          if (networkRes && networkRes.status === 200) {
            const copy = networkRes.clone();
            caches.open(CACHE_NAME).then((cache) => safeCachePut(cache, req, copy));
          }
          return networkRes;
        })
        .catch(() => caches.match(req).then((c) => c || new Response('Offline', { status: 503 })))
    );
    return;
  }

  // 5. Other static assets (icons) -> Stale-While-Revalidate
  event.respondWith(
    caches.match(req).then((cached) => {
      const fetchPromise = fetch(req)
        .then((networkRes) => {
          if (networkRes && networkRes.status === 200) {
            const copy = networkRes.clone();
            caches.open(CACHE_NAME).then((cache) => safeCachePut(cache, req, copy));
          }
          return networkRes;
        })
        .catch(() => cached || new Response('Offline', { status: 503 }));

      return cached || fetchPromise;
    })
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});
