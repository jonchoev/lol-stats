// Ability numbers per patch: compares each champion's game file (via CommunityDragon) between two patches,
// because Data Dragon leaves out most ability damage values. Writes src/data/patch/<version>.json.
// Run on each new patch (patch-check workflow) or by hand: node scripts/patch-data.mjs
import { writeFileSync, existsSync, mkdirSync } from 'node:fs';

const UA = { 'user-agent': 'lol-stats-data-script' };
const json = async (url) => {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { headers: UA });
      if (r.status === 404) return null;
      if (r.ok) return await r.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
  }
  return null;
};
const KEEP = Number(process.env.PATCHES ?? 3);
const versions = (await json('https://ddragon.leagueoflegends.com/api/versions.json')).filter((v) => /^\d+\.\d+\.\d+$/.test(v)).slice(0, KEEP + 1);
const short = (v) => v.split('.').slice(0, 2).join('.');

// Ability values of one champion at one patch: { "SpellName": { values: {name: [..]}, cooldown, cost } , stats: {...} }
async function abilities(champId, v) {
  const alias = champId.toLowerCase();
  const bin = await json(`https://raw.communitydragon.org/${short(v)}/game/data/characters/${alias}/${alias}.bin.json`);
  if (!bin) return null;
  const out = { spells: {}, stats: {} };
  for (const [key, o] of Object.entries(bin)) {
    if (!o || typeof o !== 'object') continue;
    if (o.__type === 'CharacterRecord') {
      for (const s of ['baseHP', 'hpPerLevel', 'baseStaticHPRegen', 'baseArmor', 'armorPerLevel', 'baseSpellBlock', 'spellBlockPerLevel', 'baseDamage', 'damagePerLevel', 'attackSpeed', 'attackSpeedRatio', 'attackSpeedPerLevel', 'baseMoveSpeed', 'attackRange']) {
        if (o[s] !== undefined) out.stats[s] = o[s];
      }
    }
    const sp = o.mSpell;
    if (!sp) continue;
    const name = key.split('/').pop();
    const values = {};
    for (const dv of sp.DataValues ?? []) if (dv.name && Array.isArray(dv.values) && !/NL$/.test(dv.name)) values[dv.name] = dv.values;
    out.spells[name] = { values, cooldown: sp.cooldownTime, cost: sp.mana };
  }
  return out;
}

const round = (n) => (typeof n === 'number' ? +n.toFixed(3) : n);
const pretty = (s) => s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').replace(/_/g, ' ').replace(/\bAP\b/, 'AP').trim();
// ranks 1..n (index 0 is unused in game data); collapse when all equal
function fmt(arr, n, ratio) {
  if (!Array.isArray(arr)) return arr === undefined ? '' : String(ratio ? `${round(arr * 100)}%` : round(arr));
  const vals = arr.slice(1, n + 1).map((x) => (ratio ? `${round(x * 100)}%` : String(round(x))));
  return vals.every((x) => x === vals[0]) ? vals[0] : vals.join(' / ');
}

async function diff(prev, cur) {
  const champs = await json(`https://ddragon.leagueoflegends.com/cdn/${cur}/data/en_US/champion.json`);
  const full = await json(`https://ddragon.leagueoflegends.com/cdn/${cur}/data/en_US/championFull.json`);
  const ids = Object.keys(champs.data);
  const out = {};
  let i = 0;
  const worker = async () => {
    while (i < ids.length) {
      const id = ids[i++];
      const [a, b] = await Promise.all([abilities(id, prev), abilities(id, cur)]);
      if (!a || !b) continue;
      const spells = full.data[id]?.spells ?? [];
      const slot = (name) => {
        const k = spells.findIndex((s) => s.id.toLowerCase() === name.toLowerCase());
        return k >= 0 ? { key: 'QWER'[k], label: `${'QWER'[k]}: ${spells[k].name}`, ranks: k === 3 ? 3 : 5 } : null;
      };
      const changes = [];
      for (const [name, sb] of Object.entries(b.spells)) {
        const sa = a.spells[name];
        if (!sa) continue;
        const s = slot(name);
        const label = s?.label ?? pretty(name.replace(new RegExp('^' + id, 'i'), '') || name);
        const ranks = s?.ranks ?? 5;
        const keys = new Set([...Object.keys(sa.values), ...Object.keys(sb.values)]);
        for (const k of keys) {
          const ratio = /Ratio|Percent|Pct/.test(k) && Math.max(...(sb.values[k] ?? sa.values[k] ?? [0]).map(Math.abs)) <= 5;
          const before = fmt(sa.values[k], ranks, ratio), after = fmt(sb.values[k], ranks, ratio);
          if (before !== after) changes.push({ label: `${label} · ${pretty(k)}`, before: before || 'none', after: after || 'removed', main: !!s });
        }
        for (const f of ['cooldown', 'cost']) {
          const before = fmt(sa[f], ranks, false), after = fmt(sb[f], ranks, false);
          if (before && after && before !== after) changes.push({ label: `${label} ${f}`, before, after, main: !!s });
        }
      }
      for (const [k, v] of Object.entries(b.stats)) {
        if (a.stats[k] !== undefined && round(a.stats[k]) !== round(v)) changes.push({ label: `Base stats: ${pretty(k)}`, before: String(round(a.stats[k])), after: String(round(v)), main: true });
      }
      // abilities first, helper spells after; at most 25 lines per champion
      changes.sort((x, y) => Number(y.main) - Number(x.main));
      if (changes.length) out[id] = changes.slice(0, 25).map(({ main, ...c }) => c);
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return out;
}

mkdirSync('src/data/patch', { recursive: true });
for (let k = 0; k < KEEP; k++) {
  const cur = versions[k], prev = versions[k + 1];
  const file = `src/data/patch/${cur}.json`;
  if (existsSync(file) && !process.env.FORCE) continue;
  const champs = await diff(prev, cur);
  writeFileSync(file, JSON.stringify({ version: cur, prev, champs }));
  console.log(`${cur}: ability changes for ${Object.keys(champs).length} champions`);
}
