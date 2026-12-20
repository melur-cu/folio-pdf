// Folio PDF: every operation runs in this tab. No network requests are made (and the
// extension's content security policy blocks them anyway).
import * as pdfjsLib from "./lib/pdfjs/pdf.min.js";
import * as Errors from "./errors.js";

const {
  PDFDocument, StandardFonts, rgb, degrees,
  PDFName, PDFDict, PDFArray, PDFRef, PDFStream, PDFRawStream, PDFNumber,
  decodePDFRawStream,
  pushGraphicsState, popGraphicsState, beginText, endText, setFontAndSize,
  setTextRenderingMode, TextRenderingMode, setTextMatrix, setCharacterSqueeze, showText,
} = window.PDFLib;

const abs = (p) => new URL(p, location.href).href;
pdfjsLib.GlobalWorkerOptions.workerSrc = abs("lib/pdfjs/pdf.worker.min.js");
let sharedWorker = null;
function pdfjsWorker() {
  if (!sharedWorker) sharedWorker = new pdfjsLib.PDFWorker({ name: "folio-pdf" });
  return sharedWorker;
}
const PDFJS_OPTS = {
  cMapUrl: abs("lib/pdfjs/cmaps/"),
  cMapPacked: true,
  standardFontDataUrl: abs("lib/pdfjs/standard_fonts/"),
  wasmUrl: abs("lib/pdfjs/wasm/"),
  iccUrl: abs("lib/pdfjs/iccs/"),
  isEvalSupported: false,
  enableXfa: false,
};

/* =========================================================================
   Small helpers
   ========================================================================= */

const $ = (sel, root = document) => root.querySelector(sel);

// Element builder. Text children are inserted as text, never as HTML.
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "html") node.innerHTML = v; // only ever used with constant strings
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (k === "dataset") Object.assign(node.dataset, v);
    else if (v === true) node.setAttribute(k, "");
    else node.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

class UserError extends Error {}

const tick = () => new Promise((r) => setTimeout(r, 0));

function fmtBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 2 : 1)} MB`;
}

function baseName(name) {
  const b = name.replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|]+/g, "-").trim();
  return b || "document";
}

function plural(n, word, many = word + "s") {
  return `${n} ${n === 1 ? word : many}`;
}

function announce(text) {
  const live = $("#live");
  live.textContent = "";
  setTimeout(() => (live.textContent = text), 30);
}

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
  const n = m ? parseInt(m[1], 16) : 0x777777;
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not encode image"))), type, quality)
  );
}

// Parses "1-3, 5, 8-" into [[1,3],[5,5],[8,max]] (1-based, inclusive).
function parseRanges(text, max) {
  const cleaned = (text || "").trim();
  if (!cleaned) throw new UserError("Type the pages you want, for example 1-3, 5.");
  const out = [];
  for (const raw of cleaned.split(/[,;]+/)) {
    const token = raw.trim().replace(/\s+/g, "");
    if (!token) continue;
    const m = /^(\d*)-(\d*)$/.exec(token) || /^(\d+)$/.exec(token);
    if (!m) throw new UserError(`"${raw.trim()}" isn't a page or range. Use numbers like 4 or 2-6.`);
    let a, b;
    if (m.length === 2) { a = b = +m[1]; }
    else {
      if (m[1] === "" && m[2] === "") throw new UserError(`"${raw.trim()}" needs at least one page number.`);
      a = m[1] === "" ? 1 : +m[1];
      b = m[2] === "" ? max : +m[2];
    }
    if (a < 1 || b < 1) throw new UserError("Page numbers start at 1.");
    if (a > max || b > max) throw new UserError(`Page ${Math.max(a, b)} doesn't exist. This PDF has ${plural(max, "page")}.`);
    if (a > b) throw new UserError(`The range ${a}-${b} runs backwards. Write it as ${b}-${a}.`);
    out.push([a, b]);
  }
  if (!out.length) throw new UserError("Type the pages you want, for example 1-3, 5.");
  return out;
}

function rangesToSet(ranges) {
  const s = new Set();
  for (const [a, b] of ranges) for (let i = a; i <= b; i++) s.add(i - 1);
  return s;
}

// Turns a sorted list of 0-based indices into "1-3, 5".
function indicesToText(indices) {
  const sorted = [...indices].sort((x, y) => x - y);
  const parts = [];
  for (let i = 0; i < sorted.length; i++) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    parts.push(i === j ? `${sorted[i] + 1}` : `${sorted[i] + 1}-${sorted[j] + 1}`);
    i = j;
  }
  return parts.join(", ");
}

/* =========================================================================
   Icons (constant SVG strings)
   ========================================================================= */

const svg = (body, size = 20) =>
  `<svg aria-hidden="true" viewBox="0 0 20 20" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const page = "M5 2.5h6.5L15 6v11.5H5z";
const ICONS = {
  merge: svg(`<path d="M2.5 3.5h5v6h-5zM12.5 3.5h5v6h-5z"/><path d="M5 9.5v2.5h10V9.5M10 12v2.5"/><path d="M7.5 14.5h5v3h-5z"/>`),
  split: svg(`<path d="M7.5 2.5h5v4h-5z"/><path d="M10 6.5V9M5 11.5V9h10v2.5"/><path d="M2.5 11.5h5v6h-5zM12.5 11.5h5v6h-5z"/>`),
  extract: svg(`<path d="${page}"/><path d="M8 11.5h7M12.5 9l2.5 2.5-2.5 2.5"/>`),
  remove: svg(`<path d="${page}"/><path d="M7.5 11.5h5"/>`),
  organize: svg(`<path d="M3 3h5.5v6H3zM11.5 3H17v6h-5.5zM3 11h5.5v6H3zM11.5 11H17v6h-5.5z"/>`),
  rotate: svg(`<path d="M15.5 9.5a5.5 5.5 0 1 1-1.6-3.9"/><path d="M14.5 2.5v3.5H11"/>`),
  compress: svg(`<path d="${page}"/><path d="M10 6.5v3M8.5 8 10 9.5 11.5 8M10 15.5v-3M8.5 14 10 12.5l1.5 1.5"/>`),
  img2pdf: svg(`<path d="M2.5 4.5h8v7h-8z"/><path d="m2.5 10 2.5-2.5 2 2 1.5-1.5 2 2"/><path d="M12 8.5h3.5v9h-7v-3"/>`),
  pdf2img: svg(`<path d="M3 2.5h6l2 2v6H3z"/><path d="M9.5 9.5h8v8h-8z"/><path d="m9.5 15.5 2.5-2.5 2 2 1.5-1.5 2 2"/>`),
  numbers: svg(`<path d="${page}"/><path d="M9 13.5l1.2-.8v3.3M9 16h2.4"/>`),
  watermark: svg(`<path d="${page}"/><path d="m6.5 14 6-6.5"/>`),
  protect: svg(`<rect x="4" y="9" width="12" height="8.5" rx="1.5"/><path d="M6.5 9V6.5a3.5 3.5 0 0 1 7 0V9"/><path d="M10 12.5v2"/>`),
  ocr: svg(`<path d="${page}"/><path d="M7.5 8.5h5M10 8.5v6"/>`),
  unlock: svg(`<rect x="4" y="9" width="12" height="8.5" rx="1.5"/><path d="M6.5 9V6.5a3.5 3.5 0 0 1 6.8-1.2"/><path d="M10 12.5v2"/>`),
  close: svg(`<path d="M5.5 5.5l9 9M14.5 5.5l-9 9"/>`, 16),
  left: svg(`<path d="M12 4.5 6.5 10l5.5 5.5"/>`, 16),
  right: svg(`<path d="M8 4.5 13.5 10 8 15.5"/>`, 16),
  rotL: svg(`<path d="M4.5 9.5a5.5 5.5 0 1 0 1.6-3.9"/><path d="M5.5 2.5v3.5H9"/>`, 16),
  rotR: svg(`<path d="M15.5 9.5a5.5 5.5 0 1 1-1.6-3.9"/><path d="M14.5 2.5v3.5H11"/>`, 16),
  trash: svg(`<path d="M3.5 5.5h13M8 5.5V3.5h4v2M5.5 5.5l.8 11h7.4l.8-11"/>`, 16),
  restore: svg(`<path d="M4 10a6 6 0 1 0 1.8-4.3"/><path d="M4.5 3v3.5H8"/>`, 16),
  done: svg(`<circle cx="10" cy="10" r="7.5"/><path d="m6.5 10.2 2.3 2.3 4.7-4.7"/>`, 22),
  upload: `<svg class="big" aria-hidden="true" viewBox="0 0 48 48" width="56" height="56" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M13 5h15l9 9v29H13z"/><path d="M28 5v9h9"/><path d="M25 37V22M19 28l6-6 6 6"/></svg>`,
};

/* =========================================================================
   Tool catalogue
   ========================================================================= */

const TOOLS = [
  // Combine and split
  {
    id: "merge", group: "Combine and split", name: "Merge PDF", icon: "merge",
    blurb: "Put several PDFs together in the order you choose.",
    accept: "pdf", multiple: true, reorder: true, minFiles: 2, action: "Merge PDFs",
    options: [],
    run: runMerge,
  },
  {
    id: "split", group: "Combine and split", name: "Split PDF", icon: "split",
    blurb: "Break one PDF into several smaller files.",
    accept: "pdf", multiple: false, action: "Split PDF",
    options: [
      { type: "choices", key: "mode", label: "How to split", default: "ranges", items: [
        { value: "ranges", title: "By page ranges", hint: "Each range becomes its own file." },
        { value: "every", title: "Every few pages", hint: "Equal-sized chunks." },
        { value: "single", title: "One file per page", hint: "Every page saved separately." },
      ] },
      { type: "text", key: "ranges", label: "Page ranges", default: "1-3, 4-", placeholder: "1-3, 4-6, 7",
        hint: "Separate ranges with commas. 4- means page 4 to the end.", when: (o) => o.mode === "ranges" },
      { type: "number", key: "every", label: "Pages per file", default: 2, min: 1, max: 9999, when: (o) => o.mode === "every" },
    ],
    run: runSplit,
  },
  {
    id: "extract", group: "Combine and split", name: "Extract pages", icon: "extract",
    blurb: "Pick pages and save them as a new PDF.",
    accept: "pdf", multiple: false, grid: "select", action: "Extract pages",
    options: [
      { type: "check", key: "separate", label: "Save each page as its own PDF", default: false },
    ],
    run: runExtract,
  },
  {
    id: "remove", group: "Combine and split", name: "Remove pages", icon: "remove",
    blurb: "Delete the pages you don't need.",
    accept: "pdf", multiple: false, grid: "select", gridMode: "remove", action: "Remove pages",
    options: [],
    run: runRemove,
  },
  // Arrange pages
  {
    id: "organize", group: "Arrange pages", name: "Organize PDF", icon: "organize",
    blurb: "Drag pages into a new order, turn them, or take them out.",
    accept: "pdf", multiple: false, grid: "organize", action: "Save new order",
    options: [],
    run: runOrganize,
  },
  {
    id: "rotate", group: "Arrange pages", name: "Rotate PDF", icon: "rotate",
    blurb: "Turn pages that were scanned sideways or upside down.",
    accept: "pdf", multiple: true, action: "Rotate PDF",
    options: [
      { type: "segmented", key: "angle", label: "Turn", default: "90", items: [
        { value: "270", label: "Left" }, { value: "180", label: "Upside down" }, { value: "90", label: "Right" },
      ] },
      { type: "choices", key: "which", label: "Pages", default: "all", items: [
        { value: "all", title: "All pages" },
        { value: "some", title: "Only some pages" },
      ] },
      { type: "text", key: "pages", label: "Which pages", default: "1", placeholder: "1, 3-5",
        hint: "Applies to every file in the list.", when: (o) => o.which === "some" },
    ],
    run: runRotate,
  },
  // Shrink and convert
  {
    id: "compress", group: "Shrink and convert", name: "Compress PDF", icon: "compress",
    blurb: "Make files smaller by shrinking photos. Text stays sharp and selectable.",
    accept: "pdf", multiple: true, action: "Compress PDF",
    options: [
      { type: "choices", key: "level", label: "Compression", default: "medium", items: [
        { value: "low", title: "Light", hint: "Removes leftover data and trims only oversized photos. No visible change." },
        { value: "medium", title: "Recommended", hint: "Resizes large photos. Looks the same on screen and in print." },
        { value: "high", title: "Strong", hint: "Smallest file. Photos get softer." },
      ] },
    ],
    run: runCompress,
  },
  {
    id: "img2pdf", group: "Shrink and convert", name: "Images to PDF", icon: "img2pdf",
    blurb: "Turn JPG, PNG and other images into one PDF.",
    accept: "image", multiple: true, reorder: true, action: "Make PDF",
    options: [
      { type: "select", key: "size", label: "Page size", default: "fit", items: [
        { value: "fit", label: "Same as each image" }, { value: "a4", label: "A4" }, { value: "letter", label: "US Letter" },
      ] },
      { type: "segmented", key: "orient", label: "Orientation", default: "auto", when: (o) => o.size !== "fit", items: [
        { value: "auto", label: "Auto" }, { value: "portrait", label: "Portrait" }, { value: "landscape", label: "Landscape" },
      ] },
      { type: "segmented", key: "margin", label: "Margin", default: "0", items: [
        { value: "0", label: "None" }, { value: "18", label: "Small" }, { value: "40", label: "Large" },
      ] },
    ],
    run: runImagesToPdf,
  },
  {
    id: "ocr", group: "Shrink and convert", name: "OCR PDF", icon: "ocr",
    blurb: "Make scanned PDFs searchable and copyable. Pages look exactly the same.",
    accept: "pdf", multiple: false, action: "Recognize text",
    options: [
      { type: "select", key: "lang", label: "Language of the document", default: "eng", items: [
        { value: "eng", label: "English" }, { value: "spa", label: "Spanish" }, { value: "fra", label: "French" },
        { value: "deu", label: "German" }, { value: "por", label: "Portuguese" }, { value: "ita", label: "Italian" },
      ] },
      { type: "check", key: "skipText", label: "Skip pages that already have text", default: true },
      { type: "check", key: "txt", label: "Also save the text as a .txt file", default: false },
      { type: "note", text: "Recognition runs on this computer and takes a few seconds per page." },
    ],
    run: runOcr,
  },
  {
    id: "pdf2img", group: "Shrink and convert", name: "PDF to images", icon: "pdf2img",
    blurb: "Save each page as a JPG or PNG picture.",
    accept: "pdf", multiple: false, action: "Convert to images",
    options: [
      { type: "segmented", key: "format", label: "Format", default: "jpg", items: [
        { value: "jpg", label: "JPG" }, { value: "png", label: "PNG" },
      ] },
      { type: "select", key: "dpi", label: "Resolution", default: "150", items: [
        { value: "72", label: "Screen (72 dpi)" }, { value: "150", label: "Standard (150 dpi)" }, { value: "300", label: "Print (300 dpi)" },
      ] },
      { type: "choices", key: "which", label: "Pages", default: "all", items: [
        { value: "all", title: "All pages" }, { value: "some", title: "Only some pages" },
      ] },
      { type: "text", key: "pages", label: "Which pages", default: "1", placeholder: "1, 3-5", when: (o) => o.which === "some" },
    ],
    run: runPdfToImages,
  },
  // Add to pages
  {
    id: "numbers", group: "Add to pages", name: "Page numbers", icon: "numbers",
    blurb: "Print page numbers in the corner or margin you choose.",
    accept: "pdf", multiple: true, action: "Add page numbers",
    options: [
      { type: "position", key: "pos", label: "Position", default: "bottom-center" },
      { type: "select", key: "format", label: "Text", default: "n", items: [
        { value: "n", label: "1" }, { value: "page-n", label: "Page 1" }, { value: "page-n-of", label: "Page 1 of 12" }, { value: "n-of", label: "1 / 12" },
      ] },
      { type: "row", items: [
        { type: "number", key: "start", label: "First number", default: 1, min: 0, max: 99999 },
        { type: "number", key: "size", label: "Text size", default: 11, min: 6, max: 72 },
      ] },
      { type: "check", key: "skipFirst", label: "Leave the first page unnumbered", default: false },
    ],
    run: runPageNumbers,
  },
  {
    id: "watermark", group: "Add to pages", name: "Watermark", icon: "watermark",
    blurb: "Stamp text such as DRAFT or CONFIDENTIAL across every page.",
    accept: "pdf", multiple: true, action: "Add watermark",
    options: [
      { type: "text", key: "text", label: "Watermark text", default: "CONFIDENTIAL", placeholder: "DRAFT" },
      { type: "segmented", key: "layout", label: "Layout", default: "center", items: [
        { value: "center", label: "Once, centered" }, { value: "tile", label: "Repeated" },
      ] },
      { type: "segmented", key: "angle", label: "Angle", default: "diagonal", items: [
        { value: "diagonal", label: "Diagonal" }, { value: "flat", label: "Straight" },
      ] },
      { type: "row", items: [
        { type: "number", key: "size", label: "Text size", default: 64, min: 8, max: 300 },
        { type: "color", key: "color", label: "Colour", default: "#c8322b" },
      ] },
      { type: "range", key: "opacity", label: "Opacity", default: 25, min: 5, max: 100, step: 5, unit: "%" },
    ],
    run: runWatermark,
  },
  // Passwords
  {
    id: "protect", group: "Passwords", name: "Protect PDF", icon: "protect",
    blurb: "Require a password to open the file. Uses AES-256 encryption.",
    accept: "pdf", multiple: true, action: "Protect PDF",
    options: [
      { type: "password", key: "pw", label: "Password", default: "", autocomplete: "new-password" },
      { type: "password", key: "pw2", label: "Type it again", default: "", autocomplete: "new-password" },
      { type: "label", label: "People who open the file can" },
      { type: "check", key: "print", label: "Print it", default: true },
      { type: "check", key: "copy", label: "Copy text and images", default: true },
      { type: "check", key: "edit", label: "Edit, comment and rearrange pages", default: false },
      { type: "note", text: "Keep the password somewhere safe. There's no way to recover it." },
    ],
    validate: (o) => {
      if (!o.pw) return "Enter a password.";
      if (o.pw !== o.pw2) return "The two passwords don't match.";
      return null;
    },
    run: runProtect,
  },
  {
    id: "unlock", group: "Passwords", name: "Unlock PDF", icon: "unlock",
    blurb: "Remove the password and restrictions from a PDF you can open.",
    accept: "pdf", multiple: true, action: "Unlock PDF",
    options: [
      { type: "note", text: "If a file needs a password to open, you'll be asked for it on the file itself." },
    ],
    run: runUnlock,
  },
];
const TOOL_BY_ID = Object.fromEntries(TOOLS.map((t) => [t.id, t]));

/* =========================================================================
   State
   ========================================================================= */

const S = {
  tool: null,
  files: [],      // { id, file, name, size, kind, bytes, pdfjs, pageCount, password, needsPassword, passwordWrong, error, thumb, imgUrl, width, height }
  opts: {},
  pages: [],      // grid tools: { index, rotation, selected, deleted, canvas, key }
  busy: false,
  result: null,
  error: null,
  progress: null,
  gen: 0,
};
let nextId = 1;
const objectUrls = new Set();
function trackUrl(url) { objectUrls.add(url); return url; }
function releaseUrls() { for (const u of objectUrls) URL.revokeObjectURL(u); objectUrls.clear(); }

/* =========================================================================
   Thumbnail rendering queue
   ========================================================================= */

const queue = [];
let active = 0;
function enqueue(fn) {
  return new Promise((resolve, reject) => {
    queue.push({ fn, resolve, reject });
    pump();
  });
}
function pump() {
  while (active < 2 && queue.length) {
    const job = queue.shift();
    active++;
    job.fn().then(job.resolve, job.reject).finally(() => { active--; pump(); });
  }
}

async function openPdfJs(entry) {
  if (entry.pdfjs) return entry.pdfjs;
  const task = pdfjsLib.getDocument({
    ...PDFJS_OPTS,
    worker: pdfjsWorker(),
    data: entry.bytes.slice(),
    password: entry.password ?? undefined,
  });
  entry.pdfjs = await task.promise;
  entry.pageCount = entry.pdfjs.numPages;
  return entry.pdfjs;
}

async function renderPageCanvas(pdf, pageNo, { width, height, scale: forcedScale, background = "#ffffff", extraRotation = 0 }) {
  const pg = await pdf.getPage(pageNo);
  const rotation = (pg.rotate + extraRotation) % 360;
  const base = pg.getViewport({ scale: 1, rotation });
  const scale = forcedScale ?? Math.min(width / base.width, height / base.height);
  const vp = pg.getViewport({ scale, rotation });
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(vp.width));
  canvas.height = Math.max(1, Math.round(vp.height));
  const ctx = canvas.getContext("2d", { alpha: false });
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await pg.render({ canvasContext: ctx, canvas, viewport: vp }).promise;
  pg.cleanup();
  return canvas;
}

/* =========================================================================
   Loading with pdf-lib (handles password-protected files)
   ========================================================================= */

function isEncryptedError(e) {
  return e && (e.name === "EncryptedPDFError" || e.constructor?.name === "EncryptedPDFError" || /is encrypted/i.test(e.message || ""));
}

async function loadPdfLib(entry) {
  try {
    return await PDFDocument.load(entry.bytes, { updateMetadata: false });
  } catch (e) {
    if (!isEncryptedError(e)) {
      throw new UserError(`"${entry.name}" couldn't be read. It may be damaged or not really a PDF.`);
    }
  }
  try {
    return await PDFDocument.load(entry.bytes, { updateMetadata: false, password: entry.password ?? "" });
  } catch (e) {
    entry.needsPassword = true;
    entry.passwordWrong = !!entry.password;
    renderSheet();
    throw new UserError(`"${entry.name}" is password-protected. Enter its password on the file, then try again.`);
  }
}

async function isEncrypted(entry) {
  try { await PDFDocument.load(entry.bytes, { updateMetadata: false }); return false; }
  catch (e) { if (isEncryptedError(e)) return true; throw new UserError(`"${entry.name}" couldn't be read.`); }
}

async function saveDoc(doc) {
  return doc.save({ useObjectStreams: true });
}

/* =========================================================================
   Page geometry: maps a position on the page *as you see it* to PDF space,
   accounting for /Rotate and the crop box.
   ========================================================================= */

function pageFrame(pg, rotation) {
  const box = pg.getCropBox();
  const rot = ((((rotation ?? pg.getRotation().angle) || 0) % 360) + 360) % 360;
  const vw = rot % 180 ? box.height : box.width;
  const vh = rot % 180 ? box.width : box.height;
  const toPage = (vx, vy) => {
    switch (rot) {
      case 90: return { x: box.x + box.width - vy, y: box.y + vx };
      case 180: return { x: box.x + box.width - vx, y: box.y + box.height - vy };
      case 270: return { x: box.x + vy, y: box.y + box.height - vx };
      default: return { x: box.x + vx, y: box.y + vy };
    }
  };
  return { vw, vh, rot, toPage };
}

// Origin for an item whose local box centre is (cx, cy) so that, rotated by angleDeg,
// its centre lands on (px, py) in visual coordinates.
function originForCentre(px, py, cx, cy, angleDeg) {
  const t = (angleDeg * Math.PI) / 180;
  const ox = cx * Math.cos(t) - cy * Math.sin(t);
  const oy = cx * Math.sin(t) + cy * Math.cos(t);
  return { x: px - ox, y: py - oy };
}

/* =========================================================================
   Tool runners. Each gets ctx = { files, opts, pages, progress(done,total,label) }
   and returns { outputs: [{ name, bytes|blob }], summary, notes }.
   ========================================================================= */

async function runMerge(ctx) {
  const out = await PDFDocument.create();
  let pagesTotal = 0;
  for (const [i, f] of ctx.files.entries()) {
    ctx.progress(i, ctx.files.length, `Adding ${f.name}`);
    await tick();
    const src = await loadPdfLib(f);
    const copied = await out.copyPages(src, src.getPageIndices());
    copied.forEach((p) => out.addPage(p));
    pagesTotal += copied.length;
  }
  ctx.progress(1, 1, "Saving");
  await tick();
  return {
    outputs: [{ name: "merged.pdf", bytes: await saveDoc(out) }],
    summary: `${plural(pagesTotal, "page")} from ${plural(ctx.files.length, "file")}.`,
  };
}

async function copyToNew(src, indices, rotations) {
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, indices);
  copied.forEach((p, i) => {
    if (rotations && rotations[i]) p.setRotation(degrees((p.getRotation().angle + rotations[i]) % 360));
    out.addPage(p);
  });
  return out;
}

async function runSplit(ctx) {
  const f = ctx.files[0];
  const src = await loadPdfLib(f);
  const n = src.getPageCount();
  const b = baseName(f.name);
  let groups = [];
  if (ctx.opts.mode === "single") {
    groups = Array.from({ length: n }, (_, i) => [i + 1, i + 1]);
  } else if (ctx.opts.mode === "every") {
    const k = Math.max(1, Math.floor(+ctx.opts.every || 1));
    for (let s = 1; s <= n; s += k) groups.push([s, Math.min(n, s + k - 1)]);
  } else {
    groups = parseRanges(ctx.opts.ranges, n);
  }
  if (ctx.opts.mode === "ranges" && groups.length === 1 && groups[0][0] === 1 && groups[0][1] === n) {
    throw new UserError("That range covers the whole document, so there's nothing to split. Try 1-3, 4- instead.");
  }
  const outputs = [];
  for (const [i, [a, z]] of groups.entries()) {
    ctx.progress(i, groups.length, `Making file ${i + 1} of ${groups.length}`);
    if (i % 5 === 0) await tick();
    const idx = Array.from({ length: z - a + 1 }, (_, k) => a - 1 + k);
    const doc = await copyToNew(src, idx);
    outputs.push({ name: a === z ? `${b}-page-${a}.pdf` : `${b}-pages-${a}-${z}.pdf`, bytes: await saveDoc(doc) });
  }
  return { outputs, summary: `${plural(outputs.length, "file")} from ${plural(n, "page")}.`, zipName: `${b}-split.zip` };
}

function selectedIndices() {
  return S.pages.filter((p) => p.selected).map((p) => p.index).sort((a, b) => a - b);
}

async function runExtract(ctx) {
  const f = ctx.files[0];
  const src = await loadPdfLib(f);
  const b = baseName(f.name);
  const idx = selectedIndices();
  if (ctx.opts.separate) {
    const outputs = [];
    for (const [i, p] of idx.entries()) {
      ctx.progress(i, idx.length, `Saving page ${p + 1}`);
      if (i % 5 === 0) await tick();
      outputs.push({ name: `${b}-page-${p + 1}.pdf`, bytes: await saveDoc(await copyToNew(src, [p])) });
    }
    return { outputs, summary: `${plural(outputs.length, "page")} saved as separate files.`, zipName: `${b}-pages.zip` };
  }
  const doc = await copyToNew(src, idx);
  return {
    outputs: [{ name: `${b}-extract.pdf`, bytes: await saveDoc(doc) }],
    summary: `Pages ${indicesToText(idx)} in a new PDF.`,
  };
}

async function runRemove(ctx) {
  const f = ctx.files[0];
  const src = await loadPdfLib(f);
  const drop = new Set(selectedIndices());
  const keep = src.getPageIndices().filter((i) => !drop.has(i));
  const doc = await copyToNew(src, keep);
  return {
    outputs: [{ name: `${baseName(f.name)}-edited.pdf`, bytes: await saveDoc(doc) }],
    summary: `Removed ${plural(drop.size, "page")}. ${plural(keep.length, "page")} left.`,
  };
}

async function runOrganize(ctx) {
  const f = ctx.files[0];
  const src = await loadPdfLib(f);
  const kept = S.pages.filter((p) => !p.deleted);
  const doc = await copyToNew(src, kept.map((p) => p.index), kept.map((p) => p.rotation));
  return {
    outputs: [{ name: `${baseName(f.name)}-organized.pdf`, bytes: await saveDoc(doc) }],
    summary: `${plural(kept.length, "page")} in the new order.`,
  };
}

async function runRotate(ctx) {
  const angle = +ctx.opts.angle;
  const outputs = [];
  const notes = [];
  for (const [i, f] of ctx.files.entries()) {
    ctx.progress(i, ctx.files.length, `Rotating ${f.name}`);
    await tick();
    const doc = await loadPdfLib(f);
    const n = doc.getPageCount();
    let targets;
    if (ctx.opts.which === "some") {
      try { targets = rangesToSet(parseRanges(ctx.opts.pages, n)); }
      catch (e) { throw new UserError(`${f.name}: ${e.message}`); }
    }
    doc.getPages().forEach((pg, k) => {
      if (!targets || targets.has(k)) pg.setRotation(degrees((pg.getRotation().angle + angle) % 360));
    });
    outputs.push({ name: `${baseName(f.name)}-rotated.pdf`, bytes: await saveDoc(doc) });
  }
  return { outputs, notes, summary: `${plural(outputs.length, "file")} rotated.`, zipName: "rotated.zip" };
}

/* ---------- Compress ---------- */

function collectReachable(context) {
  const seen = new Set();
  const stack = [context.trailerInfo.Root, context.trailerInfo.Info];
  while (stack.length) {
    const o = stack.pop();
    if (!o) continue;
    if (o instanceof PDFRef) {
      if (seen.has(o.tag)) continue;
      seen.add(o.tag);
      stack.push(context.lookup(o));
    } else if (o instanceof PDFDict) {
      for (const [, v] of o.entries()) stack.push(v);
    } else if (o instanceof PDFArray) {
      for (let i = 0; i < o.size(); i++) stack.push(o.get(i));
    } else if (o instanceof PDFStream) {
      stack.push(o.dict);
    }
  }
  return seen;
}

function removeUnreachable(doc) {
  const ctx = doc.context;
  const keep = collectReachable(ctx);
  let removed = 0;
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    if (!keep.has(ref.tag)) { ctx.delete(ref); removed++; }
  }
  return removed;
}

function nameOf(obj) {
  return obj instanceof PDFName ? obj.decodeText?.() ?? obj.asString().replace(/^\//, "") : null;
}

// Returns number of colour components (1 or 3) if the image's colour space is one we can
// safely re-encode as an RGB JPEG; otherwise null.
function simpleColorComponents(ctx, dict) {
  let cs = dict.get(PDFName.of("ColorSpace"));
  if (cs instanceof PDFRef) cs = ctx.lookup(cs);
  if (cs instanceof PDFName) {
    const n = nameOf(cs);
    if (n === "DeviceRGB" || n === "CalRGB") return 3;
    if (n === "DeviceGray" || n === "CalGray") return 1;
    return null;
  }
  if (cs instanceof PDFArray && cs.size() >= 1) {
    const kind = nameOf(cs.get(0));
    if (kind === "CalRGB") return 3;
    if (kind === "CalGray") return 1;
    if (kind === "ICCBased") {
      let s = cs.get(1);
      if (s instanceof PDFRef) s = ctx.lookup(s);
      const n = s instanceof PDFStream ? s.dict.get(PDFName.of("N")) : null;
      const val = n instanceof PDFNumber ? n.asNumber() : null;
      return val === 1 || val === 3 ? val : null;
    }
  }
  return null;
}

async function shrinkImages(doc, { maxDim, quality }, onStep) {
  const ctx = doc.context;
  const candidates = [];
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const d = obj.dict;
    if (nameOf(d.get(PDFName.of("Subtype"))) !== "Image") continue;
    if (d.get(PDFName.of("ImageMask")) || d.get(PDFName.of("Mask")) || d.get(PDFName.of("Decode"))) continue;
    const bpc = d.get(PDFName.of("BitsPerComponent"));
    if (!(bpc instanceof PDFNumber) || bpc.asNumber() !== 8) continue;
    const filter = d.get(PDFName.of("Filter"));
    const f = filter instanceof PDFArray ? (filter.size() === 1 ? nameOf(filter.get(0)) : null) : nameOf(filter);
    if (f !== "DCTDecode" && f !== "FlateDecode") continue;
    const comps = simpleColorComponents(ctx, d);
    if (!comps) continue;
    const w = d.get(PDFName.of("Width"))?.asNumber?.();
    const h = d.get(PDFName.of("Height"))?.asNumber?.();
    if (!w || !h || w * h < 160000) continue; // leave small images alone
    candidates.push({ ref, obj, f, comps, w, h });
  }

  let saved = 0, changed = 0;
  for (const [i, c] of candidates.entries()) {
    onStep?.(i, candidates.length);
    await tick();
    try {
      let bitmap;
      if (c.f === "DCTDecode") {
        bitmap = await createImageBitmap(new Blob([c.obj.contents], { type: "image/jpeg" }), { imageOrientation: "none" });
      } else {
        const raw = decodePDFRawStream(c.obj).decode();
        if (raw.length !== c.w * c.h * c.comps) continue; // predictors or odd layouts: skip
        const rgba = new Uint8ClampedArray(c.w * c.h * 4);
        for (let p = 0, q = 0; p < c.w * c.h; p++, q += 4) {
          if (c.comps === 3) { rgba[q] = raw[p * 3]; rgba[q + 1] = raw[p * 3 + 1]; rgba[q + 2] = raw[p * 3 + 2]; }
          else { rgba[q] = rgba[q + 1] = rgba[q + 2] = raw[p]; }
          rgba[q + 3] = 255;
        }
        bitmap = await createImageBitmap(new ImageData(rgba, c.w, c.h));
      }
      const scale = Math.min(1, maxDim / Math.max(c.w, c.h));
      const nw = Math.max(1, Math.round(c.w * scale));
      const nh = Math.max(1, Math.round(c.h * scale));
      const canvas = document.createElement("canvas");
      canvas.width = nw; canvas.height = nh;
      const g = canvas.getContext("2d", { alpha: false });
      g.fillStyle = "#fff"; g.fillRect(0, 0, nw, nh);
      g.imageSmoothingQuality = "high";
      g.drawImage(bitmap, 0, 0, nw, nh);
      bitmap.close?.();
      const blob = await canvasToBlob(canvas, "image/jpeg", quality);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const before = c.obj.contents.length;
      if (bytes.length > before * 0.9) continue; // not worth it
      const old = c.obj.dict;
      const nd = ctx.obj({
        Type: "XObject", Subtype: "Image", Width: nw, Height: nh,
        ColorSpace: "DeviceRGB", BitsPerComponent: 8, Filter: "DCTDecode", Length: bytes.length,
      });
      for (const key of ["SMask", "Interpolate", "Intent", "Name", "Metadata", "OC", "StructParent"]) {
        const v = old.get(PDFName.of(key));
        if (v) nd.set(PDFName.of(key), v);
      }
      ctx.assign(c.ref, PDFRawStream.of(nd, bytes));
      saved += before - bytes.length;
      changed++;
    } catch (e) {
      // An image the browser can't decode is left exactly as it was.
      console.warn("Skipped image", e);
    }
  }
  return { changed, saved, total: candidates.length };
}

async function runCompress(ctx) {
  const level = ctx.opts.level;
  const settings = { low: { maxDim: 3200, quality: 0.85 }, medium: { maxDim: 2000, quality: 0.72 }, high: { maxDim: 1300, quality: 0.5 } }[level];
  const outputs = [];
  const notes = [];
  let before = 0, after = 0;
  for (const [i, f] of ctx.files.entries()) {
    const label = ctx.files.length > 1 ? `${f.name}: ` : "";
    ctx.progress(i, ctx.files.length, `${label}reading`);
    await tick();
    const doc = await loadPdfLib(f);
    removeUnreachable(doc);
    if (settings) {
      await shrinkImages(doc, settings, (k, n) =>
        ctx.progress(i + (n ? k / n : 0) * 0.9, ctx.files.length, `${label}shrinking image ${k + 1} of ${n}`));
    }
    ctx.progress(i + 0.95, ctx.files.length, `${label}saving`);
    await tick();
    const bytes = await saveDoc(doc);
    if (bytes.length >= f.size) {
      notes.push(`${f.name} is already as small as this setting can make it, so no new copy was made.`);
      continue;
    }
    before += f.size; after += bytes.length;
    outputs.push({ name: `${baseName(f.name)}-compressed.pdf`, bytes, before: f.size });
  }
  const pct = before ? Math.round((1 - after / before) * 100) : 0;
  return {
    outputs, notes, zipName: "compressed.zip",
    summary: outputs.length ? `${fmtBytes(before)} down to ${fmtBytes(after)}, ${pct}% smaller.` : "",
  };
}

/* ---------- Images to PDF ---------- */

function jpegOrientation(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return 1;
  let off = 2;
  while (off + 4 < v.byteLength) {
    const marker = v.getUint16(off);
    const len = v.getUint16(off + 2);
    if (marker === 0xffe1 && v.getUint32(off + 4) === 0x45786966) {
      const t = off + 10;
      const little = v.getUint16(t) === 0x4949;
      const ifd = t + v.getUint32(t + 4, little);
      const entries = v.getUint16(ifd, little);
      for (let k = 0; k < entries; k++) {
        const e = ifd + 2 + k * 12;
        if (e + 10 > v.byteLength) break;
        if (v.getUint16(e, little) === 0x0112) return v.getUint16(e + 8, little);
      }
      return 1;
    }
    if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) break;
    off += 2 + len;
  }
  return 1;
}

async function imageForPdf(doc, entry) {
  const bytes = entry.bytes;
  const type = entry.file.type;
  const isJpeg = type === "image/jpeg" || (bytes[0] === 0xff && bytes[1] === 0xd8);
  const isPng = type === "image/png" || (bytes[0] === 0x89 && bytes[1] === 0x50);
  try {
    if (isJpeg && jpegOrientation(bytes) === 1) return await doc.embedJpg(bytes);
    if (isPng) return await doc.embedPng(bytes);
  } catch (e) { /* fall through to re-encode */ }
  // Re-encode through a canvas: fixes phone photo orientation and handles WebP, GIF, BMP, AVIF.
  const bitmap = await createImageBitmap(new Blob([bytes], { type: type || "image/*" }));
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width; canvas.height = bitmap.height;
  const g = canvas.getContext("2d");
  if (!isPng) { g.fillStyle = "#fff"; g.fillRect(0, 0, canvas.width, canvas.height); }
  g.drawImage(bitmap, 0, 0);
  bitmap.close?.();
  const out = await canvasToBlob(canvas, isPng ? "image/png" : "image/jpeg", 0.92);
  const outBytes = new Uint8Array(await out.arrayBuffer());
  return isPng ? doc.embedPng(outBytes) : doc.embedJpg(outBytes);
}

async function runImagesToPdf(ctx) {
  const doc = await PDFDocument.create();
  const sizes = { a4: [595.28, 841.89], letter: [612, 792] };
  const margin = +ctx.opts.margin || 0;
  for (const [i, f] of ctx.files.entries()) {
    ctx.progress(i, ctx.files.length, `Adding ${f.name}`);
    await tick();
    let img;
    try { img = await imageForPdf(doc, f); }
    catch (e) { throw new UserError(`"${f.name}" couldn't be read as an image.`); }
    const iw = img.width * 0.75, ih = img.height * 0.75; // pixels at 96 dpi -> points
    let pw, ph;
    if (ctx.opts.size === "fit") {
      pw = iw + margin * 2; ph = ih + margin * 2;
    } else {
      [pw, ph] = sizes[ctx.opts.size];
      const landscape = ctx.opts.orient === "landscape" || (ctx.opts.orient === "auto" && iw > ih);
      if (landscape) [pw, ph] = [ph, pw];
    }
    const pg = doc.addPage([pw, ph]);
    const availW = pw - margin * 2, availH = ph - margin * 2;
    const s = Math.min(availW / iw, availH / ih, ctx.opts.size === "fit" ? 1 : Infinity);
    const dw = iw * s, dh = ih * s;
    pg.drawImage(img, { x: (pw - dw) / 2, y: (ph - dh) / 2, width: dw, height: dh });
  }
  ctx.progress(1, 1, "Saving");
  await tick();
  return {
    outputs: [{ name: ctx.files.length === 1 ? `${baseName(ctx.files[0].name)}.pdf` : "images.pdf", bytes: await saveDoc(doc) }],
    summary: `${plural(ctx.files.length, "image")}, one per page.`,
  };
}

/* ---------- PDF to images ---------- */

async function runPdfToImages(ctx) {
  const f = ctx.files[0];
  const pdf = await openPdfJs(f);
  const n = pdf.numPages;
  const indices = ctx.opts.which === "some" ? [...rangesToSet(parseRanges(ctx.opts.pages, n))].sort((a, b) => a - b) : [...Array(n).keys()];
  const dpi = +ctx.opts.dpi;
  const fmt = ctx.opts.format;
  const b = baseName(f.name);
  const pad = String(n).length;
  const outputs = [];
  for (const [i, idx] of indices.entries()) {
    ctx.progress(i, indices.length, `Drawing page ${idx + 1}`);
    const pg = await pdf.getPage(idx + 1);
    const base = pg.getViewport({ scale: 1 });
    let scale = dpi / 72;
    const maxSide = 12000, maxArea = 60e6;
    scale = Math.min(scale, maxSide / Math.max(base.width, base.height), Math.sqrt(maxArea / (base.width * base.height)));
    const canvas = await renderPageCanvas(pdf, idx + 1, { scale });
    const blob = await canvasToBlob(canvas, fmt === "png" ? "image/png" : "image/jpeg", 0.9);
    canvas.width = canvas.height = 0;
    outputs.push({ name: `${b}-page-${String(idx + 1).padStart(pad, "0")}.${fmt}`, blob });
  }
  return { outputs, summary: `${plural(outputs.length, "page")} as ${fmt.toUpperCase()} at ${dpi} dpi.`, zipName: `${b}-images.zip` };
}

/* ---------- OCR ---------- */

let ocrWorker = null, ocrLang = null, ocrLogger = null;

async function getOcrWorker(lang) {
  if (ocrWorker && ocrLang === lang) return ocrWorker;
  if (ocrWorker) { await ocrWorker.terminate(); ocrWorker = null; }
  ocrWorker = await Tesseract.createWorker(lang, 1, {
    workerPath: abs("lib/ocr/worker.min.js"),
    corePath: abs("lib/ocr/core/"),
    langPath: abs("lib/ocr/lang/"),
    workerBlobURL: false,
    gzip: true,
    cacheMethod: "none",
    logger: (m) => ocrLogger?.(m),
  });
  ocrLang = lang;
  return ocrWorker;
}

function releaseOcr() {
  ocrWorker?.terminate();
  ocrWorker = null;
  ocrLang = null;
}

// Characters the built-in Helvetica font can encode (Windows-1252).
const WIN_ANSI = /[^\x20-\x7E\u00A0-\u00FF\u0152\u0153\u0160\u0161\u0178\u017D\u017E\u0192\u2013\u2014\u2018-\u201E\u2020-\u2022\u2026\u2030\u2039\u203A\u20AC\u2122]/g;

async function runOcr(ctx) {
  const f = ctx.files[0];
  const pdf = await openPdfJs(f);
  const doc = await loadPdfLib(f);
  const n = pdf.numPages;
  let current = 0;
  ocrLogger = (m) => {
    if (m.status === "recognizing text") ctx.progress(current + m.progress, n, `Reading page ${current + 1} of ${n}`);
    else if (current === 0) ctx.progress(0, n, "Starting text recognition");
  };
  ctx.progress(0, n, "Starting text recognition");
  const worker = await getOcrWorker(ctx.opts.lang);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const texts = [];
  let done = 0, skipped = 0, words = 0;

  for (let i = 0; i < n; i++) {
    current = i;
    ctx.progress(i, n, `Reading page ${i + 1} of ${n}`);
    const pjs = await pdf.getPage(i + 1);
    if (ctx.opts.skipText) {
      const tc = await pjs.getTextContent();
      const existing = tc.items.map((it) => it.str || "").join(" ").trim();
      if (existing.replace(/\s+/g, "").length > 25) {
        texts.push(existing);
        skipped++;
        continue;
      }
    }
    const base = pjs.getViewport({ scale: 1 });
    const scale = Math.min(300 / 72, Math.sqrt(36e6 / (base.width * base.height)));
    // Scans are often stored sideways or upside down. If the page reads poorly as
    // displayed, try the other orientations and keep the most confident reading.
    const attempt = async (extra) => {
      const canvas = await renderPageCanvas(pdf, i + 1, { scale, extraRotation: extra });
      const { data } = await worker.recognize(canvas, {}, { text: true, blocks: true });
      const nWords = (data.text || "").split(/\s+/).filter((x) => x.length > 1).length;
      return { canvas, data, extra, score: (data.confidence || 0) * Math.min(1, nWords / 8) };
    };
    let best = await attempt(0);
    if (best.score < 60) {
      for (const extra of [90, 270, 180]) {
        ctx.progress(i + 0.5, n, `Page ${i + 1} looks sideways, checking orientation`);
        const a = await attempt(extra);
        if (a.score > best.score) { best.canvas.width = 0; best = a; } else a.canvas.width = 0;
        if (best.score >= 75) break;
      }
    }
    const { canvas, data } = best;
    texts.push((data.text || "").trim());

    const pg = doc.getPage(i);
    const { vh, rot, toPage, vw } = pageFrame(pg, pg.getRotation().angle + best.extra);
    const s = canvas.width / vw; // pixels per point, in the page as displayed
    canvas.width = canvas.height = 0;
    const key = pg.node.newFontDictionary(font.name, font.ref);
    const ops = [pushGraphicsState(), beginText(), setTextRenderingMode(TextRenderingMode.Invisible)];
    const t = (rot * Math.PI) / 180;
    const cos = Math.cos(t), sin = Math.sin(t);
    for (const block of data.blocks || []) for (const para of block.paragraphs || []) for (const line of para.lines || []) {
      const lh = (line.bbox.y1 - line.bbox.y0) / s;
      const bl = line.baseline;
      for (const w of line.words || []) {
        const str = (w.text || "").replace(WIN_ANSI, "").trim();
        if (!str || w.confidence < 20) continue;
        const wx0 = w.bbox.x0 / s, wx1 = w.bbox.x1 / s;
        let byPx = w.bbox.y1;
        if (bl && bl.x1 !== bl.x0) byPx = bl.y0 + ((bl.y1 - bl.y0) * (w.bbox.x0 - bl.x0)) / (bl.x1 - bl.x0);
        const size = Math.max(3, Math.min(lh * 0.85, ((w.bbox.y1 - w.bbox.y0) / s) * 1.1));
        const natural = font.widthOfTextAtSize(str, size);
        if (!natural) continue;
        const squeeze = Math.max(10, Math.min(500, (100 * (wx1 - wx0)) / natural));
        const o = toPage(wx0, vh - byPx / s);
        ops.push(
          setFontAndSize(key, size),
          setCharacterSqueeze(squeeze),
          setTextMatrix(cos, sin, -sin, cos, o.x, o.y),
          showText(font.encodeText(str + " ")),
        );
        words++;
      }
    }
    ops.push(endText(), popGraphicsState());
    pg.pushOperators(...ops);
    done++;
    await tick();
  }
  ocrLogger = null;
  if (!done) {
    throw new UserError(skipped ? "Every page already has selectable text, so there was nothing to recognize. Untick \"Skip pages that already have text\" to run it anyway." : "No pages were processed.");
  }
  ctx.progress(n, n, "Saving");
  await tick();
  const b = baseName(f.name);
  const outputs = [{ name: `${b}-searchable.pdf`, bytes: await saveDoc(doc) }];
  if (ctx.opts.txt) {
    outputs.push({ name: `${b}.txt`, blob: new Blob([texts.map((t, k) => `--- Page ${k + 1} ---\n${t}`).join("\n\n")], { type: "text/plain" }) });
  }
  const notes = [];
  if (skipped) notes.push(`${plural(skipped, "page")} already had text and ${skipped === 1 ? "was" : "were"} left as ${skipped === 1 ? "it was" : "they were"}.`);
  if (!words) notes.push("No readable text was found. Check that the language is right and the scan is sharp.");
  return { outputs, notes, zipName: `${b}-ocr.zip`, summary: `Recognized ${plural(words, "word")} on ${plural(done, "page")}. You can now search, select and copy the text.` };
}

/* ---------- Page numbers ---------- */

async function runPageNumbers(ctx) {
  const { pos, format, skipFirst } = ctx.opts;
  const start = Math.floor(+ctx.opts.start || 0);
  const size = Math.min(72, Math.max(6, +ctx.opts.size || 11));
  const [vert, horiz] = pos.split("-");
  const outputs = [];
  for (const [i, f] of ctx.files.entries()) {
    ctx.progress(i, ctx.files.length, `Numbering ${f.name}`);
    await tick();
    const doc = await loadPdfLib(f);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const pages = doc.getPages();
    const total = pages.length + start - 1;
    pages.forEach((pg, k) => {
      if (skipFirst && k === 0) return;
      const num = start + k;
      const text = { n: `${num}`, "page-n": `Page ${num}`, "page-n-of": `Page ${num} of ${total}`, "n-of": `${num} / ${total}` }[format];
      const { vw, vh, rot, toPage } = pageFrame(pg);
      const tw = font.widthOfTextAtSize(text, size);
      const margin = Math.max(18, Math.min(vw, vh) * 0.04);
      const vx = horiz === "left" ? margin : horiz === "right" ? vw - margin - tw : (vw - tw) / 2;
      const vy = vert === "top" ? vh - margin - size * 0.72 : margin;
      const o = toPage(vx, vy);
      pg.drawText(text, { x: o.x, y: o.y, size, font, color: rgb(0.12, 0.14, 0.17), rotate: degrees(rot) });
    });
    outputs.push({ name: `${baseName(f.name)}-numbered.pdf`, bytes: await saveDoc(doc) });
  }
  return { outputs, summary: `${plural(outputs.length, "file")} numbered.`, zipName: "numbered.zip" };
}

/* ---------- Watermark ---------- */

async function textAsImage(doc, text, sizePt, color) {
  // Used when the text has characters the built-in PDF fonts can't encode (e.g. CJK, Cyrillic).
  const scale = 4;
  const px = sizePt * scale;
  const fontCss = `800 ${px}px "Schibsted Grotesk", system-ui, sans-serif`;
  try { await document.fonts.load(fontCss, text); } catch (e) { /* system font is fine */ }
  const probe = document.createElement("canvas").getContext("2d");
  probe.font = fontCss;
  const m = probe.measureText(text);
  const w = Math.ceil(m.width) + 8;
  const asc = Math.ceil(m.actualBoundingBoxAscent || px * 0.8);
  const desc = Math.ceil(m.actualBoundingBoxDescent || px * 0.2);
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = asc + desc + 8;
  const g = canvas.getContext("2d");
  g.font = fontCss;
  g.fillStyle = color;
  g.textBaseline = "alphabetic";
  g.fillText(text, 4, asc + 4);
  const blob = await canvasToBlob(canvas, "image/png");
  const img = await doc.embedPng(new Uint8Array(await blob.arrayBuffer()));
  return { img, width: canvas.width / scale, height: canvas.height / scale };
}

async function runWatermark(ctx) {
  const text = (ctx.opts.text || "").trim();
  if (!text) throw new UserError("Type the watermark text first.");
  const size = Math.min(300, Math.max(8, +ctx.opts.size || 64));
  const opacity = Math.min(1, Math.max(0.05, (+ctx.opts.opacity || 25) / 100));
  const color = hexToRgb(ctx.opts.color);
  const outputs = [];
  for (const [i, f] of ctx.files.entries()) {
    ctx.progress(i, ctx.files.length, `Stamping ${f.name}`);
    await tick();
    const doc = await loadPdfLib(f);
    const font = await doc.embedFont(StandardFonts.HelveticaBold);
    let item; // { w, h, cx, cy, draw(pg, x, y, angle) }
    try {
      // Built-in PDF fonts only cover Western European characters; anything else is drawn as an image.
      if (/[^\x20-\x7E\u00A0-\u00FF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u20AC]/.test(text)) throw new Error("needs image");
      const w = font.widthOfTextAtSize(text, size);
      item = {
        w, h: size, cx: w / 2, cy: size * 0.36,
        draw: (pg, x, y, a) => pg.drawText(text, { x, y, size, font, color, opacity, rotate: degrees(a) }),
      };
    } catch (e) {
      const { img, width, height } = await textAsImage(doc, text, size, ctx.opts.color);
      item = {
        w: width, h: height, cx: width / 2, cy: height / 2,
        draw: (pg, x, y, a) => pg.drawImage(img, { x, y, width, height, opacity, rotate: degrees(a) }),
      };
    }
    for (const pg of doc.getPages()) {
      const { vw, vh, rot, toPage } = pageFrame(pg);
      let a = ctx.opts.angle === "diagonal" ? (Math.atan2(vh, vw) * 180) / Math.PI : 0;
      if (ctx.opts.layout === "tile" && ctx.opts.angle === "diagonal") a = 35;
      const place = (px, py) => {
        const o = originForCentre(px, py, item.cx, item.cy, a);
        const p = toPage(o.x, o.y);
        item.draw(pg, p.x, p.y, a + rot);
      };
      if (ctx.opts.layout === "tile") {
        const t = (a * Math.PI) / 180;
        const stepU = item.w + Math.max(40, size * 1.5);
        const stepV = item.h * 3.2;
        const D = Math.hypot(vw, vh) / 2 + item.w;
        let row = 0;
        for (let v = -D; v <= D; v += stepV, row++) {
          const shift = (row % 2) * stepU / 2;
          for (let u = -D - shift; u <= D; u += stepU) {
            const px = vw / 2 + u * Math.cos(t) - v * Math.sin(t);
            const py = vh / 2 + u * Math.sin(t) + v * Math.cos(t);
            if (px < -item.w || px > vw + item.w || py < -item.w || py > vh + item.w) continue;
            place(px, py);
          }
        }
      } else {
        place(vw / 2, vh / 2);
      }
    }
    outputs.push({ name: `${baseName(f.name)}-watermarked.pdf`, bytes: await saveDoc(doc) });
  }
  return { outputs, summary: `${plural(outputs.length, "file")} watermarked.`, zipName: "watermarked.zip" };
}

/* ---------- Passwords ---------- */

function randomPassword() {
  const a = new Uint8Array(24);
  crypto.getRandomValues(a);
  return Array.from(a, (x) => x.toString(16).padStart(2, "0")).join("");
}

async function runProtect(ctx) {
  const { pw, print, copy, edit } = ctx.opts;
  const outputs = [];
  for (const [i, f] of ctx.files.entries()) {
    ctx.progress(i, ctx.files.length, `Encrypting ${f.name}`);
    await tick();
    const doc = await loadPdfLib(f);
    doc.encrypt({
      userPassword: pw,
      ownerPassword: randomPassword(),
      permissions: {
        printing: print ? "highResolution" : false,
        copying: !!copy,
        modifying: !!edit,
        annotating: !!edit,
        documentAssembly: !!edit,
        fillingForms: true,
        contentAccessibility: true,
      },
    });
    outputs.push({ name: `${baseName(f.name)}-protected.pdf`, bytes: await doc.save() });
  }
  return { outputs, summary: `${plural(outputs.length, "file")} now need${outputs.length === 1 ? "s" : ""} the password to open.`, zipName: "protected.zip" };
}

async function runUnlock(ctx) {
  const outputs = [];
  const notes = [];
  for (const [i, f] of ctx.files.entries()) {
    ctx.progress(i, ctx.files.length, `Unlocking ${f.name}`);
    await tick();
    if (!(await isEncrypted(f))) {
      notes.push(`${f.name} wasn't protected, so there was nothing to remove.`);
      continue;
    }
    const doc = await loadPdfLib(f);
    removeUnreachable(doc);
    outputs.push({ name: `${baseName(f.name)}-unlocked.pdf`, bytes: await saveDoc(doc) });
  }
  return { outputs, notes, summary: outputs.length ? `${plural(outputs.length, "file")} unlocked.` : "", zipName: "unlocked.zip" };
}

/* =========================================================================
   Home
   ========================================================================= */

function renderHome() {
  const index = $("#tool-index");
  if (index.childElementCount) return;
  const groups = [...new Set(TOOLS.map((t) => t.group))];
  for (const g of groups) {
    const list = el("div", { class: "tool-group" }, el("h2", {}, g));
    for (const t of TOOLS.filter((x) => x.group === g)) {
      list.append(
        el("a", { class: "tool-link", href: `#${t.id}` },
          el("span", { class: "glyph", html: ICONS[t.icon] }),
          el("span", { class: "name" }, t.name),
          el("span", { class: "desc" }, t.blurb))
      );
    }
    index.append(list);
  }
}

/* =========================================================================
   Routing
   ========================================================================= */

function resetTool() {
  S.gen++;
  releaseOcr();
  queue.length = 0;
  for (const f of S.files) f.pdfjs?.destroy?.();
  S.files = [];
  S.pages = [];
  S.result = null;
  S.error = null;
  S.progress = null;
  S.busy = false;
  releaseUrls();
}

function route() {
  const id = location.hash.replace(/^#/, "");
  const tool = TOOL_BY_ID[id];
  resetTool();
  if (!tool) {
    S.tool = null;
    $("#tool").hidden = true;
    $("#home").hidden = false;
    document.title = "Folio PDF";
    renderHome();
    return;
  }
  S.tool = tool;
  S.opts = {};
  const collect = (specs) => specs.forEach((o) => (o.type === "row" ? collect(o.items) : o.key && (S.opts[o.key] = o.default)));
  collect(tool.options);
  $("#home").hidden = true;
  $("#tool").hidden = false;
  $("#tool-title").textContent = tool.name;
  $("#tool-blurb").textContent = tool.blurb;
  document.title = `${tool.name} - Folio PDF`;
  renderSheet();
  renderPanel();
  $("#main").focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

/* =========================================================================
   Adding files
   ========================================================================= */

function acceptAttr(tool) {
  return tool.accept === "pdf" ? "application/pdf,.pdf" : "image/*";
}

function looksLikePdf(bytes) {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
  return head.includes("%PDF-");
}

async function addFiles(fileList) {
  const tool = S.tool;
  if (!tool || S.busy) return;
  let incoming = [...fileList];
  if (!incoming.length) return;
  const gen = S.gen;
  const rejected = [];
  const added = [];
  if (!tool.multiple) incoming = incoming.slice(0, 1);
  for (const file of incoming) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (gen !== S.gen) return;
    if (tool.accept === "pdf") {
      if (!looksLikePdf(bytes)) { rejected.push(file.name); continue; }
      added.push({ id: nextId++, file, name: file.name, size: file.size, kind: "pdf", bytes });
    } else {
      if (!file.type.startsWith("image/") && !/\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(file.name)) { rejected.push(file.name); continue; }
      const entry = { id: nextId++, file, name: file.name, size: file.size, kind: "image", bytes };
      try {
        const bm = await createImageBitmap(file);
        entry.width = bm.width; entry.height = bm.height; bm.close?.();
        entry.imgUrl = trackUrl(URL.createObjectURL(file));
      } catch (e) {
        entry.error = "Your browser can't open this image type";
      }
      added.push(entry);
    }
  }
  if (gen !== S.gen) return;
  S.result = null;
  S.error = rejected.length
    ? `${rejected.join(", ")} ${rejected.length === 1 ? "isn't" : "aren't"} ${tool.accept === "pdf" ? "a PDF" : "an image"}, so ${rejected.length === 1 ? "it was" : "they were"} skipped.`
    : null;
  if (!tool.multiple) {
    for (const f of S.files) f.pdfjs?.destroy?.();
    S.files = added.slice(0, 1);
    S.pages = [];
  } else {
    S.files.push(...added);
  }
  if (added.length) announce(`${plural(added.length, "file")} added.`);
  renderSheet();
  renderPanel();
  if (tool.grid && S.files[0]) loadGrid(S.files[0]);
}

function chooseFiles() {
  const input = $("#file-input");
  input.accept = acceptAttr(S.tool);
  input.multiple = !!S.tool.multiple;
  input.value = "";
  input.onchange = () => addFiles(input.files);
  input.click();
}

/* =========================================================================
   Sheet: drop zone, file cards, page grid
   ========================================================================= */

function renderSheet() {
  const sheet = $("#sheet");
  const focusedPass = document.activeElement?.dataset?.passFor;
  sheet.replaceChildren();
  if (focusedPass) queueMicrotask(() => $(`#sheet [data-pass-for="${focusedPass}"]`)?.focus());
  sheet.classList.toggle("mode-remove", S.tool?.gridMode === "remove");
  const tool = S.tool;
  if (!tool) return;
  if (!S.files.length) {
    const what = tool.accept === "pdf" ? (tool.multiple ? "PDFs" : "a PDF") : "images";
    sheet.append(
      el("div", { class: "drop" },
        el("div", {},
          el("div", { html: ICONS.upload }),
          el("h2", {}, `Drop ${what} here`),
          el("p", {}, tool.accept === "pdf" ? "Or pick from your computer. Nothing is uploaded." : "JPG, PNG, WebP, GIF or BMP. Nothing is uploaded."),
          el("button", { class: "btn primary", type: "button", onclick: chooseFiles }, `Choose ${tool.accept === "pdf" ? (tool.multiple ? "PDF files" : "a PDF file") : "images"}`)))
    );
    return;
  }
  if (tool.grid) return renderGrid(sheet);
  renderCards(sheet);
}

function renderCards(sheet) {
  const tool = S.tool;
  const total = S.files.reduce((a, f) => a + f.size, 0);
  const hint = tool.reorder && S.files.length > 1 ? "Drag to change the order." : "";
  sheet.append(
    el("div", { class: "files-bar" },
      el("p", {}, `${plural(S.files.length, tool.accept === "pdf" ? "file" : "image")}, ${fmtBytes(total)}. ${hint}`),
      el("button", { class: "btn small", type: "button", onclick: chooseFiles, disabled: S.busy },
        tool.multiple ? "Add more" : "Choose a different file"))
  );
  const list = el("ol", { class: "files", "aria-label": "Files" });
  S.files.forEach((f, i) => list.append(fileCard(f, i)));
  sheet.append(list);
  if (tool.reorder) makeSortable(list, S.files, () => { renderSheet(); renderPanel(); });
}

function rotatePreviewTransform(deg, aspect) {
  if (!deg) return "";
  const quarter = deg % 180 !== 0;
  const s = quarter ? Math.min(aspect, 1 / aspect, 1) : 1;
  return `rotate(${deg}deg) scale(${s.toFixed(3)})`;
}

function fileCard(f, i) {
  const tool = S.tool;
  const thumb = el("div", { class: "thumb" });
  const sub = el("p", { class: "sub" }, fmtBytes(f.size));
  const card = el("li", { class: "card", dataset: { id: f.id }, draggable: tool.reorder && !S.busy ? "true" : null },
    thumb,
    tool.reorder && S.files.length > 1 ? el("span", { class: "order-tag", "aria-hidden": "true" }, i + 1) : null,
    el("div", { class: "meta" }, el("p", { class: "title", title: f.name }, f.name), sub),
  );
  const tools = el("div", { class: "tools" });
  if (tool.reorder && S.files.length > 1) {
    tools.append(
      el("button", { class: "icon-btn", type: "button", title: "Move earlier", "aria-label": `Move ${f.name} earlier`, disabled: i === 0 || S.busy, html: ICONS.left,
        onclick: () => { moveItem(S.files, i, i - 1); renderSheet(); focusCard(f.id, 0); } }),
      el("button", { class: "icon-btn", type: "button", title: "Move later", "aria-label": `Move ${f.name} later`, disabled: i === S.files.length - 1 || S.busy, html: ICONS.right,
        onclick: () => { moveItem(S.files, i, i + 1); renderSheet(); focusCard(f.id, 1); } }),
    );
  }
  tools.append(el("button", { class: "icon-btn danger", type: "button", title: "Remove", "aria-label": `Remove ${f.name}`, disabled: S.busy, html: ICONS.close,
    onclick: () => {
      f.pdfjs?.destroy?.();
      S.files = S.files.filter((x) => x !== f);
      S.result = null;
      renderSheet(); renderPanel();
    } }));
  card.append(tools);

  if (f.kind === "image") {
    if (f.imgUrl) thumb.append(el("img", { src: f.imgUrl, alt: "" }));
    if (f.error) { sub.textContent = f.error; sub.classList.add("err"); }
    else sub.textContent = `${f.width} × ${f.height} px, ${fmtBytes(f.size)}`;
    return card;
  }

  if (f.pageCount) sub.textContent = `${plural(f.pageCount, "page")}, ${fmtBytes(f.size)}`;
  if (f.needsPassword) {
    sub.textContent = f.passwordWrong ? "That password didn't work" : "Needs a password to open";
    sub.classList.add("err");
    const input = el("input", { type: "password", placeholder: "Password", "aria-label": `Password for ${f.name}`, autocomplete: "off", "data-pass-for": f.id });
    input.value = f.pwDraft || "";
    input.addEventListener("input", () => (f.pwDraft = input.value));
    const submit = async () => {
      if (!input.value) return input.focus();
      f.password = input.value;
      f.pwDraft = "";
      f.pdfjs = null;
      f.needsPassword = false;
      f.passwordWrong = false;
      f.thumb = null;
      renderSheet(); renderPanel();
    };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } });
    card.querySelector(".meta").append(
      el("div", { class: "inline-pass" }, input, el("button", { class: "btn small", type: "button", onclick: submit }, "Open"))
    );
    thumb.append(el("span", { html: ICONS.protect }));
    return card;
  }
  if (f.error) { sub.textContent = f.error; sub.classList.add("err"); return card; }

  const applyRotationPreview = (canvas) => {
    if (tool.id === "rotate") {
      const deg = +S.opts.angle;
      canvas.style.transform = rotatePreviewTransform(deg, canvas.width / canvas.height);
    }
  };
  if (f.thumb) {
    thumb.append(f.thumb);
    applyRotationPreview(f.thumb);
  } else {
    thumb.append(el("div", { class: "spinner", role: "status", "aria-label": "Loading preview" }));
    const gen = S.gen;
    enqueue(async () => {
      if (gen !== S.gen || !S.files.includes(f)) return;
      try {
        const pdf = await openPdfJs(f);
        if (gen !== S.gen) return;
        f.thumb = await renderPageCanvas(pdf, 1, { width: 300, height: 390 });
      } catch (e) {
        if (e?.name === "PasswordException") {
          f.needsPassword = true;
          f.passwordWrong = e.code === 2;
          f.pdfjs = null;
        } else {
          f.error = "Couldn't read this PDF";
          console.warn(e);
          Errors.record(e, { tool: S.tool?.id, kind: "preview" });
        }
      }
      if (gen === S.gen) { refreshCard(f); renderPanel(); }
    });
  }
  return card;
}

// Re-draws one file card in place so typing elsewhere in the list isn't disturbed.
function refreshCard(f) {
  const old = $(`#sheet .card[data-id="${f.id}"]`);
  const i = S.files.indexOf(f);
  if (!old || i < 0) return renderSheet();
  const hadFocus = old.contains(document.activeElement) ? document.activeElement : null;
  const fresh = fileCard(f, i);
  old.replaceWith(fresh);
  if (hadFocus?.dataset?.passFor) fresh.querySelector("input")?.focus();
}

function focusCard(id, which) {
  const btns = $(`#sheet [data-id="${id}"]`)?.querySelectorAll(".icon-btn");
  const b = btns?.[which];
  if (b && !b.disabled) b.focus(); else btns?.[which ? 0 : 1]?.focus();
}

function moveItem(arr, from, to) {
  if (to < 0 || to >= arr.length) return;
  const [x] = arr.splice(from, 1);
  arr.splice(to, 0, x);
}

// Pointer drag-and-drop reordering for a list whose children map 1:1 onto `arr`.
function makeSortable(list, arr, onChange) {
  let dragIndex = -1;
  const items = () => [...list.children];
  const clear = () => items().forEach((c) => c.classList.remove("drop-before", "drop-after"));
  list.addEventListener("dragstart", (e) => {
    const item = e.target.closest("li");
    if (!item || e.dataTransfer.types.includes("Files")) return;
    dragIndex = items().indexOf(item);
    item.classList.add("drag-src");
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", "reorder");
  });
  list.addEventListener("dragend", () => {
    dragIndex = -1;
    clear();
    items().forEach((c) => c.classList.remove("drag-src"));
  });
  list.addEventListener("dragover", (e) => {
    if (dragIndex < 0) return;
    e.preventDefault();
    e.stopPropagation();
    const item = e.target.closest("li");
    clear();
    if (!item) return;
    const r = item.getBoundingClientRect();
    item.classList.add(e.clientX < r.left + r.width / 2 ? "drop-before" : "drop-after");
  });
  list.addEventListener("drop", (e) => {
    if (dragIndex < 0) return;
    e.preventDefault();
    e.stopPropagation();
    const item = e.target.closest("li");
    if (!item) return;
    let to = items().indexOf(item);
    const r = item.getBoundingClientRect();
    if (e.clientX >= r.left + r.width / 2) to++;
    if (to > dragIndex) to--;
    if (to !== dragIndex) {
      moveItem(arr, dragIndex, to);
      S.result = null;
      onChange();
    }
    dragIndex = -1;
  });
}

/* ---------- Page grid (extract / remove / organize) ---------- */

async function loadGrid(entry) {
  const gen = S.gen;
  try {
    const pdf = await openPdfJs(entry);
    if (gen !== S.gen) return;
    S.pages = Array.from({ length: pdf.numPages }, (_, i) => ({ index: i, key: i, rotation: 0, selected: false, deleted: false, canvas: null }));
  } catch (e) {
    if (gen !== S.gen) return;
    if (e?.name === "PasswordException") {
      entry.needsPassword = true;
      entry.passwordWrong = e.code === 2;
      entry.pdfjs = null;
    } else {
      entry.error = "Couldn't read this PDF. It may be damaged.";
    }
  }
  renderSheet();
  renderPanel();
}

let gridObserver = null;

function renderGrid(sheet) {
  const tool = S.tool;
  const f = S.files[0];
  const bar = el("div", { class: "files-bar" },
    el("p", {}, `${f.name}${f.pageCount ? `, ${plural(f.pageCount, "page")}` : ""}`),
    el("button", { class: "btn small", type: "button", onclick: chooseFiles, disabled: S.busy }, "Choose a different file"));
  sheet.append(bar);

  if (f.needsPassword) {
    const input = el("input", { type: "password", placeholder: "Password", "aria-label": `Password for ${f.name}` });
    const submit = () => {
      if (!input.value) return input.focus();
      f.password = input.value; f.needsPassword = false; f.passwordWrong = false; f.pdfjs = null;
      renderSheet(); loadGrid(f);
    };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } });
    sheet.append(el("div", { class: "drop" }, el("div", {},
      el("h2", {}, "This PDF is password-protected"),
      el("p", {}, f.passwordWrong ? "That password didn't work. Try again." : "Enter its password to see the pages."),
      el("div", { class: "inline-pass", style: "max-width:320px;margin:18px auto 0" }, input, el("button", { class: "btn small primary", type: "button", onclick: submit }, "Open")))));
    setTimeout(() => input.focus(), 0);
    return;
  }
  if (f.error) {
    sheet.append(el("div", { class: "message error" }, f.error));
    return;
  }
  if (!S.pages.length) {
    sheet.append(el("div", { class: "drop" }, el("div", { class: "spinner", role: "status", "aria-label": "Loading pages" })));
    return;
  }

  const list = el("ol", { class: "pages", "aria-label": "Pages" });
  gridObserver?.disconnect();
  const gen = S.gen;
  gridObserver = new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      gridObserver.unobserve(en.target);
      const p = S.pages.find((x) => String(x.key) === en.target.dataset.key);
      if (!p || p.canvas || p.loading) continue;
      p.loading = true;
      enqueue(async () => {
        if (gen !== S.gen) return;
        const c = await renderPageCanvas(f.pdfjs, p.index + 1, { width: 236, height: 306 });
        if (gen !== S.gen) return;
        p.canvas = c;
        const slot = $(`#sheet .page[data-key="${p.key}"] .thumb`);
        if (slot) { slot.replaceChildren(c); applyPageRotation(p); }
      }).catch((e) => console.warn(e));
    }
  }, { rootMargin: "400px" });

  S.pages.forEach((p, pos) => list.append(pageTile(p, pos, tool)));
  sheet.append(list);
  list.querySelectorAll(".page").forEach((n) => { if (!S.pages.find((p) => String(p.key) === n.dataset.key)?.canvas) gridObserver.observe(n); });
  if (tool.grid === "organize") makeSortable(list, S.pages, () => { renderSheet(); renderPanel(); });
}

function applyPageRotation(p) {
  if (!p.canvas) return;
  p.canvas.style.transform = rotatePreviewTransform(p.rotation, p.canvas.width / p.canvas.height);
}

function pageTile(p, pos, tool) {
  const thumb = el("span", { class: "thumb" });
  if (p.canvas) { thumb.append(p.canvas); applyPageRotation(p); }
  else thumb.append(el("span", { class: "spinner" }));
  const n = p.index + 1;
  if (tool.grid === "select") {
    const verb = tool.gridMode === "remove" ? "remove" : "keep";
    const li = el("li", { class: `page${p.selected ? " selected" : ""}`, dataset: { key: p.key } },
      el("button", { class: "pick", type: "button", "aria-pressed": String(p.selected), "aria-label": `Page ${n}, ${p.selected ? `marked to ${verb}` : "not selected"}`, disabled: S.busy,
        onclick: () => { p.selected = !p.selected; S.result = null; updateSelectionUI(); } },
        thumb, el("span", { class: "num" }, `Page ${n}`)));
    return li;
  }
  // organize
  const li = el("li", { class: `page${p.deleted ? " deleted" : ""}`, dataset: { key: p.key }, draggable: S.busy ? null : "true" },
    thumb,
    el("span", { class: "num" }, p.deleted ? `Page ${n} removed` : `Page ${n}`));
  const tools = el("div", { class: "tools" },
    el("button", { class: "icon-btn", type: "button", title: "Turn left", "aria-label": `Turn page ${n} left`, html: ICONS.rotL, disabled: S.busy,
      onclick: () => { p.rotation = (p.rotation + 270) % 360; applyPageRotation(p); S.result = null; renderPanel(); } }),
    el("button", { class: "icon-btn", type: "button", title: "Turn right", "aria-label": `Turn page ${n} right`, html: ICONS.rotR, disabled: S.busy,
      onclick: () => { p.rotation = (p.rotation + 90) % 360; applyPageRotation(p); S.result = null; renderPanel(); } }),
    el("button", { class: `icon-btn${p.deleted ? "" : " danger"}`, type: "button", title: p.deleted ? "Put back" : "Remove", "aria-label": `${p.deleted ? "Put back" : "Remove"} page ${n}`, html: p.deleted ? ICONS.restore : ICONS.trash, disabled: S.busy,
      onclick: () => { p.deleted = !p.deleted; S.result = null; renderSheet(); renderPanel(); } }),
    el("button", { class: "icon-btn", type: "button", title: "Move earlier", "aria-label": `Move page ${n} earlier`, html: ICONS.left, disabled: pos === 0 || S.busy,
      onclick: () => { moveItem(S.pages, pos, pos - 1); S.result = null; renderSheet(); renderPanel(); } }),
    el("button", { class: "icon-btn", type: "button", title: "Move later", "aria-label": `Move page ${n} later`, html: ICONS.right, disabled: pos === S.pages.length - 1 || S.busy,
      onclick: () => { moveItem(S.pages, pos, pos + 1); S.result = null; renderSheet(); renderPanel(); } }),
  );
  li.append(tools);
  return li;
}

function updateSelectionUI() {
  // Update tiles in place (keeps scroll position) and refresh the panel.
  for (const p of S.pages) {
    const li = $(`#sheet .page[data-key="${p.key}"]`);
    if (!li) continue;
    li.classList.toggle("selected", p.selected);
    const btn = li.querySelector("button.pick");
    const verb = S.tool.gridMode === "remove" ? "remove" : "keep";
    btn?.setAttribute("aria-pressed", String(p.selected));
    btn?.setAttribute("aria-label", `Page ${p.index + 1}, ${p.selected ? `marked to ${verb}` : "not selected"}`);
  }
  renderPanel();
}

/* =========================================================================
   Panel: options, run, progress, result
   ========================================================================= */

function renderPanel() {
  const panel = $("#panel");
  const tool = S.tool;
  if (!tool) return;
  // Keep focus on the field being edited across re-renders.
  const active = document.activeElement?.closest?.("#panel") ? document.activeElement : null;
  const focusedKey = active ? active.dataset.key ?? active.id : null;
  let caret = null;
  try { if (active && typeof active.selectionStart === "number") caret = [active.selectionStart, active.selectionEnd]; } catch (e) { /* not a text field */ }

  panel.replaceChildren();
  if (S.result) return renderResult(panel);

  const hasOptions = tool.options.some((o) => o.type !== "note") || tool.grid;
  panel.append(el("h2", {}, hasOptions ? "Options" : tool.name));
  if (tool.id === "merge" && S.files.length) {
    const known = S.files.every((f) => f.pageCount);
    const pages = S.files.reduce((a, f) => a + (f.pageCount || 0), 0);
    panel.append(el("p", { class: "hint", style: "color:var(--pencil);font-size:var(--step--1);margin:-6px 0 14px" },
      known ? `${plural(pages, "page")} from ${plural(S.files.length, "file")} will be joined in the order shown.` : "Files are joined in the order shown."));
  }
  if (tool.grid === "select") renderSelectionControls(panel);
  if (tool.grid === "organize") renderOrganizeControls(panel);
  renderOptionFields(panel, tool.options);

  const problem = readinessProblem();
  const btn = el("button", { class: "btn primary block", type: "button", disabled: !!problem || S.busy, onclick: run, id: "run-btn" }, S.busy ? "Working…" : tool.action);
  panel.append(btn);
  if (problem && !S.busy) panel.append(el("p", { class: "message note", id: "run-hint" }, problem));
  if (S.progress) {
    const pct = Math.round((S.progress.done / Math.max(1, S.progress.total)) * 100);
    panel.append(el("div", { class: "progress", role: "status" },
      el("div", { class: "bar" }, el("span", { style: `width:${pct}%` })),
      el("p", {}, S.progress.label)));
  }
  if (S.error) {
    panel.append(el("p", { class: "message error", role: "alert" }, S.error,
      S.errorReportable ? el("button", { class: "link-btn", type: "button", onclick: () => openReportDialog() }, " Report this problem") : null));
  }

  if (focusedKey) {
    const again = panel.querySelector(`[data-key="${focusedKey}"]`) || panel.querySelector(`#${CSS.escape(focusedKey)}`);
    if (again) {
      again.focus();
      if (caret) try { again.setSelectionRange(caret[0], caret[1]); } catch (e) { /* not a text field */ }
    }
  }
}

function readinessProblem() {
  const tool = S.tool;
  const min = tool.minFiles || 1;
  if (S.files.length < min) {
    if (!S.files.length) return tool.accept === "pdf" ? (tool.multiple ? "Add PDF files to start." : "Add a PDF to start.") : "Add images to start.";
    return `Add at least ${min} files to merge.`;
  }
  if (S.files.some((f) => f.needsPassword)) return "Enter the password for the locked file first.";
  if (S.files.some((f) => f.error)) return "Remove the files that couldn't be read.";
  if (tool.grid) {
    if (!S.pages.length) return "Loading pages…";
    if (tool.grid === "select") {
      const n = S.pages.filter((p) => p.selected).length;
      if (!n) return tool.gridMode === "remove" ? "Click the pages you want to remove." : "Click the pages you want to keep.";
      if (tool.gridMode === "remove" && n === S.pages.length) return "You can't remove every page. Leave at least one.";
    }
    if (tool.grid === "organize" && S.pages.every((p) => p.deleted)) return "Every page is removed. Put at least one back.";
  }
  if (tool.validate) return tool.validate(S.opts);
  return null;
}

function renderSelectionControls(panel) {
  const sel = selectedIndices();
  const remove = S.tool.gridMode === "remove";
  const setAll = (fn) => { S.pages.forEach((p) => (p.selected = fn(p))); S.result = null; updateSelectionUI(); };
  panel.append(el("div", { class: "sel-actions" },
    el("button", { class: "btn small", type: "button", onclick: () => setAll(() => true), disabled: !S.pages.length || S.busy }, "All"),
    el("button", { class: "btn small", type: "button", onclick: () => setAll((p) => p.index % 2 === 0), disabled: !S.pages.length || S.busy }, "Odd"),
    el("button", { class: "btn small", type: "button", onclick: () => setAll((p) => p.index % 2 === 1), disabled: !S.pages.length || S.busy }, "Even"),
    el("button", { class: "btn small quiet", type: "button", onclick: () => setAll(() => false), disabled: !sel.length || S.busy }, "Clear")));
  const input = el("input", { type: "text", id: "range-input", value: indicesToText(sel), placeholder: "e.g. 1-3, 7", disabled: !S.pages.length || S.busy, autocomplete: "off" });
  const hint = el("p", { class: "hint" }, remove ? "Click pages to mark them, or type page numbers." : "Click pages to pick them, or type page numbers.");
  input.addEventListener("change", () => {
    try {
      const set = input.value.trim() ? rangesToSet(parseRanges(input.value, S.pages.length)) : new Set();
      S.pages.forEach((p) => (p.selected = set.has(p.index)));
      S.error = null;
      S.result = null;
      updateSelectionUI();
    } catch (e) {
      hint.textContent = e.message;
      hint.style.color = "var(--correction)";
    }
  });
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") input.dispatchEvent(new Event("change")); });
  panel.append(el("div", { class: "field" },
    el("label", { for: "range-input" }, remove ? `Pages to remove (${sel.length})` : `Pages to keep (${sel.length})`), input, hint));
}

function renderOrganizeControls(panel) {
  const kept = S.pages.filter((p) => !p.deleted).length;
  const changed = S.pages.some((p, i) => p.index !== i || p.rotation || p.deleted);
  panel.append(el("p", { class: "hint", style: "color:var(--pencil);font-size:var(--step--1);margin:-6px 0 12px" },
    S.pages.length ? `${plural(kept, "page")} will be saved. Hover a page for turn and remove buttons, or drag it to a new spot.` : ""));
  panel.append(el("div", { class: "sel-actions" },
    el("button", { class: "btn small", type: "button", disabled: !S.pages.length || S.busy,
      onclick: () => { S.pages.forEach((p) => (p.rotation = (p.rotation + 90) % 360)); S.pages.forEach(applyPageRotation); S.result = null; renderPanel(); } }, "Turn all right"),
    el("button", { class: "btn small", type: "button", disabled: !S.pages.length || S.busy,
      onclick: () => { S.pages.reverse(); S.result = null; renderSheet(); renderPanel(); } }, "Reverse order"),
    el("button", { class: "btn small quiet", type: "button", disabled: !changed || S.busy,
      onclick: () => { S.pages.sort((a, b) => a.index - b.index).forEach((p) => { p.rotation = 0; p.deleted = false; }); S.result = null; renderSheet(); renderPanel(); } }, "Undo changes")));
}

function renderOptionFields(panel, specs) {
  for (const spec of specs) {
    if (spec.when && !spec.when(S.opts)) continue;
    if (spec.type === "row") {
      const row = el("div", { class: "row" });
      renderOptionFields(row, spec.items);
      panel.append(row);
      continue;
    }
    panel.append(optionField(spec));
  }
}

function setOpt(key, value, rerender = true) {
  S.opts[key] = value;
  S.result = null;
  if (S.tool.id === "rotate" && key === "angle") renderSheet();
  if (rerender) renderPanel();
  else {
    // Only refresh the run button state.
    const btn = $("#run-btn");
    const problem = readinessProblem();
    if (btn) btn.disabled = !!problem || S.busy;
    const hint = $("#run-hint");
    if (hint) { if (problem) hint.textContent = problem; else hint.remove(); }
    else if (problem && btn) btn.after(el("p", { class: "message note", id: "run-hint" }, problem));
  }
}

function optionField(spec) {
  const id = `opt-${spec.key || Math.random().toString(36).slice(2)}`;
  const v = S.opts[spec.key];
  const dis = S.busy;
  switch (spec.type) {
    case "label":
      return el("p", { class: "field", style: "font-weight:600;font-size:var(--step--1);margin-bottom:8px" }, spec.label);
    case "note":
      return el("p", { class: "message note", style: "margin:0 0 16px" }, spec.text);
    case "choices": {
      const wrap = el("div", { class: "choices", role: "radiogroup", "aria-labelledby": `${id}-l` });
      for (const it of spec.items) {
        wrap.append(el("label", { class: "choice" },
          el("input", { type: "radio", name: id, value: it.value, checked: v === it.value, disabled: dis, "data-key": `${spec.key}-${it.value}`,
            onchange: () => setOpt(spec.key, it.value) }),
          el("strong", {}, it.title),
          it.hint ? el("small", {}, it.hint) : null));
      }
      return el("div", { class: "field" }, el("span", { class: "label", id: `${id}-l` }, spec.label), wrap);
    }
    case "segmented": {
      const wrap = el("div", { class: "segmented", role: "radiogroup", "aria-labelledby": `${id}-l` });
      for (const it of spec.items) {
        wrap.append(el("label", {},
          el("input", { type: "radio", name: id, value: it.value, checked: v === it.value, disabled: dis, "data-key": `${spec.key}-${it.value}`,
            onchange: () => setOpt(spec.key, it.value) }),
          it.label));
      }
      return el("div", { class: "field" }, el("span", { class: "label", id: `${id}-l` }, spec.label), wrap);
    }
    case "select": {
      const sel = el("select", { id, disabled: dis, "data-key": spec.key, onchange: (e) => setOpt(spec.key, e.target.value) },
        spec.items.map((it) => el("option", { value: it.value, selected: v === it.value }, it.label)));
      return el("div", { class: "field" }, el("label", { for: id }, spec.label), sel);
    }
    case "text":
    case "password": {
      const input = el("input", { id, type: spec.type, value: v ?? "", placeholder: spec.placeholder, disabled: dis, "data-key": spec.key,
        autocomplete: spec.autocomplete || "off", spellcheck: "false" });
      input.addEventListener("input", () => setOpt(spec.key, input.value, false));
      return el("div", { class: "field" }, el("label", { for: id }, spec.label), input, spec.hint ? el("p", { class: "hint" }, spec.hint) : null);
    }
    case "number": {
      const input = el("input", { id, type: "number", value: v, min: spec.min, max: spec.max, disabled: dis, "data-key": spec.key, inputmode: "numeric" });
      input.addEventListener("input", () => setOpt(spec.key, input.value, false));
      return el("div", { class: "field" }, el("label", { for: id }, spec.label), input);
    }
    case "check": {
      return el("label", { class: "check" },
        el("input", { type: "checkbox", checked: !!v, disabled: dis, "data-key": spec.key, onchange: (e) => setOpt(spec.key, e.target.checked, false) }),
        el("span", {}, spec.label));
    }
    case "color": {
      const input = el("input", { id, type: "color", value: v, disabled: dis, "data-key": spec.key });
      input.addEventListener("input", () => setOpt(spec.key, input.value, false));
      return el("div", { class: "field" }, el("label", { for: id }, spec.label), input);
    }
    case "range": {
      const out = el("span", { style: "float:right;font-weight:600;color:var(--pencil)" }, `${v}${spec.unit || ""}`);
      const input = el("input", { id, type: "range", value: v, min: spec.min, max: spec.max, step: spec.step, disabled: dis, "data-key": spec.key });
      input.addEventListener("input", () => { out.textContent = `${input.value}${spec.unit || ""}`; setOpt(spec.key, +input.value, false); });
      return el("div", { class: "field" }, el("label", { for: id }, spec.label, out), input);
    }
    case "position": {
      const grid = el("div", { class: "position-grid", role: "radiogroup", "aria-labelledby": `${id}-l` });
      const cells = ["top-left", "top-center", "top-right", null, "bottom-left", "bottom-center", "bottom-right"];
      for (const c of cells) {
        if (!c) { grid.append(el("span", { class: "gap", "aria-hidden": "true" })); continue; }
        const [vv, hh] = c.split("-");
        grid.append(el("label", { title: `${vv === "top" ? "Top" : "Bottom"} ${hh}` },
          el("input", { type: "radio", name: id, value: c, checked: v === c, disabled: dis, "aria-label": `${vv === "top" ? "Top" : "Bottom"} ${hh}`, "data-key": `pos-${c}`,
            onchange: () => setOpt(spec.key, c) }),
          el("span", {})));
      }
      return el("div", { class: "field" }, el("span", { class: "label", id: `${id}-l` }, spec.label), grid);
    }
  }
  return el("div");
}

async function run() {
  if (S.busy || readinessProblem()) return;
  const tool = S.tool;
  const gen = S.gen;
  S.busy = true;
  S.error = null;
  S.errorReportable = false;
  S.progress = { done: 0, total: 1, label: "Starting" };
  renderSheet();
  renderPanel();
  let lastPaint = 0;
  const ctx = {
    files: S.files,
    opts: { ...S.opts },
    progress: (done, total, label) => {
      S.progress = { done, total, label };
      const now = performance.now();
      if (now - lastPaint > 60) {
        lastPaint = now;
        const bar = $("#panel .progress .bar span");
        const p = $("#panel .progress p");
        if (bar) bar.style.width = `${Math.round((done / Math.max(1, total)) * 100)}%`;
        if (p) p.textContent = label;
      }
    },
  };
  try {
    const result = await tool.run(ctx);
    if (gen !== S.gen) return;
    if (!result.outputs.length) {
      S.error = (result.notes || []).join(" ") || "Nothing was produced.";
    } else {
      await finishResult(result);
      announce(`Done. ${result.outputs.length === 1 ? result.outputs[0].name : plural(result.outputs.length, "file")} ready to download.`);
    }
  } catch (e) {
    if (gen !== S.gen) return;
    S.errorReportable = !(e instanceof UserError);
    if (S.errorReportable) {
      console.error(e);
      Errors.record(e, { tool: tool.id, kind: "tool" });
    }
    S.error = e instanceof UserError ? e.message : `Something went wrong: ${Errors.redact(e.message || e)}. The file may use a PDF feature this tool doesn't support yet.`;
  } finally {
    if (gen === S.gen) {
      S.busy = false;
      S.progress = null;
      renderSheet();
      renderPanel();
      if (S.result) $("#panel .btn.primary")?.focus();
    }
  }
}

async function finishResult(result) {
  const used = new Set();
  const outputs = result.outputs.map((o) => {
    let name = o.name, k = 2;
    while (used.has(name)) name = o.name.replace(/(\.[^.]+)$/, `-${k++}$1`);
    used.add(name);
    const blob = o.blob || new Blob([o.bytes], { type: name.endsWith(".pdf") ? "application/pdf" : "application/octet-stream" });
    return { ...o, name, blob, size: blob.size, url: trackUrl(URL.createObjectURL(blob)) };
  });
  let zip = null;
  if (outputs.length > 1) {
    S.progress = { done: 1, total: 1, label: "Packing ZIP file" };
    renderPanel();
    const z = new JSZip();
    for (const o of outputs) z.file(o.name, o.blob);
    const blob = await z.generateAsync({ type: "blob", compression: "STORE" });
    zip = { name: result.zipName || "files.zip", blob, size: blob.size, url: trackUrl(URL.createObjectURL(blob)) };
  }
  S.result = { outputs, zip, summary: result.summary, notes: result.notes || [] };
}

function renderResult(panel) {
  const r = S.result;
  const main = r.zip || r.outputs[0];
  panel.append(el("div", { class: "result" },
    el("h2", {}, el("span", { html: ICONS.done }), "Done"),
    r.summary ? el("p", { class: "summary" }, r.summary) : null,
    el("a", { class: "btn primary block", href: main.url, download: main.name }, `Download ${r.zip ? "all as ZIP" : main.name.endsWith(".pdf") ? "PDF" : "image"}`),
    el("p", { class: "hint", style: "font-size:var(--step--1);color:var(--pencil);margin-top:6px" }, `${main.name}, ${fmtBytes(main.size)}`),
    r.outputs.length > 1 || r.outputs[0].before
      ? el("ul", { class: "result-list" }, r.outputs.slice(0, 300).map((o) =>
          el("li", {},
            el("a", { href: o.url, download: o.name }, o.name),
            el("span", { class: "size" }, o.before
              ? [`${fmtBytes(o.before)} to ${fmtBytes(o.size)} `, el("span", { class: "saving" }, `-${Math.round((1 - o.size / o.before) * 100)}%`)]
              : fmtBytes(o.size)))))
      : null,
    r.notes.map((n) => el("p", { class: "message note" }, n)),
    el("div", { style: "display:flex;gap:8px;margin-top:16px;flex-wrap:wrap" },
      el("button", { class: "btn small", type: "button", onclick: () => { S.result = null; releaseResultUrls(r); renderPanel(); } }, "Change options"),
      el("button", { class: "btn small quiet", type: "button", onclick: () => { route(); } }, "Start over"))));
}

function releaseResultUrls(r) {
  for (const o of [...r.outputs, r.zip].filter(Boolean)) { URL.revokeObjectURL(o.url); objectUrls.delete(o.url); }
}

/* =========================================================================
   Global drag-and-drop of files onto the page
   ========================================================================= */

let dragDepth = 0;
const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes("Files");
window.addEventListener("dragenter", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  if (S.tool && !S.busy && ++dragDepth === 1) $("#sheet").classList.add("dragging");
});
window.addEventListener("dragleave", (e) => {
  if (!hasFiles(e)) return;
  if (--dragDepth <= 0) { dragDepth = 0; $("#sheet").classList.remove("dragging"); }
});
window.addEventListener("dragover", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault(); // stops Chrome from opening the file and leaving the page
  e.dataTransfer.dropEffect = S.tool && !S.busy ? "copy" : "none";
});
window.addEventListener("drop", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  $("#sheet").classList.remove("dragging");
  if (S.tool && !S.busy) addFiles(e.dataTransfer.files);
});

/* =========================================================================
   Error reporting (local log + user-initiated GitHub issue)
   ========================================================================= */

Errors.setSensitiveProvider(() => S.files.map((f) => f.name));
window.addEventListener("error", (e) => Errors.record(e.error || e.message, { tool: S.tool?.id, kind: "uncaught" }));
window.addEventListener("unhandledrejection", (e) => Errors.record(e.reason, { tool: S.tool?.id, kind: "unhandled" }));

function openReportDialog() {
  $("#report-dialog")?.remove();
  const entries = Errors.getEntries();
  const ctx = () => ({ tool: S.tool?.name, fileCount: S.files.length, note: note.value.trim() || undefined });
  const note = el("textarea", { id: "report-note", rows: "3", placeholder: "For example: merging 3 scanned PDFs from my phone" });
  const preview = el("textarea", { id: "report-body", rows: "12", readonly: true, spellcheck: "false" });
  const latest = entries[entries.length - 1];
  const title = latest ? `${S.tool?.name || latest.tool || "Folio"}: ${latest.message}`.slice(0, 90) : "Problem report";
  const open = el("a", { class: "btn primary", target: "_blank", rel: "noopener noreferrer", id: "report-open" }, "Open GitHub issue");
  const copyBtn = el("button", { class: "btn", type: "button", onclick: async () => {
    try { await navigator.clipboard.writeText(preview.value); copyBtn.textContent = "Copied"; }
    catch (e) { preview.select(); document.execCommand("copy"); copyBtn.textContent = "Copied"; }
    setTimeout(() => (copyBtn.textContent = "Copy report"), 1600);
  } }, "Copy report");
  const refresh = () => {
    preview.value = Errors.buildReport(ctx());
    open.href = Errors.issueUrl(title, preview.value);
  };
  note.addEventListener("input", refresh);
  const dialog = el("dialog", { id: "report-dialog", class: "report", "aria-labelledby": "report-title" },
    el("h2", { id: "report-title" }, "Report a problem"),
    el("p", { class: "report-lead" },
      "This opens a pre-filled issue on GitHub. Nothing is sent until you submit it there, and the report never includes file names or file contents."),
    entries.length ? null : el("p", { class: "message note" }, "No errors have been recorded, but you can still describe what went wrong."),
    el("label", { for: "report-note" }, "What were you doing? (optional)"), note,
    el("label", { for: "report-body" }, "What will be in the report"), preview,
    el("div", { class: "report-actions" },
      open, copyBtn,
      entries.length ? el("button", { class: "btn quiet", type: "button", onclick: () => { Errors.clearLog(); dialog.close(); } }, "Clear error log") : null,
      el("button", { class: "btn quiet", type: "button", onclick: () => dialog.close() }, "Close")));
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  refresh();
  dialog.showModal();
  note.focus();
}

$("#report-link").addEventListener("click", () => openReportDialog());
$("#footer-version").textContent = `Version ${Errors.VERSION}`;
$("#source-link").href = Errors.REPO_URL;

window.addEventListener("hashchange", route);
route();

// Exposed for automated tests only.
window.__folio = { S, TOOLS, parseRanges, addFiles, Errors, openReportDialog };
