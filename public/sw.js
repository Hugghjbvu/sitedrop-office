const CACHE_NAME = 'sitedrop-app-cache-v1';
const APP_CACHE_PREFIX = 'sitedrop-app-cache-';
const SHARE_CACHE_NAME = 'sitedrop-share-target-v1';
const SHARE_WRITE_CONCURRENCY = 4;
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

function generateShareBatchId() {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function'
      ? Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) =>
          b.toString(16).padStart(2, '0')
        ).join('')
      : Math.random().toString(36).slice(2, 10);
  return `b_${Date.now()}_${rand}`;
}

function isQuotaError(err) {
  if (!err) return false;
  const name = typeof err.name === 'string' ? err.name : '';
  const msg = typeof err.message === 'string' ? err.message : String(err);
  return name === 'QuotaExceededError' || /quota|storage full|disk full/i.test(msg);
}

function resolveScopeBase(requestUrl) {
  if (self.registration && self.registration.scope) {
    return self.registration.scope;
  }
  try {
    const parsed = new URL(requestUrl || self.location.href);
    if (parsed.pathname.includes('/sitedrop-office/')) {
      return `${parsed.origin}/sitedrop-office/`;
    }
    return `${parsed.origin}/`;
  } catch {
    return '/sitedrop-office/';
  }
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
            // Delete ONLY obsolete SiteDrop app-shell caches; preserve share-target and unrelated same-origin caches
            .filter(
              (key) =>
                key.startsWith(APP_CACHE_PREFIX) &&
                key !== CACHE_NAME &&
                key !== SHARE_CACHE_NAME
            )
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

async function handleShareTarget(request) {
  const scopeBase = resolveScopeBase(request.url);
  const batchId = generateShareBatchId();
  const writtenKeys = [];
  let cacheRef = null;

  try {
    const formData = await request.formData();

    // Collect optional shared text / title / url
    const textParts = [];
    for (const field of ['title', 'text', 'url']) {
      const val = formData.get(field);
      if (typeof val === 'string' && val.trim()) {
        const trimmed = val.trim();
        if (!textParts.includes(trimmed)) textParts.push(trimmed);
      }
    }
    const sharedText = textParts.join('\n');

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

    if (sharedFiles.length > 0 || sharedText) {
      cacheRef = await caches.open(SHARE_CACHE_NAME);
      const sharedAt = Date.now();
      const metaFiles = new Array(sharedFiles.length);

      // Write files with bounded concurrency into namespaced batch keys without erasing unread batches
      let nextIdx = 0;
      let writeErr = null;
      const workerCount = Math.min(SHARE_WRITE_CONCURRENCY, Math.max(1, sharedFiles.length));

      const writeWorker = async () => {
        while (writeErr === null) {
          const i = nextIdx++;
          if (i >= sharedFiles.length) break;

          const file = sharedFiles[i];
          const fileName =
            typeof file.name === 'string' && file.name.trim().length > 0
              ? file.name.trim()
              : `shared_file_${i + 1}`;
          const mimeType = file.type || 'application/octet-stream';
          const fileCacheUrl = new URL(
            `./__sitedrop_shared_batch_${batchId}_file_${i}`,
            scopeBase
          ).href;

          try {
            // Store original uncompressed bytes for every shared file
            await cacheRef.put(
              fileCacheUrl,
              new Response(file, {
                headers: {
                  'Content-Type': mimeType,
                },
              })
            );
            writtenKeys.push(fileCacheUrl);
            metaFiles[i] = {
              index: i,
              name: fileName,
              type: mimeType,
              size: file.size,
            };
          } catch (err) {
            if (writeErr === null) writeErr = err;
            break;
          }
        }
      };

      if (sharedFiles.length > 0) {
        await Promise.all(Array.from({ length: workerCount }, () => writeWorker()));
      }

      if (writeErr !== null) {
        throw writeErr;
      }

      // Commit metadata LAST so consumers only ever see complete, atomic batches
      const metaCacheUrl = new URL(
        `./__sitedrop_shared_batch_${batchId}_meta`,
        scopeBase
      ).href;
      await cacheRef.put(
        metaCacheUrl,
        new Response(
          JSON.stringify({
            batchId,
            count: metaFiles.length,
            sharedAt,
            text: sharedText || undefined,
            files: metaFiles,
          }),
          {
            headers: {
              'Content-Type': 'application/json',
            },
          }
        )
      );
      writtenKeys.push(metaCacheUrl);
    }

    const redirectUrl = new URL(
      `./?shared=1&shareBatch=${encodeURIComponent(batchId)}`,
      scopeBase
    ).href;
    return Response.redirect(redirectUrl, 303);
  } catch (err) {
    // Clean up ONLY this failed batch's partial writes — preserve earlier unread batches
    if (cacheRef && writtenKeys.length > 0) {
      await Promise.allSettled(writtenKeys.map((keyUrl) => cacheRef.delete(keyUrl)));
    }
    const errCode = isQuotaError(err) ? 'quota' : 'failed';
    const redirectUrl = new URL(
      `./?shared=1&shareError=${errCode}`,
      scopeBase
    ).href;
    return Response.redirect(redirectUrl, 303);
  }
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
    const sharePromise = handleShareTarget(request);
    event.waitUntil(sharePromise);
    event.respondWith(sharePromise);
    return;
  }

  if (request.method !== 'GET') return;

  // Never intercept or cache auth-action.html so sensitive Firebase oobCode parameters
  // are never persisted in CacheStorage and index.html app-shell cache is never overwritten
  if (
    url.pathname === '/auth-action.html' ||
    url.pathname.endsWith('/auth-action.html') ||
    url.searchParams.has('oobCode')
  ) {
    return;
  }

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
            event.waitUntil(
              caches
                .open(CACHE_NAME)
                .then((cache) =>
                  Promise.allSettled([
                    cache.put(request, reqClone),
                    cache.put('./', rootClone),
                    cache.put('./index.html', indexClone),
                  ])
                )
                .catch(() => undefined)
            );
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
          event.waitUntil(
            caches
              .open(CACHE_NAME)
              .then((cache) => cache.put(request, clone))
              .catch(() => undefined)
          );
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
