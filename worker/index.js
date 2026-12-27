// Cloudflare Worker: serves the static site, plus a small API for player lookup.
// The Riot key lives in a Cloudflare secret named RIOT_API_KEY, never in code.
//
// GET /api/player?riotId=Name%23TAG&platform=na1
//   -> { account, summoner, ranked, matches[] } trimmed to what the page shows.
//
// GET /api/activity  -> { last } time of the last player lookup (the build collector slows down after one)
//
// POST /api/discord  -> Discord bot slash commands (worker/discord.js)
//
// GET /api/matches?puuid=...&platform=na1&filter=ranked | 420 | 450,2400 ...
//   -> { matches[], lpChanges } for the match history filter tabs.

import { recordSnapshot, markViewed, lpChangesFor, checkTracked, fetchGamesSince, rankHistory } from './lp.js';
import { rememberMatch, rememberPlayers, searchPlayers } from './players.js';
import { saveTrimmed, syncSeason, seasonStats, queueGames, RANKED_QUEUES } from './season.js';
import { scoreMatch, scorePlayers, rawStats } from './score.js';
import { handleDiscord, registerCommands, syncEmojis } from './discord.js';

const PLATFORMS = {
  na1: 'americas', br1: 'americas', la1: 'americas', la2: 'americas',
  euw1: 'europe', eun1: 'europe', tr1: 'europe', ru: 'europe', me1: 'europe',
  kr: 'asia', jp1: 'asia',
  oc1: 'sea', sg2: 'sea', tw2: 'sea', vn2: 'sea',
};
const MATCH_COUNT = 10;
const PROFILE_TTL = 120; // seconds; profiles change, so keep this short
const MATCH_TTL = 60 * 60 * 24 * 7; // finished matches never change

// Jungle companion bought at the start decides the Smite: Scorchclaw (red),
// Gustwalker (blue), Mosstomper (green). Each has two item ids.
const PETS = { 1101: 'red', 1107: 'red', 1102: 'blue', 1106: 'blue', 1103: 'green', 1105: 'green' };
function smiteColors(timeline) {
  const out = {};
  for (const f of timeline?.info?.frames ?? []) {
    for (const ev of f.events ?? []) {
      if (ev.type === 'ITEM_PURCHASED' && PETS[ev.itemId] && !out[ev.participantId]) {
        out[ev.participantId] = PETS[ev.itemId];
      }
    }
  }
  return out;
}

class RiotError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function cached(key, ttl, load, fresh = false) {
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const req = new Request(`https://cache.internal/${key}`);
  if (cache && !fresh) {
    const hit = await cache.match(req);
    if (hit) return hit.json();
  }
  const value = await load();
  if (cache && value != null) {
    await cache.put(
      req,
      new Response(JSON.stringify(value), {
        headers: { 'content-type': 'application/json', 'cache-control': `max-age=${ttl}` },
      }),
    );
  }
  return value;
}

// How much of the 2-minute app rate limit is still free, per host, from Riot's response headers.
// Background work (season sync) only runs while there is room, so lookups stay fast.
const headroom = {};
function noteRate(host, res) {
  const limit = res.headers.get('x-app-rate-limit');
  const count = res.headers.get('x-app-rate-limit-count');
  if (!limit || !count) return;
  const long = (h) => h.split(',').map((x) => x.split(':').map(Number)).sort((a, b) => b[1] - a[1])[0];
  headroom[host] = { free: long(limit)[0] - long(count)[0], at: Date.now() };
}

// riot() for background jobs: refuses (as 'budget') when fewer than 30 calls are left
async function backgroundRiot(env, host, path) {
  const h = headroom[host];
  if (h && Date.now() - h.at < 120_000 && h.free < 30) throw new Error('budget');
  return riot(env, host, path);
}

async function riot(env, host, path, retry = true) {
  const res = await fetch(`https://${host}.api.riotgames.com${path}`, {
    headers: { 'X-Riot-Token': env.RIOT_API_KEY },
  });
  noteRate(host, res);
  if (res.ok) return res.json();
  // a short wait means we only hit the per-second burst limit: wait it out once
  const wait = Number(res.headers.get('retry-after'));
  if (res.status === 429 && retry && wait > 0 && wait <= 3) {
    await new Promise((r) => setTimeout(r, wait * 1000 + 100));
    return riot(env, host, path, false);
  }
  if (res.status === 404) return null;
  if (res.status === 429) {
    throw new RiotError(429, 'The site is busy right now. Please try again in a minute.');
  }
  if (res.status === 401 || res.status === 403) {
    throw new RiotError(503, 'Player lookup is temporarily unavailable (API key needs renewing).');
  }
  throw new RiotError(502, `Riot's servers returned an error (${res.status}). Try again shortly.`);
}

// Arena and ARAM: Mayhem augments (ids match CommunityDragon's cherry-augments.json)
const augmentsOf = (p) => [1, 2, 3, 4, 5, 6].map((i) => p[`playerAugment${i}`]).filter((a) => a > 0);
const isArena = (info) => info.gameMode === 'CHERRY';

function trimMatch(m, puuid, smite = null) {
  const info = m.info;
  const me = info.participants.find((p) => p.puuid === puuid);
  const arena = isArena(info);
  const team = info.participants.filter((p) => (arena ? p.playerSubteamId === me.playerSubteamId : p.teamId === me.teamId));
  const teamKills = team.reduce((s, p) => s + p.kills, 0) || 1;
  const mine = arena ? {} : scoreMatch(info)[puuid];
  return {
    id: m.metadata.matchId,
    queueId: info.queueId,
    start: info.gameStartTimestamp,
    duration: info.gameDuration,
    remake: info.gameDuration < 300 || me.gameEndedInEarlySurrender,
    win: me.win,
    championId: me.championId,
    championName: me.championName,
    level: me.champLevel,
    role: me.teamPosition,
    kills: me.kills,
    deaths: me.deaths,
    assists: me.assists,
    killParticipation: (me.kills + me.assists) / teamKills,
    score: mine.score ?? null,
    place: mine.place ?? null,
    badge: mine.badge ?? null,
    augments: augmentsOf(me),
    arenaPlace: arena ? me.subteamPlacement || me.placement || null : null,
    cs: me.totalMinionsKilled + me.neutralMinionsKilled,
    gold: me.goldEarned,
    damage: me.totalDamageDealtToChampions,
    vision: me.visionScore,
    dmgShare: me.challenges?.teamDamagePercentage ?? null, // for coaching tips
    items: [me.item0, me.item1, me.item2, me.item3, me.item4, me.item5, me.item6],
    roleItem: me.roleBoundItem || 0, // role quest reward slot
    smite,
    spells: [me.summoner1Id, me.summoner2Id],
    keystone: me.perks?.styles?.[0]?.selections?.[0]?.perk ?? null,
    secondaryStyle: me.perks?.styles?.[1]?.style ?? null,
    players: info.participants.map((p) => ({
      name: p.riotIdGameName,
      tag: p.riotIdTagline,
      championId: p.championId,
      teamId: p.teamId,
      ...(arena ? { subteam: p.playerSubteamId, placement: p.subteamPlacement || p.placement } : {}),
    })),
  };
}

// Trimmed games are kept in D1 for good, so a player's history is only fetched from Riot once.
// (The Cache API alone is per data center, so the same game used to be fetched again and again.)
// Bump MATCH_FORMAT when trimMatch's output changes, so old rows get rebuilt.
const MATCH_FORMAT = 1;
let matchTableReady = false;
async function matchTable(env) {
  if (matchTableReady || !env.DB) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS player_matches (
    puuid TEXT NOT NULL, id TEXT NOT NULL, fmt INTEGER NOT NULL, start INTEGER, data TEXT NOT NULL,
    PRIMARY KEY (puuid, id))`).run();
  matchTableReady = true;
}

async function storedMatches(env, puuid, ids) {
  const out = new Map();
  if (!env.DB || !ids.length) return out;
  try {
    await matchTable(env);
    const { results } = await env.DB
      .prepare(`SELECT id, data FROM player_matches WHERE puuid = ? AND fmt = ? AND id IN (${ids.map(() => '?').join(',')})`)
      .bind(puuid, MATCH_FORMAT, ...ids).all();
    for (const r of results) out.set(r.id, JSON.parse(r.data));
  } catch (e) {
    console.error('stored matches read failed', e);
  }
  return out;
}

async function storeMatches(env, puuid, list) {
  if (!env.DB || !list.length) return;
  try {
    await matchTable(env);
    await env.DB.batch(list.map((m) => env.DB
      .prepare('INSERT OR REPLACE INTO player_matches (puuid, id, fmt, start, data) VALUES (?, ?, ?, ?, ?)')
      .bind(puuid, m.id, MATCH_FORMAT, m.start ?? 0, JSON.stringify(m))));
  } catch (e) {
    console.error('stored matches write failed', e);
  }
}

async function loadMatches(env, region, puuid, ids, call = riot) {
  const stored = await storedMatches(env, puuid, ids);
  const fetched = [];
  const list = await Promise.all(ids.map((id) => stored.get(id) ??
    cached(`match-v5/${id}/${puuid}`, MATCH_TTL, async () => {
      const m = await call(env, region, `/lol/match/v5/matches/${id}`);
      if (!m) return null;
      // junglers: one extra call for the timeline, to see which Smite they picked
      const me = m.info.participants.find((p) => p.puuid === puuid);
      let smite = null;
      if (me?.teamPosition === 'JUNGLE' || me?.summoner1Id === 11 || me?.summoner2Id === 11) {
        const tl = await call(env, region, `/lol/match/v5/matches/${id}/timeline`).catch(() => null);
        smite = smiteColors(tl)[me.participantId] ?? null;
      }
      await rememberMatch(env, m);
      return trimMatch(m, puuid, smite);
    }).then((t) => { if (t) fetched.push(t); return t; })));
  await storeMatches(env, puuid, fetched);
  return list.filter(Boolean);
}

// ---------- site activity ----------
// The build collector (GitHub Actions) shares the Riot key with the site. It asks /api/activity
// and uses much less of the key while people are looking players up.
let lastActivityWrite = 0;
async function noteActivity(env) {
  if (!env.DB || Date.now() - lastActivityWrite < 30_000) return;
  lastActivityWrite = Date.now();
  try {
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS site_meta (k TEXT PRIMARY KEY, v TEXT)').run();
    await env.DB.prepare("INSERT INTO site_meta (k, v) VALUES ('last_lookup', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v")
      .bind(String(Date.now())).run();
  } catch (e) {
    console.error('activity write failed', e);
  }
}
async function lastActivity(env) {
  try {
    const row = await env.DB.prepare("SELECT v FROM site_meta WHERE k = 'last_lookup'").first();
    return Number(row?.v ?? 0);
  } catch {
    return 0;
  }
}

// ---------- background refresh ----------
// Keeps recently viewed players' latest games stored, so their next lookup needs almost no Riot calls.
async function refreshViewed(env, budget) {
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS refreshed (puuid TEXT PRIMARY KEY, at INTEGER)').run();
  const { results } = await env.DB.prepare(`SELECT t.puuid, t.platform FROM tracked t
      LEFT JOIN refreshed r ON r.puuid = t.puuid
      WHERE t.last_viewed > ? AND COALESCE(r.at, 0) < ?
      ORDER BY COALESCE(r.at, 0) ASC LIMIT 5`)
    .bind(Date.now() - 7 * 86400_000, Date.now() - 20 * 60_000).all();
  const call = (e, host, path) => {
    if (budget.left <= 0) throw new Error('budget');
    budget.left--;
    return backgroundRiot(e, host, path);
  };
  for (const t of results) {
    if (budget.left < 3) break;
    const region = PLATFORMS[t.platform];
    if (!region) continue;
    try {
      const ids = (await call(env, region, `/lol/match/v5/matches/by-puuid/${t.puuid}/ids?count=${MATCH_COUNT}`)) ?? [];
      const stored = await storedMatches(env, t.puuid, ids);
      const missing = ids.filter((id) => !stored.has(id));
      if (missing.length > budget.left) break; // finish this player on a later run
      const games = await loadMatches(env, region, t.puuid, missing, call);
      await saveTrimmed(env, t.puuid, games).catch(() => {});
      await env.DB.prepare('INSERT INTO refreshed (puuid, at) VALUES (?, ?) ON CONFLICT(puuid) DO UPDATE SET at = excluded.at')
        .bind(t.puuid, Date.now()).run();
    } catch (e) {
      break; // out of budget or rate limited: try again next run
    }
  }
}

// Queue groups for the match history filters. "ranked" uses Riot's type filter (one call);
// the rest ask for each queue's ids and merge them, newest first.
async function filteredMatches(env, puuid, platform, filter, start = 0, count = MATCH_COUNT) {
  const region = PLATFORMS[platform];
  if (!region) throw new RiotError(400, 'Unknown region.');
  if (!/^[\w-]{40,90}$/.test(puuid)) throw new RiotError(400, 'Invalid player.');
  if (!Number.isInteger(start) || start < 0 || start > 900) throw new RiotError(400, 'Invalid page.');
  // 10 max: each game costs up to 4 subrequests and Cloudflare's free plan allows 50 per request
  if (!Number.isInteger(count) || count < 1 || count > 10) throw new RiotError(400, 'Invalid page size.');
  // one extra id tells us whether there is another page
  const idsPath = (q, from, n) => `/lol/match/v5/matches/by-puuid/${puuid}/ids?${q}start=${from}&count=${n}`;
  const getIds = (key, q, from, n) => cached(`ids-p/${region}/${puuid}/${key}/${from}/${n}`, PROFILE_TTL, () => riot(env, region, idsPath(q, from, n)));
  let lists;
  let offset = start; // where `start` falls in the merged list
  if (filter === '' || filter === 'ranked') {
    lists = [await getIds(filter || 'all', filter ? 'type=ranked&' : '', start, count + 1)];
    offset = 0;
  } else {
    const queues = filter.split(',').map(Number);
    if (!queues.length || queues.length > 10 || queues.some((q) => !Number.isInteger(q) || q <= 0)) {
      throw new RiotError(400, 'Invalid filter.');
    }
    // several queues: take each queue's newest ids up to the end of this page, merge, then slice
    const n = Math.min(100, start + count + 1);
    lists = await Promise.all(queues.map((q) => getIds(q, `queue=${q}&`, 0, n)));
  }
  const num = (id) => Number(id.split('_')[1]);
  const merged = [...new Set(lists.flatMap((l) => l ?? []))].sort((a, b) => num(b) - num(a));
  const ids = merged.slice(offset, offset + count);
  const more = merged.length > offset + count;
  const matches = (await loadMatches(env, region, puuid, ids)).sort((a, b) => b.start - a.start);
  let lpChanges = {};
  if (env.DB) {
    try {
      lpChanges = await lpChangesFor(env, puuid, matches.map((m) => m.id));
    } catch {}
  }
  return { matches, lpChanges, more };
}

// Rank pop-up: LP history we've recorded, plus roles / champions / net wins from this season's games.
// Reads only our database, so it costs no Riot API calls.
async function rankDetails(env, puuid, queue) {
  if (!env.DB) throw new RiotError(503, 'Rank history is not set up.');
  if (!/^[\w-]{40,90}$/.test(puuid)) throw new RiotError(400, 'Invalid player.');
  const queueId = RANKED_QUEUES[queue];
  if (!queueId) throw new RiotError(400, 'Unknown queue.');
  const { points, current } = await rankHistory(env, puuid, queue);
  const target = current ? current.wins + current.losses : 0;
  const games = target ? await queueGames(env, puuid, queueId, target) : [];
  // all five roles, even ones with no games, so the pop-up always shows the full picture
  const roles = Object.fromEntries(['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'].map((r) => [r, { role: r, games: 0, wins: 0 }]));
  const champs = {};
  let net = 0;
  const netWins = [];
  for (const g of games) {
    if (g.role && g.role !== 'NONE') {
      const r = roles[g.role];
      if (r) { r.games++; r.wins += g.win; }
    }
    const c = (champs[g.champion_id] ??= { championId: g.champion_id, games: 0, wins: 0, kills: 0, deaths: 0, assists: 0 });
    c.games++; c.wins += g.win; c.kills += g.kills; c.deaths += g.deaths; c.assists += g.assists;
    net += g.win ? 1 : -1;
    netWins.push({ t: g.start, net });
  }
  const byGames = (a, b) => b.games - a.games || b.wins - a.wins;
  return {
    queue,
    history: points,
    peak: points.length ? points.reduce((a, b) => (b.value > a.value ? b : a)) : null,
    trackedSince: points[0]?.taken_at ?? null,
    games: games.length,
    target,
    netWins,
    roles: games.length ? Object.values(roles).sort(byGames) : [],
    champs: Object.values(champs).sort(byGames).slice(0, 5),
  };
}

// "Update" button: skip the 2-minute profile cache, at most once a minute per player
const UPDATE_COOLDOWN = 60;
async function allowUpdate(env, puuid) {
  if (!env.DB) return true;
  try {
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS updates (puuid TEXT PRIMARY KEY, at INTEGER)').run();
    const now = Date.now();
    // one statement: only succeeds (changes = 1) if the last update is older than the cooldown
    const r = await env.DB.prepare(`INSERT INTO updates VALUES (?, ?)
      ON CONFLICT(puuid) DO UPDATE SET at = excluded.at WHERE updates.at < ?`)
      .bind(puuid, now, now - UPDATE_COOLDOWN * 1000).run();
    return (r.meta?.changes ?? r.changes ?? 1) > 0;
  } catch {
    return true;
  }
}

async function playerLookup(env, riotId, platform, ctx, wantFresh = false) {
  const region = PLATFORMS[platform];
  if (!region) throw new RiotError(400, 'Unknown region.');
  const [gameName, tagLine] = riotId.split('#').map((s) => s?.trim());
  if (!gameName || !tagLine) throw new RiotError(400, 'Enter a Riot ID like Name#TAG.');

  const account = await cached(
    `acct/${region}/${gameName.toLowerCase()}/${tagLine.toLowerCase()}`,
    60 * 60,
    () => riot(env, region, `/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(gameName)}/${encodeURIComponent(tagLine)}`),
  );
  if (!account) throw new RiotError(404, `No player found for ${gameName}#${tagLine}.`);
  const { puuid } = account;

  const fresh = wantFresh && (await allowUpdate(env, puuid));
  const [summoner, ranked, ids] = await Promise.all([
    cached(`summ/${platform}/${puuid}`, PROFILE_TTL, () =>
      riot(env, platform, `/lol/summoner/v4/summoners/by-puuid/${puuid}`), fresh),
    cached(`rank/${platform}/${puuid}`, PROFILE_TTL, () =>
      riot(env, platform, `/lol/league/v4/entries/by-puuid/${puuid}`), fresh),
    cached(`ids/${region}/${puuid}`, PROFILE_TTL, () =>
      riot(env, region, `/lol/match/v5/matches/by-puuid/${puuid}/ids?count=${MATCH_COUNT}`), fresh),
  ]);
  if (!summoner) {
    throw new RiotError(404, `${account.gameName}#${account.tagLine} hasn't played League on this region.`);
  }

  const matches = await loadMatches(env, region, puuid, ids ?? []);

  // LP per game (needs the D1 database; the lookup still works without it)
  let lpChanges = {};
  let lpTracking = false;
  if (env.DB) {
    try {
      const known = matches;
      const coversSince = (since) =>
        (ids ?? []).length < MATCH_COUNT || known.some((m) => m.start < since);
      await markViewed(env, puuid, platform);
      await recordSnapshot(env, puuid, ranked ?? [], (queueId, since) =>
        coversSince(since)
          ? known
              .filter((m) => m.queueId === queueId && !m.remake && m.start + m.duration * 1000 > since)
              .map((m) => ({ id: m.id, end: m.start + m.duration * 1000 }))
          : fetchGamesSince(env, riot, region, puuid, queueId, since));
      lpChanges = await lpChangesFor(env, puuid, matches.map((m) => m.id));
      lpTracking = true;
    } catch (e) {
      console.error('LP tracking failed', e);
    }
  }

  // season champion stats (needs D1); missing games are fetched in the background
  let season = null;
  if (env.DB) {
    try {
      await saveTrimmed(env, puuid, matches);
      await rememberPlayers(env, [{ name: account.gameName, tag: account.tagLine, platform, icon: summoner.profileIconId }]);
      season = await seasonStats(env, puuid, ranked ?? []);
      if (season.done < season.total && ctx) {
        ctx.waitUntil(syncSeason(env, backgroundRiot, puuid, region, ranked ?? [], { left: 15 }).catch(() => {}));
      }
    } catch (e) {
      console.error('Season stats failed', e);
    }
  }

  return {
    fetchedAt: Date.now(),
    updated: fresh,
    season,
    lpTracking,
    lpChanges,
    puuid,
    account: { gameName: account.gameName, tagLine: account.tagLine },
    platform,
    summoner: { level: summoner.summonerLevel, iconId: summoner.profileIconId },
    ranked: (ranked ?? []).map((e) => ({
      queue: e.queueType,
      tier: e.tier,
      rank: e.rank,
      lp: e.leaguePoints,
      wins: e.wins,
      losses: e.losses,
    })),
    matches,
  };
}

// ---------- match analysis ----------
// Score each player 0-10 from how they compare with the other 9 in the same game.
// Every stat is divided by the best value in the lobby, then weighted.
// Supports are judged on vision instead of CS, since farming isn't their job.
async function soloRank(env, platform, puuid) {
  return cached(`rank/${platform}/${puuid}`, 600, () =>
    riot(env, platform, `/lol/league/v4/entries/by-puuid/${puuid}`),
  ).then((entries) => {
    const e = (entries ?? []).find((x) => x.queueType === 'RANKED_SOLO_5x5');
    return e ? { tier: e.tier, rank: e.rank, lp: e.leaguePoints } : null;
  });
}

// Arena: 8 duos (subteams) ranked 1st-8th. No timeline needed.
function arenaAnalysis(m) {
  const info = m.info;
  const players = info.participants.map((p) => ({
    puuid: p.puuid,
    name: p.riotIdGameName,
    tag: p.riotIdTagline,
    subteam: p.playerSubteamId,
    placement: p.subteamPlacement || p.placement,
    championId: p.championId,
    level: p.champLevel,
    kills: p.kills,
    deaths: p.deaths,
    assists: p.assists,
    damage: p.totalDamageDealtToChampions,
    taken: p.totalDamageTaken,
    healing: p.totalHeal,
    shielding: p.totalDamageShieldedOnTeammates,
    gold: p.goldEarned,
    items: [p.item0, p.item1, p.item2, p.item3, p.item4, p.item5, p.item6],
    augments: augmentsOf(p),
    spells: [p.summoner1Id, p.summoner2Id],
  }));
  return {
    id: m.metadata.matchId,
    mode: 'arena',
    queueId: info.queueId,
    start: info.gameStartTimestamp,
    duration: info.gameDuration,
    players,
  };
}

async function matchAnalysis(env, matchId, platform) {
  const region = PLATFORMS[platform];
  if (!region) throw new RiotError(400, 'Unknown region.');
  if (!/^[A-Z0-9]+_\d+$/.test(matchId)) throw new RiotError(400, 'Invalid match id.');

  const base = await cached(`analysis-v8/${matchId}`, MATCH_TTL, async () => {
    const m = await riot(env, region, `/lol/match/v5/matches/${matchId}`);
    if (!m) return null;
    await rememberMatch(env, m);
    if (isArena(m.info)) return arenaAnalysis(m);
    const tl = await riot(env, region, `/lol/match/v5/matches/${matchId}/timeline`);
    const info = m.info;
    const minutes = Math.max(1, info.gameDuration / 60);
    const teamKills = { 100: 0, 200: 0 };
    for (const p of info.participants) teamKills[p.teamId] += p.kills;

    const players = info.participants.map((p) => {
      const support = p.teamPosition === 'UTILITY';
      const cs = p.totalMinionsKilled + p.neutralMinionsKilled;
      const kp = (p.kills + p.assists) / Math.max(1, teamKills[p.teamId]);
      return {
        puuid: p.puuid,
        name: p.riotIdGameName,
        tag: p.riotIdTagline,
        teamId: p.teamId,
        win: p.win,
        role: p.teamPosition,
        championId: p.championId,
        level: p.champLevel,
        kills: p.kills,
        deaths: p.deaths,
        assists: p.assists,
        kp,
        cs,
        gold: p.goldEarned,
        damage: p.totalDamageDealtToChampions,
        taken: p.totalDamageTaken,
        vision: p.visionScore,
        wards: p.wardsPlaced,
        items: [p.item0, p.item1, p.item2, p.item3, p.item4, p.item5, p.item6],
        roleItem: p.roleBoundItem || 0,
        spells: [p.summoner1Id, p.summoner2Id],
        keystone: p.perks?.styles?.[0]?.selections?.[0]?.perk ?? null,
        secondaryStyle: p.perks?.styles?.[1]?.style ?? null,
        augments: augmentsOf(p),
        raw: rawStats(p, kp, minutes),
      };
    });
    scorePlayers(players);

    // team gold at each minute, from the timeline
    const byId = Object.fromEntries(info.participants.map((p) => [p.participantId, p.teamId]));
    const smites = smiteColors(tl);
    // dragon elements in the order each team took them, plus every kill and objective
    // for the chart. Player references are indexes into `players` (participantId - 1).
    const idx = Object.fromEntries(info.participants.map((p, i) => [p.participantId, i]));
    const drakes = { 100: [], 200: [] };
    const kills = [];
    const objectives = [];
    for (const f of tl?.info?.frames ?? []) {
      for (const ev of f.events ?? []) {
        const t = Math.round(ev.timestamp / 1000);
        if (ev.type === 'CHAMPION_KILL' && idx[ev.victimId] != null) {
          kills.push({
            t,
            victim: idx[ev.victimId],
            killer: idx[ev.killerId] ?? null, // null: executed by a tower, minion or monster
            assists: (ev.assistingParticipantIds ?? []).map((id) => idx[id]).filter((i) => i != null),
            x: ev.position?.x ?? null, // map coordinates, for the death minimap
            y: ev.position?.y ?? null,
          });
        } else if (ev.type === 'ELITE_MONSTER_KILL') {
          const type = ev.monsterType === 'DRAGON'
            ? (ev.monsterSubType ?? 'DRAGON').replace('_DRAGON', '').toLowerCase()
            : { BARON_NASHOR: 'baron', RIFTHERALD: 'herald', HORDE: 'grub', ATAKHAN: 'atakhan' }[ev.monsterType] ?? 'monster';
          if (ev.monsterType === 'DRAGON' && drakes[ev.killerTeamId]) drakes[ev.killerTeamId].push(type);
          objectives.push({ t, kind: ev.monsterType === 'DRAGON' ? 'dragon' : type, type, team: ev.killerTeamId, by: idx[ev.killerId] ?? null, x: ev.position?.x ?? null, y: ev.position?.y ?? null });
        } else if (ev.type === 'BUILDING_KILL') {
          objectives.push({
            t,
            kind: ev.buildingType === 'INHIBITOR_BUILDING' ? 'inhibitor' : 'tower',
            type: [ev.laneType?.replace('_LANE', '').toLowerCase(), (ev.towerType ?? '').replace('_TURRET', '').toLowerCase()]
              .filter(Boolean).join(' '),
            team: ev.teamId === 100 ? 200 : 100, // teamId is the side that lost the building
            by: idx[ev.killerId] ?? null,
            x: ev.position?.x ?? null,
            y: ev.position?.y ?? null,
          });
        }
      }
    }
    info.participants.forEach((p, i) => (players[i].smite = smites[p.participantId] ?? null));
    const goldTrend = [];
    for (const f of tl?.info?.frames ?? []) {
      const g = { 100: 0, 200: 0 };
      for (const [id, pf] of Object.entries(f.participantFrames ?? {})) g[byId[id]] += pf.totalGold;
      const point = { minute: Math.round((f.timestamp / 60000) * 10) / 10, blue: g[100], red: g[200] };
      // the last frame is the game's end, often within the same minute as the one before
      if (goldTrend.length && point.minute - goldTrend.at(-1).minute < 0.5) goldTrend.pop();
      goldTrend.push(point);
    }

    const teams = info.teams.map((t) => ({
      teamId: t.teamId,
      win: t.win,
      kills: t.objectives?.champion?.kills ?? teamKills[t.teamId],
      gold: players.filter((p) => p.teamId === t.teamId).reduce((s, p) => s + p.gold, 0),
      towers: t.objectives?.tower?.kills ?? 0,
      dragons: t.objectives?.dragon?.kills ?? 0,
      drakes: drakes[t.teamId] ?? [],
      barons: t.objectives?.baron?.kills ?? 0,
      heralds: t.objectives?.riftHerald?.kills ?? 0,
      grubs: t.objectives?.horde?.kills ?? 0,
      bans: (t.bans ?? []).map((b) => b.championId).filter((id) => id > 0),
    }));

    return {
      id: matchId,
      queueId: info.queueId,
      mapId: info.mapId,
      start: info.gameStartTimestamp,
      duration: info.gameDuration,
      teams,
      goldTrend,
      kills,
      objectives,
      players,
    };
  });
  if (!base) throw new RiotError(404, 'Match not found.');

  // ranks change, so they are fetched (and cached briefly) separately; Arena has no public rank
  const ranks = base.mode === 'arena'
    ? []
    : await Promise.all(base.players.map((p) => soloRank(env, platform, p.puuid).catch(() => null)));
  return {
    ...base,
    platform,
    players: base.players.map(({ puuid, ...p }, i) => ({ ...p, rank: ranks[i] })),
  };
}

const json = (body, status = 200, maxAge = 0) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': maxAge ? `public, max-age=${maxAge}` : 'no-store',
    },
  });

export default {
  async scheduled(event, env, ctx) {
    // keep the Discord bot's slash commands registered (no-op unless they changed)
    await registerCommands(env).catch((e) => console.error('discord register failed', e));
    // A run may make only 50 outgoing requests (free plan), so runs take turns:
    // even runs check ranks for LP tracking, odd runs store viewed players' new games.
    const odd = Math.floor(event.scheduledTime / 300_000) % 2 === 1;
    if (odd) {
      // while the Discord bot's icons are still being uploaded, that takes the odd run
      const busy = await syncEmojis(env).catch((e) => { console.error('discord emojis failed', e); return false; });
      if (busy) return;
    }
    if (!env.DB || !env.RIOT_API_KEY) return;
    ctx.waitUntil((async () => {
      const budget = { left: 25 };
      if (odd) {
        budget.left = 20;
        await refreshViewed(env, budget).catch((e) => console.error('refresh failed', e));
        budget.left = Math.max(budget.left, 0) + 15;
      } else {
        await checkTracked(env, riot, (p) => PLATFORMS[p]);
      }
      // then spend what's left filling in season games for the most recently viewed players
      const { results } = await env.DB
        .prepare('SELECT puuid, platform FROM tracked WHERE last_viewed > ? ORDER BY last_viewed DESC LIMIT 5')
        .bind(Date.now() - 7 * 86400_000).all();
      for (const t of results) {
        if (budget.left <= 1) break;
        try {
          budget.left--;
          const entries = (await riot(env, t.platform, `/lol/league/v4/entries/by-puuid/${t.puuid}`)) ?? [];
          const stats = await seasonStats(env, t.puuid, entries);
          if (stats.done < stats.total) await syncSeason(env, backgroundRiot, t.puuid, PLATFORMS[t.platform], entries, budget);
        } catch (e) {
          if (e?.status === 429 || e?.status === 503) break;
        }
      }
    })());
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // Discord bot slash commands (see worker/discord.js)
    if (url.pathname === '/api/discord') {
      return handleDiscord(request, env, ctx, { playerLookup, searchPlayers });
    }
    if (url.pathname === '/api/activity') {
      return json({ last: env.DB ? await lastActivity(env) : 0, now: Date.now() }, 200, 15);
    }
    if (['/api/player', '/api/matches', '/api/match', '/api/rank'].includes(url.pathname)) ctx.waitUntil(noteActivity(env));
    if (url.pathname === '/api/player') {
      if (!env.RIOT_API_KEY) return json({ error: 'Player lookup is not set up yet.' }, 503);
      try {
        const data = await playerLookup(
          env,
          url.searchParams.get('riotId') ?? '',
          (url.searchParams.get('platform') ?? 'na1').toLowerCase(),
          ctx,
          url.searchParams.get('fresh') === '1',
        );
        return json(data, 200, url.searchParams.get('fresh') === '1' ? 0 : 60);
      } catch (e) {
        if (e instanceof RiotError) return json({ error: e.message }, e.status);
        return json({ error: 'Something went wrong. Please try again.' }, 500);
      }
    }
    // The build collector (GitHub Actions) sends the Riot IDs it sees, for search suggestions
    if (url.pathname === '/api/players/import' && request.method === 'POST') {
      const token = request.headers.get('x-import-token');
      if (!env.IMPORT_TOKEN || !token || token !== env.IMPORT_TOKEN) return json({ error: 'Forbidden' }, 403);
      try {
        const body = await request.json();
        const platform = /^[a-z0-9]{2,5}$/.test(body.platform ?? '') ? body.platform : null;
        const list = (Array.isArray(body.players) ? body.players : []).slice(0, 1000)
          .filter((p) => typeof p?.name === 'string' && typeof p?.tag === 'string' && p.name.length <= 32 && p.tag.length <= 8)
          .map((p) => ({ name: p.name, tag: p.tag, icon: Number.isInteger(p.icon) ? p.icon : null, platform }));
        // dedupe, then write in chunks (one D1 batch per chunk)
        const unique = [...new Map(list.map((p) => [`${p.name}#${p.tag}`.toLowerCase(), p])).values()];
        for (let i = 0; i < unique.length; i += 100) await rememberPlayers(env, unique.slice(i, i + 100));
        return json({ saved: unique.length });
      } catch {
        return json({ error: 'Bad request' }, 400);
      }
    }
    if (url.pathname === '/api/search') {
      try {
        const q = (url.searchParams.get('q') ?? '').slice(0, 40);
        return json({ players: await searchPlayers(env, q) }, 200, 30);
      } catch (e) {
        console.error('search failed', e);
        return json({ players: [] }, 200);
      }
    }
    if (url.pathname === '/api/rank') {
      try {
        const data = await rankDetails(env, url.searchParams.get('puuid') ?? '', url.searchParams.get('queue') ?? '');
        return json(data, 200, 30);
      } catch (e) {
        if (e instanceof RiotError) return json({ error: e.message }, e.status);
        console.error('rank failed', e);
        return json({ error: 'Something went wrong. Please try again.' }, 500);
      }
    }
    if (url.pathname === '/api/matches') {
      if (!env.RIOT_API_KEY) return json({ error: 'Player lookup is not set up yet.' }, 503);
      try {
        const data = await filteredMatches(
          env,
          url.searchParams.get('puuid') ?? '',
          (url.searchParams.get('platform') ?? 'na1').toLowerCase(),
          url.searchParams.get('filter') ?? '',
          Number(url.searchParams.get('start') ?? 0),
          Number(url.searchParams.get('count') ?? 10),
        );
        return json(data, 200, 60);
      } catch (e) {
        if (!(e instanceof RiotError)) console.error("matches failed", e);
        if (e instanceof RiotError) return json({ error: e.message }, e.status);
        return json({ error: 'Something went wrong. Please try again.' }, 500);
      }
    }
    if (url.pathname === '/api/match') {
      if (!env.RIOT_API_KEY) return json({ error: 'Match details are not set up yet.' }, 503);
      try {
        const data = await matchAnalysis(
          env,
          url.searchParams.get('id') ?? '',
          (url.searchParams.get('platform') ?? 'na1').toLowerCase(),
        );
        return json(data, 200, 300);
      } catch (e) {
        if (e instanceof RiotError) return json({ error: e.message }, e.status);
        return json({ error: 'Something went wrong. Please try again.' }, 500);
      }
    }
    if (url.pathname.startsWith('/api/')) return json({ error: 'Not found' }, 404);
    return env.ASSETS.fetch(request);
  },
};
