// Injected into the active tab: shows the "Save download" chooser as a dialog over the page.
// The chooser itself is an extension page in an iframe, so the page cannot read or change it.
(() => {
  if (window.__logSaver) return;

  const READY_TIMEOUT_MS = 4000; // page blocked the frame (e.g. strict CSP): fall back to a tab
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
        :host { all: initial; position: fixed; inset: 0; z-index: 2147483647; }
        .backdrop { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center;
          background: rgba(10, 20, 40, 0.45); backdrop-filter: blur(2px); animation: fade .15s ease-out; }
        iframe { width: min(600px, 96vw); height: min(720px, 94vh); border: 0; border-radius: 14px;
          box-shadow: 0 24px 60px rgba(0, 0, 0, 0.35); background: transparent; animation: rise .18s ease-out; }
        @keyframes fade { from { opacity: 0 } }
        @keyframes rise { from { transform: translateY(12px); opacity: 0 } }
      </style>
      <div class="backdrop"><iframe title="Save download"></iframe></div>`;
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
    iframe.focus();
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
