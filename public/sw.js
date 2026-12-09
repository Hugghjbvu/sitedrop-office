const CACHE_NAME = 'sitedrop-shell-v2';
const SHARE_CACHE_NAME = 'sitedrop-share-target-v1';
const APP_SHELL = ['./', './index.html', './manifest.json', './icon.svg', './icon-192.png', './icon-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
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
            .filter((key) => key !== CACHE_NAME && key !== SHARE_CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

async function handleShareTarget(request) {
  const scopeBase = self.registration ? self.registration.scope : self.location.href;
  const redirectUrl = new URL('./?shared=1', scopeBase).href;

  try {
    const formData = await request.formData();

    let sharedFiles = formData
      .getAll('files')
      .filter((entry) => entry instanceof Blob && entry.size > 0);

    // Fallback in case Android/app posts the file under a different multipart field name
    if (sharedFiles.length === 0) {
      for (const value of formData.values()) {
        if (value instanceof Blob && value.size > 0) {
          sharedFiles.push(value);
        }
      }
    }

    if (sharedFiles.length > 0) {
      const file = sharedFiles[0];
      const fileName =
        typeof file.name === 'string' && file.name.trim().length > 0
          ? file.name.trim()
          : 'shared_file';
      const mimeType = file.type || 'application/octet-stream';

      const fileCacheUrl = new URL('./__sitedrop_shared_file', scopeBase).href;
      const metaCacheUrl = new URL('./__sitedrop_shared_meta', scopeBase).href;

      const cache = await caches.open(SHARE_CACHE_NAME);
      const existingKeys = await cache.keys();
      await Promise.all(existingKeys.map((key) => cache.delete(key)));

      // Store original uncompressed bytes
      await cache.put(
        fileCacheUrl,
        new Response(file, {
          headers: {
            'Content-Type': mimeType,
          },
        })
      );

      // Store UTF-8 filename and MIME metadata separately so special characters are preserved
      await cache.put(
        metaCacheUrl,
        new Response(
          JSON.stringify({
            name: fileName,
            type: mimeType,
            size: file.size,
            sharedAt: Date.now(),
          }),
          {
            headers: {
              'Content-Type': 'application/json',
            },
          }
        )
      );
    }
  } catch {
    // Still redirect into the app cleanly if parsing shared data fails
  }

  return Response.redirect(redirectUrl, 303);
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Let Firestore / Firebase / external API calls go directly to the network
  if (url.origin !== self.location.origin) return;

  // Intercept Web Share Target POST requests (works on root and GitHub Pages subpaths)
  if (
    request.method === 'POST' &&
    (url.pathname.endsWith('/share-target') || url.pathname.endsWith('share-target'))
  ) {
    event.respondWith(handleShareTarget(request));
    return;
  }

  if (request.method !== 'GET') return;

  // Network-first for navigations so deployments update immediately, cache fallback when offline
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.status === 200) {
            const clone = response.clone();
            void caches.open(CACHE_NAME).then((cache) => cache.put('./', clone));
          }
          return response;
        })
        .catch(() => caches.match('./').then((res) => res || caches.match('./index.html')))
    );
    return;
  }

  // Stale-while-revalidate for same-origin static assets
  event.respondWith(
    caches.match(request).then((cached) => {
      const networkFetch = fetch(request)
        .then((response) => {
          if (response && response.status === 200) {
            const clone = response.clone();
            void caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return response;
        })
        .catch(() => cached);
      return cached || networkFetch;
    })
  );
});
