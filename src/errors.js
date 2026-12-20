// Error reporting for Folio PDF.
//
// Nothing here makes a network request. Unexpected errors are kept in a small local log.
// When the user chooses "Report this problem", they see the exact report text, and can
// copy it or open a pre-filled GitHub issue in a new tab. Nothing is sent unless they
// submit that issue themselves. File names and file contents are never included.

const MAX_ENTRIES = 20;
const STORAGE_KEY = "folio-error-log";
const MAX_URL = 7500; // GitHub rejects very long issue URLs

const manifest = (() => {
  try { return chrome.runtime.getManifest(); } catch (e) { return {}; }
})();
export const VERSION = manifest.version || "dev";
export const REPO_URL = (manifest.homepage_url || "https://github.com/melur-cu/folio-pdf").replace(/\/+$/, "");

let entries = load();
let sensitive = () => []; // returns strings that must never appear in a report (e.g. file names)

function load() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]").slice(-MAX_ENTRIES); } catch (e) { return []; }
}
function save() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(entries)); } catch (e) { /* storage unavailable: memory only */ }
}

export function setSensitiveProvider(fn) { sensitive = fn; }

// Removes anything that could identify the user's files or computer.
export function redact(text) {
  let s = String(text ?? "");
  for (const name of sensitive()) {
    if (!name) continue;
    s = s.split(name).join("<file>");
    const base = name.replace(/\.[^.]+$/, "");
    if (base.length > 2) s = s.split(base).join("<file>");
  }
  return s
    .replace(/(chrome|moz)-extension:\/\/[^/\s)]+\//g, "")
    .replace(/[A-Za-z]:\\[^\s"')]+/g, "<path>")
    .replace(/(^|[\s"'(])\/(home|Users|tmp|var|private|mnt)\/[^\s"')]+/g, "$1<path>");
}

export function record(error, context = {}) {
  const e = error instanceof Error ? error : new Error(String(error?.reason ?? error?.message ?? error));
  const entry = {
    time: new Date().toISOString(),
    tool: context.tool || null,
    kind: context.kind || "error",
    message: redact(e.message).slice(0, 400),
    name: e.name || "Error",
    // Keep only stack frames (Chrome: "    at fn (file:1:2)", Firefox: "fn@file:1:2"), not the repeated message line.
    stack: redact(e.stack || "").split("\n").map((l) => l.trim()).filter((l) => /^at\s|@.*:\d+:\d+$/.test(l)).slice(0, 8).join("\n").slice(0, 1200),
  };
  // Don't fill the log with the same error repeated.
  const last = entries[entries.length - 1];
  if (last && last.message === entry.message && last.tool === entry.tool) last.count = (last.count || 1) + 1;
  else entries.push(entry);
  entries = entries.slice(-MAX_ENTRIES);
  save();
  return entry;
}

export function getEntries() { return entries.slice(); }
export function clearLog() { entries = []; save(); }

function browserName() {
  const ua = navigator.userAgent;
  const m = ua.match(/(Firefox|Edg|OPR|Chrome)\/([\d.]+)/);
  if (!m) return "Unknown browser";
  const names = { Edg: "Edge", OPR: "Opera" };
  return `${names[m[1]] || m[1]} ${m[2].split(".")[0]}`;
}

function platformName() {
  const p = navigator.userAgentData?.platform || navigator.platform || "";
  if (/win/i.test(p)) return "Windows";
  if (/mac/i.test(p)) return "macOS";
  if (/linux/i.test(p)) return "Linux";
  if (/cros/i.test(p)) return "ChromeOS";
  return p || "Unknown OS";
}

export function buildReport({ tool, fileCount, note } = {}) {
  const latest = entries[entries.length - 1];
  const lines = [
    "### What happened",
    note || "_Describe what you were doing, for example: merging 3 scanned PDFs._",
    "",
    "### Details",
    `- Folio PDF: ${VERSION}`,
    `- Browser: ${browserName()} on ${platformName()}`,
    `- Tool: ${tool || "none open"}`,
    `- Files loaded: ${fileCount ?? 0}`,
  ];
  if (latest) {
    lines.push("", "### Latest error", "```", `${latest.name}: ${latest.message}`, latest.stack || "", "```");
  }
  const older = entries.slice(0, -1).slice(-5).reverse();
  if (older.length) {
    lines.push("", "### Earlier errors");
    for (const o of older) lines.push(`- ${o.time.slice(0, 16).replace("T", " ")} ${o.tool || "-"}: ${o.message}${o.count > 1 ? ` (x${o.count})` : ""}`);
  }
  lines.push("", "_No file names or file contents are included in this report._");
  return lines.join("\n");
}

export function issueUrl(title, body) {
  const base = `${REPO_URL}/issues/new?labels=bug,user-report&title=${encodeURIComponent(title)}&body=`;
  let b = body;
  while (base.length + encodeURIComponent(b).length > MAX_URL && b.length > 200) {
    b = b.slice(0, Math.floor(b.length * 0.8)) + "\n\n_(report shortened to fit)_";
  }
  return base + encodeURIComponent(b);
}
