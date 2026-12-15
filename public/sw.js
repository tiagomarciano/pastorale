/* Service worker da Pastoral da Saúde: o app abre sem internet.
 * - Página, arquivos do app e bibliotecas (public/vendor: estilos, Leaflet, ícones): guardados no aparelho (atualizados quando há rede).
 * - Fonte (Google Fonts): guardada na primeira vez.
 * - /api: sempre pela rede (os dados offline ficam no IndexedDB, controlados pelo app).
 * - Imagens do mapa: não são guardadas (a política do OpenStreetMap proíbe baixar para uso offline). */
const VERSION = 'ps-v2';
const SHELL = ['./', 'index.html', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png',
  'vendor/app.css', 'vendor/leaflet/leaflet.css', 'vendor/leaflet/leaflet.js', 'vendor/lucide.min.js'];
const LIBS = ['https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap'];
const LIB_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(VERSION);
    await c.addAll(SHELL);
    await Promise.all(LIBS.map(async url => {
      // com CORS quando o servidor permite (o Leaflet é carregado com crossorigin e não aceita cópia "opaca")
      try { const r = await fetch(url, { mode: 'cors' }); if (r.ok) return c.put(url, r); } catch (err) { /* tenta sem CORS */ }
      try { await c.put(url, await fetch(url, { mode: 'no-cors' })); } catch (err) { /* sem rede agora: guarda no primeiro uso */ }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== VERSION) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const same = url.origin === self.location.origin;
  if (same && url.pathname.startsWith('/api/')) return;

  // Página: rede primeiro (versão nova do sistema); sem rede, a cópia guardada
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      try {
        const r = await fetch(req);
        if (r.ok) (await caches.open(VERSION)).put('index.html', r.clone());
        return r;
      } catch (err) { return (await caches.match('index.html')) || Response.error(); }
    })());
    return;
  }
  // Arquivos do app: responde com a cópia e atualiza em segundo plano
  if (same) {
    e.respondWith((async () => {
      const c = await caches.open(VERSION);
      const hit = await c.match(req);
      const net = fetch(req).then(r => { if (r.ok) c.put(req, r.clone()); return r; }).catch(() => null);
      return hit || (await net) || Response.error();
    })());
    return;
  }
  // Bibliotecas externas: cópia guardada primeiro
  if (LIB_HOSTS.includes(url.hostname)) {
    e.respondWith((async () => {
      const c = await caches.open(VERSION);
      const hit = await c.match(req, { ignoreVary: true }) || await c.match(req.url, { ignoreVary: true });
      if (hit) return hit;
      const r = await fetch(req);
      if (r.ok || r.type === 'opaque') c.put(req, r.clone());
      return r;
    })());
  }
});
