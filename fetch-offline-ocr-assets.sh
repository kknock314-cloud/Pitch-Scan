#!/usr/bin/env bash
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$DIR/lang-data"
curl -fsSL "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js" -o "$DIR/tesseract.min.js"
curl -fsSL "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js" -o "$DIR/worker.min.js"
curl -fsSL "https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.0/tesseract-core-simd-lstm.wasm.js" -o "$DIR/tesseract-core-simd-lstm.wasm.js"
curl -fsSL "https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.0/tesseract-core-lstm.wasm.js" -o "$DIR/tesseract-core-lstm.wasm.js"
curl -fsSL "https://tessdata.projectnaptha.com/4.0.0_best/eng.traineddata.gz" -o "$DIR/lang-data/eng.traineddata.gz"
ls -lh "$DIR" "$DIR/lang-data"
