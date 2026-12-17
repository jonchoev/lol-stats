// Per-champion data for the matchup planner, fetched when a champion is picked as "you".
import { getChampions } from '../../lib/ddragon';
import { plannerChamp } from '../../lib/planner';

export async function getStaticPaths() {
  return (await getChampions()).map((c) => ({ params: { champ: c.id } }));
}

export function GET({ params }: { params: { champ: string } }) {
  return new Response(JSON.stringify(plannerChamp(params.champ)), { headers: { 'content-type': 'application/json' } });
}
