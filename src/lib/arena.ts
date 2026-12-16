// Arena augments (CommunityDragon) and Arena stats (scripts/collect.mjs).

export interface ArenaStat { games: number; avgPlace: number; firstRate: number; top3Rate: number }
export interface ArenaSummary {
  patch: string; matches: number; updated: string;
  champs: Record<string, ArenaStat & { augs: (ArenaStat & { id: number })[] }>;
  augs: Record<string, ArenaStat>;
}
export interface ArenaFile { region: string; current: ArenaSummary; previous: ArenaSummary | null }

export interface Augment { id: number; name: string; rarity: string; desc: string; icon: string }

export const RARITY: Record<number, string> = { 0: 'Silver', 1: 'Gold', 2: 'Prismatic', 4: 'Special' };

const fmt = (n: number) => (Math.abs(n - Math.round(n)) < 0.01 ? String(Math.round(n)) : String(+n.toFixed(2)));

// Fill in @Value@ and @Value*100@ placeholders and drop the client's markup.
function describe(text: string, values: Record<string, number[]>) {
  return text
    .replace(/@([A-Za-z0-9_.]+)(?:\*(-?[\d.]+))?@/g, (_, key, mult) => {
      const v = values[key];
      if (!v) return '';
      const n = (v[1] ?? v[0]) * (mult ? Number(mult) : 1);
      return fmt(n);
    })
    .replace(/\{\{[^}]*\}\}/g, '')
    .replace(/%i:[^%]*%/g, '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/\(\s*\)/g, '')
    .replace(/\s+([.,%])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

let cache: Promise<Augment[]> | undefined;
export function getArenaAugments(): Promise<Augment[]> {
  cache ??= (async () => {
    try {
      const res = await fetch('https://raw.communitydragon.org/latest/cdragon/arena/en_us.json', {
        headers: { 'user-agent': 'lol-stats-site-build' },
      });
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as {
        augments: { id: number; name: string; rarity: number; desc: string; tooltip: string; dataValues: Record<string, number[]> }[];
      };
      return data.augments
        .filter((a) => a.name)
        .map((a) => ({
          id: a.id,
          name: a.name,
          rarity: RARITY[a.rarity] ?? 'Special',
          desc: describe(a.desc || '', a.dataValues ?? {}) || describe(a.tooltip || '', a.dataValues ?? {}),
          icon: `/augments/${a.id}.webp`,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch (e) {
      console.warn(`Arena augments unavailable: ${e}`);
      return [];
    }
  })();
  return cache;
}

// Placement pulled toward the middle (3.5 of 6) for small samples.
const PRIOR = 20;
export const adjustedPlace = (s: ArenaStat) => (s.avgPlace * s.games + 3.5 * PRIOR) / (s.games + PRIOR);

const TIER_SHARE = [0.08, 0.2, 0.3, 0.22, 0.12, 0.08];
export function arenaTiers(sum: ArenaSummary, minGames: number) {
  const rows = Object.entries(sum.champs)
    .filter(([, s]) => s.games >= minGames)
    .map(([champ, s]) => ({ champ, ...s, score: adjustedPlace(s), tier: 'C' }))
    .sort((a, b) => a.score - b.score);
  const tiers = ['S', 'A', 'B', 'C', 'D', 'F'];
  let i = 0;
  TIER_SHARE.forEach((share, t) => {
    const end = t === TIER_SHARE.length - 1 ? rows.length : Math.round(i + share * rows.length);
    for (; i < end && i < rows.length; i++) rows[i].tier = tiers[t];
  });
  return rows;
}
