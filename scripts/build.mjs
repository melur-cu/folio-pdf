// Builds the extension for each browser into dist/<target>/ and packs it.
//   node scripts/build.mjs            -> chrome + firefox
//   node scripts/build.mjs chrome     -> chrome only
// Output: dist/chrome/, dist/folio-pdf-chrome.zip, dist/firefox/, dist/folio-pdf-firefox.xpi
import { cpSync, rmSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const targets = process.argv.slice(2).length ? process.argv.slice(2) : ["chrome", "firefox"];
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

for (const target of targets) {
  const manifestPath = join(root, "platform", target, "manifest.json");
  const out = join(root, "dist", target);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  cpSync(join(root, "src"), out, { recursive: true });
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.version = pkg.version; // package.json is the single source of the version
  writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

  const zip = new JSZip();
  for (const file of walk(out)) zip.file(relative(out, file).split("\\").join("/"), readFileSync(file));
  const bytes = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 9 } });
  const ext = target === "firefox" ? "xpi" : "zip";
  const packed = join(root, "dist", `folio-pdf-${target}.${ext}`);
  writeFileSync(packed, bytes);
  console.log(`${target}: dist/${target}/ and ${relative(root, packed)} (${(bytes.length / 1048576).toFixed(1)} MB)`);
}
