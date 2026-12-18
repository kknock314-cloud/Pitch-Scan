/**
 * PitchStats Pro — Cricket Scorecard Image Processing & Computer Vision Module
 * 100% Client-Side, Offline Pure-JS Canvas + TypedArray CV Pipeline
 *
 * Implements:
 * - Resolution enhancement (adaptive bicubic upscaling up to 3.0x)
 * - Automatic dark / light theme detection & chroma-safe ink normalization
 * - Noise reduction (fast 3x3 median filter for compressed/noisy screenshots)
 * - Unsharp-mask sharpening
 * - Bradley-Roth integral-image local adaptive thresholding (O(W*H))
 * - Otsu auto-thresholding for compressed/blurred pass
 * - Projection-profile text & table region detection (replaces blind hardcoded crops)
 * - 3x targeted row-region re-cropping for medium/low-confidence retry passes
 */

export const OcrImageProcessor = (() => {
    async function decodeImageSource(input) {
        if (!input) throw new Error('No image input provided');
        if (input instanceof HTMLCanvasElement || input instanceof HTMLImageElement) {
            return { source: input, closable: false };
        }
        if (typeof ImageBitmap !== 'undefined' && input instanceof ImageBitmap) {
            return { source: input, closable: false };
        }
        if (typeof createImageBitmap === 'function') {
            try {
                const bmp = await createImageBitmap(input);
                return { source: bmp, closable: true };
            } catch (e) {}
        }
        return new Promise((resolve, reject) => {
            const url = URL.createObjectURL(input);
            const img = new Image();
            img.onload = () => {
                URL.revokeObjectURL(url);
                resolve({ source: img, closable: false });
            };
            img.onerror = () => {
                URL.revokeObjectURL(url);
                reject(new Error('Failed to decode screenshot image'));
            };
            img.src = url;
        });
    }

    function getSourceDimensions(source) {
        const w = source.width || source.naturalWidth || 0;
        const h = source.height || source.naturalHeight || 0;
        if (!w || !h) throw new Error('Invalid image dimensions');
        return { width: w, height: h };
    }

    function analyzeImageCharacteristics(source) {
        const { width, height } = getSourceDimensions(source);
        const probeW = Math.min(320, width);
        const probeH = Math.max(1, Math.round((height / width) * probeW));
        const cv = document.createElement('canvas');
        cv.width = probeW;
        cv.height = probeH;
        const ctx = cv.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(source, 0, 0, probeW, probeH);
        const data = ctx.getImageData(0, 0, probeW, probeH).data;

        const hist = new Uint32Array(256);
        let sumLum = 0;
        let darkPixels = 0;
        let brightPixels = 0;
        const total = probeW * probeH;

        for (let i = 0; i < data.length; i += 4) {
            const lum = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
            hist[lum]++;
            sumLum += lum;
            if (lum < 95) darkPixels++;
            else if (lum > 165) brightPixels++;
        }

        const percentile = (p) => {
            const target = Math.floor(total * p);
            let acc = 0;
            for (let v = 0; v < 256; v++) {
                acc += hist[v];
                if (acc >= target) return v;
            }
            return 255;
        };

        const p05 = percentile(0.05);
        const p50 = percentile(0.50);
        const p95 = percentile(0.95);
        const meanLum = sumLum / Math.max(1, total);
        const darkRatio = darkPixels / Math.max(1, total);
        const brightRatio = brightPixels / Math.max(1, total);

        const gray = new Float32Array(total);
        for (let i = 0, p = 0; i < data.length; i += 4, p++) {
            gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        }
        let lapSum = 0, lapSq = 0, lapCount = 0;
        for (let y = 1; y < probeH - 1; y++) {
            const row = y * probeW;
            for (let x = 1; x < probeW - 1; x++) {
                const idx = row + x;
                const lap = (4 * gray[idx]) - gray[idx - 1] - gray[idx + 1] - gray[idx - probeW] - gray[idx + probeW];
                lapSum += lap;
                lapSq += lap * lap;
                lapCount++;
            }
        }
        const lapMean = lapSum / Math.max(1, lapCount);
        const lapVar = Math.max(0, (lapSq / Math.max(1, lapCount)) - (lapMean * lapMean));

        const isDarkTheme = p50 < 118 || (darkRatio > 0.54 && meanLum < 126);
        const isLowContrast = (p95 - p05) < 105;
        const isBlurry = lapVar < 500;

        cv.width = cv.height = 0;
        return {
            width,
            height,
            aspectRatio: +(height / Math.max(1, width)).toFixed(2),
            meanLum: Math.round(meanLum),
            p05,
            p50,
            p95,
            darkRatio: +darkRatio.toFixed(3),
            brightRatio: +brightRatio.toFixed(3),
            theme: isDarkTheme ? 'dark' : 'light',
            isDarkTheme,
            isLowContrast,
            isBlurry,
            sharpnessScore: Math.round(lapVar)
        };
    }

    function toNormalizedInkGray(rgba, width, height, isDarkTheme) {
        const len = width * height;
        const gray = new Uint8Array(len);

        for (let i = 0, p = 0; p < len; i += 4, p++) {
            const r = rgba[i];
            const g = rgba[i + 1];
            const b = rgba[i + 2];
            const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
            const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
            const lum = 0.299 * r + 0.587 * g + 0.114 * b;

            if (isDarkTheme) {
                const fgStrength = Math.max(lum, maxC * 0.88);
                gray[p] = Math.max(0, Math.min(255, Math.round(255 - fgStrength)));
            } else {
                const chroma = maxC - minC;
                const inkVal = chroma > 38 ? Math.min(lum, minC * 0.72 + lum * 0.28) : lum;
                gray[p] = Math.max(0, Math.min(255, Math.round(inkVal)));
            }
        }
        return gray;
    }

    function contrastStretch(gray, lowPct = 0.02, highPct = 0.98) {
        const hist = new Uint32Array(256);
        const len = gray.length;
        for (let i = 0; i < len; i++) hist[gray[i]]++;

        let lo = 0, hi = 255, acc = 0;
        const loTarget = Math.floor(len * lowPct);
        const hiTarget = Math.floor(len * highPct);

        for (let v = 0; v < 256; v++) {
            acc += hist[v];
            if (acc >= loTarget) { lo = v; break; }
        }
        acc = 0;
        for (let v = 0; v < 256; v++) {
            acc += hist[v];
            if (acc >= hiTarget) { hi = v; break; }
        }

        const out = new Uint8Array(len);
        const span = Math.max(12, hi - lo);
        const invSpan = 255 / span;
        for (let i = 0; i < len; i++) {
            const v = (gray[i] - lo) * invSpan;
            out[i] = v <= 0 ? 0 : (v >= 255 ? 255 : Math.round(v));
        }
        return out;
    }

    function medianFilter3x3(gray, width, height) {
        const out = new Uint8Array(gray.length);
        const win = new Uint8Array(9);

        for (let y = 0; y < height; y++) {
            const y0 = y > 0 ? y - 1 : 0;
            const y2 = y < height - 1 ? y + 1 : height - 1;
            const row0 = y0 * width;
            const row1 = y * width;
            const row2 = y2 * width;

            for (let x = 0; x < width; x++) {
                const x0 = x > 0 ? x - 1 : 0;
                const x2 = x < width - 1 ? x + 1 : width - 1;

                win[0] = gray[row0 + x0]; win[1] = gray[row0 + x]; win[2] = gray[row0 + x2];
                win[3] = gray[row1 + x0]; win[4] = gray[row1 + x]; win[5] = gray[row1 + x2];
                win[6] = gray[row2 + x0]; win[7] = gray[row2 + x]; win[8] = gray[row2 + x2];

                for (let i = 1; i < 9; i++) {
                    const key = win[i];
                    let j = i - 1;
                    while (j >= 0 && win[j] > key) {
                        win[j + 1] = win[j];
                        j--;
                    }
                    win[j + 1] = key;
                }
                out[row1 + x] = win[4];
            }
        }
        return out;
    }

    function unsharpMask(gray, width, height, amount = 0.85) {
        const out = new Uint8Array(gray.length);
        for (let y = 0; y < height; y++) {
            const y0 = y > 0 ? y - 1 : 0;
            const y2 = y < height - 1 ? y + 1 : height - 1;
            const r0 = y0 * width;
            const r1 = y * width;
            const r2 = y2 * width;

            for (let x = 0; x < width; x++) {
                const x0 = x > 0 ? x - 1 : 0;
                const x2 = x < width - 1 ? x + 1 : width - 1;
                const blur = (
                    gray[r0 + x0] + 2 * gray[r0 + x] + gray[r0 + x2] +
                    2 * gray[r1 + x0] + 4 * gray[r1 + x] + 2 * gray[r1 + x2] +
                    gray[r2 + x0] + 2 * gray[r2 + x] + gray[r2 + x2]
                ) * 0.0625;
                const center = gray[r1 + x];
                const sharp = center + amount * (center - blur);
                out[r1 + x] = sharp <= 0 ? 0 : (sharp >= 255 ? 255 : Math.round(sharp));
            }
        }
        return out;
    }

    function adaptiveThresholdBradley(gray, width, height, windowRadius = 15, tPercent = 12, softMode = true) {
        const integral = new Float64Array((width + 1) * (height + 1));
        const stride = width + 1;

        for (let y = 0; y < height; y++) {
            let rowSum = 0;
            const srcRow = y * width;
            const dstRow = (y + 1) * stride;
            const prevRow = y * stride;
            for (let x = 0; x < width; x++) {
                rowSum += gray[srcRow + x];
                integral[dstRow + x + 1] = integral[prevRow + x + 1] + rowSum;
            }
        }

        const out = new Uint8Array(width * height);
        const factor = (100 - tPercent) / 100;

        for (let y = 0; y < height; y++) {
            const y1 = Math.max(0, y - windowRadius);
            const y2 = Math.min(height - 1, y + windowRadius);
            const r1 = y1 * stride;
            const r2 = (y2 + 1) * stride;
            const dstRow = y * width;

            for (let x = 0; x < width; x++) {
                const x1 = Math.max(0, x - windowRadius);
                const x2 = Math.min(width - 1, x + windowRadius);
                const area = (x2 - x1 + 1) * (y2 - y1 + 1);
                const sum = integral[r2 + x2 + 1] - integral[r1 + x2 + 1] - integral[r2 + x1] + integral[r1 + x1];
                const localMean = sum / area;
                const val = gray[dstRow + x];

                if (softMode) {
                    const thresh = localMean * factor;
                    if (val < thresh - 10) {
                        out[dstRow + x] = 0;
                    } else if (val > thresh + 14) {
                        out[dstRow + x] = 255;
                    } else {
                        const ratio = (val - (thresh - 10)) / 24;
                        out[dstRow + x] = Math.max(0, Math.min(255, Math.round(ratio * 255)));
                    }
                } else {
                    out[dstRow + x] = val < localMean * factor ? 0 : 255;
                }
            }
        }
        return out;
    }

    function computeOtsuThreshold(gray) {
        const hist = new Uint32Array(256);
        const total = gray.length;
        for (let i = 0; i < total; i++) hist[gray[i]]++;

        let sumAll = 0;
        for (let i = 0; i < 256; i++) sumAll += i * hist[i];

        let sumB = 0, wB = 0, maxVar = -1, bestT = 160;
        for (let t = 0; t < 256; t++) {
            wB += hist[t];
            if (wB === 0) continue;
            const wF = total - wB;
            if (wF === 0) break;
            sumB += t * hist[t];
            const mB = sumB / wB;
            const mF = (sumAll - sumB) / wF;
            const between = wB * wF * (mB - mF) * (mB - mF);
            if (between > maxVar) {
                maxVar = between;
                bestT = t;
            }
        }
        return bestT;
    }

    function detectLayoutRegions(source, characteristics) {
        const { width, height } = characteristics;
        const workW = Math.min(640, width);
        const workH = Math.max(1, Math.round((height / width) * workW));

        const cv = document.createElement('canvas');
        cv.width = workW;
        cv.height = workH;
        const ctx = cv.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(source, 0, 0, workW, workH);
        const rgba = ctx.getImageData(0, 0, workW, workH).data;
        const gray = contrastStretch(toNormalizedInkGray(rgba, workW, workH, characteristics.isDarkTheme));

        const rowEdge = new Float32Array(workH);
        const rowDark = new Float32Array(workH);
        for (let y = 0; y < workH; y++) {
            const off = y * workW;
            let edgeSum = 0, darkSum = 0;
            for (let x = 1; x < workW - 1; x++) {
                const v = gray[off + x];
                if (v < 155) darkSum++;
                if (Math.abs(gray[off + x + 1] - gray[off + x - 1]) > 28) edgeSum++;
            }
            rowEdge[y] = edgeSum / workW;
            rowDark[y] = darkSum / workW;
        }

        const rowBands = [];
        const dividerYs = [];
        let inBand = false, bandStart = 0;

        for (let y = 0; y < workH; y++) {
            if (rowDark[y] > 0.65 && rowEdge[y] < 0.04) {
                dividerYs.push(Math.round((y / workH) * height));
            }
            const hasText = rowEdge[y] >= 0.018 && rowDark[y] < 0.85;
            if (hasText && !inBand) {
                inBand = true;
                bandStart = y;
            } else if (!hasText && inBand) {
                if (y - bandStart >= 4) {
                    rowBands.push({
                        y0: Math.round((bandStart / workH) * height),
                        y1: Math.round((y / workH) * height)
                    });
                }
                inBand = false;
            }
        }
        if (inBand && workH - bandStart >= 4) {
            rowBands.push({ y0: Math.round((bandStart / workH) * height), y1: height });
        }

        const isTallPhone = (height / Math.max(1, width)) >= 1.85;
        let cropTopPx = 0;
        let cropBottomPx = height;

        if (isTallPhone) {
            const statusLimit = Math.round(height * 0.045);
            const navLimit = Math.round(height * 0.965);
            const firstContentBand = rowBands.find(b => b.y0 >= statusLimit);
            cropTopPx = (firstContentBand && firstContentBand.y0 > statusLimit)
                ? Math.max(0, firstContentBand.y0 - Math.round(height * 0.012))
                : statusLimit;
            const lastContentBand = [...rowBands].reverse().find(b => b.y1 <= navLimit);
            if (lastContentBand && lastContentBand.y1 < navLimit) {
                cropBottomPx = Math.min(height, lastContentBand.y1 + Math.round(height * 0.015));
            }
        } else if (rowBands.length > 0) {
            cropTopPx = Math.max(0, rowBands[0].y0 - Math.round(height * 0.02));
            cropBottomPx = Math.min(height, rowBands[rowBands.length - 1].y1 + Math.round(height * 0.02));
        }

        if (cropBottomPx - cropTopPx < height * 0.45) {
            cropTopPx = isTallPhone ? Math.round(height * 0.04) : 0;
            cropBottomPx = height;
        }

        const colActivity = new Float32Array(workW);
        const yMinW = Math.floor((cropTopPx / height) * workH);
        const yMaxW = Math.ceil((cropBottomPx / height) * workH);
        const spanH = Math.max(1, yMaxW - yMinW);
        for (let y = yMinW; y < yMaxW; y++) {
            const off = y * workW;
            for (let x = 1; x < workW - 1; x++) {
                if (Math.abs(gray[off + x + 1] - gray[off + x - 1]) > 26) colActivity[x] += 1;
            }
        }
        const columnGutters = [];
        let inGutter = false, gStart = 0;
        for (let x = Math.round(workW * 0.25); x < Math.round(workW * 0.96); x++) {
            const act = colActivity[x] / spanH;
            if (act < 0.015 && !inGutter) {
                inGutter = true; gStart = x;
            } else if (act >= 0.015 && inGutter) {
                if (x - gStart >= 4) {
                    columnGutters.push(Math.round(((gStart + x) * 0.5 / workW) * width));
                }
                inGutter = false;
            }
        }

        cv.width = cv.height = 0;
        return {
            cropRect: { x: 0, y: cropTopPx, width, height: Math.max(1, cropBottomPx - cropTopPx) },
            rowBandCount: rowBands.length,
            rowBands,
            dividerYs,
            columnGutters
        };
    }

    function writeGrayToCanvas(gray, width, height, borderPx = 12) {
        const cv = document.createElement('canvas');
        cv.width = width + borderPx * 2;
        cv.height = height + borderPx * 2;
        const ctx = cv.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, cv.width, cv.height);

        const imgData = ctx.createImageData(width, height);
        const d = imgData.data;
        for (let i = 0, p = 0; p < gray.length; i += 4, p++) {
            const v = gray[p];
            d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = 255;
        }
        ctx.putImageData(imgData, borderPx, borderPx);
        return cv;
    }

    function renderPreprocessedPass(source, characteristics, cropRect, preset = 'adaptive_crisp') {
        const idealScale = cropRect.width < 600
            ? 3.0
            : (cropRect.width < 950 ? 2.4 : (cropRect.width < 1350 ? 1.9 : 1.5));
        const scale = Math.min(
            idealScale,
            2400 / Math.max(1, cropRect.width),
            4200 / Math.max(1, cropRect.height)
        );

        const outW = Math.max(1, Math.round(cropRect.width * scale));
        const outH = Math.max(1, Math.round(cropRect.height * scale));

        const workCv = document.createElement('canvas');
        workCv.width = outW;
        workCv.height = outH;
        const ctx = workCv.getContext('2d', { willReadFrequently: true });
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(source, cropRect.x, cropRect.y, cropRect.width, cropRect.height, 0, 0, outW, outH);

        const rgba = ctx.getImageData(0, 0, outW, outH).data;
        workCv.width = workCv.height = 0;

        let gray = toNormalizedInkGray(rgba, outW, outH, characteristics.isDarkTheme);
        const radius = Math.max(11, Math.min(31, Math.round(outW / 58)));

        if (preset === 'denoised_otsu') {
            gray = medianFilter3x3(gray, outW, outH);
            gray = contrastStretch(gray, 0.015, 0.985);
            gray = unsharpMask(gray, outW, outH, 0.75);
            const otsuT = computeOtsuThreshold(gray);
            const out = new Uint8Array(gray.length);
            for (let i = 0; i < gray.length; i++) {
                const v = gray[i];
                if (v < otsuT - 14) out[i] = 0;
                else if (v > otsuT + 14) out[i] = 255;
                else out[i] = Math.round(((v - (otsuT - 14)) / 28) * 255);
            }
            gray = out;
        } else if (preset === 'contrast_grayscale') {
            if (characteristics.isBlurry) gray = unsharpMask(gray, outW, outH, 1.15);
            gray = contrastStretch(gray, 0.02, 0.98);
            gray = unsharpMask(gray, outW, outH, 0.55);
        } else {
            if (characteristics.isBlurry) gray = unsharpMask(gray, outW, outH, 1.05);
            gray = contrastStretch(gray, 0.015, 0.985);
            gray = unsharpMask(gray, outW, outH, 0.65);
            gray = adaptiveThresholdBradley(gray, outW, outH, radius, characteristics.isLowContrast ? 8 : 11, true);
        }

        const borderPx = 14;
        const finalCanvas = writeGrayToCanvas(gray, outW, outH, borderPx);
        return { preset, canvas: finalCanvas, scale, borderPx, cropRect, outWidth: outW, outHeight: outH };
    }

    function cropRowRegionForRetry(source, characteristics, passMeta, bboxInPass, preset = 'contrast_grayscale') {
        const { scale, borderPx, cropRect } = passMeta;
        const padY = Math.max(8, Math.round((bboxInPass.y1 - bboxInPass.y0) * 0.28));
        const padX = 16;

        const srcX0 = Math.max(0, Math.floor(cropRect.x + (bboxInPass.x0 - borderPx - padX) / scale));
        const srcY0 = Math.max(0, Math.floor(cropRect.y + (bboxInPass.y0 - borderPx - padY) / scale));
        const srcX1 = Math.min(characteristics.width, Math.ceil(cropRect.x + (bboxInPass.x1 - borderPx + padX) / scale));
        const srcY1 = Math.min(characteristics.height, Math.ceil(cropRect.y + (bboxInPass.y1 - borderPx + padY) / scale));

        const subRect = {
            x: srcX0, y: srcY0,
            width: Math.max(10, srcX1 - srcX0),
            height: Math.max(8, srcY1 - srcY0)
        };

        const retryScale = Math.min(3.4, 2200 / Math.max(1, subRect.width));
        const outW = Math.max(1, Math.round(subRect.width * retryScale));
        const outH = Math.max(1, Math.round(subRect.height * retryScale));

        const workCv = document.createElement('canvas');
        workCv.width = outW; workCv.height = outH;
        const ctx = workCv.getContext('2d', { willReadFrequently: true });
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(source, subRect.x, subRect.y, subRect.width, subRect.height, 0, 0, outW, outH);

        const rgba = ctx.getImageData(0, 0, outW, outH).data;
        workCv.width = workCv.height = 0;

        let gray = toNormalizedInkGray(rgba, outW, outH, characteristics.isDarkTheme);
        if (preset === 'denoised_otsu') {
            gray = medianFilter3x3(gray, outW, outH);
            gray = contrastStretch(gray, 0.01, 0.99);
            gray = unsharpMask(gray, outW, outH, 0.9);
            const otsuT = computeOtsuThreshold(gray);
            const out = new Uint8Array(gray.length);
            for (let i = 0; i < gray.length; i++) out[i] = gray[i] < otsuT ? 0 : 255;
            gray = out;
        } else {
            gray = contrastStretch(gray, 0.015, 0.985);
            gray = unsharpMask(gray, outW, outH, 1.0);
        }

        const retryBorder = 16;
        const canvas = writeGrayToCanvas(gray, outW, outH, retryBorder);
        return { preset, canvas, scale: retryScale, borderPx: retryBorder, cropRect: subRect, outWidth: outW, outHeight: outH };
    }

    function releaseCanvas(passObj) {
        if (passObj && passObj.canvas) {
            passObj.canvas.width = 0;
            passObj.canvas.height = 0;
        }
    }

    return {
        decodeImageSource,
        analyzeImageCharacteristics,
        detectLayoutRegions,
        renderPreprocessedPass,
        cropRowRegionForRetry,
        releaseCanvas,
        toNormalizedInkGray,
        contrastStretch,
        medianFilter3x3,
        unsharpMask,
        adaptiveThresholdBradley,
        computeOtsuThreshold
    };
})();
