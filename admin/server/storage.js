// File storage for receipts.
// - On your computer (and in tests): files on disk in data/uploads.
// - On Vercel: a PRIVATE Vercel Blob store (set BLOB_READ_WRITE_TOKEN by connecting the store).
//   Files are never public; the dashboard reads them server-side and only signed-in owners see them.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './db.js';

export const ALLOWED_MIME = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/heic': '.heic', 'application/pdf': '.pdf' };
// Vercel refuses request bodies over 4.5 MB, so one file must stay under that. The screen shrinks
// photos before sending them, so in practice only large PDFs hit this.
export const MAX_BYTES = 4 * 1024 * 1024;
export const MAX_LABEL = '4 MB';

/** Check magic bytes so a renamed .exe cannot pass as a PDF. */
export function sniff(buf) {
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  if (buf.subarray(4, 8).toString() === 'ftyp' && /hei|mif1|heix/.test(buf.subarray(8, 12).toString())) return 'image/heic';
  if (buf.subarray(0, 5).toString() === '%PDF-') return 'application/pdf';
  return null;
}

const safe = (name) => path.basename(String(name));
const MIME_OF = Object.fromEntries(Object.entries(ALLOWED_MIME).map(([m, ext]) => [ext, m]));

// ---- Disk ----
const dir = () => { const d = path.join(DATA_DIR, 'uploads'); fs.mkdirSync(d, { recursive: true }); return d; };
const disk = {
  kind: 'disk',
  write: (name, buffer) => fs.promises.writeFile(path.join(dir(), name), buffer),
  read: (name) => fs.promises.readFile(path.join(dir(), name)),
  remove: (name) => fs.promises.rm(path.join(dir(), name), { force: true }),
  list: async () => { try { return (await fs.promises.readdir(dir())).filter((n) => !n.startsWith('.')); } catch { return []; } },
};

// ---- Vercel Blob (private) ----
const PREFIX = 'receipts/';
let blobLib;
const lib = async () => (blobLib ||= await import('@vercel/blob'));
const blob = {
  kind: 'blob',
  write: async (name, buffer) => {
    const { put } = await lib();
    await put(PREFIX + name, buffer, { access: 'private', addRandomSuffix: false, allowOverwrite: true, contentType: MIME_OF[path.extname(name)] || 'application/octet-stream' });
  },
  read: async (name) => {
    const { get } = await lib();
    const r = await get(PREFIX + name, { access: 'private', useCache: false });
    if (!r || !r.stream) { const e = new Error('File not found'); e.code = 'ENOENT'; throw e; }
    return Buffer.from(await new Response(r.stream).arrayBuffer());
  },
  remove: async (name) => {
    const { del } = await lib();
    await del(PREFIX + name);
  },
  list: async () => {
    const { list } = await lib();
    const names = [];
    let cursor;
    do {
      const r = await list({ prefix: PREFIX, cursor, limit: 1000 });
      for (const b of r.blobs) names.push(b.pathname.slice(PREFIX.length));
      cursor = r.hasMore ? r.cursor : undefined;
    } while (cursor);
    return names;
  },
};

/** Which store is used. On Vercel, a missing Blob store is an error, never a silent fallback to a disk that vanishes. */
// A connected store gives either BLOB_STORE_ID (newer: Vercel signs the function in by itself)
// or BLOB_READ_WRITE_TOKEN (older stores, or a token made for use from a computer).
export const blobConnected = () => !!(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);
export function backend() {
  if (blobConnected()) return blob;
  if (process.env.VERCEL) throw new Error('Receipt storage is not set up. In Vercel, connect a private Blob store to this project.');
  return disk;
}
export const kind = () => backend().kind;

export async function save(buffer, mime) {
  const name = crypto.randomBytes(16).toString('hex') + ALLOWED_MIME[mime];
  await backend().write(name, buffer);
  return name;
}
export const read = (name) => backend().read(safe(name));
export const remove = (name) => backend().remove(safe(name));
/** Used by backup and restore. */
export const list = () => backend().list();
export const put = (name, buffer) => backend().write(safe(name), buffer);
