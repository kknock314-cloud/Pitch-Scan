# Offline OCR Assets (`vendor/ocr/`)

PitchStats Pro's upgraded Cricket OCR Engine runs **100% locally in your browser** using **Tesseract.js v5.1.1 (WASM + LSTM `eng.traineddata.gz`)** with zero cloud OCR APIs.

## Option A — 1-Tap In-App Cache (Zero Setup, Works on Netlify Drop & Mobile)
1. Deploy this project as-is.
2. Open any match → **🏏 Players** → tap **📥 Cache Offline Pack (~12MB)** once while online.
3. The badge turns green (**Offline Ready (Cached Pack)**) — scanning then works completely offline in Airplane Mode.

## Option B — Commit Local Binaries Directly into `vendor/ocr/` (From GitHub Mobile, No PC Needed)
1. Push this project to your GitHub repository.
2. Open the **Actions** tab → select **Bundle Offline OCR Assets** → tap **Run workflow**.
3. GitHub automatically downloads and commits these exact files into `vendor/ocr/`:
   - `vendor/ocr/tesseract.min.js`
   - `vendor/ocr/worker.min.js`
   - `vendor/ocr/tesseract-core-simd-lstm.wasm.js`
   - `vendor/ocr/tesseract-core-lstm.wasm.js`
   - `vendor/ocr/lang-data/eng.traineddata.gz`
4. Or run `bash vendor/ocr/fetch-offline-ocr-assets.sh` locally.
