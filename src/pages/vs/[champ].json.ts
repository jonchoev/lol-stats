// Per-champion data for "How to play against X" (/vs): kit, Riot's tips, combos, and per-role stats.
import { getChampions, getChampion, cleanHtml } from '../../lib/ddragon';
import { BUILDS, LAB } from '../../lib/planner';
import { COMBOS } from '../../data/combos';

export async function getStaticPaths() {
  return (await getChampions()).map((c) => ({ params: { champ: c.id } }));
}

const KEYS = ['Q', 'W', 'E', 'R'];
const short = (s: string) => {
  const t = cleanHtml(s).replace(/<br>/g, " ").replace(/\s+/g, ' ').trim();
  const cut = t.split(/(?<=\.)\s/).slice(0, 2).join(' ');
  return cut.length > 260 ? cut.slice(0, 257) + '…' : cut;
};

export async function GET({ params }: { params: { champ: string } }) {
  const c = await getChampion(params.champ);
  const roles: Record<string, unknown> = {};
  for (const r of (BUILDS?.champions[c.id] ?? []) as unknown as Record<string, any>[]) {
    roles[r.role] = {
      g: r.games, w: r.winRate,
      dur: r.dur ?? {},
      vs: r.vs ?? [],
      core: r.core?.[0]?.key ?? null,
      start: r.starting?.[0]?.key ?? null,
      boots: r.boots?.[0]?.key ?? null,
      vo: LAB?.champs[c.id]?.[r.role]?.vo ?? {},
    };
  }
  const out = {
    id: c.id, name: c.name, title: c.title, image: c.image.full, tags: c.tags,
    range: c.stats.attackrange, partype: c.partype, info: c.info,
    enemytips: c.enemytips, allytips: c.allytips,
    passive: { name: c.passive.name, d: short(c.passive.description), img: c.passive.image.full },
    spells: c.spells.map((s, i) => ({ k: KEYS[i], name: s.name, cd: s.cooldownBurn, d: short(s.description), img: s.image.full })),
    combos: COMBOS[c.id] ?? [],
    roles,
  };
  return new Response(JSON.stringify(out), { headers: { 'content-type': 'application/json' } });
}
