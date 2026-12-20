# Third-party software

Folio PDF bundles the following libraries in `src/lib` and `src/fonts`. Each keeps its own license; full license texts are next to the files.

| Component | Version | License | Location |
|---|---|---|---|
| [@cantoo/pdf-lib](https://github.com/cantoo-scribe/pdf-lib) | 2.11.1 | MIT | `src/lib/pdf-lib.min.js`, `src/lib/pdf-lib-LICENSE.md` |
| [PDF.js](https://github.com/mozilla/pdf.js) (pdfjs-dist, legacy build) | 6.2.108 | Apache-2.0 | `src/lib/pdfjs/` |
| PDF.js image decoders (OpenJPEG, JBIG2, QCMS) | bundled with PDF.js | see `src/lib/pdfjs/wasm/LICENSE_*` | `src/lib/pdfjs/wasm/` |
| [Tesseract.js](https://github.com/naptha/tesseract.js) | 7.0.0 | Apache-2.0 | `src/lib/ocr/` |
| [tesseract.js-core](https://github.com/naptha/tesseract.js-core) | 7.0.0 | Apache-2.0 | `src/lib/ocr/core/` |
| Tesseract language data (`best_int`), via @tesseract.js-data | 4.0.0 | Apache-2.0 | `src/lib/ocr/lang/` |
| [JSZip](https://github.com/Stuk/jszip) | 3.10.2 | MIT or GPL-3.0 (used under MIT) | `src/lib/jszip.min.js` |
| [Schibsted Grotesk](https://github.com/schibsted/schibsted-grotesk) | 5.3.1 (Fontsource) | SIL Open Font License 1.1 | `src/fonts/` |
