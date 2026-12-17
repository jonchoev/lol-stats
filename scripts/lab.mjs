// Matchup planner data: which items players build depending on their lane opponent
// and on what the enemy (and allied) team looks like. Kept in its own state file
// (data/lab-<platform>.json) and summarised to src/data/lab/<platform>.json.
//
// Team "traits" come from the real stats of each game: damage split (AD/AP), healing,
// damage mitigated (tankiness) and crowd control, each per minute. A team has a trait
// when it is in the top 30% of recent teams for it (thresholds kept from a rolling sample),
// so the site can apply the same thresholds to a team picked on the page (estimated from
// each champion's average profile, also kept here).
import fs from 'node:fs/promises';

const RESERVOIR = 4000;
const Q = 0.7;
export const TRAITS = ['ad', 'ap', 'heal', 'tank', 'cc'];

export async function loadLab(file, patch) {
  try {
    const s = JSON.parse(await fs.readFile(file, 'utf8'));
    if (s.patch === patch) return s;
    // new patch: start over, but keep the champion profiles and team sample (they barely move)
    return { patch, matches: 0, team: s.team ?? [], prof: s.prof ?? {}, champs: {} };
  } catch {
    return { patch, matches: 0, team: [], prof: {}, champs: {} };
  }
}

const inc = (o, k, win, pos) => {
  const v = (o[k] ??= pos === undefined ? [0, 0] : [0, 0, 0]);
  v[0]++;
  if (win) v[1]++;
  if (pos !== undefined) v[2] += pos;
};

function quantile(values, q) {
  const v = [...values].sort((a, b) => a - b);
  return v[Math.min(v.length - 1, Math.floor(q * v.length))];
}

// [physShare, magicShare, heal/min, mitigated/min, cc sec/min] for a set of participants
function teamValues(ps, minutes) {
  let ph = 0, mg = 0, tr = 0, heal = 0, mit = 0, cc = 0;
  for (const p of ps) {
    ph += p.physicalDamageDealtToChampions ?? 0;
    mg += p.magicDamageDealtToChampions ?? 0;
    tr += p.trueDamageDealtToChampions ?? 0;
    heal += p.totalHeal ?? 0;
    mit += p.damageSelfMitigated ?? 0;
    cc += p.timeCCingOthers ?? 0;
  }
  const dmg = ph + mg + tr || 1;
  return [ph / dmg, mg / dmg, heal / minutes, mit / minutes, cc / minutes];
}

export function thresholds(lab) {
  if (lab.team.length < 200) return null;
  const col = (i) => lab.team.map((t) => t[i]);
  return {
    ad: +quantile(col(0), Q).toFixed(4),
    ap: +quantile(col(1), Q).toFixed(4),
    heal: Math.round(quantile(col(2), Q)),
    tank: Math.round(quantile(col(3), Q)),
    cc: +quantile(col(4), Q).toFixed(2),
  };
}

const traitsOf = (v, thr) => {
  if (!thr) return [];
  const t = [];
  if (v[0] >= thr.ad) t.push('ad');
  if (v[1] >= thr.ap) t.push('ap');
  if (v[2] >= thr.heal) t.push('heal');
  if (v[3] >= thr.tank) t.push('tank');
  if (v[4] >= thr.cc) t.push('cc');
  return t;
};

// rows: output of extract() (with pid, route, starting); match: match-v5 object
export function addLab(lab, match, rows, byKey) {
  const minutes = match.info.gameDuration / 60;
  const parts = match.info.participants;
  const thr = (lab._thr && lab.matches % 50 !== 0) ? lab._thr : (lab._thr = thresholds(lab));
  const teams = {};
  for (const id of [100, 200]) {
    const v = teamValues(parts.filter((p) => p.teamId === id), minutes);
    teams[id] = { v, traits: traitsOf(v, thr) };
    lab.team.push(v.map((x) => +x.toFixed(3)));
  }
  if (lab.team.length > RESERVOIR) lab.team.splice(0, lab.team.length - RESERVOIR);

  // champion profiles: running sums of the same per-minute stats
  for (const p of parts) {
    const c = byKey[p.championId];
    if (!c) continue;
    const pr = (lab.prof[c] ??= [0, 0, 0, 0, 0, 0, 0]);
    pr[0]++;
    pr[1] += (p.physicalDamageDealtToChampions ?? 0) / minutes;
    pr[2] += (p.magicDamageDealtToChampions ?? 0) / minutes;
    pr[3] += (p.trueDamageDealtToChampions ?? 0) / minutes;
    pr[4] += (p.totalHeal ?? 0) / minutes;
    pr[5] += (p.damageSelfMitigated ?? 0) / minutes;
    pr[6] += (p.timeCCingOthers ?? 0) / minutes;
  }

  for (const r of rows) {
    if (!r.role || r.role === 'UNKNOWN' || !r.route?.length) continue;
    const p = parts.find((q) => q.participantId === r.pid);
    if (!p) continue;
    const enemy = teams[p.teamId === 100 ? 200 : 100].traits;
    const ally = teams[p.teamId].traits.filter((t) => t === 'ad' || t === 'ap').map((t) => 'a_' + t);
    const c = ((lab.champs[r.champ] ??= {})[r.role] ??= { g: 0, w: 0, it: {}, st: {}, tg: {}, ti: {}, vo: {} });
    c.g++;
    if (r.win) c.w++;
    inc((c.sd ??= {}), p.teamId === 100 ? 'blue' : 'red', r.win);
    r.route.forEach((id, i) => inc(c.it, id, r.win, i));
    if (r.starting) inc(c.st, r.starting, r.win);
    for (const t of [...enemy, ...ally]) {
      inc(c.tg, t, r.win);
      const ti = (c.ti[t] ??= {});
      for (const id of r.route) inc(ti, id, r.win);
    }
    if (r.vs) {
      const vo = (c.vo[r.vs] ??= {});
      inc(vo, '_', r.win);
      // what was built first into this opponent: starting items, boots and the first 3 items
      if (r.starting) inc(vo, 's' + r.starting, r.win);
      for (const id of r.route.slice(0, 4)) inc(vo, id, r.win);
    }
  }
  lab.matches++;
}

const pairs = (o, min) => Object.fromEntries(Object.entries(o).filter(([, v]) => v[0] >= min));

export function summariseLab(lab, platform) {
  const prof = {};
  for (const [c, p] of Object.entries(lab.prof)) {
    if (p[0] < 3) continue;
    prof[c] = [p[0], ...p.slice(1).map((x) => Math.round(x / p[0] * 10) / 10)];
  }
  const champs = {};
  for (const [c, roles] of Object.entries(lab.champs)) {
    for (const [role, r] of Object.entries(roles)) {
      if (r.g < 5) continue;
      const it = {};
      for (const [id, [g, w, pos]] of Object.entries(r.it)) {
        if (g >= 2) it[id] = [g, w, Math.round(pos / g * 10) / 10];
      }
      const ti = {};
      for (const [t, items] of Object.entries(r.ti)) ti[t] = pairs(items, 2);
      const vo = {};
      for (const [opp, items] of Object.entries(r.vo)) {
        if (items._[0] >= 2) vo[opp] = pairs(items, 1);
      }
      const st = Object.entries(r.st).sort((a, b) => b[1][0] - a[1][0]).slice(0, 4);
      (champs[c] ??= {})[role] = { g: r.g, w: r.w, sd: r.sd ?? {}, it, st, tg: r.tg, ti, vo };
    }
  }
  return {
    patch: lab.patch,
    matches: lab.matches,
    region: platform,
    updated: new Date().toISOString(),
    thr: thresholds(lab),
    prof,
    champs,
  };
}

export async function saveLab(lab, stateFile, outFile, platform) {
  const { _thr, ...rest } = lab;
  await fs.writeFile(stateFile, JSON.stringify(rest));
  await fs.writeFile(outFile, JSON.stringify(summariseLab(lab, platform)));
}
