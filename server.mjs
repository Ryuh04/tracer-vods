// Tracer VODs — local server (zero dependencies).
// Serves ./public and the /api routes. Used by the desktop app (electron/main.mjs),
// or run on its own with `node server.mjs` and open http://localhost:5180.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  getVideos, detailsCache, loadDetailsCache, OVERWATCH_MAPS, PLAYERS, PLAYLIST_ID,
  setPlayerList, mapsForVideo, playerFromTitle,
} from './api/src/youtube.mjs';
import { scanFolders, isFolder, streamFile } from './local.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, 'public');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };

// Manual tag edits: { [videoId]: { maps: [{ map, start }], players: [name] } }.
// An entry replaces the automatic tags for that video; deleting it restores them.
function applyOverride(video, o) {
  if (!o) return video;
  const maps = o.maps ?? video.maps;
  const players = o.players ?? video.players;
  return {
    ...video,
    maps: maps.length ? maps : [{ map: 'Other', start: 0 }],
    players: players.length ? players : ['Other'],
    edited: true,
  };
}

const cleanName = (s) => (typeof s === 'string' ? s.trim().slice(0, 60) : '');
function cleanOverride(body) {
  const maps = [];
  for (const m of Array.isArray(body?.maps) ? body.maps.slice(0, 40) : []) {
    const map = cleanName(m?.map);
    const start = Math.min(Math.max(Math.floor(Number(m?.start) || 0), 0), 24 * 3600);
    if (map && map !== 'Other' && !maps.some((x) => x.map === map)) maps.push({ map, start });
  }
  const players = [];
  for (const p of Array.isArray(body?.players) ? body.players.slice(0, 20) : []) {
    const name = cleanName(p);
    if (name && name !== 'Other' && !players.includes(name)) players.push(name);
  }
  return { maps, players };
}

function readBody(req, limit = 20_000) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > limit) reject(new Error('Body too large'));
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

// Only this app's own page may change data: a matching Origin (when sent)
// stops other websites from posting to this local server.
const sameOrigin = (req) => !req.headers.origin || req.headers.origin === `http://${req.headers.host}`;
const isJson = (req) => (req.headers['content-type'] ?? '').startsWith('application/json');

const json = (res, status, body) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));

// ---------- Update check ----------
// Compares this build's version (package.json) with the newest GitHub Release.
const pkg = JSON.parse(await fs.readFile(path.join(here, 'package.json'), 'utf8'));
const UPDATE_CACHE_MS = 60 * 60 * 1000;
let updateCache = null;
// "v1.10.0" > "1.9.2": compares number by number.
function newerThan(a, b) {
  const pa = String(a).replace(/^v/, '').split('.').map(Number);
  const pb = String(b).replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return false;
}
async function checkForUpdate() {
  if (updateCache && Date.now() - updateCache.at < UPDATE_CACHE_MS) return updateCache.info;
  const info = { current: pkg.version, latest: null, available: false, page: `https://github.com/${pkg.updateRepo}/releases/latest` };
  const res = await fetch(`https://api.github.com/repos/${pkg.updateRepo}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'TracerVODs-update-check' },
  });
  if (res.ok) {
    const release = await res.json();
    const exe = release.assets?.find((a) => a.name.toLowerCase().endsWith('.exe'));
    info.latest = release.tag_name.replace(/^v/, '');
    info.available = newerThan(info.latest, pkg.version);
    info.page = release.html_url;
    info.download = exe?.browser_download_url ?? release.html_url;
  } else if (res.status !== 404) {
    throw new Error(`GitHub answered ${res.status}`); // 404 = no release yet
  }
  updateCache = { at: Date.now(), info };
  return info;
}

// port 0 picks any free port. dataDir must be writable (the packaged app's own folder is not).
// The desktop app passes pickFolder() (a folder dialog) and reveal(file) (opens Explorer);
// without them, folders are added by typing a path and "Show in folder" is hidden.
export async function startServer({ port = 5180, host = '127.0.0.1', dataDir = here, pickFolder, reveal } = {}) {
  const detailsCacheFile = path.join(dataDir, '.details-cache.json');
  const overridesFile = path.join(dataDir, 'tag-overrides.json');
  try {
    loadDetailsCache(JSON.parse(await fs.readFile(detailsCacheFile, 'utf8')));
  } catch {}
  let overrides = {};
  try {
    overrides = JSON.parse(await fs.readFile(overridesFile, 'utf8'));
  } catch {}
  const saveOverrides = () => fs.writeFile(overridesFile, JSON.stringify(overrides, null, 1));

  // The player list = Liquipedia's list + players the user added - ones they removed
  // (custom-players.json). It drives both title matching and the tag suggestions.
  // aliases: { "Kevster": ["kev"] } — other names a player is detected by; the
  // main name is what shows in filters and tags.
  const customFile = path.join(dataDir, 'custom-players.json');
  let custom = { added: [], removed: [], aliases: {} };
  try {
    custom = { ...custom, ...JSON.parse(await fs.readFile(customFile, 'utf8')) };
  } catch {}
  const key = (name) => name.toLowerCase();
  // Main name for a player name or alias (any capitalisation), else null.
  function resolvePlayer(name) {
    const k = key(name);
    const direct = playerList().find((p) => key(p) === k);
    if (direct) return direct;
    for (const [player, list] of Object.entries(custom.aliases)) if (list.some((a) => key(a) === k)) return player;
    return null;
  }
  const applyPlayerList = () => setPlayerList(playerList(), custom.aliases);
  function playerList() {
    const removed = new Set(custom.removed.map(key));
    const seen = new Set();
    const list = [];
    for (const p of [...PLAYERS, ...custom.added]) {
      if (removed.has(key(p)) || seen.has(key(p))) continue;
      seen.add(key(p));
      list.push(p);
    }
    return list.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  }
  async function saveCustom() {
    applyPlayerList();
    await fs.writeFile(customFile, JSON.stringify(custom, null, 1));
  }
  // Returns false when nothing changed (already listed / not listed).
  async function addPlayer(raw) {
    const name = cleanName(raw);
    if (!name || name === 'Other') return false;
    const wasRemoved = custom.removed.some((p) => key(p) === key(name));
    if (wasRemoved) custom.removed = custom.removed.filter((p) => key(p) !== key(name));
    else if (resolvePlayer(name)) return false; // already a player, or an alias of one
    else custom.added.push(name);
    await saveCustom();
    return true;
  }
  async function removePlayer(raw) {
    const name = cleanName(raw);
    const player = playerList().find((p) => key(p) === key(name));
    if (!player) return false;
    custom.added = custom.added.filter((p) => key(p) !== key(name));
    if (PLAYERS.some((p) => key(p) === key(name))) custom.removed.push(name);
    delete custom.aliases[player];
    await saveCustom();
    return true;
  }
  async function addAlias(rawPlayer, rawAlias) {
    const player = playerList().find((p) => key(p) === key(cleanName(rawPlayer)));
    const alias = cleanName(rawAlias);
    if (!player) throw new Error('That player is not in the list.');
    if (!alias || alias === 'Other') throw new Error('Type an alias first.');
    const taken = resolvePlayer(alias);
    if (taken === player) return false;
    if (taken) throw new Error(`"${alias}" is already ${key(taken) === key(alias) ? 'a player' : `an alias of ${taken}`}.`);
    (custom.aliases[player] ??= []).push(alias);
    await saveCustom();
    return true;
  }
  async function removeAlias(rawPlayer, rawAlias) {
    const player = Object.keys(custom.aliases).find((p) => key(p) === key(cleanName(rawPlayer)));
    if (!player) return false;
    const before = custom.aliases[player].length;
    custom.aliases[player] = custom.aliases[player].filter((a) => key(a) !== key(cleanName(rawAlias)));
    if (!custom.aliases[player].length) delete custom.aliases[player];
    await saveCustom();
    return (custom.aliases[player]?.length ?? 0) !== before;
  }
  applyPlayerList();

  // Linked folders of local videos (local-folders.json). Scans are reused for
  // a short while; changing the folder list forces a fresh scan.
  const foldersFile = path.join(dataDir, 'local-folders.json');
  let folders = [];
  try {
    folders = JSON.parse(await fs.readFile(foldersFile, 'utf8'));
  } catch {}
  let scan = { at: 0, files: [] };
  async function localFiles(fresh = false) {
    if (fresh || Date.now() - scan.at > 20_000) scan = { at: Date.now(), files: await scanFolders(folders) };
    return scan.files;
  }
  async function saveFolders() {
    scan.at = 0;
    await fs.writeFile(foldersFile, JSON.stringify(folders, null, 1));
  }
  async function addFolder(dir) {
    const full = path.resolve(String(dir ?? '').trim());
    if (!dir || !(await isFolder(full))) throw new Error('That folder does not exist.');
    if (!folders.some((f) => f.toLowerCase() === full.toLowerCase())) folders.push(full);
    await saveFolders();
    return full;
  }
  const localVideos = async () =>
    (await localFiles()).map((f, i) => ({
      id: f.id,
      title: f.title,
      source: 'local',
      url: `/local/${f.id}`,
      folder: f.folder,
      published: f.modified.toISOString(),
      size: f.size,
      duration: null,
      views: 0,
      maps: mapsForVideo(f.title, []),
      players: [playerFromTitle(f.title)],
      position: 100_000 + i, // after the playlist when dates tie
    }));

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');

    if (url.pathname === '/api/videos') {
      // YouTube and local folders load side by side; either one failing still
      // shows the other (e.g. offline: local videos only).
      const [yt, local] = await Promise.allSettled([getVideos({ refresh: url.searchParams.has('refresh') }), localVideos()]);
      if (yt.status === 'rejected' && !(local.value?.length)) return json(res, 502, { error: String(yt.reason?.message || yt.reason) });
      await fs.writeFile(detailsCacheFile, JSON.stringify(detailsCache, null, 1)).catch(() => {});
      const payload = yt.value ?? { playlist: { id: PLAYLIST_ID, title: 'Tracer VODs' }, fetchedAt: new Date().toISOString(), videos: [] };
      const videos = [...payload.videos, ...(local.value ?? [])].map((v) => applyOverride(v, overrides[v.id]));
      return json(res, 200, { ...payload, videos, youtubeError: yt.status === 'rejected' ? String(yt.reason?.message || yt.reason) : undefined });
    }

    // Plays a file from a linked folder. Only files found by the scan can be
    // requested (by id), never an arbitrary path.
    const localRoute = url.pathname.match(/^\/local\/(L[\w-]{10})$/);
    if (localRoute) {
      const file = (await localFiles()).find((f) => f.id === localRoute[1]);
      return file ? streamFile(req, res, file.file) : res.writeHead(404).end('Not found');
    }

    // GET /api/folders lists linked folders; POST {path} links one, POST /api/folders/pick
    // opens the folder dialog (desktop app), DELETE ?path= unlinks one.
    if (url.pathname === '/api/folders' || url.pathname === '/api/folders/pick') {
      if (req.method === 'GET') {
        const files = await localFiles(url.searchParams.has('rescan'));
        return json(res, 200, {
          folders: folders.map((f) => ({ path: f, videos: files.filter((x) => x.folder === f).length })),
          canPick: Boolean(pickFolder),
        });
      }
      if (!sameOrigin(req)) return json(res, 403, { error: 'Forbidden' });
      try {
        if (url.pathname === '/api/folders/pick' && req.method === 'POST') {
          if (!pickFolder) return json(res, 501, { error: 'Not available here' });
          const chosen = await pickFolder();
          return json(res, 200, { ok: true, folder: chosen ? await addFolder(chosen) : null });
        }
        if (req.method === 'POST') {
          if (!isJson(req)) return json(res, 415, { error: 'Expected JSON' });
          return json(res, 200, { ok: true, folder: await addFolder(JSON.parse(await readBody(req))?.path) });
        }
        if (req.method === 'DELETE') {
          const target = (url.searchParams.get('path') ?? '').toLowerCase();
          folders = folders.filter((f) => f.toLowerCase() !== target);
          await saveFolders();
          return json(res, 200, { ok: true });
        }
        return json(res, 405, { error: 'Method not allowed' });
      } catch (err) {
        return json(res, 400, { error: String(err.message || err) });
      }
    }

    // POST /api/reveal/<id>: show a local video in Explorer (desktop app only).
    const revealRoute = url.pathname.match(/^\/api\/reveal\/(L[\w-]{10})$/);
    if (revealRoute && req.method === 'POST') {
      if (!sameOrigin(req)) return json(res, 403, { error: 'Forbidden' });
      const file = (await localFiles()).find((f) => f.id === revealRoute[1]);
      if (!file || !reveal) return json(res, 404, { error: 'Not available' });
      reveal(file.file);
      return json(res, 200, { ok: true });
    }

    if (url.pathname === '/api/tag-options') return json(res, 200, { maps: OVERWATCH_MAPS, players: playerList(), aliases: custom.aliases });

    if (url.pathname === '/api/update') {
      try {
        return json(res, 200, await checkForUpdate());
      } catch (err) {
        return json(res, 200, { current: pkg.version, available: false, error: String(err.message || err) });
      }
    }

    // POST {player, alias} adds an alias; DELETE ?player=&alias= removes one.
    if (url.pathname === '/api/players/aliases') {
      if (!sameOrigin(req)) return json(res, 403, { error: 'Forbidden' });
      try {
        if (req.method === 'POST') {
          if (!isJson(req)) return json(res, 415, { error: 'Expected JSON' });
          const body = JSON.parse(await readBody(req));
          return json(res, 200, { ok: true, changed: await addAlias(body?.player, body?.alias) });
        }
        if (req.method === 'DELETE') {
          return json(res, 200, { ok: true, changed: await removeAlias(url.searchParams.get('player'), url.searchParams.get('alias')) });
        }
        return json(res, 405, { error: 'Method not allowed' });
      } catch (err) {
        return json(res, 400, { error: String(err.message || err) });
      }
    }

    // GET /api/players lists players; POST {name} adds one; DELETE ?name= removes one.
    if (url.pathname === '/api/players') {
      if (req.method === 'GET') return json(res, 200, { players: playerList(), added: custom.added, aliases: custom.aliases });
      if (!sameOrigin(req)) return json(res, 403, { error: 'Forbidden' });
      try {
        if (req.method === 'POST') {
          if (!isJson(req)) return json(res, 415, { error: 'Expected JSON' });
          const name = JSON.parse(await readBody(req))?.name;
          const changed = await addPlayer(name);
          // existing: the main name it already belongs to (differs when it's an alias)
          return json(res, 200, { ok: true, changed, existing: changed ? null : resolvePlayer(cleanName(name)) });
        }
        if (req.method === 'DELETE') return json(res, 200, { ok: true, changed: await removePlayer(url.searchParams.get('name')) });
        return json(res, 405, { error: 'Method not allowed' });
      } catch (err) {
        return json(res, 400, { error: String(err.message || err) });
      }
    }

    // PUT /api/tags/<videoId> saves edited tags; DELETE resets to automatic.
    const tagRoute = url.pathname.match(/^\/api\/tags\/([\w-]{11})$/);
    if (tagRoute) {
      if (!sameOrigin(req)) return json(res, 403, { error: 'Forbidden' });
      const id = tagRoute[1];
      try {
        if (req.method === 'PUT') {
          if (!isJson(req)) return json(res, 415, { error: 'Expected JSON' });
          const edit = cleanOverride(JSON.parse(await readBody(req)));
          // An alias typed into the tag editor becomes its main name; a
          // brand-new name joins the player list.
          edit.players = [...new Set(edit.players.map((p) => resolvePlayer(p) ?? p))];
          for (const p of edit.players) await addPlayer(p);
          overrides[id] = edit;
        } else if (req.method === 'DELETE') {
          delete overrides[id];
        } else {
          return json(res, 405, { error: 'Method not allowed' });
        }
        await saveOverrides();
        return json(res, 200, { ok: true, override: overrides[id] ?? null });
      } catch (err) {
        return json(res, 400, { error: String(err.message || err) });
      }
    }

    const file = path.join(publicDir, path.normalize(url.pathname === '/' ? '/index.html' : url.pathname));
    if (!file.startsWith(publicDir)) return res.writeHead(403).end();
    try {
      const body = await fs.readFile(file);
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' }).end(body);
    } catch {
      res.writeHead(404).end('Not found');
    }
  });

  await new Promise((resolve, reject) => server.once('error', reject).listen(port, host, resolve));
  return { server, url: `http://${host === '0.0.0.0' ? 'localhost' : host}:${server.address().port}` };
}

// Run directly: node server.mjs
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { url } = await startServer({ port: Number(process.env.PORT || 5180), host: 'localhost' });
  console.log(`Tracer VODs running at ${url}`);
}
