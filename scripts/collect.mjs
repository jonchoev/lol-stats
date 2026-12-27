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
//   RATE_SHARE     fraction of the key's rate limit to use (default 0.7), leaving
//                  the rest for player lookups on the website
//   ACTIVE_SHARE   fraction to use while someone has looked a player up on the site in the
//                  last 10 minutes (default 0.2), so lookups don't hit "busy" errors
//   TIERS          comma list from challenger,grandmaster,master,diamond,emerald
//                  (default: all of them, i.e. Emerald+)
//
// Output, per platform (region): src/data/builds/<platform>.json (what the site reads)
// and data/state-<platform>.json (running counts and seen match ids for the current
// patch, so runs add up).

import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadLab, addLab, saveLab } from './lab.mjs';

const KEY = process.env.RIOT_API_KEY;
if (!KEY) {
  console.error('RIOT_API_KEY is not set');
  process.exit(1);
}
const PLATFORM = process.env.PLATFORM ?? 'na1';
const REGION = process.env.REGION ?? 'americas';
const MAX_MS = Number(process.env.MAX_MINUTES ?? 50) * 60_000;
const MAX_MATCHES = Number(process.env.MAX_MATCHES ?? 100_000);
const RATE_SHARE = Number(process.env.RATE_SHARE ?? 0.7);
const ACTIVE_SHARE = Number(process.env.ACTIVE_SHARE ?? 0.2);
const PER_PLAYER = Number(process.env.MATCHES_PER_PLAYER ?? 20);
// In GitHub Actions: commit and push the data every N minutes so the site
// updates during a long run instead of only at the end (0 = off).
const CHECKPOINT_MS = Number(process.env.CHECKPOINT_MINUTES ?? 0) * 60_000;
const TIERS = (process.env.TIERS ?? 'challenger,grandmaster,master,diamond,emerald').split(',');
// Share of sampled players per group, roughly following the real Emerald+ population.
const GROUP_WEIGHTS = { apex: 0.15, diamond: 0.3, emerald: 0.55 };
const QUEUE = 420; // ranked solo/duo
// Arena (queue 1750, 6 teams of 3): placements per champion and augment, for the Arena page.
// Each Arena game costs one call (no timeline), so a share of players also get their
// recent Arena games looked at.
const ARENA_QUEUE = 1750;
const ARENA_SHARE = Number(process.env.ARENA_SHARE ?? 0.35);
const ARENA_STATE = (root) => path.join(root, `data/arena-${PLATFORM}.json`);
const ARENA_OUT = (root) => path.join(root, `src/data/arena/${PLATFORM}.json`);
// ARAM: Mayhem (queue 2400, 5v5 with augments): win rates per champion and augment.
const LAB_STATE = (root) => path.join(root, `data/lab-${PLATFORM}.json`);
const LAB_OUT = (root) => path.join(root, `src/data/lab/${PLATFORM}.json`);

// Riot lists several ARAM: Mayhem queue ids (2400 plus event variants). Which one is live changes,
// so each sampled player is asked about one of them: mostly the one that has found games, sometimes another.
const MAYHEM_QUEUES = [2400, 2401, 2403, 2405, 2450, 3240, 3270, 3280];
function pickMayhemQueue(mayhem) {
  const st = (mayhem.qstats ??= {});
  const best = MAYHEM_QUEUES.filter((q) => st[q]?.[1]).sort((a, b) => st[b][1] / st[b][0] - st[a][1] / st[a][0])[0];
  if (best && Math.random() < 0.8) return best;
  // least tried first
  return [...MAYHEM_QUEUES].sort((a, b) => (st[a]?.[0] ?? 0) - (st[b]?.[0] ?? 0))[0];
}
const MAYHEM_SHARE = Number(process.env.MAYHEM_SHARE ?? 0.35);
const MAYHEM_STATE = (root) => path.join(root, `data/mayhem-${PLATFORM}.json`);
const MAYHEM_OUT = (root) => path.join(root, `src/data/mayhem/${PLATFORM}.json`);
// Optional: send every Riot ID we see to the site's search suggestions.
// IMPORT_TOKEN must match the Cloudflare secret of the same name.
const SITE_URL = process.env.SITE_URL ?? 'https://stats.joniv1.workers.dev';
const IMPORT_TOKEN = process.env.IMPORT_TOKEN;
let nameBuffer = [];
let namesSent = 0;
async function flushNames(force = false) {
  if (!IMPORT_TOKEN || !nameBuffer.length || (!force && nameBuffer.length < 300)) return;
  const players = nameBuffer;
  nameBuffer = [];
  try {
    const res = await fetch(`${SITE_URL}/api/players/import`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-import-token': IMPORT_TOKEN },
      body: JSON.stringify({ platform: PLATFORM, players }),
    });
    if (res.ok) namesSent += players.length;
    else console.log(`Name import failed: ${res.status}`);
  } catch (e) {
    console.log(`Name import failed: ${e.message}`);
  }
}

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const STATE_FILE = path.join(ROOT, `data/state-${PLATFORM}.json`);
const OUT_FILE = path.join(ROOT, `src/data/builds/${PLATFORM}.json`);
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

// The website shares this key. While people are using player lookup, use much less of it.
// /api/activity on the site says when the last lookup happened; ask at most every 30 seconds.
let activity = { checked: 0, active: false };
async function siteActive() {
  if (Date.now() - activity.checked < 30_000) return activity.active;
  activity.checked = Date.now();
  try {
    const res = await fetch(`${SITE_URL}/api/activity`, { signal: AbortSignal.timeout(5000) });
    const { last = 0, now = Date.now() } = await res.json();
    const active = now - last < 10 * 60_000;
    if (active !== activity.active) console.log(active ? 'Site in use: slowing down.' : 'Site idle: back to full speed.');
    activity.active = active;
  } catch {
    // can't tell: keep the last answer
  }
  return activity.active;
}

async function waitForSlot() {
  for (;;) {
    const share = (await siteActive()) ? Math.min(ACTIVE_SHARE, RATE_SHARE) : RATE_SHARE;
    const now = Date.now();
    let wait = 0;
    for (const w of windows) {
      w.hits = w.hits.filter((t) => now - t < w.ms);
      // use only our share of the limit, leaving room for the website
      const cap = Math.max(1, Math.floor(w.limit * share));
      if (w.hits.length >= cap) wait = Math.max(wait, w.ms - (now - w.hits[0]) + 50);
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
    if (s.patch === patch && s.schema === SCHEMA) return s;
    console.log(`Starting fresh counts (patch ${s.patch} -> ${patch}, schema ${s.schema} -> ${SCHEMA}).`);
  } catch {}
  return { patch, schema: SCHEMA, seen: [], matches: 0, champions: {} };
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
    // lane opponent: the enemy in the same position
    const opp = p.teamPosition && match.info.participants.find(
      (q) => q.teamId !== p.teamId && q.teamPosition === p.teamPosition,
    );
    const list = buys[p.participantId] ?? [];
    const starting = list.filter((b) => b.t < 60_000 && !isTrinket(b.id)).map((b) => b.id);
    const finalItems = [0, 1, 2, 3, 4, 5, 6].map((i) => String(p[`item${i}`]));
    if (finalItems.some((id) => supportFamily.has(id)) && !starting.includes('3865')) {
      starting.unshift('3865');
    }
    starting.sort();
    // every finished item in the order it was completed (up to 6), plus boots
    const legendaries = [...new Set(list.filter((b) => isCore(b.id)).map((b) => b.id))].slice(0, 6);
    const core = legendaries.slice(0, 3);
    const bootsBuy = list.find((b) => isBoots(b.id));
    const boots = bootsBuy?.id;
    // full route: boots slotted in where they were bought among the finished items
    const route = list
      .filter((b) => legendaries.includes(b.id) || b === bootsBuy)
      .map((b) => b.id)
      .filter((id, i, all) => all.indexOf(id) === i);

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

    // game length bucket (power spikes), per-game benchmarks (coaching) and jungle start/first gank
    const minutes = match.info.gameDuration / 60;
    const dur = minutes < 20 ? '<20' : minutes < 25 ? '20-25' : minutes < 30 ? '25-30' : minutes < 35 ? '30-35' : '35+';
    const ch = p.challenges ?? {};
    const bm = [
      ((p.totalMinionsKilled ?? 0) + (p.neutralMinionsKilled ?? 0)) / minutes,
      (p.visionScore ?? 0) / minutes,
      p.deaths ?? 0,
      p.kills ?? 0,
      p.assists ?? 0,
      ch.teamDamagePercentage ?? 0,
      ch.killParticipation ?? 0,
      (p.goldEarned ?? 0) / minutes,
    ];
    let jgStart = null, jgGank = null, jgT = null, jgPath = null, jgRt = null;
    if (p.teamPosition === 'JUNGLE') {
      const pos = timeline.info.frames[2]?.participantFrames?.[p.participantId]?.position;
      if (pos) jgStart = pos.y > pos.x ? 'top' : 'bot';
      const steps = [1, 2, 3, 4].map((i) => jgSpot(timeline.info.frames[i]?.participantFrames?.[p.participantId]?.position, p.teamId));
      if (steps.every(Boolean)) jgPath = steps.filter((v, i) => v !== steps[i - 1]).join('>');
      jgRt = jgRoute(timeline.info.frames, p.participantId, p.teamId);
      for (const frame of timeline.info.frames) {
        const ev = frame.events.find((e) => e.type === 'CHAMPION_KILL' &&
          (e.killerId === p.participantId || e.assistingParticipantIds?.includes(p.participantId)));
        if (!ev) continue;
        jgT = Math.round(ev.timestamp / 1000);
        if (ev.timestamp <= 10 * 60_000 && ev.position) {
          const { x, y } = ev.position;
          jgGank = x < 3000 || y > 11800 ? 'TOP' : x > 11800 || y < 3000 ? 'BOTTOM' : Math.abs(x - y) < 2200 ? 'MIDDLE' : 'JUNGLE';
        } else jgGank = 'none';
        break;
      }
      jgGank ??= 'none';
    }

    out.push({
      champ,
      role: p.teamPosition || 'UNKNOWN',
      dur,
      bm,
      jgStart,
      jgGank,
      jgPath,
      jgRoute: jgRt,
      jgT,
      win: p.win,
      starting: starting.length ? starting.join(',') : null,
      core: core.length === 3 ? core.join(',') : null,
      boots: boots ?? null,
      slot4: legendaries[3] ?? null,
      slot5: legendaries[4] ?? null,
      slot6: legendaries[5] ?? null,
      // full routes only once a player finished at least 5 items, to keep them meaningful
      full: legendaries.length >= 5 ? route.join(',') : null,
      runes,
      shards: p.perks?.statPerks
        ? [p.perks.statPerks.offense, p.perks.statPerks.flex, p.perks.statPerks.defense].join('-')
        : null,
      skills: maxOrder.map((s) => 'QWE'[s - 1]).join(''),
      // summoner spells, Flash first
      spells: [p.summoner1Id, p.summoner2Id].filter(Boolean).sort((a, b) => (a === 4 ? -1 : b === 4 ? 1 : a - b)).join(',') || null,
      vs: opp ? byKey[opp.championId] ?? null : null,
      // for the matchup planner (scripts/lab.mjs); not counted by addToState
      pid: p.participantId,
      route,
      // teammates as "ROLE:Champ", for synergy
      with: match.info.participants
        .filter((q) => q !== p && q.teamId === p.teamId && q.teamPosition && byKey[q.championId])
        .map((q) => `${q.teamPosition}:${byKey[q.championId]}`),
    });
  }
  return out;
}


// ---------- jungle route: where the jungler is at 1:00, 2:00, 3:00 and 4:00 ----------
// Positions are put in the blue side's frame (red side is flipped through the map centre), so a route
// reads the same on both sides; the site flips it back for red side.
const JG_SPOTS = [
  ['Blue', 3820, 8000], ['Gromp', 2100, 8450], ['Wolves', 3800, 6500],
  ['Raptors', 6950, 5450], ['Red', 7770, 4050], ['Krugs', 8400, 2700],
];
function jgSpot(pos, teamId) {
  if (!pos) return null;
  let { x, y } = pos;
  if (teamId === 200) { x = 14750 - x; y = 14750 - y; }
  let best = null, bd = 1300 ** 2;
  for (const [name, cx, cy] of JG_SPOTS) {
    for (const [px, py, n] of [[cx, cy, name], [14750 - cx, 14750 - cy, 'Enemy ' + name]]) {
      const d = (x - px) ** 2 + (y - py) ** 2;
      if (d < bd) { bd = d; best = n; }
    }
  }
  if (best) return best;
  if (x + y < 3400) return 'Base';
  if (x < 2000 || y > 12750) return 'Top lane';
  if (y < 2000 || x > 12750) return 'Bot lane';
  if (Math.abs(x - y) < 1300) return 'Mid lane';
  if (Math.abs(x + y - 14750) < 1700) return y > x ? 'Top river' : 'Bot river';
  return x + y < 14750 ? 'Own jungle' : 'Enemy jungle';
}

// ---------- first clear in camp order (Riot timelines have no camp-kill events, so this is inferred) ----------
const CAMPS = { Blue: [3820, 8000], Gromp: [2100, 8450], Wolves: [3800, 6500], Raptors: [6950, 5450], Red: [7770, 4050], Krugs: [8400, 2700] };
const NAMES = Object.keys(CAMPS);
const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function segDist(p, a, b) {
  const [ax, ay] = a, [bx, by] = b, dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
  const t = L ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / L)) : 0;
  return Math.hypot(p[0] - ax - t * dx, p[1] - ay - t * dy);
}
function* perms(arr, n) {
  if (n === 0) { yield []; return; }
  for (let i = 0; i < arr.length; i++) for (const rest of perms(arr.filter((_, j) => j !== i), n - 1)) yield [arr[i], ...rest];
}
// First clear in camp order, from what the timeline has: the camp the jungler stands at 1:00 (first camp),
// jungle CS + position at 2:00 (how far into the clear, and where), and jungle CS at 3:00 (camps in the clear).
// Junglers take short routes, so among orders that fit those, the shortest walk wins.
function jgRoute(frames, pid, teamId) {
  const at = (i) => {
    const f = frames[i]?.participantFrames?.[pid];
    if (!f?.position) return null;
    let { x, y } = f.position;
    if (teamId === 200) { x = 14750 - x; y = 14750 - y; }
    return { p: [x, y], cs: f.jungleMinionsKilled ?? 0 };
  };
  const f1 = at(1), f2 = at(2), f3 = at(3);
  if (!f1 || !f2 || !f3) return null;
  const near = (p) => { const c = NAMES.reduce((a, b) => (d(p, CAMPS[a]) <= d(p, CAMPS[b]) ? a : b)); return d(p, CAMPS[c]) < 1300 ? c : null; };
  const first = near(f1.p);
  if (!first) return null; // invade or level-1 fight: no normal clear
  if (f2.p[0] + f2.p[1] > 15500) return null; // in the enemy half at 2:00
  // standing at a camp at 3:00 means that camp is part of the clear (the last one, still being taken)
  const last = near(f3.p);
  const n = Math.max(2, Math.min(6, Math.round(f3.cs / 4) + (last ? 1 : 0)));
  const k = Math.round(f2.cs / 4); // camps finished by 2:00
  let best = null, bs = Infinity;
  for (const rest of perms(NAMES.filter((x) => x !== first), n - 1)) {
    const seq = [first, ...rest];
    let walk = 0;
    for (let i = 1; i < seq.length; i++) walk += d(CAMPS[seq[i - 1]], CAMPS[seq[i]]);
    let fit = 0;
    if (k >= 1 && k < seq.length) fit = segDist(f2.p, CAMPS[seq[k - 1]], CAMPS[seq[k]]);
    else if (k >= seq.length) fit = d(f2.p, CAMPS[seq[seq.length - 1]]) * 0.5;
    if (last && n > 1) fit += d(f3.p, CAMPS[seq[seq.length - 1]]);
    const s = walk + 3 * fit;
    if (s < bs) { bs = s; best = seq; }
  }
  return best.join('>');
}

const FIELDS = ['dur', 'jgStart', 'jgGank', 'jgPath', 'jgRoute', 'starting', 'core', 'boots', 'runes', 'shards', 'skills', 'spells', 'slot4', 'slot5', 'slot6', 'full', 'vs'];
const SCHEMA = 2; // bump when the extracted fields change, so old counts are reset

// bans count per champion; banMatches = matches since ban tracking began
function addBans(state, match, byKey) {
  state.banMatches = (state.banMatches ?? 0) + 1;
  state.bans ??= {};
  for (const t of match.info.teams ?? []) {
    for (const b of t.bans ?? []) {
      const c = byKey[b.championId];
      if (c) state.bans[c] = (state.bans[c] ?? 0) + 1;
    }
  }
}

function addToState(state, rows) {
  for (const r of rows) {
    const c = (state.champions[r.champ] ??= {});
    const role = (c[r.role] ??= { games: 0, wins: 0 });
    role.games++;
    if (r.win) role.wins++;
    for (const k of FIELDS) {
      if (r[k]) inc((role[k] ??= {}), r[k], r.win);
    }
    for (const t of r.with ?? []) inc((role.with ??= {}), t, r.win);
    if (r.bm) {
      // running sums: all games and wins only
      for (const [key, on] of [['bm', true], ['bmw', r.win]]) {
        if (!on) continue;
        const b = (role[key] ??= { n: 0, s: r.bm.map(() => 0) });
        b.n++;
        r.bm.forEach((v, i) => (b.s[i] += v));
      }
    }
    if (r.jgT != null) { const j = (role.jgT ??= [0, 0]); j[0]++; j[1] += r.jgT; }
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
        core: top(r.core ?? {}, 5, 2),
        slot4: top(r.slot4 ?? {}, 5, 2),
        slot5: top(r.slot5 ?? {}, 5, 2),
        slot6: top(r.slot6 ?? {}, 5, 2),
        full: top(r.full ?? {}, 5, 2),
        starting: top(r.starting ?? {}, 3, 2),
        boots: top(r.boots ?? {}, 3, 2),
        runes: top(r.runes ?? {}, 3, 2),
        shards: top(r.shards ?? {}, 1, 2),
        skills: top(r.skills ?? {}, 2, 2),
        spells: top(r.spells ?? {}, 3, 2),
        // win rate by game length, per-game averages (all games / wins) and jungle openings
        dur: Object.fromEntries(Object.entries(r.dur ?? {}).map(([k, [g, w]]) => [k, [g, w]])),
        bm: r.bm ? { n: r.bm.n, avg: r.bm.s.map((v) => +(v / r.bm.n).toFixed(3)) } : null,
        bmw: r.bmw ? { n: r.bmw.n, avg: r.bmw.s.map((v) => +(v / r.bmw.n).toFixed(3)) } : null,
        jgStart: r.jgStart ? Object.fromEntries(Object.entries(r.jgStart)) : null,
        jgGank: r.jgGank ? Object.fromEntries(Object.entries(r.jgGank)) : null,
        jgPath: r.jgPath ? top(r.jgPath, 6, 3) : null,
        jgRoute: r.jgRoute ? top(r.jgRoute, 6, 3) : null,
        jgT: r.jgT ? Math.round(r.jgT[1] / r.jgT[0]) : null,
        // lane matchups: [opponent, games, wins], for counters and the tier list
        vs: Object.entries(r.vs ?? {})
          .filter(([, [g]]) => g >= 2)
          .sort((a, b) => b[1][0] - a[1][0])
          .map(([k, [g, w]]) => [k, g, w]),
        // teammates: ["ROLE:Champ", games, wins], most common first
        with: Object.entries(r.with ?? {})
          .filter(([, [g]]) => g >= 3)
          .sort((a, b) => b[1][0] - a[1][0])
          .slice(0, 60)
          .map(([k, [g, w]]) => [k, g, w]),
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
    banMatches: state.banMatches ?? 0,
    bans: state.bans ?? {},
    champions,
  };
}

// ---------- Arena ----------
async function loadArena(patch) {
  try {
    const s = JSON.parse(await fs.readFile(ARENA_STATE(ROOT), 'utf8'));
    if (s.patch === patch) return s;
    console.log(`Arena: new patch ${s.patch} -> ${patch}; keeping the old one as the fallback.`);
    // keep the last patch's summary for the site until the new patch has enough games
    return { patch, seen: [], matches: 0, champs: {}, augs: {}, previous: s.matches ? summariseArena(s) : s.older?.matches ? summariseArena(s.older) : s.previous ?? null };
  } catch {}
  return { patch, seen: [], matches: 0, champs: {}, augs: {}, previous: null };
}

// counts: [games, sum of placements, firsts, top-3 finishes]
const addPlace = (obj, key, place) => {
  const e = (obj[key] ??= [0, 0, 0, 0]);
  e[0]++;
  e[1] += place;
  if (place === 1) e[2]++;
  if (place <= 3) e[3]++;
};

function addArena(arena, match, byKey, items = {}) {
  arena.matches++;
  // teams where every member stat ran (each Shardblade gets stronger) vs only some
  const teams = {};
  for (const p of match.info.participants) (teams[p.playerSubteamId] ??= []).push(p);
  for (const t of Object.values(teams)) {
    const n = t.filter((p) => [p.item0, p.item1, p.item2, p.item3, p.item4, p.item5].includes(220012)).length;
    const place = t[0].subteamPlacement || t[0].placement;
    if (place) addPlace((arena.blade ??= {}), n === 0 ? 'none' : n === t.length ? 'team' : 'some', place);
  }
  for (const p of match.info.participants) {
    const champ = byKey[p.championId];
    const place = p.subteamPlacement || p.placement;
    if (!champ || !place) continue;
    const c = (arena.champs[champ] ??= { all: [0, 0, 0, 0], augs: {} });
    addPlace(c, 'all', place);
    for (let i = 1; i <= 6; i++) {
      const a = p[`playerAugment${i}`];
      if (!a) continue;
      addPlace(arena.augs, a, place);
      addPlace(c.augs, a, place);
    }
    // final items: Prismatic (44xxxx) and regular finished items/boots, with placement
    const inv = [p.item0, p.item1, p.item2, p.item3, p.item4, p.item5].filter((id) => id > 0).map(String);
    for (const id of new Set(inv)) {
      const it = items[id];
      if (!it) continue;
      const prism = id.startsWith('44');
      if (id === '220012') continue;
      if (prism) addPlace((c.pris ??= {}), id, place);
      else if ((it.gold?.total ?? 0) >= 1000 || it.tags?.includes('Boots')) addPlace((c.items ??= {}), id, place);
    }
    // stat running: the Shardblade (220012) only appears after 10+ Stat Bonus buys and no other items
    const blade = inv.includes('220012');
    addPlace((c.stat ??= {}), blade ? 'run' : 'no', place);
  }
}

const statOf = ([g, sum, first, top3]) => ({ games: g, avgPlace: +(sum / g).toFixed(3), firstRate: +(first / g).toFixed(4), top3Rate: +(top3 / g).toFixed(4) });
function summariseArena(arena) {
  const champs = {};
  for (const [name, c] of Object.entries(arena.champs)) {
    champs[name] = {
      ...statOf(c.all),
      // best augments on this champion (at least 3 games), by average placement
      augs: Object.entries(c.augs)
        .filter(([, e]) => e[0] >= 3)
        .map(([id, e]) => ({ id: Number(id), ...statOf(e) }))
        .sort((a, b) => a.avgPlace - b.avgPlace)
        .slice(0, 6),
      // every augment taken on this champion: [id, games, average place], for the guide's full tier lists
      allAugs: Object.entries(c.augs).map(([id, e]) => [Number(id), e[0], +(e[1] / e[0]).toFixed(3)]),
      // final items with placement: [id, games, avg place, firsts]
      pris: Object.entries(c.pris ?? {}).map(([id, e]) => [id, e[0], +(e[1] / e[0]).toFixed(3), e[2]]),
      items: Object.entries(c.items ?? {}).filter(([, e]) => e[0] >= 2).map(([id, e]) => [id, e[0], +(e[1] / e[0]).toFixed(3), e[2]]),
      // stat running vs not: [games, avg place]
      stat: c.stat ? Object.fromEntries(Object.entries(c.stat).map(([k, e]) => [k, [e[0], +(e[1] / e[0]).toFixed(3)]])) : null,
    };
  }
  // per augment: the champions it does best on (3+ games), for the augment cards
  const byAug = {};
  for (const [name, c] of Object.entries(arena.champs)) {
    for (const [id, e] of Object.entries(c.augs)) {
      if (e[0] >= 3) (byAug[id] ??= []).push({ champ: name, ...statOf(e) });
    }
  }
  const augs = Object.fromEntries(Object.entries(arena.augs).map(([id, e]) => [id, {
    ...statOf(e),
    champs: (byAug[id] ?? []).sort((a, b) => a.avgPlace - b.avgPlace).slice(0, 5),
    // how many different champions picked it (a one-champion augment shows up as 1)
    pickedBy: Object.values(arena.champs).filter((c) => c.augs[id]).length,
  }]));
  const blade = arena.blade ? Object.fromEntries(Object.entries(arena.blade).map(([k, e]) => [k, [e[0], +(e[1] / e[0]).toFixed(3), e[2]]])) : null;
  return { patch: arena.patch, matches: arena.matches, updated: new Date().toISOString(), champs, augs, blade };
}

// ---------- ARAM: Mayhem ----------
async function loadMayhem(patch) {
  const empty = () => ({ patch, seen: [], matches: 0, champs: {}, augs: {} });
  try {
    const s = JSON.parse(await fs.readFile(MAYHEM_STATE(ROOT), 'utf8'));
    if (s.patch === patch) return s;
    console.log(`Mayhem: new patch ${s.patch} -> ${patch}; keeping the old one as the fallback.`);
    return { ...empty(), previous: s.matches ? summariseMayhem(s) : s.older?.matches ? summariseMayhem(s.older) : s.previous ?? null };
  } catch {}
  return { ...empty(), previous: null };
}

// counts: [games, wins]
const addWin = (obj, key, win) => {
  const e = (obj[key] ??= [0, 0]);
  e[0]++;
  if (win) e[1]++;
};

function addMayhem(mayhem, match, byKey, items = {}) {
  if (match.info.gameDuration < 300) return;
  mayhem.matches++;
  // finished items (no upgrades left, 2000+ gold) and tier-2 boots, from the final inventory
  const isBoots = (id) => items[id]?.tags?.includes('Boots') && items[id]?.from?.includes('1001');
  const isDone = (id) => {
    const it = items[id];
    return it && !it.into?.length && it.gold?.total >= 2000 && !it.tags?.includes('Consumable') && !it.tags?.includes('Trinket');
  };
  for (const p of match.info.participants) {
    const champ = byKey[p.championId];
    if (!champ) continue;
    const c = (mayhem.champs[champ] ??= { all: [0, 0], augs: {} });
    addWin(c, 'all', p.win);
    for (let i = 1; i <= 6; i++) {
      const a = p[`playerAugment${i}`];
      if (!a) continue;
      addWin(mayhem.augs, a, p.win);
      addWin(c.augs, a, p.win);
    }
    const inv = [0, 1, 2, 3, 4, 5].map((i) => String(p[`item${i}`]));
    for (const id of new Set(inv)) {
      if (isBoots(id)) addWin((c.boots ??= {}), id, p.win);
      else if (isDone(id)) addWin((c.items ??= {}), id, p.win);
    }
    const sp = [p.summoner1Id, p.summoner2Id].filter(Boolean).sort((a, b) => (a === 4 ? -1 : b === 4 ? 1 : a - b)).join(',');
    if (sp) addWin((c.spells ??= {}), sp, p.win);
  }
}

const winOf = ([g, w]) => ({ games: g, winRate: +(w / g).toFixed(4) });
function summariseMayhem(mayhem) {
  const champs = {};
  const byAug = {};
  for (const [name, c] of Object.entries(mayhem.champs)) {
    const list = (o, min, n) => Object.entries(o ?? {})
      .filter(([, e]) => e[0] >= min)
      .sort((a, b) => b[1][0] - a[1][0])
      .slice(0, n)
      .map(([id, e]) => ({ id, ...winOf(e) }));
    champs[name] = {
      ...winOf(c.all),
      augs: Object.entries(c.augs)
        .filter(([, e]) => e[0] >= 3)
        .map(([id, e]) => ({ id: Number(id), ...winOf(e) }))
        .sort((a, b) => b.winRate - a.winRate || b.games - a.games)
        .slice(0, 6),
      // for the champion guide: every augment seen twice or more, items, boots, summoner spells
      allAugs: Object.entries(c.augs).filter(([, e]) => e[0] >= 2).map(([id, e]) => [Number(id), e[0], e[1]]),
      items: list(c.items, 2, 14),
      boots: list(c.boots, 2, 4),
      spells: list(c.spells, 2, 4),
    };
    for (const [id, e] of Object.entries(c.augs)) if (e[0] >= 3) (byAug[id] ??= []).push({ champ: name, ...winOf(e) });
  }
  const augs = Object.fromEntries(Object.entries(mayhem.augs).map(([id, e]) => [id, {
    ...winOf(e),
    champs: (byAug[id] ?? []).sort((a, b) => b.winRate - a.winRate || b.games - a.games).slice(0, 5),
  }]));
  return { patch: mayhem.patch, matches: mayhem.matches, updated: new Date().toISOString(), champs, augs };
}

// ---------- player sampling ----------
const shuffle = (a) => {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

function playerSampler() {
  const apexTiers = TIERS.filter((t) => ['challenger', 'grandmaster', 'master'].includes(t));
  const groups = Object.entries(GROUP_WEIGHTS).filter(([g]) =>
    g === 'apex' ? apexTiers.length > 0 : TIERS.includes(g),
  );
  const pools = Object.fromEntries(groups.map(([g]) => [g, []]));
  const exhausted = new Set();
  const maxPage = {}; // per tier+division, shrinks when we hit an empty page
  const seenPlayers = new Set();

  async function refill(group) {
    if (group === 'apex') {
      if (exhausted.has('apex')) return;
      for (const tier of apexTiers) {
        const league = await riot(PLATFORM, `/lol/league/v4/${tier}leagues/by-queue/RANKED_SOLO_5x5`);
        for (const e of league?.entries ?? []) if (e.puuid) pools.apex.push(e.puuid);
        console.log(`${tier}: ${league?.entries?.length ?? 0} players`);
      }
      shuffle(pools.apex);
      exhausted.add('apex'); // apex lists are fetched once per run
      return;
    }
    // Diamond / Emerald: a random page from a random division (205 players a page)
    const tier = group.toUpperCase();
    const div = ['I', 'II', 'III', 'IV'][Math.floor(Math.random() * 4)];
    const k = tier + div;
    for (let tries = 0; tries < 4; tries++) {
      const max = (maxPage[k] ??= 100);
      const page = 1 + Math.floor(Math.random() * max);
      const entries = await riot(PLATFORM, `/lol/league/v4/entries/RANKED_SOLO_5x5/${tier}/${div}?page=${page}`);
      if (entries?.length) {
        console.log(`${tier} ${div} page ${page}: ${entries.length} players`);
        for (const e of entries) if (e.puuid) pools[group].push(e.puuid);
        shuffle(pools[group]);
        return;
      }
      maxPage[k] = Math.max(1, page - 1);
    }
  }

  return async function next() {
    for (let guard = 0; guard < 50; guard++) {
      const live = groups.filter(([g]) => pools[g].length || !exhausted.has(g));
      if (!live.length) return null;
      const total = live.reduce((t, [, w]) => t + w, 0);
      let roll = Math.random() * total;
      const [group] = live.find(([, w]) => (roll -= w) <= 0) ?? live[live.length - 1];
      if (!pools[group].length) await refill(group);
      const puuid = pools[group].pop();
      if (puuid && !seenPlayers.has(puuid)) {
        seenPlayers.add(puuid);
        return puuid;
      }
    }
    return null;
  };
}

// ---------- main ----------
async function main() {
  const ctx = await ddragon();
  const patch = ctx.version.split('.').slice(0, 2).join('.'); // "16.24"
  const state = await loadState(patch);
  const seen = new Set(state.seen);
  const arena = await loadArena(patch);
  const arenaSeen = new Set(arena.seen);
  const mayhem = await loadMayhem(patch);
  const mayhemSeen = new Set(mayhem.seen);
  const lab = await loadLab(LAB_STATE(ROOT), patch);
  console.log(`Patch ${patch}. Already have ${state.matches} matches.`);

  // 1. players, sampled lazily across tiers
  const nextPlayer = playerSampler();
  // 2. matches
  const patchStart = Math.floor(Date.now() / 1000) - 16 * 86400; // patches last ~2 weeks
  let added = 0;
  const save = async () => {

  state.seen = [...seen];
  await fs.mkdir(path.dirname(STATE_FILE), { recursive: true });
  await fs.mkdir(path.dirname(OUT_FILE), { recursive: true });
  await fs.writeFile(STATE_FILE, JSON.stringify(state));
  await fs.writeFile(OUT_FILE, JSON.stringify(summarise(state)));
  arena.seen = [...arenaSeen];
  await fs.mkdir(path.dirname(ARENA_OUT(ROOT)), { recursive: true });
  await fs.writeFile(ARENA_STATE(ROOT), JSON.stringify(arena));
  await fs.writeFile(ARENA_OUT(ROOT), JSON.stringify({
    region: PLATFORM,
    current: summariseArena(arena),
    previous: arena.previous ?? (arena.older?.matches ? summariseArena(arena.older) : null),
  }));
  await fs.mkdir(path.dirname(LAB_OUT(ROOT)), { recursive: true });
  await saveLab(lab, LAB_STATE(ROOT), LAB_OUT(ROOT), PLATFORM);
  mayhem.seen = [...mayhemSeen];
  await fs.mkdir(path.dirname(MAYHEM_OUT(ROOT)), { recursive: true });
  await fs.writeFile(MAYHEM_STATE(ROOT), JSON.stringify(mayhem));
  await fs.writeFile(MAYHEM_OUT(ROOT), JSON.stringify({
    region: PLATFORM,
    current: summariseMayhem(mayhem),
    previous: mayhem.previous ?? (mayhem.older?.matches ? summariseMayhem(mayhem.older) : null),
  }));
  };
  // GitHub sends SIGTERM when a job is cancelled or times out: save before exiting
  process.on('SIGTERM', async () => {
    console.log('Stopping early; saving data.');
    await save();
    process.exit(0);
  });
  let lastCheckpoint = Date.now();
  const checkpoint = async () => {
    if (!CHECKPOINT_MS || Date.now() - lastCheckpoint < CHECKPOINT_MS) return;
    lastCheckpoint = Date.now();
    await save();
    const git = (...a) => execFileSync('git', a, { cwd: ROOT, stdio: 'pipe' }).toString();
    try {
      git('add', 'data', 'src/data');
      if (!git('diff', '--cached', '--name-only').trim()) return;
      git('commit', '-m', `Update builds data (${state.matches} matches)`);
      git('pull', '--rebase', '-q');
      git('push', '-q');
      console.log(`Checkpoint pushed: ${state.matches} matches, ${arena.matches} Arena, ${mayhem.matches} Mayhem games.`);
    } catch (e) {
      console.log(`Checkpoint push failed: ${e.message.split('\n')[0]}`);
    }
  };
  try {
  outer: for (;;) {
    await checkpoint();
    if (timeLeft() < 60_000 || added >= MAX_MATCHES) break;
    const puuid = await nextPlayer();
    if (!puuid) break;
    if (Math.random() < ARENA_SHARE) {
      const arenaIds = await riot(REGION, `/lol/match/v5/matches/by-puuid/${puuid}/ids?queue=${ARENA_QUEUE}&startTime=${patchStart}&count=5`);
      for (const id of arenaIds ?? []) {
        if (arenaSeen.has(id) || timeLeft() < 30_000) continue;
        arenaSeen.add(id);
        const m = await riot(REGION, `/lol/match/v5/matches/${id}`);
        const v = m?.info?.gameVersion?.split('.').slice(0, 2).join('.');
        if (v === patch) addArena(arena, m, ctx.byKey, ctx.items);
        // early in a patch (or if Arena is out of rotation), keep last patch's games as a fallback
        else if (v && arena.matches < 300 && !arena.previous) {
          arena.older ??= { patch: v, matches: 0, champs: {}, augs: {} };
          if (arena.older.patch === v) addArena(arena.older, m, ctx.byKey, ctx.items);
        }
      }
    }
    if (Math.random() < MAYHEM_SHARE) {
      const mq = pickMayhemQueue(mayhem);
      const mIds = await riot(REGION, `/lol/match/v5/matches/by-puuid/${puuid}/ids?queue=${mq}&startTime=${patchStart}&count=5`);
      const qs = (mayhem.qstats[mq] ??= [0, 0]);
      qs[0]++;
      if (mIds?.length) qs[1]++;
      for (const id of mIds ?? []) {
        if (mayhemSeen.has(id) || timeLeft() < 30_000) continue;
        mayhemSeen.add(id);
        const m = await riot(REGION, `/lol/match/v5/matches/${id}`);
        const v = m?.info?.gameVersion?.split('.').slice(0, 2).join('.');
        if (v === patch) addMayhem(mayhem, m, ctx.byKey, ctx.items);
        else if (v && mayhem.matches < 300 && !mayhem.previous) {
          mayhem.older ??= { patch: v, matches: 0, champs: {}, augs: {} };
          if (mayhem.older.patch === v) addMayhem(mayhem.older, m, ctx.byKey, ctx.items);
        }
      }
    }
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
      for (const p of match.info.participants) {
        if (p.riotIdGameName && p.riotIdTagline) nameBuffer.push({ name: p.riotIdGameName, tag: p.riotIdTagline, icon: p.profileIcon });
      }
      await flushNames();
      // only the current patch, and skip remakes
      if (!match.info.gameVersion.startsWith(patch + '.') || match.info.gameDuration < 300) continue;
      const timeline = await riot(REGION, `/lol/match/v5/matches/${id}/timeline`);
      if (!timeline) continue;
      const rows = extract(match, timeline, ctx);
      addToState(state, rows);
      addLab(lab, match, rows, ctx.byKey);
      addBans(state, match, ctx.byKey);
      state.matches++;
      added++;
      if (added % 25 === 0) {
        console.log(`  ${added} new matches (${calls} calls, ${Math.round((Date.now() - started) / 1000)}s)`);
      }
    }
  }
  } finally {
    await flushNames(true);
    if (IMPORT_TOKEN) console.log(`Sent ${namesSent} Riot IDs to the search suggestions.`);
    await save();
  console.log(`Done: ${added} new matches, ${state.matches} total for patch ${patch}, ${arena.matches} Arena games, ${calls} API calls.`);
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
