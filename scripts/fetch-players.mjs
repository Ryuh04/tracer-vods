// Builds api/src/players.json from Liquipedia's Overwatch player categories.
// Run occasionally (not per request):  node scripts/fetch-players.mjs
// Liquipedia API terms: descriptive User-Agent, gzip, and at most one request every 2 seconds.
// Player data © Liquipedia contributors, CC-BY-SA 3.0.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const API = 'https://liquipedia.net/overwatch/api.php';
const UA = 'KevsterVODs/1.0 (personal fan site; player list for title matching)';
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

const subcats = (await members('Category:Players', 'subcat')).filter((c) => !/Banned|Streamers/.test(c));
const names = new Set(await members('Category:Players', 'page'));
for (const [i, cat] of subcats.entries()) {
  for (const t of await members(cat, 'page')) names.add(t);
  process.stdout.write(`\r${i + 1}/${subcats.length} categories, ${names.size} players`);
}

// "Proper (player)" -> "Proper"; drop sub-pages like "Name/Results".
const players = [...new Set([...names].filter((n) => !n.includes('/')).map((n) => n.replace(/\s*\(.*\)$/, '').trim()))]
  .filter(Boolean)
  .sort((a, b) => a.localeCompare(b));
await fs.writeFile(out, JSON.stringify({ source: 'liquipedia.net/overwatch (CC-BY-SA 3.0)', fetchedAt: new Date().toISOString(), players }, null, 0));
console.log(`\nWrote ${players.length} players to ${out}`);
