/* Service Worker — Quản lý vườn cây (v46 Offline-First PWA + Supabase Cloud) */
const CACHE_NAME = 'vuoncay-pwa-v46';
const CORE_LOCAL = [
  './',
  './index.html',
  './manifest.json'
];
const CDN_LIBS = [
  'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js',
  'https://cdn.jsdelivr.net/npm/chart.js@4.4.3/dist/chart.umd.min.js',
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.1/dist/umd/supabase.min.js'
];

async function cacheOneUrl(cache, url, isLocal) {
  try {
    const req = isLocal
      ? new Request(url, { cache: 'reload' })
      : new Request(url, { mode: 'cors', cache: 'default' });
    const res = await fetch(req);
    if (res && (res.ok || res.type === 'opaque')) {
      await cache.put(url, res.clone());
      return true;
    }
  } catch (err) {
    // Fallback to no-cors for third-party CDN scripts if CORS preflight fails
    if (!isLocal) {
      try {
        const resNoCors = await fetch(new Request(url, { mode: 'no-cors' }));
        if (resNoCors && (resNoCors.ok || resNoCors.type === 'opaque')) {
          await cache.put(url, resNoCors.clone());
          return true;
        }
      } catch (_) {}
    }
  }
  return false;
}

async function precacheAll() {
  const cache = await caches.open(CACHE_NAME);
  let okCount = 0;
  for (const u of CORE_LOCAL) {
    if (await cacheOneUrl(cache, u, true)) okCount++;
  }
  for (const u of CDN_LIBS) {
    if (await cacheOneUrl(cache, u, false)) okCount++;
  }
  return { okCount, total: CORE_LOCAL.length + CDN_LIBS.length };
}

self.addEventListener('install', event => {
  event.waitUntil(
    precacheAll().then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(k => k.startsWith('vuoncay-') && k !== CACHE_NAME).map(k => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', event => {
  const data = event.data || {};
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }
  if (data.type === 'REFRESH_CACHE') {
    event.waitUntil(
      precacheAll().then(result => {
        if (event.ports && event.ports[0]) {
          event.ports[0].postMessage({ type: 'CACHE_REFRESHED', ...result, cacheName: CACHE_NAME });
        }
      })
    );
  }
});

function fetchWithTimeout(request, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    fetch(request).then(
      res => { clearTimeout(timer); resolve(res); },
      err => { clearTimeout(timer); reject(err); }
    );
  });
}

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = req.url;
  // Never intercept live Google Maps satellite/embed traffic
  if (url.includes('maps.google.com') || url.includes('google.com/maps') || url.includes('.supabase.co')) return;

  // 1. Versioned CDN libraries (SheetJS & Chart.js) -> Cache-First (instant offline)
  if (CDN_LIBS.includes(url)) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async cache => {
        const cached = await cache.match(url);
        if (cached) return cached;
        try {
          const res = await fetch(new Request(url, { mode: 'cors' }));
          if (res && (res.ok || res.type === 'opaque')) {
            cache.put(url, res.clone());
            return res;
          }
        } catch (_) {
          try {
            const resNoCors = await fetch(new Request(url, { mode: 'no-cors' }));
            if (resNoCors) {
              cache.put(url, resNoCors.clone());
              return resNoCors;
            }
          } catch (__) {}
        }
        return new Response('', { status: 503, statusText: 'Offline' });
      })
    );
    return;
  }

  // 2. HTML Navigation (opening the app online, offline, or in weak-signal field areas)
  //    Network-First with 2.5s timeout -> instant cache fallback (never hangs on 1-bar 4G!)
  const reqUrlObj = new URL(url);
  const isSameOrigin = reqUrlObj.origin === self.location.origin;
  if (req.mode === 'navigate' || (isSameOrigin && (reqUrlObj.pathname.endsWith('/') || reqUrlObj.pathname.endsWith('/index.html')))) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async cache => {
        try {
          const netRes = await fetchWithTimeout(req, 2500);
          if (netRes && netRes.ok) {
            cache.put('./index.html', netRes.clone());
            cache.put('./', netRes.clone());
            return netRes;
          }
        } catch (_) {
          // Offline or slow signal -> serve cached app immediately
        }
        const cached = (await cache.match('./index.html')) || (await cache.match('./')) || (await cache.match(req));
        if (cached) return cached;
        return fetch(req);
      })
    );
    return;
  }

  // 3. Other same-origin GET assets -> Cache-First with network fallback
  if (isSameOrigin) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async cache => {
        const cached = await cache.match(req);
        if (cached) return cached;
        try {
          const netRes = await fetch(req);
          if (netRes && netRes.ok) cache.put(req, netRes.clone());
          return netRes;
        } catch (_) {
          return new Response('', { status: 503 });
        }
      })
    );
  }
});
