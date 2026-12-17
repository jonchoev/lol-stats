// Patch changes, worked out by comparing Data Dragon files of two patches (build time only).
// Data Dragon has base stats, cooldowns, costs, ranges, item stats/costs/text, rune text and skins.
// It does not carry most ability damage numbers, so the official notes link covers the rest.
import { parseItemText } from './ddragon';

const ABILITY_FILES = import.meta.glob<{ default: { champs: Record<string, Change[]> } }>('../data/patch/*.json', { eager: true });

const BASE = 'https://ddragon.leagueoflegends.com';
const cache = new Map<string, Promise<any>>();
const get = (url: string) => {
  if (!cache.has(url)) cache.set(url, fetch(url).then((r) => { if (!r.ok) throw new Error(`${r.status} ${url}`); return r.json(); }));
  return cache.get(url)!;
};

export type Word = { t: string; k: 0 | 1 | -1 }; // 0 same, 1 added, -1 removed
export interface Change { label: string; before?: string; after?: string; words?: Word[]; note?: string }
export interface ChampChange { id: string; name: string; image: string; isNew: boolean; changes: Change[] }
export interface ItemChange { id: string; name: string; image: string; isNew: boolean; removed: boolean; changes: Change[] }
export interface RuneChange { name: string; icon: string; changes: Change[] }
export interface NewSkin { champ: string; champName: string; name: string; num: number }
export interface PatchDiff { version: string; prev: string; label: string; officialUrl: string; champs: ChampChange[]; items: ItemChange[]; runes: RuneChange[]; skins: NewSkin[] }

/** Data Dragon "16.24.1" is the 2026 patch "26.24". */
export const patchLabel = (v: string) => { const [a, b] = v.split('.'); return `${Number(a) + 10}.${b}`; };
export const officialUrl = (v: string) => `https://www.leagueoflegends.com/en-us/news/game-updates/patch-${patchLabel(v).replace('.', '-')}-notes/`;

const STAT: Record<string, string> = {
  hp: 'Health', hpperlevel: 'Health per level', mp: 'Mana', mpperlevel: 'Mana per level', movespeed: 'Move speed',
  armor: 'Armor', armorperlevel: 'Armor per level', spellblock: 'Magic resist', spellblockperlevel: 'Magic resist per level',
  attackrange: 'Attack range', hpregen: 'Health regen', hpregenperlevel: 'Health regen per level', mpregen: 'Mana regen',
  mpregenperlevel: 'Mana regen per level', crit: 'Crit', critperlevel: 'Crit per level', attackdamage: 'Attack damage',
  attackdamageperlevel: 'Attack damage per level', attackspeedperlevel: 'Attack speed per level', attackspeed: 'Attack speed',
};
const KEYS = ['Q', 'W', 'E', 'R'];
const plain = (s: string) => s.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

/** Word-level diff (LCS), so a reworded line shows just what changed. */
export function diffWords(a: string, b: string): Word[] {
  const x = a.split(/(\s+)/), y = b.split(/(\s+)/);
  const n = x.length, m = y.length;
  if (n * m > 400000) return [{ t: a, k: -1 }, { t: ' ', k: 0 }, { t: b, k: 1 }];
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out: Word[] = [];
  const push = (t: string, k: 0 | 1 | -1) => { const last = out[out.length - 1]; if (last && last.k === k) last.t += t; else out.push({ t, k }); };
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) { push(x[i], 0); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) push(x[i++], -1);
    else push(y[j++], 1);
  }
  while (i < n) push(x[i++], -1);
  while (j < m) push(y[j++], 1);
  return out;
}

const textChange = (label: string, a: string, b: string): Change | null => (a === b ? null : { label, words: diffWords(a, b) });
const lineChanges = (label: string, a: string[], b: string[]): Change[] => {
  const out: Change[] = [];
  const gone = a.filter((s) => !b.includes(s)), added = b.filter((s) => !a.includes(s));
  const n = Math.max(gone.length, added.length);
  for (let i = 0; i < n; i++) {
    if (gone[i] && added[i]) out.push({ label, before: gone[i], after: added[i] });
    else if (added[i]) out.push({ label, after: added[i], note: 'new' });
    else out.push({ label, before: gone[i], note: 'removed' });
  }
  return out;
};

export async function getVersions(n: number): Promise<string[]> {
  return ((await get(`${BASE}/api/versions.json`)) as string[]).filter((v) => /^\d+\.\d+\.\d+$/.test(v)).slice(0, n);
}

export async function patchDiff(version: string, prev: string): Promise<PatchDiff> {
  const url = (v: string, f: string) => `${BASE}/cdn/${v}/data/en_US/${f}.json`;
  const [cA, cB, iA, iB, rA, rB] = await Promise.all([
    get(url(prev, 'championFull')), get(url(version, 'championFull')),
    get(url(prev, 'item')), get(url(version, 'item')),
    get(url(prev, 'runesReforged')), get(url(version, 'runesReforged')),
  ]);

  const champs: ChampChange[] = [];
  const skins: NewSkin[] = [];
  for (const [id, b] of Object.entries<any>(cB.data)) {
    const a = cA.data[id];
    if (!a) { champs.push({ id, name: b.name, image: b.image.full, isNew: true, changes: [] }); continue; }
    const changes: Change[] = [];
    for (const [k, label] of Object.entries(STAT)) {
      if (a.stats[k] !== b.stats[k]) changes.push({ label: `Base stats: ${label}`, before: String(a.stats[k]), after: String(b.stats[k]) });
    }
    const pt = textChange(`Passive: ${b.passive.name}`, plain(a.passive.description), plain(b.passive.description));
    if (pt) changes.push(pt);
    b.spells.forEach((s: any, i: number) => {
      const o = a.spells[i];
      const name = `${KEYS[i]}: ${s.name}`;
      if (!o) return;
      if (o.name !== s.name) changes.push({ label: `${KEYS[i]}: renamed`, before: o.name, after: s.name });
      if (o.cooldownBurn !== s.cooldownBurn) changes.push({ label: `${name} cooldown`, before: o.cooldownBurn, after: s.cooldownBurn });
      if (o.costBurn !== s.costBurn) changes.push({ label: `${name} cost`, before: o.costBurn, after: s.costBurn });
      if (o.rangeBurn !== s.rangeBurn) changes.push({ label: `${name} range`, before: o.rangeBurn, after: s.rangeBurn });
      const d = textChange(name, plain(o.description), plain(s.description));
      if (d) changes.push(d);
      else if (o.tooltip !== s.tooltip) changes.push({ label: name, note: 'Ability values or tooltip changed (numbers are in the official notes)' });
    });
    if (changes.length) champs.push({ id, name: b.name, image: b.image.full, isNew: false, changes });
    const had = new Set(a.skins.map((s: any) => s.num));
    for (const s of b.skins) if (!had.has(s.num) && s.parentSkin == null && s.num !== 0) skins.push({ champ: id, champName: b.name, name: s.name, num: s.num });
  }
  // Ability numbers from the full game files (scripts/patch-data.mjs), which Data Dragon doesn't have.
  const extra = ABILITY_FILES[`../data/patch/${version}.json`]?.default.champs ?? {};
  for (const [id, lines] of Object.entries(extra)) {
    const add = lines.filter((l) => !l.label.startsWith('Base stats:'));
    if (!add.length) continue;
    let c = champs.find((x) => x.id === id);
    if (!c) {
      const b = cB.data[id];
      if (!b) continue;
      c = { id, name: b.name, image: b.image.full, isNew: false, changes: [] };
      champs.push(c);
    }
    // the game-file numbers replace Data Dragon's cooldown/cost lines and the "see official notes" hints
    c.changes = [...c.changes.filter((x) => !x.note?.startsWith('Ability values') && !/ (cooldown|cost)$/.test(x.label)), ...add];
  }
  champs.sort((x, y) => Number(y.isNew) - Number(x.isNew) || x.name.localeCompare(y.name));

  // Items: Summoner's Rift and Arena copies share a name; report each name once.
  const items: ItemChange[] = [];
  const seen = new Set<string>();
  const rank = (id: string) => id.length;
  const ids = [...new Set([...Object.keys(iA.data), ...Object.keys(iB.data)])].sort((x, y) => rank(x) - rank(y) || x.localeCompare(y));
  for (const id of ids) {
    const a = iA.data[id], b = iB.data[id];
    const it = b ?? a;
    if (!it.name || seen.has(it.name)) continue;
    if (b && b.gold && !b.gold.purchasable && !(a && a.gold?.purchasable)) continue;
    const changes: Change[] = [];
    if (a && b) {
      if (a.gold.total !== b.gold.total) changes.push({ label: 'Total cost', before: `${a.gold.total}g`, after: `${b.gold.total}g` });
      if (a.gold.base !== b.gold.base && a.gold.total === b.gold.total) changes.push({ label: 'Combine cost', before: `${a.gold.base}g`, after: `${b.gold.base}g` });
      const pa = parseItemText(a.description), pb = parseItemText(b.description);
      changes.push(...lineChanges('Stats', pa.stats, pb.stats));
      const ta = pa.text.join(' '), tb = pb.text.join(' ');
      const t = textChange('Effect', ta, tb);
      if (t) changes.push(t);
      const fa = (a.from ?? []).join(), fb = (b.from ?? []).join();
      if (fa !== fb) changes.push({ label: 'Recipe', note: 'Build path changed' });
    }
    if (!changes.length && a && b) continue;
    seen.add(it.name);
    items.push({ id, name: it.name, image: it.image.full, isNew: !a, removed: !b, changes });
  }
  items.sort((x, y) => Number(y.isNew) - Number(x.isNew) || Number(x.removed) - Number(y.removed) || x.name.localeCompare(y.name));

  const runes: RuneChange[] = [];
  const flat = (trees: any[]) => new Map<number, any>(trees.flatMap((t) => t.slots.flatMap((s: any) => s.runes)).map((r: any) => [r.id, r]));
  const ra = flat(rA), rb = flat(rB);
  for (const [id, r] of rb) {
    const o = ra.get(id);
    if (!o) { runes.push({ name: r.name, icon: r.icon, changes: [{ label: 'New rune', note: plain(r.shortDesc) }] }); continue; }
    const t = textChange('Description', plain(o.longDesc), plain(r.longDesc));
    if (t) runes.push({ name: r.name, icon: r.icon, changes: [t] });
  }

  return { version, prev, label: patchLabel(version), officialUrl: officialUrl(version), champs, items, runes, skins };
}

/** +1 when a number went up, -1 when down, 0 otherwise (cooldowns and costs count the other way round). */
export function direction(ch: Change): number {
  // compare every rank (e.g. "75 / 115 / 155" -> "75 / 110 / 145"), not just the first number
  const nums = (s?: string) => (s ? s.split('/').map((x) => parseFloat(x.replace(/^[^\d.-]*/, ''))) : []);
  const a = nums(ch.before), b = nums(ch.after);
  if (!a.length || !b.length || a.some(isNaN) || b.some(isNaN)) return 0;
  const avg = (xs: number[]) => xs.reduce((t, x) => t + x, 0) / xs.length;
  const d = avg(b) - avg(a);
  if (Math.abs(d) < 1e-9) return 0;
  return (d > 0) !== /cooldown|cost/i.test(ch.label) ? 1 : -1;
}

/** Buff, Nerf, Mixed or Adjusted, from the numbers that changed. */
export function verdict(changes: Change[]): 'Buff' | 'Nerf' | 'Mixed' | 'Adjusted' {
  const d = changes.map(direction);
  const up = d.filter((x) => x > 0).length, down = d.filter((x) => x < 0).length;
  return up && down ? 'Mixed' : up ? 'Buff' : down ? 'Nerf' : 'Adjusted';
}

// The last three patches' diffs, computed once per build and shared by every champion page.
let recent: Promise<PatchDiff[]> | null = null;
export function recentPatches(): Promise<PatchDiff[]> {
  recent ??= getVersions(4).then((v) => Promise.all(v.slice(0, 3).map((ver, i) => patchDiff(ver, v[i + 1]))));
  return recent;
}
