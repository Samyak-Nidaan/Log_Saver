// File work inside the project folder, through the browser's File System Access API.
// The project folder handle is picked once on the setup page and kept in IndexedDB.
// Paths are arrays of folder names relative to the project folder.
// Used by setup.js and offscreen.js (pages, not the service worker).
import { readZip, entryBlob, ZipError } from "./zip.js";

// ===== CONFIG (same rules the old Python helper used) =====
export const LIST_DEPTH = 4; // how deep to list folders
export const LOGS_DEPTH = 8; // how deep to look for "logs" folders
export const LOGS_NAME = "logs"; // folders with this name can take "Extract as logs"
export const LOGS_OUT = "Extracted"; // extracted files go to <logs>/Extracted
export const LOGS_MAP = { ".dat": ".log" }; // type change applied when extracting
export const UNFILED = "_Unfiled"; // downloads you don't file land here
const SKIP_FILES = ["__MACOSX/", ".DS_Store", "Thumbs.db"];
const SKIP_DIRS = new Set(["node_modules", "__pycache__", "log_saver", "log_saver-main", LOGS_OUT.toLowerCase()]);
// =========================================================

// ---------- the saved project folder ----------

function db() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open("log-saver", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("handles");
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function idb(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction("handles", mode);
    const req = fn(tx.objectStore("handles"));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error);
  });
}

export const saveRoot = (handle) => idb("readwrite", (s) => s.put(handle, "root"));
export const loadRoot = () => idb("readonly", (s) => s.get("root"));

export class AccessError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code; // "not-set-up" | "need-access"
  }
}

// The project folder, with read/write access already granted, or an AccessError.
export async function root() {
  const r = await loadRoot();
  if (!r) throw new AccessError("Log Saver isn't set up yet: choose your project folder.", "not-set-up");
  if ((await r.queryPermission({ mode: "readwrite" })) !== "granted") {
    throw new AccessError(`Log Saver needs access to "${r.name}" again.`, "need-access");
  }
  return r;
}

// ---------- folders ----------

const skipDir = (name) => name.startsWith(".") || name.startsWith("_") || SKIP_DIRS.has(name.toLowerCase());
const byPath = (a, b) => a.join("\\").localeCompare(b.join("\\"), undefined, { sensitivity: "base", numeric: true });

// Every folder up to LIST_DEPTH, and every "logs" folder up to LOGS_DEPTH.
export async function listFolders(dir) {
  const folders = [];
  const logs = [];
  async function walk(d, parts) {
    for await (const [name, h] of d.entries()) {
      if (h.kind !== "directory" || skipDir(name)) continue;
      const p = [...parts, name];
      if (p.length <= LIST_DEPTH) folders.push(p);
      if (name.toLowerCase() === LOGS_NAME) logs.push(p);
      if (p.length < LOGS_DEPTH) await walk(h, p);
    }
  }
  await walk(dir, []);
  return { folders: folders.sort(byPath), logs: logs.sort(byPath) };
}

export async function dirAt(dir, parts, create = false) {
  for (const name of parts) {
    try {
      dir = await dir.getDirectoryHandle(name, { create });
    } catch (e) {
      if (e.name === "NotFoundError" || e.name === "TypeMismatchError") {
        throw new Error(`Folder not found: ${parts.join("\\")}`);
      }
      throw e;
    }
  }
  return dir;
}

async function has(dir, name) {
  try {
    await dir.getFileHandle(name);
    return true;
  } catch (e) {
    if (e.name === "NotFoundError") return false;
    if (e.name === "TypeMismatchError") return true; // a folder by that name
    throw e;
  }
}

// "name.ext", or "name (2).ext", "name (3).ext"... if taken. Never overwrites.
export async function freeName(dir, stem, ext) {
  let name = `${stem}${ext}`;
  for (let n = 2; await has(dir, name); n++) name = `${stem} (${n})${ext}`;
  return name;
}

async function writeBlob(dir, name, blob) {
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  try {
    await blob.stream().pipeTo(w); // closes w
  } catch (e) {
    await w.abort().catch(() => {});
    await dir.removeEntry(name).catch(() => {});
    throw e;
  }
}

// Drop a now-empty "_tmp_..." folder the download was parked in.
async function tidyTmp(r, parts) {
  const name = parts.at(-1);
  if (!name?.startsWith("_tmp_")) return;
  const parent = await dirAt(r, parts.slice(0, -1));
  const d = await parent.getDirectoryHandle(name);
  for await (const _ of d.keys()) return; // not empty
  await parent.removeEntry(name);
}

// ---------- moving and extracting ----------

const splitName = (name) => {
  const i = name.lastIndexOf(".");
  return i > 0 ? [name.slice(0, i), name.slice(i)] : [name, ""];
};
const BROWSER_DUP = /\s\(\d+\)$/; // " (1)" the browser adds to a repeated download

// Move a file within the project folder (copy, then delete the original).
// Returns the name it got in the destination.
export async function moveFile(r, fromParts, toParts, newName) {
  const fromDir = await dirAt(r, fromParts.slice(0, -1));
  const src = await (await fromDir.getFileHandle(fromParts.at(-1))).getFile();
  const toDir = await dirAt(r, toParts, true); // creates _Unfiled on first use
  const [stem, ext] = splitName(newName || src.name);
  const name = await freeName(toDir, stem.replace(BROWSER_DUP, ""), ext);
  await writeBlob(toDir, name, src);
  await fromDir.removeEntry(fromParts.at(-1));
  await tidyTmp(r, fromParts.slice(0, -1));
  return name;
}

// Unzip into <logs>/Extracted as <zip name>_yyyyMMdd_HHmmss[_n].ext (.dat -> .log),
// then delete the zip. Same naming as zip_watcher.py and the old helper.
export async function extractLogs(r, zipParts, logsParts, now = new Date()) {
  if (logsParts.at(-1)?.toLowerCase() !== LOGS_NAME) {
    throw new Error(`Logs can only be extracted into a folder named "${LOGS_NAME}".`);
  }
  const zipDir = await dirAt(r, zipParts.slice(0, -1));
  const zipName = zipParts.at(-1);
  const zip = await (await zipDir.getFileHandle(zipName)).getFile();

  let entries;
  try {
    entries = (await readZip(zip)).filter((e) => !e.dir && !SKIP_FILES.some((s) => e.name.includes(s)));
  } catch (e) {
    if (e instanceof ZipError) throw new Error(`Couldn't extract ${zipName}: ${e.message}.`);
    throw e;
  }
  if (!entries.length) throw new Error(`Nothing to extract in ${zipName}.`);
  const lower = (e) => e.name.toLowerCase().split("/");
  entries.sort((a, b) => {
    const pa = lower(a), pb = lower(b);
    for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
      if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
    }
    return pa.length - pb.length;
  });

  const out = await dirAt(r, [...logsParts, LOGS_OUT], true);
  const client = splitName(zipName)[0].replace(BROWSER_DUP, "");
  const pad = (n) => String(n).padStart(2, "0");
  const ts = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const names = (base) => entries.map((e, i) => {
    const ext = splitName(e.name.split("/").pop())[1];
    return `${base}${i ? `_${i + 1}` : ""}${LOGS_MAP[ext.toLowerCase()] ?? ext}`;
  });

  // Same client in the same second: tag the batch -2, -3... instead of overwriting.
  let base = `${client}_${ts}`;
  for (let k = 2; (await Promise.all(names(base).map((n) => has(out, n)))).some(Boolean); k++) {
    base = `${client}_${ts}-${k}`;
  }
  const finalNames = names(base);
  const written = [];
  try {
    for (let i = 0; i < entries.length; i++) {
      await writeBlob(out, finalNames[i], await entryBlob(zip, entries[i]));
      written.push(finalNames[i]);
    }
  } catch (e) {
    for (const n of written) await out.removeEntry(n).catch(() => {});
    if (e instanceof ZipError) throw new Error(`Couldn't extract ${zipName}: ${e.message}.`);
    throw e;
  }
  await zipDir.removeEntry(zipName);
  await tidyTmp(r, zipParts.slice(0, -1));
  return { out: [...logsParts, LOGS_OUT], files: written };
}
