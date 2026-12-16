// Tier list, counters and synergy from the collected builds file (scripts/collect.mjs).

export type Pair = [string, number, number]; // [key, games, wins]
export interface RoleStats {
  role: string; games: number; winRate: number; vs?: Pair[]; with?: Pair[];
}
export interface StatsFile {
  patch: string; matches: number; updated: string; region: string; tiers: string[];
  banMatches?: number; bans?: Record<string, number>;
  champions: Record<string, RoleStats[]>;
}

export const ROLE_ORDER = ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'];
export const ROLE_NAMES: Record<string, string> = {
  TOP: 'Top', JUNGLE: 'Jungle', MIDDLE: 'Mid', BOTTOM: 'Bot', UTILITY: 'Support',
};

// Win rate pulled toward 50% for small samples, so 3-0 doesn't top the list.
const PRIOR = 30;
export const adjusted = (wins: number, games: number) => (wins + PRIOR * 0.5) / (games + PRIOR);

export interface Matchup { champ: string; games: number; winRate: number; adj: number }
const toMatchups = (pairs: Pair[] = []) =>
  pairs.map(([champ, g, w]) => ({ champ, games: g, winRate: w / g, adj: adjusted(w, g) }));

// Lane opponents that beat this champion most (counters) and that it beats most.
export function counters(r: RoleStats, n = 5) {
  const list = toMatchups(r.vs).filter((m) => m.games >= 3);
  const worst = [...list].sort((a, b) => a.adj - b.adj).slice(0, n).filter((m) => m.winRate < 0.5);
  const best = [...list].sort((a, b) => b.adj - a.adj).slice(0, n).filter((m) => m.winRate > 0.5);
  return { worst, best };
}

// Most common teammates per role, with how often they win together.
export function synergy(r: RoleStats, perRole = 3) {
  const byRole: Record<string, (Matchup & { role: string })[]> = {};
  for (const [key, g, w] of r.with ?? []) {
    const [role, champ] = key.split(':');
    (byRole[role] ??= []).push({ role, champ, games: g, winRate: w / g, adj: adjusted(w, g) });
  }
  return ROLE_ORDER.filter((role) => byRole[role]?.length).map((role) => ({
    role,
    list: byRole[role].sort((a, b) => b.games - a.games).slice(0, perRole),
  }));
}

// Which teammates matter most for each role (the duo lanes and the jungler).
export const PARTNER_ROLES: Record<string, string[]> = {
  TOP: ['JUNGLE', 'MIDDLE'], JUNGLE: ['MIDDLE', 'TOP', 'BOTTOM'], MIDDLE: ['JUNGLE', 'TOP'],
  BOTTOM: ['UTILITY', 'JUNGLE'], UTILITY: ['BOTTOM', 'JUNGLE'],
};

export type Partner = Matchup & { role: string };
// Teammates in the partner roles with the best (small-sample-adjusted) win rate together.
export function bestPartners(r: RoleStats, n = 3, minGames = 3): Partner[] {
  const roles = PARTNER_ROLES[r.role] ?? [];
  const list: Partner[] = [];
  for (const [key, g, w] of r.with ?? []) {
    const [role, champ] = key.split(':');
    if (!roles.includes(role) || g < minGames || w / g <= 0.5) continue;
    list.push({ role, champ, games: g, winRate: w / g, adj: adjusted(w, g) });
  }
  return list.sort((a, b) => b.adj - a.adj).slice(0, n);
}

export const TIERS = ['S', 'A', 'B', 'C', 'D', 'F'] as const;
// share of ranked champions per tier, best first
const TIER_SHARE = [0.08, 0.2, 0.3, 0.22, 0.12, 0.08];

export interface TierRow {
  champ: string; role: string; games: number; winRate: number; pickRate: number; banRate: number;
  score: number; tier: string; counters: Matchup[]; partners: Partner[];
}

// Score: small-sample-adjusted win rate, plus a bonus for being picked and banned often
// (popular picks in high elo tend to be strong even at average win rates).
export function tierList(data: StatsFile, minGames: number) {
  const rows: TierRow[] = [];
  const banMatches = data.banMatches ?? 0;
  for (const [champ, roles] of Object.entries(data.champions)) {
    const banRate = banMatches ? (data.bans?.[champ] ?? 0) / banMatches : 0;
    for (const r of roles) {
      if (r.games < minGames) continue;
      const wins = Math.round(r.winRate * r.games);
      const pickRate = r.games / data.matches;
      const score = adjusted(wins, r.games) * 100 + 8 * Math.sqrt(pickRate) + 3 * Math.sqrt(banRate);
      rows.push({
        champ, role: r.role, games: r.games, winRate: r.winRate, pickRate, banRate, score, tier: 'C',
        counters: counters(r, 3).worst,
        partners: bestPartners(r, 3),
      });
    }
  }
  // tiers are given within each role, so every lane has its own S tier
  for (const role of ROLE_ORDER) {
    const list = rows.filter((x) => x.role === role).sort((a, b) => b.score - a.score);
    let i = 0;
    TIER_SHARE.forEach((share, t) => {
      const end = t === TIER_SHARE.length - 1 ? list.length : Math.round(i + share * list.length);
      for (; i < end && i < list.length; i++) list[i].tier = TIERS[t];
    });
  }
  return rows.sort((a, b) => b.score - a.score);
}
