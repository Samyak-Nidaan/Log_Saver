// Shows the "Save download" chooser as soon as a download starts, as a sidebar docked to
// the right of the current page or as a small window beside the browser.
// Pages that can't host the sidebar (chrome:// / edge:// pages, the web store, the PDF
// viewer, pages that block frames) get the small window.
//
// Browsers only let extensions write to the Downloads folder, so the file still arrives
// there. The folder picked in the chooser is kept here as a job, and the file is moved
// the moment the download finishes, even if the chooser was closed in the meantime.
import {
  addRecent, callHost, extOf, flashBadge, getSettings, matchesExt, normExt, setSettings,
} from "./common.js";

const BROWSER = /\bEdg\//.test(navigator.userAgent) ? "edge" : "chrome";
const WINDOW_SIZE = { width: 440, height: 740 };

// Downloads already handled (chooser shown or skipped), so start and finish events
// don't both open it. In memory plus session storage, which survives worker restarts.
const seen = new Set();
const running = new Set();

async function firstTime(id) {
  if (seen.has(id)) return false;
  seen.add(id);
  const { seen: stored = [] } = await chrome.storage.session.get("seen");
  if (stored.includes(id)) return false;
  await chrome.storage.session.set({ seen: [...stored, id].slice(-200) });
  return true;
}

// The target name is known as soon as the download starts (after the browser's own
// Save As, if it shows one): that's when the chooser opens.
chrome.downloads.onCreated.addListener((item) => {
  if (item.filename && item.state === "in_progress") consider(item.id);
});

// Alt+Shift+F (changeable at chrome://extensions/shortcuts) opens the formatter in the
// browser's side panel. open() must run straight from the key press, so nothing is awaited first.
chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== "open-formatter") return;
  const inTab = () => chrome.tabs.create({ url: chrome.runtime.getURL("formatter.html") });
  if (!chrome.sidePanel?.open || !tab?.windowId) return inTab();
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(inTab);
});

chrome.downloads.onChanged.addListener(async (delta) => {
  if (delta.filename?.current) await consider(delta.id);
  if (delta.state?.current === "complete") {
    await runJob(delta.id);
    await consider(delta.id); // missed the start (worker asleep, instant download)
  }
  if (delta.state?.current === "interrupted") await dropJob(delta.id);
});

async function consider(id) {
  const [item] = await chrome.downloads.search({ id });
  if (!item?.filename || item.state === "interrupted") return;
  if (item.state === "complete" && item.exists === false) return;

  const settings = await getSettings();
  if (!settings.enabled || !matchesExt(item.filename, settings.exts)) return;
  if (!(await firstTime(id))) return;
  if (settings.skipChosen && (await locationAlreadyChosen(item.filename))) return;

  const params = new URLSearchParams({ id: String(item.id), src: item.filename });
  if (settings.display === "window") await openWindow(params);
  else await openSidebar(params);
}

// ---------- save jobs ----------

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  // The sidebar could not load in the page: use the small window instead.
  if (msg?.type === "log-saver-fallback" && msg.url) {
    openWindow(new URL(msg.url).searchParams);
    return;
  }
  if (msg?.type === "log-saver-cancel") {
    takeJob(msg.id).then(() => reply({ ok: true }));
    return true;
  }
  if (msg?.type === "log-saver-save") {
    queueSave(msg.id, msg.request).then(reply, (e) => reply({ error: e.message }));
    return true; // reply comes later
  }
});

// Save now if the download is done, otherwise keep the job for when it finishes.
async function queueSave(id, request) {
  const [item] = await chrome.downloads.search({ id });
  if (!item) throw new Error("This download is no longer in the browser's list.");
  if (item.state === "interrupted") throw new Error("The download was cancelled or failed, so there is nothing to save.");
  if (item.state === "complete") return { done: await save(request) };

  const { jobs = {} } = await chrome.storage.session.get("jobs");
  jobs[id] = request;
  await chrome.storage.session.set({ jobs });
  // It may have finished while the job was being stored.
  const [now] = await chrome.downloads.search({ id });
  if (now?.state === "complete") runJob(id);
  return { queued: true };
}

async function takeJob(id) {
  const { jobs = {} } = await chrome.storage.session.get("jobs");
  const job = jobs[id];
  if (job) {
    delete jobs[id];
    await chrome.storage.session.set({ jobs });
  }
  return job;
}

async function runJob(id) {
  if (running.has(id)) return;
  running.add(id);
  try {
    const job = await takeJob(id);
    if (!job) return;
    let result;
    try {
      result = { done: await save(job) };
    } catch (e) {
      result = { error: e.message };
      await flashBadge("!", "#d93025");
    }
    tell(id, result);
  } finally {
    running.delete(id);
  }
}

async function dropJob(id) {
  if (await takeJob(id)) {
    tell(id, { error: "The download was cancelled or failed, so there is nothing to save." });
  }
}

async function save(request) {
  const res = await callHost(request);
  await addRecent(request.dest, request.action === "logs");
  if (extOf(request.src) === ".zip") await setSettings({ zipAction: request.action });
  else if (extOf(request.src) === ".dat") await setSettings({ datType: normExt(request.ext || "") });
  await flashBadge("✓", "#1565c0");
  return res;
}

// Let an open chooser show the result. Nobody listening is fine.
function tell(id, result) {
  chrome.runtime.sendMessage({ type: "log-saver-result", id, ...result }).catch(() => {});
}

// ---------- when to stay away ----------

// True when the user already decided where this file goes:
//  - the browser is set to "Ask where to save each file" (it showed its own Save As), or
//  - the file is going outside the default download folder(s) (e.g. "Save link as...").
// If the helper can't answer, the chooser is shown as usual.
async function locationAlreadyChosen(path) {
  const norm = (p) => p.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
  const file = norm(path);
  try {
    const { downloads, asks } = await callHost({ cmd: "dirs" });
    if (asks?.[BROWSER]) return true;
    return !downloads.some((d) => file.startsWith(norm(d) + "\\"));
  } catch (e) {
    console.warn("Log Saver: could not read the browser's download settings.", e);
    return false;
  }
}

// ---------- showing the chooser ----------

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
