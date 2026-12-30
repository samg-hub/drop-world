/* Drop World service worker: cache-first app shell, offline play.
   Bump CACHE_VERSION whenever the shell (index / wasm / gl modules) changes
   so returning players pick up the new build and old caches are purged. */
'use strict';

var CACHE_VERSION = 'v1';
var SHELL_CACHE = 'drop-world-shell-' + CACHE_VERSION;
var RUNTIME_CACHE = 'drop-world-runtime-' + CACHE_VERSION;

var APP_SHELL = [
  '/',
  '/index.html',
  '/drop_world.wasm',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
  '/icons/favicon-32.png',
  '/gl/access.js',
  '/gl/challenge.js',
  '/gl/combos.js',
  '/gl/common.js',
  '/gl/critters.js',
  '/gl/extras.js',
  '/gl/feedback.js',
  '/gl/hazards.js',
  '/gl/hud.js',
  '/gl/life.js',
  '/gl/meta.js',
  '/gl/obstacles.js',
  '/gl/powerups.js',
  '/gl/props.js',
  '/gl/race.js',
  '/gl/share.js',
  '/gl/terrain.js',
  '/gl/water.js',
  '/gl/weather.js'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then(function (cache) { return cache.addAll(APP_SHELL); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys()
      .then(function (keys) {
        return Promise.all(keys.map(function (key) {
          if (key !== SHELL_CACHE && key !== RUNTIME_CACHE) return caches.delete(key);
          return undefined;
        }));
      })
      .then(function () { return self.clients.claim(); })
  );
});

/* Let the page trigger an immediate update / ask which version is live. */
self.addEventListener('message', function (event) {
  if (!event.data) return;
  if (event.data.type === 'SKIP_WAITING') self.skipWaiting();
  if (event.data.type === 'GET_VERSION' && event.ports && event.ports[0]) {
    event.ports[0].postMessage({ type: 'VERSION', version: CACHE_VERSION });
  }
});

function offlineIndex() {
  return caches.match('/index.html', { ignoreSearch: true });
}

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET') return;

  var url;
  try { url = new URL(request.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return; // never intercept cross-origin

  /* Navigations (including /?daily=1): cache-first shell, network refresh
     in the background, offline fallback to the cached index. */
  if (request.mode === 'navigate') {
    event.respondWith(
      offlineIndex().then(function (cached) {
        var network = fetch(request).then(function (response) {
          if (response && response.ok) {
            var copy = response.clone();
            caches.open(SHELL_CACHE).then(function (cache) {
              cache.put('/index.html', copy);
            });
          }
          return response;
        }).catch(function () { return cached; });
        return cached || network;
      })
    );
    return;
  }

  /* Everything else same-origin: cache-first, fill runtime cache on miss
     (zone photos under /images/ get cached after first view), and fall
     back to the index for documents or a plain 504 when offline. */
  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then(function (cached) {
      if (cached) return cached;
      return fetch(request).then(function (response) {
        if (response && response.ok && response.type === 'basic') {
          var copy = response.clone();
          caches.open(RUNTIME_CACHE).then(function (cache) {
            cache.put(request, copy);
          });
        }
        return response;
      }).catch(function () {
        if (request.destination === 'document') return offlineIndex();
        return new Response('Offline', {
          status: 504,
          statusText: 'Offline',
          headers: { 'Content-Type': 'text/plain' }
        });
      });
    })
  );
});
