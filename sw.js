/* ═══════════════════════════════════════════════════════════
   WORLD MONITOR — service worker (installable web app / offline shell)
   - App shell precached at install (HTML, CSS, local JS + data snapshots, icons).
   - Same-origin requests are NETWORK-FIRST: every refresh gets the latest
     committed snapshot when online, and falls back to the cache when offline.
   - Static third-party libraries/fonts are CACHE-FIRST in a bounded runtime cache.
   - Live feeds, map tiles, camera images and HLS video are never intercepted
     (they need the network anyway; offline the app degrades to its snapshots).
   Bump SHELL_VERSION whenever the precache list changes.
   ═══════════════════════════════════════════════════════════ */
const SHELL_VERSION = 'wm-shell-v1';
const RUNTIME_CACHE = 'wm-runtime-v1';
const MAX_RUNTIME_ENTRIES = 120;

const SHELL = [
  './',
  'index.html',
  'styles.css',
  'manifest.webmanifest',
  'favicon.ico',
  'favicon.svg',
  'favicon-16.png',
  'favicon-32.png',
  'favicon-48.png',
  'apple-touch-icon.png',
  'icon-192.png',
  'icon-512.png',
  'icon-maskable-512.png',
  'vendor/hls.min.js',
  'live-prophesy.js',
  'prophecy-authors.js',
  'fiatleak.js',
  'amber.js',
  'quakes.js',
  'iss.js',
  'penny.js',
  'worldpop.js',
  'floods.js',
  'weather.js',
  'outbreaks.js',
  'social.js',
  'news.js',
  'gazetteer.js',
  'flights.js',
  'cams.js',
  'edgar.js',
  'german-words.js',
  'gematria.js',
  'app.js',
  'pwa.js',
];

const CDN_HOSTS = new Set([
  'fonts.googleapis.com',
  'fonts.gstatic.com',
  'unpkg.com',
]);

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_VERSION);
    // One failed URL must not abort the whole install.
    await Promise.all(SHELL.map((url) =>
      cache.add(new Request(url, { cache: 'reload' })).catch(() => {})
    ));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((k) => k !== SHELL_VERSION && k !== RUNTIME_CACHE)
        .map((k) => caches.delete(k))
    );
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return;

  if (req.mode === 'navigate') {
    event.respondWith(navigateFirst(req));
    return;
  }
  if (url.origin === self.location.origin) {
    event.respondWith(networkFirst(req));
    return;
  }
  if (CDN_HOSTS.has(url.hostname)) {
    event.respondWith(cacheFirst(req));
  }
});

async function navigateFirst(req) {
  const cache = await caches.open(SHELL_VERSION);
  try {
    const res = await fetch(req);
    if (res && res.ok) cache.put('index.html', res.clone()).catch(() => {});
    return res;
  } catch (e) {
    const hit = (await cache.match(req, { ignoreSearch: true })) ||
                (await cache.match('index.html'));
    if (hit) return hit;
    return new Response(
      '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>World Monitor — offline</title><body style="background:#03060d;color:#eaf2ff;font:14px system-ui;padding:24px">World Monitor is offline and its shell has not been cached yet. Reconnect and reload once.</body>',
      { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
    );
  }
}

async function networkFirst(req) {
  if (req.headers.has('range')) return fetch(req); // partial media: bypass cache
  const cache = await caches.open(SHELL_VERSION);
  try {
    const res = await fetch(req);
    if (res && res.ok) cache.put(req, res.clone()).catch(() => {});
    return res;
  } catch (e) {
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    return new Response('', { status: 503, statusText: 'Offline' });
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(RUNTIME_CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  try {
    const res = await fetch(req);
    if (res && (res.ok || res.type === 'opaque') && res.status !== 206) {
      cache.put(req, res.clone()).then(trimRuntime).catch(() => {});
    }
    return res;
  } catch (e) {
    return new Response('', { status: 504, statusText: 'Offline' });
  }
}

async function trimRuntime() {
  const cache = await caches.open(RUNTIME_CACHE);
  const keys = await cache.keys();
  if (keys.length <= MAX_RUNTIME_ENTRIES) return;
  const drop = keys.slice(0, keys.length - MAX_RUNTIME_ENTRIES);
  await Promise.all(drop.map((k) => cache.delete(k)));
}
