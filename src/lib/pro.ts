// Pro builds data: pro play (Leaguepedia, scripts/pro-play.mjs) and pros' solo queue
// (Riot API, scripts/pro-soloq.mjs). Both are optional at build time.
import { getRuneTrees, getSummonerSpells, getChampions, getTier3Boots, getAllItems, runeIcon } from './ddragon';

export interface ProRow {
  kind: 'play' | 'soloq';
  date: string; // ISO-ish, for sorting
  patch: string | null;
  league: string;
  player: string;
  team: string;
  vs: string | null; // opposing team (pro play) or lane opponent champion id (solo queue)
  event?: string;
  server?: string;
  champ: string;
  role: string | null;
  k: number; d: number; a: number; win: boolean;
  items: (number | string)[];
  trinket: number | null;
  runes: number[];
  shards: number[];
  spells: string[];
  build?: [number, number][]; // [seconds, item id] purchases (solo queue only)
  skills?: string; // e.g. "QEWQQRQ..." (solo queue only)
  dur?: number | null;
  // match line stats (from runs after Dec 18): CS, damage, vision, kill participation, score, place, MVP/ACE
  cs?: number | null; dmg?: number | null; vis?: number | null; kp?: number | null; sc?: number | null; pc?: number | null; bd?: string | null;
}

type PlayFile = { updated: string; since: string; games: { d: string; p: string | null; l: string; t: string; a: string; b: string }[]; players: { g: number; pl: string; tm: string; c: string; r: string; k: number; de: number; a: number; w: number; it: (number | string)[]; tr: number | null; ru: number[]; sh: number[]; sp: string[]; cs?: number | null; dmg?: number | null; vis?: number | null; kp?: number; sc?: number; pc?: number; bd?: string; dur?: number | null }[] };
type SoloFile = { updated: string; days: number; pros: { pl: string; tm: string; r: string; l: string }[]; games: { t: number; s: string; pl: string; p: string | null; c: string; r: string | null; vs: string | null; k: number; de: number; a: number; w: number; it: number[]; tr: number | null; ru: number[]; sh: number[]; sp: string[]; b?: [number, number][]; sk?: string; dur?: number; cs?: number; dmg?: number; vis?: number; kp?: number; sc?: number; pc?: number; bd?: string }[] };

const files = import.meta.glob<{ default: unknown }>('../data/pro/*.json', { eager: true });
const play = files['../data/pro/play.json']?.default as PlayFile | undefined;
const solo = files['../data/pro/soloq.json']?.default as SoloFile | undefined;

export const PLAY_UPDATED = play?.updated ?? null;
export const SOLO_UPDATED = solo?.updated ?? null;
export const SOLO_DAYS = solo?.days ?? 21;

export const PLAY_ROWS: ProRow[] = (play?.players ?? []).map((p) => {
  const g = play!.games[p.g];
  return {
    kind: 'play', date: g.d, patch: g.p, league: g.l, event: g.t, player: p.pl.replace(/\s*\(.*\)$/, ''), team: p.tm, vs: p.tm === g.a ? g.b : g.a,
    champ: p.c, role: p.r, k: p.k, d: p.de, a: p.a, win: !!p.w, items: p.it, trinket: p.tr, runes: p.ru, shards: p.sh, spells: p.sp,
    dur: p.dur, cs: p.cs, dmg: p.dmg, vis: p.vis, kp: p.kp, sc: p.sc, pc: p.pc, bd: p.bd,
  };
});

const proInfo = new Map((solo?.pros ?? []).map((p) => [p.pl, p]));
export const SOLO_ROWS: ProRow[] = (solo?.games ?? []).map((g) => {
  const p = proInfo.get(g.pl);
  return {
    kind: 'soloq', date: new Date(g.t).toISOString().slice(0, 16).replace('T', ' '), patch: g.p, league: p?.l ?? '', server: g.s,
    player: g.pl.replace(/\s*\(.*\)$/, ''), team: p?.tm ?? '', vs: g.vs, champ: g.c, role: g.r, k: g.k, d: g.de, a: g.a, win: !!g.w,
    items: g.it, trinket: g.tr, runes: g.ru, shards: g.sh, spells: g.sp, build: g.b, skills: g.sk, dur: g.dur,
    cs: g.cs, dmg: g.dmg, vis: g.vis, kp: g.kp, sc: g.sc, pc: g.pc, bd: g.bd,
  };
});

/** URL-safe id for a pro's page, e.g. "Faker" -> "faker", "Ruler" -> "ruler". */
export const proSlug = (name: string) => name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'player';

/** Every pro in the data, with their latest team and league, most games first. */
export const PLAYERS = (() => {
  const m = new Map<string, { name: string; slug: string; team: string; league: string; role: string | null; games: number; last: string }>();
  for (const r of [...PLAY_ROWS, ...SOLO_ROWS]) {
    const e = m.get(r.player) ?? { name: r.player, slug: '', team: r.team, league: r.league, role: r.role, games: 0, last: '' };
    e.games++;
    if (r.date > e.last) { e.last = r.date; if (r.team) e.team = r.team; if (r.league) e.league = r.league; if (r.role) e.role = r.role; }
    m.set(r.player, e);
  }
  const used = new Set<string>();
  const list = [...m.values()].sort((a, b) => b.games - a.games);
  for (const p of list) {
    let s = proSlug(p.name), n = 2;
    while (used.has(s)) s = `${proSlug(p.name)}-${n++}`;
    used.add(s);
    p.slug = s;
  }
  return list;
})();
export const playerSlug = Object.fromEntries(PLAYERS.map((p) => [p.name, p.slug]));

/** Icons for runes, rune trees and summoner spells, plus champion names. */
export async function proLookups() {
  const [trees, spells, champs, t3, allItems] = await Promise.all([getRuneTrees(), getSummonerSpells(), getChampions(), getTier3Boots(), getAllItems()]);
  const rune: Record<number, { name: string; icon: string }> = {};
  const treeOf: Record<number, { name: string; icon: string }> = {};
  for (const t of trees) {
    for (const s of t.slots) for (const r of s.runes) { rune[r.id] = { name: r.name, icon: runeIcon(r.icon) }; treeOf[r.id] = { name: t.name, icon: runeIcon(t.icon) }; }
  }
  const spell = Object.fromEntries(spells.map((s) => [s.key, s]));
  const champ = Object.fromEntries(champs.map((c) => [c.id, c]));
  // for the role quest slot: tier 3 boots (mid lane reward) and any boots (bot lane reward)
  const tier3Boots = new Set(t3.map(Number));
  const boots = new Set(Object.entries(allItems).filter(([, i]) => i.tags?.includes('Boots')).map(([id]) => Number(id)));
  return { rune, treeOf, spell, champ, tier3Boots, boots };
}
