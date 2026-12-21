import { callHost, getSettings, setSettings, shortPath } from "./common.js";

const $ = (id) => document.getElementById(id);
let root = "";

function setConn(ok, text) {
  $("conn").className = `conn ${ok ? "" : "err"}`;
  $("conn").querySelector(".dot").className = `dot ${ok ? "ok" : "err"}`;
  $("conn-text").textContent = text;
}

function renderRecent(recent) {
  const box = $("recent");
  if (!recent.length) {
    box.replaceChildren(Object.assign(document.createElement("div"), { className: "hint", textContent: "None yet." }));
    return;
  }
  box.replaceChildren(...recent.map((f) => {
    const b = Object.assign(document.createElement("button"), {
      textContent: shortPath(f, root).split(/[\\/]/).join(" › "),
      title: `Open ${f}`,
    });
    b.addEventListener("click", () => callHost({ cmd: "open", path: f }).catch((e) => setConn(false, e.message)));
    return b;
  }));
}

async function init() {
  // Side panel: open() must run straight from the click, so the window id is looked up first.
  let windowId;
  chrome.windows.getCurrent().then((w) => (windowId = w.id));
  $("formatter").addEventListener("click", () => {
    const inTab = () => chrome.tabs.create({ url: chrome.runtime.getURL("formatter.html") });
    const opened = chrome.sidePanel?.open && windowId ? chrome.sidePanel.open({ windowId }).catch(inTab) : inTab();
    Promise.resolve(opened).finally(() => window.close());
  });
  const settings = await getSettings();
  $("enabled").checked = settings.enabled;
  $("exts").value = settings.exts;
  $("skip-chosen").checked = settings.skipChosen;
  $("enabled").addEventListener("change", (e) => setSettings({ enabled: e.target.checked }));
  $("skip-chosen").addEventListener("change", (e) => setSettings({ skipChosen: e.target.checked }));
  $("exts").addEventListener("change", (e) => setSettings({ exts: e.target.value.trim() || "*" }));
  for (const r of document.querySelectorAll('input[name="display"]')) {
    r.checked = r.value === settings.display;
    r.addEventListener("change", () => setSettings({ display: r.value }));
  }

  // Tell the user when the browser's own "ask where to save" setting keeps the panel away.
  const isEdge = /\bEdg\//.test(navigator.userAgent);
  const showAsks = async () => {
    const note = $("browser-asks");
    note.hidden = true;
    if (!$("skip-chosen").checked) return;
    try {
      const { asks } = await callHost({ cmd: "dirs" });
      if (!asks?.[isEdge ? "edge" : "chrome"]) return;
      const page = isEdge ? "edge://settings/downloads" : "chrome://settings/downloads";
      note.textContent = `This browser asks where to save each file, so Log Saver stays hidden. ` +
        `To use Log Saver instead, turn off "Ask where to save each file" in ${page}.`;
      note.hidden = false;
    } catch { /* helper status is shown below */ }
  };
  $("skip-chosen").addEventListener("change", showAsks);
  showAsks();
  $("clear").addEventListener("click", async () => {
    await setSettings({ recent: [] });
    renderRecent([]);
  });

  try {
    const r = await callHost({ cmd: "list" });
    root = r.root;
    setConn(true, `Helper connected · ${r.folders.length} folders, ${r.logs.length} logs folders`);
    $("conn").title = root;
  } catch (e) {
    setConn(false, e.message);
  }
  renderRecent(settings.recent);
}

init();
