/**
 * PitchStats Pro — True Offline-First OCR Worker & Asset Manager
 *
 * - NO cloud OCR, NO Gemini API, NO ChatGPT API, NO external processing server.
 * - Priority 1: Locally bundled assets in `./vendor/ocr/`.
 * - Priority 2: Dedicated Cache Storage (`pitchstats-ocr-assets-v1`) hydrated via one-tap
 *   "Cache Offline Pack (~12MB)" so scans work 100% offline in Airplane Mode.
 * - Verifies actual script + worker + WASM + eng.traineddata.gz availability before reporting ready.
 */

export const OfflineOcrEngine = (() => {
    const OCR_CACHE_NAME = 'pitchstats-ocr-assets-v1';

    const LOCAL_PATHS = {
        script: './vendor/ocr/tesseract.min.js',
        worker: './vendor/ocr/worker.min.js',
        coreSimd: './vendor/ocr/tesseract-core-simd-lstm.wasm.js',
        coreFallback: './vendor/ocr/tesseract-core-lstm.wasm.js',
        langDir: './vendor/ocr/lang-data',
        langFile: './vendor/ocr/lang-data/eng.traineddata.gz'
    };

    const PINNED_PACK_URLS = {
        script: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js',
        worker: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js',
        coreSimd: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.0/tesseract-core-simd-lstm.wasm.js',
        coreFallback: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.0/tesseract-core-lstm.wasm.js',
        langDir: 'https://tessdata.projectnaptha.com/4.0.0_best',
        langFile: 'https://tessdata.projectnaptha.com/4.0.0_best/eng.traineddata.gz'
    };

    let warmWorker = null;
    let workerMode = null;
    let scriptLoadPromise = null;
    let idleTimer = null;

    async function assetExistsLocally(url) {
        try {
            const resp = await fetch(url, { method: 'HEAD', cache: 'no-store' });
            if (resp.ok) {
                const ct = (resp.headers.get('content-type') || '').toLowerCase();
                if (ct.includes('text/html')) return false;
                return true;
            }
            return false;
        } catch (e) {
            if (typeof caches !== 'undefined') {
                const hit = await caches.match(url);
                return !!hit;
            }
            return false;
        }
    }

    async function checkBundledLocalPack() {
        const [hasScript, hasWorker, hasCoreSimd, hasCoreFallback, hasLang] = await Promise.all([
            assetExistsLocally(LOCAL_PATHS.script),
            assetExistsLocally(LOCAL_PATHS.worker),
            assetExistsLocally(LOCAL_PATHS.coreSimd),
            assetExistsLocally(LOCAL_PATHS.coreFallback),
            assetExistsLocally(LOCAL_PATHS.langFile)
        ]);
        const hasCore = hasCoreSimd || hasCoreFallback;
        const missing = [];
        if (!hasScript) missing.push(LOCAL_PATHS.script);
        if (!hasWorker) missing.push(LOCAL_PATHS.worker);
        if (!hasCore) missing.push(LOCAL_PATHS.coreSimd);
        if (!hasLang) missing.push(LOCAL_PATHS.langFile);

        return {
            ready: hasScript && hasWorker && hasCore && hasLang,
            corePath: hasCoreSimd ? LOCAL_PATHS.coreSimd : LOCAL_PATHS.coreFallback,
            missing
        };
    }

    async function checkCachedOfflinePack() {
        if (typeof caches === 'undefined') return { ready: false };
        try {
            const cache = await caches.open(OCR_CACHE_NAME);
            const [s, w, cSimd, cFb, l] = await Promise.all([
                cache.match(PINNED_PACK_URLS.script),
                cache.match(PINNED_PACK_URLS.worker),
                cache.match(PINNED_PACK_URLS.coreSimd),
                cache.match(PINNED_PACK_URLS.coreFallback),
                cache.match(PINNED_PACK_URLS.langFile)
            ]);
            const hasCore = !!(cSimd || cFb);
            return {
                ready: !!(s && w && hasCore && l),
                corePath: cSimd ? PINNED_PACK_URLS.coreSimd : PINNED_PACK_URLS.coreFallback
            };
        } catch (e) {
            return { ready: false };
        }
    }

    async function getOfflineOcrStatus() {
        const local = await checkBundledLocalPack();
        if (local.ready) {
            return {
                readyOffline: true,
                source: 'bundled_local',
                label: 'Offline Ready (Local Bundle)',
                corePath: local.corePath,
                missingFiles: []
            };
        }
        const cached = await checkCachedOfflinePack();
        if (cached.ready) {
            return {
                readyOffline: true,
                source: 'cached_offline',
                label: 'Offline Ready (Cached Pack)',
                corePath: cached.corePath,
                missingFiles: []
            };
        }
        return {
            readyOffline: false,
            source: 'not_cached',
            label: 'Offline Pack Needed (1-Time)',
            corePath: null,
            missingFiles: local.missing
        };
    }

    async function downloadOfflineOcrPack(onProgress) {
        if (typeof caches === 'undefined') {
            throw new Error('Browser Cache Storage is unavailable.');
        }
        const cache = await caches.open(OCR_CACHE_NAME);
        const items = [
            { name: 'OCR Runtime', url: PINNED_PACK_URLS.script },
            { name: 'OCR Worker', url: PINNED_PACK_URLS.worker },
            { name: 'WASM Core', url: PINNED_PACK_URLS.coreSimd },
            { name: 'WASM Fallback', url: PINNED_PACK_URLS.coreFallback },
            { name: 'English Model (~10MB)', url: PINNED_PACK_URLS.langFile }
        ];

        for (let i = 0; i < items.length; i++) {
            const it = items[i];
            if (onProgress) onProgress(`Downloading ${it.name} (${i + 1}/${items.length})...`);
            const existing = await cache.match(it.url);
            if (existing) continue;
            const resp = await fetch(it.url, { mode: 'cors' });
            if (!resp.ok) {
                if (it.name === 'WASM Fallback') continue;
                throw new Error(`Failed to fetch ${it.name} (HTTP ${resp.status})`);
            }
            await cache.put(it.url, resp.clone());
        }
        if (onProgress) onProgress('Offline OCR pack cached & ready!');
        return getOfflineOcrStatus();
    }

    function loadScriptTag(url) {
        return new Promise((resolve, reject) => {
            const sc = document.createElement('script');
            sc.src = url;
            sc.async = true;
            sc.crossOrigin = 'anonymous';
            sc.onload = () => resolve(true);
            sc.onerror = () => reject(new Error(`Failed to load OCR script: ${url}`));
            document.head.appendChild(sc);
        });
    }

    async function ensureTesseractRuntime(status) {
        if (window.Tesseract) return window.Tesseract;
        if (scriptLoadPromise) return scriptLoadPromise;
        scriptLoadPromise = (async () => {
            const scriptUrl = status.source === 'bundled_local' ? LOCAL_PATHS.script : PINNED_PACK_URLS.script;
            await loadScriptTag(scriptUrl);
            if (!window.Tesseract) throw new Error('window.Tesseract missing after load');
            return window.Tesseract;
        })().catch(err => {
            scriptLoadPromise = null;
            throw err;
        });
        return scriptLoadPromise;
    }

    function resetIdleTermination() {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => { terminateWorker(); }, 90000);
    }

    async function terminateWorker() {
        if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
        if (warmWorker) {
            const w = warmWorker;
            warmWorker = null;
            workerMode = null;
            try { await w.terminate(); } catch (e) {}
        }
    }

    async function getOrCreateWorker(onProgress) {
        let status = await getOfflineOcrStatus();
        if (!status.readyOffline) {
            if (!navigator.onLine) {
                throw new Error('Offline OCR assets are not cached yet. Connect once and tap "Cache Offline Pack" or bundle ./vendor/ocr/.');
            }
            if (onProgress) onProgress('First-time setup: caching offline OCR pack...');
            status = await downloadOfflineOcrPack(onProgress);
        }

        if (warmWorker && workerMode === status.source) {
            resetIdleTermination();
            return { worker: warmWorker, source: status.source };
        }

        await terminateWorker();
        const T = await ensureTesseractRuntime(status);

        const isLocal = status.source === 'bundled_local';
        const workerOpts = {
            workerPath: isLocal ? LOCAL_PATHS.worker : PINNED_PACK_URLS.worker,
            corePath: status.corePath,
            langPath: isLocal ? LOCAL_PATHS.langDir : PINNED_PACK_URLS.langDir,
            cacheMethod: 'readOnly',
            gzip: true,
            logger: (m) => {
                if (m?.status === 'recognizing text' && typeof m.progress === 'number' && onProgress) {
                    onProgress(`OCR recognizing... ${Math.round(m.progress * 100)}%`);
                }
            }
        };
        if (isLocal) workerOpts.workerBlobURL = false;

        const worker = await T.createWorker('eng', 1, workerOpts);
        warmWorker = worker;
        workerMode = status.source;
        resetIdleTermination();
        return { worker, source: status.source };
    }

    async function recognizeWithLayout(canvas, options = {}) {
        const { psm = '6', charWhitelist = '', onProgress = null } = options;
        const { worker, source } = await getOrCreateWorker(onProgress);

        const params = {
            tessedit_pageseg_mode: String(psm),
            preserve_interword_spaces: '1',
            user_defined_dpi: '300',
            tessedit_char_whitelist: charWhitelist || ''
        };
        try { await worker.setParameters(params); } catch (e) {}

        const result = await worker.recognize(canvas);
        resetIdleTermination();

        const data = result?.data || {};
        const rawText = String(data.text || '');
        const words = [];

        const rawWords = Array.isArray(data.words) ? data.words : [];
        for (const w of rawWords) {
            const text = String(w?.text || '').trim();
            if (!text) continue;
            const bbox = w.bbox || { x0: 0, y0: 0, x1: 0, y1: 0 };
            words.push({
                text,
                confidence: Number.isFinite(w.confidence) ? Math.round(w.confidence) : 70,
                bbox: {
                    x0: Math.round(bbox.x0 || 0),
                    y0: Math.round(bbox.y0 || 0),
                    x1: Math.round(bbox.x1 || 0),
                    y1: Math.round(bbox.y1 || 0)
                }
            });
        }

        if (words.length === 0 && Array.isArray(data.lines)) {
            for (const ln of data.lines) {
                for (const w of (Array.isArray(ln?.words) ? ln.words : [])) {
                    const text = String(w?.text || '').trim();
                    if (!text) continue;
                    const bbox = w.bbox || ln.bbox || { x0: 0, y0: 0, x1: 0, y1: 0 };
                    words.push({
                        text,
                        confidence: Number.isFinite(w.confidence) ? Math.round(w.confidence) : 70,
                        bbox: {
                            x0: Math.round(bbox.x0 || 0),
                            y0: Math.round(bbox.y0 || 0),
                            x1: Math.round(bbox.x1 || 0),
                            y1: Math.round(bbox.y1 || 0)
                        }
                    });
                }
            }
        }

        return {
            source,
            rawText,
            meanConfidence: Number.isFinite(data.confidence) ? Math.round(data.confidence) : 0,
            words,
            imageWidth: canvas.width,
            imageHeight: canvas.height
        };
    }

    return {
        OCR_CACHE_NAME,
        LOCAL_PATHS,
        PINNED_PACK_URLS,
        getOfflineOcrStatus,
        downloadOfflineOcrPack,
        recognizeWithLayout,
        terminateWorker
    };
})();
