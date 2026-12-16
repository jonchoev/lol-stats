# LoL Stats

A fast, ad-free League of Legends site: champion abilities, stats, tips and items, with player lookup and builds on the way.

- **Static pages:** every page is plain HTML built once per deploy, with almost no JavaScript.
- **Always current:** data comes from Riot's [Data Dragon](https://developer.riotgames.com/docs/lol#data-dragon) at build time, so a redeploy picks up the newest patch.
- **No API key needed** for this part. Player lookup (coming next) will use the Riot API.

## Run locally

```sh
npm install
npm run dev      # http://localhost:4321
npm run build    # outputs static site to dist/
```

LoL Stats isn't endorsed by Riot Games and doesn't reflect the views or opinions of Riot Games or anyone officially involved in producing or managing Riot Games properties. Riot Games, and all associated properties are trademarks or registered trademarks of Riot Games, Inc.

## Builds data

`scripts/collect.mjs` pulls ranked solo queue matches from a weighted sample of NA Emerald+ players (Emerald, Diamond, Master and up) through the Riot API, and works out each champion's most common item paths, starting items, boots, runes and skill order for the current patch. The `Collect builds` GitHub Action runs it on a schedule and commits the results to `src/data/builds/<region>.json` (set `PLATFORM`/`REGION` to collect another region), which the champion pages read. Counts reset when a new patch arrives.

To run it yourself: `RIOT_API_KEY=... node scripts/collect.mjs` (never commit the key).
