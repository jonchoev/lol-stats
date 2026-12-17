// Benchmarks for coaching tips on Player lookup: per-game averages of Emerald+ players
// (from the builds collector), per champion and role, plus role averages.
// Order: [cs/min, vision/min, deaths, kills, assists, team damage share, kill participation, gold/min]
import { BUILDS } from '../lib/planner';

// Rough Emerald+ averages, used only until enough collected games carry benchmarks.
const ROUGH: Record<string, number[]> = {
  TOP: [7.0, 0.75, 5.4, 5.6, 5.6, 0.25, 0.46, 405],
  JUNGLE: [5.9, 1.0, 5.4, 6.4, 7.8, 0.19, 0.6, 395],
  MIDDLE: [7.6, 0.85, 5.2, 6.6, 6.4, 0.27, 0.56, 415],
  BOTTOM: [7.9, 0.7, 5.2, 7.2, 6.6, 0.27, 0.57, 425],
  UTILITY: [1.2, 2.4, 5.8, 2.0, 13.0, 0.11, 0.62, 275],
};

export function GET() {
  const champs: Record<string, Record<string, number[]>> = {};
  const sums: Record<string, { n: number; s: number[] }> = {};
  for (const [id, roles] of Object.entries(BUILDS?.champions ?? {})) {
    for (const r of roles as unknown as { role: string; bm?: { n: number; avg: number[] } | null }[]) {
      if (!r.bm || r.bm.n < 1) continue;
      if (r.bm.n >= 20) (champs[id] ??= {})[r.role] = [r.bm.n, ...r.bm.avg];
      const t = (sums[r.role] ??= { n: 0, s: r.bm.avg.map(() => 0) });
      t.n += r.bm.n;
      r.bm.avg.forEach((v, i) => (t.s[i] += v * r.bm!.n));
    }
  }
  const roles: Record<string, number[]> = {};
  let collected = true;
  for (const role of Object.keys(ROUGH)) {
    const t = sums[role];
    if (t && t.n >= 300) roles[role] = t.s.map((v) => +(v / t.n).toFixed(3));
    else { roles[role] = ROUGH[role]; collected = false; }
  }
  return new Response(JSON.stringify({ collected, roles, champs }), { headers: { 'content-type': 'application/json' } });
}
