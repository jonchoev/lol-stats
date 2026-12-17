// Matchup planner (/matchup): build-time data for the page.
// Base builds come from the collected builds file; matchup and team-makeup data from
// the planner file written by scripts/lab.mjs. The recommendation itself runs in the browser.
import { getAllItems, getChampion, getChampions, latestVersion, img } from './ddragon';

type Pair3 = [number, number, number];
type Pair2 = [number, number];
interface Counted { key: string; games: number; winRate: number }
interface BuildRole {
  role: string; games: number; winRate: number;
  core: Counted[]; slot4: Counted[]; slot5: Counted[]; slot6: Counted[];
  starting: Counted[]; boots: Counted[]; vs?: [string, number, number][]; with?: [string, number, number][];
}
export interface LabRole {
  g: number; w: number; sd?: Record<string, Pair2>; it: Record<string, Pair3>; st: [string, Pair2][];
  tg: Record<string, Pair2>; ti: Record<string, Record<string, Pair2>>;
  vo: Record<string, Record<string, Pair2>>;
}
export interface LabFile {
  patch: string; matches: number; thr: Record<string, number> | null;
  prof: Record<string, number[]>; champs: Record<string, Record<string, LabRole>>;
}

const buildFiles = import.meta.glob<{ default: { patch: string; matches: number; champions: Record<string, BuildRole[]> } }>(
  '../data/builds/*.json', { eager: true },
);
const labFiles = import.meta.glob<{ default: LabFile }>('../data/lab/*.json', { eager: true });
export const BUILDS = buildFiles['../data/builds/na1.json']?.default;
export const LAB = labFiles['../data/lab/na1.json']?.default;

// Used until enough games are collected for real thresholds (rough values from a sample of
// Emerald+ games: 70th percentile of teams).
const DEFAULT_THR = { ad: 0.58, ap: 0.47, heal: 1570, tank: 4040, cc: 4.8 };
// Champions known for heavy healing, for the fallback profile
const HEALERS = new Set(['Soraka', 'Yuumi', 'Sona', 'Nami', 'Aatrox', 'Vladimir', 'Sylas', 'Warwick', 'DrMundo', 'Swain',
  'Fiddlesticks', 'Briar', 'Olaf', 'Illaoi', 'Senna', 'Seraphine', 'Milio', 'Maokai', 'Darius', 'Volibear', 'Trundle', 'Zac',
  'Mordekaiser', 'Gwen', 'Samira', 'Yone', 'Yasuo', 'Irelia', 'Fiora', 'Kayn', 'Nidalee', 'Renekton', 'Sett', 'Ivern', 'Taric']);

export async function plannerMeta() {
  const [champs, items, version] = await Promise.all([getChampions(), getAllItems(), latestVersion()]);
  const details = await Promise.all(champs.map((c) => getChampion(c.id)));
  const roleGames = (id: string) => (BUILDS?.champions[id] ?? []).map((r) => [r.role, r.games, Math.round(r.winRate * r.games)] as [string, number, number]);

  // champion profiles: [games, phys/min, magic/min, true/min, heal/min, mitigated/min, cc s/min]
  const prof: Record<string, number[]> = {};
  for (const c of details) {
    const p = LAB?.prof[c.id];
    if (p && p[0] >= 5) { prof[c.id] = p; continue; }
    const tank = c.tags.includes('Tank') ? 1 : c.tags.includes('Fighter') ? 0.6 : 0.25;
    const dmg = 650;
    const phys = c.info.attack / (c.info.attack + c.info.magic || 1);
    prof[c.id] = [0, dmg * phys, dmg * (1 - phys), 40, HEALERS.has(c.id) ? 450 : 150, 1100 * tank + 200, c.info.defense > 6 ? 1.4 : 0.8];
  }

  // finished Summoner's Rift items (and tier-2 boots) with the flags the recommender uses
  const passive = (d: string) => [...d.matchAll(/<passive>([^<]+)<\/passive>/g)].map((m) => m[1]);
  const isBoots = (i: (typeof items)[string]) => i.tags?.includes('Boots') && i.from?.includes('1001');
  const it: Record<string, { n: string; i: string; f: string[]; p: string[]; g: number; b: boolean }> = {};
  for (const [id, i] of Object.entries(items)) {
    if (id.length !== 4 || !i.maps['11'] || !i.gold.purchasable || i.requiredChampion) continue;
    const boots = isBoots(i);
    const legendary = !i.into?.length && i.gold.total >= 2000 && !i.tags?.includes('Consumable');
    if (!boots && !legendary) continue;
    const s = (i as unknown as { stats: Record<string, number> }).stats ?? {};
    const d = i.description;
    const f: string[] = [];
    if (s.FlatPhysicalDamageMod) f.push('ad');
    if (s.FlatMagicDamageMod) f.push('ap');
    if (s.PercentAttackSpeedMod) f.push('as');
    if (s.FlatCritChanceMod) f.push('crit');
    if (s.FlatHPPoolMod) f.push('hp');
    if (s.FlatArmorMod) f.push('ar');
    if (s.FlatSpellBlockMod) f.push('mr');
    // % penetration / armor shred is what beats tanks; flat Lethality is not
    if (/%(?:<\/?[a-zA-Z]+>|\s)*(?:Armor|Magic) Penetration/.test(d) || /(reduc|shred)\w*[^.]{0,30}Armor/i.test(d)) f.push('pen');
    if (/Lethality/.test(d)) f.push('leth');
    if (/Grievous Wounds|<keyword>Wounds/i.test(d)) f.push('gw');
    if (/Tenacity/i.test(d)) f.push('ten');
    if (/(max(imum)?|current|missing) Health (physical |magic )?damage|% (of )?(the target's )?(max(imum)?|current) Health/i.test(d)) f.push('pct');
    it[id] = { n: i.name, i: img.item(version, i.image.full), f, p: [...new Set(passive(d))], g: i.gold.total, b: !!boots };
  }

  // Trait thresholds for picked teams: the 75th (healing 80th) percentile of random teams built the same way
  // (sum of champion profiles), with champions drawn per role by how often they're played.
  const pool: Record<string, [string, number][]> = {};
  for (const c of details) {
    for (const [r, g] of roleGames(c.id)) (pool[r] ??= []).push([c.id, g]);
  }
  let seed = 12345;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const draw = (list: [string, number][]) => {
    const total = list.reduce((t, x) => t + x[1], 0);
    let x = rand() * total;
    for (const [id, g] of list) if ((x -= g) <= 0) return id;
    return list[list.length - 1][0];
  };
  const roles = ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'].filter((r) => pool[r]?.length);
  const sims: number[][] = [];
  for (let n = 0; n < 4000 && roles.length === 5; n++) {
    const s = [0, 0, 0, 0, 0, 0];
    for (const r of roles) { const p = prof[draw(pool[r])]; for (let i = 0; i < 6; i++) s[i] += p[i + 1]; }
    const dmg = s[0] + s[1] + s[2] || 1;
    sims.push([s[0] / dmg, s[1] / dmg, s[3], s[4], s[5]]);
  }
  const q = (i: number, p = 0.75) => { const v = sims.map((x) => x[i]).sort((a, b) => a - b); return v[Math.floor(v.length * p)]; };
  const thr = sims.length
    ? { ad: +q(0).toFixed(3), ap: +q(1).toFixed(3), heal: Math.round(q(2, 0.8)), tank: Math.round(q(3)), cc: +q(4).toFixed(2) }
    : DEFAULT_THR;

  // average profile per role (weighted by games), used for empty slots
  const roleAvg: Record<string, number[]> = {};
  for (const r of roles) {
    const tot = pool[r].reduce((t, x) => t + x[1], 0);
    roleAvg[r] = [0, 1, 2, 3, 4, 5, 6].map((i) => pool[r].reduce((t, [id, g]) => t + prof[id][i] * g, 0) / tot);
  }

  return {
    version,
    roleAvg,
    champs: details.map((c) => ({
      id: c.id, n: c.name, i: img.champion(version, c.image.full), r: roleGames(c.id),
    })),
    prof,
    thr,
    items: it,
    labMatches: LAB?.matches ?? 0,
    matches: BUILDS?.matches ?? 0,
    patch: BUILDS?.patch ?? '',
  };
}

/** Per-champion data the page fetches when a champion is picked as "you". */
export function plannerChamp(id: string) {
  const roles: Record<string, unknown> = {};
  for (const r of BUILDS?.champions[id] ?? []) {
    roles[r.role] = {
      games: r.games, winRate: r.winRate,
      core: r.core.map((c) => [c.key, c.games, c.winRate]),
      later: [...r.slot4, ...r.slot5, ...r.slot6].map((c) => [c.key, c.games, c.winRate]),
      slots: [r.slot4.length, r.slot5.length, r.slot6.length],
      starting: r.starting.map((c) => [c.key, c.games, c.winRate]),
      boots: r.boots.map((c) => [c.key, c.games, c.winRate]),
      vs: r.vs ?? [],
      with: r.with ?? [],
      lab: LAB?.champs[id]?.[r.role] ?? null,
    };
  }
  // a role only in the planner data (rare)
  for (const [role, l] of Object.entries(LAB?.champs[id] ?? {})) {
    if (!roles[role]) roles[role] = { games: l.g, winRate: l.w / l.g, core: [], later: [], slots: [0, 0, 0], starting: [], boots: [], vs: [], with: [], lab: l };
  }
  return roles;
}
