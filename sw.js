'use strict';

const scope = self.registration.scope;
const prefix = 'voice12:' + scope + ':';
const cacheName = prefix + '12';
const lessonPath = './data/lesson_data.json';
const corePaths = [
  './', './index.html', './styles.css', './app.js', './manifest.webmanifest', lessonPath,
  './icons/apple-touch-icon.png', './icons/icon-192.png', './icons/icon-512.png'
];
const urlFor = path => new URL(path, scope).href;
let status = { phase: 'idle' };
let saving;

function reply(client) {
  client?.postMessage({ type: 'voice12-offline', version: 12, ...status });
}

const audioMime = path => /\.m4a$/i.test(path) ? 'audio/mp4' : 'audio/mpeg';

async function report(next) {
  status = next;
  const clients = await self.clients.matchAll({ includeUncontrolled: true, type: 'window' });
  for (const client of clients) {
    if (client.url.startsWith(scope)) reply(client);
  }
}

async function savePath(cache, path) {
  const url = urlFor(path);
  try {
    const existing = await cache.match(url);
    if (existing) return existing;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(url, { cache: 'reload', signal: controller.signal });
      if (response.status !== 200) return null;
      if (path === lessonPath) {
        const data = await response.clone().json();
        if (!data.days?.length || !data.days.every(day => day.phonemeQuiz && day.phonemeSpeak?.length && day.grammar?.apply && day.bbcPassage?.sentences?.length) ||
            !Array.isArray(data.phonemes)) return null;
      }
      let toStore = response;
      if (/\.(mp3|m4a)$/i.test(path)) {
        const mime = audioMime(path);
        if (response.headers.get('Content-Type') !== mime) {
          const headers = new Headers(response.headers);
          headers.set('Content-Type', mime);
          toStore = new Response(await response.blob(), { status: 200, headers });
        }
      }
      await cache.put(url, toStore.clone());
      return toStore;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

function audioPaths(lesson) {
  const paths = new Set();
  function visit(value) {
    if (typeof value === 'string' && /^(\.\/)?audio\/(?:[\w-]+\/)*[\w.-]+\.(mp3|m4a)$/i.test(value)) {
      paths.add('./' + value.replace(/^\.\//, ''));
    } else if (value && typeof value === 'object') {
      Object.values(value).forEach(visit);
    }
  }
  visit(lesson);
  return [...paths];
}

async function prepare() {
  const cache = await caches.open(cacheName);
  await report({ phase: 'progress', done: 0, total: 0 });
  const lesson = await savePath(cache, lessonPath);
  const sounds = lesson ? audioPaths(await lesson.json()) : [];
  const paths = [...corePaths.filter(path => path !== lessonPath), ...sounds];
  const total = paths.length + 1;
  let done = Number(Boolean(lesson));
  let checked = 1;
  await report({ phase: 'progress', done, total });
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (paths.length) {
      if (await savePath(cache, paths.shift())) done++;
      checked++;
      if (checked % 4 === 0 || checked === total) await report({ phase: 'progress', done, total });
    }
  }));
  await report(done === total && sounds.length ?
    { phase: 'ready' } : { phase: 'partial', missing: Math.max(1, total - done) });
}

function prepareOffline() {
  if (!saving) saving = prepare().catch(() => report({ phase: 'error' })).finally(() => { saving = null; });
  return saving;
}

self.addEventListener('install', event => {
  event.waitUntil(prepareOffline().then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(prefix) && key !== cacheName).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data?.type === 'voice12-retry' ||
      event.data?.type === 'voice12-status' && status.phase === 'idle') {
    event.waitUntil(prepareOffline());
  } else if (event.data?.type === 'voice12-status') {
    reply(event.source);
  }
});

async function rangeResponse(range, response, key = '') {
  const blob = await response.blob();
  const size = blob.size;
  const headers = new Headers({ 'Accept-Ranges': 'bytes', 'Content-Type': key ? audioMime(key) : (blob.type || 'audio/mpeg') });
  const invalid = () => {
    headers.set('Content-Range', 'bytes */' + size);
    return new Response(null, { status: 416, headers });
  };
  const parts = /^bytes=(\d*)-(\d*)$/i.exec(range);
  if (!parts || (!parts[1] && !parts[2])) return invalid();
  const start = parts[1] ? Number(parts[1]) : Math.max(0, size - Number(parts[2]));
  const end = parts[1] && parts[2] ? Math.min(size - 1, Number(parts[2])) : size - 1;
  if (start >= size || start > end) return invalid();
  headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + size);
  headers.set('Content-Length', String(end - start + 1));
  return new Response(blob.slice(start, end + 1), { status: 206, headers });
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || !request.url.startsWith(scope)) return;
  const url = new URL(request.url);
  url.search = '';
  const key = url.href;
  const isAudio = key.startsWith(urlFor('./audio/')) && /\.(mp3|m4a)$/i.test(key);
  if (!isAudio && !corePaths.some(path => urlFor(path) === key)) return;
  event.respondWith((async () => {
    let cached;
    try {
      const cache = await caches.open(cacheName);
      cached = await cache.match(key);
      if (!cached && request.mode === 'navigate') cached = await cache.match(urlFor('./index.html'));
    } catch {
      return fetch(request);
    }
    if (!cached) return fetch(request);
    const range = request.headers.get('Range');
    return isAudio && range ? rangeResponse(range, cached, key) : cached;
  })());
});
