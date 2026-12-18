// Icons the Discord bot shows inline. The Worker's cron uploads each one as an application emoji
// (names must be 2-32 chars of [A-Za-z0-9_]), most important first, a few per run.
// Paths starting with "/" are this site's own files.
import { getChampions, getRuneTrees, getSummonerSpells, latestVersion, img, SHARDS } from '../../lib/ddragon';
import { BUILDS } from '../../lib/planner';

const TIERS = ['iron', 'bronze', 'silver', 'gold', 'platinum', 'emerald', 'diamond', 'master', 'grandmaster', 'challenger'];

export async function GET() {
  const [v, trees, spells, champs] = await Promise.all([latestVersion(), getRuneTrees(), getSummonerSpells(), getChampions()]);
  const list: { name: string; url: string }[] = [];
  const add = (name: string, url: string) => { if (!list.some((x) => x.name === name)) list.push({ name, url }); };

  for (const t of TIERS) add(`rk_${t}`, `https://raw.communitydragon.org/latest/plugins/rcp-fe-lol-shared-components/global/default/${t}.png`);
  for (const t of trees) {
    add(`r${t.id}`, `/bot/rune/${t.id}.png`); // shrunk copies, see bot/rune/[id].png.ts
    for (const s of t.slots) for (const r of s.runes) add(`r${r.id}`, `/bot/rune/${r.id}.png`);
  }
  for (const id of Object.keys(SHARDS)) add(`sh${id}`, `/shards/${id}.png`);

  // items and spells that the bot's /build answers can show
  const items = new Set<string>();
  const spellKeys = new Set<string>();
  for (const roles of Object.values(BUILDS?.champions ?? {}) as Record<string, any>[][]) {
    for (const r of roles) {
      for (const f of ['core', 'starting', 'boots']) for (const id of r[f]?.[0]?.key.split(',') ?? []) items.add(id);
      for (const f of ['slot4', 'slot5']) for (const e of (r[f] ?? []).slice(0, 6)) items.add(e.key);
      for (const k of r.spells?.[0]?.key.split(',') ?? []) spellKeys.add(k);
    }
  }
  for (const s of spells) if (spellKeys.has(s.key)) add(`s${s.key}`, img.spell(v, s.image.full));
  for (const id of [...items].sort()) add(`i${id}`, `https://ddragon.leagueoflegends.com/cdn/${v}/img/item/${id}.png`);
  for (const c of champs) add(`c_${c.id}`, img.champion(v, c.image.full));

  return new Response(JSON.stringify({ version: v, emojis: list }), { headers: { 'content-type': 'application/json' } });
}
