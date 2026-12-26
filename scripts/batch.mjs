#!/usr/bin/env node
// Monte Carlo sanity batch: one play x many coverages x N seeds -> the Coverage Comparison Matrix.
//
//   node scripts/batch.mjs [--n 200] [--seed 1000] [--coverages a,b,c | --coverage id] [--concept id]
//                          [--formation id] [--personnel id] [--front id] [--defpersonnel id] [--json]
//
// Every number comes from src/analysis/montecarlo.js (runBatchSync -> aggregate): completed simulations only.
// Exit code 1 when a row is degenerate (see DEGENERATE below), so the script can gate a build.

import { defaultPlay, buildPlay, DEFAULT_PLAY_SPEC } from '../src/offense/playbuilder.js';
import { COVERAGE_BY_ID, applyDefense } from '../src/defense/coverages.js';
import { runBatchSync } from '../src/analysis/montecarlo.js';

export const DEFAULT_COVERAGES = [
  'cover0', 'cover1', 'cover1_robber', 'cover2', 'cover2_man', 'tampa2', 'cover3', 'cover3_buzz', 'cover3_sky',
  'cover4_drop', 'quarters_match', 'cover6', 'cover0_blitz', 'zone_blitz',
];

function parseArgs(argv) {
  const o = { n: 200, seed: 1000, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--n') o.n = Number(next());
    else if (a === '--seed') o.seed = Number(next());
    else if (a === '--coverages') o.coverages = next().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--coverage') o.coverages = [next()];
    else if (a === '--concept') o.concept = next();
    else if (a === '--formation') o.formation = next();
    else if (a === '--personnel') o.personnel = next();
    else if (a === '--front') o.front = next();
    else if (a === '--defpersonnel') o.defPersonnel = next();
    else if (a === '--json') o.json = true;
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

export function makePlay(o) {
  if (!o.concept && !o.formation && !o.personnel && !o.front && !o.defPersonnel) return defaultPlay();
  const d = DEFAULT_PLAY_SPEC;
  return buildPlay({
    formationId: o.formation || d.formationId,
    personnel: o.personnel || d.personnel,
    conceptId: o.concept || d.conceptId,
    defense: {
      personnel: o.defPersonnel || d.defense.personnel,
      frontId: o.front || d.defense.frontId,
      coverageId: (o.coverages && o.coverages[0]) || d.defense.coverageId,
    },
  });
}

function pad(s, w) {
  s = String(s);
  return s.length >= w ? s : s + ' '.repeat(w - s.length);
}
function lpad(s, w) {
  s = String(s);
  return s.length >= w ? s : ' '.repeat(w - s.length) + s;
}

/** Why a row would be degenerate (empty array = sane). `rushers` = number of pass rushers in the call. */
export function degenerate(stats, rushers) {
  const why = [];
  if (stats.attempts > 0 && (stats.completionPct <= 0 || stats.completionPct >= 100)) why.push(`completion ${stats.completionPct.toFixed(0)}%`);
  if (rushers <= 4 && stats.sackPct > 25) why.push(`sacks ${stats.sackPct.toFixed(0)}% vs a ${rushers}-man rush`);
  if (stats.intPct > 10) why.push(`INT ${stats.intPct.toFixed(1)}%`);
  if (stats.avgTimeToThrow && (stats.avgTimeToThrow < 1.8 || stats.avgTimeToThrow > 3.6) && rushers <= 4) why.push(`throw time ${stats.avgTimeToThrow.toFixed(2)} s`);
  if (stats.yardsPerPlay >= 30) why.push(`${stats.yardsPerPlay.toFixed(1)} yd/play`);
  if (stats.timeoutPct > 0) why.push(`${stats.timeoutPct.toFixed(1)}% timeouts`);
  return why;
}

function rushersOf(play) {
  let n = 0;
  for (const p of play.defense.players) {
    const a = p.assignment;
    if (a && (a.type === 'rush' || (a.type === 'blitz' && !a.sim))) n++;
  }
  return n;
}

function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help) {
    console.log('node scripts/batch.mjs [--n 200] [--seed 1000] [--coverages a,b] [--concept id] [--formation id] [--json]');
    return 0;
  }
  const play = makePlay(o);
  const coverages = o.coverages || DEFAULT_COVERAGES;
  for (const id of coverages) if (!COVERAGE_BY_ID[id]) throw new Error(`unknown coverage ${id}`);
  const t0 = process.hrtime.bigint();
  const res = runBatchSync(play, { n: o.n, seedBase: o.seed, coverageIds: coverages });
  const sec = Number(process.hrtime.bigint() - t0) / 1e9;
  if (o.json) {
    const out = {};
    for (const id of coverages) out[id] = res.byCoverage[id].stats;
    console.log(JSON.stringify(out, null, 1));
    return 0;
  }
  console.log(`${play.name || 'play'}  -  ${o.n} seeds per coverage (seed base ${o.seed})`);
  console.log(`${pad('coverage', 15)}${lpad('Comp%', 6)}${lpad('Yd/pl', 7)}${lpad('Yd/cmp', 7)}${lpad('INT%', 6)}${lpad('Sack%', 6)}${lpad('Expl%', 6)}${lpad('TTT', 6)}${lpad('Prs%', 6)}${lpad('Scr%', 6)}${lpad('TA%', 6)}${lpad('YAC', 6)}  target share`);
  let bad = 0;
  const allTargets = {};
  for (const id of coverages) {
    const variant = res.byCoverage[id];
    const s = variant.stats;
    const cov = JSON.parse(JSON.stringify(play));
    cov.defense.coverageId = id;
    const rushers = rushersOfCoverage(play, id);
    const share = Object.keys(s.targetShare).sort((a, b) => s.targetShare[b] - s.targetShare[a])
      .map((k) => `${k} ${s.targetShare[k].toFixed(0)}`).join('  ');
    for (const k of Object.keys(s.targetShare)) allTargets[k] = Math.max(allTargets[k] || 0, s.targetShare[k]);
    const why = degenerate(s, rushers);
    if (why.length) bad++;
    console.log(`${pad(id, 15)}${lpad(s.completionPct.toFixed(1), 6)}${lpad(s.yardsPerPlay.toFixed(1), 7)}${lpad(s.yardsPerCompletion.toFixed(1), 7)}${lpad(s.intPct.toFixed(1), 6)}${lpad(s.sackPct.toFixed(1), 6)}${lpad(s.explosivePct.toFixed(1), 6)}${lpad(s.avgTimeToThrow.toFixed(2), 6)}${lpad(s.pressurePct.toFixed(0), 6)}${lpad(s.scramblePct.toFixed(1), 6)}${lpad(s.throwawayPct.toFixed(1), 6)}${lpad(s.avgYac.toFixed(1), 6)}  ${share}${why.length ? `   <-- DEGENERATE: ${why.join('; ')}` : ''}`);
  }
  const total = res.n;
  console.log(`${total} plays in ${sec.toFixed(1)} s = ${(total / sec).toFixed(0)} plays/s`);
  return bad ? 1 : 0;
}

function rushersOfCoverage(play, id) {
  const c = JSON.parse(JSON.stringify(play));
  c.defense.coverageId = id;
  // applyDefense is run inside the batch on its own clone; re-derive here only to count the rush.
  return rushersOf(applied(c));
}

function applied(play) {
  applyDefense(play);
  return play;
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());
if (isMain) process.exitCode = main();
