// Copies the text-recognition engine (tesseract.js) and its Arabic + English data into public/ocr,
// so the app never needs an outside site to recognise scanned pages.
import { cpSync, mkdirSync, existsSync } from 'node:fs';
const out = 'public/ocr';
mkdirSync(`${out}/core`, { recursive: true });
mkdirSync(`${out}/lang`, { recursive: true });
cpSync('node_modules/tesseract.js/dist/worker.min.js', `${out}/worker.min.js`);
for (const f of ['tesseract-core-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js', 'tesseract-core-relaxedsimd-lstm.wasm.js', 'tesseract-core-lstm.js', 'tesseract-core-simd-lstm.js', 'tesseract-core-relaxedsimd-lstm.js', 'tesseract-core-lstm.wasm', 'tesseract-core-simd-lstm.wasm', 'tesseract-core-relaxedsimd-lstm.wasm']) {
  const src = `node_modules/tesseract.js-core/${f}`;
  if (existsSync(src)) cpSync(src, `${out}/core/${f}`);
}
for (const l of ['ara', 'eng']) cpSync(`node_modules/@tesseract.js-data/${l}/4.0.0_best_int/${l}.traineddata.gz`, `${out}/lang/${l}.traineddata.gz`);
console.log('OCR files copied to', out);
