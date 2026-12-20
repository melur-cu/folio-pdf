<p align="center"><img src="docs/icon.png" width="96" alt=""></p>

<h1 align="center">Folio PDF</h1>

<p align="center">PDF tools that run entirely in your browser. Nothing is uploaded.<br>For Chrome, Edge, Brave and Firefox.</p>

![Folio PDF home screen](docs/screenshot-home.png)

Folio is a browser extension with 14 everyday PDF tools: merge, split, compress, OCR and more. All processing happens inside the extension tab using WebAssembly and JavaScript. There is no server. The extension's content security policy blocks every outside connection, so files cannot leave your computer, and everything keeps working offline.

## Tools

| Group | Tool | What it does |
|---|---|---|
| Combine and split | **Merge PDF** | Join several PDFs; drag to set the order |
| | **Split PDF** | By page ranges, every N pages, or one file per page |
| | **Extract pages** | Click pages or type ranges; one PDF or one file per page |
| | **Remove pages** | Click the pages to delete |
| Arrange pages | **Organize PDF** | Drag pages into a new order, turn single pages, remove or restore them |
| | **Rotate PDF** | Left, right or upside down; all or chosen pages; many files at once |
| Shrink and convert | **Compress PDF** | Light, Recommended or Strong. Re-encodes photos; text stays selectable |
| | **Images to PDF** | JPG, PNG, WebP, GIF, BMP. Fixes sideways phone photos. Fit, A4 or Letter |
| | **OCR PDF** | Makes scans searchable and copyable with an invisible text layer. Detects sideways pages. English, Spanish, French, German, Portuguese, Italian |
| | **PDF to images** | JPG or PNG at 72, 150 or 300 dpi |
| Add to pages | **Page numbers** | 6 positions, 4 formats, custom start, skip the cover |
| | **Watermark** | Centered or repeated, diagonal or straight, any colour, opacity, any language |
| Passwords | **Protect PDF** | AES-256 password with print, copy and edit permissions |
| | **Unlock PDF** | Removes the password (you need it to open the file) and restrictions |

Password-protected PDFs work in every tool; the file asks for its password.

![Organize PDF](docs/screenshot-organize.png)

## Install

### Chrome, Edge, Brave, Opera

1. Download `folio-pdf-chrome.zip` from [Releases](../../releases), or build it (see below), and unzip it.
2. Open `chrome://extensions` (in Edge, `edge://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and choose the unzipped folder.
4. Click the Folio icon in the toolbar.

### Firefox (140 or newer)

Firefox only installs add-ons permanently once Mozilla has signed them.

- **Try it now:** open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…** and pick `folio-pdf-firefox.xpi`. It stays until Firefox restarts.
- **Keep it:** upload the .xpi at [addons.mozilla.org](https://addons.mozilla.org/developers/) → Submit a New Add-on → **On your own**. Mozilla signs it automatically (it stays unlisted), then drag the signed file into Firefox.
- **Developer Edition, Nightly or ESR:** set `xpinstall.signatures.required` to `false` in `about:config` and drag in the unsigned .xpi.

## Build from source

Requires Node.js 20 or newer.

```bash
npm install
npm run build          # dist/chrome, dist/firefox, dist/folio-pdf-chrome.zip, dist/folio-pdf-firefox.xpi
npm run build:chrome   # one browser only
npm run build:firefox
```

The browser builds share all code in `src/`. Only the manifest differs:

```
src/                 app (HTML, CSS, JS), background script, icons, fonts, vendored libraries
platform/chrome/     Chrome manifest (service worker background)
platform/firefox/    Firefox manifest (background script, gecko id)
scripts/build.mjs    copies src + the platform manifest into dist/ and packs it
scripts/vendor.mjs   refreshes src/lib from node_modules
tests/e2e.mjs        end-to-end test in real Chrome
```

The version number comes from `package.json` and is written into both manifests at build time.

### Updating libraries

Third-party libraries are committed in `src/lib` so a build needs no network. To update one, change its version in `package.json`, then:

```bash
npm install
npm run vendor
npm test
```

## Tests

```bash
npx playwright install chromium   # once, or set CHROME_PATH to an installed Chrome
npm test
```

The test builds the Chrome extension, loads it into Chrome, runs every tool through the real interface and checks each downloaded file: page counts, page text, rotation and encryption. It generates its own sample PDFs, then chains tools together: pages to images, images to a "scanned" PDF, OCR on that scan, and protect followed by unlock.

```bash
npm run lint:firefox   # Mozilla's add-on validator
```

## How it works

- Editing and writing PDFs: [@cantoo/pdf-lib](https://github.com/cantoo-scribe/pdf-lib), a pdf-lib fork with encryption
- Previews and rendering pages to images: [PDF.js](https://github.com/mozilla/pdf.js)
- OCR: [Tesseract.js](https://github.com/naptha/tesseract.js) (LSTM engine, `best_int` language data)
- ZIP output: [JSZip](https://github.com/Stuk/jszip)

The extension requests no permissions. All code is bundled, with no remote code, as Manifest V3 requires.

## Limitations

- No Word, Excel or PowerPoint conversion. That needs an office engine such as LibreOffice, which can't run inside an extension.
- Compression works on embedded photos. Text-only or vector-heavy PDFs shrink only a little.
- OCR's invisible text uses a built-in Latin font. Other Latin-alphabet languages can be added by dropping `xxx.traineddata.gz` into `src/lib/ocr/lang/` and adding the language to the list in `src/app.js`. Other scripts (Cyrillic, CJK, Arabic) need extra font work.

## License

MIT, see [LICENSE](LICENSE). Bundled libraries keep their own licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
