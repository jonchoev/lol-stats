#!/usr/bin/env node
// Pros' solo queue builds: recent ranked solo/duo games of current pro players.
// The player list comes from recent pro games (src/data/pro/play.json, made by
// pro-play.mjs) and their solo queue accounts from Leaguepedia. Games come from
// the Riot API: Korean server (KR, routed via asia) and North America (NA1, via americas).
//
// Usage: RIOT_API_KEY=... node scripts/pro-soloq.mjs
// Env:
//   RIOT_API_KEY  required (never commit it)
//   MAX_MINUTES   stop after this long (default 40)
//   DAYS          keep games from this many days (default 21)
//   PER_PLAYER    newest games kept per pro (default 20)
//   NA_SHARE      share of the americas rate limit to use, which the builds collector
//                 also uses (default 0.3); asia is used only by this script (0.8)
// Output: src/data/pro/soloq.json (site) and data/pro-soloq-state.json (account cache)

import fs from 'node:fs/promises';
import path from 'node:path';
import { cargo, lookups, LEAGUES } from './pro-play.mjs';
import { scoreMatch } from '../worker/score.js';

const KEY = process.env.RIOT_API_KEY;
if (!KEY) { console.error('RIOT_API_KEY is not set'); process.exit(1); }
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const OUT = path.join(ROOT, 'src/data/pro/soloq.json');
const STATE = path.join(ROOT, 'data/pro-soloq-state.json');
const PLAY = path.join(ROOT, 'src/data/pro/play.json');
const MAX_MS = Number(process.env.MAX_MINUTES ?? 40) * 60_000;
const DAYS = Number(process.env.DAYS ?? 21);
const PER_PLAYER = Number(process.env.PER_PLAYER ?? 20);
const START = Date.now();

// the same match line as Player Lookup: CS, damage, vision, kill participation, score and place
function matchStats(info, me) {
  const sc = scoreMatch(info)[me.puuid] ?? {};
  const teamKills = info.participants.filter((x) => x.teamId === me.teamId).reduce((a, x) => a + x.kills, 0);
  return {
    cs: (me.totalMinionsKilled ?? 0) + (me.neutralMinionsKilled ?? 0), dmg: me.totalDamageDealtToChampions ?? 0, vis: me.visionScore ?? 0,
    kp: teamKills ? Math.round(((me.kills + me.assists) / teamKills) * 100) / 100 : 0,
    sc: sc.score ?? null, pc: sc.place ?? null, bd: sc.badge ?? null,
  };
}
const timeUp = () => Date.now() - START > MAX_MS;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Which server to look at for each league's players
const SERVERS = {
  KR: { platform: 'kr', region: 'asia', share: 0.8 },
  NA: { platform: 'na1', region: 'americas', share: Number(process.env.NA_SHARE ?? 0.3) },
};
const LEAGUE_SERVERS = { LCK: ['KR'], LPL: ['KR'], LCP: ['KR'], LCS: ['NA'], LEC: [], CBLOL: [] };

// Simple limiter per routing host: dev keys allow 20 calls/s and 100 per 2 minutes.
const windows = {};
async function riot(host, share, p) {
  const w = (windows[host] ??= []);
  const cap = Math.max(1, Math.floor(100 * share));
  for (;;) {
    const now = Date.now();
    while (w.length && now - w[0] > 121_000) w.shift();
    if (w.length < cap) break;
    await sleep(121_000 - (now - w[0]) + 50);
  }
  w.push(Date.now());
  const r = await fetch(`https://${host}.api.riotgames.com${p}`, { headers: { 'X-Riot-Token': KEY } });
  if (r.status === 429) { await sleep((Number(r.headers.get('retry-after')) || 10) * 1000); return riot(host, share, p); }
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`${r.status} ${host}${p}`);
  return r.json();
}

/** Build path (purchases, with undos removed) and skill order from a match timeline. */
const SLOT = ['', 'Q', 'W', 'E', 'R'];
function fromTimeline(tl, puuid, skipItems) {
  const pid = (tl?.info?.participants ?? []).find((p) => p.puuid === puuid)?.participantId
    ?? (tl?.metadata?.participants ?? []).indexOf(puuid) + 1;
  if (!pid) return null;
  const buys = [];
  let skills = '';
  for (const f of tl.info.frames ?? []) {
    for (const e of f.events ?? []) {
      if (e.participantId !== pid) continue;
      if (e.type === 'ITEM_PURCHASED' && !skipItems.has(e.itemId)) buys.push([Math.round(e.timestamp / 1000), e.itemId]);
      else if (e.type === 'ITEM_UNDO' && e.beforeId) {
        const i = buys.findLastIndex((b) => b[1] === e.beforeId);
        if (i >= 0) buys.splice(i, 1);
      } else if (e.type === 'SKILL_LEVEL_UP' && e.levelUpType === 'NORMAL') skills += SLOT[e.skillSlot] ?? '';
    }
  }
  return { b: buys, sk: skills };
}

/** "'''KR:''' Hide on bush#KR1<br>'''NA:''' ..." -> { KR: ['Hide on bush#KR1'], NA: [...] } */
function parseIds(s) {
  const out = {};
  const text = (s ?? '').replace(/<br\s*\/?>/gi, '\n').replace(/'''/g, '');
  let cur = null;
  for (const part of text.split(/\n|(?=\b[A-Z]{2,4}:)/)) {
    const m = /^\s*([A-Z]{2,4}):\s*(.*)$/.exec(part);
    if (m) { cur = m[1]; if (m[2].trim()) (out[cur] ??= []).push(m[2].trim()); }
    else if (cur && part.trim()) (out[cur] ??= []).push(part.trim());
  }
  for (const k of Object.keys(out)) out[k] = out[k].filter((x) => /^[^#]{3,16}#[^#\s]{2,5}$/.test(x.replace(/\s+#/, '#'))).map((x) => x.replace(/\s+#/, '#'));
  return out;
}

async function main() {
  const L = await lookups();
  // potions, wards and trinkets are left out of build paths
  const itemData = (await (await fetch(`https://ddragon.leagueoflegends.com/cdn/${L.v}/data/en_US/item.json`)).json()).data;
  const skipItems = new Set(Object.entries(itemData).filter(([, i]) => i.tags?.some((t) => t === 'Consumable' || t === 'Trinket')).map(([id]) => Number(id)));
  const play = JSON.parse(await fs.readFile(PLAY, 'utf8'));
  const state = JSON.parse(await fs.readFile(STATE, 'utf8').catch(() => '{"accounts":{}}'));
  const old = JSON.parse(await fs.readFile(OUT, 'utf8').catch(() => '{"pros":[],"games":[]}'));

  // Pros who played in a major league in the last 120 days, with their latest team and role
  const cutoff = new Date(Date.now() - 120 * 864e5).toISOString();
  const pros = new Map();
  for (const p of play.players) {
    const g = play.games[p.g];
    if (g.d < cutoff.slice(0, 16) || !LEAGUE_SERVERS[g.l]?.length || pros.has(p.pl)) continue;
    pros.set(p.pl, { pl: p.pl, tm: p.tm, r: p.r, l: g.l });
  }
  console.log(`${pros.size} recent pros in leagues we can look up`);

  // Their solo queue accounts from Leaguepedia, 40 names per query
  const names = [...pros.keys()];
  for (let i = 0; i < names.length; i += 40) {
    const batch = names.slice(i, i + 40).map((n) => `'${n.replace(/'/g, "\\'")}'`).join(',');
    const rows = await cargo({ tables: 'Players', fields: 'OverviewPage,SoloqueueIds', where: `OverviewPage IN (${batch})`, limit: '500' });
    for (const r of rows) if (pros.has(r.OverviewPage)) pros.get(r.OverviewPage).ids = parseIds(r.SoloqueueIds);
    await sleep(1500);
  }

  const keep = new Date(Date.now() - DAYS * 864e5).getTime();
  const seen = new Set(old.games.map((g) => g.m));
  const games = old.games.filter((g) => g.t >= keep);
  let added = 0, accounts = 0;
  const list = [...pros.values()].sort(() => Math.random() - 0.5); // fair share if time runs out
  for (const pro of list) {
    if (timeUp()) { console.log('Time is up'); break; }
    for (const server of LEAGUE_SERVERS[pro.l]) {
      const sv = SERVERS[server];
      for (const rid of (pro.ids?.[server] ?? []).slice(0, 2)) {
        if (timeUp()) break;
        const key = `${server}:${rid}`;
        let acct = state.accounts[key];
        if (!acct || Date.now() - (acct.at ?? 0) > 7 * 864e5) {
          const [name, tag] = rid.split('#');
          const a = await riot(sv.region, sv.share, `/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(name)}/${encodeURIComponent(tag)}`).catch(() => null);
          acct = state.accounts[key] = { puuid: a?.puuid ?? null, at: Date.now() };
        }
        if (!acct.puuid) continue;
        accounts++;
        // older games of this account without match stats yet (CS, damage, vision, KP, score)
        for (const g of games) {
          if (g.pl !== pro.pl || g.s !== server || g.cs != null || (g.ns ?? 0) >= 2 || timeUp()) continue;
          const match = await riot(sv.region, sv.share, `/lol/match/v5/matches/${g.m}`).catch(() => null);
          const me = match?.info?.participants?.find((x) => x.puuid === acct.puuid);
          if (me) Object.assign(g, matchStats(match.info, me));
          else if (match?.info) g.ns = (g.ns ?? 0) + 1; // another of this pro's accounts played it
        }
        // older games of this account without a build path yet
        for (const g of games) {
          if (g.pl !== pro.pl || g.s !== server || g.b || (g.nt ?? 0) >= 2 || timeUp()) continue;
          const tl = await riot(sv.region, sv.share, `/lol/match/v5/matches/${g.m}/timeline`).catch(() => null);
          const x = tl && fromTimeline(tl, acct.puuid, skipItems);
          if (x?.b.length) Object.assign(g, x);
          else if (tl?.info?.participants?.length) g.nt = (g.nt ?? 0) + 1; // another of this pro's accounts; try again with that one
        }
        const ids = await riot(sv.region, sv.share, `/lol/match/v5/matches/by-puuid/${acct.puuid}/ids?queue=420&count=${PER_PLAYER}&startTime=${Math.floor(keep / 1000)}`).catch(() => []);
        for (const m of ids ?? []) {
          if (seen.has(m) || timeUp()) continue;
          seen.add(m);
          const match = await riot(sv.region, sv.share, `/lol/match/v5/matches/${m}`).catch(() => null);
          const me = match?.info?.participants?.find((x) => x.puuid === acct.puuid);
          if (!me) continue;
          const tl = await riot(sv.region, sv.share, `/lol/match/v5/matches/${m}/timeline`).catch(() => null);
          const path = tl ? fromTimeline(tl, acct.puuid, skipItems) : null;
          const opp = match.info.participants.find((x) => x.teamId !== me.teamId && x.teamPosition === me.teamPosition && me.teamPosition);
          const perks = me.perks?.styles ?? [];
          const ver = (match.info.gameVersion ?? '').split('.');
          games.push({
            m, t: match.info.gameStartTimestamp ?? match.info.gameCreation, s: server, pl: pro.pl,
            p: ver.length > 1 ? `${Number(ver[0]) + (Number(ver[0]) < 20 ? 10 : 0)}.${ver[1]}` : null,
            c: me.championName === 'FiddleSticks' ? 'Fiddlesticks' : me.championName, r: me.teamPosition || null,
            vs: opp?.championName ?? null, k: me.kills, de: me.deaths, a: me.assists, w: me.win ? 1 : 0,
            it: [me.item0, me.item1, me.item2, me.item3, me.item4, me.item5].filter(Boolean), tr: me.item6 || null,
            ru: perks.flatMap((st) => st.selections.map((x) => x.perk)),
            sh: [me.perks?.statPerks?.offense, me.perks?.statPerks?.flex, me.perks?.statPerks?.defense].filter(Boolean),
            sp: [me.summoner1Id, me.summoner2Id].map(String), dur: match.info.gameDuration,
            ...matchStats(match.info, me),
            ...(path ?? {}),
          });
          added++;
        }
      }
    }
  }
  // newest first, at most PER_PLAYER per pro
  games.sort((a, b) => b.t - a.t);
  const per = {};
  const kept = games.filter((g) => (per[g.pl] = (per[g.pl] ?? 0) + 1) <= PER_PLAYER);
  const prosOut = [...pros.values()].filter((p) => per[p.pl]).map(({ pl, tm, r, l }) => ({ pl, tm, r, l }));
  await fs.mkdir(path.dirname(OUT), { recursive: true });
  await fs.mkdir(path.dirname(STATE), { recursive: true });
  await fs.writeFile(OUT, JSON.stringify({ updated: new Date().toISOString(), days: DAYS, pros: prosOut, games: kept }));
  await fs.writeFile(STATE, JSON.stringify(state));
  console.log(`${accounts} accounts checked, ${added} new games, ${kept.length} kept for ${prosOut.length} pros`);
}

main().catch((e) => { console.error(e); process.exit(1); });
