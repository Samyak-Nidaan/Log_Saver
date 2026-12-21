// Formatter page: paste JSON, SQL or XML and get it formatted as you type.
import { FormatError, format } from "./format.js";

const $ = (id) => document.getElementById(id);
const DEFAULTS = { kind: "auto", indent: "2", minify: false, upper: true };
const EXT = { json: ".json", sql: ".sql", xml: ".xml" };
const MIME = { json: "application/json", sql: "application/sql", xml: "application/xml" };
const DRAFT_MAX = 2_000_000; // characters kept between openings of the panel
let prefs = { ...DEFAULTS };
let lastKind = "";
let errorPos = -1;
let timer;

async function loadPrefs() {
  const { formatter } = (await chrome.storage?.local.get("formatter")) || {};
  prefs = { ...DEFAULTS, ...formatter };
  for (const r of document.querySelectorAll('input[name="kind"]')) r.checked = r.value === prefs.kind;
  $("indent").value = prefs.indent;
  $("minify").checked = prefs.minify;
  $("upper").checked = prefs.upper;
}

function savePrefs(change) {
  Object.assign(prefs, change);
  chrome.storage?.local.set({ formatter: prefs });
  run();
}

function status(text, kind = "", gotoPos = -1) {
  $("status-text").textContent = text;
  $("status").className = `fmt-status ${kind}`;
  errorPos = gotoPos;
  $("goto").hidden = gotoPos < 0;
}

function run() {
  clearTimeout(timer);
  const text = $("input").value;
  $("upper-wrap").hidden = !(prefs.kind === "sql" || (prefs.kind === "auto" && lastKind === "sql"));
  if (!text.trim()) {
    $("output").value = "";
    $("kind-tag").hidden = true;
    lastKind = "";
    status("Paste something to format it.");
    setButtons();
    return;
  }
  const indent = prefs.indent === "tab" ? "\t" : " ".repeat(Number(prefs.indent));
  try {
    const r = format(prefs.kind, text, { indent, minify: prefs.minify, upper: prefs.upper });
    lastKind = r.kind;
    $("output").value = r.output;
    $("output").classList.remove("stale");
    $("kind-tag").textContent = r.kind.toUpperCase();
    $("kind-tag").hidden = false;
    const lines = r.output.split("\n").length;
    const how = prefs.minify ? "Minified" : "Formatted";
    const auto = prefs.kind === "auto" ? " (detected automatically)" : "";
    status([`${how} ${r.kind.toUpperCase()}${auto} · ${lines} line${lines === 1 ? "" : "s"}`, ...r.notes].join(" · "), "ok");
  } catch (e) {
    $("output").classList.add("stale"); // keep the last good result, greyed out
    $("kind-tag").hidden = true;
    if (e instanceof FormatError) status(`${(prefs.kind === "auto" ? detectLabel() : prefs.kind).toUpperCase()} error · ${e.message}`, "err", e.pos);
    else status(e.message, e.undetected ? "warn" : "err");
  }
  $("upper-wrap").hidden = !(prefs.kind === "sql" || (prefs.kind === "auto" && lastKind === "sql"));
  setButtons();
}

function detectLabel() {
  const t = $("input").value.trim();
  return t.startsWith("<") ? "xml" : t.startsWith("{") || t.startsWith("[") ? "json" : "sql";
}

function setButtons() {
  const has = !!$("output").value && !$("output").classList.contains("stale");
  $("copy").disabled = !has;
  $("save").disabled = !has;
  $("use").disabled = !has;
}

function later() {
  clearTimeout(timer);
  timer = setTimeout(run, $("input").value.length > 500_000 ? 600 : 150);
  keepDraft();
}

// The text survives closing the side panel (until the browser closes).
let draftTimer;
function keepDraft() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    const text = $("input").value;
    chrome.storage?.session?.set({ formatterDraft: text.length <= DRAFT_MAX ? text : "" });
  }, 400);
}

async function loadDraft() {
  if ($("input").value) return;
  const { formatterDraft } = (await chrome.storage?.session?.get("formatterDraft")) || {};
  if (formatterDraft) $("input").value = formatterDraft;
}

// In the side panel, offer a full tab for big text (the draft carries over).
async function setupOpenTab() {
  const tab = await chrome.tabs?.getCurrent?.();
  if (tab || !chrome.tabs) return; // already in a tab
  $("open-tab").hidden = false;
  $("open-tab").addEventListener("click", async () => {
    clearTimeout(draftTimer);
    const text = $("input").value;
    await chrome.storage.session.set({ formatterDraft: text.length <= DRAFT_MAX ? text : "" });
    chrome.tabs.create({ url: chrome.runtime.getURL("formatter.html") });
  });
}

// Select the character the error points at, and scroll to it.
function gotoError() {
  if (errorPos < 0) return;
  const box = $("input");
  box.focus();
  box.setSelectionRange(errorPos, Math.min(errorPos + 1, box.value.length));
  const line = box.value.slice(0, errorPos).split("\n").length;
  const lh = parseFloat(getComputedStyle(box).lineHeight) || 18;
  box.scrollTop = Math.max(0, (line - 4) * lh);
}

async function copy() {
  if ($("copy").disabled) return;
  await navigator.clipboard.writeText($("output").value);
  const b = $("copy");
  b.textContent = "Copied ✓";
  setTimeout(() => (b.textContent = "Copy"), 1500);
}

// Download the result; Log Saver's panel then asks which folder it goes to.
async function save() {
  if ($("save").disabled) return;
  const kind = lastKind || "json";
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  const url = URL.createObjectURL(new Blob([$("output").value], { type: MIME[kind] }));
  try {
    await chrome.downloads.download({ url, filename: `formatted_${stamp}${EXT[kind]}`, saveAs: false });
    status(`Saved as formatted_${stamp}${EXT[kind]}. Choose its folder in the Log Saver panel.`, "ok");
  } catch (e) {
    status(e.message, "err");
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

// ---------- wiring ----------

$("input").addEventListener("input", later);
$("input").addEventListener("keydown", (e) => {
  if (e.key === "Tab" && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    document.execCommand("insertText", false, prefs.indent === "tab" ? "\t" : " ".repeat(Number(prefs.indent)));
  }
});
document.addEventListener("keydown", (e) => {
  if (e.ctrlKey && e.key === "Enter") { e.preventDefault(); run(); }
  if (e.ctrlKey && e.shiftKey && (e.key === "C" || e.key === "c")) { e.preventDefault(); copy(); }
});
for (const r of document.querySelectorAll('input[name="kind"]')) {
  r.addEventListener("change", () => savePrefs({ kind: r.value }));
}
$("indent").addEventListener("change", (e) => savePrefs({ indent: e.target.value }));
$("minify").addEventListener("change", (e) => savePrefs({ minify: e.target.checked }));
$("upper").addEventListener("change", (e) => savePrefs({ upper: e.target.checked }));
$("clear").addEventListener("click", () => { $("input").value = ""; run(); keepDraft(); $("input").focus(); });
$("use").addEventListener("click", () => { $("input").value = $("output").value; run(); keepDraft(); });
$("copy").addEventListener("click", copy);
$("save").addEventListener("click", save);
$("goto").addEventListener("click", gotoError);

// Drop a file onto the page to format its contents.
document.addEventListener("dragover", (e) => { e.preventDefault(); document.body.classList.add("drop"); });
document.addEventListener("dragleave", (e) => { if (!e.relatedTarget) document.body.classList.remove("drop"); });
document.addEventListener("drop", async (e) => {
  e.preventDefault();
  document.body.classList.remove("drop");
  const file = e.dataTransfer.files[0];
  if (!file) return;
  if (file.size > 20 * 1024 * 1024) { status(`${file.name} is over 20 MB, too big to format here.`, "err"); return; }
  $("input").value = await file.text();
  run();
  keepDraft();
});

await loadPrefs();
await loadDraft();
run();
setupOpenTab();
