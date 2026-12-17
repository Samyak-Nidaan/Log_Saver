// Shows the "Save download" chooser when a download finishes, as a sidebar docked to
// the right of the current page or as a small window beside the browser.
// Pages that can't host the sidebar (chrome:// / edge:// pages, the web store, the PDF
// viewer, pages that block frames) get the small window.
import { callHost, getSettings, matchesExt } from "./common.js";

const BROWSER = /\bEdg\//.test(navigator.userAgent) ? "edge" : "chrome";
const WINDOW_SIZE = { width: 440, height: 740 };

chrome.downloads.onChanged.addListener(async (delta) => {
  if (delta.state?.current !== "complete") return;

  const settings = await getSettings();
  if (!settings.enabled) return;

  const [item] = await chrome.downloads.search({ id: delta.id });
  if (!item?.filename || item.exists === false || !matchesExt(item.filename, settings.exts)) return;
  if (settings.skipChosen && (await locationAlreadyChosen(item.filename))) return;

  const params = new URLSearchParams({ id: String(item.id), src: item.filename });
  if (settings.display === "window") await openWindow(params);
  else await openSidebar(params);
});

// The sidebar could not load in the page: use the small window instead.
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "log-saver-fallback" && msg.url) openWindow(new URL(msg.url).searchParams);
});

// True when the user already decided where this file goes:
//  - the browser is set to "Ask where to save each file" (it showed its own Save As), or
//  - the file landed outside the default download folder(s) (e.g. "Save link as...").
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
