/**
 * PopBubbles.lol Offline-First Service Worker
 * - NetworkFirst (with fast slow-3G fallback) for HTML navigations
 * - CacheFirst for versioned same-origin static app shell assets
 * - Never caches non-GET requests or cross-origin ATproto/PDS responses
 */

const CACHE_VERSION = 'popbubbles-v5';
const MAX_CACHE_ENTRIES = 40;

const APP_SHELL = [
  '/',
  '/index.html',
  '/styles/app.css',
  '/js/app.js',
  '/js/sound.js',
  '/js/ui-fallbacks.js',
  '/js/atproto.js',
  '/manifest.webmanifest',
  '/client-metadata.json',
  '/icons/icon.svg',
  '/icons/icon-192.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_VERSION)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

async function trimCache(cache) {
  const keys = await cache.keys();
  if (keys.length > MAX_CACHE_ENTRIES) {
    await Promise.all(
      keys.slice(0, keys.length - MAX_CACHE_ENTRIES).map((req) => cache.delete(req))
    );
  }
}

async function networkFirstNavigation(request) {
  const cache = await caches.open(CACHE_VERSION);
  const url = new URL(request.url);
  const hasQuery = url.search.length > 0;

  const networkPromise = fetch(request)
    .then((response) => {
      // Cache clean HTML shell responses (skip OAuth callback query URLs)
      if (response && response.ok && response.type === 'basic' && !hasQuery) {
        cache.put('/', response.clone()).catch(() => {});
      }
      return response;
    });

  // On very slow or flaky 3G, fall back to cached app shell after 2.5s
  const cached = (await cache.match('/')) || (await cache.match('/index.html'));
  if (!cached) {
    return networkPromise;
  }

  let timerId;
  const timeoutPromise = new Promise((resolve) => {
    timerId = setTimeout(() => resolve(cached), 2500);
  });

  try {
    const winner = await Promise.race([
      networkPromise.then((res) => {
        clearTimeout(timerId);
        return res;
      }),
      timeoutPromise,
    ]);
    return winner;
  } catch {
    clearTimeout(timerId);
    return cached;
  }
}

async function cacheFirstAsset(request) {
  const cache = await caches.open(CACHE_VERSION);
  const cached = await cache.match(request);
  if (cached) return cached;

  const response = await fetch(request);
  if (response && response.ok && response.type === 'basic') {
    cache.put(request, response.clone()).then(() => trimCache(cache)).catch(() => {});
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // Never intercept non-GET requests (POST to ATproto PDS/PAR/token endpoints)
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Never blindly cache cross-origin or opaque third-party responses
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(request));
    return;
  }

  event.respondWith(cacheFirstAsset(request));
});
