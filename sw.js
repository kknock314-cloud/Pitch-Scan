const CACHE_NAME = 'pitchstats-v95-cricket-ocr-offline';
const OCR_ASSETS_CACHE = 'pitchstats-ocr-assets-v1';

const PRECACHE_APP_SHELL = [
  './',
  './index.html',
  './ai-dashboard.js',
  './ai-engine.js',
  './pitch-intelligence.js',
  './pitch-report-ui.js',
  './manifest.json',
  './ocr/ocr-image-processor.js',
  './ocr/ocr-engine-offline.js',
  './ocr/cricket-table-parser.js',
  './ocr/ocr-pipeline.js',
  './ocr/ocr-review-ui.js',
  './tests/ocr-tests.html',
  './tests/ocr-test-suite.js'
];

const OPTIONAL_LOCAL_OCR_ASSETS = [
  './vendor/ocr/tesseract.min.js',
  './vendor/ocr/worker.min.js',
  './vendor/ocr/tesseract-core-simd-lstm.wasm.js',
  './vendor/ocr/tesseract-core-lstm.wasm.js',
  './vendor/ocr/lang-data/eng.traineddata.gz'
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const shellCache = await caches.open(CACHE_NAME);
    await shellCache.addAll(PRECACHE_APP_SHELL).catch(() => {});
    const ocrCache = await caches.open(OCR_ASSETS_CACHE);
    await Promise.all(OPTIONAL_LOCAL_OCR_ASSETS.map(async (assetUrl) => {
      try {
        const resp = await fetch(assetUrl);
        if (resp && resp.ok && !(resp.headers.get('content-type') || '').includes('text/html')) {
          await ocrCache.put(assetUrl, resp.clone());
        }
      } catch (e) {}
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.map((key) => (key !== CACHE_NAME && key !== OCR_ASSETS_CACHE ? caches.delete(key) : null))))
      .then(() => self.clients.claim())
  );
});

function isOcrAssetRequest(url) {
  const p = url.pathname.toLowerCase();
  const h = url.hostname.toLowerCase();
  return p.includes('/vendor/ocr/') || p.endsWith('.wasm') || p.endsWith('.wasm.js') || p.endsWith('.traineddata.gz') || p.includes('tesseract') || h.includes('tessdata.projectnaptha.com');
}

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);

  if (isOcrAssetRequest(url)) {
    event.respondWith((async () => {
      const ocrCache = await caches.open(OCR_ASSETS_CACHE);
      const cached = await ocrCache.match(event.request, { ignoreVary: true });
      if (cached) return cached;
      const resp = await fetch(event.request);
      if (resp && (resp.ok || resp.type === 'opaque') && !(resp.headers.get('content-type') || '').includes('text/html')) {
        ocrCache.put(event.request, resp.clone()).catch(() => {});
      }
      return resp;
    })());
    return;
  }

  if (url.origin !== self.location.origin) return;
  const isCode = url.pathname.endsWith('.html') || url.pathname.endsWith('.js') || url.pathname === '/';

  if (isCode) {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          if (response && response.status === 200) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return response;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cached) => {
      const fetchPromise = fetch(event.request)
        .then((response) => {
          if (response && response.status === 200) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return response;
        })
        .catch(() => cached);
      return cached || fetchPromise;
    })
  );
});
