// Hidden page that does the file work for the background script: listing folders,
// moving files and extracting zips in the project folder. Pages can use the saved
// folder handle; the service worker can't rely on that.
import { AccessError, extractLogs, listFolders, loadRoot, moveFile, root } from "./fsops.js";

const ops = {
  async status() {
    const r = await loadRoot();
    if (!r) return { setUp: false };
    return { setUp: true, name: r.name, access: await r.queryPermission({ mode: "readwrite" }) };
  },
  async list() {
    const r = await root();
    return { name: r.name, ...(await listFolders(r)) };
  },
  async move({ from, to, name }) {
    const r = await root();
    return { name: await moveFile(r, from, to, name) };
  },
  async extract({ zip, logs }) {
    return extractLogs(await root(), zip, logs);
  },
};

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.target !== "offscreen" || !ops[msg.op]) return; // not for this page
  ops[msg.op](msg).then(
    (res) => reply({ ok: true, ...res }),
    (e) => reply({ error: e.message, code: e instanceof AccessError ? e.code : undefined }),
  );
  return true;
});
