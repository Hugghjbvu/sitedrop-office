const CACHE_NAME = 'sitedrop-app-cache-v1';
const SHARE_CACHE_NAME = 'sitedrop-share-target-v1';
const APP_SHELL = ['./', './index.html', './manifest.json', './icon.svg', './icon-192.png', './icon-512.png'];

function isLocalLanOrBypassHost(url) {
  const host = (url.hostname || '').toLowerCase();
  const port = String(url.port || '');

  // Strictly bypass Fast LAN port 4545
  if (port === '4545') return true;

  // Strictly bypass loopback & private LAN IP ranges
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '[::1]' ||
    host === '0.0.0.0' ||
    /^127\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^10\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  ) {
    return true;
  }

  // Strictly bypass Firebase, Firestore, Supabase, and external APIs
  if (
    /(firebase|firestore|firebaseio|firebaseapp|googleapis|gstatic|supabase)\./i.test(host) ||
    host.endsWith('.supabase.co') ||
    host.endsWith('.supabase.in')
  ) {
    return true;
  }

  return false;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.allSettled(
          APP_SHELL.map((asset) =>
            fetch(asset, { cache: 'no-cache' })
              .then((res) => {
                if (res && res.ok) {
                  return cache.put(asset, res);
                }
                return undefined;
              })
              .catch(() => undefined)
          )
        )
      )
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

  try {
    const formData = await request.formData();

    // Collect ALL shared files from formData.getAll('files')
    let sharedFiles = formData
      .getAll('files')
      .filter((entry) => entry instanceof Blob && entry.size > 0);

    // Fallback in case an app posts shared files under another multipart field name
    if (sharedFiles.length === 0) {
      for (const value of formData.values()) {
        if (value instanceof Blob && value.size > 0) {
          sharedFiles.push(value);
        }
      }
    }

    if (sharedFiles.length > 0) {
      const cache = await caches.open(SHARE_CACHE_NAME);
      const existingKeys = await cache.keys();
      await Promise.all(existingKeys.map((key) => cache.delete(key)));

      const sharedAt = Date.now();
      const metaFiles = [];

      for (let i = 0; i < sharedFiles.length; i++) {
        const file = sharedFiles[i];
        const fileName =
          typeof file.name === 'string' && file.name.trim().length > 0
            ? file.name.trim()
            : `shared_file_${i + 1}`;
        const mimeType = file.type || 'application/octet-stream';
        const fileCacheUrl = new URL(`./__sitedrop_shared_file_${i}`, scopeBase).href;

        // Store original uncompressed bytes for every shared file
        await cache.put(
          fileCacheUrl,
          new Response(file, {
            headers: {
              'Content-Type': mimeType,
            },
          })
        );

        metaFiles.push({
          index: i,
          name: fileName,
          type: mimeType,
          size: file.size,
        });
      }

      const metaCacheUrl = new URL('./__sitedrop_shared_meta', scopeBase).href;
      await cache.put(
        metaCacheUrl,
        new Response(
          JSON.stringify({
            count: metaFiles.length,
            sharedAt,
            files: metaFiles,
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
    // Still redirect cleanly into the app if parsing shared formData fails
  }

  return Response.redirect('/sitedrop-office/?shared=1', 303);
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  // Strictly bypass local LAN requests (127.0.0.1, localhost, 192.168.x.x, 10.x.x.x, 172.16-31.x.x, port 4545)
  // and all external APIs (Firebase, Firestore, Supabase, or any non-same-origin request)
  if (isLocalLanOrBypassHost(url) || url.origin !== self.location.origin) {
    return;
  }

  // Intercept Web Share Target POST requests to /sitedrop-office/share-target
  if (
    request.method === 'POST' &&
    (url.pathname === '/sitedrop-office/share-target' ||
      url.pathname.endsWith('/share-target'))
  ) {
    event.respondWith(handleShareTarget(request));
    return;
  }

  if (request.method !== 'GET') return;

  // Never cache Vite dev server source modules or HMR endpoints (prevents stale module export errors)
  if (
    url.pathname.startsWith('/src/') ||
    url.pathname.startsWith('/@') ||
    url.pathname.startsWith('/node_modules/') ||
    url.pathname.endsWith('.ts') ||
    url.pathname.endsWith('.tsx')
  ) {
    return;
  }

  // Network-First with Cache Fallback for page navigations (index.html / app shell)
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok && (response.type === 'basic' || response.type === 'default')) {
            const reqClone = response.clone();
            const rootClone = response.clone();
            const indexClone = response.clone();
            void caches.open(CACHE_NAME).then((cache) => {
              void cache.put(request, reqClone);
              void cache.put('./', rootClone);
              void cache.put('./index.html', indexClone);
            });
          }
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE_NAME);
          return (
            (await cache.match(request)) ||
            (await cache.match('./')) ||
            (await cache.match('./index.html')) ||
            Response.error()
          );
        })
    );
    return;
  }

  // Network-First with Cache Fallback for all same-origin app assets (JS bundles, CSS, icons, manifest)
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && response.ok && (response.type === 'basic' || response.type === 'default')) {
          const clone = response.clone();
          void caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
        }
        return response;
      })
      .catch(async () => {
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(request);
        if (cached) return cached;
        return Response.error();
      })
  );
});

// Bring the SiteDrop desktop window straight to the front when clicking a Windows OS notification
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl =
    (event.notification.data && event.notification.data.url) ||
    (self.registration ? self.registration.scope : './');

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clientList) => {
        for (const client of clientList) {
          if ('focus' in client) {
            return client.focus();
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(targetUrl);
        }
        return undefined;
      })
  );
});
