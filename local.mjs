// Local video folders: finds video files in the user's linked folders and
// streams them to the in-app player (with Range support, so seeking works).
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// Formats Chromium's built-in player can play.
export const VIDEO_TYPES = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/mp4',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
};
const MAX_DEPTH = 4; // subfolder levels searched below each linked folder
const MAX_FILES = 5000;
const SKIP_DIRS = new Set(['node_modules', '$RECYCLE.BIN', 'System Volume Information']);

// Stable 11-character id from the file's path (same shape as a YouTube id,
// so tag edits work the same way). Starts with "L" for "local".
export const localId = (file) => 'L' + crypto.createHash('sha1').update(path.resolve(file).toLowerCase()).digest('base64url').slice(0, 10);

async function walk(dir, depth, out) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return; // missing or unreadable folder: skip it
  }
  for (const e of entries) {
    if (out.length >= MAX_FILES) return;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (depth < MAX_DEPTH && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name)) await walk(full, depth + 1, out);
    } else if (e.isFile() && VIDEO_TYPES[path.extname(e.name).toLowerCase()]) {
      try {
        const st = await fs.stat(full);
        out.push({ file: full, size: st.size, modified: st.mtime });
      } catch {}
    }
  }
}

// -> [{ id, file, folder, title, size, modified }]
export async function scanFolders(folders) {
  const found = [];
  for (const folder of folders) {
    const files = [];
    await walk(folder, 0, files);
    for (const f of files) {
      found.push({
        ...f,
        id: localId(f.file),
        folder,
        title: path.basename(f.file, path.extname(f.file)).replace(/[_]+/g, ' ').trim(),
      });
    }
  }
  return found;
}

export async function isFolder(dir) {
  try {
    return (await fs.stat(dir)).isDirectory();
  } catch {
    return false;
  }
}

// Streams a file, honouring "Range: bytes=start-end" so the player can seek.
export async function streamFile(req, res, file) {
  let size;
  try {
    size = (await fs.stat(file)).size;
  } catch {
    return res.writeHead(404).end('Not found');
  }
  const type = VIDEO_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (!range) {
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes' });
    return createReadStream(file).pipe(res);
  }
  let start = range[1] === '' ? size - Number(range[2]) : Number(range[1]);
  let end = range[1] !== '' && range[2] !== '' ? Number(range[2]) : size - 1;
  start = Math.max(0, start);
  end = Math.min(end, size - 1);
  if (start > end || start >= size) return res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
  res.writeHead(206, {
    'Content-Type': type,
    'Content-Length': end - start + 1,
    'Content-Range': `bytes ${start}-${end}/${size}`,
    'Accept-Ranges': 'bytes',
  });
  createReadStream(file, { start, end }).pipe(res);
}
