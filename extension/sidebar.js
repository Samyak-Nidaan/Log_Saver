// Injected into the active tab: shows the "Save download" chooser as a sidebar docked
// to the right edge of the page. The page stays usable; nothing covers it but the panel.
// The chooser is an extension page in an iframe, so the page cannot read or change it.
(() => {
  if (window.__logSaver) return;

  const WIDTH = 400;
  const READY_TIMEOUT_MS = 4000; // page blocked the frame (e.g. strict CSP): use a small window
  const queue = [];
  let current = null;

  function open(url) {
    if (current) {
      queue.push(url);
      return;
    }
    const host = document.createElement("div");
    const shadow = host.attachShadow({ mode: "closed" });
    shadow.innerHTML = `
      <style>
        :host { all: initial; }
        .panel {
          position: fixed; top: 0; right: 0; z-index: 2147483647;
          width: min(${WIDTH}px, 100vw); height: 100vh;
          box-shadow: -8px 0 28px rgba(0, 0, 0, 0.22); border-left: 1px solid rgba(127, 127, 127, 0.25);
          transform: translateX(100%); transition: transform .2s ease-out;
        }
        .panel.in { transform: none; }
        iframe { width: 100%; height: 100%; border: 0; display: block; background: transparent; }
      </style>
      <div class="panel"><iframe title="Save download"></iframe></div>`;
    const panel = shadow.querySelector(".panel");
    const iframe = shadow.querySelector("iframe");
    current = { host, iframe, ready: false, url };
    current.timer = setTimeout(() => {
      if (current && !current.ready) {
        const failed = current.url;
        close();
        chrome.runtime.sendMessage({ type: "log-saver-fallback", url: failed });
      }
    }, READY_TIMEOUT_MS);
    iframe.src = url;
    document.documentElement.append(host);
    requestAnimationFrame(() => requestAnimationFrame(() => panel.classList.add("in")));
  }

  function close() {
    if (!current) return;
    clearTimeout(current.timer);
    current.host.remove();
    current = null;
    if (queue.length) open(queue.shift());
  }

  window.addEventListener("message", (e) => {
    if (!current || e.source !== current.iframe.contentWindow) return;
    const msg = e.data && e.data.logSaver;
    if (msg === "ready") {
      current.ready = true;
      clearTimeout(current.timer);
    } else if (msg === "close") {
      close();
    }
  });

  window.__logSaver = { open };
})();
