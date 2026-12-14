/* Servidor_Radio service worker: shell offline da página pública.
   Nunca faz cache do stream de áudio nem da API/WebSocket. */
const CACHE = 'servidor-radio-shell-v1';
const SHELL = ['/', '/index.html', '/icon.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  // API, WebSocket e streams: sempre rede, nunca cache.
  if (
    event.request.method !== 'GET' ||
    url.pathname.startsWith('/api/') ||
    url.pathname === '/ws' ||
    event.request.destination === 'audio'
  ) {
    return;
  }
  if (event.request.mode === 'navigate') {
    // Página da rádio/painel: rede primeiro, shell em cache se offline.
    event.respondWith(
      fetch(event.request).catch(() => caches.match('/index.html')),
    );
    return;
  }
  // Assets estáticos (JS/CSS/ícones): cache primeiro, atualiza em fundo.
  event.respondWith(
    caches.match(event.request).then((cached) => {
      const network = fetch(event.request)
        .then((response) => {
          if (response.ok && url.origin === self.location.origin) {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put(event.request, copy));
          }
          return response;
        })
        .catch(() => cached);
      return cached ?? network;
    }),
  );
});
