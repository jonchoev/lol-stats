// LP gained or lost per ranked game.
//
// Riot's API only reports a player's current LP, so we keep the last rank snapshot
// per player and queue in a Cloudflare D1 database. When a new snapshot shows exactly
// one more game played, and exactly one ranked game of that queue ended in between,
// the LP difference belongs to that game. Anything ambiguous is left blank.
//
// Snapshots are taken on every profile lookup, and by a cron job every 5 minutes for
// players viewed in the last 7 days.

const QUEUE_IDS = { RANKED_SOLO_5x5: 420, RANKED_FLEX_SR: 440, RANKED_PREMADE_5x5: 710 };
const TIERS = ['IRON', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND'];
const DIVS = ['IV', 'III', 'II', 'I'];
const TRACK_DAYS = 7;
const CRON_BATCH = 15;

let schemaReady = false;
async function ensureSchema(db) {
  if (schemaReady) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS snapshots (
      puuid TEXT NOT NULL, queue TEXT NOT NULL, tier TEXT, rank TEXT, lp INTEGER,
      wins INTEGER, losses INTEGER, taken_at INTEGER, PRIMARY KEY (puuid, queue))`),
    db.prepare(`CREATE TABLE IF NOT EXISTS lp_changes (
      match_id TEXT NOT NULL, puuid TEXT NOT NULL, delta INTEGER, tier TEXT, rank TEXT, lp INTEGER,
      PRIMARY KEY (match_id, puuid))`),
    // every rank change we've seen, for the LP progression chart in the rank pop-up
    db.prepare(`CREATE TABLE IF NOT EXISTS rank_history (
      puuid TEXT NOT NULL, queue TEXT NOT NULL, tier TEXT, rank TEXT, lp INTEGER,
      wins INTEGER, losses INTEGER, taken_at INTEGER, PRIMARY KEY (puuid, queue, taken_at))`),
    db.prepare(`CREATE TABLE IF NOT EXISTS tracked (
      puuid TEXT PRIMARY KEY, platform TEXT, last_viewed INTEGER, last_checked INTEGER)`),
  ]);
  schemaReady = true;
}

/** One number for "how high is this rank", so promotions and demotions subtract cleanly. */
export function lpValue(tier, rank, lp) {
  const t = TIERS.indexOf(tier);
  if (t === -1) return TIERS.length * 400 + lp; // Master, Grandmaster, Challenger share one ladder
  return t * 400 + DIVS.indexOf(rank) * 100 + lp;
}

/**
 * Compare fresh league entries with the stored snapshots and record LP changes.
 * findGames(queueId, sinceMs) must return [{ id, end }] of that queue's games ending after sinceMs.
 */
export async function recordSnapshot(env, puuid, entries, findGames) {
  const db = env.DB;
  await ensureSchema(db);
  const now = Date.now();
  for (const e of entries) {
    const queueId = QUEUE_IDS[e.queueType];
    if (!queueId) continue;
    const prev = await db
      .prepare('SELECT * FROM snapshots WHERE puuid = ? AND queue = ?')
      .bind(puuid, e.queueType)
      .first();
    const played = prev ? e.wins + e.losses - (prev.wins + prev.losses) : 0;

    if (prev && played === 1) {
      const games = await findGames(queueId, prev.taken_at);
      if (games.length === 1) {
        const delta = lpValue(e.tier, e.rank, e.leaguePoints) - lpValue(prev.tier, prev.rank, prev.lp);
        await db
          .prepare('INSERT OR IGNORE INTO lp_changes VALUES (?, ?, ?, ?, ?, ?)')
          .bind(games[0].id, puuid, delta, e.tier, e.rank, e.leaguePoints)
          .run();
      }
    }
    if (!prev || played !== 0 || prev.lp !== e.leaguePoints || prev.tier !== e.tier || prev.rank !== e.rank) {
      await db
        .prepare('INSERT OR REPLACE INTO snapshots VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(puuid, e.queueType, e.tier, e.rank, e.leaguePoints, e.wins, e.losses, now)
        .run();
      await db
        .prepare('INSERT OR IGNORE INTO rank_history VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(puuid, e.queueType, e.tier, e.rank, e.leaguePoints, e.wins, e.losses, now)
        .run();
    } else {
      // nothing changed: move the snapshot time forward so the next window is narrow
      await db.prepare('UPDATE snapshots SET taken_at = ? WHERE puuid = ? AND queue = ?')
        .bind(now, puuid, e.queueType).run();
    }
  }
}

/** Rank changes we've recorded for one queue, oldest first, plus the current snapshot. */
export async function rankHistory(env, puuid, queue) {
  await ensureSchema(env.DB);
  const { results } = await env.DB
    .prepare('SELECT tier, rank, lp, wins, losses, taken_at FROM rank_history WHERE puuid = ? AND queue = ? ORDER BY taken_at')
    .bind(puuid, queue).all();
  const now = await env.DB.prepare('SELECT * FROM snapshots WHERE puuid = ? AND queue = ?').bind(puuid, queue).first();
  // players looked up before rank history existed: start from their latest snapshot
  const rows = results.length || !now ? results : [now];
  return { points: rows.map((r) => ({ tier: r.tier, rank: r.rank, lp: r.lp, wins: r.wins, losses: r.losses, taken_at: r.taken_at, value: lpValue(r.tier, r.rank, r.lp) })), current: now };
}

export async function markViewed(env, puuid, platform) {
  await ensureSchema(env.DB);
  const now = Date.now();
  await env.DB
    .prepare(`INSERT INTO tracked VALUES (?, ?, ?, ?)
      ON CONFLICT(puuid) DO UPDATE SET last_viewed = excluded.last_viewed, last_checked = excluded.last_checked`)
    .bind(puuid, platform, now, now)
    .run();
}

export async function lpChangesFor(env, puuid, matchIds) {
  if (!matchIds.length) return {};
  await ensureSchema(env.DB);
  const { results } = await env.DB
    .prepare(`SELECT match_id, delta, tier, rank, lp FROM lp_changes
      WHERE puuid = ? AND match_id IN (${matchIds.map(() => '?').join(',')})`)
    .bind(puuid, ...matchIds)
    .all();
  return Object.fromEntries(results.map((r) => [r.match_id, { delta: r.delta, tier: r.tier, rank: r.rank, lp: r.lp }]));
}

/** Cron: re-check recently viewed players so games between lookups get LP too. */
export async function checkTracked(env, riot, regionOf) {
  await ensureSchema(env.DB);
  const now = Date.now();
  const { results } = await env.DB
    .prepare(`SELECT puuid, platform FROM tracked WHERE last_viewed > ?
      ORDER BY last_checked ASC LIMIT ?`)
    .bind(now - TRACK_DAYS * 86400_000, CRON_BATCH)
    .all();
  for (const t of results) {
    try {
      const entries = (await riot(env, t.platform, `/lol/league/v4/entries/by-puuid/${t.puuid}`)) ?? [];
      await recordSnapshot(env, t.puuid, entries, (queueId, since) =>
        fetchGamesSince(env, riot, regionOf(t.platform), t.puuid, queueId, since));
      await env.DB.prepare('UPDATE tracked SET last_checked = ? WHERE puuid = ?').bind(now, t.puuid).run();
    } catch (e) {
      if (e?.status === 429 || e?.status === 503) break; // out of rate budget or key expired
    }
  }
}

/** Ranked games of one queue that ended after `since`, from the Riot API. */
export async function fetchGamesSince(env, riot, region, puuid, queueId, since) {
  const startTime = Math.floor(since / 1000) - 3600; // a game may have started before the snapshot
  const ids = (await riot(env, region, `/lol/match/v5/matches/by-puuid/${puuid}/ids?queue=${queueId}&startTime=${startTime}&count=5`)) ?? [];
  if (ids.length > 2) return ids.map((id) => ({ id, end: 0 })); // too many to attribute
  const games = [];
  for (const id of ids) {
    const m = await riot(env, region, `/lol/match/v5/matches/${id}`);
    const end = m?.info?.gameEndTimestamp ?? (m ? m.info.gameStartTimestamp + m.info.gameDuration * 1000 : 0);
    if (end > since && m.info.gameDuration >= 300) games.push({ id, end });
  }
  return games;
}
