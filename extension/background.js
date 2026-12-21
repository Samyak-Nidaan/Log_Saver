// Log Saver without a helper program.
//
// The browser's download folder is set to the project folder (see setup.html). When a
// download starts, the browser asks extensions what to name it: Log Saver holds that
// answer, shows the "Save download" panel, and then answers with the folder you picked,
// e.g. "Acme-Corp/results/report.json". The browser writes the file straight there.
// Downloads you don't file go to "_Unfiled".
//
// Zips extracted as logs are parked in <logs>/Extracted/_tmp_<id>/ and unpacked by the
// offscreen page (offscreen.js) once they finish. If a download was already released
// (panel closed, browser restarted), a later choice moves the file instead.
import {
  addRecent, baseName, extOf, flashBadge, getSettings, matchesExt, normExt, setSettings, stemOf,
} from "./common.js";

const UNFILED = "_Unfiled";
const WINDOW_SIZE = { width: 440, height: 740 };
const HOLD_MS = 25000; // release held downloads to _Unfiled when no panel has pinged for this long
const isEdge = /\bEdg\//.test(navigator.userAgent);

const holds = new Map(); // download id -> suggest() callback
let releaseTimer;

// ---------- setup state ----------

const samePath = (a, b) => norm(a) === norm(b);
const norm = (p) => (p || "").replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
const parentOf = (p) => p.replace(/[\\/][^\\/]*$/, "");

async function downloadDir() {
  return (await chrome.storage.local.get("downloadDir")).downloadDir || "";
}

// Absolute path -> parts relative to the project folder, or null if outside it.
async function relParts(abs) {
  const dir = await downloadDir();
  if (!dir) return null;
  if (samePath(abs, dir)) return [];
  if (!norm(abs).startsWith(norm(dir) + "\\")) return null;
  return abs.replace(/\//g, "\\").slice(dir.replace(/[\\/]+$/, "").length + 1).split("\\").filter(Boolean);
}

// Orange "!" on the toolbar icon while setup is incomplete, or while the browser's
// download folder isn't the project folder (then Log Saver stays out of the way).
async function showSetupBadge(elsewhere) {
  if (elsewhere === undefined) ({ elsewhere = false } = await chrome.storage.session.get("elsewhere"));
  else await chrome.storage.session.set({ elsewhere });
  const configured = !!(await downloadDir());
  const title = !configured ? "Log Saver: finish setup"
    : elsewhere ? "Log Saver: downloads aren't going to the project folder (open Setup)" : "Log Saver";
  await chrome.action.setBadgeBackgroundColor({ color: "#f57c00" });
  await chrome.action.setBadgeText({ text: !configured || elsewhere ? "!" : "" });
  await chrome.action.setTitle({ title });
}

// Open the setup page on first install, and after an update or reload while setup
// isn't finished (e.g. switching from the helper version).
chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  await showSetupBadge();
  if (reason === "install" || !(await downloadDir())) chrome.runtime.openOptionsPage();
});
chrome.runtime.onStartup.addListener(showSetupBadge);

// ---------- holding downloads ----------

chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  if (item.byExtensionId === chrome.runtime.id) return; // the setup page's check file
  decide(item, suggest).catch((e) => {
    console.warn("Log Saver:", e);
    suggest();
  });
  return true; // answer later
});

// Alt+Shift+F (changeable at chrome://extensions/shortcuts) opens the formatter in the
// browser's side panel. open() must run straight from the key press, so nothing is awaited first.
chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== "open-formatter") return;
  const inTab = () => chrome.tabs.create({ url: chrome.runtime.getURL("formatter.html") });
  if (!chrome.sidePanel?.open || !tab?.windowId) return inTab();
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(inTab);
});

async function decide(item, suggest) {
  const settings = await getSettings();
  const dir = await downloadDir();
  const name = baseName(item.filename);
  const proposed = /[\\/]/.test(item.filename) ? parentOf(item.filename) : dir;

  // Not set up, or the browser's download folder isn't the project folder any more:
  // behave like a normal browser.
  if (dir) await showSetupBadge(!samePath(proposed, dir));
  if (!settings.enabled || !dir || !samePath(proposed, dir)) return suggest();
  if (!matchesExt(name, settings.exts)) return release(suggest, name);

  holds.set(item.id, { suggest, name });
  armRelease();
  const params = new URLSearchParams({ id: String(item.id), src: `${dir}\\${name}` });
  if (settings.display === "window") await openWindow(params);
  else await openSidebar(params);
}

function release(suggest, name) {
  suggest({ filename: `${UNFILED}/${name}`, conflictAction: "uniquify" });
}

function releaseHold(id) {
  const h = holds.get(id);
  if (!h) return;
  holds.delete(id);
  release(h.suggest, h.name);
}

// An open panel pings every 10 s. If none does (panel closed with the page, browser
// busy), held downloads are released to _Unfiled so they never hang.
function armRelease() {
  clearTimeout(releaseTimer);
  releaseTimer = setTimeout(() => { for (const id of [...holds.keys()]) releaseHold(id); }, HOLD_MS);
}

// ---------- messages from the panel, popup and setup page ----------

const handlers = {
  "log-saver-ping": async () => { armRelease(); return {}; },
  "log-saver-unfiled": async ({ id }) => { releaseHold(id); return {}; },
  "log-saver-fallback": async ({ url }) => { await openWindow(new URL(url).searchParams); return {}; },
  "log-saver-setup": async () => { await chrome.runtime.openOptionsPage(); return {}; },
  "log-saver-folders": async () => {
    const dir = await downloadDir();
    if (!dir) return { error: "Log Saver isn't set up yet.", code: "not-set-up" };
    const res = await fs({ op: "list" });
    const abs = (p) => [dir, ...p].join("\\");
    return { root: dir, name: res.name, folders: res.folders.map(abs), logs: res.logs.map(abs) };
  },
  "log-saver-status": async () => {
    const [st, dir, { pending = {} }] = await Promise.all([
      fs({ op: "status" }).catch((e) => ({ error: e.message })),
      downloadDir(),
      chrome.storage.local.get("pending"),
    ]);
    return { ...st, downloadDir: dir, pending: Object.keys(pending).length, isEdge };
  },
  "log-saver-configured": async ({ dir }) => {
    await chrome.storage.local.set({ downloadDir: dir });
    await showSetupBadge(false);
    return {};
  },
  "log-saver-retry": async () => ({ retried: await retryPending() }),
  "log-saver-save": async ({ id, request }) => save(id, request),
  "log-saver-show": async ({ id, extracted }) => {
    if (extracted) chrome.downloads.showDefaultFolder();
    else chrome.downloads.show(id);
    return {};
  },
};

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  const h = msg?.target ? null : handlers[msg?.type];
  if (!h) return;
  h(msg).then(reply, (e) => reply({ error: e.message, code: e.code }));
  return true;
});

// ---------- saving ----------

// request: { dest (absolute folder), action: "move" | "logs", ext? }
async function save(id, request) {
  const [item] = await chrome.downloads.search({ id });
  if (!item) throw new Error("This download is no longer in the browser's list.");
  if (item.state === "interrupted") throw new Error("The download was cancelled or failed, so there is nothing to save.");
  const dest = await relParts(request.dest);
  if (!dest) throw new Error("Pick a folder inside the project folder.");

  const name = holds.get(id)?.name || baseName(item.filename);
  const ext = request.action === "move" && extOf(name) !== ".zip" && request.ext ? normExt(request.ext) : "";
  const newName = ext ? `${stemOf(name)}${ext}` : name.replace(/\s\(\d+\)(?=\.[^.]*$|$)/, "");
  const job = { request, dest, newName, name };

  if (holds.has(id)) {
    // Still deciding: tell the browser where to write it.
    const { suggest } = holds.get(id);
    holds.delete(id);
    const target = request.action === "logs" ? [...dest, "Extracted", `_tmp_${id}`, name] : [...dest, newName];
    suggest({ filename: target.join("/"), conflictAction: "uniquify" });
    job.kind = request.action === "logs" ? "extract" : "written";
  } else {
    job.kind = request.action === "logs" ? "extract" : "move"; // already released: move it
  }

  const { jobs = {} } = await chrome.storage.session.get("jobs");
  jobs[id] = job;
  await chrome.storage.session.set({ jobs });
  // It may have finished already, or while the job was being stored.
  const [now] = await chrome.downloads.search({ id });
  if (now?.state === "complete") {
    const mine = await takeJob(id);
    if (mine) return { done: await runJob(id, mine, now) };
  }
  return { queued: true };
}

// Each job runs once, whichever of "saved" and "download finished" comes second.
const taking = new Set();
async function takeJob(id) {
  if (taking.has(id)) return null;
  taking.add(id);
  try {
    const { jobs = {} } = await chrome.storage.session.get("jobs");
    const job = jobs[id];
    if (job) {
      delete jobs[id];
      await chrome.storage.session.set({ jobs });
    }
    return job || null;
  } finally {
    taking.delete(id);
  }
}

chrome.downloads.onChanged.addListener(async (delta) => {
  const state = delta.state?.current;
  if (state !== "complete" && state !== "interrupted") return;
  const job = await takeJob(delta.id);
  if (!job) return;
  if (state === "interrupted") {
    return tell(delta.id, { error: "The download was cancelled or failed, so there is nothing to save." });
  }
  const [item] = await chrome.downloads.search({ id: delta.id });
  try {
    tell(delta.id, { done: await runJob(delta.id, job, item) });
  } catch (e) {
    await flashBadge("!", "#d93025");
    tell(delta.id, { error: e.message, code: e.code });
  }
});

// The download is complete: finish the job. Returns { out, files, extracted? }.
async function runJob(id, job, item) {
  const dir = await downloadDir();
  const at = await relParts(item.filename);
  if (!at) throw new Error(`The file was saved outside the project folder: ${item.filename}`);
  let result;
  try {
    if (job.kind === "written") {
      result = { out: parentOf(item.filename), files: [baseName(item.filename)] };
    } else if (job.kind === "move") {
      const { name } = await fs({ op: "move", from: at, to: job.dest, name: job.newName });
      result = { out: [dir, ...job.dest].join("\\"), files: [name] };
    } else {
      try {
        const { out, files } = await fs({ op: "extract", zip: at, logs: job.dest });
        result = { out: [dir, ...out].join("\\"), files, extracted: true };
      } catch (e) {
        // Couldn't unzip (bad or unsupported zip): put it where you'll see it.
        if (e.code || !at.some((p) => p.startsWith("_tmp_"))) throw e;
        const { name } = await fs({ op: "move", from: at, to: [UNFILED] }).catch(() => ({}));
        if (name) e.message += ` It was moved to ${UNFILED}\\${name}.`;
        throw e;
      }
    }
  } catch (e) {
    if (e.code === "need-access") await keepPending(id, job);
    throw e;
  }
  await remember(job);
  return result;
}

async function remember(job) {
  await addRecent(job.request.dest);
  if (extOf(job.name) === ".zip") await setSettings({ zipAction: job.request.action });
  else if (extOf(job.name) === ".dat") await setSettings({ datType: normExt(job.request.ext || "") });
  await flashBadge("✓", "#1565c0");
}

// Lost folder access (browser restarted): keep the job until access is granted again.
async function keepPending(id, job) {
  const { pending = {} } = await chrome.storage.local.get("pending");
  pending[id] = job;
  await chrome.storage.local.set({ pending });
}

async function retryPending() {
  const { pending = {} } = await chrome.storage.local.get("pending");
  let done = 0;
  for (const [id, job] of Object.entries(pending)) {
    const [item] = await chrome.downloads.search({ id: Number(id) });
    try {
      if (item?.state === "complete") {
        await runJob(Number(id), job, item);
        done++;
      }
      delete pending[id];
    } catch (e) {
      if (e.code !== "need-access") delete pending[id];
    }
  }
  await chrome.storage.local.set({ pending });
  return done;
}

// Let an open panel show the result. Nobody listening is fine.
function tell(id, result) {
  chrome.runtime.sendMessage({ type: "log-saver-result", id, ...result }).catch(() => {});
}

// ---------- the offscreen file worker ----------

let creating;
async function fs(msg) {
  const has = (await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length > 0;
  if (!has) {
    creating ??= chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["BLOBS"],
      justification: "Unzip downloads and move files inside the project folder the user chose.",
    }).finally(() => { creating = null; });
    await creating;
  }
  const res = await chrome.runtime.sendMessage({ target: "offscreen", ...msg });
  if (!res) throw new Error("The file worker didn't answer.");
  if (res.error) throw Object.assign(new Error(res.error), { code: res.code });
  return res;
}

// ---------- showing the panel ----------

function chooserUrl(params, mode) {
  const q = new URLSearchParams(params);
  q.set("mode", mode);
  return chrome.runtime.getURL(`chooser.html?${q}`);
}

async function openSidebar(params) {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (tab?.id && /^https?:|^file:/.test(tab.url || "")) {
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["sidebar.js"] });
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: (url) => window.__logSaver.open(url),
        args: [chooserUrl(params, "sidebar")],
      });
      return;
    } catch (e) {
      console.warn("Log Saver: no sidebar on this page, using a small window.", e);
    }
  }
  await openWindow(params);
}

// A small window at the top-right of the current browser window.
async function openWindow(params) {
  let pos = {};
  try {
    const win = await chrome.windows.getLastFocused();
    if (win?.left !== undefined && win.width) {
      pos = {
        left: Math.max(0, win.left + win.width - WINDOW_SIZE.width - 16),
        top: Math.max(0, win.top + 80),
      };
    }
  } catch { /* no browser window: let the OS place it */ }
  await chrome.windows.create({
    url: chooserUrl(params, "window"),
    type: "popup",
    focused: true,
    ...WINDOW_SIZE,
    ...pos,
  });
}
