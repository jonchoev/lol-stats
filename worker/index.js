// Cloudflare Worker: serves the static site, plus a small API for player lookup.
// The Riot key lives in a Cloudflare secret named RIOT_API_KEY, never in code.
//
// GET /api/player?riotId=Name%23TAG&platform=na1
//   -> { account, summoner, ranked, matches[] } trimmed to what the page shows.

const PLATFORMS = {
  na1: 'americas', br1: 'americas', la1: 'americas', la2: 'americas',
  euw1: 'europe', eun1: 'europe', tr1: 'europe', ru: 'europe', me1: 'europe',
  kr: 'asia', jp1: 'asia',
  oc1: 'sea', sg2: 'sea', tw2: 'sea', vn2: 'sea',
};
const MATCH_COUNT = 10;
const PROFILE_TTL = 120; // seconds; profiles change, so keep this short
const MATCH_TTL = 60 * 60 * 24 * 7; // finished matches never change

class RiotError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function cached(key, ttl, load) {
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const req = new Request(`https://cache.internal/${key}`);
  if (cache) {
    const hit = await cache.match(req);
    if (hit) return hit.json();
  }
  const value = await load();
  if (cache && value != null) {
    await cache.put(
      req,
      new Response(JSON.stringify(value), {
        headers: { 'content-type': 'application/json', 'cache-control': `max-age=${ttl}` },
      }),
    );
  }
  return value;
}

async function riot(env, host, path) {
  const res = await fetch(`https://${host}.api.riotgames.com${path}`, {
    headers: { 'X-Riot-Token': env.RIOT_API_KEY },
  });
  if (res.ok) return res.json();
  if (res.status === 404) return null;
  if (res.status === 429) {
    throw new RiotError(429, 'The site is busy right now. Please try again in a minute.');
  }
  if (res.status === 401 || res.status === 403) {
    throw new RiotError(503, 'Player lookup is temporarily unavailable (API key needs renewing).');
  }
  throw new RiotError(502, `Riot's servers returned an error (${res.status}). Try again shortly.`);
}

function trimMatch(m, puuid) {
  const info = m.info;
  const me = info.participants.find((p) => p.puuid === puuid);
  const team = info.participants.filter((p) => p.teamId === me.teamId);
  const teamKills = team.reduce((s, p) => s + p.kills, 0) || 1;
  return {
    id: m.metadata.matchId,
    queueId: info.queueId,
    start: info.gameStartTimestamp,
    duration: info.gameDuration,
    remake: info.gameDuration < 300 || me.gameEndedInEarlySurrender,
    win: me.win,
    championId: me.championId,
    championName: me.championName,
    level: me.champLevel,
    role: me.teamPosition,
    kills: me.kills,
    deaths: me.deaths,
    assists: me.assists,
    killParticipation: (me.kills + me.assists) / teamKills,
    cs: me.totalMinionsKilled + me.neutralMinionsKilled,
    gold: me.goldEarned,
    damage: me.totalDamageDealtToChampions,
    vision: me.visionScore,
    items: [me.item0, me.item1, me.item2, me.item3, me.item4, me.item5, me.item6],
    spells: [me.summoner1Id, me.summoner2Id],
    keystone: me.perks?.styles?.[0]?.selections?.[0]?.perk ?? null,
    secondaryStyle: me.perks?.styles?.[1]?.style ?? null,
    players: info.participants.map((p) => ({
      name: p.riotIdGameName,
      tag: p.riotIdTagline,
      championId: p.championId,
      teamId: p.teamId,
    })),
  };
}

async function playerLookup(env, riotId, platform) {
  const region = PLATFORMS[platform];
  if (!region) throw new RiotError(400, 'Unknown region.');
  const [gameName, tagLine] = riotId.split('#').map((s) => s?.trim());
  if (!gameName || !tagLine) throw new RiotError(400, 'Enter a Riot ID like Name#TAG.');

  const account = await cached(
    `acct/${region}/${gameName.toLowerCase()}/${tagLine.toLowerCase()}`,
    60 * 60,
    () => riot(env, region, `/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(gameName)}/${encodeURIComponent(tagLine)}`),
  );
  if (!account) throw new RiotError(404, `No player found for ${gameName}#${tagLine}.`);
  const { puuid } = account;

  const [summoner, ranked, ids] = await Promise.all([
    cached(`summ/${platform}/${puuid}`, PROFILE_TTL, () =>
      riot(env, platform, `/lol/summoner/v4/summoners/by-puuid/${puuid}`)),
    cached(`rank/${platform}/${puuid}`, PROFILE_TTL, () =>
      riot(env, platform, `/lol/league/v4/entries/by-puuid/${puuid}`)),
    cached(`ids/${region}/${puuid}`, PROFILE_TTL, () =>
      riot(env, region, `/lol/match/v5/matches/by-puuid/${puuid}/ids?count=${MATCH_COUNT}`)),
  ]);
  if (!summoner) {
    throw new RiotError(404, `${account.gameName}#${account.tagLine} hasn't played League on this region.`);
  }

  const matches = (
    await Promise.all(
      (ids ?? []).map((id) =>
        cached(`match/${id}/${puuid}`, MATCH_TTL, async () => {
          const m = await riot(env, region, `/lol/match/v5/matches/${id}`);
          return m ? trimMatch(m, puuid) : null;
        }),
      ),
    )
  ).filter(Boolean);

  return {
    account: { gameName: account.gameName, tagLine: account.tagLine },
    platform,
    summoner: { level: summoner.summonerLevel, iconId: summoner.profileIconId },
    ranked: (ranked ?? []).map((e) => ({
      queue: e.queueType,
      tier: e.tier,
      rank: e.rank,
      lp: e.leaguePoints,
      wins: e.wins,
      losses: e.losses,
    })),
    matches,
  };
}

const json = (body, status = 200, maxAge = 0) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': maxAge ? `public, max-age=${maxAge}` : 'no-store',
    },
  });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/player') {
      if (!env.RIOT_API_KEY) return json({ error: 'Player lookup is not set up yet.' }, 503);
      try {
        const data = await playerLookup(
          env,
          url.searchParams.get('riotId') ?? '',
          (url.searchParams.get('platform') ?? 'na1').toLowerCase(),
        );
        return json(data, 200, 60);
      } catch (e) {
        if (e instanceof RiotError) return json({ error: e.message }, e.status);
        return json({ error: 'Something went wrong. Please try again.' }, 500);
      }
    }
    if (url.pathname.startsWith('/api/')) return json({ error: 'Not found' }, 404);
    return env.ASSETS.fetch(request);
  },
};
