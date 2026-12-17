// Arena augments (CommunityDragon) and Arena stats (scripts/collect.mjs).

export interface ArenaStat { games: number; avgPlace: number; firstRate: number; top3Rate: number }
export interface ArenaSummary {
  patch: string; matches: number; updated: string;
  champs: Record<string, ArenaStat & { augs: (ArenaStat & { id: number })[] }>;
  augs: Record<string, ArenaStat & { champs?: (ArenaStat & { champ: string })[]; pickedBy?: number }>;
}
export interface ArenaFile { region: string; current: ArenaSummary; previous: ArenaSummary | null }

export interface Augment { id: number; name: string; rarity: string; desc: string; icon: string }

// Augments only offered to one champion (Riot's data doesn't mark these, so they're listed by hand).
export const CHAMPION_AUGMENTS: Record<number, string> = {
  314: 'Sylas', // Unshackled: hijack your ally's ultimate
  327: 'Zaahen', // Undying Guard
  319: 'Yunara', // Quest: Three Sacred Treasures
};

// Augments that only pay off with certain kinds of abilities, grouped by mechanic.
export const SYNERGIES: { name: string; hint: string; ids: number[] }[] = [
  { name: 'Spinning abilities', hint: 'Garen, Darius, Katarina, Mordekaiser and others with spin abilities', ids: [214] },
  { name: 'Dashes, leaps and blinks', hint: 'Champions with mobility abilities', ids: [19, 27, 63, 73, 221, 321, 330] },
  { name: 'Ultimates', hint: 'Short-cooldown or game-changing ultimates', ids: [11, 88, 112, 194, 211, 233] },
  { name: 'Stealth and clones', hint: 'Shaco, Evelynn, Twitch, Leblanc, Neeko and others', ids: [236, 207] },
  { name: 'Crowd control', hint: 'Champions with stuns, roots and knock-ups', ids: [136, 42, 85, 18, 218] },
  { name: 'Healing and shielding', hint: 'Enchanters and sustain champions', ids: [141, 76, 198, 343, 118, 215, 15] },
  { name: 'Attacks and on-hit', hint: 'Marksmen and on-hit fighters', ids: [29, 107, 87, 225, 220, 58, 36, 81] },
  { name: 'Critical strikes', hint: 'Crit marksmen and fighters', ids: [336, 47, 48, 92, 77] },
  { name: 'Long range', hint: 'Artillery mages and long-range marksmen', ids: [86, 113] },
  { name: 'Mana', hint: 'Mana-hungry mages and tanks', ids: [311, 56] },
  { name: 'Energy', hint: 'Energized items (Rapid Firecannon, Statikk Shiv and others)', ids: [344] },
];

export const isQuest = (name: string) => /^Quest:/i.test(name);

export const RARITY: Record<number, string> = { 0: 'Silver', 1: 'Gold', 2: 'Prismatic', 4: 'Special' };

const fmt = (n: number) => (Math.abs(n - Math.round(n)) < 0.01 ? String(Math.round(n)) : String(+n.toFixed(2)));

// Fill in @Value@ and @Value*100@ placeholders and drop the client's markup.
function describe(text: string, values: Record<string, number[]>) {
  return text
    .replace(/@([A-Za-z0-9_.:]+)(?:\*(-?[\d.]+))?@/g, (_, key, mult) => {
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

// Prismatic items: Arena-only items (map 30) with 44xxxx ids in Data Dragon.
export interface PrismaticItem { id: string; name: string; image: string; stats: string[]; text: string[]; gold: number }
export async function getPrismaticItems(version: string): Promise<PrismaticItem[]> {
  try {
    const res = await fetch(`https://ddragon.leagueoflegends.com/cdn/${version}/data/en_US/item.json`);
    const data = (await res.json()) as {
      data: Record<string, { name: string; description: string; image: { full: string }; maps?: Record<string, boolean>; gold: { total: number } }>;
    };
    const strip = (s: string) => s
      .replace(/<\/(passive|active)>/gi, ': ')
      .replace(/<\/[^>]+>/g, ' ')
      .replace(/<[^>]+>/g, '')
      .replace(/:\s*\(/g, ' (')
      .replace(/\s+([.,%:)])/g, '$1')
      .replace(/:\s*:/g, ':')
      .replace(/\s+/g, ' ')
      .trim();
    return Object.entries(data.data)
      .filter(([id, it]) => id.startsWith('44') && id.length === 6 && it.maps?.['30'] && it.name)
      .map(([id, it]) => {
        const stats = /<stats>([\s\S]*?)<\/stats>/.exec(it.description)?.[1] ?? '';
        const rest = it.description.replace(/<stats>[\s\S]*?<\/stats>/, '');
        return {
          id,
          name: it.name,
          image: it.image.full,
          gold: it.gold.total,
          stats: stats.split(/<br\s*\/?>/i).map(strip).filter(Boolean),
          // each passive/active starts on its own line
          text: rest.split(/(?:<br\s*\/?>\s*){2,}/i).map(strip).filter(Boolean),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch (e) {
    console.warn(`Prismatic items unavailable: ${e}`);
    return [];
  }
}
