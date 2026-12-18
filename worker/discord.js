// Discord bot: slash commands answered over HTTP (no always-on bot process needed).
//
//   /player riot_id:Name#TAG [region]   rank, recent games and a link to the full profile
//   /build champion:<name> [role]       most popular build from the site's build data
//
// Secrets (Cloudflare dashboard -> Worker "stats" -> Settings -> Variables and Secrets):
//   DISCORD_PUBLIC_KEY  "Public Key" from the Discord Developer Portal (checks requests really come from Discord)
//   DISCORD_BOT_TOKEN   "Token" from the Bot page (used only to register the slash commands)
// Discord's "Interactions Endpoint URL" must be  https://<site>/api/discord

const API = 'https://discord.com/api/v10';
const COLOR = 0xc8aa6e; // League gold

const REGIONS = [
  ['NA', 'na1'], ['EUW', 'euw1'], ['EUNE', 'eun1'], ['KR', 'kr'], ['BR', 'br1'], ['LAN', 'la1'], ['LAS', 'la2'],
  ['OCE', 'oc1'], ['JP', 'jp1'], ['TR', 'tr1'], ['RU', 'ru'], ['ME', 'me1'], ['SEA', 'sg2'], ['TW', 'tw2'], ['VN', 'vn2'],
];
const ROLES = [['Top', 'TOP'], ['Jungle', 'JUNGLE'], ['Mid', 'MIDDLE'], ['Bot', 'BOTTOM'], ['Support', 'UTILITY']];
const ROLE_NAME = Object.fromEntries(ROLES.map(([n, v]) => [v, n]));

export const COMMANDS = [
  {
    name: 'player',
    description: 'Look up a player: rank, recent games and a link to their profile',
    options: [
      { type: 3, name: 'riot_id', description: 'Riot ID, e.g. Name#NA1', required: true, autocomplete: true, max_length: 40 },
      { type: 3, name: 'region', description: 'Server (default NA)', choices: REGIONS.map(([name, value]) => ({ name, value })) },
    ],
    integration_types: [0, 1],
    contexts: [0, 1, 2],
  },
  {
    name: 'build',
    description: 'Most popular build for a champion this patch (Emerald+)',
    options: [
      { type: 3, name: 'champion', description: 'Champion name', required: true, autocomplete: true },
      { type: 3, name: 'role', description: 'Role (default: the one played most)', choices: ROLES.map(([name, value]) => ({ name, value })) },
    ],
    integration_types: [0, 1],
    contexts: [0, 1, 2],
  },
];

const QUEUES = {
  420: 'Solo/Duo', 440: 'Flex', 400: 'Draft', 430: 'Blind', 490: 'Quickplay', 480: 'Swiftplay', 450: 'ARAM',
  2400: 'ARAM Mayhem', 2401: 'ARAM Mayhem', 2403: 'ARAM Mayhem', 2405: 'ARAM Mayhem', 1700: 'Arena', 1710: 'Arena',
  700: 'Clash', 720: 'ARAM Clash', 1900: 'URF', 900: 'ARURF', 1020: 'One for All', 0: 'Custom',
};
const TIER = (t) => t.charAt(0) + t.slice(1).toLowerCase();
const pct = (x) => `${Math.round(x * 1000) / 10}%`;

const reply = (body) =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

async function verify(request, body, publicKey) {
  const sig = request.headers.get('x-signature-ed25519');
  const ts = request.headers.get('x-signature-timestamp');
  if (!sig || !ts || !/^[0-9a-f]{128}$/i.test(sig)) return false;
  try {
    const key = await crypto.subtle.importKey('raw', hexToBytes(publicKey.trim()), { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify('Ed25519', key, hexToBytes(sig), new TextEncoder().encode(ts + body));
  } catch {
    return false;
  }
}

const opt = (data, name) => data.options?.find((o) => o.name === name)?.value;

// ---------- /build ----------
let champCache = null;
async function champions(env, origin) {
  if (champCache && Date.now() - champCache.at < 3600_000) return champCache.data;
  const res = await env.ASSETS.fetch(new Request(`${origin}/bot/champions.json`));
  const data = await res.json();
  champCache = { at: Date.now(), data };
  return data;
}

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

function findChampion(list, q) {
  const n = norm(q);
  return list.find((c) => norm(c.id) === n || norm(c.name) === n)
    ?? list.find((c) => norm(c.name).startsWith(n))
    ?? list.find((c) => norm(c.name).includes(n));
}

// "<:name:id>" for an uploaded icon, or "" while it isn't uploaded yet
const icon = (map, e) => (e && map[e.toLowerCase()] ? `<:${e}:${map[e.toLowerCase()]}>` : '');
const named = (map, x) => `${icon(map, x.e)} ${x.n}`.trim();

async function buildReply(env, origin, data) {
  const [{ champions: list }, em] = await Promise.all([champions(env, origin), emojiMap(env)]);
  const champ = findChampion(list, opt(data, 'champion'));
  if (!champ) return { content: `I couldn't find a champion called "${opt(data, 'champion')}".`, flags: 64 };
  const b = await (await env.ASSETS.fetch(new Request(`${origin}/bot/build/${champ.id}.json`))).json();
  const roles = [...b.roles].sort((x, y) => y.games - x.games);
  if (!roles.length) return { content: `No ${b.name} games in this patch's sample yet. Check back later.`, flags: 64 };
  const want = opt(data, 'role');
  const r = (want && roles.find((x) => x.role === want)) || roles[0];
  const note = want && r.role !== want ? `No ${ROLE_NAME[want]} games for ${b.name} yet, so here's ${ROLE_NAME[r.role]}.` : '';
  const other = roles.filter((x) => x !== r).map((x) => ROLE_NAME[x.role]).join(', ');
  const fields = [];

  // rune page: primary tree and secondary tree side by side, like the client
  if (r.runes) {
    const ru = r.runes;
    fields.push({
      name: `Runes · ${pct(ru.w)} WR`,
      value: [`${icon(em, ru.primary.e)} **${ru.primary.n}**`, `${icon(em, ru.keystone.e)} **${ru.keystone.n}**`,
        ...ru.primaryRunes.map((x) => named(em, x))].join('\n'),
      inline: true,
    });
    fields.push({
      name: '\u200b',
      value: [`${icon(em, ru.secondary.e)} **${ru.secondary.n}**`, ...ru.secondaryRunes.map((x) => named(em, x)),
        r.shards.length ? `${r.shards.map((x) => icon(em, x.e) || `\`${x.n}\``).join(' ')}` : ''].filter(Boolean).join('\n'),
      inline: true,
    });
    fields.push({ name: '\u200b', value: '\u200b', inline: true }); // keep the next row aligned
  }
  if (r.starting) {
    // "Health Potion, Health Potion" -> "2× Health Potion"
    const counts = new Map();
    for (const x of r.starting.items) counts.set(x.e, { x, n: (counts.get(x.e)?.n ?? 0) + 1 });
    const value = [...counts.values()].map(({ x, n }) => `${named(em, x)}${n > 1 ? ` ×${n}` : ''}`).join('\n');
    fields.push({ name: 'Start', value, inline: true });
  }
  if (r.core) fields.push({ name: `Core · ${pct(r.core.w)} WR`, value: r.core.items.map((x) => named(em, x)).join('\n'), inline: true });
  if (r.boots) fields.push({ name: 'Boots', value: named(em, r.boots), inline: true });
  // 4th and 5th item options, most picked first
  if (r.slot4.length) fields.push({ name: '4th item', value: r.slot4.map((x) => `${named(em, x)} · ${pct(x.w)}`).join('\n'), inline: true });
  if (r.slot5.length) fields.push({ name: '5th item', value: r.slot5.map((x) => `${named(em, x)} · ${pct(x.w)}`).join('\n'), inline: true });
  if (r.slot4.length || r.slot5.length) fields.push({ name: '\u200b', value: '\u200b', inline: true });
  if (r.spells.length) fields.push({ name: 'Spells', value: r.spells.map((x) => named(em, x)).join('\n'), inline: true });
  if (r.skills) fields.push({ name: 'Skill max', value: `**${r.skills.split('').join(' > ')}**`, inline: true });
  if (r.strongAgainst.length) {
    const mu = (v) => `${named(em, v)} ${pct(v.w)}`;
    fields.push({ name: 'Good into', value: r.strongAgainst.map(mu).join('\n'), inline: true });
    fields.push({ name: 'Struggles into', value: r.weakAgainst.map(mu).join('\n'), inline: true });
    fields.push({ name: '\u200b', value: '\u200b', inline: true });
  }
  return {
    content: note || undefined,
    embeds: [{
      color: COLOR,
      title: `${b.name} ${ROLE_NAME[r.role] ?? r.role} build`,
      url: `${origin}/champions/${b.id}`,
      thumbnail: { url: b.icon },
      description: `**${pct(r.winRate)}** win rate over ${r.games.toLocaleString('en-US')} games`
        + (other ? `\nAlso played: ${other}` : ''),
      fields,
      footer: { text: `Patch ${b.patch ?? '?'} · NA Emerald+ · no ads, ever` },
    }],
  };
}

// ---------- /player ----------
function ago(ms) {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 60) return `${m}m ago`;
  if (m < 60 * 24) return `${Math.round(m / 60)}h ago`;
  return `${Math.round(m / 1440)}d ago`;
}

const EMBLEM = (tier) => `https://raw.communitydragon.org/latest/plugins/rcp-fe-lol-shared-components/global/default/${tier.toLowerCase()}.png`;

function playerEmbed(p, origin, version, em) {
  const name = `${p.account.gameName}#${p.account.tagLine}`;
  const link = `${origin}/player?${new URLSearchParams({ riotId: name, platform: p.platform })}`;
  const fields = [];
  let top = null;
  for (const [queue, label] of [['RANKED_SOLO_5x5', 'Ranked Solo/Duo'], ['RANKED_FLEX_SR', 'Ranked Flex']]) {
    const e = p.ranked.find((x) => x.queue === queue);
    if (!e) continue;
    top ??= e;
    const games = e.wins + e.losses;
    const tier = ['MASTER', 'GRANDMASTER', 'CHALLENGER'].includes(e.tier) ? TIER(e.tier) : `${TIER(e.tier)} ${e.rank}`;
    fields.push({
      name: label,
      value: `${icon(em, `rk_${e.tier.toLowerCase()}`)} **${tier}** · ${e.lp} LP\n${e.wins}W ${e.losses}L · ${games ? pct(e.wins / games) : '0%'}`,
      inline: true,
    });
  }
  if (!fields.length) fields.push({ name: 'Ranked', value: 'Unranked this season', inline: true });

  const games = (p.matches ?? []).filter((m) => !m.remake);
  if (games.length) {
    const wins = games.filter((m) => m.win).length;
    const k = games.reduce((s, m) => s + m.kills, 0);
    const d = games.reduce((s, m) => s + m.deaths, 0);
    const a = games.reduce((s, m) => s + m.assists, 0);
    fields.push({
      name: `Last ${games.length} games`,
      value: `${wins}W ${games.length - wins}L\n${d ? ((k + a) / d).toFixed(2) : 'Perfect'} KDA`,
      inline: true,
    });
    const lines = games.slice(0, 10).map((m) => {
      const res = m.arenaPlace ? `\`#${m.arenaPlace}\`` : m.win ? '🟦' : '🟥';
      const champ = icon(em, `c_${m.championName}`) || `**${m.championName}**`;
      return `${res} ${champ} **${m.kills}/${m.deaths}/${m.assists}** · ${QUEUES[m.queueId] ?? 'Other'} · ${ago(m.start + m.duration * 1000)}`;
    });
    fields.push({ name: 'Recent games', value: lines.join('\n').slice(0, 1024) });
  }
  return {
    color: COLOR,
    author: {
      name: `${name} · Level ${p.summoner.level} · ${REGIONS.find(([, v]) => v === p.platform)?.[0] ?? p.platform.toUpperCase()}`,
      url: link,
      icon_url: version ? `https://ddragon.leagueoflegends.com/cdn/${version}/img/profileicon/${p.summoner.iconId}.png` : undefined,
    },
    title: 'View full profile',
    url: link,
    thumbnail: top ? { url: EMBLEM(top.tier) } : version ? { url: `https://ddragon.leagueoflegends.com/cdn/${version}/img/profileicon/${p.summoner.iconId}.png` } : undefined,
    fields,
    footer: { text: 'Match history, LP tracking and more on the site' },
  };
}

async function followUp(data, token, body) {
  await fetch(`${API}/webhooks/${data.application_id}/${token}/messages/@original`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function playerFollowUp(env, origin, interaction, deps) {
  const data = interaction.data;
  let riotId = String(opt(data, 'riot_id') ?? '').trim();
  const platform = opt(data, 'region') ?? 'na1';
  // autocomplete values carry the region too: "name#tag|na1"
  let plat = platform;
  const m = riotId.match(/^(.*)\|([a-z0-9]{2,5})$/);
  if (m) { riotId = m[1]; if (!opt(data, 'region')) plat = m[2]; }
  if (!riotId.includes('#')) {
    return followUp(interaction, interaction.token, { content: `Riot IDs look like **Name#TAG** (the part after # is on your profile). Try \`/player riot_id:${riotId}#NA1\`.` });
  }
  try {
    const [p, champs, em] = await Promise.all([
      deps.playerLookup(env, riotId, plat, deps.ctx, false),
      champions(env, origin).catch(() => null),
      emojiMap(env),
    ]);
    await followUp(interaction, interaction.token, { embeds: [playerEmbed(p, origin, champs?.version, em)] });
  } catch (e) {
    const msg = e?.status === 404 ? `I couldn't find **${riotId}** on ${REGIONS.find(([, v]) => v === plat)?.[0] ?? plat}. Check the spelling and the tag.`
      : e?.status === 429 ? 'Riot is rate-limiting us right now. Try again in a minute.'
      : e?.status === 401 || e?.status === 403 ? "The site's Riot API key has expired. It needs renewing before lookups work again."
      : 'Something went wrong looking that up. Try again in a moment.';
    await followUp(interaction, interaction.token, { content: msg });
  }
}

// ---------- autocomplete ----------
async function autocomplete(env, origin, data, deps) {
  const focused = data.options?.find((o) => o.focused);
  const q = String(focused?.value ?? '');
  let choices = [];
  if (data.name === 'build') {
    const { champions: list } = await champions(env, origin);
    const n = norm(q);
    choices = list
      .filter((c) => !n || norm(c.name).includes(n))
      .sort((a, b) => Number(norm(b.name).startsWith(n)) - Number(norm(a.name).startsWith(n)) || a.name.localeCompare(b.name))
      .slice(0, 25)
      .map((c) => ({ name: c.name, value: c.id }));
  } else if (data.name === 'player' && q.length >= 2) {
    const found = await deps.searchPlayers(env, q.slice(0, 40)).catch(() => []);
    choices = found.slice(0, 25).map((p) => {
      const id = `${p.name}#${p.tag}`;
      return { name: `${id}${p.platform ? ` (${p.platform.toUpperCase()})` : ''}`.slice(0, 100), value: `${id}${p.platform ? `|${p.platform}` : ''}`.slice(0, 100) };
    });
    // always offer exactly what was typed
    if (q.includes('#') && !choices.some((c) => c.value.split('|')[0].toLowerCase() === q.toLowerCase())) {
      choices.unshift({ name: q.slice(0, 100), value: q.slice(0, 100) });
      choices = choices.slice(0, 25);
    }
  }
  return reply({ type: 8, data: { choices } });
}

// ---------- entry points ----------
export async function handleDiscord(request, env, ctx, deps) {
  if (request.method !== 'POST') return new Response('Discord interactions endpoint', { status: 405 });
  if (!env.DISCORD_PUBLIC_KEY) return new Response('Discord bot is not set up yet.', { status: 503 });
  const body = await request.text();
  if (!(await verify(request, body, env.DISCORD_PUBLIC_KEY))) return new Response('Bad signature', { status: 401 });
  const interaction = JSON.parse(body);
  const origin = new URL(request.url).origin;

  if (interaction.type === 1) return reply({ type: 1 }); // PING
  if (interaction.type === 4) return autocomplete(env, origin, interaction.data, deps);
  if (interaction.type === 2) {
    const name = interaction.data.name;
    if (name === 'build') {
      try {
        return reply({ type: 4, data: await buildReply(env, origin, interaction.data) });
      } catch (e) {
        console.error('discord build failed', e);
        return reply({ type: 4, data: { content: 'Something went wrong. Try again in a moment.', flags: 64 } });
      }
    }
    if (name === 'player') {
      // Riot lookups can take longer than Discord's 3 second limit: show "thinking..." and edit it after.
      ctx.waitUntil(playerFollowUp(env, origin, interaction, { ...deps, ctx }).catch((e) => console.error('discord player failed', e)));
      return reply({ type: 5 });
    }
  }
  return reply({ type: 4, data: { content: 'Unknown command.', flags: 64 } });
}

// ---------- background jobs (cron) ----------
async function meta(env, k) {
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS bot_meta (k TEXT PRIMARY KEY, v TEXT)').run();
  return (await env.DB.prepare('SELECT v FROM bot_meta WHERE k = ?').bind(k).first())?.v ?? null;
}
const setMeta = (env, k, v) =>
  env.DB.prepare('INSERT INTO bot_meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, v).run();

const authHeaders = (env) => ({ authorization: `Bot ${env.DISCORD_BOT_TOKEN.trim()}`, 'content-type': 'application/json' });

async function appId(env) {
  const tokenTag = env.DISCORD_BOT_TOKEN.trim().slice(0, 24);
  const saved = await meta(env, 'app');
  if (saved?.startsWith(tokenTag + ':')) return saved.slice(tokenTag.length + 1);
  const me = await fetch(`${API}/applications/@me`, { headers: authHeaders(env) });
  if (!me.ok) { console.error('discord: bot token rejected', me.status); return null; }
  const { id } = await me.json();
  await setMeta(env, 'app', `${tokenTag}:${id}`);
  return id;
}

// Registers (or updates) the slash commands with Discord. Runs from the cron job, and only talks to
// Discord when the command list changed, so there's nothing to run by hand.
export async function registerCommands(env) {
  if (!env.DISCORD_BOT_TOKEN || !env.DB) return;
  const text = JSON.stringify(COMMANDS);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text + env.DISCORD_BOT_TOKEN.trim().slice(0, 24)));
  const hash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  if ((await meta(env, 'commands')) === hash) return;
  const id = await appId(env);
  if (!id) return;
  const res = await fetch(`${API}/applications/${id}/commands`, { method: 'PUT', headers: authHeaders(env), body: text });
  if (!res.ok) { console.error('discord: command registration failed', res.status, await res.text()); return; }
  await setMeta(env, 'commands', hash);
  console.log('discord: slash commands registered');
}

// Uploads the icons from /bot/emojis.json as the app's own emojis (usable in any server the bot is in).
// Free plan Workers get 50 outgoing requests per run and each icon takes 2, so this adds ~20 per run.
const EMOJIS_PER_RUN = 20;
export async function syncEmojis(env) {
  if (!env.DISCORD_BOT_TOKEN || !env.DB || !env.ASSETS) return false;
  const wanted = (await (await env.ASSETS.fetch(new Request('https://assets.local/bot/emojis.json'))).json()).emojis;
  const saved = JSON.parse((await meta(env, 'emojis')) ?? '{}');
  const skip = new Set(JSON.parse((await meta(env, 'emoji_skip')) ?? '[]'));
  if (wanted.every((w) => saved[w.name] || skip.has(w.name))) return false; // all done: no Discord calls at all
  const id = await appId(env);
  if (!id) return false;
  // what Discord really has (also catches emojis deleted by hand in the portal)
  const res = await fetch(`${API}/applications/${id}/emojis`, { headers: authHeaders(env) });
  if (!res.ok) { console.error('discord: listing emojis failed', res.status); return false; }
  const have = Object.fromEntries(((await res.json()).items ?? []).map((e) => [e.name, e.id]));
  const todo = wanted.filter((w) => !have[w.name] && !skip.has(w.name)).slice(0, EMOJIS_PER_RUN);
  for (const w of todo) {
    try {
      const img = w.url.startsWith('/')
        ? await env.ASSETS.fetch(new Request(`https://assets.local${w.url}`))
        : await fetch(w.url);
      if (!img.ok) { skip.add(w.name); continue; }
      const bytes = new Uint8Array(await img.arrayBuffer());
      if (bytes.length > 256 * 1024) { skip.add(w.name); continue; }
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      const type = img.headers.get('content-type')?.split(';')[0] || 'image/png';
      const up = await fetch(`${API}/applications/${id}/emojis`, {
        method: 'POST', headers: authHeaders(env),
        body: JSON.stringify({ name: w.name, image: `data:${type};base64,${btoa(bin)}` }),
      });
      if (up.status === 429) break;
      if (!up.ok) { console.error('discord: emoji upload failed', w.name, up.status, await up.text()); skip.add(w.name); continue; }
      have[w.name] = (await up.json()).id;
    } catch (e) {
      console.error('discord: emoji upload error', w.name, e);
      break; // probably out of subrequests; continue next run
    }
  }
  await setMeta(env, 'emojis', JSON.stringify(have));
  await setMeta(env, 'emoji_skip', JSON.stringify([...skip]));
  console.log(`discord: ${Object.keys(have).length} of ${wanted.length} emojis uploaded`);
  return true;
}

// emoji name -> id, read from D1 (kept in memory for a few minutes)
let emojiCache = null;
async function emojiMap(env) {
  if (emojiCache && Date.now() - emojiCache.at < 300_000) return emojiCache.map;
  let map = {};
  try {
    const row = await env.DB?.prepare("SELECT v FROM bot_meta WHERE k = 'emojis'").first();
    // lower-case names: match data says "FiddleSticks", Data Dragon says "Fiddlesticks"
    map = Object.fromEntries(Object.entries(JSON.parse(row?.v ?? '{}')).map(([k, v]) => [k.toLowerCase(), v]));
  } catch { /* table not made yet */ }
  emojiCache = { at: Date.now(), map };
  return map;
}
