// Compact build summary per champion for the Discord bot's /build command.
// Ids are already turned into names here, so the Worker only formats text.
import { getChampions, getRuneTrees, getSummonerSpells, getItemNames, latestVersion, SHARDS } from '../../../lib/ddragon';
import { BUILDS } from '../../../lib/planner';

export async function getStaticPaths() {
  return (await getChampions()).map((c) => ({ params: { champ: c.id }, props: { name: c.name, image: c.image.full } }));
}

type Stat = { key: string; games: number; winRate: number };

export async function GET({ params, props }: { params: { champ: string }; props: { name: string; image: string } }) {
  const [trees, spells, items, version, champs] = await Promise.all([
    getRuneTrees(), getSummonerSpells(), getItemNames(), latestVersion(), getChampions(),
  ]);
  const rune = new Map<string, string>();
  for (const t of trees) {
    rune.set(String(t.id), t.name);
    for (const s of t.slots) for (const r of s.runes) rune.set(String(r.id), r.name);
  }
  const spell = new Map(spells.map((s) => [s.key, s.name]));
  const champName = new Map(champs.map((c) => [c.id, c.name]));
  // every icon-able thing is { n: name, e: emoji name } (see /bot/emojis.json)
  const item = (id: string) => ({ n: items[id] ?? `Item ${id}`, e: `i${id}` });
  const rn = (id: string) => ({ n: rune.get(id) ?? id, e: `r${id}` });
  const itemList = (key?: string) => (key ? key.split(',').map(item) : []);
  const pct = (s?: Stat) => (s ? { g: s.games, w: s.winRate } : null);

  const roles = [];
  for (const r of (BUILDS?.champions[params.champ] ?? []) as unknown as Record<string, any>[]) {
    const runeKey: string | undefined = r.runes?.[0]?.key;
    let runes = null;
    if (runeKey) {
      // primaryTree-keystone-r1-r2-r3-secondaryTree-r1-r2
      const p = runeKey.split('-');
      runes = {
        primary: rn(p[0]),
        keystone: rn(p[1]),
        primaryRunes: p.slice(2, 5).map(rn),
        secondary: rn(p[5]),
        secondaryRunes: p.slice(6, 8).map(rn),
        ...pct(r.runes[0]),
      };
    }
    const vs = ((r.vs ?? []) as [string, number, number][])
      .filter(([, g]) => g >= 10)
      .map(([id, g, w]) => ({ n: champName.get(id) ?? id, e: `c_${id}`, g, w: w / g }));
    const byWin = [...vs].sort((a, b) => a.w - b.w);
    // later-slot options that aren't already part of the core build
    const coreIds = new Set<string>(r.core?.[0]?.key.split(',') ?? []);
    const later = (list: Stat[] = []) => list.filter((s) => !coreIds.has(s.key)).slice(0, 3).map((s) => ({ ...item(s.key), ...pct(s) }));
    roles.push({
      role: r.role,
      games: r.games,
      winRate: r.winRate,
      core: r.core?.[0] ? { items: itemList(r.core[0].key), ...pct(r.core[0]) } : null,
      slot4: later(r.slot4),
      slot5: later(r.slot5),
      starting: r.starting?.[0] ? { items: itemList(r.starting[0].key), ...pct(r.starting[0]) } : null,
      boots: r.boots?.[0] ? { ...item(r.boots[0].key), ...pct(r.boots[0]) } : null,
      runes,
      shards: r.shards?.[0] ? r.shards[0].key.split('-').map((x: string) => ({ n: SHARDS[x] ?? x, e: `sh${x}` })) : [],
      skills: r.skills?.[0]?.key ?? null,
      spells: r.spells?.[0] ? r.spells[0].key.split(',').map((k: string) => ({ n: spell.get(k) ?? k, e: `s${k}` })) : [],
      weakAgainst: byWin.slice(0, 3),
      strongAgainst: byWin.slice(-3).reverse(),
    });
  }
  const out = {
    id: params.champ, name: props.name, e: `c_${params.champ}`, version, patch: BUILDS?.patch ?? null,
    icon: `https://ddragon.leagueoflegends.com/cdn/${version}/img/champion/${props.image}`,
    roles,
  };
  return new Response(JSON.stringify(out), { headers: { 'content-type': 'application/json' } });
}
