// Minimal .zip reader: lists entries and unpacks them with the browser's built-in
// DecompressionStream. Handles stored and deflated entries, which is what Windows,
// macOS, 7-Zip and server log exports produce. Not supported: ZIP64 (over 4 GB or
// 65,535 entries) and encrypted zips; both raise a readable error.

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

export class ZipError extends Error {}

async function bytes(blob, start, end) {
  return new DataView(await blob.slice(start, end).arrayBuffer());
}

// Entries in the zip: { name, dir, method, size, compressedSize, offset }.
export async function readZip(blob) {
  const tailStart = Math.max(0, blob.size - 65557); // EOCD (22) + longest comment
  const tail = await bytes(blob, tailStart, blob.size);
  let at = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === EOCD) { at = i; break; }
  }
  if (at < 0) throw new ZipError("not a zip file");
  const count = tail.getUint16(at + 10, true);
  const cdSize = tail.getUint32(at + 12, true);
  const cdOffset = tail.getUint32(at + 16, true);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new ZipError("ZIP64 archives are not supported");

  const cd = await bytes(blob, cdOffset, cdOffset + cdSize);
  const entries = [];
  let p = 0;
  for (let n = 0; n < count; n++) {
    if (cd.getUint32(p, true) !== CENTRAL) throw new ZipError("damaged zip (central directory)");
    const flags = cd.getUint16(p + 8, true);
    const method = cd.getUint16(p + 10, true);
    const compressedSize = cd.getUint32(p + 20, true);
    const size = cd.getUint32(p + 24, true);
    const nameLen = cd.getUint16(p + 28, true);
    const extraLen = cd.getUint16(p + 30, true);
    const commentLen = cd.getUint16(p + 32, true);
    const offset = cd.getUint32(p + 42, true);
    const raw = new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nameLen);
    const name = new TextDecoder(flags & 0x800 ? "utf-8" : "windows-1252").decode(raw).replace(/\\/g, "/");
    if (flags & 1) throw new ZipError("encrypted zips are not supported");
    entries.push({ name, dir: name.endsWith("/"), method, size, compressedSize, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

// The entry's contents as a Blob.
export async function entryBlob(blob, entry) {
  const head = await bytes(blob, entry.offset, entry.offset + 30);
  if (head.getUint32(0, true) !== LOCAL) throw new ZipError(`damaged zip (${entry.name})`);
  const start = entry.offset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  const data = blob.slice(start, start + entry.compressedSize);
  if (entry.method === 0) return data;
  if (entry.method === 8) {
    const out = data.stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Response(out).blob();
  }
  throw new ZipError(`unsupported compression in ${entry.name} (method ${entry.method})`);
}
