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
  const settings = await getSettings();
  $("enabled").checked = settings.enabled;
  $("exts").value = settings.exts;
  $("skip-chosen").checked = settings.skipChosen;
  $("enabled").addEventListener("change", (e) => setSettings({ enabled: e.target.checked }));
  $("skip-chosen").addEventListener("change", (e) => setSettings({ skipChosen: e.target.checked }));
  $("exts").addEventListener("change", (e) => setSettings({ exts: e.target.value.trim() || "*" }));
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
