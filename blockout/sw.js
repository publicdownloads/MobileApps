/* Offline cache for the installed app.
 *
 * Cache-first: everything here is static and versioned by CACHE, so a plain
 * cache hit is always correct and the game opens instantly with no network.
 * Bump CACHE when shipping changes, which drops the old one on activate. */
'use strict';

const CACHE = 'blockout-v1';

const SHELL = [
  './',
  './index.html',
  './css/style.css',
  './js/rng.js',
  './js/shapes.js',
  './js/rules.js',
  './js/generator.js',
  './js/game.js',
  './js/audio.js',
  './js/render.js',
  './js/main.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      // One miss must not fail the whole install, so add them individually.
      .then(cache => Promise.all(SHELL.map(url =>
        cache.add(url).catch(() => console.warn('sw: could not cache', url)))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  event.respondWith(
    caches.match(event.request).then(hit => hit || fetch(event.request).then(res => {
      // keep anything else the page asks for, so a second visit is complete
      if (res && res.ok && res.type === 'basic') {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(event.request, copy));
      }
      return res;
    }).catch(() => caches.match('./index.html')))
  );
});
