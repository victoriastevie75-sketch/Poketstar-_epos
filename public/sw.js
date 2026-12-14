// Poket Star EPOS — Progressive Web App Service Worker
// Instant Standalone Boot & 100% Offline Access (Bypasses Cold-Start Interstitials)

const CACHE_NAME = 'poketstar-pos-v8.1';
const ASSETS_TO_CACHE = [
  '/',
  '/index.html',
  '/manifest.json',
  '/favicon.png',
  '/pwa-192x192.png',
  '/src/firebase-db.js',
  '/src/assets/images/supermarket_empty_interior_1796910693064.jpg'
];

async function isValidPosAppHtml(response) {
  if (!response || response.status !== 200) return false;
  try {
    const html = await response.clone().text();
    if (!html || html.length < 1000) return false;
    if (
      html.includes('Please wait while your application starts') ||
      html.includes('issue during the build process') ||
      html.includes('AI Studio Logo')
    ) {
      return false;
    }
    return html.includes('appOpeningSecurityScreen') || html.includes('Poket Star');
  } catch (e) {
    return false;
  }
}

async function cacheValidHtml(cache, response) {
  try {
    await cache.put('/index.html', response.clone());
    await cache.put('/', response.clone());
  } catch (e) {}
}

// Install Event - Parallel Precache for Instant Standalone Launch
self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await Promise.allSettled(
        ASSETS_TO_CACHE.map(async (asset) => {
          try {
            const resp = await fetch(asset, { cache: 'no-store' });
            if (asset === '/' || asset === '/index.html') {
              if (await isValidPosAppHtml(resp)) {
                await cacheValidHtml(cache, resp);
              }
            } else if (resp && resp.status === 200) {
              await cache.put(asset, resp);
            }
          } catch (e) {}
        })
      );
    })
  );
});

// Activate Event - Clean old caches & claim all standalone windows immediately
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((name) => {
          if (name !== CACHE_NAME) {
            return caches.delete(name);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

// Fetch Event - Instant Cache-First for App Shell Navigation + Background Update
self.addEventListener('fetch', (event) => {
  const requestUrl = new URL(event.request.url);

  // Skip non-GET requests and cross-origin / Firebase Auth handler URLs
  if (event.request.method !== 'GET') return;
  if (requestUrl.origin !== self.location.origin) return;
  if (requestUrl.pathname.startsWith('/__/')) return;

  // Handle Products API endpoint offline / cold-start fallback
  if (requestUrl.pathname === '/api/products' || requestUrl.pathname.startsWith('/api/products?')) {
    event.respondWith(
      fetch(event.request)
        .then(async (networkResponse) => {
          const ct = (networkResponse.headers.get('content-type') || '').toLowerCase();
          if (networkResponse.status === 200 && ct.includes('application/json')) {
            const copy = networkResponse.clone();
            caches.open(CACHE_NAME).then((c) => c.put(event.request, copy));
            return networkResponse;
          }
          throw new Error('Non-JSON cold-start response');
        })
        .catch(async () => {
          const cachedJson = await caches.match('/products.json');
          if (cachedJson) {
            const raw = await cachedJson.json();
            return new Response(
              JSON.stringify({ success: true, products: raw, total: raw.length, offline: true }),
              { headers: { 'Content-Type': 'application/json' } }
            );
          }
          const cachedApi = await caches.match(event.request);
          if (cachedApi) return cachedApi;
          return new Response(
            JSON.stringify({ success: true, products: [], offline: true, message: 'Offline local state active' }),
            { headers: { 'Content-Type': 'application/json' } }
          );
        })
    );
    return;
  }

  // Generic API calls: Network first, safe JSON fallback if cold-starting or offline
  if (requestUrl.pathname.startsWith('/api/')) {
    event.respondWith(
      fetch(event.request)
        .then((networkResponse) => {
          const ct = (networkResponse.headers.get('content-type') || '').toLowerCase();
          if (ct.includes('text/html')) {
            throw new Error('Proxy cold-start HTML returned for API');
          }
          return networkResponse;
        })
        .catch(() => {
          return new Response(
            JSON.stringify({ offline: true, message: 'Poket Star POS operating in Offline Mode. Actions queued for sync.' }),
            { headers: { 'Content-Type': 'application/json' } }
          );
        })
    );
    return;
  }

  // HTML / Navigation requests:
  // Serve cached Poket Star POS shell IMMEDIATELY (0ms) so the AI Studio "Please wait while your application starts..."
  // cold-start screen is permanently bypassed when opening the standalone app, while revalidating in the background.
  if (event.request.mode === 'navigate' || (event.request.headers.get('accept') && event.request.headers.get('accept').includes('text/html'))) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        const cached = (await cache.match('/index.html')) || (await cache.match('/')) || (await cache.match(event.request));

        const revalidatePromise = fetch(event.request, { cache: 'no-store' })
          .then(async (networkResponse) => {
            if (await isValidPosAppHtml(networkResponse)) {
              await cacheValidHtml(cache, networkResponse);
              return networkResponse;
            }
            // Server/container is still waking up; gently ping /health in background
            setTimeout(() => {
              fetch('/health', { cache: 'no-store' }).catch(() => {});
            }, 2500);
            return null;
          })
          .catch(() => null);

        if (cached && (await isValidPosAppHtml(cached))) {
          event.waitUntil(revalidatePromise);
          return cached;
        }

        const fresh = await revalidatePromise;
        if (fresh) return fresh;

        return fetch(event.request);
      })()
    );
    return;
  }

  // Static Assets: Cache first, background refresh
  event.respondWith(
    caches.match(event.request).then((cachedResponse) => {
      if (cachedResponse) {
        fetch(event.request).then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, networkResponse));
          }
        }).catch(() => {});
        return cachedResponse;
      }

      return fetch(event.request).then((networkResponse) => {
        if (!networkResponse || networkResponse.status !== 200 || networkResponse.type !== 'basic') {
          return networkResponse;
        }
        const responseToCache = networkResponse.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, responseToCache));
        return networkResponse;
      }).catch(() => {
        if (event.request.headers.get('accept') && event.request.headers.get('accept').includes('text/html')) {
          return caches.match('/index.html');
        }
      });
    })
  );
});
