#!/usr/bin/env node
// Pro play builds: every player's champion, items, runes and spells from recent
// professional games (LCK, LPL, LEC, LCS, LCP, CBLOL and international events).
// Tournament games aren't in the public Riot API, so this reads Leaguepedia's
// Cargo API (lol.fandom.com, data under CC BY-SA 3.0).
//
// Usage: node scripts/pro-play.mjs
// Env:  DAYS  how far back to look (default 200)
// Output: src/data/pro/play.json

import fs from 'node:fs/promises';
import path from 'node:path';
import { rawStats, scorePlayers } from '../worker/score.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const OUT = path.join(ROOT, 'src/data/pro/play.json');
const DAYS = Number(process.env.DAYS ?? 200);
const UA = 'lol-stats-site-build (github.com/jonchoev/lol-stats)';
const API = 'https://lol.fandom.com/api.php';
const DD = 'https://ddragon.leagueoflegends.com';

// Leaguepedia league name -> short label shown on the site
export const LEAGUES = {
  'LoL Champions Korea': 'LCK',
  'Tencent LoL Pro League': 'LPL',
  'LoL EMEA Championship': 'LEC',
  'League of Legends Championship Series': 'LCS',
  'League of Legends Championship Pacific': 'LCP',
  'Circuit Brazilian League of Legends': 'CBLOL',
  'World Championship': 'Worlds',
  'Mid-Season Invitational': 'MSI',
  'First Stand': 'First Stand',
};
const SHARD_IDS = {
  'Health Scaling': 5001, 'Attack Speed': 5005, 'Ability Haste': 5007, 'Adaptive Force': 5008,
  'Move Speed': 5010, Health: 5011, 'Tenacity and Slow Resist': 5013,
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function getJson(url, tries = 5) {
  for (let i = 0; ; i++) {
    const r = await fetch(url, { headers: { 'user-agent': UA } });
    if (r.ok) {
      const d = await r.json();
      // Leaguepedia reports rate limiting inside a 200 response
      if (d.error?.code === 'ratelimited' && i < tries) { await sleep(15_000 * (i + 1)); continue; }
      if (d.error) throw new Error(`${d.error.code}: ${d.error.info}`);
      return d;
    }
    if (i >= tries) throw new Error(`${r.status} ${url}`);
    await sleep(5_000 * (i + 1));
  }
}
export async function cargo(params) {
  const u = new URL(API);
  u.search = new URLSearchParams({ action: 'cargoquery', format: 'json', ...params }).toString();
  const d = await getJson(u);
  return (d.cargoquery ?? []).map((x) => x.title);
}
/** Page through a Cargo query, 500 rows at a time, politely. */
export async function cargoAll(params) {
  const out = [];
  for (let offset = 0; ; offset += 500) {
    const rows = await cargo({ ...params, limit: '500', offset: String(offset) });
    out.push(...rows);
    if (rows.length < 500) return out;
    await sleep(1500);
  }
}

/** Name -> id lookups from Data Dragon, so the site can show icons. */
export async function lookups() {
  const v = (await getJson(`${DD}/api/versions.json`))[0];
  const [champs, items, runes, spells] = await Promise.all([
    getJson(`${DD}/cdn/${v}/data/en_US/champion.json`),
    getJson(`${DD}/cdn/${v}/data/en_US/item.json`),
    getJson(`${DD}/cdn/${v}/data/en_US/runesReforged.json`),
    getJson(`${DD}/cdn/${v}/data/en_US/summoner.json`),
  ]);
  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const champ = new Map(Object.values(champs.data).flatMap((c) => [[norm(c.name), c.id], [norm(c.id), c.id]]));
  const item = new Map();
  // prefer real Summoner's Rift ids (4 digits) when names repeat across modes
  for (const [id, i] of Object.entries(items.data).sort((a, b) => a[0].length - b[0].length)) {
    if (!item.has(norm(i.name))) item.set(norm(i.name), Number(id));
  }
  const rune = new Map(), tree = new Map();
  for (const t of runes) for (const s of t.slots) for (const r of s.runes) { rune.set(norm(r.name), r.id); tree.set(r.id, t.id); }
  // skip the legacy "_Jade" copies (old art, same names)
  const spell = new Map(Object.entries(spells.data).filter(([id]) => !/_Jade$/.test(id)).map(([, s]) => [norm(s.name), s.key]));
  return { v, norm, champ, item, rune, tree, spell };
}

const num = (v) => (v === '' || v == null || isNaN(Number(v)) ? null : Number(v));

async function main() {
  const L = await lookups();
  const since = new Date(Date.now() - DAYS * 864e5).toISOString().slice(0, 10);
  const leagueList = Object.keys(LEAGUES).map((l) => `'${l}'`).join(',');
  const rows = await cargoAll({
    tables: 'ScoreboardPlayers=SP,ScoreboardGames=SG,Tournaments=T',
    join_on: 'SP.GameId=SG.GameId,SG.OverviewPage=T.OverviewPage',
    fields: [
      'SP.Link=Player', 'SP.Team=Team', 'SP.Champion=Champion', 'SP.Role=Role', 'SP.Kills=K', 'SP.Deaths=D', 'SP.Assists=A',
      'SP.Items=Items', 'SP.Trinket=Trinket', 'SP.Runes=Runes', 'SP.SummonerSpells=Spells', 'SP.PlayerWin=Win',
      'SP.GameId=Game', 'SP.DateTime_UTC=Date', 'SP.CS=CS', 'SP.DamageToChampions=Dmg', 'SP.VisionScore=Vis', 'SP.Gold=Gold', 'SG.Gamelength_Number=Len', 'SG.Patch=Patch', 'SG.Team1=Team1', 'SG.Team2=Team2', 'T.League=League', 'T.Name=Tournament',
    ].join(','),
    where: `T.League IN (${leagueList}) AND SP.DateTime_UTC >= '${since}'`,
    order_by: 'SP.DateTime_UTC DESC',
  });
  console.log(`${rows.length} player rows since ${since}`);

  const missing = new Set();
  const look = (map, name, what) => {
    if (!name) return null;
    const id = map.get(L.norm(name));
    if (id == null) missing.add(`${what}: ${name}`);
    return id ?? null;
  };
  const ROLE = { Top: 'TOP', Jungle: 'JUNGLE', Mid: 'MIDDLE', Bot: 'BOTTOM', Support: 'UTILITY' };
  // games once (date, patch, league, teams), players point at them by index
  const games = [], gameIdx = new Map(), players = [];
  for (const r of rows) {
    const c = look(L.champ, r.Champion, 'champion');
    if (!c) continue;
    const runeNames = (r.Runes ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const ru = runeNames.slice(0, 6).map((n) => look(L.rune, n, 'rune')).filter(Boolean);
    const sh = runeNames.slice(6).map((n) => SHARD_IDS[n] ?? null).filter(Boolean);
    const items = (r.Items ?? '').split(';').map((s) => s.trim()).filter(Boolean).map((n) => look(L.item, n, 'item') ?? n);
    if (!gameIdx.has(r.Game)) {
      gameIdx.set(r.Game, games.length);
      games.push({ d: r.Date?.slice(0, 16), p: r.Patch || null, l: LEAGUES[r.League] ?? r.League, t: r.Tournament, a: r.Team1, b: r.Team2 });
    }
    players.push({
      g: gameIdx.get(r.Game), pl: r.Player, tm: r.Team,
      c, r: ROLE[r.Role] ?? r.Role, k: Number(r.K) || 0, de: Number(r.D) || 0, a: Number(r.A) || 0, w: r.Win === 'Yes' ? 1 : 0,
      it: items, tr: look(L.item, r.Trinket, 'item'), ru, sh,
      sp: (r.Spells ?? '').split(',').map((s) => look(L.spell, s.trim(), 'spell')).filter(Boolean),
      cs: num(r.CS), dmg: num(r.Dmg), vis: num(r.Vis), gold: num(r.Gold), len: Number(r.Len) || null,
    });
  }
  // kill participation, score and place within each game, the same way Player Lookup scores a match
  const byGame = new Map();
  for (const p of players) (byGame.get(p.g) ?? byGame.set(p.g, []).get(p.g)).push(p);
  for (const ps of byGame.values()) {
    const minutes = Math.max(1, ps[0].len ?? 30);
    const teamKills = (tm) => ps.filter((x) => x.tm === tm).reduce((a, x) => a + x.k, 0);
    const scored = ps.map((p) => {
      const tk = teamKills(p.tm);
      p.kp = tk ? Math.round(((p.k + p.a) / tk) * 100) / 100 : 0;
      const raw = rawStats({ kills: p.k, deaths: p.de, assists: p.a, totalDamageDealtToChampions: p.dmg ?? 0, goldEarned: p.gold ?? 0,
        totalMinionsKilled: p.cs ?? 0, neutralMinionsKilled: 0, visionScore: p.vis ?? 0, teamPosition: p.r, totalDamageTaken: 0, damageSelfMitigated: 0 }, p.kp, minutes);
      return { p, win: !!p.w, raw };
    });
    if (ps.length === 10 && ps.every((p) => p.dmg != null)) {
      scorePlayers(scored);
      for (const x of scored) { x.p.sc = x.score; x.p.pc = x.place; if (x.badge) x.p.bd = x.badge; }
    }
    for (const p of ps) { p.dur = p.len ? Math.round(p.len * 60) : null; delete p.len; delete p.gold; }
  }
  if (missing.size) console.log(`Unmatched names (shown as text): ${[...missing].slice(0, 30).join(' | ')}`);
  await fs.mkdir(path.dirname(OUT), { recursive: true });
  await fs.writeFile(OUT, JSON.stringify({ updated: new Date().toISOString(), since, source: 'Leaguepedia', games, players }));
  console.log(`Wrote ${games.length} games, ${players.length} player rows to ${path.relative(ROOT, OUT)}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e); process.exit(1); });
