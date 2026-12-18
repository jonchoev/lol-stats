// Champion list for the Discord bot: names for /build autocomplete, plus the Data Dragon version for icons.
import { getChampions, latestVersion } from '../../lib/ddragon';
import { BUILDS } from '../../lib/planner';

export async function GET() {
  const played = BUILDS?.champions ?? {};
  const out = {
    version: await latestVersion(),
    patch: BUILDS?.patch ?? null,
    champions: (await getChampions()).map((c) => ({ id: c.id, name: c.name, has: !!(played as Record<string, unknown>)[c.id] })),
  };
  return new Response(JSON.stringify(out), { headers: { 'content-type': 'application/json' } });
}
