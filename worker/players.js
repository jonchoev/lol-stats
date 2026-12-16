// Search suggestions: Riot has no "find players by name" API, so we remember every
// Riot ID the site has seen (lookups, match participants, season games) in D1 and
// suggest from that list as you type.

let ready = false;
async function ensureSchema(db) {
  if (ready) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS players (
      name_lc TEXT NOT NULL, tag_lc TEXT NOT NULL, name TEXT, tag TEXT, platform TEXT,
      icon INTEGER, seen_at INTEGER, PRIMARY KEY (name_lc, tag_lc))`),
    db.prepare('CREATE INDEX IF NOT EXISTS players_seen ON players (name_lc, seen_at)'),
  ]);
  ready = true;
}

/** Remember the 10 (or 16) players of a raw match-v5 response. Never throws. */
export async function rememberMatch(env, m) {
  if (!env.DB || !m?.info?.participants) return;
  const platform = (m.metadata?.matchId ?? '').split('_')[0].toLowerCase() || null;
  await rememberPlayers(env, m.info.participants.map((p) => ({
    name: p.riotIdGameName, tag: p.riotIdTagline, icon: p.profileIcon, platform,
  })));
}

export async function rememberPlayers(env, list) {
  if (!env.DB) return;
  try {
    await ensureSchema(env.DB);
    const now = Date.now();
    const rows = list.filter((p) => p.name && p.tag);
    if (!rows.length) return;
    await env.DB.batch(rows.map((p) => env.DB
      .prepare(`INSERT INTO players VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(name_lc, tag_lc) DO UPDATE SET name = excluded.name, tag = excluded.tag,
          icon = COALESCE(excluded.icon, players.icon), platform = COALESCE(excluded.platform, players.platform), seen_at = excluded.seen_at`)
      .bind(p.name.toLowerCase(), p.tag.toLowerCase(), p.name, p.tag, p.platform ?? null, p.icon ?? null, now)));
  } catch (e) {
    console.error('remember players failed', e);
  }
}

/** Up to 8 Riot IDs starting with what was typed ("Name" or "Name#TA"). */
export async function searchPlayers(env, q) {
  if (!env.DB) return [];
  await ensureSchema(env.DB);
  const [name, tag] = q.toLowerCase().split('#');
  const n = name.trim();
  if (!n) return [];
  const like = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`) + '%';
  const { results } = tag != null
    ? await env.DB.prepare(`SELECT name, tag, platform, icon FROM players
        WHERE name_lc = ? AND tag_lc LIKE ? ESCAPE '\\' ORDER BY seen_at DESC LIMIT 8`).bind(n, like(tag.trim())).all()
    : await env.DB.prepare(`SELECT name, tag, platform, icon FROM players
        WHERE name_lc LIKE ? ESCAPE '\\' ORDER BY (name_lc = ?) DESC, seen_at DESC LIMIT 8`).bind(like(n), n).all();
  return results;
}
