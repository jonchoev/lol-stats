// Pro builds data: pro play (Leaguepedia, scripts/pro-play.mjs) and pros' solo queue
// (Riot API, scripts/pro-soloq.mjs). Both are optional at build time.
import { getRuneTrees, getSummonerSpells, getChampions, runeIcon } from './ddragon';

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
  dur?: number;
}

type PlayFile = { updated: string; since: string; games: { d: string; p: string | null; l: string; t: string; a: string; b: string }[]; players: { g: number; pl: string; tm: string; c: string; r: string; k: number; de: number; a: number; w: number; it: (number | string)[]; tr: number | null; ru: number[]; sh: number[]; sp: string[] }[] };
type SoloFile = { updated: string; days: number; pros: { pl: string; tm: string; r: string; l: string }[]; games: { t: number; s: string; pl: string; p: string | null; c: string; r: string | null; vs: string | null; k: number; de: number; a: number; w: number; it: number[]; tr: number | null; ru: number[]; sh: number[]; sp: string[]; b?: [number, number][]; sk?: string; dur?: number }[] };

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
  };
});

const proInfo = new Map((solo?.pros ?? []).map((p) => [p.pl, p]));
export const SOLO_ROWS: ProRow[] = (solo?.games ?? []).map((g) => {
  const p = proInfo.get(g.pl);
  return {
    kind: 'soloq', date: new Date(g.t).toISOString().slice(0, 16).replace('T', ' '), patch: g.p, league: p?.l ?? '', server: g.s,
    player: g.pl.replace(/\s*\(.*\)$/, ''), team: p?.tm ?? '', vs: g.vs, champ: g.c, role: g.r, k: g.k, d: g.de, a: g.a, win: !!g.w,
    items: g.it, trinket: g.tr, runes: g.ru, shards: g.sh, spells: g.sp, build: g.b, skills: g.sk, dur: g.dur,
  };
});

/** Icons for runes, rune trees and summoner spells, plus champion names. */
export async function proLookups() {
  const [trees, spells, champs] = await Promise.all([getRuneTrees(), getSummonerSpells(), getChampions()]);
  const rune: Record<number, { name: string; icon: string }> = {};
  const treeOf: Record<number, { name: string; icon: string }> = {};
  for (const t of trees) {
    for (const s of t.slots) for (const r of s.runes) { rune[r.id] = { name: r.name, icon: runeIcon(r.icon) }; treeOf[r.id] = { name: t.name, icon: runeIcon(t.icon) }; }
  }
  const spell = Object.fromEntries(spells.map((s) => [s.key, s]));
  const champ = Object.fromEntries(champs.map((c) => [c.id, c]));
  return { rune, treeOf, spell, champ };
}
