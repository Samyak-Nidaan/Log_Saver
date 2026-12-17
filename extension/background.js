// Shows the "Save download" chooser when a download finishes: as a dialog over the
// current page, or as a new tab in the same window when the page can't host it
// (chrome:// / edge:// pages, the web store, PDF viewer, pages that block frames).
import { callHost, getSettings, matchesExt } from "./common.js";

chrome.downloads.onChanged.addListener(async (delta) => {
  if (delta.state?.current !== "complete") return;

  const settings = await getSettings();
  if (!settings.enabled) return;

  const [item] = await chrome.downloads.search({ id: delta.id });
  if (!item?.filename || item.exists === false || !matchesExt(item.filename, settings.exts)) return;
  if (settings.skipChosen && (await savedOutsideDefault(item.filename))) return;

  await openChooser(new URLSearchParams({ id: String(item.id), src: item.filename }));
});

// True when the file landed outside the default download folder(s), i.e. the user
// already picked where it goes ("Save as...", "Ask where to save each file").
// If the helper can't answer, the dialog is shown as usual.
async function savedOutsideDefault(path) {
  const norm = (p) => p.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
  const file = norm(path);
  try {
    const { downloads } = await callHost({ cmd: "dirs" });
    return !downloads.some((d) => file.startsWith(norm(d) + "\\"));
  } catch (e) {
    console.warn("Log Saver: could not read the default download folder.", e);
    return false;
  }
}

// The overlay could not load the chooser in the page: use a tab instead.
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type === "log-saver-fallback" && msg.url) {
    openTab(new URL(msg.url).searchParams, sender.tab);
  }
});

function chooserUrl(params, mode) {
  const q = new URLSearchParams(params);
  q.set("mode", mode);
  return chrome.runtime.getURL(`chooser.html?${q}`);
}

async function openChooser(params) {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (tab?.id && /^https?:|^file:/.test(tab.url || "")) {
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["overlay.js"] });
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: (url) => window.__logSaver.open(url),
        args: [chooserUrl(params, "embed")],
      });
      return;
    } catch (e) {
      console.warn("Log Saver: cannot show over this page, opening a tab.", e);
    }
  }
  await openTab(params, tab);
}

async function openTab(params, nearTab) {
  await chrome.tabs.create({
    url: chooserUrl(params, "tab"),
    active: true,
    ...(nearTab ? { windowId: nearTab.windowId, index: nearTab.index + 1 } : {}),
  });
}
