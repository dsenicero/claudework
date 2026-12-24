// SIMULATION INTEGRITY RULE 5 (SPEC section 16):
//   "Tampa 2 must produce observably different middle-linebacker behavior from conventional Cover 2."
//
// In Cover 2 the MIKE is a hook defender: he drops about 10 yd and plays underneath the two deep safeties. In Tampa 2
// he turns and runs the deep middle (the "pole runner"), closing the hole between the safeties 18-20 yd downfield.
// The test runs the SAME offence with the SAME seed against both calls and compares where the MIKE physically is
// 2.0-2.5 s after the snap (true positions; nothing is read from his assignment or his brain):
//   - he is at least 5 yd deeper in Tampa 2, seed after seed;
//   - in Tampa 2 he is clearly deeper than the two hook defenders next to him, in Cover 2 he is not;
//   - he stays between the hashes (it is the deep MIDDLE he carries);
//   - the rest of the shell is the same two-deep picture in both calls (so the difference is the MIKE, not a
//     different coverage family).
// Two offences are used: four verticals as a "route lab" (nobody is an eligible target, so the quarterback holds the
// ball and the drop can be watched for the full 2.5 s) and the stock demo play, where samples stop at the release.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DT, buildPlay, defaultPlay, slowQb, routeLab, receiverIds, trace, lastHeldTick, seedList, mean, fraction, fmt, ticksOf,
} from './helpers.js';

const SEEDS = seedList(30, 5500);
const WATCH = ['MIKE', 'WILL', 'NB', 'FS', 'SS'];
const T0 = ticksOf(2.0);
const T1 = ticksOf(2.5);

function fourVertsLab(coverageId) {
  const p = buildPlay({ formationId: 'gun_2x2', personnel: '11', conceptId: 'four_verticals', defense: { personnel: 'nickel', coverageId } });
  const runners = receiverIds(p).filter((id) => p.offense.players.find((q) => q.id === id).pos !== 'RB');
  return routeLab(p, runners);
}

/** Mean of series[k] for k in [a, b]. */
function avg(series, a, b) {
  let s = 0;
  for (let k = a; k <= b; k++) s += series[k];
  return s / (b - a + 1);
}

function sampleWindow(t) {
  const end = Math.min(T1, lastHeldTick(t));
  return { from: Math.min(T0, end), to: end };
}

function mikePicture(play, seed) {
  const t = trace(play, seed, WATCH, 2.6);
  const w = sampleWindow(t);
  const depth = (id) => avg(t.tr[id].x, w.from, w.to) - t.losX;
  return {
    to: w.to,
    mikeDepth: depth('MIKE'),
    mikeDy: avg(t.tr.MIKE.y, w.from, w.to) - t.ballY,
    hookDepth: (depth('WILL') + depth('NB')) / 2,
    safetyDepth: (depth('FS') + depth('SS')) / 2,
    safetySplit: Math.abs(avg(t.tr.FS.y, w.from, w.to) - avg(t.tr.SS.y, w.from, w.to)),
  };
}

test('rule 5: against four verticals the Tampa 2 MIKE is 5+ yd deeper than the Cover 2 MIKE at 2.0-2.5 s, every seed', (t) => {
  const c2 = fourVertsLab('cover2');
  const t2 = fourVertsLab('tampa2');
  const rows = [];
  for (const seed of SEEDS) {
    const a = mikePicture(c2, seed);
    const b = mikePicture(t2, seed);
    if (a.to >= T1 && b.to >= T1) rows.push({ seed, c2: a, t2: b });
  }
  assert.ok(rows.length >= SEEDS.length * 0.8, `only ${rows.length}/${SEEDS.length} seeds kept the ball in the quarterback's hand for 2.5 s in the route lab`);
  const diff = rows.map((r) => r.t2.mikeDepth - r.c2.mikeDepth);
  t.diagnostic(`MIKE depth at 2.0-2.5 s: Cover 2 ${fmt(mean(rows.map((r) => r.c2.mikeDepth)))} yd, Tampa 2 ${fmt(mean(rows.map((r) => r.t2.mikeDepth)))} yd (difference ${fmt(mean(diff))}, min ${fmt(Math.min(...diff))}); hooks ${fmt(mean(rows.map((r) => r.t2.hookDepth)))} yd; safeties ${fmt(mean(rows.map((r) => r.t2.safetyDepth)))} yd`);

  assert.ok(mean(diff) >= 5, `the Tampa 2 MIKE is only ${fmt(mean(diff))} yd deeper on average`);
  assert.ok(fraction(diff, (d) => d >= 5) >= 0.9, `the Tampa 2 MIKE was 5+ yd deeper in only ${fmt(100 * fraction(diff, (d) => d >= 5), 0)} % of seeds`);
  assert.equal(fraction(diff, (d) => d >= 3), 1, 'the Tampa 2 MIKE must be clearly deeper in every seed');

  // Tampa 2: he runs the pole - well beyond the hook defenders, into intermediate / deep territory.
  assert.ok(mean(rows.map((r) => r.t2.mikeDepth)) >= 14, `the Tampa 2 MIKE averaged only ${fmt(mean(rows.map((r) => r.t2.mikeDepth)))} yd of depth by 2.0-2.5 s`);
  assert.ok(fraction(rows, (r) => r.t2.mikeDepth - r.t2.hookDepth >= 3.5) >= 0.9, 'the Tampa 2 MIKE must be 3.5+ yd deeper than the hook defenders beside him');
  // Cover 2: he is one of the underneath defenders - no deeper than the hooks beside him (+2 yd of tolerance; they
  // may legitimately sink under a seam), and short of the safeties.
  assert.ok(fraction(rows, (r) => r.c2.mikeDepth <= r.c2.hookDepth + 2) >= 0.9, 'the Cover 2 MIKE must play at hook depth with the other underneath defenders, not behind them');
  assert.ok(fraction(rows, (r) => r.c2.mikeDepth <= r.c2.safetyDepth - 4) >= 0.9, 'the Cover 2 MIKE must stay well underneath the safeties');
  // It is the deep MIDDLE: between the hashes in Tampa 2.
  assert.ok(fraction(rows, (r) => Math.abs(r.t2.mikeDy) <= 6.5) >= 0.9, 'the Tampa 2 MIKE must stay in the middle of the field');
  // Same family otherwise: two safeties, deep and split, in both calls.
  for (const key of ['c2', 't2']) {
    assert.ok(fraction(rows, (r) => r[key].safetyDepth >= 14 && r[key].safetySplit >= 10) >= 0.9, `${key}: the two-deep shell (safeties 14+ yd deep, 10+ yd apart) must be there`);
  }
});

test('rule 5: on the stock demo play (Trips Dagger) the one-tap switch Cover 2 -> Tampa 2 visibly sends the MIKE deep', (t) => {
  const c2 = slowQb(defaultPlay({ defense: { coverageId: 'cover2' } }));
  const t2 = slowQb(defaultPlay({ defense: { coverageId: 'tampa2' } }));
  const rows = [];
  for (const seed of SEEDS.slice(0, 20)) {
    const ta = trace(c2, seed, ['MIKE'], 2.6);
    const tb = trace(t2, seed, ['MIKE'], 2.6);
    const tick = Math.min(T1, lastHeldTick(ta), lastHeldTick(tb));
    if (tick < ticksOf(1.8)) continue; // ball already gone: the drop has not had time to separate
    rows.push({ seed, tick, diff: tb.tr.MIKE.x[tick] - ta.tr.MIKE.x[tick], t2: tb.tr.MIKE.x[tick] - tb.losX, c2: ta.tr.MIKE.x[tick] - ta.losX });
  }
  assert.ok(rows.length >= 12, `only ${rows.length}/20 seeds held the ball 1.8 s or longer against both calls`);
  t.diagnostic(`sampled at ${fmt(mean(rows.map((r) => r.tick)) * DT)} s: MIKE depth Cover 2 ${fmt(mean(rows.map((r) => r.c2)))} yd vs Tampa 2 ${fmt(mean(rows.map((r) => r.t2)))} yd`);
  // By 1.8-2.5 s a linebacker running the pole has gained several yards on one squatting in the hook.
  for (const r of rows) {
    const need = r.tick >= ticksOf(2.2) ? 5 : 3;
    assert.ok(r.diff >= need, `seed ${r.seed}: at ${fmt(r.tick * DT)} s the Tampa 2 MIKE is only ${fmt(r.diff)} yd deeper than the Cover 2 MIKE (need ${need})`);
  }
});
