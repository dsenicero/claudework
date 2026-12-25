#!/usr/bin/env node
// Calibration matrix: ~12 varied pass plays x the 14 coverages x N seeds, default (average) rosters.
//
//   node scripts/calibrate.mjs [--n 150] [--seed 1000] [--plays dagger,mesh] [--coverages cover3,cover1]
//                              [--profile default|average|elite_qb|poor_qb|elite_wr|elite_db|elite_ol|elite_dl|...]
//                              [--jobs 4] [--matrix] [--targets] [--json file] [--quiet]
//
//   --matrix    also print the play x coverage tables (completion %, yards/attempt, explosive %)
//   --targets   also print, per play, who is thrown to against each coverage family
//   --profile   attribute sensitivity: overwrite one position group's ratings (see PROFILES); several with commas
//   --json      write every per-play row to a file (for ad-hoc analysis)
//
// Every number is computed from COMPLETED simulations run by the real engine (runPlayLight): nothing is estimated.
// These are SIMULATED estimates from a model that has not been fitted to tracking data; the "bands" are coarse
// league-typical ranges used as a sanity check, not a validation (see docs/CALIBRATION.md).
// The script is an analysis harness (scripts/ may use Node APIs and worker threads); the simulation itself stays
// deterministic: a row depends only on (play spec, coverage, profile, seed).

import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import { buildPlay } from '../src/offense/playbuilder.js';
import { COVERAGE_BY_ID } from '../src/defense/coverages.js';
import { runPlayLight } from '../src/sim/engine.js';
import { hashSeed } from '../src/core/rng.js';

export const COVERAGES = [
  'cover0', 'cover1', 'cover1_robber', 'cover2', 'cover2_man', 'tampa2', 'cover3', 'cover3_buzz', 'cover3_sky',
  'cover4_drop', 'quarters_match', 'cover6', 'cover0_blitz', 'zone_blitz',
];

/** Coverage families used for the football-logic checks. */
export const FAMILY = {
  cover0: 'man', cover1: 'man', cover1_robber: 'man', cover2_man: 'man',
  cover2: 'zone2', tampa2: 'zone2', cover6: 'zone2',
  cover3: 'zone3', cover3_buzz: 'zone3', cover3_sky: 'zone3',
  cover4_drop: 'zone4', quarters_match: 'zone4',
  cover0_blitz: 'blitz', zone_blitz: 'blitz',
};

/** The play mix: concept on a formation that suits it. */
export const PLAYS = [
  { id: 'dagger', formationId: 'gun_trips_r', conceptId: 'dagger' },
  { id: 'mesh', formationId: 'gun_2x2', conceptId: 'mesh' },
  { id: 'four_verticals', formationId: 'gun_2x2', conceptId: 'four_verticals' },
  { id: 'stick', formationId: 'gun_trips_r', conceptId: 'stick' },
  { id: 'smash', formationId: 'gun_2x2', conceptId: 'smash' },
  { id: 'flood', formationId: 'gun_trips_r', conceptId: 'flood' },
  { id: 'y_cross', formationId: 'gun_trips_r', conceptId: 'y_cross' },
  { id: 'levels', formationId: 'gun_trips_r', conceptId: 'levels' },
  { id: 'shallow_cross', formationId: 'gun_2x2', conceptId: 'shallow_cross' },
  { id: 'spacing', formationId: 'gun_trips_r', conceptId: 'spacing' },
  { id: 'mills', formationId: 'gun_2x2', conceptId: 'mills' },
  { id: 'drive', formationId: 'gun_trips_r', conceptId: 'drive' },
];

const QB_KEYS = ['thp', 'sac', 'mac', 'dac', 'ant', 'pro', 'pka', 'tup', 'awr', 'prc'];
const WR_KEYS = ['spd', 'acc', 'agi', 'cod', 'rel', 'srr', 'mrr', 'drr', 'cth', 'cit', 'ctc'];
const DB_KEYS = ['spd', 'acc', 'agi', 'cod', 'mcv', 'zcv', 'prs', 'rcv', 'bsk', 'rrc', 'prc', 'rea', 'awr', 'tak', 'oft', 'pur'];
const OL_KEYS = ['pbk', 'anc', 'ftw', 'bwr', 'str', 'awr'];
const DL_KEYS = ['bsh', 'pmv', 'fmv', 'str', 'acc', 'spd', 'pur'];
const isRecv = (p) => p.pos === 'WR' || p.pos === 'TE' || p.pos === 'RB' || p.pos === 'FB';
const isCover = (p) => p.pos === 'CB' || p.pos === 'S' || p.pos === 'NB' || p.pos === 'OLB' || p.pos === 'ILB';
const isDl = (p) => p.pos === 'DE' || p.pos === 'DT';

/** Attribute profiles: { side, who(player), keys, value }. Values overwrite the listed ratings only. */
export const PROFILES = {
  default: [],
  elite_qb: [{ side: 'offense', who: (p) => p.pos === 'QB', keys: QB_KEYS, value: 93 }],
  poor_qb: [{ side: 'offense', who: (p) => p.pos === 'QB', keys: QB_KEYS, value: 55 }],
  // the two halves of poor_qb, to see which one a difference comes from
  poor_qb_mind: [{ side: 'offense', who: (p) => p.pos === 'QB', keys: ['ant', 'pro', 'awr', 'prc', 'pka'], value: 55 }],
  poor_qb_arm: [{ side: 'offense', who: (p) => p.pos === 'QB', keys: ['thp', 'sac', 'mac', 'dac', 'tup'], value: 55 }],
  elite_wr: [{ side: 'offense', who: isRecv, keys: WR_KEYS, value: 93 }],
  poor_wr: [{ side: 'offense', who: isRecv, keys: WR_KEYS, value: 58 }],
  elite_db: [{ side: 'defense', who: isCover, keys: DB_KEYS, value: 93 }],
  poor_db: [{ side: 'defense', who: isCover, keys: DB_KEYS, value: 58 }],
  elite_ol: [{ side: 'offense', who: (p) => p.pos === 'OL', keys: OL_KEYS, value: 93 }],
  poor_ol: [{ side: 'offense', who: (p) => p.pos === 'OL', keys: OL_KEYS, value: 58 }],
  elite_dl: [{ side: 'defense', who: isDl, keys: DL_KEYS, value: 93 }],
  poor_dl: [{ side: 'defense', who: isDl, keys: DL_KEYS, value: 58 }],
  // every group that the other profiles touch, both sides, at one middling level: the stock rosters are stars
  // (85-95 at the skill positions), which is not what the target bands describe
  average: [
    { side: 'offense', who: (p) => p.pos === 'QB', keys: QB_KEYS, value: 74 },
    { side: 'offense', who: isRecv, keys: WR_KEYS, value: 74 },
    { side: 'defense', who: isCover, keys: DB_KEYS, value: 74 },
    { side: 'offense', who: (p) => p.pos === 'OL', keys: OL_KEYS, value: 74 },
    { side: 'defense', who: isDl, keys: DL_KEYS, value: 74 },
  ],
};

export function applyProfile(play, profileIds) {
  for (const id of profileIds) {
    const rules = PROFILES[id];
    if (!rules) throw new Error(`unknown profile ${id} (have: ${Object.keys(PROFILES).join(', ')})`);
    for (const rule of rules) {
      for (const p of play[rule.side].players) {
        if (!rule.who(p)) continue;
        for (const k of rule.keys) p.attrs[k] = rule.value;
      }
    }
  }
  return play;
}

export function makePlay(spec, coverageId, profileIds) {
  const play = buildPlay({ formationId: spec.formationId, conceptId: spec.conceptId, personnel: spec.personnel, defense: { coverageId } });
  return applyProfile(play, profileIds || []);
}

/** One completed play -> a flat row. Event-derived fields come from the engine's own event log. */
export function rowOf(run, playId, coverageId, seed) {
  const r = run.result;
  const row = {
    play: playId, cov: coverageId, seed, outcome: r.outcome, yards: r.yards, air: r.airYards, yac: r.yac,
    target: r.targetId, ttt: r.timeToThrow, ttp: r.timeToPressure, pressured: r.pressured, td: r.touchdown,
    route: null, depth: null, throwType: null, drop: false, pbu: false, tip: false, sep: null, catchable: false,
    lineTip: false, missYd: null, underPressure: false, ec: r.estCompletionProb, ei: r.estInterceptionProb, how: null,
    cc: null, ci: null, // the quarterback's estimate when he COMMITTED (ec / ei: at the release)
  };
  const ev = run.events;
  let offAttempt = false;
  for (let i = 0; i < ev.length; i++) {
    const e = ev[i];
    const d = e.data;
    if (e.type === 'throw_release') {
      row.depth = d.depth;
      row.throwType = d.type;
      row.missYd = d.missYd;
      row.underPressure = d.pressure > 0.5;
    } else if (e.type === 'throw_commit') {
      row.how = d && d.how ? d.how : null;
      if (d && typeof d.compProb === 'number') { row.cc = d.compProb; row.ci = d.intRisk; }
    } else if (e.type === 'catch' || e.type === 'drop') {
      if (!offAttempt && d && typeof d.separation === 'number') {
        offAttempt = true;
        row.sep = d.separation;
        row.catchable = true;
      }
      if (e.type === 'drop') row.drop = true;
    } else if (e.type === 'pbu') {
      row.pbu = true;
      if (!offAttempt && d && typeof d.separation === 'number') {
        offAttempt = true;
        row.sep = d.separation;
      }
    } else if (e.type === 'tip') {
      row.tip = true;
      if (d && typeof d.depth === 'number' && d.depth < 3) row.lineTip = true;
    }
  }
  if (r.targetId) {
    const w = run.world;
    const t = w.players[w.byId[r.targetId]];
    row.route = t && t.route && t.route.name ? t.route.name : (t && t.role === 'check_release' ? 'check' : null);
  }
  return row;
}

// ---------------------------------------------------------------- worker
if (!isMainThread) {
  const { jobs, n, seedBase, profiles } = workerData;
  for (const job of jobs) {
    const spec = PLAYS.find((p) => p.id === job.play);
    const play = makePlay(spec, job.cov, profiles);
    const rows = [];
    for (let i = 0; i < n; i++) {
      const seed = hashSeed(seedBase, i);
      rows.push(rowOf(runPlayLight(play, seed), job.play, job.cov, seed));
    }
    parentPort.postMessage({ job, rows });
  }
}

// ---------------------------------------------------------------- statistics
function pct(a, b) { return b > 0 ? (100 * a) / b : 0; }
function mean(list) { let s = 0; for (const v of list) s += v; return list.length ? s / list.length : 0; }
function median(list) {
  if (!list.length) return 0;
  const s = list.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function summarize(rows) {
  const n = rows.length;
  const c = { complete: 0, incomplete: 0, interception: 0, sack: 0, scramble: 0, throwaway: 0, timeout: 0 };
  let yards = 0; let compYards = 0; let expl = 0; let td = 0; let pressured = 0; let drops = 0; let pbus = 0; let tips = 0;
  let catchable = 0;
  const ttt = []; const air = []; const yac = []; const sep = []; const ttp = []; const depthAll = [];
  const depthBins = { behind: 0, short: 0, mid: 0, deep: 0 };
  let aimed = 0;
  for (const r of rows) {
    c[r.outcome] = (c[r.outcome] || 0) + 1;
    yards += r.yards;
    if (r.outcome === 'complete') { compYards += r.yards; air.push(r.air); yac.push(r.yac); }
    if ((r.outcome === 'complete' || r.outcome === 'scramble') && r.yards >= 20) expl++;
    if (r.td) td++;
    if (r.pressured) pressured++;
    if (r.ttt !== null && r.outcome !== 'throwaway') ttt.push(r.ttt);
    if (r.ttp !== null) ttp.push(r.ttp);
    if (r.drop) drops++;
    if (r.pbu) pbus++;
    if (r.tip) tips++;
    if (r.catchable) catchable++;
    if (r.sep !== null && r.sep >= 0) sep.push(Math.min(r.sep, 10));
    if (r.depth !== null && r.target) {
      aimed++;
      depthAll.push(r.depth);
      if (r.depth < 0) depthBins.behind++;
      else if (r.depth < 10) depthBins.short++;
      else if (r.depth < 20) depthBins.mid++;
      else depthBins.deep++;
    }
  }
  const att = c.complete + c.incomplete + c.interception + c.throwaway;
  const ttpBins = { lt2: 0, lt25: 0, lt3: 0, lt35: 0, ge35: 0 };
  for (const t of ttp) {
    if (t < 2) ttpBins.lt2++; else if (t < 2.5) ttpBins.lt25++; else if (t < 3) ttpBins.lt3++; else if (t < 3.5) ttpBins.lt35++; else ttpBins.ge35++;
  }
  return {
    n, att, counts: c,
    comp: pct(c.complete, att), ypa: att ? compYards / att : 0, ypp: n ? yards / n : 0,
    int: pct(c.interception, n), sack: pct(c.sack, n), press: pct(pressured, n), ta: pct(c.throwaway, n),
    scr: pct(c.scramble, n), expl: pct(expl, n), td: pct(td, n), timeout: pct(c.timeout, n),
    ttt: mean(ttt), tttMed: median(ttt), air: mean(air), yac: mean(yac), yacMed: median(yac),
    drop: pct(drops, catchable), pbu: pct(pbus, att), tip: pct(tips, att), sep: mean(sep),
    intendedAir: mean(depthAll),
    depth: { behind: pct(depthBins.behind, aimed), short: pct(depthBins.short, aimed), mid: pct(depthBins.mid, aimed), deep: pct(depthBins.deep, aimed) },
    ttp: mean(ttp), ttpBins, ttpN: ttp.length,
  };
}

/** Target bands for an average roster over the whole mix (pass plays only). [lo, hi]. */
export const BANDS = {
  comp: [58, 70], ypa: [6.0, 8.5], int: [1.5, 4], sack: [4, 9], press: [20, 40], ttt: [2.4, 3.0], air: [6, 10],
  yac: [3.5, 6.5], drop: [2, 6], expl: [6, 12], td: [0, 3],
};
/** Looser per-coverage bands (one coverage against the whole mix); blitzes may run hotter on sacks/pressure. */
export const COVERAGE_BANDS = {
  comp: [50, 76], ypa: [4.8, 10], int: [0.5, 6], sack: [2, 11], press: [12, 48], ttt: [2.2, 3.2], air: [4.5, 11.5],
  yac: [2.5, 8], drop: [1, 8], expl: [3, 16], td: [0, 4],
};
const BLITZ_BANDS = { ...COVERAGE_BANDS, sack: [5, 16], press: [25, 65], ttt: [1.9, 3.0], comp: [45, 72], int: [0.5, 7], expl: [4, 18] };

export function flags(s, bands) {
  const out = [];
  for (const k of Object.keys(bands)) {
    const [lo, hi] = bands[k];
    if (s[k] < lo - 1e-9) out.push(`${k} low`);
    else if (s[k] > hi + 1e-9) out.push(`${k} high`);
  }
  if (s.timeout > 0) out.push('timeouts');
  return out;
}

const f1 = (v) => v.toFixed(1);
const f2 = (v) => v.toFixed(2);
const f0 = (v) => v.toFixed(0);
function pad(s, w) { s = String(s); return s.length >= w ? s : s + ' '.repeat(w - s.length); }
function lpad(s, w) { s = String(s); return s.length >= w ? s : ' '.repeat(w - s.length) + s; }

const COLS = [
  ['Comp%', 'comp', f1], ['Y/A', 'ypa', f1], ['Y/pl', 'ypp', f1], ['INT%', 'int', f1], ['Sack%', 'sack', f1],
  ['Prs%', 'press', f0], ['TA%', 'ta', f1], ['Scr%', 'scr', f1], ['Expl%', 'expl', f1], ['TD%', 'td', f1],
  ['TTT', 'ttt', f2], ['med', 'tttMed', f2], ['Air', 'air', f1], ['YAC', 'yac', f1], ['Drop%', 'drop', f1],
  ['PBU%', 'pbu', f1], ['Sep', 'sep', f1],
];

function header(first, w) {
  return pad(first, w) + COLS.map((c) => lpad(c[0], 7)).join('');
}
function line(name, s, w, fl) {
  return pad(name, w) + COLS.map((c) => lpad(c[2](s[c[1]]), 7)).join('') + (fl && fl.length ? `   <-- ${fl.join(', ')}` : '');
}

function parseArgs(argv) {
  const o = { n: 150, seed: 1000, jobs: Math.max(1, Math.min(os.cpus().length, 8)), profiles: [], matrix: false, targets: false, quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--n') o.n = Number(next());
    else if (a === '--seed') o.seed = Number(next());
    else if (a === '--plays') o.plays = next().split(',');
    else if (a === '--coverages') o.coverages = next().split(',');
    else if (a === '--profile') o.profiles = next().split(',').filter((s) => s && s !== 'default');
    else if (a === '--jobs') o.jobs = Math.max(1, Number(next()));
    else if (a === '--matrix') o.matrix = true;
    else if (a === '--targets') o.targets = true;
    else if (a === '--json') o.json = next();
    else if (a === '--quiet') o.quiet = true;
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

/** Run the matrix on worker threads. Resolves with all rows in a deterministic (play, coverage, seed index) order. */
export function runMatrix(o) {
  const plays = (o.plays || PLAYS.map((p) => p.id));
  const coverages = o.coverages || COVERAGES;
  for (const id of plays) if (!PLAYS.find((p) => p.id === id)) throw new Error(`unknown play ${id}`);
  for (const id of coverages) if (!COVERAGE_BY_ID[id]) throw new Error(`unknown coverage ${id}`);
  const jobs = [];
  for (const play of plays) for (const cov of coverages) jobs.push({ play, cov, k: jobs.length });
  const nWorkers = Math.min(o.jobs, jobs.length);
  const buckets = Array.from({ length: nWorkers }, () => []);
  jobs.forEach((j, i) => buckets[i % nWorkers].push(j));
  const results = new Array(jobs.length);
  return new Promise((resolve, reject) => {
    let pending = jobs.length;
    for (const bucket of buckets) {
      const w = new Worker(new URL(import.meta.url), { workerData: { jobs: bucket, n: o.n, seedBase: o.seed, profiles: o.profiles } });
      w.on('message', (m) => {
        results[m.job.k] = m.rows;
        if (--pending === 0) resolve({ rows: results.flat(), plays, coverages });
      });
      w.on('error', reject);
    }
  });
}

function by(rows, key) {
  const m = new Map();
  for (const r of rows) {
    const k = r[key];
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(r);
  }
  return m;
}

function shareLine(rows, key) {
  const m = new Map();
  let total = 0;
  for (const r of rows) {
    if (!r.target || r.outcome === 'throwaway') continue;
    const k = r[key] || '?';
    let e = m.get(k);
    if (!e) m.set(k, e = { n: 0, c: 0, i: 0, y: 0 });
    e.n++; total++;
    if (r.outcome === 'complete') { e.c++; e.y += r.yards; }
    if (r.outcome === 'interception') e.i++;
  }
  return [...m.entries()].sort((a, b) => b[1].n - a[1].n)
    .map(([k, e]) => `${k} ${f0(pct(e.n, total))}% (${f0(pct(e.c, e.n))}c ${f1(e.n ? e.y / e.n : 0)}ya${e.i ? ` ${e.i}int` : ''})`).join('  ');
}

export function report(res, o) {
  const { rows, plays, coverages } = res;
  const out = [];
  const W = 16;
  const prof = o.profiles.length ? o.profiles.join('+') : 'default rosters';
  out.push(`GRIDIRON LAB calibration: ${plays.length} plays x ${coverages.length} coverages x ${o.n} seeds (seed base ${o.seed}), ${prof}`);
  out.push('Simulated estimates (not fitted to tracking data). Bands: ' + Object.keys(BANDS).map((k) => `${k} ${BANDS[k][0]}-${BANDS[k][1]}`).join(', '));
  out.push('');
  out.push(header('coverage', W));
  const covRows = by(rows, 'cov');
  const covStats = {};
  for (const id of coverages) {
    const s = covStats[id] = summarize(covRows.get(id) || []);
    out.push(line(id, s, W, flags(s, FAMILY[id] === 'blitz' ? BLITZ_BANDS : COVERAGE_BANDS)));
  }
  const all = summarize(rows);
  out.push(line('OVERALL', all, W, flags(all, BANDS)));
  out.push('');
  out.push(header('family', W));
  const famStats = {};
  for (const fam of ['man', 'zone2', 'zone3', 'zone4', 'blitz']) {
    const sub = rows.filter((r) => FAMILY[r.cov] === fam);
    if (!sub.length) continue;
    famStats[fam] = summarize(sub);
    out.push(line(fam, famStats[fam], W));
  }
  out.push('');
  out.push(header('play', W));
  const playRows = by(rows, 'play');
  const playStats = {};
  for (const id of plays) {
    playStats[id] = summarize(playRows.get(id) || []);
    out.push(line(id, playStats[id], W));
  }
  out.push('');
  out.push(`Target depth (share of aimed throws): behind LOS ${f1(all.depth.behind)}%, 0-9 yd ${f1(all.depth.short)}%, 10-19 yd ${f1(all.depth.mid)}%, 20+ yd ${f1(all.depth.deep)}%; mean intended air yards ${f1(all.intendedAir)}`);
  const b = all.ttpBins;
  out.push(`Time to pressure (${all.ttpN} pressured plays of ${all.n}, mean ${f2(all.ttp)} s): <2.0 s ${f1(pct(b.lt2, all.ttpN))}%, 2.0-2.5 ${f1(pct(b.lt25, all.ttpN))}%, 2.5-3.0 ${f1(pct(b.lt3, all.ttpN))}%, 3.0-3.5 ${f1(pct(b.lt35, all.ttpN))}%, 3.5+ ${f1(pct(b.ge35, all.ttpN))}%`);
  out.push(`Outcomes: ${Object.keys(all.counts).map((k) => `${k} ${all.counts[k]}`).join(', ')}; tipped ${f1(all.tip)}% of attempts`);
  out.push('Targets by route: ' + shareLine(rows, 'route'));
  // How well does the quarterback's own estimate match what then happened? (aimed throws only)
  const aimedRows = rows.filter((r) => r.target && r.outcome !== 'throwaway' && typeof r.ec === 'number' && r.ttt !== null);
  const bucket = (lo, hi, key) => aimedRows.filter((r) => r[key] >= lo && r[key] < hi);
  const cal = [];
  for (const [lo, hi] of [[0, 0.3], [0.3, 0.5], [0.5, 0.65], [0.65, 0.8], [0.8, 1.01]]) {
    const b = bucket(lo, hi, 'ec');
    if (b.length) cal.push(`${f0(lo * 100)}-${f0(Math.min(hi, 1) * 100)}%: ${f0(pct(b.filter((r) => r.outcome === 'complete').length, b.length))}% of ${b.length}`);
  }
  out.push('QB estimate check - completion by his estimated completion chance: ' + cal.join('; '));
  const cal2 = [];
  for (const [lo, hi] of [[0, 0.02], [0.02, 0.05], [0.05, 0.08], [0.08, 0.12], [0.12, 1.01]]) {
    const b = bucket(lo, hi, 'ei');
    if (b.length) cal2.push(`${f0(lo * 100)}-${f0(Math.min(hi, 1) * 100)}%: ${f1(pct(b.filter((r) => r.outcome === 'interception').length, b.length))}% of ${b.length}`);
  }
  out.push('QB estimate check - interceptions by his estimated interception risk: ' + cal2.join('; '));
  const cal3 = [];
  const cal4 = [];
  const committed = aimedRows.filter((r) => typeof r.cc === 'number');
  for (const [lo, hi] of [[0, 0.3], [0.3, 0.5], [0.5, 0.65], [0.65, 0.8], [0.8, 1.01]]) {
    const b3 = committed.filter((r) => r.cc >= lo && r.cc < hi);
    if (b3.length) cal3.push(`${f0(lo * 100)}-${f0(Math.min(hi, 1) * 100)}%: ${f0(pct(b3.filter((r) => r.outcome === 'complete').length, b3.length))}% of ${b3.length}`);
  }
  for (const [lo, hi] of [[0, 0.02], [0.02, 0.05], [0.05, 0.08], [0.08, 0.12], [0.12, 1.01]]) {
    const b3 = committed.filter((r) => r.ci >= lo && r.ci < hi);
    if (b3.length) cal4.push(`${f0(lo * 100)}-${f0(Math.min(hi, 1) * 100)}%: ${f1(pct(b3.filter((r) => r.outcome === 'interception').length, b3.length))}% of ${b3.length}`);
  }
  out.push('  ... by his estimates when he COMMITTED to the throw - completion: ' + cal3.join('; '));
  out.push('  ... by his estimates when he COMMITTED to the throw - interceptions: ' + cal4.join('; '));
  const hows = by(aimedRows, 'how');
  out.push('Throws by decision: ' + [...hows.entries()].sort((a, b2) => b2[1].length - a[1].length).map(([k, v]) => `${k} ${f0(pct(v.length, aimedRows.length))}% (${f0(pct(v.filter((r) => r.outcome === 'complete').length, v.length))}c ${f1(pct(v.filter((r) => r.outcome === 'interception').length, v.length))}int)`).join('  '));

  if (o.matrix) {
    for (const [title, key, fmt] of [['Completion %', 'comp', f0], ['Yards / attempt', 'ypa', f1], ['Explosive %', 'expl', f0], ['INT %', 'int', f0], ['Sack %', 'sack', f0]]) {
      out.push('');
      out.push(`${title} by play x coverage`);
      out.push(pad('', W) + coverages.map((c) => lpad(c.replace('cover', 'c').replace('quarters_match', 'qtr_m').replace('_blitz', '_blz').replace('_robber', '_rob').slice(0, 7), 8)).join(''));
      for (const p of plays) {
        const sub = by(playRows.get(p) || [], 'cov');
        out.push(pad(p, W) + coverages.map((c) => lpad(fmt(summarize(sub.get(c) || [])[key]), 8)).join(''));
      }
    }
  }
  if (o.targets) {
    out.push('');
    out.push('Targets per play and coverage family: share (completion %, yards per target)');
    for (const p of plays) {
      out.push(`  ${p}`);
      for (const fam of ['man', 'zone2', 'zone3', 'zone4', 'blitz']) {
        const sub = (playRows.get(p) || []).filter((r) => FAMILY[r.cov] === fam);
        if (sub.length) out.push(`    ${pad(fam, 6)} ${shareLine(sub, 'route')}`);
      }
    }
  }

  // Football-logic checks (concept vs coverage); each prints the two numbers compared.
  const cell = (p, c) => summarize(rows.filter((r) => r.play === p && r.cov === c));
  const has = (p, ...cs) => plays.includes(p) && cs.every((c) => coverages.includes(c));
  const checks = [];
  const check = (label, ok, detail) => checks.push(`  [${ok ? 'ok' : 'XX'}] ${label}: ${detail}`);
  if (famStats.man && famStats.zone4) {
    const zs = summarize(rows.filter((r) => FAMILY[r.cov] === 'zone2' || FAMILY[r.cov] === 'zone3' || FAMILY[r.cov] === 'zone4'));
    check('man: lower completion % than zone', famStats.man.comp < zs.comp, `man ${f1(famStats.man.comp)} vs zone ${f1(zs.comp)}`);
    check('man: more explosives than zone', famStats.man.expl > zs.expl, `man ${f1(famStats.man.expl)} vs zone ${f1(zs.expl)}`);
    if (famStats.blitz) {
      const base = summarize(rows.filter((r) => FAMILY[r.cov] !== 'blitz'));
      check('blitz: more sacks than base calls', famStats.blitz.sack > base.sack, `blitz ${f1(famStats.blitz.sack)} vs base ${f1(base.sack)}`);
      check('blitz: more explosives than base calls', famStats.blitz.expl > base.expl, `blitz ${f1(famStats.blitz.expl)} vs base ${f1(base.expl)}`);
    }
    check('quarters: fewer explosives than Cover 3 family', famStats.zone4.expl < famStats.zone3.expl, `quarters ${f1(famStats.zone4.expl)} vs cover 3 ${f1(famStats.zone3.expl)}`);
  }
  if (has('four_verticals', 'cover3', 'cover4_drop')) {
    const a = cell('four_verticals', 'cover3'); const c = cell('four_verticals', 'cover4_drop');
    check('Four Verticals stresses Cover 3 more than Cover 4', a.ypa > c.ypa, `Y/A ${f1(a.ypa)} vs ${f1(c.ypa)}, explosive ${f1(a.expl)} vs ${f1(c.expl)}`);
  }
  if (has('smash', 'cover2', 'cover3')) {
    const a = cell('smash', 'cover2'); const c = cell('smash', 'cover3');
    const cornerShare = (p, cv) => {
      const sub = rows.filter((r) => r.play === p && r.cov === cv && r.target && r.outcome !== 'throwaway');
      const k = sub.filter((r) => r.route === 'corner');
      return { share: pct(k.length, sub.length), comp: pct(k.filter((r) => r.outcome === 'complete').length, k.length) };
    };
    const k2 = cornerShare('smash', 'cover2'); const k3 = cornerShare('smash', 'cover3');
    check('Smash beats Cover 2 (corner over the squat corner)', a.ypa > c.ypa || k2.share > k3.share, `Y/A ${f1(a.ypa)} vs Cover 3 ${f1(c.ypa)}; corner route ${f0(k2.share)}% of targets at ${f0(k2.comp)}% vs ${f0(k3.share)}% at ${f0(k3.comp)}% against Cover 3`);
  }
  if (has('flood', 'cover3', 'cover4_drop')) {
    const a = cell('flood', 'cover3'); const c = cell('flood', 'cover2');
    check('Flood stresses the Cover 3 flat defender', a.comp > 60 && a.ypa > 6, `Cover 3: ${f1(a.comp)}% for ${f1(a.ypa)} Y/A (Cover 2: ${f1(c.comp)}% for ${f1(c.ypa)})`);
  }
  if (has('mesh', 'cover1', 'cover3')) {
    const man = summarize(rows.filter((r) => r.play === 'mesh' && FAMILY[r.cov] === 'man'));
    const allMan = famStats.man || man;
    check('Mesh beats man (better than the average concept vs man)', man.ypa > allMan.ypa || man.comp > allMan.comp + 3, `Mesh vs man ${f1(man.comp)}% for ${f1(man.ypa)} Y/A; all plays vs man ${f1(allMan.comp)}% for ${f1(allMan.ypa)}`);
  }
  if (checks.length) {
    out.push('');
    out.push('Concept-vs-coverage checks');
    out.push(...checks);
  }
  return { text: out.join('\n'), all, covStats, famStats, playStats };
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help) {
    console.log('node scripts/calibrate.mjs [--n 150] [--seed 1000] [--plays a,b] [--coverages a,b] [--profile id] [--jobs 4] [--matrix] [--targets] [--json file]');
    return;
  }
  const t0 = process.hrtime.bigint();
  const res = await runMatrix(o);
  const sec = Number(process.hrtime.bigint() - t0) / 1e9;
  const rep = report(res, o);
  console.log(rep.text);
  if (!o.quiet) console.log(`\n${res.rows.length} plays in ${sec.toFixed(1)} s (${(res.rows.length / sec).toFixed(0)} plays/s on ${o.jobs} threads)`);
  if (o.json) writeFileSync(o.json, JSON.stringify(res.rows));
}

const invoked = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());
if (isMainThread && invoked) main().catch((err) => { console.error(err); process.exitCode = 1; });
