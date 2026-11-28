// Scrapes a YouTube playlist (plus each video's upload date and chapters).
// Shared by the local dev server and the Azure Function.

import { readFileSync } from 'node:fs';

export const PLAYLIST_ID = process.env.PLAYLIST_ID || 'PLRDuWWPD489Q';
const CACHE_MS = 3 * 60 * 1000;

const HEADERS = {
  'Accept-Language': 'en-US,en;q=0.9',
  // Skips the EU cookie-consent interstitial.
  Cookie: 'SOCS=CAI',
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36',
};

function extractJson(html, varName) {
  const m = html.match(new RegExp(`var ${varName} = (\\{.*?\\});</script>`, 's'));
  return m ? JSON.parse(m[1]) : null;
}

function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  visit(node);
  for (const key in node) walk(node[key], visit);
}

// Collects videos from both the new (lockupViewModel) and old
// (playlistVideoRenderer) YouTube layouts, plus any continuation token.
function collect(data) {
  const videos = [];
  let continuation = null;
  walk(data, (o) => {
    if (o.lockupViewModel?.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO') {
      const l = o.lockupViewModel;
      const overlays = JSON.stringify(l.contentImage?.thumbnailViewModel?.overlays ?? []);
      videos.push({
        id: l.contentId,
        title: l.metadata?.lockupMetadataViewModel?.title?.content ?? '',
        duration: overlays.match(/"text":"(\d+(?::\d+)+)"/)?.[1] ?? null,
      });
    } else if (o.playlistVideoRenderer) {
      const v = o.playlistVideoRenderer;
      videos.push({
        id: v.videoId,
        title: v.title?.runs?.[0]?.text ?? v.title?.simpleText ?? '',
        duration: v.lengthText?.simpleText ?? null,
      });
    } else if (o.continuationItemRenderer) {
      continuation =
        o.continuationItemRenderer.continuationEndpoint?.continuationCommand?.token ?? continuation;
    }
  });
  return { videos, continuation };
}

async function fetchPlaylist() {
  const res = await fetch(`https://www.youtube.com/playlist?list=${PLAYLIST_ID}`, { headers: HEADERS });
  const html = await res.text();
  const data = extractJson(html, 'ytInitialData');
  if (!data) throw new Error('Could not read playlist page');

  const title = html.match(/<title>(.*?) - YouTube<\/title>/)?.[1] ?? 'Playlist';
  const apiKey = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/)?.[1];
  clientVersion = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/)?.[1] ?? clientVersion;

  let { videos, continuation } = collect(data);
  // Large playlists load 100 at a time; follow continuations.
  for (let page = 0; continuation && apiKey && page < 50; page++) {
    const r = await fetch(`https://www.youtube.com/youtubei/v1/browse?key=${apiKey}`, {
      method: 'POST',
      headers: { ...HEADERS, 'Content-Type': 'application/json' },
      body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion } }, continuation }),
    });
    const next = collect(await r.json());
    videos.push(...next.videos);
    continuation = next.continuation;
  }

  const seen = new Set();
  videos = videos.filter((v) => v.id && !seen.has(v.id) && seen.add(v.id));
  return { title, videos };
}

// Per-video details (date, views, chapters), refreshed every few hours so
// chapters added to a video later are still picked up. The local server
// persists this between runs via loadDetailsCache / detailsCache.
const DETAILS_TTL_MS = 6 * 60 * 60 * 1000;
export const detailsCache = {};
export function loadDetailsCache(entries) {
  Object.assign(detailsCache, entries);
}

let clientVersion = '2.20261019.01.00';

// Chapters live in the "macro markers" engagement panel of both the watch
// page's ytInitialData and the innertube "next" response.
function parseChapters(data) {
  const chapters = [];
  const seen = new Set();
  walk(data, (o) => {
    const r = o.macroMarkersListItemRenderer;
    if (!r) return;
    const title = r.title?.simpleText ?? r.title?.runs?.map((x) => x.text).join('') ?? '';
    const start = Math.floor(Number(r.onTap?.watchEndpoint?.startTimeSeconds ?? 0));
    const key = `${start}|${title}`;
    if (title && !seen.has(key)) {
      seen.add(key);
      chapters.push({ title, start });
    }
  });
  return chapters.sort((x, y) => x.start - y.start);
}

// Fallback for cloud IPs, where YouTube blocks watch pages: the innertube
// "next" endpoint still returns chapters and the upload day ("Jul 14, 2026").
async function fetchFromNextApi(id) {
  const res = await fetch('https://www.youtube.com/youtubei/v1/next?prettyPrint=false', {
    method: 'POST',
    headers: { ...HEADERS, 'Content-Type': 'application/json' },
    body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion, hl: 'en', gl: 'US' } }, videoId: id }),
  });
  const text = await res.text();
  let chapters = [];
  try {
    chapters = parseChapters(JSON.parse(text));
  } catch {}
  return { published: dayFromText(text), chapters };
}

// "dateText":{"simpleText":"Jul 14, 2026"} -> ISO date at midday UTC.
function dayFromText(text) {
  const day = text.match(/"dateText":\{"simpleText":"[^"]*?([A-Z][a-z]{2} \d{1,2}, \d{4})"/)?.[1];
  return day ? new Date(`${day} 12:00 UTC`).toISOString() : null;
}

async function fetchVideoDetails(id) {
  const cached = detailsCache[id];
  if (cached && Date.now() - cached.fetched < DETAILS_TTL_MS) return cached;
  const html = await (await fetch(`https://www.youtube.com/watch?v=${id}`, { headers: HEADERS })).text();
  const data = extractJson(html, 'ytInitialData');
  let details = {
    published: html.match(/"publishDate":"([^"]+)"/)?.[1] ?? html.match(/"uploadDate":"([^"]+)"/)?.[1] ?? dayFromText(html),
    views: Number(html.match(/"viewCount":"(\d+)"/)?.[1] ?? 0),
    chapters: data ? parseChapters(data) : [],
  };
  if (!details.published || !data) {
    const next = await fetchFromNextApi(id).catch(() => null);
    if (next) {
      details.published ??= next.published;
      if (!details.chapters.length) details.chapters = next.chapters;
    }
  }
  if (details.published) detailsCache[id] = { ...details, fetched: Date.now() };
  return details;
}

export const OVERWATCH_MAPS = [
  'Aatlis', 'Antarctic Peninsula', 'Ayutthaya', 'Blizzard World', 'Busan', 'Castillo', 'Château Guillard',
  'Circuit Royal', 'Colosseo', 'Dorado', 'Ecopoint: Antarctica', 'Eichenwalde', 'Esperança', 'Hanamura',
  'Hanaoka', 'Havana', 'Hollywood', 'Horizon Lunar Colony', 'Ilios', 'Junkertown', 'Kanezaka', "King's Row",
  'Lijiang Tower', 'Malevento', 'Midtown', 'Necropolis', 'Nepal', 'New Junk City', 'New Queen Street',
  'Numbani', 'Oasis', 'Paraíso', 'Paris', 'Petra', 'Rialto', 'Route 66', 'Runasapi', 'Samoa',
  'Shambali Monastery', 'Suravasa', 'Temple of Anubis', 'Throne of Anubis', 'Volskaya Industries',
  'Watchpoint: Gibraltar',
];
// Spellings and short names seen in titles that differ from the official name.
const MAP_ALIASES = {
  'Antarctic Penninsula': 'Antarctic Peninsula',
  Gibraltar: 'Watchpoint: Gibraltar',
  Lijiang: 'Lijiang Tower',
  Shambali: 'Shambali Monastery',
  Volskaya: 'Volskaya Industries',
  'Horizon': 'Horizon Lunar Colony',
  'Kings Row': "King's Row",
  NQS: 'New Queen Street',
  NJC: 'New Junk City',
};

// Lowercase, accent-free, words padded with spaces so matches stay whole-word.
const norm = (s) =>
  ' ' + s.normalize('NFD').replace(/[̀-ͯ']/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
const MAP_LOOKUP = [
  ...OVERWATCH_MAPS.map((m) => [norm(m), m]),
  ...Object.entries(MAP_ALIASES).map(([alias, m]) => [norm(alias), m]),
].sort((a, b) => b[0].length - a[0].length); // longest first: "Throne of Anubis" before "Anubis"

// "Kevster Busan" -> "Busan"
// "Kevster POV vs Twisted Minds (Suravasa) [Stage 1 Grand Finals]" -> "Suravasa"
// Titles naming no known map go under "Other" (add new maps to OVERWATCH_MAPS).
export function mapFromTitle(title) {
  const t = norm(title);
  return MAP_LOOKUP.find(([key]) => t.includes(key))?.[1] ?? 'Other';
}

// Pro player IDs from Liquipedia (regenerate with scripts/fetch-players.mjs).
export const { players: PLAYERS } = JSON.parse(readFileSync(new URL('./players.json', import.meta.url), 'utf8'));
// Player IDs that are also everyday title words; never matched.
const COMMON_WORDS = new Set(
  'day on pov vs vod grand final finals stage week game match scrim scrims ranked review highlights team map play group round series major open the and'
    .split(' '),
);
const MAP_WORDS = new Set(OVERWATCH_MAPS.flatMap((m) => norm(m).trim().split(' ')));
let PLAYER_LOOKUP = [];
let PLAYER_ANYWHERE = [];

// Rebuilds title matching from a player list. The local server calls this
// with the Liquipedia list plus/minus the user's own changes, and aliases
// ({ "Kevster": ["kev"] }) that are detected as the main name.
export function setPlayerList(list, aliases = {}) {
  const aliasEntries = Object.entries(aliases).flatMap(([player, names]) => names.map((a) => [norm(a), player]));
  PLAYER_LOOKUP = [...list.map((p) => [norm(p), p]), ...aliasEntries]
    .filter(([key]) => key.trim() && !COMMON_WORDS.has(key.trim()))
    .sort((a, b) => b[0].length - a[0].length);
  // Short names (2 letters or fewer) only count at the start of a title.
  PLAYER_ANYWHERE = PLAYER_LOOKUP.filter(([key]) => key.trim().length > 2 && !MAP_WORDS.has(key.trim()));
}
setPlayerList(PLAYERS);

// "Kevster POV vs Twisted Minds (Suravasa)" -> "Kevster". The title's opening
// words win; otherwise the longest player ID found anywhere in it.
export function playerFromTitle(title) {
  const t = norm(title);
  const atStart = PLAYER_LOOKUP.find(([key]) => t.startsWith(key));
  if (atStart) return atStart[1];
  return PLAYER_ANYWHERE.find(([key]) => t.includes(key))?.[1] ?? 'Other';
}

// A map named in the title covers the whole video. Otherwise each chapter
// naming a map ("Map 2: Esperança") becomes a jump point; a map played twice
// keeps its first start time.
export function mapsForVideo(title, chapters) {
  const fromTitle = mapFromTitle(title);
  if (fromTitle !== 'Other') return [{ map: fromTitle, start: 0 }];
  const maps = [];
  for (const c of chapters) {
    const map = mapFromTitle(c.title);
    if (map !== 'Other' && !maps.some((m) => m.map === map)) maps.push({ map, start: c.start });
  }
  return maps.length ? maps : [{ map: 'Other', start: 0 }];
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const idx = i++;
        out[idx] = await fn(items[idx]);
      }
    }),
  );
  return out;
}

let cache = null;
export async function getVideos({ refresh = false } = {}) {
  if (!refresh && cache && Date.now() - cache.at < CACHE_MS) return withPlayers(cache.payload);
  const { title, videos } = await fetchPlaylist();
  const details = await mapLimit(videos, 6, (v) => fetchVideoDetails(v.id).catch(() => ({})));
  const payload = {
    playlist: { id: PLAYLIST_ID, title },
    fetchedAt: new Date().toISOString(),
    videos: videos.map((v, i) => {
      const { chapters = [], fetched, ...rest } = details[i] ?? {};
      return { ...v, ...rest, maps: mapsForVideo(v.title, chapters), position: i };
    }),
  };
  cache = { at: Date.now(), payload };
  return withPlayers(payload);
}

// Players are matched on every request (cheap), so player-list changes apply
// straight away instead of after the next playlist fetch.
function withPlayers(payload) {
  return { ...payload, videos: payload.videos.map((v) => ({ ...v, players: [playerFromTitle(v.title)] })) };
}
