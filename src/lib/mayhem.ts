// ARAM: Mayhem data: augments come from scripts/mayhem-data.mjs (game files via CommunityDragon),
// win rates from the collector (src/data/mayhem/<platform>.json).
import data from '../data/mayhem/augments.json';

export interface MayhemAugment { id: number; name: string; rarity: 'Silver' | 'Gold' | 'Prismatic' | 'Special'; desc: string; quest: boolean; ability: boolean; icon: string }
export interface Headliner { name: string; short: string; long: string }
export interface WinStat { games: number; winRate: number }
export interface MayhemSummary {
  patch: string; matches: number; updated: string;
  champs: Record<string, WinStat & {
    augs: ({ id: number } & WinStat)[];
    allAugs?: [number, number, number][]; // [augment id, games, wins]
    items?: ({ id: string } & WinStat)[]; boots?: ({ id: string } & WinStat)[]; spells?: ({ id: string } & WinStat)[];
  }>;
  augs: Record<string, WinStat & { champs: ({ champ: string } & WinStat)[] }>;
}
export interface MayhemFile { region: string; current: MayhemSummary; previous: MayhemSummary | null }

export const MAYHEM_AUGMENTS = data.augments as MayhemAugment[];
export const HEADLINERS = data.headliners as Headliner[];

// Win rate pulled toward 50% for small samples.
const PRIOR = 30;
export const adjustedWin = (s: WinStat) => (s.winRate * s.games + 0.5 * PRIOR) / (s.games + PRIOR);

const TIER_SHARE = [0.08, 0.2, 0.3, 0.22, 0.12, 0.08];
export function mayhemTiers(sum: MayhemSummary, minGames: number) {
  const rows = Object.entries(sum.champs)
    .filter(([, s]) => s.games >= minGames)
    .map(([champ, s]) => ({ champ, ...s, score: adjustedWin(s), tier: 'C' }))
    .sort((a, b) => b.score - a.score);
  const tiers = ['S', 'A', 'B', 'C', 'D', 'F'];
  let i = 0;
  TIER_SHARE.forEach((share, t) => {
    const end = t === TIER_SHARE.length - 1 ? rows.length : Math.round(i + share * rows.length);
    for (; i < end && i < rows.length; i++) rows[i].tier = tiers[t];
  });
  return rows;
}
