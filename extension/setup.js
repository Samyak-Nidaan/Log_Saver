// Setup: pick the project folder, grant access, and make it the browser's download folder.
import { send } from "./common.js";
import { listFolders, loadRoot, saveRoot } from "./fsops.js";

const $ = (id) => document.getElementById(id);
const isEdge = /\bEdg\//.test(navigator.userAgent);
const SETTINGS_URL = isEdge ? "edge://settings/downloads" : "chrome://settings/downloads";
const CHECK_FILE = "log-saver-check.txt";

function result(id, text, ok) {
  $(id).textContent = text;
  $(id).className = `result${$(id).classList.contains("block") ? " block" : ""} ${ok === undefined ? "" : ok ? "ok" : "err"}`;
}

function status(text, kind = "info") {
  $("status").textContent = text;
  $("status").className = `status ${text ? kind : ""}`;
}

async function refresh() {
  const root = await loadRoot();
  const access = root ? await root.queryPermission({ mode: "readwrite" }) : "";
  const { downloadDir } = await chrome.storage.local.get("downloadDir");

  $("settings-name").textContent = SETTINGS_URL;
  $("browser-name").textContent = isEdge ? "Edge" : "Chrome";
  for (const el of document.querySelectorAll(".folder-name")) el.textContent = root?.name || "your project folder";
  $("pick").textContent = root ? "Choose a different folder…" : "Choose folder…";
  $("pick").classList.toggle("primary", !root);
  $("step-folder").classList.toggle("is-done", !!root);

  if (!root) result("folder-result", "Not chosen yet.");
  else if (access === "granted") {
    const { folders, logs } = await listFolders(root);
    result("folder-result", `✓ ${root.name}: ${folders.length} folders, ${logs.length} logs folders`, true);
  } else result("folder-result", `✓ ${root.name}`, true);

  $("step-access").classList.toggle("is-off", !root);
  $("allow").disabled = !root || access === "granted";
  $("step-access").classList.toggle("is-done", access === "granted");
  result("access-result", !root ? "" : access === "granted" ? "✓ Allowed" : "Not allowed yet.", root ? access === "granted" : undefined);

  const ready = access === "granted";
  $("step-location").classList.toggle("is-off", !ready);
  $("check").disabled = !ready;
  $("step-location").classList.toggle("is-done", ready && !!downloadDir);
  if (ready && downloadDir && !$("check-result").textContent) {
    result("check-result", `✓ Downloads go to ${downloadDir}. Log Saver is ready.`, true);
  }
}

$("pick").addEventListener("click", async () => {
  try {
    const handle = await showDirectoryPicker({ id: "log-saver-project", mode: "readwrite" });
    await saveRoot(handle);
    await chrome.storage.local.remove("downloadDir"); // a new folder needs a new check
    await send("log-saver-configured", { dir: "" });
    result("check-result", "");
    status("");
  } catch (e) {
    if (e.name !== "AbortError") status(e.message, "err");
  }
  refresh();
});

$("allow").addEventListener("click", async () => {
  const root = await loadRoot();
  if (!root) return;
  try {
    if ((await root.requestPermission({ mode: "readwrite" })) === "granted") {
      const { retried } = await send("log-saver-retry");
      if (retried) status(`Finished ${retried} download${retried === 1 ? "" : "s"} that were waiting for access.`, "info");
    }
  } catch (e) {
    status(e.message, "err");
  }
  refresh();
});

// After opening the browser's settings, check again by itself when this tab is back in front.
let checkOnReturn = false;
$("open-settings").addEventListener("click", () => {
  checkOnReturn = true;
  chrome.tabs.create({ url: SETTINGS_URL });
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || !checkOnReturn || $("check").disabled) return;
  checkOnReturn = false;
  check();
});

$("check").addEventListener("click", () => check());

// Download a small file and see whether it lands in the project folder.
async function check() {
  const root = await loadRoot();
  if (!root) return;
  $("check").disabled = true;
  result("check-result", "Checking…");
  const nonce = crypto.randomUUID();
  let id;
  try {
    id = await chrome.downloads.download({
      url: `data:text/plain;charset=utf-8,${encodeURIComponent(`Log Saver location check ${nonce}`)}`,
      filename: CHECK_FILE,
      conflictAction: "overwrite",
      saveAs: false,
    });
    const item = await finished(id);
    const dir = item.filename.replace(/[\\/][^\\/]*$/, "");
    let here = false;
    try {
      const text = await (await (await root.getFileHandle(CHECK_FILE)).getFile()).text();
      here = text.includes(nonce);
    } catch { /* not in the project folder */ }
    if (here) {
      await send("log-saver-configured", { dir });
      result("check-result", `✓ Downloads go to ${dir}. Log Saver is ready.`, true);
    } else {
      await chrome.storage.local.remove("downloadDir");
      await send("log-saver-configured", { dir: "" });
      const browser = isEdge ? "Edge" : "Chrome";
      result("check-result",
        `✗ Step 1 is fine, but ${browser} still saves downloads to ${dir}. ` +
        `Click Open download settings, then next to Location click Change and pick ${root.name} ` +
        `(the same folder as in step 1). Come back here and it checks again.`, false);
    }
  } catch (e) {
    result("check-result", `✗ ${e.message}`, false);
  } finally {
    if (id) {
      await chrome.downloads.removeFile(id).catch(() => {});
      await chrome.downloads.erase({ id }).catch(() => {});
    }
    refresh();
  }
}

async function finished(id) {
  for (let t = 0; t < 100; t++) {
    const [item] = await chrome.downloads.search({ id });
    if (item?.state === "complete") return item;
    if (item?.state === "interrupted") throw new Error(`The test download failed (${item.error}).`);
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("The test download didn't finish. If the browser asked where to save it, turn off \"Ask me where to save each file\" and try again.");
}

refresh();
