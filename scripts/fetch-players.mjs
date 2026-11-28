// Builds api/src/players.json from Liquipedia's Overwatch player pages: only
// players with Tracer among their 3 signature heroes (infobox hero/hero2/hero3).
// Run occasionally (not per request):  node scripts/fetch-players.mjs
//   --all   keep every player instead of only Tracer players
// Liquipedia API terms: descriptive User-Agent, gzip, and at most one request every 2 seconds.
// Player data © Liquipedia contributors, CC-BY-SA 3.0.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const API = 'https://liquipedia.net/overwatch/api.php';
const UA = 'TracerVODs/1.0 (personal fan app; player list for title matching)';
const HERO = 'tracer';
const KEEP_ALL = process.argv.includes('--all');
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'api', 'src', 'players.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let last = 0;
async function api(params) {
  const wait = last + 2100 - Date.now();
  if (wait > 0) await sleep(wait);
  last = Date.now();
  const res = await fetch(`${API}?${new URLSearchParams({ format: 'json', ...params })}`, {
    headers: { 'User-Agent': UA, 'Accept-Encoding': 'gzip' },
  });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.json();
}

async function members(category, type) {
  const titles = [];
  let cont = {};
  do {
    const data = await api({ action: 'query', list: 'categorymembers', cmtitle: category, cmtype: type, cmlimit: '500', ...cont });
    titles.push(...data.query.categorymembers.map((m) => m.title));
    cont = data.continue ?? null;
  } while (cont);
  return titles;
}

// 1) Every player page (Category:Players and its nationality subcategories).
const subcats = (await members('Category:Players', 'subcat')).filter((c) => !/Banned|Streamers/.test(c));
const pages = new Set(await members('Category:Players', 'page'));
for (const [i, cat] of subcats.entries()) {
  for (const t of await members(cat, 'page')) pages.add(t);
  process.stdout.write(`\r${i + 1}/${subcats.length} categories, ${pages.size} player pages`);
}
const titles = [...pages].filter((t) => !t.includes('/')); // drop sub-pages like "Name/Results"

// 2) Read each page's infobox (50 pages per request) for its signature heroes.
const field = (text, name) => text.match(new RegExp(`\\|\\s*${name}\\s*=\\s*([^\\n|}]*)`, 'i'))?.[1].trim() ?? '';
const players = new Set();
let tracerCount = 0;
for (let i = 0; i < titles.length; i += 50) {
  const batch = titles.slice(i, i + 50);
  const data = await api({ action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main', titles: batch.join('|') });
  for (const page of Object.values(data.query.pages)) {
    const text = page.revisions?.[0]?.slots?.main?.['*'] ?? '';
    const heroes = ['hero', 'hero2', 'hero3'].map((f) => field(text, f).toLowerCase());
    const isTracer = heroes.includes(HERO);
    if (isTracer) tracerCount++;
    if (!KEEP_ALL && !isTracer) continue;
    // The page title, minus any "(player)" suffix: "Proper (player)" -> "Proper".
    // (Not the infobox ID, which is sometimes lower-case, e.g. "kevster".)
    const name = page.title.replace(/\s*\(.*\)$/, '').trim();
    if (name) players.add(name);
  }
  process.stdout.write(`\r${Math.min(i + 50, titles.length)}/${titles.length} pages read, ${tracerCount} Tracer players`);
}

const list = [...players].sort((a, b) => a.localeCompare(b));
const filter = KEEP_ALL ? 'all players' : 'players with Tracer as a top-3 signature hero';
await fs.writeFile(out, JSON.stringify({ source: 'liquipedia.net/overwatch (CC-BY-SA 3.0)', filter, fetchedAt: new Date().toISOString(), players: list }, null, 0));
console.log(`\nWrote ${list.length} ${filter} to ${out}`);
