/**
 * PitchStats Scanner — Client-Side Image Preprocessing Pipeline
 * Supports crop (normalized percentages), 90° rotation, automatic dark-theme detection
 * & inversion (CREX/Cricbuzz/ESPN dark scorecards), contrast stretching, sharpening,
 * and optional binarization — all in memory with zero permanent image storage.
 */

export async function decodeImageFile(file) {
    if (typeof createImageBitmap === 'function') {
        try {
            return await createImageBitmap(file);
        } catch {
            // Fallback to HTMLImageElement
        }
    }
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
            URL.revokeObjectURL(url);
            resolve(img);
        };
        img.onerror = () => {
            URL.revokeObjectURL(url);
            reject(new Error('Could not decode image file'));
        };
        img.src = url;
    });
}

/**
 * Renders a cropped, rotated, and enhanced canvas for both preview and OCR.
 * @param {HTMLImageElement|ImageBitmap} source
 * @param {Object} opts
 *   - rotation: 0 | 90 | 180 | 270
 *   - crop: { top: 0..45, bottom: 0..45, left: 0..35, right: 0..35 } (percent trimmed from each edge)
 *   - preset: 'auto' | 'dark_ui' | 'light_ui' | 'high_contrast' | 'original'
 *   - contrast: number (-40..80)
 *   - forOcr: boolean (upscales when true for sharper OCR glyphs)
 */
export function renderProcessedCanvas(source, opts = {}) {
    const srcW = source.width || source.naturalWidth || 0;
    const srcH = source.height || source.naturalHeight || 0;
    if (!srcW || !srcH) throw new Error('Invalid image dimensions');

    const rotation = (((Number(opts.rotation) || 0) % 360) + 360) % 360;
    const crop = {
        top: Math.max(0, Math.min(45, Number(opts.crop?.top) || 0)),
        bottom: Math.max(0, Math.min(45, Number(opts.crop?.bottom) || 0)),
        left: Math.max(0, Math.min(35, Number(opts.crop?.left) || 0)),
        right: Math.max(0, Math.min(35, Number(opts.crop?.right) || 0))
    };

    // Step 1: Rotate full image onto temp canvas
    const swapDims = rotation === 90 || rotation === 270;
    const rotW = swapDims ? srcH : srcW;
    const rotH = swapDims ? srcW : srcH;

    const rotCanvas = document.createElement('canvas');
    rotCanvas.width = rotW;
    rotCanvas.height = rotH;
    const rCtx = rotCanvas.getContext('2d');
    rCtx.translate(rotW / 2, rotH / 2);
    rCtx.rotate((rotation * Math.PI) / 180);
    rCtx.drawImage(source, -srcW / 2, -srcH / 2);

    // Step 2: Apply percentage crop
    const sx = Math.round((crop.left / 100) * rotW);
    const sy = Math.round((crop.top / 100) * rotH);
    const sw = Math.max(20, Math.round(rotW * (1 - (crop.left + crop.right) / 100)));
    const sh = Math.max(20, Math.round(rotH * (1 - (crop.top + crop.bottom) / 100)));

    // Step 3: Scale cleanly (upscale small screenshots for OCR, cap preview width for mobile RAM)
    let scale = 1;
    if (opts.forOcr) {
        scale = sw < 900 ? 1.85 : (sw < 1400 ? 1.35 : 1.0);
        const maxDim = 2600;
        if (sw * scale > maxDim) scale = maxDim / sw;
        if (sh * scale > 3800) scale = Math.min(scale, 3800 / sh);
    } else {
        const maxPreviewW = 720;
        if (sw > maxPreviewW) scale = maxPreviewW / sw;
    }

    const outW = Math.max(1, Math.round(sw * scale));
    const outH = Math.max(1, Math.round(sh * scale));

    const outCanvas = document.createElement('canvas');
    outCanvas.width = outW;
    outCanvas.height = outH;
    const ctx = outCanvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(rotCanvas, sx, sy, sw, sh, 0, 0, outW, outH);

    // Release intermediate canvas RAM immediately
    rotCanvas.width = 0;
    rotCanvas.height = 0;

    const preset = opts.preset || 'auto';
    if (preset === 'original') {
        return { canvas: outCanvas, isDarkDetected: false, width: outW, height: outH };
    }

    // Step 4: Pixel enhancement for crisp OCR readability (dark text on clean white background)
    const imgData = ctx.getImageData(0, 0, outW, outH);
    const data = imgData.data;

    // Sample average luminance to auto-detect dark-mode screenshots
    let lumSum = 0;
    let sampleCount = 0;
    const step = Math.max(4, Math.floor(data.length / 4 / 8000)) * 4;
    for (let i = 0; i < data.length; i += step) {
        lumSum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        sampleCount++;
    }
    const avgLum = sampleCount > 0 ? lumSum / sampleCount : 128;
    const isDarkDetected = avgLum < 115;
    const shouldInvert = preset === 'dark_ui' || (preset === 'auto' && isDarkDetected);

    const contrastAdj = Number(opts.contrast ?? 28);
    const contrastFactor = (259 * (contrastAdj + 255)) / (255 * (259 - contrastAdj));

    for (let i = 0; i < data.length; i += 4) {
        let gray = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        if (shouldInvert) gray = 255 - gray;

        let val = contrastFactor * (gray - 128) + 128;
        if (preset === 'high_contrast') {
            val = val > 158 ? 255 : (val < 98 ? 0 : val);
        } else {
            val = Math.max(0, Math.min(255, val));
        }

        data[i] = data[i + 1] = data[i + 2] = val;
        data[i + 3] = 255;
    }

    ctx.putImageData(imgData, 0, 0);
    return { canvas: outCanvas, isDarkDetected, width: outW, height: outH };
}

export function freeCanvas(canvas) {
    if (!canvas) return;
    canvas.width = 0;
    canvas.height = 0;
}
