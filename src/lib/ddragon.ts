// Data Dragon: Riot's free static data CDN. Updated every patch, no API key needed.
// All fetches run at build time, so visitors never hit Riot directly.

const BASE = 'https://ddragon.leagueoflegends.com';
const LANG = 'en_US';

export interface ChampionSummary {
  id: string;
  key: string;
  name: string;
  title: string;
  tags: string[];
  image: { full: string };
}

export interface Spell {
  id: string;
  name: string;
  description: string;
  cooldownBurn: string;
  costBurn: string;
  rangeBurn: string;
  image: { full: string };
}

export interface ChampionDetail extends ChampionSummary {
  lore: string;
  allytips: string[];
  enemytips: string[];
  info: { attack: number; defense: number; magic: number; difficulty: number };
  partype: string;
  stats: Record<string, number>;
  passive: { name: string; description: string; image: { full: string } };
  spells: Spell[];
  skins: { id: string; num: number; name: string; chromas: boolean; parentSkin?: number }[];
}

export interface Item {
  name: string;
  plaintext: string;
  description: string;
  gold: { total: number; purchasable: boolean };
  maps: Record<string, boolean>;
  tags: string[];
  into?: string[];
  from?: string[];
  inStore?: boolean;
  requiredChampion?: string;
  image: { full: string };
}

const cache = new Map<string, Promise<unknown>>();

async function getJson<T>(url: string): Promise<T> {
  if (!cache.has(url)) {
    cache.set(
      url,
      fetch(url).then((r) => {
        if (!r.ok) throw new Error(`Data Dragon ${r.status} for ${url}`);
        return r.json();
      }),
    );
  }
  return cache.get(url) as Promise<T>;
}

export async function latestVersion(): Promise<string> {
  const versions = await getJson<string[]>(`${BASE}/api/versions.json`);
  return versions[0];
}

export async function getChampions(): Promise<ChampionSummary[]> {
  const v = await latestVersion();
  const data = await getJson<{ data: Record<string, ChampionSummary> }>(
    `${BASE}/cdn/${v}/data/${LANG}/champion.json`,
  );
  return Object.values(data.data).sort((a, b) => a.name.localeCompare(b.name));
}

export async function getChampion(id: string): Promise<ChampionDetail> {
  const v = await latestVersion();
  const data = await getJson<{ data: Record<string, ChampionDetail> }>(
    `${BASE}/cdn/${v}/data/${LANG}/champion/${id}.json`,
  );
  return data.data[id];
}

/** Items buyable on Summoner's Rift (map 11). */
export async function getItems(): Promise<(Item & { id: string })[]> {
  const v = await latestVersion();
  const data = await getJson<{ data: Record<string, Item> }>(
    `${BASE}/cdn/${v}/data/${LANG}/item.json`,
  );
  return Object.entries(data.data)
    .map(([id, item]) => ({ id, ...item }))
    .filter(
      (i) => i.maps['11'] && i.gold.purchasable && i.inStore !== false && !i.requiredChampion,
    )
    // Some items appear several times under mode-specific ids; keep the lowest id.
    .sort((a, b) => Number(a.id) - Number(b.id))
    .filter((i, idx, all) => all.findIndex((x) => x.name === i.name) === idx)
    .sort((a, b) => b.gold.total - a.gold.total);
}

export const img = {
  champion: (v: string, file: string) => `${BASE}/cdn/${v}/img/champion/${file}`,
  spell: (v: string, file: string) => `${BASE}/cdn/${v}/img/spell/${file}`,
  passive: (v: string, file: string) => `${BASE}/cdn/${v}/img/passive/${file}`,
  item: (v: string, file: string) => `${BASE}/cdn/${v}/img/item/${file}`,
  splash: (id: string) => `${BASE}/cdn/img/champion/splash/${id}_0.jpg`,
};

/** Data Dragon descriptions contain custom tags; keep only safe formatting. */
export function cleanHtml(s: string): string {
  return s
    .replace(/<br\s*\/?>/gi, '<br>')
    .replace(/<(?!br>)[^>]+>/gi, '');
}

export interface Rune {
  id: number;
  key: string;
  icon: string;
  name: string;
}
export interface RuneTree extends Rune {
  slots: { runes: Rune[] }[];
}

export async function getRuneTrees(): Promise<RuneTree[]> {
  const v = await latestVersion();
  return getJson<RuneTree[]>(`${BASE}/cdn/${v}/data/${LANG}/runesReforged.json`);
}

export const runeIcon = (icon: string) => `${BASE}/cdn/img/${icon}`;

/** Stat shard ids are not in Data Dragon. */
export const SHARDS: Record<string, string> = {
  '5001': 'Health (scaling)',
  '5005': 'Attack speed',
  '5007': 'Ability haste',
  '5008': 'Adaptive force',
  '5010': 'Move speed',
  '5011': 'Health',
  '5013': 'Tenacity and slow resist',
};

export async function getSummonerSpells(): Promise<{ key: string; name: string; image: { full: string } }[]> {
  const v = await latestVersion();
  const data = await getJson<{ data: Record<string, { key: string; name: string; image: { full: string } }> }>(
    `${BASE}/cdn/${v}/data/${LANG}/summoner.json`,
  );
  // Data Dragon also lists "_Jade" copies of the spells (a legacy mode) with the old classic art.
  // Keep the real spells, and point each Jade id at the matching real spell so old ids still get today's icon.
  const all = Object.entries(data.data);
  const real = all.filter(([id]) => !/_Jade$/.test(id)).map(([, s]) => s);
  const byName = new Map(real.map((s) => [s.name, s]));
  const alias = all.filter(([id]) => /_Jade$/.test(id)).flatMap(([, s]) => { const r = byName.get(s.name); return r ? [{ ...r, key: s.key }] : []; });
  return [...real, ...alias];
}

export const profileIcon = (v: string, id: number) => `${BASE}/cdn/${v}/img/profileicon/${id}.png`;

/** Every item name by id, including ones not sold on Summoner's Rift. */
export async function getItemNames(): Promise<Record<string, string>> {
  const v = await latestVersion();
  const data = await getJson<{ data: Record<string, Item> }>(`${BASE}/cdn/${v}/data/${LANG}/item.json`);
  return Object.fromEntries(Object.entries(data.data).map(([id, i]) => [id, i.name]));
}

/** Tier 3 boots: upgrades of tier 2 boots (the mid lane quest reward). */
export async function getTier3Boots(): Promise<string[]> {
  const v = await latestVersion();
  const data = await getJson<{ data: Record<string, Item> }>(`${BASE}/cdn/${v}/data/${LANG}/item.json`);
  const tier2 = new Set(
    Object.entries(data.data)
      .filter(([, i]) => i.tags?.includes('Boots') && i.from?.includes('1001'))
      .map(([id]) => id),
  );
  return Object.entries(data.data)
    .filter(([, i]) => i.from?.some((f) => tier2.has(f)))
    .map(([id]) => id);
}

/** Split an item description into stat lines and passive/active paragraphs ("Name: text"). */
export function parseItemText(description: string): { stats: string[]; text: string[] } {
  const strip = (s: string) =>
    s
      .replace(/<\/(passive|active)>/gi, ': ')
      .replace(/<\/[^>]+>/g, ' ')
      .replace(/<[^>]+>/g, '')
      .replace(/:\s*\(/g, ' (')
      .replace(/\s+([.,%:)])/g, '$1')
      .replace(/:\s*:/g, ':')
      .replace(/\s+/g, ' ')
      .trim();
  const stats = /<stats>([\s\S]*?)<\/stats>/.exec(description)?.[1] ?? '';
  const rest = description.replace(/<stats>[\s\S]*?<\/stats>/, '');
  return {
    stats: stats.split(/<br\s*\/?>/i).map(strip).filter(Boolean),
    text: rest.split(/(?:<br\s*\/?>\s*){2,}/i).map(strip).filter(Boolean),
  };
}

/** Every item (all maps) by id, for hover cards. */
export async function getAllItems(): Promise<Record<string, Item>> {
  const v = await latestVersion();
  return (await getJson<{ data: Record<string, Item> }>(`${BASE}/cdn/${v}/data/${LANG}/item.json`)).data;
}
