import { getSettings, send, setSettings, shortPath } from "./common.js";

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
  box.replaceChildren(...recent.map((f) => Object.assign(document.createElement("div"), {
    className: "recent-item",
    textContent: shortPath(f, root).split(/[\\/]/).join(" › "),
    title: f,
  })));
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
  $("enabled").addEventListener("change", (e) => setSettings({ enabled: e.target.checked }));
  $("exts").addEventListener("change", (e) => setSettings({ exts: e.target.value.trim() || "*" }));
  for (const r of document.querySelectorAll('input[name="display"]')) {
    r.checked = r.value === settings.display;
    r.addEventListener("change", () => setSettings({ display: r.value }));
  }
  $("clear").addEventListener("click", async () => {
    await setSettings({ recent: [] });
    renderRecent([]);
  });
  $("setup").addEventListener("click", () => chrome.runtime.openOptionsPage());

  try {
    const st = await send("log-saver-status");
    root = st.downloadDir || "";
    if (st.error) setConn(false, st.error);
    else if (!st.setUp) setConn(false, "Not set up yet: choose your project folder.");
    else if (st.access !== "granted") setConn(false, `Needs access to "${st.name}" again: open Setup.`);
    else if (!st.downloadDir) setConn(false, `Downloads don't go to "${st.name}" yet: open Setup.`);
    else setConn(true, `Filing into ${st.name}`);
    $("conn").title = st.downloadDir || "";
    $("setup").classList.toggle("primary", $("conn").classList.contains("err"));
    if (st.pending) {
      $("pending").textContent = `${st.pending} download${st.pending === 1 ? " is" : "s are"} waiting to be filed until access is allowed.`;
      $("pending").hidden = false;
    }
  } catch (e) {
    setConn(false, e.message);
  }
  renderRecent(settings.recent);
}

init();
