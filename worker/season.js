import { rememberMatch } from './players.js';
// Season champion stats: every ranked game a player has played this season.
//
// Riot has no "season stats" endpoint, so each ranked game is fetched once and stored
// in D1. The ranked entries' wins + losses tell us how many games the current season
// has per queue, so we keep that many most recent (non-remake) games per queue.
// Syncing happens in the background after a lookup and in the 5-minute cron, a few
// calls at a time, so the dev key's rate limit is respected. Bigger keys sync faster.

export const RANKED_QUEUES = { RANKED_SOLO_5x5: 420, RANKED_FLEX_SR: 440, RANKED_PREMADE_5x5: 710 };
const ID_REFRESH_MS = 20 * 60_000;
const COLS = 'puuid, match_id, queue_id, start, champion_id, win, kills, deaths, assists, cs, damage, duration, remake, role';

let ready = false;
async function ensureSchema(db) {
  if (ready) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS season_games (
      puuid TEXT NOT NULL, match_id TEXT NOT NULL, queue_id INTEGER, start INTEGER, champion_id INTEGER,
      win INTEGER, kills INTEGER, deaths INTEGER, assists INTEGER, cs INTEGER, damage INTEGER,
      duration INTEGER, remake INTEGER, PRIMARY KEY (puuid, match_id))`),
    db.prepare(`CREATE TABLE IF NOT EXISTS season_ids (
      puuid TEXT NOT NULL, queue_id INTEGER NOT NULL, target INTEGER, ids TEXT, fetched_at INTEGER,
      PRIMARY KEY (puuid, queue_id))`),
  ]);
  // added later: the role played, for the rank pop-up's "most played roles"
  try { await db.prepare('ALTER TABLE season_games ADD COLUMN role TEXT').run(); } catch {}
  ready = true;
}

/** Save already-fetched matches (from a profile lookup) so they cost nothing later. */
export async function saveTrimmed(env, puuid, matches) {
  await ensureSchema(env.DB);
  const rows = matches.filter((m) => Object.values(RANKED_QUEUES).includes(m.queueId));
  if (!rows.length) return;
  await env.DB.batch(rows.map((m) =>
    env.DB.prepare(`INSERT OR REPLACE INTO season_games (${COLS}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(puuid, m.id, m.queueId, m.start, m.championId, m.win ? 1 : 0, m.kills, m.deaths, m.assists,
        m.cs, m.damage, m.duration, m.remake ? 1 : 0, m.role || 'NONE')));
}

/**
 * Fetch more of this season's games. `budget.left` caps API calls; returns when it runs out.
 * riot(env, host, path) is the shared Riot API helper (throws on 429 / bad key).
 */
export async function syncSeason(env, riot, puuid, region, entries, budget) {
  await ensureSchema(env.DB);
  const db = env.DB;
  const call = async (host, path) => {
    if (budget.left <= 0) throw new Error('budget');
    budget.left--;
    return riot(env, host, path);
  };
  try {
    for (const e of entries) {
      const queueId = RANKED_QUEUES[e.queueType];
      if (!queueId) continue;
      const target = e.wins + e.losses;
      let row = await db.prepare('SELECT * FROM season_ids WHERE puuid = ? AND queue_id = ?').bind(puuid, queueId).first();

      // 1. the list of this queue's recent match ids (a few extra to cover remakes)
      if (!row || row.target !== target || Date.now() - row.fetched_at > ID_REFRESH_MS) {
        const ids = [];
        const want = target + 10;
        for (let start = 0; start < want && start < 1000; start += 100) {
          const page = (await call(region, `/lol/match/v5/matches/by-puuid/${puuid}/ids?queue=${queueId}&start=${start}&count=100`)) ?? [];
          ids.push(...page);
          if (page.length < 100) break;
        }
        row = { ids: JSON.stringify(ids.slice(0, want)), target };
        await db.prepare('INSERT OR REPLACE INTO season_ids VALUES (?, ?, ?, ?, ?)')
          .bind(puuid, queueId, target, row.ids, Date.now()).run();
      }

      // 2. fetch games we don't have yet, newest first, until the season count is covered
      const ids = JSON.parse(row.ids);
      // rows saved before roles were tracked (role IS NULL) are fetched again
      const { results } = await db.prepare('SELECT match_id, remake FROM season_games WHERE puuid = ? AND queue_id = ? AND role IS NOT NULL')
        .bind(puuid, queueId).all();
      const have = new Map(results.map((r) => [r.match_id, r.remake]));
      let counted = 0;
      for (const id of ids) {
        if (counted >= target) break;
        if (have.has(id)) {
          if (!have.get(id)) counted++;
          continue;
        }
        const m = await call(region, `/lol/match/v5/matches/${id}`);
        if (!m) continue;
        await rememberMatch(env, m);
        const p = m.info.participants.find((x) => x.puuid === puuid);
        if (!p) continue;
        const remake = m.info.gameDuration < 300 || p.gameEndedInEarlySurrender;
        await db.prepare(`INSERT OR REPLACE INTO season_games (${COLS}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .bind(puuid, id, queueId, m.info.gameStartTimestamp, p.championId, p.win ? 1 : 0, p.kills, p.deaths,
            p.assists, p.totalMinionsKilled + p.neutralMinionsKilled, p.totalDamageDealtToChampions,
            m.info.gameDuration, remake ? 1 : 0, p.teamPosition || 'NONE').run();
        if (!remake) counted++;
      }
    }
  } catch (e) {
    if (e?.message !== 'budget') throw e;
  }
}

/** One queue's season games, oldest first: for roles, top champions and the net-wins trend. */
export async function queueGames(env, puuid, queueId, target) {
  await ensureSchema(env.DB);
  const { results } = await env.DB
    .prepare(`SELECT start, champion_id, win, kills, deaths, assists, role FROM season_games
      WHERE puuid = ? AND queue_id = ? AND remake = 0 ORDER BY start DESC LIMIT ?`)
    .bind(puuid, queueId, target).all();
  return results.reverse();
}

/** Per queue and champion totals for the current season, plus sync progress. */
export async function seasonStats(env, puuid, entries) {
  await ensureSchema(env.DB);
  const { results } = await env.DB
    .prepare(`SELECT queue_id, champion_id, win, kills, deaths, assists, cs, damage, duration
      FROM season_games WHERE puuid = ? AND remake = 0 ORDER BY start DESC`)
    .bind(puuid).all();
  const byChamp = {};
  let done = 0;
  let total = 0;
  for (const e of entries) {
    const queueId = RANKED_QUEUES[e.queueType];
    if (!queueId) continue;
    const target = e.wins + e.losses;
    total += target;
    // only the newest `target` games belong to the current season
    const games = results.filter((r) => r.queue_id === queueId).slice(0, target);
    done += games.length;
    for (const g of games) {
      const s = (byChamp[`${queueId}:${g.champion_id}`] ??= {
        queue: queueId, championId: g.champion_id, games: 0, wins: 0, kills: 0, deaths: 0, assists: 0, cs: 0, damage: 0, seconds: 0,
      });
      s.games++;
      s.wins += g.win;
      s.kills += g.kills;
      s.deaths += g.deaths;
      s.assists += g.assists;
      s.cs += g.cs;
      s.damage += g.damage;
      s.seconds += g.duration;
    }
  }
  return { done, total, rows: Object.values(byChamp) };
}
