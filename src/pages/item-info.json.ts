// Item details for hover cards site-wide (fetched once by the page script in Base.astro).
import { getAllItems, parseItemText } from '../lib/ddragon';

export async function GET() {
  const items = await getAllItems();
  const out: Record<string, unknown> = {};
  for (const [id, it] of Object.entries(items)) {
    if (!it.name) continue;
    const { stats, text } = parseItemText(it.description);
    out[id] = {
      n: it.name,
      g: it.gold.total,
      b: (it.gold as { base?: number }).base ?? 0,
      f: it.from ?? [],
      i: it.image.full,
      s: stats,
      t: text,
    };
  }
  return new Response(JSON.stringify(out), { headers: { 'content-type': 'application/json' } });
}
