import {
  TYPE_PRESETS, addRecent, baseName, callHost, extOf, flashBadge, getSettings, guessFolder,
  normExt, setSettings, shortPath, stemOf,
} from "./common.js";

// ---------- context ----------
const params = new URLSearchParams(location.search);
const src = params.get("src") || "";
const downloadId = Number(params.get("id"));
const mode = params.get("mode") || "window"; // sidebar (docked in a page) | window (small window)
const fileName = baseName(src);
const fileExt = extOf(src);
const isZip = fileExt === ".zip";
const isDat = fileExt === ".dat";

const $ = (id) => document.getElementById(id);
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter((k) => k !== null && k !== undefined));
  return n;
};

let settings;
let root = "";
let allFolders = [];
let logsFolders = [];
let browsed = []; // picked with Browse...
let action = "move"; // "move" | "logs"
let newType = ""; // "" = keep the file's own type
let selected = "";
let suggested = "";
let visible = []; // folder rows in display order, for arrow keys
let busy = false;

document.body.classList.add(mode);
if (mode === "sidebar") parent.postMessage({ logSaver: "ready" }, "*");

function closeChooser() {
  if (mode === "sidebar") parent.postMessage({ logSaver: "close" }, "*");
  else chrome.windows.getCurrent((w) => (w ? chrome.windows.remove(w.id) : window.close()));
}

function showStatus(text, kind = "info") {
  $("status").textContent = text;
  $("status").className = `status ${text ? kind : ""}`;
}

// Folder as "Client › sub › folder" pieces.
function pieces(f) {
  return shortPath(f, root).split(/[\\/]/).filter(Boolean);
}

function prettyPath(f) {
  const p = pieces(f);
  const frag = document.createDocumentFragment();
  frag.append(el("span", { className: "client", textContent: p[0] || f }));
  for (const part of p.slice(1)) frag.append(el("span", { className: "sep", textContent: "›" }), part);
  return frag;
}

// ---------- file card ----------

function renderFile() {
  $("file").textContent = fileName;
  const badge = $("badge");
  badge.textContent = (fileExt.slice(1) || "file").slice(0, 4);
  badge.classList.add(fileExt.slice(1));
  chrome.downloads?.search({ id: downloadId }).then(([item]) => {
    if (!item) return;
    const bits = [];
    if (item.fileSize > 0) bits.push(formatBytes(item.fileSize));
    try {
      const from = new URL(item.referrer || item.finalUrl || item.url).hostname;
      if (from) bits.push(`from ${from}`);
    } catch { /* data: / blob: urls */ }
    bits.push("in Downloads");
    $("meta").textContent = bits.join(" · ");
  }).catch(() => {});
}

function formatBytes(n) {
  const u = ["B", "KB", "MB", "GB"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i && n < 10 ? 1 : 0)} ${u[i]}`;
}

// ---------- zip: extract as logs or keep ----------

function renderZip() {
  $("zip-step").hidden = false;
  action = settings.zipAction === "move" ? "move" : "logs";
  for (const r of document.querySelectorAll('input[name="zip"]')) {
    r.checked = r.value === action;
    r.addEventListener("change", () => {
      action = r.value;
      selected = "";
      renderFolders();
    });
  }
}

// ---------- file type ----------

function renderTypes() {
  $("type-step").hidden = false;
  const chips = $("chips");
  const keep = el("button", { type: "button", className: "chip", textContent: fileExt ? `Keep ${fileExt}` : "Keep as is" });
  keep.dataset.type = "";
  chips.append(keep);
  for (const t of TYPE_PRESETS.filter((t) => t !== fileExt)) {
    const b = el("button", { type: "button", className: "chip", textContent: t });
    b.dataset.type = t;
    chips.append(b);
  }
  const other = el("input", {
    type: "text", className: "input chip-input", id: "custom-type", placeholder: "other…",
    ariaLabel: "Other file type", autocomplete: "off",
  });
  chips.append(other);

  chips.addEventListener("click", (e) => {
    const t = e.target.closest(".chip")?.dataset.type;
    if (t !== undefined) setType(t);
  });
  other.addEventListener("input", () => setType(other.value, true));
  other.addEventListener("keydown", (e) => { if (e.key === "Enter") save(); });

  // .dat files show the choice straight away; others behind "Change file type..."
  chips.hidden = !isDat;
  $("type-toggle").hidden = isDat;
  $("type-toggle").addEventListener("click", () => {
    chips.hidden = false;
    $("type-toggle").hidden = true;
  });
  setType(isDat ? settings.datType : "");
}

function setType(t, fromInput = false) {
  newType = normExt(t);
  if (newType === fileExt) newType = "";
  for (const chip of document.querySelectorAll(".chip")) {
    chip.setAttribute("aria-pressed", String(!fromInput && chip.dataset.type === newType));
  }
  const other = $("custom-type");
  if (other) {
    if (!fromInput) other.value = "";
    other.classList.toggle("active", fromInput && !!newType);
  }
  renderSummary();
}

// ---------- folders ----------

function candidates() {
  return action === "logs" ? logsFolders : allFolders;
}

function select(f, scroll = false) {
  selected = f;
  for (const row of document.querySelectorAll(".frow")) {
    const on = same(row.dataset.path, f);
    row.setAttribute("aria-selected", String(on));
    if (on && scroll) row.scrollIntoView({ block: "nearest" });
  }
  for (const p of document.querySelectorAll(".pill")) p.setAttribute("aria-pressed", String(same(p.dataset.path, f)));
  renderSummary();
}

function folderRow(f) {
  const row = el("button", { type: "button", className: "frow", title: f, role: "option" },
    el("span", { className: "fname" }, prettyPath(f)),
    same(f, suggested) ? el("span", { className: "tag", textContent: "Suggested" }) : null);
  row.dataset.path = f;
  row.setAttribute("aria-selected", String(same(f, selected)));
  row.addEventListener("click", () => select(f));
  row.addEventListener("dblclick", () => { select(f); save(); });
  return row;
}

function renderFolders() {
  const list = candidates();
  $("where-title").textContent = action === "logs" ? "Which logs folder?" : "Where to?";
  const inList = (f) => list.some((x) => same(x, f));

  suggested = guessFolder(fileName, list, root, settings.recent);
  if (!selected || (action === "logs" && !inList(selected))) selected = suggested;

  // Recent pills: quick one-click picks that fit the current action.
  const recent = [...browsed, ...settings.recent]
    .filter((f, i, a) => a.findIndex((x) => same(x, f)) === i)
    .filter((f) => (action === "logs" ? inList(f) : true))
    .slice(0, 6);
  $("recent").replaceChildren(...recent.map((f) => {
    const p = el("button", { type: "button", className: "pill", title: f, textContent: pieces(f).join(" › ") });
    p.dataset.path = f;
    p.setAttribute("aria-pressed", String(same(f, selected)));
    p.addEventListener("click", () => { $("search").value = ""; renderFolders(); select(f, true); });
    return p;
  }));

  // Search matches every word anywhere in the path: "acme res" -> Acme-Corp\results
  const words = $("search").value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const match = (f) => words.every((w) => shortPath(f, root).toLowerCase().includes(w));

  const box = $("folders");
  box.replaceChildren();
  visible = [];
  const section = (title, items) => {
    if (!items.length) return;
    box.append(el("div", { className: "group", textContent: title }));
    for (const f of items) { box.append(folderRow(f)); visible.push(f); }
  };
  const extra = browsed.filter((b) => !inList(b) && match(b));
  section("Picked with Browse", extra);
  section(action === "logs" ? "Logs folders" : "All folders", list.filter(match));

  if (!visible.length) {
    box.append(el("div", {
      className: "empty",
      textContent: words.length ? "No folder matches. Try fewer words or Browse…"
        : action === "logs" ? `No "logs" folders under ${root}.` : "No folders found.",
    }));
  }
  if (words.length && visible.length && !visible.some((f) => same(f, selected))) selected = visible[0];
  select(selected, true);
}

function renderSummary() {
  const s = $("summary");
  $("save").disabled = busy || !selected;
  $("open").disabled = !selected;
  if (!selected) {
    s.replaceChildren("Choose a folder.");
    $("save").textContent = "Save";
    return;
  }
  const where = el("b", {}, pieces(selected).join(" › "));
  if (action === "logs") {
    const client = stemOf(fileName);
    s.replaceChildren("Unzip into ", where, " › Extracted as ", el("b", { textContent: `${client}_date_time` }), " files");
    $("save").textContent = "Extract";
  } else {
    const ext = isZip ? fileExt : newType || fileExt;
    const name = el("b", {}, stemOf(fileName), newType && !isZip ? el("span", { className: "to-type", textContent: ext }) : ext);
    s.replaceChildren("Save ", name, " to ", where);
    $("save").textContent = "Save";
  }
}

async function browseFolder() {
  try {
    showStatus("Pick a folder in the window that opened…");
    const { path } = await callHost({ cmd: "browse", initial: selected || root });
    showStatus("");
    if (!path) return;
    if (action === "logs" && baseName(path).toLowerCase() !== "logs") {
      showStatus(`Logs can only be extracted into a folder named "logs".\nPicked: ${path}`, "err");
      return;
    }
    browsed = [path, ...browsed.filter((b) => !same(b, path))];
    $("search").value = "";
    selected = path;
    renderFolders();
  } catch (e) {
    showStatus(e.message, "err");
  }
}

// ---------- save ----------

async function save() {
  if (!selected || busy) return;
  busy = true;
  renderSummary();
  showStatus(action === "logs" ? "Extracting…" : "Saving…");
  const msg = { cmd: "save", src, dest: selected, action };
  if (action === "move" && !isZip && newType) msg.ext = newType;
  try {
    const { out, files } = await callHost(msg);
    await addRecent(selected);
    if (isZip) await setSettings({ zipAction: action });
    if (isDat) await setSettings({ datType: newType });
    await flashBadge("✓", "#1565c0");
    showDone(out, files);
  } catch (e) {
    showStatus(e.message, "err");
  } finally {
    busy = false;
    renderSummary();
  }
}

function showDone(out, files) {
  showStatus("");
  $("main").hidden = true;
  $("foot").hidden = true;
  $("done").hidden = false;
  $("done-title").textContent = action === "logs"
    ? `Extracted ${files.length} file${files.length === 1 ? "" : "s"}`
    : "Saved";
  $("done-where").textContent = shortPath(out, root).split(/[\\/]/).join(" › ");
  $("done-where").title = out;
  $("done-files").replaceChildren(...files.map((f) => el("li", { textContent: f })));
  $("done-open").onclick = () => callHost({ cmd: "open", path: out }).catch((e) => showStatus(e.message, "err"));
  $("done-close").focus();
}

// ---------- wiring ----------

async function init() {
  renderFile();
  settings = await getSettings();
  if (isZip) renderZip();
  else renderTypes();
  try {
    ({ root, folders: allFolders, logs: logsFolders } = await callHost({ cmd: "list" }));
    renderFolders();
  } catch (e) {
    $("folders").replaceChildren(el("div", { className: "empty", textContent: "Folders unavailable." }));
    showStatus(e.message, "err");
  }
  $("search").focus();
}

$("search").addEventListener("input", renderFolders);
$("search").addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (!visible.length) return;
    const i = visible.findIndex((f) => same(f, selected));
    const next = e.key === "ArrowDown" ? Math.min(i + 1, visible.length - 1) : Math.max(i - 1, 0);
    select(visible[i < 0 ? 0 : next], true);
  } else if (e.key === "Enter") {
    e.preventDefault();
    save();
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeChooser();
});
$("browse").addEventListener("click", browseFolder);
$("save").addEventListener("click", save);
$("skip").addEventListener("click", closeChooser);
$("close").addEventListener("click", closeChooser);
$("done-close").addEventListener("click", closeChooser);
$("open").addEventListener("click", () => {
  if (selected) callHost({ cmd: "open", path: selected }).catch((e) => showStatus(e.message, "err"));
});

init();
