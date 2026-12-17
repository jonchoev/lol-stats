// Pulls ARAM: Mayhem augments and Headliners from CommunityDragon's copy of the game files
// and writes src/data/mayhem/augments.json plus icons in public/mayhem/.
// Run on each new patch (patch-check workflow) or by hand: node scripts/mayhem-data.mjs
// The game files are big (~45 MB), so this runs once per patch instead of on every site build.
import { writeFileSync, existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const CD = 'https://raw.communitydragon.org/latest';
const UA = { 'user-agent': 'lol-stats-data-script' };
const get = async (url) => {
  const r = await fetch(url, { headers: UA });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r;
};

const [bin, strings, platform] = await Promise.all([
  get(`${CD}/game/maps/modespecificdata/kiwi.bin.json`).then((r) => r.json()),
  get(`${CD}/game/en_us/data/menu/en_us/lol.stringtable.json`).then((r) => r.json()).then((j) => j.entries),
  get(`${CD}/plugins/rcp-be-lol-game-data/global/default/v1/cherry-augments.json`).then((r) => r.json()),
]);
const t = (key) => (key ? strings[key.toLowerCase()] ?? '' : '');
const fmt = (n) => (Math.abs(n - Math.round(n)) < 0.01 ? String(Math.round(n)) : String(+n.toFixed(2)));

function describe(text, values) {
  return text
    .replace(/@([A-Za-z0-9_.:]+)(?:\*(-?[\d.]+))?@/g, (_, key, mult) => {
      const v = values[key] ?? values[Object.keys(values).find((k) => k.toLowerCase() === key.toLowerCase())];
      if (!v) return '';
      return fmt((v[1] ?? v[0]) * (mult ? Number(mult) : 1));
    })
    .replace(/\{\{[^}]*\}\}/g, '')
    .replace(/%i:[^%]*%/g, '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\(\s*\)/g, '')
    .replace(/\s+([.,%!:;)])/g, '$1')
    .replace(/\(\s+/g, '(')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const objs = Object.fromEntries(Object.entries(bin).filter(([, v]) => v && typeof v === 'object' && !Array.isArray(v)));
const pool = Object.values(objs).find((v) => Array.isArray(v.AugmentList))?.AugmentList ?? [];
const RARITY = { 0: 'Silver', 1: 'Gold', 2: 'Prismatic' };
const platformById = new Map(platform.map((p) => [p.id, p]));

const augments = [];
for (const path of pool) {
  const a = objs[path];
  if (!a || a.__type !== 'AugmentData') continue;
  const name = t(a.NameTra).trim();
  if (!name) continue;
  const values = {};
  for (const sp of [a.RootSpell, ...(a.AdditionalSpells ?? [])]) {
    for (const dv of objs[sp]?.mSpell?.DataValues ?? []) values[dv.name] ??= dv.values;
  }
  const desc = describe(t(a.DescriptionTra), values) || describe(t(a.AugmentTooltipTra), values);
  const id = a.AugmentPlatformId;
  augments.push({
    id,
    name,
    rarity: RARITY[a.rarity ?? 0] ?? 'Special',
    desc,
    quest: !!a.QuestData || /^Quest:/i.test(name),
    ability: !!a.IsAbilityAugment,
    icon: (a.AugmentLargeIconPath || '').replace(/\.tex$/, '.png').toLowerCase(),
    plat: platformById.get(id)?.augmentNameId ?? a.AugmentNameId,
  });
}
augments.sort((x, y) => x.name.localeCompare(y.name));

const headliners = Object.values(objs)
  .filter((v) => v.DefaultTra?.title && v.DefaultTra?.['{bff2f361}'] !== undefined)
  .map((v) => ({
    name: t(v.DefaultTra.title),
    short: describe(t(v.DefaultTra['{bff2f361}']), {}),
    long: describe(t(v.DefaultTra['{3b7aa707}']), {}),
  }))
  .filter((h) => h.name)
  .sort((x, y) => x.name.localeCompare(y.name));

// Icons: 96px webp when ImageMagick is around, otherwise the original png.
mkdirSync('public/mayhem', { recursive: true });
let hasConvert = true;
try { execFileSync('convert', ['-version'], { stdio: 'ignore' }); } catch { hasConvert = false; }
for (const a of augments) {
  const out = `public/mayhem/${a.id}.${hasConvert ? 'webp' : 'png'}`;
  if (!existsSync(out) && a.icon) {
    try {
      const buf = Buffer.from(await (await get(`${CD}/game/${a.icon}`)).arrayBuffer());
      if (hasConvert) {
        writeFileSync('/tmp/mayhem-icon.png', buf);
        execFileSync('convert', ['/tmp/mayhem-icon.png', '-resize', '96x96', '-quality', '82', out]);
        unlinkSync('/tmp/mayhem-icon.png');
      } else writeFileSync(out, buf);
    } catch (e) {
      console.warn(`icon ${a.name}: ${e.message}`);
    }
  }
  a.icon = existsSync(out) ? `/mayhem/${a.id}.${hasConvert ? 'webp' : 'png'}` : '';
  delete a.plat;
}

writeFileSync('src/data/mayhem/augments.json', JSON.stringify({ updated: new Date().toISOString().slice(0, 10), augments, headliners }, null, 1));
console.log(`${augments.length} augments, ${headliners.length} headliners`);
