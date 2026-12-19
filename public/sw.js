/* GV Agenda — service worker: shell installable, recursos frescos.
   - API GET: stale-while-revalidate para continuidad offline.
   - API mutating: siempre red e invalida las lecturas cacheadas.
   - JS/CSS/HTML: network-first con fallback a cache (offline-ish).
   - Fuentes/imágenes: cache-first (inmutables en la práctica). */
const CACHE = 'gvag-v19';
const API_CACHE = 'gvag-api-v1';
const API_CACHE_EXCLUDE = ['/api/health', '/api/metrics', '/api/wa/', '/api/attachments'];
const SHELL = [
  '/',
  '/index.html',
  '/assets/gv-interactions.css',
  '/css/tokens.css',
  '/css/base.css',
  '/css/components.css',
  '/js/main.js',
  '/js/store.js',
  '/js/ui.js',
  '/js/forms.js',
  '/js/local-api.mjs',
  '/js/core/validate.mjs',
  '/js/core/calc.mjs',
  '/js/core/recurrence.mjs',
  '/js/core/occurrences.mjs',
  '/js/core/search.mjs',
  '/js/core/natural-event.mjs',
  '/js/core/device.mjs',
  '/js/core/vcard.mjs',
  '/js/core/shared-contact-store.mjs',
  '/js/core/local-attachments.mjs',
  '/js/views/attachments-ui.js',
  '/js/views/contacts.js',
  '/assets/brand/gv/gv-icon-official.png',
  '/assets/brand/gv/favicon.svg',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys.filter((k) => k !== CACHE && k !== API_CACHE).map((k) => caches.delete(k)),
    ))
      .then(() => self.clients.claim()),
  );
});

function isApiRequest(url) {
  return url.pathname.startsWith('/api/');
}

function isExcludedApi(url) {
  return API_CACHE_EXCLUDE.some((prefix) => url.pathname === prefix || url.pathname.startsWith(`${prefix}/`));
}

async function refreshApi(request, cache) {
  const response = await fetch(request, { cache: 'no-store' });
  if (response.ok) await cache.put(request, response.clone());
  return response;
}

async function staleWhileRevalidateApi(event) {
  const cache = await caches.open(API_CACHE);
  const cached = await cache.match(event.request);
  if (cached) {
    // La respuesta cacheada mantiene la UI operable; la red actualiza en segundo plano.
    event.waitUntil(refreshApi(event.request, cache).catch(() => undefined));
    return cached;
  }
  try {
    return await refreshApi(event.request, cache);
  } catch {
    return new Response(JSON.stringify({ ok: false, error: 'offline', stale: true }), {
      status: 503,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method === 'POST' && url.pathname === '/share-contact') {
    e.respondWith(handleContactShare(e.request));
    return;
  }
  if (isApiRequest(url)) {
    if (e.request.method === 'GET' && !isExcludedApi(url)) {
      e.respondWith(staleWhileRevalidateApi(e));
      return;
    }
    // Nunca cachear mutaciones ni endpoints excluidos. Una mutación exitosa
    // invalida todas las lecturas API para evitar mostrar datos obsoletos.
    e.respondWith(fetch(e.request).then((response) => {
      if (e.request.method !== 'GET' && response.ok) {
        e.waitUntil(caches.delete(API_CACHE));
      }
      return response;
    }));
    return;
  }
  const cacheable = /\.(woff2?|png|jpe?g|svg|webp|ico)$/.test(url.pathname);
  if (cacheable) {
    e.respondWith(
      caches.match(e.request).then((hit) => hit || fetch(e.request).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })),
    );
    return;
  }
  // Network-first para html/js/css/manifest
  e.respondWith(
    fetch(e.request).then((res) => {
      // Skip caching for chrome-extension protocols and other unsupported schemes
      const url = e.request.url;
      if (e.request.method === 'GET' && res.ok && !url.startsWith('chrome-extension://') && !url.startsWith('extension://')) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
      }
      return res;
    }).catch(() => caches.match(e.request).then((hit) => hit || caches.match('/index.html'))),
  );
});

async function handleContactShare(request) {
  const form = await request.formData();
  const files = form.getAll('contactFiles')
    .filter((file) => file && typeof file.name === 'string' && file.size > 0)
    .filter((file) => /\.vcf$/i.test(file.name) || /vcard/i.test(file.type || ''))
    .map((file) => ({ name: file.name, type: file.type || 'text/vcard', blob: file }));
  const text = String(form.get('text') || '');
  const title = String(form.get('title') || '');
  const sharedUrl = String(form.get('url') || '');
  const destination = new URL('/#/contactos', self.location.origin);
  if (!files.length && !text.trim()) {
    destination.searchParams.set('share-error', 'unsupported');
    return Response.redirect(destination, 303);
  }
  try {
    await storeSharedContact({ files, text, title, url: sharedUrl });
    destination.searchParams.set('shared-contact', '1');
  } catch (error) {
    console.error('[gv-agenda share-target] No se pudo guardar el contacto compartido:', error);
    destination.searchParams.set('share-error', 'storage');
  }
  return Response.redirect(destination, 303);
}

function storeSharedContact(payload) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('gv-agenda-share-target', 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('shared')) {
        request.result.createObjectStore('shared', { keyPath: 'key' });
      }
    };
    request.onerror = () => reject(request.error || new Error('No se pudo abrir IndexedDB.'));
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('shared', 'readwrite');
      tx.objectStore('shared').put({ key: 'pending', receivedAt: Date.now(), ...payload });
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error || new Error('No se pudo guardar el contacto.')); };
      tx.onabort = () => { db.close(); reject(tx.error || new Error('Se canceló el guardado del contacto.')); };
    };
  });
}

// ── Web Push (RF-56): recordatorios con la app cerrada ──────────────────────
self.addEventListener('push', (e) => {
  let data = {};
  try { data = e.data.json(); } catch { data = { body: e.data?.text() || '' }; }
  e.waitUntil(self.registration.showNotification(data.title || 'GV Agenda', {
    body: data.body || '',
    icon: '/assets/brand/gv/favicon.svg',
    badge: '/assets/brand/gv/favicon.svg',
    data: { url: data.url || '/#/recordatorios' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const url = e.notification.data?.url || '/';
    for (const c of all) {
      if (c.url.includes(self.location.origin)) { await c.focus(); c.navigate(url).catch(() => {}); return; }
    }
    await self.clients.openWindow(url);
  })());
});
