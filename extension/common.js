// Shared helpers for the background worker, popup and chooser pages.

export const HOST = "com.nidaan.log_saver";
export const TYPE_PRESETS = [".json", ".xml", ".txt", ".log", ".csv"];
const MAX_RECENT = 8;

const VERSION = 3;
export const DEFAULTS = {
  v: VERSION,
  enabled: true, // show the chooser for downloads
  exts: "*", // "*" = every download, or a comma-separated list like ".zip,.dat"
  skipChosen: true, // no chooser when the browser asked where to save, or the file is outside Downloads
  display: "sidebar", // "sidebar" (docked in the page) | "window" (small window)
  recent: [], // most recently used folders, newest first
  recentExtract: [], // the same, for extracted zips only
  zipAction: "logs", // "logs" = extract the files, "move" = keep the zip as-is
  datType: ".json", // last type chosen for .dat files ("" = keep .dat)
};

export async function getSettings() {
  const stored = await chrome.storage.local.get(null);
  if (stored.v !== VERSION) {
    // Older versions kept per-kind targets; carry them over as recent folders.
    const recent = Object.values(stored.targets || {}).filter((t) => typeof t === "string" && t);
    const s = { ...DEFAULTS, enabled: stored.enabled ?? true, recent };
    await chrome.storage.local.clear();
    await chrome.storage.local.set(s);
    return s;
  }
  return { ...DEFAULTS, ...stored };
}

export async function setSettings(values) {
  await chrome.storage.local.set(values);
}

export async function addRecent(folder, extracted = false) {
  const { recent, recentExtract } = await getSettings();
  const add = (list) => [folder, ...list.filter((f) => f.toLowerCase() !== folder.toLowerCase())].slice(0, MAX_RECENT);
  await setSettings({ recent: add(recent), ...(extracted && { recentExtract: add(recentExtract) }) });
}

// Send one message to the native helper; resolves with its reply or rejects with a readable error.
export function callHost(msg) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendNativeMessage(HOST, msg, (reply) => {
      const err = chrome.runtime.lastError;
      if (err) {
        const text = /not found|forbidden/i.test(err.message)
          ? `${err.message} - run log_saver\\install.ps1, then restart the browser.`
          : err.message;
        reject(new Error(text));
      } else if (!reply || !reply.ok) {
        reject(new Error(reply?.error || "No reply from the native helper."));
      } else {
        resolve(reply);
      }
    });
  });
}

export function normExt(e) {
  e = (e || "").trim().toLowerCase();
  return !e || e.startsWith(".") ? e : "." + e;
}

export const baseName = (p) => p.split(/[\\/]/).pop();

export function extOf(path) {
  const name = baseName(path);
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i).toLowerCase() : "";
}

export function stemOf(path) {
  const name = baseName(path).replace(/\s\(\d+\)(?=\.[^.]*$|$)/, ""); // drop browser " (1)"
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(0, i) : name;
}

export function matchesExt(path, exts) {
  const list = (exts || "*").split(",").map(normExt).filter(Boolean);
  if (!list.length || list.includes(".*") || list.includes("*")) return true;
  const p = path.toLowerCase();
  return list.some((e) => p.endsWith(e));
}

// Show a folder relative to the project root when possible ("Acme-Corp\logs").
export function shortPath(p, root) {
  if (root && p.toLowerCase().startsWith(root.toLowerCase() + "\\")) {
    return p.slice(root.length + 1);
  }
  return p;
}

// Pick a folder for a file: a recent folder of the client named in the file name,
// else that client's logs folder / top folder, else the most recent folder.
export function guessFolder(fileName, folders, root, recent = []) {
  const squash = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const name = squash(fileName);
  const topOf = (f) => shortPath(f, root).split(/[\\/]/)[0];
  const clientOf = (f) => squash(topOf(f));
  const inList = (f) => folders.some((x) => x.toLowerCase() === f.toLowerCase());

  // "Acme-Corp" matches "acmecorp..." (full name) or "acme_..." (first word).
  const score = (top) => {
    const full = squash(top);
    if (full.length >= 3 && name.includes(full)) return 100 + full.length;
    const first = squash(top.split(/[^A-Za-z0-9]+/)[0] || "");
    return first.length >= 3 && name.includes(first) ? first.length : 0;
  };
  let client = "";
  let best = 0;
  for (const f of folders) {
    const s = score(topOf(f));
    if (s > best) [best, client] = [s, clientOf(f)];
  }
  if (client) {
    const ofClient = folders.filter((f) => clientOf(f) === client);
    const rec = recent.find((r) => inList(r) && clientOf(r) === client);
    if (rec) return rec;
    return ofClient.sort((a, b) => a.length - b.length)[0];
  }
  return recent.find(inList) || "";
}

export async function flashBadge(text, color) {
  await chrome.action.setBadgeBackgroundColor({ color });
  await chrome.action.setBadgeText({ text });
  setTimeout(() => chrome.action.setBadgeText({ text: "" }), 5000);
}

export function showStatus(el, text, kind = "") {
  el.textContent = text;
  el.className = `status ${kind}`;
}
