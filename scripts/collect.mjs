#!/usr/bin/env node
// Collects ranked solo queue matches from high-elo players and aggregates
// per-champion builds: item path, starting items, boots, runes and skill order.
//
// Usage: RIOT_API_KEY=... node scripts/collect.mjs
// Env:
//   RIOT_API_KEY   required. Never commit it; in GitHub it lives in repo secrets.
//   PLATFORM       default na1 (league data host)
//   REGION         default americas (match data host)
//   MAX_MINUTES    stop collecting after this long (default 50)
//   MAX_MATCHES    stop after this many new matches (default 100000)
//   MATCHES_PER_PLAYER  recent matches to look at per player (default 20)
//   TIERS          comma list from challenger,grandmaster,master (default all three)
//
// Output: src/data/builds.json (what the site reads) and data/state.json
// (running counts and seen match ids for the current patch, so daily runs add up).

import fs from 'node:fs/promises';
import path from 'node:path';

const KEY = process.env.RIOT_API_KEY;
if (!KEY) {
  console.error('RIOT_API_KEY is not set');
  process.exit(1);
}
const PLATFORM = process.env.PLATFORM ?? 'na1';
const REGION = process.env.REGION ?? 'americas';
const MAX_MS = Number(process.env.MAX_MINUTES ?? 50) * 60_000;
const MAX_MATCHES = Number(process.env.MAX_MATCHES ?? 100_000);
const PER_PLAYER = Number(process.env.MATCHES_PER_PLAYER ?? 20);
const TIERS = (process.env.TIERS ?? 'challenger,grandmaster,master').split(',');
const QUEUE = 420; // ranked solo/duo

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const STATE_FILE = path.join(ROOT, 'data/state.json');
const OUT_FILE = path.join(ROOT, 'src/data/builds.json');
const started = Date.now();
const timeLeft = () => MAX_MS - (Date.now() - started);

// ---------- rate limiting ----------
// Dev and personal keys: 20 requests / 1 s and 100 requests / 120 s.
// Production keys are higher; the server tells us via headers, which we read.
let windows = [
  { limit: 20, ms: 1_000, hits: [] },
  { limit: 100, ms: 120_000, hits: [] },
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function updateLimits(header) {
  // e.g. "20:1,100:120"
  if (!header) return;
  const parsed = header.split(',').map((p) => {
    const [limit, secs] = p.split(':').map(Number);
    return { limit, ms: secs * 1000 };
  });
  if (parsed.every((p) => p.limit && p.ms)) {
    windows = parsed.map((p) => ({ ...p, hits: windows.find((w) => w.ms === p.ms)?.hits ?? [] }));
  }
}

async function waitForSlot() {
  for (;;) {
    const now = Date.now();
    let wait = 0;
    for (const w of windows) {
      w.hits = w.hits.filter((t) => now - t < w.ms);
      // keep a small margin under the limit
      if (w.hits.length >= w.limit - 1) wait = Math.max(wait, w.ms - (now - w.hits[0]) + 50);
    }
    if (wait === 0) {
      for (const w of windows) w.hits.push(now);
      return;
    }
    await sleep(wait);
  }
}

let calls = 0;
async function riot(host, pathname) {
  for (let attempt = 0; attempt < 5; attempt++) {
    await waitForSlot();
    calls++;
    const res = await fetch(`https://${host}.api.riotgames.com${pathname}`, {
      headers: { 'X-Riot-Token': KEY },
    });
    updateLimits(res.headers.get('x-app-rate-limit'));
    if (res.ok) return res.json();
    if (res.status === 429 || res.status >= 500) {
      const retry = Number(res.headers.get('retry-after') ?? 5);
      console.warn(`  ${res.status} on ${pathname}, retrying in ${retry}s`);
      await sleep(retry * 1000);
      continue;
    }
    if (res.status === 404) return null;
    if (res.status === 401 || res.status === 403) {
      throw new Error(`Riot API refused the key (${res.status}). Dev keys expire every 24 hours.`);
    }
    throw new Error(`Riot API ${res.status} on ${pathname}`);
  }
  return null;
}

// ---------- static data ----------
async function ddragon() {
  const versions = await (await fetch('https://ddragon.leagueoflegends.com/api/versions.json')).json();
  const version = versions[0];
  const items = (
    await (await fetch(`https://ddragon.leagueoflegends.com/cdn/${version}/data/en_US/item.json`)).json()
  ).data;
  const champs = (
    await (await fetch(`https://ddragon.leagueoflegends.com/cdn/${version}/data/en_US/champion.json`)).json()
  ).data;
  const byKey = Object.fromEntries(Object.values(champs).map((c) => [Number(c.key), c.id]));
  return { version, items, byKey };
}

// ---------- state ----------
async function loadState(patch) {
  try {
    const s = JSON.parse(await fs.readFile(STATE_FILE, 'utf8'));
    if (s.patch === patch) return s;
    console.log(`New patch ${patch} (was ${s.patch}); starting fresh counts.`);
  } catch {}
  return { patch, seen: [], matches: 0, champions: {} };
}

const inc = (obj, key, win) => {
  const e = (obj[key] ??= [0, 0]);
  e[0]++;
  if (win) e[1]++;
};

// ---------- per-match extraction ----------
function extract(match, timeline, ctx) {
  const { items, byKey } = ctx;
  // tier 2 boots (built from basic Boots); tier 3 upgrades come much later
  const isBoots = (id) => items[id]?.tags?.includes('Boots') && items[id]?.from?.includes('1001');
  const isTrinket = (id) => items[id]?.tags?.includes('Trinket');
  // The support item (World Atlas) is granted at 0:00 without a purchase event
  // for the player, so detect it from the support item family in their final items.
  const supportFamily = new Set();
  const walk = (id) => {
    if (supportFamily.has(id) || !items[id]) return;
    supportFamily.add(id);
    for (const next of items[id].into ?? []) walk(next);
  };
  walk('3865');
  // finished, non-boots, non-consumable items with nothing to upgrade into
  const isCore = (id) => {
    const it = items[id];
    return (
      it && !it.into?.length && it.gold?.total >= 2000 && !isBoots(id) &&
      !it.tags?.includes('Consumable') && !it.tags?.includes('Trinket')
    );
  };

  // purchase order per participant, accounting for undo
  const buys = {};
  const skills = {};
  for (const frame of timeline.info.frames) {
    for (const ev of frame.events) {
      const p = ev.participantId;
      if (ev.type === 'ITEM_PURCHASED') (buys[p] ??= []).push({ id: String(ev.itemId), t: ev.timestamp });
      else if (ev.type === 'ITEM_UNDO' && ev.beforeId) {
        const list = buys[p] ?? [];
        const i = list.map((b) => b.id).lastIndexOf(String(ev.beforeId));
        if (i >= 0) list.splice(i, 1);
      } else if (ev.type === 'SKILL_LEVEL_UP' && ev.levelUpType === 'NORMAL') {
        (skills[p] ??= []).push(ev.skillSlot);
      }
    }
  }

  const out = [];
  for (const p of match.info.participants) {
    const champ = byKey[p.championId];
    if (!champ) continue;
    const list = buys[p.participantId] ?? [];
    const starting = list.filter((b) => b.t < 60_000 && !isTrinket(b.id)).map((b) => b.id);
    const finalItems = [0, 1, 2, 3, 4, 5, 6].map((i) => String(p[`item${i}`]));
    if (finalItems.some((id) => supportFamily.has(id)) && !starting.includes('3865')) {
      starting.unshift('3865');
    }
    starting.sort();
    const core = [...new Set(list.filter((b) => isCore(b.id)).map((b) => b.id))].slice(0, 3);
    const boots = list.find((b) => isBoots(b.id))?.id;

    // skill max order: which of Q/W/E reaches 5 points first
    const pts = { 1: 0, 2: 0, 3: 0 };
    const maxOrder = [];
    for (const s of skills[p.participantId] ?? []) {
      if (s in pts && ++pts[s] === 5) maxOrder.push(s);
    }
    for (const s of [1, 2, 3]) if (!maxOrder.includes(s)) maxOrder.push(s);

    const style = p.perks?.styles ?? [];
    const primary = style.find((s) => s.description === 'primaryStyle');
    const secondary = style.find((s) => s.description === 'subStyle');
    const runes = primary && secondary
      ? [primary.style, ...primary.selections.map((s) => s.perk), secondary.style,
         ...secondary.selections.map((s) => s.perk)].join('-')
      : null;

    out.push({
      champ,
      role: p.teamPosition || 'UNKNOWN',
      win: p.win,
      starting: starting.length ? starting.join(',') : null,
      core: core.length === 3 ? core.join(',') : null,
      boots: boots ?? null,
      runes,
      shards: p.perks?.statPerks
        ? [p.perks.statPerks.offense, p.perks.statPerks.flex, p.perks.statPerks.defense].join('-')
        : null,
      skills: maxOrder.map((s) => 'QWE'[s - 1]).join(''),
    });
  }
  return out;
}

function addToState(state, rows) {
  for (const r of rows) {
    const c = (state.champions[r.champ] ??= {});
    const role = (c[r.role] ??= { games: 0, wins: 0, starting: {}, core: {}, boots: {}, runes: {}, shards: {}, skills: {} });
    role.games++;
    if (r.win) role.wins++;
    for (const k of ['starting', 'core', 'boots', 'runes', 'shards', 'skills']) {
      if (r[k]) inc(role[k], r[k], r.win);
    }
  }
}

// ---------- summarise for the site ----------
function top(counts, n, minGames) {
  return Object.entries(counts)
    .filter(([, [g]]) => g >= minGames)
    .sort((a, b) => b[1][0] - a[1][0])
    .slice(0, n)
    .map(([key, [games, wins]]) => ({ key, games, winRate: +(wins / games).toFixed(4) }));
}

function summarise(state) {
  const champions = {};
  for (const [champ, roles] of Object.entries(state.champions)) {
    const list = Object.entries(roles)
      .filter(([role]) => role !== 'UNKNOWN')
      .map(([role, r]) => ({
        role,
        games: r.games,
        winRate: +(r.wins / r.games).toFixed(4),
        core: top(r.core, 5, 2),
        starting: top(r.starting, 3, 2),
        boots: top(r.boots, 3, 2),
        runes: top(r.runes, 3, 2),
        shards: top(r.shards, 1, 2),
        skills: top(r.skills, 2, 2),
      }))
      .sort((a, b) => b.games - a.games);
    const total = list.reduce((s, r) => s + r.games, 0);
    // keep roles that are at least 10% of the champion's games
    champions[champ] = list.filter((r) => r.games >= Math.max(5, total * 0.1));
  }
  return {
    patch: state.patch,
    matches: state.matches,
    updated: new Date().toISOString(),
    region: PLATFORM,
    tiers: TIERS,
    champions,
  };
}

// ---------- main ----------
async function main() {
  const ctx = await ddragon();
  const patch = ctx.version.split('.').slice(0, 2).join('.'); // "16.24"
  const state = await loadState(patch);
  const seen = new Set(state.seen);
  console.log(`Patch ${patch}. Already have ${state.matches} matches.`);

  // 1. players
  const puuids = [];
  for (const tier of TIERS) {
    const league = await riot(PLATFORM, `/lol/league/v4/${tier}leagues/by-queue/RANKED_SOLO_5x5`);
    const entries = (league?.entries ?? []).sort((a, b) => b.leaguePoints - a.leaguePoints);
    for (const e of entries) if (e.puuid) puuids.push(e.puuid);
    console.log(`${tier}: ${entries.length} players`);
  }
  // shuffle so each daily run samples different players first
  for (let i = puuids.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [puuids[i], puuids[j]] = [puuids[j], puuids[i]];
  }

  // 2. matches
  const patchStart = Math.floor(Date.now() / 1000) - 14 * 86400; // patches last ~2 weeks
  let added = 0;
  try {
  outer: for (const puuid of puuids) {
    if (timeLeft() < 60_000 || added >= MAX_MATCHES) break;
    const ids = await riot(
      REGION,
      `/lol/match/v5/matches/by-puuid/${puuid}/ids?queue=${QUEUE}&type=ranked&startTime=${patchStart}&count=${PER_PLAYER}`,
    );
    for (const id of ids ?? []) {
      if (timeLeft() < 30_000 || added >= MAX_MATCHES) break outer;
      if (seen.has(id)) continue;
      seen.add(id);
      const match = await riot(REGION, `/lol/match/v5/matches/${id}`);
      if (!match) continue;
      // only the current patch, and skip remakes
      if (!match.info.gameVersion.startsWith(patch + '.') || match.info.gameDuration < 300) continue;
      const timeline = await riot(REGION, `/lol/match/v5/matches/${id}/timeline`);
      if (!timeline) continue;
      addToState(state, extract(match, timeline, ctx));
      state.matches++;
      added++;
      if (added % 25 === 0) {
        console.log(`  ${added} new matches (${calls} calls, ${Math.round((Date.now() - started) / 1000)}s)`);
      }
    }
  }
  } finally {
    // save whatever we collected, even if the key expired mid-run

  state.seen = [...seen];
  await fs.mkdir(path.dirname(STATE_FILE), { recursive: true });
  await fs.mkdir(path.dirname(OUT_FILE), { recursive: true });
  await fs.writeFile(STATE_FILE, JSON.stringify(state));
  await fs.writeFile(OUT_FILE, JSON.stringify(summarise(state)));
  console.log(`Done: ${added} new matches, ${state.matches} total for patch ${patch}, ${calls} API calls.`);
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
