// Copies third-party libraries from node_modules into src/lib and src/fonts.
// Run after changing versions in package.json:  npm install && npm run vendor
import { cpSync, rmSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const nm = (p) => join(root, "node_modules", p);
const lib = join(root, "src", "lib");
const cp = (from, to) => { mkdirSync(dirname(to), { recursive: true }); cpSync(from, to, { recursive: true }); };

rmSync(lib, { recursive: true, force: true });

// pdf-lib fork with encryption support
cp(nm("@cantoo/pdf-lib/dist/pdf-lib.min.js"), join(lib, "pdf-lib.min.js"));
cp(nm("@cantoo/pdf-lib/LICENSE.md"), join(lib, "pdf-lib-LICENSE.md"));

// JSZip
cp(nm("jszip/dist/jszip.min.js"), join(lib, "jszip.min.js"));
cp(nm("jszip/LICENSE.markdown"), join(lib, "jszip-LICENSE.md"));

// PDF.js (legacy build for wider browser support). Renamed .mjs -> .js so every browser serves it as JavaScript.
const pdfjs = join(lib, "pdfjs");
cp(nm("pdfjs-dist/legacy/build/pdf.min.mjs"), join(pdfjs, "pdf.min.js"));
cp(nm("pdfjs-dist/legacy/build/pdf.worker.min.mjs"), join(pdfjs, "pdf.worker.min.js"));
for (const d of ["cmaps", "standard_fonts", "iccs"]) cp(nm(`pdfjs-dist/${d}`), join(pdfjs, d));
for (const f of ["jbig2.wasm", "openjpeg.wasm", "qcms_bg.wasm", "jbig2_nowasm_fallback.js", "openjpeg_nowasm_fallback.js",
  "LICENSE_JBIG2", "LICENSE_OPENJPEG", "LICENSE_PDFJS_JBIG2", "LICENSE_PDFJS_OPENJPEG", "LICENSE_PDFJS_QCMS", "LICENSE_QCMS"]) {
  cp(nm(`pdfjs-dist/wasm/${f}`), join(pdfjs, "wasm", f));
}
cp(nm("pdfjs-dist/LICENSE"), join(pdfjs, "LICENSE"));

// Tesseract.js OCR (LSTM engine only) + language data
const ocr = join(lib, "ocr");
cp(nm("tesseract.js/dist/tesseract.min.js"), join(ocr, "tesseract.min.js"));
cp(nm("tesseract.js/dist/worker.min.js"), join(ocr, "worker.min.js"));
cp(nm("tesseract.js/LICENSE.md"), join(ocr, "LICENSE-tesseract.js.md"));
for (const v of ["lstm", "simd-lstm", "relaxedsimd-lstm"]) cp(nm(`tesseract.js-core/tesseract-core-${v}.wasm.js`), join(ocr, "core", `tesseract-core-${v}.wasm.js`));
cp(nm("tesseract.js-core/LICENSE"), join(ocr, "core", "LICENSE"));
for (const l of ["eng", "spa", "fra", "deu", "por", "ita"]) cp(nm(`@tesseract.js-data/${l}/4.0.0_best_int/${l}.traineddata.gz`), join(ocr, "lang", `${l}.traineddata.gz`));

// Font
const fonts = join(root, "src", "fonts");
for (const f of ["schibsted-grotesk-latin-wght-normal.woff2", "schibsted-grotesk-latin-ext-wght-normal.woff2"]) {
  cp(nm(`@fontsource-variable/schibsted-grotesk/files/${f}`), join(fonts, f));
}
cp(nm("@fontsource-variable/schibsted-grotesk/LICENSE"), join(fonts, "OFL.txt"));

console.log("Vendored libraries into src/lib and src/fonts.");
