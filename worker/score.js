// Match score (0-10) and MVP/ACE for every player in a game. Shared by the worker (Player Lookup)
// and scripts/pro-soloq.mjs (Pro Builds), so both show the same numbers.
const SCORE_WEIGHTS = {
  kda: 0.25, // (kills + assists) / deaths
  kp: 0.2, // share of team kills taken part in
  damage: 0.2, // damage to champions
  gold: 0.1,
  cspm: 0.1, // CS per minute (vision per minute for supports)
  vision: 0.1,
  tanked: 0.05, // damage taken + mitigated, rewards frontline play
};

export function rawStats(p, kp, minutes) {
  const cs = p.totalMinionsKilled + p.neutralMinionsKilled;
  return {
    kda: (p.kills + p.assists) / Math.max(1, p.deaths),
    kp,
    damage: p.totalDamageDealtToChampions,
    gold: p.goldEarned,
    cspm: p.teamPosition === 'UTILITY' ? p.visionScore / minutes : cs / minutes,
    vision: p.visionScore / minutes,
    tanked: p.totalDamageTaken + p.damageSelfMitigated,
  };
}

// score all 10 participants of a raw match, keyed by puuid
export function scoreMatch(info) {
  const minutes = Math.max(1, info.gameDuration / 60);
  const teamKills = { 100: 0, 200: 0 };
  for (const p of info.participants) teamKills[p.teamId] += p.kills;
  const players = info.participants.map((p) => ({
    puuid: p.puuid,
    win: p.win,
    raw: rawStats(p, (p.kills + p.assists) / Math.max(1, teamKills[p.teamId]), minutes),
  }));
  scorePlayers(players);
  return Object.fromEntries(players.map((p) => [p.puuid, p]));
}

export function scorePlayers(players) {
  const max = (k) => Math.max(...players.map((p) => p.raw[k]), 0.0001);
  const best = Object.fromEntries(Object.keys(SCORE_WEIGHTS).map((k) => [k, max(k)]));
  for (const p of players) {
    let s = 0;
    for (const [k, w] of Object.entries(SCORE_WEIGHTS)) s += w * (p.raw[k] / best[k]);
    p.score = Math.round(s * 100) / 10; // 0-10, one decimal
  }
  [...players].sort((a, b) => b.score - a.score).forEach((p, i) => (p.place = i + 1));
  const top = (win) => players.filter((p) => p.win === win).sort((a, b) => b.score - a.score)[0];
  const mvp = top(true);
  const ace = top(false);
  if (mvp) mvp.badge = 'MVP';
  if (ace) ace.badge = 'ACE';
  for (const p of players) delete p.raw;
}

