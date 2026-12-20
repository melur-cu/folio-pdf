// End-to-end test: loads the built Chrome extension (dist/chrome) in Chrome via Playwright,
// runs every tool through the real UI, and checks the downloaded files.
//
//   npm run build:chrome && node tests/e2e.mjs
//
// Needs a Chrome/Chromium: either `npx playwright install chromium`, or set CHROME_PATH.
import { chromium } from "playwright";
import { mkdirSync, rmSync, writeFileSync, readFileSync, mkdtempSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import JSZip from "jszip";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

const require = createRequire(import.meta.url);
const { PDFDocument, StandardFonts, rgb, degrees } = require("@cantoo/pdf-lib");
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const EXT = join(root, "dist", "chrome");
const FIX = join(root, "tests", ".fixtures");
const OUT = join(root, "tests", ".output");

/* ---------- fixtures ---------- */
async function makeFixtures() {
  rmSync(FIX, { recursive: true, force: true });
  mkdirSync(FIX, { recursive: true });
  const d = await PDFDocument.create();
  const bold = await d.embedFont(StandardFonts.HelveticaBold);
  const times = await d.embedFont(StandardFonts.TimesRoman);
  for (let i = 1; i <= 12; i++) {
    const size = i === 8 ? [842, 595] : [595, 842];
    const p = d.addPage(size);
    p.drawRectangle({ x: 30, y: 30, width: size[0] - 60, height: size[1] - 60, borderColor: rgb(0.2, 0.3, 0.7), borderWidth: 3 });
    p.drawText(`Page ${i}`, { x: 60, y: size[1] - 120, size: 56, font: bold });
    p.drawText("The quarterly maintenance report covers the pump station on Harbour Road.", { x: 60, y: size[1] - 200, size: 13, font: times });
    if (i === 5) p.setRotation(degrees(90));
  }
  writeFileSync(join(FIX, "report.pdf"), await d.save());
  const a = await PDFDocument.create();
  for (let i = 1; i <= 3; i++) a.addPage([612, 792]).drawText(`Appendix ${i}`, { x: 72, y: 700, size: 40, font: await a.embedFont(StandardFonts.Helvetica) });
  writeFileSync(join(FIX, "appendix.pdf"), await a.save());
}

/* ---------- helpers ---------- */
async function pdfText(bytes, pageNo, password) {
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), password, verbosity: 0 });
  const doc = await task.promise;
  const pg = await doc.getPage(pageNo);
  const tc = await pg.getTextContent();
  const s = tc.items.map((x) => x.str).join(" ").replace(/\s+/g, " ");
  await task.destroy();
  return s;
}
const pages = async (bytes) => (await PDFDocument.load(bytes, { ignoreEncryption: true })).getPageCount();
async function isEncrypted(bytes) {
  try { await PDFDocument.load(bytes); return false; } catch (e) { return /encrypted/i.test(e.message); }
}
async function zipEntries(bytes) {
  const z = await JSZip.loadAsync(bytes);
  return Object.fromEntries(await Promise.all(Object.keys(z.files).map(async (n) => [n, await z.file(n).async("nodebuffer")])));
}

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};

/* ---------- browser ---------- */
async function main() {
  await makeFixtures();
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "folio-")), {
    // Extensions need full Chromium ("chromium" channel), not Playwright's headless shell.
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chromium" }),
    headless: true,
    acceptDownloads: true,
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, "--no-sandbox"],
  });
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent("serviceworker"));
  const id = new URL(sw.url()).host;
  const errors = [];

  async function tool(name, files) {
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
    await page.goto(`chrome-extension://${id}/app.html#${name}`);
    await page.waitForSelector("#tool:not([hidden])");
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.click("#sheet .drop button")]);
    await chooser.setFiles(files.map((f) => (f.startsWith("/") ? f : join(FIX, f))));
    return page;
  }
  async function run(page, outName, timeout = 180000) {
    await page.waitForFunction(() => { const b = document.querySelector("#run-btn"); return b && !b.disabled; }, null, { timeout: 30000 });
    await page.click("#run-btn");
    await page.waitForSelector("#panel .result, #panel .message.error", { timeout });
    const err = await page.$("#panel .message.error");
    if (err) throw new Error(await err.textContent());
    const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#panel .result a.btn.primary")]);
    const dest = join(OUT, outName || dl.suggestedFilename());
    await dl.saveAs(dest);
    await page.close();
    return readFileSync(dest);
  }
  const step = async (name, fn) => {
    try { await fn(); } catch (e) { check(name, false, e.message.split("\n")[0]); }
  };

  await step("merge", async () => {
    const p = await tool("merge", ["report.pdf", "appendix.pdf"]);
    const b = await run(p, "merged.pdf");
    check("merge", (await pages(b)) === 15 && (await pdfText(b, 13)).includes("Appendix 1"));
  });
  await step("split", async () => {
    const p = await tool("split", ["report.pdf"]);
    await p.fill("#opt-ranges", "1-3, 4-");
    const z = await zipEntries(await run(p, "split.zip"));
    check("split", (await pages(z["report-pages-1-3.pdf"])) === 3 && (await pages(z["report-pages-4-12.pdf"])) === 9);
  });
  await step("extract", async () => {
    const p = await tool("extract", ["report.pdf"]);
    await p.waitForSelector(".page canvas");
    await p.fill("#range-input", "2, 5-6");
    await p.press("#range-input", "Enter");
    const b = await run(p, "extract.pdf");
    check("extract", (await pages(b)) === 3 && (await pdfText(b, 3)).includes("Page 6"));
  });
  await step("remove", async () => {
    const p = await tool("remove", ["report.pdf"]);
    await p.waitForSelector(".page canvas");
    await p.click(".page:nth-child(1) button.pick");
    const b = await run(p, "removed.pdf");
    check("remove pages", (await pages(b)) === 11 && (await pdfText(b, 1)).includes("Page 2"));
  });
  await step("organize", async () => {
    const p = await tool("organize", ["report.pdf"]);
    await p.waitForSelector(".page canvas");
    await p.click("text=Reverse order");
    const b = await run(p, "organized.pdf");
    check("organize", (await pdfText(b, 1)).includes("Page 12"));
  });
  await step("rotate", async () => {
    const p = await tool("rotate", ["appendix.pdf"]);
    const b = await run(p, "rotated.pdf");
    const doc = await PDFDocument.load(b);
    check("rotate", doc.getPages().every((pg) => pg.getRotation().angle === 90));
  });
  let jpgs = [];
  await step("pdf2img", async () => {
    const p = await tool("pdf2img", ["report.pdf"]);
    await p.click('[data-key="which-some"]');
    await p.fill("#opt-pages", "1-2");
    const z = await zipEntries(await run(p, "pages.zip"));
    jpgs = Object.entries(z).map(([n, buf]) => { const f = join(OUT, n); writeFileSync(f, buf); return f; });
    check("PDF to images", jpgs.length === 2 && z[Object.keys(z)[0]][0] === 0xff);
  });
  let scanned;
  await step("img2pdf", async () => {
    const p = await tool("img2pdf", jpgs);
    scanned = await run(p, "scanned.pdf");
    check("images to PDF", (await pages(scanned)) === 2 && (await pdfText(scanned, 1)).trim() === "");
  });
  await step("ocr", async () => {
    const p = await tool("ocr", [join(OUT, "scanned.pdf")]);
    const b = await run(p, "ocr.pdf");
    check("OCR", (await pdfText(b, 1)).includes("Harbour Road"));
  });
  await step("compress", async () => {
    const p = await tool("compress", [join(OUT, "scanned.pdf")]);
    await p.click('[data-key="level-high"]');
    const b = await run(p, "compressed.pdf");
    check("compress", b.length < scanned.length, `${scanned.length} -> ${b.length} bytes`);
  });
  await step("numbers", async () => {
    const p = await tool("numbers", ["report.pdf"]);
    await p.selectOption("#opt-format", "page-n-of");
    const b = await run(p, "numbered.pdf");
    check("page numbers", (await pdfText(b, 5)).includes("Page 5 of 12"));
  });
  await step("watermark", async () => {
    const p = await tool("watermark", ["appendix.pdf"]);
    await p.click('label:has([data-key="angle-flat"])');
    const b = await run(p, "watermarked.pdf");
    check("watermark", (await pdfText(b, 1)).includes("CONFIDENTIAL"));
  });
  await step("protect+unlock", async () => {
    let p = await tool("protect", ["appendix.pdf"]);
    await p.fill("#opt-pw", "s3cret");
    await p.fill("#opt-pw2", "s3cret");
    const prot = await run(p, "protected.pdf");
    check("protect", (await isEncrypted(prot)) && (await pdfText(prot, 1, "s3cret")).includes("Appendix 1"));
    p = await tool("unlock", [join(OUT, "protected.pdf")]);
    await p.waitForSelector(".inline-pass input");
    await p.fill(".inline-pass input", "s3cret");
    await p.click(".inline-pass button");
    const un = await run(p, "unlocked.pdf");
    check("unlock", !(await isEncrypted(un)) && (await pdfText(un, 1)).includes("Appendix 1"));
  });

  await step("error report", async () => {
    const p = await tool("merge", ["report.pdf"]);
    await p.waitForSelector(".card canvas");
    await p.evaluate(() => setTimeout(() => { throw new Error("folio-test-error while reading report.pdf from /home/alice/Documents/report.pdf"); }));
    await p.waitForTimeout(300);
    await p.click("#report-link");
    await p.fill("#report-note", "merging two files");
    const body = await p.inputValue("#report-body");
    const href = await p.getAttribute("#report-open", "href");
    const version = JSON.parse(readFileSync(join(EXT, "manifest.json"), "utf8")).version;
    check("error report: captures error and context", body.includes("folio-test-error") && body.includes(`Folio PDF: ${version}`) && body.includes("merging two files") && body.includes("Merge PDF"));
    check("error report: hides file names and paths", !/report\.pdf|\/home\/alice|alice/.test(body), body.split("\n").find((l) => l.includes("folio-test")));
    check("error report: opens a GitHub issue, sends nothing itself", href.startsWith("https://github.com/melur-cu/folio-pdf/issues/new?") && decodeURIComponent(href).includes("folio-test-error"));
    await p.close();
  });

  const unexpected = errors.filter((e) => !e.includes("folio-test-error"));
  check("no page errors", unexpected.length === 0, unexpected.join("; "));
  await ctx.close();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
