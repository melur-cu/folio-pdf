<p align="center"><img src="docs/icon.png" width="96" alt=""></p>

<h1 align="center">Folio PDF</h1>

<p align="center">PDF tools that run entirely in your browser. Nothing is uploaded.<br>For Chrome, Edge, Brave and Firefox.</p>

<p align="center"><a href="https://github.com/melur-cu/folio-pdf/actions/workflows/ci.yml"><img src="https://github.com/melur-cu/folio-pdf/actions/workflows/ci.yml/badge.svg" alt="CI"></a></p>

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
npx playwright install chromium   # once
npm test
```

Branded Google Chrome no longer loads unpacked extensions from the command line, so the tests use Playwright's Chromium. To use another Chromium-based build, set `CHROME_PATH`.

The test builds the Chrome extension, loads it into Chrome, runs every tool through the real interface and checks each downloaded file: page counts, page text, rotation and encryption. It generates its own sample PDFs, then chains tools together: pages to images, images to a "scanned" PDF, OCR on that scan, and protect followed by unlock.

```bash
npm run lint:firefox   # Mozilla's add-on validator
```

## Reporting problems

If a tool fails unexpectedly, the error message has a **Report this problem** button. A **Report a problem** link is also at the bottom of every page.

The report shows exactly what will be shared before anything happens: the Folio version, browser and operating system, which tool was open, the error and a short code trace. File names, folder paths and file contents are removed. Clicking **Open GitHub issue** opens a pre-filled issue in a new tab, and nothing is sent unless you submit it there. Folio itself never makes network requests, and its security policy blocks them.

Errors are kept in a small local log (the last 20) so a report can include earlier failures. **Clear error log** in the report window empties it.

## CI/CD

| Workflow | When | What it does |
|---|---|---|
| [CI](.github/workflows/ci.yml) | Every push to `main` and every pull request | Checks bundled libraries match `package.json`, builds both packages, runs Mozilla's add-on linter, runs the end-to-end tests in Chromium, and uploads the built `.zip` and `.xpi` as artifacts |
| [Release](.github/workflows/release.yml) | Pushing a tag like `v1.3.0` | Runs CI, checks the tag matches `package.json`, builds, and publishes a GitHub release with both packages attached |
| [Dependabot](.github/dependabot.yml) | Weekly | Opens pull requests for library and action updates. A library bump fails CI until `npm run vendor` is run and `src/lib` is committed, so new library code is never shipped untested |

### Making a release

On github.com: **Releases → Draft a new release**, type a new tag such as `v1.3.0` (it must match `version` in `package.json`), target `main`, and click **Publish release**. The workflow builds and tests, then attaches both packages to that release within a few minutes.

Or from the command line:

```bash
npm version 1.3.1 --no-git-tag-version   # or edit "version" in package.json
git commit -am "Release 1.3.1"
git tag v1.3.1
git push origin main v1.3.1
```

### Optional: publish to the stores automatically

The release workflow has two steps that stay off until you add repository secrets (Settings → Secrets and variables → Actions):

- **Firefox signing:** add `AMO_JWT_ISSUER` and `AMO_JWT_SECRET` (from addons.mozilla.org → Developer Hub → Manage API Keys). Each release then also includes a Mozilla-signed `folio-pdf-firefox-signed.xpi` that installs permanently in regular Firefox.
- **Chrome Web Store:** add `CWS_EXTENSION_ID`, `CWS_CLIENT_ID`, `CWS_CLIENT_SECRET` and `CWS_REFRESH_TOKEN`. The extension must already exist in the Chrome Web Store dashboard, because the first upload is manual; after that, each release uploads the new version.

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
