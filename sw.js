const CACHE_NAME = 'ssco-learnkata-v12';
const SHELL_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './auth-sync.js',
  './sentences.js',
  './gemini-ai.js',
  './speech.js',
  './vocab-tab.js',
  './anki.js',
  './anki-tab.js',
  './vendor/ts-fsrs-6.0.0.umd.js',
  './scheduler.js',
  './progress-view.js',
  './firebase-sync.js',
  './history-sync.js',
  './manifest.json'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  // Never serve stale cached vocab.json from upstream repo
  if (url.pathname.endsWith('/vocab.json')) return;

  event.respondWith(
    caches.match(event.request).then((cached) => {
      const networkFetch = fetch(event.request)
        .then((resp) => {
          if (resp && resp.status === 200) {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
          return resp;
        })
        .catch(() => cached);
      return cached || networkFetch;
    })
  );
});
