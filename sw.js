const base = new URL(self.registration.scope);
const prefix = `nihon-zatsugaku:${base.pathname}:`;
const metadataName = `${prefix}metadata`;
const pointerUrl = new URL('__offline_active__', base).href;
const indexUrl = new URL('index.html', base).href;
let preparation;

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

function appUrl(path) {
  return new URL(path, base).href;
}
async function readPointer() {
  const metadata = await caches.open(metadataName);
  const response = await metadata.match(pointerUrl);
  return response ? response.json() : null;
}
const cacheName = version => `${prefix}pack-${version}`;
const hex = bytes => [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
const digest = async bytes => hex(await crypto.subtle.digest('SHA-256', bytes));
const sha = /^[0-9a-f]{64}$/;
const relative = /^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/;

function validateManifest(manifest) {
  if (manifest.schemaVersion !== 1 || !sha.test(manifest.version) || !Array.isArray(manifest.files) ||
      manifest.files.length < 350 || manifest.files.length > 10000) throw new Error('Invalid pack index');
  const paths = new Set();
  for (const { path, size, hash } of manifest.files) {
    if (typeof path !== 'string' || !relative.test(path) || paths.has(path) ||
        !sha.test(hash) || !Number.isSafeInteger(size) || size < 1) throw new Error('Invalid pack entry');
    paths.add(path);
  }
  for (const path of ['index.html', 'style.css', 'app.js', 'game.js', 'storage.js', 'offline.js',
    'manifest.webmanifest', 'data/questions.json', 'data/image-credits.json', 'data/categories.json',
    'data/sources.json', 'data/ranks.json']) {
    if (!paths.has(path)) throw new Error('Missing pack entry');
  }
  return paths;
}
async function complete(pointer) {
  if (!pointer || !sha.test(pointer.version) || !Array.isArray(pointer.paths)) return false;
  if (!(await caches.has(cacheName(pointer.version)))) return false;
  const cache = await caches.open(cacheName(pointer.version));
  const stored = new Set((await cache.keys()).map(request => request.url));
  return pointer.paths.length >= 350 && pointer.paths.every(path => stored.has(appUrl(path)));
}
async function broadcast(status) {
  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of clients) {
    if (client.url.startsWith(base.href)) client.postMessage({ type: 'pack-status', ...status });
  }
}
async function fetchManifest() {
  const response = await fetch(appUrl('pack.json'), {
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error('Pack index unavailable');
  const manifest = await response.json();
  validateManifest(manifest);
  const version = await digest(new TextEncoder().encode(JSON.stringify(manifest.files)));
  if (version !== manifest.version) throw new Error('Pack index checksum mismatch');
  return manifest;
}
async function verifyQuestions(cache, paths) {
  const response = await cache.match(appUrl('data/questions.json'));
  const { schemaVersion, dataVersion, questions } = await response.json();
  if (schemaVersion !== 1 || !dataVersion || !Array.isArray(questions) || questions.length !== 2000 ||
      new Set(questions.map(q => q.id)).size !== questions.length ||
      questions.some(q => !Array.isArray(q.options) || q.options.length !== 4 ||
        !q.options.some(option => option.id === q.correctOptionId) || (q.image && !paths.has(q.image.path)))) {
    throw new Error('Invalid questions');
  }
}
async function preparePack() {
  let current;
  let usable = false;
  let staging;
  let committed = false;
  try {
    current = await readPointer();
    usable = await complete(current);
    let manifest;
    try {
      manifest = await fetchManifest();
    } catch (error) {
      if (usable && (error instanceof TypeError || self.navigator.onLine === false)) {
        await broadcast({ phase: 'ready' });
        return;
      }
      throw error;
    }
    if (usable && current.version === manifest.version) {
      await broadcast({ phase: 'ready' });
      return;
    }
    staging = cacheName(manifest.version);
    // Free partial downloads from superseded releases before allocating the next pack.
    const active = current?.version && cacheName(current.version);
    await Promise.all((await caches.keys())
      .filter(name => name.startsWith(`${prefix}pack-`) && name !== active && name !== staging)
      .map(name => caches.delete(name)));
    const cache = await caches.open(staging);
    const total = manifest.files.length;
    let done = 0;
    let cursor = 0;
    let failure;
    await broadcast({ phase: 'preparing', done, total, usable });
    const transfer = async () => {
      while (!failure && cursor < total) {
        const { path, hash, size } = manifest.files[cursor++];
        try {
          const url = appUrl(path);
          const cached = await cache.match(url);
          const response = cached ?? await fetch(url, {
            cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(30000),
          });
          if (!response.ok) throw new Error('Asset unavailable');
          const bytes = await response.clone().arrayBuffer();
          if (bytes.byteLength !== size || await digest(bytes) !== hash) {
            await cache.delete(url);
            throw new Error('Asset checksum mismatch');
          }
          if (!cached) await cache.put(url, response);
          done++;
          if (done % 8 === 0 || done === total) await broadcast({ phase: 'preparing', done, total, usable });
        } catch (error) {
          failure ??= error;
        }
      }
    };
    await Promise.all(Array.from({ length: 4 }, transfer));
    if (failure) throw failure;
    const paths = new Set(manifest.files.map(file => file.path));
    await verifyQuestions(cache, paths);
    const metadata = await caches.open(metadataName);
    await metadata.put(pointerUrl, new Response(JSON.stringify({
      version: manifest.version,
      paths: [...paths],
    }), { headers: { 'Content-Type': 'application/json' } }));
    committed = true;
    await broadcast({ phase: 'ready' });
    if (active && active !== staging) await caches.delete(active);
  } catch {
    if (!committed) await broadcast({ phase: 'failed', usable });
  }
}
self.addEventListener('message', event => {
  if (event.data?.type !== 'prepare' || !event.source?.url.startsWith(base.href)) return;
  preparation ??= preparePack().finally(() => { preparation = null; });
  event.waitUntil(preparation);
});

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || !url.href.startsWith(base.href) ||
      url.href === appUrl('pack.json') || url.href === appUrl('sw.js') || url.href === pointerUrl) return;
  event.respondWith((async () => {
    const pointer = await readPointer().catch(() => null);
    if (pointer) {
      const resource = request.mode === 'navigate' && (url.pathname === base.pathname ||
        url.pathname === new URL(indexUrl).pathname) ? indexUrl : request;
      const cached = await caches.match(resource, { cacheName: cacheName(pointer.version) }).catch(() => null);
      if (cached) return cached;
    }
    return fetch(request);
  })());
});
