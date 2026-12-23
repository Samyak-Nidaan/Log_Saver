// Formatter page: paste JSON, SQL or XML and get it checked and formatted as you type.
import { createEditor } from "./editor.js";
import { FormatError, detect, format } from "./format.js";
import { fixAll, lint } from "./lint.js";

const $ = (id) => document.getElementById(id);
const DEFAULTS = { kind: "auto", indent: "2", minify: false, upper: true };
const EXT = { json: ".json", sql: ".sql", xml: ".xml" };
const MIME = { json: "application/json", sql: "application/sql", xml: "application/xml" };
const DRAFT_MAX = 2_000_000; // characters kept between openings of the panel
const LINT_MAX = 3_000_000; // longer text is only checked when it can't be formatted
let prefs = { ...DEFAULTS };
let lastKind = "";
let timer;
let jump = true; // go to the first problem: after opening, pasting, dropping a file or a fix
const editor = createEditor({ root: $("editor"), box: $("input"), gutter: $("gutter"), marks: $("marks"), card: $("card") });
const output = createEditor({ root: $("out-editor"), box: $("output"), gutter: $("out-gutter"), marks: $("out-marks") });
editor.onfix = () => { jump = true; run(); };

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

function status(text, kind = "") {
  $("status-text").textContent = text;
  $("status").className = `fmt-status ${kind}`;
}

function run() {
  clearTimeout(timer);
  const text = $("input").value;
  const jumpNow = jump;
  jump = false;
  const kind = prefs.kind === "auto" ? detect(text) : prefs.kind;
  $("upper-wrap").hidden = kind !== "sql";
  if (!text.trim()) {
    $("output").value = "";
    $("output").classList.remove("stale");
    $("kind-tag").hidden = true;
    lastKind = "";
    output.update("");
    showProblems("", [], jumpNow);
    badge("");
    status("Paste something to format it.");
    setButtons();
    return;
  }

  const indent = prefs.indent === "tab" ? "\t" : " ".repeat(Number(prefs.indent));
  let result;
  let error;
  try {
    result = format(prefs.kind, text, { indent, minify: prefs.minify, upper: prefs.upper });
  } catch (e) {
    error = e;
  }
  const checked = !!kind && (!!error || text.length <= LINT_MAX);
  const problems = checked ? lint(kind, text) : [];
  if (error instanceof FormatError && !problems.some((p) => p.severity === "error")) {
    problems.push({ from: error.pos, to: error.pos + 1, severity: "error", message: error.reason });
  }
  const count = (severity, word) => {
    const n = problems.filter((p) => p.severity === severity).length;
    return n ? `${n} ${word}${n === 1 ? "" : "s"}` : "";
  };
  const errors = count("error", "error");
  const found = [errors, count("warning", "warning")].filter(Boolean).join(", ");

  if (result) {
    lastKind = result.kind;
    $("output").value = result.output;
    $("output").classList.remove("stale");
    $("kind-tag").textContent = result.kind.toUpperCase();
    const lines = result.output.split("\n").length;
    const auto = prefs.kind === "auto" ? " (detected automatically)" : "";
    status([found || (checked ? "No problems" : ""), `${prefs.minify ? "Minified" : "Formatted"} ${result.kind.toUpperCase()}${auto}`, `${lines} line${lines === 1 ? "" : "s"}`, ...result.notes]
      .filter(Boolean).join(" · "), errors ? "err" : found ? "warn" : "ok");
  } else {
    if (kind !== lastKind) $("output").value = "";
    $("output").classList.add("stale"); // keep the last good result, greyed out
    if (error.undetected) status(error.message, "warn");
    else status(found ? `${kind.toUpperCase()} · ${found}, highlighted in the input` : error.message, "err");
  }
  $("kind-tag").hidden = !result;
  output.update(lastKind);
  showProblems(kind, problems, jumpNow);
  if (found) badge(found, errors ? "err" : "warn");
  else if (checked) badge("✓ No problems", "ok");
  else badge(kind ? "Too long to check" : "");
  setButtons();
}

// The result of the check, next to "Input". Clicking it goes to the next problem.
function badge(text, kind = "") {
  $("check").textContent = text;
  $("check").className = `check-badge ${kind}`;
  $("check").hidden = !text;
  $("check").disabled = kind !== "err" && kind !== "warn";
  $("check").title = $("check").disabled ? "" : "Show the next problem (F8)";
}

function showProblems(kind, problems, jumpNow) {
  editor.update(kind, problems, jumpNow);
  document.body.classList.toggle("has-errors", problems.some((p) => p.severity === "error"));
  $("next").hidden = !problems.length;
  const sure = problems.filter((p) => p.fix && !p.fix.guess).length;
  $("fix-all").hidden = sure < 2;
  $("fix-all").textContent = `Fix all ${sure}`;
  $("fix-all").onclick = () => {
    editor.change(0, $("input").value.length, fixAll(kind, $("input").value).text);
    editor.onfix();
  };
}

function setButtons() {
  const has = !!$("output").value && !$("output").classList.contains("stale");
  $("copy").disabled = !has;
  $("save").disabled = !has;
  $("use").disabled = !has;
}

function later() {
  clearTimeout(timer);
  timer = setTimeout(run, $("input").value.length > 200_000 ? 600 : 150);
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
$("input").addEventListener("paste", () => { jump = true; });
$("input").addEventListener("keydown", (e) => {
  if (e.key === "Tab" && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    document.execCommand("insertText", false, prefs.indent === "tab" ? "\t" : " ".repeat(Number(prefs.indent)));
  }
});
document.addEventListener("keydown", (e) => {
  if (e.ctrlKey && e.key === "Enter") { e.preventDefault(); jump = true; run(); }
  if (e.key === "F8") { e.preventDefault(); editor.step(e.shiftKey ? -1 : 1); }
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
$("next").addEventListener("click", () => editor.step(1));
$("check").addEventListener("click", () => editor.step(1));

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
  jump = true;
  run();
  keepDraft();
});

await loadPrefs();
await loadDraft();
run();
setupOpenTab();
