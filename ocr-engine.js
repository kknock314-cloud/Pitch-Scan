/**
 * PitchStats Scanner — Word-Bounding-Box OCR Engine (Tesseract.js v5)
 * Extracts word coordinates (x0, y0, x1, y1) and per-word confidence scores,
 * then clusters words into accurate visual rows so the Cricket Parser can inspect
 * column positions, table headers, and per-field OCR confidence.
 */

let tesseractLoaderPromise = null;

function loadScriptSequential(urls) {
    return new Promise((resolve, reject) => {
        let i = 0;
        const next = () => {
            if (i >= urls.length) {
                reject(new Error('Failed to load Tesseract.js OCR library (check internet connection)'));
                return;
            }
            const sc = document.createElement('script');
            sc.src = urls[i++];
            sc.async = true;
            sc.onload = () => resolve(true);
            sc.onerror = () => next();
            document.head.appendChild(sc);
        };
        next();
    });
}

export async function ensureTesseractLoaded() {
    if (window.Tesseract) return window.Tesseract;
    if (tesseractLoaderPromise) return tesseractLoaderPromise;

    tesseractLoaderPromise = (async () => {
        await loadScriptSequential([
            'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js',
            'https://unpkg.com/tesseract.js@5/dist/tesseract.min.js',
            'https://cdn.jsdelivr.net/npm/tesseract.js@4/dist/tesseract.min.js'
        ]);
        if (!window.Tesseract) throw new Error('Tesseract global unavailable');
        return window.Tesseract;
    })().catch((err) => {
        tesseractLoaderPromise = null;
        throw err;
    });

    return tesseractLoaderPromise;
}

/**
 * Clusters Tesseract word objects into horizontal visual rows using Y-center proximity.
 * Preserves left-to-right column X coordinates so table structure is never lost.
 */
export function clusterWordsIntoRows(words = [], imageWidth = 1000) {
    const cleanWords = words
        .filter((w) => w && String(w.text || '').trim().length > 0 && w.bbox)
        .map((w) => {
            const { x0, y0, x1, y1 } = w.bbox;
            const h = Math.max(8, y1 - y0);
            const rawConf = typeof w.confidence === 'number' ? w.confidence : 75;
            const conf = rawConf > 1 ? rawConf / 100 : rawConf;
            return {
                text: String(w.text).trim(),
                x0,
                y0,
                x1,
                y1,
                cx: (x0 + x1) / 2,
                cy: (y0 + y1) / 2,
                normX: imageWidth > 0 ? x0 / imageWidth : 0,
                normXEnd: imageWidth > 0 ? x1 / imageWidth : 0,
                height: h,
                confidence: Math.max(0, Math.min(1, conf))
            };
        })
        .sort((a, b) => a.cy - b.cy || a.x0 - b.x0);

    const rows = [];
    for (const word of cleanWords) {
        let bestRow = null;
        let bestDist = Infinity;

        for (const row of rows) {
            const tol = Math.max(row.avgHeight, word.height) * 0.58;
            const dist = Math.abs(word.cy - row.cy);
            if (dist <= tol && dist < bestDist) {
                bestDist = dist;
                bestRow = row;
            }
        }

        if (bestRow) {
            bestRow.words.push(word);
            const n = bestRow.words.length;
            bestRow.cy = (bestRow.cy * (n - 1) + word.cy) / n;
            bestRow.avgHeight = (bestRow.avgHeight * (n - 1) + word.height) / n;
            bestRow.y0 = Math.min(bestRow.y0, word.y0);
            bestRow.y1 = Math.max(bestRow.y1, word.y1);
        } else {
            rows.push({
                cy: word.cy,
                y0: word.y0,
                y1: word.y1,
                avgHeight: word.height,
                words: [word]
            });
        }
    }

    rows.sort((a, b) => a.cy - b.cy);

    return rows.map((r) => {
        r.words.sort((a, b) => a.x0 - b.x0);
        const text = r.words.map((w) => w.text).join(' ');
        const avgConf = r.words.reduce((s, w) => s + w.confidence, 0) / Math.max(1, r.words.length);
        const minConf = Math.min(...r.words.map((w) => w.confidence));
        return {
            text,
            y0: r.y0,
            y1: r.y1,
            cy: r.cy,
            confidence: Math.round(avgConf * 1000) / 1000,
            minWordConfidence: Math.round(minConf * 1000) / 1000,
            words: r.words
        };
    });
}

/**
 * Fallback row builder when only plain OCR text lines exist (e.g. legacy Tesseract or unit tests).
 */
export function rowsFromPlainText(rawText, defaultConfidence = 0.88) {
    return String(rawText || '')
        .split(/\r?\n/)
        .map((line, idx) => {
            const clean = line.trim();
            if (!clean) return null;
            const tokens = clean.split(/\s+/);
            const words = tokens.map((tok, tIdx) => ({
                text: tok,
                x0: tIdx * 90,
                x1: tIdx * 90 + 70,
                y0: idx * 24,
                y1: idx * 24 + 18,
                cx: tIdx * 90 + 35,
                cy: idx * 24 + 9,
                normX: tIdx / Math.max(1, tokens.length),
                normXEnd: (tIdx + 0.8) / Math.max(1, tokens.length),
                height: 18,
                confidence: defaultConfidence
            }));
            return {
                text: clean,
                y0: idx * 24,
                y1: idx * 24 + 18,
                cy: idx * 24 + 9,
                confidence: defaultConfidence,
                minWordConfidence: defaultConfidence,
                words
            };
        })
        .filter(Boolean);
}

/**
 * Executes Tesseract.js OCR on a preprocessed canvas and returns structured rows + raw text + metrics.
 */
export async function recognizeScorecardCanvas(canvas, onProgress = () => {}) {
    const T = await ensureTesseractLoaded();
    let resultData = null;

    if (typeof T.createWorker === 'function') {
        let worker;
        try {
            worker = await T.createWorker('eng', 1, {
                logger: (m) => {
                    if (m?.status === 'recognizing text' && typeof m.progress === 'number') {
                        onProgress(Math.round(m.progress * 100));
                    }
                }
            });
            // PSM 6 = Uniform block of text (best for tabular mobile scorecards)
            if (typeof worker.setParameters === 'function') {
                await worker.setParameters({
                    tessedit_pageseg_mode: '6',
                    preserve_interword_spaces: '1'
                });
            }
            const res = await worker.recognize(canvas);
            resultData = res?.data || null;
        } finally {
            if (worker && typeof worker.terminate === 'function') {
                await worker.terminate();
            }
        }
    } else if (typeof T.recognize === 'function') {
        const res = await T.recognize(canvas, 'eng');
        resultData = res?.data || null;
    } else {
        throw new Error('Unsupported Tesseract.js API');
    }

    const rawText = resultData?.text || '';
    const words = Array.isArray(resultData?.words) ? resultData.words : [];
    const rawOverall = typeof resultData?.confidence === 'number' ? resultData.confidence : 75;
    const overallConfidence = Math.max(0, Math.min(1, rawOverall > 1 ? rawOverall / 100 : rawOverall));

    const rows = words.length > 0
        ? clusterWordsIntoRows(words, canvas.width || 1000)
        : rowsFromPlainText(rawText, overallConfidence);

    return {
        rawText,
        rows,
        wordCount: words.length,
        overallConfidence: Math.round(overallConfidence * 1000) / 1000,
        imageWidth: canvas.width || 0,
        imageHeight: canvas.height || 0
    };
}
