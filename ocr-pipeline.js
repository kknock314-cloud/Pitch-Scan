/**
 * PitchStats Pro — Multi-Stage Cricket Screenshot OCR Pipeline
 */

import { OcrImageProcessor } from './ocr-image-processor.js';
import { OfflineOcrEngine } from './ocr-engine-offline.js';
import { CricketTableParser } from './cricket-table-parser.js';

export const CricketOcrPipeline = (() => {
    async function scanSingleScreenshot(file, options = {}) {
        const {
            scanMode = 'auto', format = 'T20',
            knownBatRoster = [], knownBowlRoster = [],
            fileLabel = 'SS', onProgress = () => {}
        } = options;

        const t0 = performance.now();
        onProgress(`${fileLabel}: Analyzing image & layout...`);

        const { source, closable } = await OcrImageProcessor.decodeImageSource(file);
        const debugInfo = {
            fileLabel, characteristics: null, layout: null,
            passesRun: [], rowRetriesAttempted: 0, rowRetriesImproved: 0, durationMs: 0
        };

        try {
            const characteristics = OcrImageProcessor.analyzeImageCharacteristics(source);
            const layout = OcrImageProcessor.detectLayoutRegions(source, characteristics);
            debugInfo.characteristics = characteristics;
            debugInfo.layout = {
                cropRect: layout.cropRect, rowBandCount: layout.rowBandCount,
                dividerCount: layout.dividerYs.length, columnGutters: layout.columnGutters
            };

            const primaryPreset = characteristics.isBlurry ? 'denoised_otsu' : 'adaptive_crisp';
            const secondaryPreset = primaryPreset === 'adaptive_crisp' ? 'contrast_grayscale' : 'adaptive_crisp';

            onProgress(`${fileLabel}: Preprocessing (${primaryPreset}, ${characteristics.theme} theme)...`);
            const pass1Img = OcrImageProcessor.renderPreprocessedPass(source, characteristics, layout.cropRect, primaryPreset);
            let pass1Parsed;
            try {
                onProgress(`${fileLabel}: Pass 1 OCR (${primaryPreset})...`);
                const ocr1 = await OfflineOcrEngine.recognizeWithLayout(pass1Img.canvas, {
                    psm: '6', onProgress: (msg) => onProgress(`${fileLabel} [P1]: ${msg}`)
                });
                pass1Parsed = CricketTableParser.parseLayoutToScorecard(ocr1, { scanMode, format, knownBatRoster, knownBowlRoster });
                pass1Parsed.preset = primaryPreset;
                pass1Parsed._passMeta = { scale: pass1Img.scale, borderPx: pass1Img.borderPx, cropRect: pass1Img.cropRect };
                debugInfo.passesRun.push({
                    preset: primaryPreset, meanConfidence: ocr1.meanConfidence, wordCount: ocr1.words.length,
                    batCount: pass1Parsed.batters.length, bowlCount: pass1Parsed.bowlers.length,
                    headers: pass1Parsed.headersDetected.map(h => `${h.type}:[${h.statCols.join(',')}]`), rawText: ocr1.rawText
                });
            } finally {
                OcrImageProcessor.releaseCanvas(pass1Img);
            }

            const passOutputs = [pass1Parsed];
            const allP1Rows = [...pass1Parsed.batters, ...pass1Parsed.bowlers];
            const needsPass2 = allP1Rows.length < 2 ||
                allP1Rows.some(r => r.tier !== 'high' || !r.validation?.valid || r.nameInfo?.uncertainName) ||
                pass1Parsed.inningsWarnings.length > 0;

            if (needsPass2) {
                onProgress(`${fileLabel}: Retrying Pass 2 (${secondaryPreset})...`);
                const pass2Img = OcrImageProcessor.renderPreprocessedPass(source, characteristics, layout.cropRect, secondaryPreset);
                try {
                    const ocr2 = await OfflineOcrEngine.recognizeWithLayout(pass2Img.canvas, {
                        psm: '6', onProgress: (msg) => onProgress(`${fileLabel} [P2]: ${msg}`)
                    });
                    const pass2Parsed = CricketTableParser.parseLayoutToScorecard(ocr2, { scanMode, format, knownBatRoster, knownBowlRoster });
                    pass2Parsed.preset = secondaryPreset;
                    passOutputs.push(pass2Parsed);
                    debugInfo.passesRun.push({
                        preset: secondaryPreset, meanConfidence: ocr2.meanConfidence, wordCount: ocr2.words.length,
                        batCount: pass2Parsed.batters.length, bowlCount: pass2Parsed.bowlers.length,
                        headers: pass2Parsed.headersDetected.map(h => `${h.type}:[${h.statCols.join(',')}]`), rawText: ocr2.rawText
                    });
                } finally {
                    OcrImageProcessor.releaseCanvas(pass2Img);
                }
            }

            let reconciled = CricketTableParser.reconcileMultiPassResults(passOutputs);

            const retryTargets = [
                ...reconciled.batters.filter(r => r.tier !== 'high' && r.bbox),
                ...reconciled.bowlers.filter(r => r.tier !== 'high' && r.bbox)
            ].slice(0, 6);

            if (retryTargets.length > 0 && pass1Parsed._passMeta) {
                const retryPassBat = [], retryPassBowl = [];
                for (let ri = 0; ri < retryTargets.length; ri++) {
                    const target = retryTargets[ri];
                    debugInfo.rowRetriesAttempted++;
                    onProgress(`${fileLabel}: Targeted row retry ${ri + 1}/${retryTargets.length}...`);
                    const retryPreset = primaryPreset === 'denoised_otsu' ? 'contrast_grayscale' : 'denoised_otsu';
                    const cropPass = OcrImageProcessor.cropRowRegionForRetry(source, characteristics, pass1Parsed._passMeta, target.bbox, retryPreset);
                    try {
                        const rowOcr = await OfflineOcrEngine.recognizeWithLayout(cropPass.canvas, { psm: '7' });
                        const rowParsed = CricketTableParser.parseLayoutToScorecard(rowOcr, {
                            scanMode: target.role === 'bowler' ? 'bowl' : 'bat', format, knownBatRoster, knownBowlRoster
                        });
                        const cand = target.role === 'bowler' ? rowParsed.bowlers[0] : rowParsed.batters[0];
                        if (cand) {
                            cand.bbox = target.bbox;
                            if (cand.validation?.valid && (!target.validation?.valid || cand.overallConfidence > target.overallConfidence)) {
                                debugInfo.rowRetriesImproved++;
                            }
                            if (target.role === 'bowler') retryPassBowl.push(cand);
                            else retryPassBat.push(cand);
                        }
                    } catch (e) {} finally {
                        OcrImageProcessor.releaseCanvas(cropPass);
                    }
                }
                if (retryPassBat.length > 0 || retryPassBowl.length > 0) {
                    reconciled = CricketTableParser.reconcileMultiPassResults([
                        ...passOutputs,
                        { preset: 'targeted_row_retry', batters: retryPassBat, bowlers: retryPassBowl, headersDetected: [], metadata: {}, inningsWarnings: [], rawText: '' }
                    ]);
                }
            }

            debugInfo.durationMs = Math.round(performance.now() - t0);
            return { ...reconciled, debugInfo };
        } finally {
            if (closable && typeof source.close === 'function') source.close();
        }
    }

    async function scanScreenshots(files, options = {}) {
        const {
            scanMode = 'auto', format = 'T20',
            knownBatRoster = [], knownBowlRoster = [],
            existingBatKeys = new Set(), existingBowlKeys = new Set(),
            onProgress = () => {}
        } = options;

        const fileList = Array.from(files || []);
        if (fileList.length === 0) throw new Error('No screenshots selected');

        const perFileResults = [];
        for (let i = 0; i < fileList.length; i++) {
            perFileResults.push(await scanSingleScreenshot(fileList[i], {
                scanMode, format, knownBatRoster, knownBowlRoster,
                fileLabel: `SS ${i + 1}/${fileList.length}`, onProgress
            }));
        }

        const mergedBatters = [], mergedBowlers = [];
        const seenBat = new Map(), seenBowl = new Map();
        let skippedExistingDups = 0;

        const isBetter = (a, b) => {
            const s = (x) => (x.overallConfidence || 0) + (x.validation?.valid ? 30 : 0) + ((x.validation?.srValid || x.validation?.erValid) ? 25 : 0) + (!x.nameInfo?.uncertainName ? 12 : 0);
            return s(a) > s(b);
        };

        for (const res of perFileResults) {
            for (const b of res.batters) {
                const key = CricketTableParser.normalizePlayerKey(b.nameInfo?.name);
                if (!key) continue;
                if (existingBatKeys.has(key)) { skippedExistingDups++; continue; }
                if (seenBat.has(key)) {
                    const idx = seenBat.get(key);
                    if (isBetter(b, mergedBatters[idx])) mergedBatters[idx] = b;
                } else {
                    seenBat.set(key, mergedBatters.length);
                    mergedBatters.push(b);
                }
            }
            for (const bw of res.bowlers) {
                const key = CricketTableParser.normalizePlayerKey(bw.nameInfo?.name);
                if (!key) continue;
                if (existingBowlKeys.has(key)) { skippedExistingDups++; continue; }
                if (seenBowl.has(key)) {
                    const idx = seenBowl.get(key);
                    if (isBetter(bw, mergedBowlers[idx])) mergedBowlers[idx] = bw;
                } else {
                    seenBowl.set(key, mergedBowlers.length);
                    mergedBowlers.push(bw);
                }
            }
        }

        const globalDismissals = new Map();
        for (const b of mergedBatters) {
            if (b.dismissal?.dismissedBy) {
                const bk = CricketTableParser.normalizePlayerKey(b.dismissal.dismissedBy);
                if (bk) {
                    if (!globalDismissals.has(bk)) globalDismissals.set(bk, []);
                    if (!globalDismissals.get(bk).includes(b.nameInfo.name)) globalDismissals.get(bk).push(b.nameInfo.name);
                }
            }
        }
        for (const bw of mergedBowlers) {
            const bk = CricketTableParser.normalizePlayerKey(bw.nameInfo.name);
            const vList = globalDismissals.get(bk);
            if (vList && vList.length > 0) bw.dismissals = [...new Set([...(bw.dismissals || []), ...vList])];
        }

        const allRows = [...mergedBatters, ...mergedBowlers];
        return {
            batters: mergedBatters,
            bowlers: mergedBowlers,
            summary: {
                totalBatters: mergedBatters.length,
                totalBowlers: mergedBowlers.length,
                highCount: allRows.filter(r => r.tier === 'high').length,
                mediumCount: allRows.filter(r => r.tier === 'medium').length,
                lowCount: allRows.filter(r => r.tier === 'low').length,
                skippedExistingDups,
                allHighConfidence: allRows.length > 0 && allRows.every(r => r.tier === 'high' && r.validation?.valid && !r.nameInfo?.uncertainName)
            },
            metadata: perFileResults.reduce((acc, r) => ({
                extrasRuns: acc.extrasRuns ?? r.metadata?.extrasRuns ?? null,
                totalRuns: acc.totalRuns ?? r.metadata?.totalRuns ?? null,
                totalWkts: acc.totalWkts ?? r.metadata?.totalWkts ?? null,
                totalOvers: acc.totalOvers ?? r.metadata?.totalOvers ?? null
            }), {}),
            inningsWarnings: [...new Set(perFileResults.flatMap(r => r.inningsWarnings || []))],
            debugFiles: perFileResults.map(r => r.debugInfo)
        };
    }

    return {
        scanSingleScreenshot,
        scanScreenshots,
        getOfflineStatus: OfflineOcrEngine.getOfflineOcrStatus,
        downloadOfflinePack: OfflineOcrEngine.downloadOfflineOcrPack,
        terminateWorker: OfflineOcrEngine.terminateWorker,
        mapToPitchStatsSchema: CricketTableParser.mapToPitchStatsSchema
    };
})();
