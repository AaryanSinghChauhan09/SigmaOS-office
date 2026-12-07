// SigmaOS Office service worker: keep the local app shell available offline.
const CACHE_PREFIX = 'sigma-office-';
const CACHE_NAME = 'sigma-office-v3.42.0';
const OFFLINE_DOCUMENT = './index.html';

const ASSETS_TO_CACHE = [
  './',
  './index.html',
  './manifest.json',
  './css/office.css',
  './icons/icon-192.svg',
  './icons/icon-512.svg',
  './js/storage_engine.js',
  './js/csv_utils.js',
  './js/xlsx_adapter.js',
  './js/ods_adapter.js',
  './js/pptx_adapter.js',
  './js/odp_adapter.js',
  './js/odt_adapter.js',
  './js/docx_adapter.js',
  './js/writer_web.js',
  './js/calc_web.js',
  './js/impress_web.js',
  './js/draw_web.js',
  './js/math_web.js',
  './js/base_web.js',
  './js/crm_web.js',
  './js/calendar_web.js',
  './js/tasks_web.js',
  './js/app.js'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(ASSETS_TO_CACHE))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(
      keys.filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
        .map(key => caches.delete(key))
    )).then(() => self.clients.claim())
  );
});

function isCacheableResponse(response) {
  return response && response.status === 200 && response.type === 'basic' &&
    !/\bno-store\b/i.test(response.headers.get('Cache-Control') || '');
}

async function updateCachedAsset(request, cache) {
  const response = await fetch(request);
  if (isCacheableResponse(response)) await cache.put(request, response.clone());
  return response;
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const requestUrl = new URL(request.url);
  const scopeUrl = new URL(self.registration.scope);
  if (requestUrl.origin !== scopeUrl.origin || !requestUrl.pathname.startsWith(scopeUrl.pathname)) return;

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (isCacheableResponse(response)) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(OFFLINE_DOCUMENT, response.clone());
        }
        return response;
      } catch (_) {
        const cache = await caches.open(CACHE_NAME);
        return await cache.match(request) || await cache.match(OFFLINE_DOCUMENT) || Response.error();
      }
    })());
    return;
  }

  const cachePromise = caches.open(CACHE_NAME);
  const refresh = cachePromise.then(cache => updateCachedAsset(request, cache));
  event.waitUntil(refresh.catch(() => undefined));
  event.respondWith((async () => {
    const cache = await cachePromise;
    const cached = await cache.match(request);
    if (cached) return cached;
    try { return await refresh; } catch (_) { return Response.error(); }
  })());
});

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});
