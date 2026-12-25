// Phase 3 additions to src/analysis/montecarlo.js: slices, spatial rows, batchFromRows, intervals, histogram, pickRow.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  runBatchSync, runBatch, aggregate, batchFromRows, runPlaySpatial, playSeed, wilsonInterval, meanInterval, batchIntervals,
  yardsHistogram, pickRow, PICK_KINDS, EXPLOSIVE_YARDS, SMALL_SAMPLE_N, rowSeparation,
} from '../../src/analysis/montecarlo.js';
import { runPlayLight } from '../../src/sim/engine.js';
import { demoPlay, plain } from './helpers.js';

const PLAY = demoPlay();
const N = 24;
const SEED = 4242;
const FULL = runBatchSync(PLAY, { n: N, seedBase: SEED });
const SPATIAL = runBatchSync(PLAY, { n: N, seedBase: SEED, spatial: true });

test('same play + seedBase + N gives the identical batch: rows, aggregate and intervals', async () => {
  const again = runBatchSync(demoPlay(), { n: N, seedBase: SEED });
  assert.deepEqual(again.plays, FULL.plays);
  assert.deepEqual(again.stats, FULL.stats);
  assert.equal(JSON.stringify(again.stats), JSON.stringify(FULL.stats), 'byte-identical statistics');
  assert.deepEqual(batchIntervals(again.plays), batchIntervals(FULL.plays));
  const chunked = await runBatch(demoPlay(), { n: N, seedBase: SEED, chunk: 5 });
  assert.deepEqual(chunked.stats, FULL.stats, 'the chunked runner agrees');
  // ... and it is the seed base that matters, not the play's own seed
  const other = demoPlay();
  other.seed = 999;
  assert.deepEqual(runBatchSync(other, { n: 6, seedBase: SEED }).plays, FULL.plays.slice(0, 6));
  const moved = runBatchSync(PLAY, { n: N, seedBase: SEED + 1 });
  assert.notDeepEqual(moved.plays.map((r) => r.seed), FULL.plays.map((r) => r.seed));
});

test('spatial rows are the plain rows plus row.sp; the engine result is untouched by the capture', () => {
  assert.deepEqual(plain(SPATIAL.plays), FULL.plays);
  assert.deepEqual(SPATIAL.stats, FULL.stats);
  assert.ok(FULL.plays.every((r) => !('sp' in r)), 'a plain batch carries no spatial samples');
  for (const row of SPATIAL.plays.slice(0, 8)) {
    const light = runPlayLight(PLAY, row.seed);
    const sp = runPlaySpatial(PLAY, row.seed);
    assert.deepEqual(sp.result, light.result);
    assert.deepEqual(sp.spatial, row.sp);
    assert.equal(sp.world.tick, light.world.tick);
  }
});

test('spatial samples are consistent with the result of the same play', () => {
  let throws = 0;
  for (const r of SPATIAL.plays) {
    const sp = r.sp;
    assert.equal(sp.throwX !== null, r.timeToThrow !== null, 'a throw location exists exactly when the ball was thrown');
    assert.equal(sp.pressX !== null, r.timeToPressure !== null, 'a pressure location exists exactly when pressure was logged');
    if (sp.throwX !== null) {
      throws++;
      assert.equal(sp.defs.length, 22, 'eleven defenders, x and y each');
      for (const v of sp.defs) assert.ok(Number.isFinite(v));
      assert.ok(sp.throwX < PLAY.situation.losX + 0.5, 'the passer is behind the line');
      if (r.outcome !== 'throwaway') {
        assert.ok(Number.isFinite(sp.aimX) && Number.isFinite(sp.aimY));
        assert.ok(Number.isFinite(sp.tgtX) && Number.isFinite(sp.tgtY), 'the intended receiver was somewhere');
      } else assert.equal(sp.aimX, null);
    } else assert.equal(sp.defs, null);
    if (r.outcome === 'complete') {
      const miss = Math.hypot(sp.aimX - r.catchX, sp.aimY - r.catchY);
      assert.ok(miss < 12, `a completion is caught near where the ball was going (${miss.toFixed(1)} yd)`);
    }
  }
  assert.ok(throws > N / 2, 'most dropbacks of the demo play end in a throw');
});

test('opts.start: slices of a batch are the same plays, and batchFromRows reassembles them in any order', () => {
  const a = runBatchSync(PLAY, { n: 9, start: 0, seedBase: SEED });
  const b = runBatchSync(PLAY, { n: 8, start: 9, seedBase: SEED });
  const c = runBatchSync(PLAY, { n: 7, start: 17, seedBase: SEED });
  assert.deepEqual(b.plays.map((r) => r.i), [9, 10, 11, 12, 13, 14, 15, 16]);
  assert.equal(b.plays[0].seed, playSeed(SEED, 9));
  assert.deepEqual([...a.plays, ...b.plays, ...c.plays], FULL.plays);
  const shuffled = [...c.plays, ...a.plays.slice().reverse(), ...b.plays];
  const joined = batchFromRows(shuffled, { requested: N, seedBase: SEED });
  assert.deepEqual(joined.plays, FULL.plays);
  assert.equal(JSON.stringify(joined.stats), JSON.stringify(FULL.stats), 'bit-identical to the one-piece batch');
  assert.deepEqual({ n: joined.n, requested: joined.requested, cancelled: joined.cancelled, seedBase: joined.seedBase },
    { n: N, requested: N, cancelled: false, seedBase: SEED });
  assert.equal(joined.byCoverage, undefined);
  assert.equal(shuffled[0].i, 17, 'the input is not reordered');
});

test('batchFromRows with coverages: same seeds for every coverage, canonical order, per-coverage statistics', () => {
  const ids = ['cover3', 'cover1', 'cover3', 'tampa2'];
  const ref = runBatchSync(PLAY, { n: 6, seedBase: SEED, coverageIds: ids });
  const lo = runBatchSync(PLAY, { n: 3, start: 0, seedBase: SEED, coverageIds: ids });
  const hi = runBatchSync(PLAY, { n: 3, start: 3, seedBase: SEED, coverageIds: ids });
  const joined = batchFromRows([...hi.plays, ...lo.plays], { requested: 18, seedBase: SEED, coverageIds: ids });
  assert.deepEqual(joined.plays, ref.plays);
  assert.deepEqual(joined.stats, ref.stats);
  assert.deepEqual(Object.keys(joined.byCoverage), ['cover3', 'cover1', 'tampa2']);
  for (const id of Object.keys(ref.byCoverage)) {
    assert.deepEqual(joined.byCoverage[id].stats, ref.byCoverage[id].stats);
    assert.deepEqual(joined.byCoverage[id].plays.map((r) => r.seed), ref.plays.slice(0, 6).map((r) => r.seed), 'identical seeds per coverage');
  }
  const partial = batchFromRows(lo.plays, { requested: 18, seedBase: SEED, coverageIds: ids, cancelled: true });
  assert.equal(partial.cancelled, true);
  assert.equal(partial.n, 9);
  assert.equal(partial.byCoverage.tampa2.n, 3);
  assert.deepEqual(partial.stats, aggregate(partial.plays), 'statistics of exactly the rows that exist');
});

test('wilsonInterval: known values, bounds, and behaviour at the edges', () => {
  const half = wilsonInterval(50, 100);
  assert.ok(Math.abs(half.pct - 50) < 1e-12);
  assert.ok(Math.abs(half.lo - 40.383) < 0.01 && Math.abs(half.hi - 59.617) < 0.01, JSON.stringify(half));
  const none = wilsonInterval(0, 10);
  assert.equal(none.lo, 0);
  assert.ok(Math.abs(none.hi - 27.75) < 0.05, `0 of 10 still allows up to about 28 % (${none.hi})`);
  const all = wilsonInterval(10, 10);
  assert.equal(all.hi, 100);
  assert.ok(Math.abs(all.lo - 72.25) < 0.05);
  assert.deepEqual(wilsonInterval(0, 0), { pct: 0, lo: 0, hi: 100, n: 0 });
  // more plays -> a narrower interval around the same proportion
  const w = (n) => { const i = wilsonInterval(0.3 * n, n); return i.hi - i.lo; };
  assert.ok(w(10) > w(100) && w(100) > w(1000) && w(1000) > w(10000));
  for (const [c, n] of [[1, 3], [7, 9], [333, 1000]]) {
    const i = wilsonInterval(c, n);
    assert.ok(i.lo >= 0 && i.lo <= i.pct && i.pct <= i.hi && i.hi <= 100);
  }
});

test('meanInterval: mean, sample standard deviation and standard error', () => {
  const m = meanInterval([2, 4, 4, 4, 5, 5, 7, 9]);
  assert.equal(m.mean, 5);
  assert.ok(Math.abs(m.sd - Math.sqrt(32 / 7)) < 1e-12);
  assert.ok(Math.abs(m.se - m.sd / Math.sqrt(8)) < 1e-12);
  assert.ok(Math.abs((m.hi - m.lo) / 2 - 1.959964 * m.se) < 1e-9);
  assert.deepEqual(meanInterval([]), { mean: 0, sd: 0, se: 0, lo: 0, hi: 0, n: 0 });
  assert.deepEqual(meanInterval([3]), { mean: 3, sd: 0, se: 0, lo: 3, hi: 3, n: 1 });
});

test('batchIntervals: point estimates equal aggregate() and every interval contains its estimate', () => {
  const st = FULL.stats;
  const ci = batchIntervals(FULL.plays);
  const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-9, `${what}: ${a} vs ${b}`);
  near(ci.completionPct.pct, st.completionPct, 'completion %');
  near(ci.intPct.pct, st.intPct, 'INT %');
  near(ci.sackPct.pct, st.sackPct, 'sack %');
  near(ci.pressurePct.pct, st.pressurePct, 'pressure %');
  near(ci.explosivePct.pct, st.explosivePct, 'explosive %');
  near(ci.firstDownPct.pct, st.firstDownPct, 'first down %');
  near(ci.yardsPerPlay.mean, st.yardsPerPlay, 'yards / play');
  near(ci.yardsPerAttempt.mean, st.yardsPerAttempt, 'yards / attempt');
  near(ci.timeToThrow.mean, st.avgTimeToThrow, 'time to throw');
  near(ci.airYards.mean, st.avgAirYards, 'air yards');
  near(ci.yac.mean, st.avgYac, 'YAC');
  assert.equal(ci.attempts, st.attempts);
  assert.equal(ci.completionPct.n, st.attempts, 'completion % is per attempt');
  assert.equal(ci.sackPct.n, st.n, 'sack % is per dropback');
  for (const k of ['completionPct', 'intPct', 'sackPct', 'pressurePct', 'explosivePct']) assert.ok(ci[k].lo <= ci[k].pct && ci[k].pct <= ci[k].hi, k);
  for (const k of ['yardsPerPlay', 'yardsPerAttempt', 'timeToThrow']) assert.ok(ci[k].lo <= ci[k].mean && ci[k].mean <= ci[k].hi, k);
  assert.deepEqual(Object.keys(ci.targets), Object.keys(st.targets));
  let shares = 0;
  for (const id of Object.keys(ci.targets)) {
    const t = ci.targets[id];
    assert.equal(t.targets, st.targets[id].targets);
    assert.equal(t.completions, st.targets[id].completions);
    near(t.share.pct, st.targetShare[id], `target share of ${id}`);
    near(t.completion.pct, (100 * t.completions) / t.targets, `completion % of ${id}`);
    near(t.yardsPerTarget, st.targets[id].yards / t.targets, `yards per target of ${id}`);
    shares += t.share.pct;
  }
  near(shares, 100, 'target shares add up');
  assert.equal(batchIntervals([]).n, 0);
  assert.ok(SMALL_SAMPLE_N >= 30);
});

test('yardsHistogram: every play lands in exactly one gap-free bin', () => {
  const h = yardsHistogram(FULL.plays, 5);
  assert.equal(h.n, N);
  assert.equal(h.bins.reduce((s, b) => s + b.count, 0), N);
  for (let k = 0; k < h.bins.length; k++) {
    assert.equal(h.bins[k].hi - h.bins[k].lo, 5);
    if (k > 0) assert.equal(h.bins[k].lo, h.bins[k - 1].hi);
    assert.equal(h.bins[k].count, FULL.plays.filter((r) => r.yards >= h.bins[k].lo && r.yards < h.bins[k].hi).length);
  }
  const edge = yardsHistogram([{ yards: -0.01 }, { yards: 0 }, { yards: 4.99 }, { yards: 5 }, { yards: 20 }], 5);
  assert.deepEqual(edge.bins.map((b) => [b.lo, b.count]), [[-5, 1], [0, 2], [5, 1], [10, 0], [15, 0], [20, 1]]);
  assert.deepEqual(yardsHistogram([], 5), { binWidth: 5, bins: [], n: 0 });
});

test('pickRow: median, best, worst and "show me one of those"', () => {
  const rows = [
    { i: 0, outcome: 'complete', yards: 8, pressured: false },
    { i: 1, outcome: 'incomplete', yards: 0, pressured: true },
    { i: 2, outcome: 'interception', yards: 0, pressured: true },
    { i: 3, outcome: 'complete', yards: 31, pressured: false },
    { i: 4, outcome: 'sack', yards: -7, pressured: true },
    { i: 5, outcome: 'complete', yards: 12, pressured: false },
    { i: 6, outcome: 'incomplete', yards: 0, pressured: false },
  ];
  assert.equal(pickRow(rows, 'median').i, 1, 'median yards of [-7,0,0,0,8,12,31] is 0; of the three 0-yard plays the incompletions are the commoner outcome, lowest index first');
  assert.equal(pickRow(rows, 'best').i, 3);
  assert.equal(pickRow(rows, 'worst').i, 2, 'an interception is worse than a sack');
  assert.equal(pickRow(rows, 'complete').i, 5, 'the completion with median yards');
  assert.equal(pickRow(rows, 'explosive').i, 3);
  assert.equal(pickRow(rows, 'interception').i, 2);
  assert.equal(pickRow(rows, 'sack').i, 4);
  assert.equal(pickRow(rows, 'pressure').i, 1);
  assert.equal(pickRow(rows, 'scramble'), null, 'no such play in the batch');
  assert.equal(pickRow([], 'median'), null);
  assert.equal(pickRow(rows).i, 1, 'median by default');
  assert.equal(pickRow([{ i: 0, outcome: 'interception', yards: 0 }, { i: 1, outcome: 'incomplete', yards: 0 }, { i: 2, outcome: 'incomplete', yards: 0 }], 'median').i, 1,
    'a typical play is not the odd one out');
  assert.equal(rows[0].i, 0, 'input untouched');
  // on a real batch: every kind returns a row of that kind, or null when the batch has none
  for (const kind of PICK_KINDS) {
    const r = pickRow(FULL.plays, kind);
    const exists = FULL.plays.some((x) => (kind === 'median' || kind === 'best' || kind === 'worst') ? true
      : kind === 'explosive' ? (x.outcome === 'complete' || x.outcome === 'scramble') && x.yards >= EXPLOSIVE_YARDS
        : kind === 'pressure' ? x.pressured : x.outcome === kind);
    assert.equal(r !== null, exists, kind);
    if (r) assert.ok(FULL.plays.includes(r));
  }
  const med = pickRow(FULL.plays, 'median');
  const sorted = FULL.plays.map((r) => r.yards).sort((a, b) => a - b);
  assert.equal(med.yards, sorted[(N - 1) >> 1]);
});

test('rowSeparation / batchIntervals.separation: nearest defender to the intended receiver at the release', () => {
  assert.equal(rowSeparation({ sp: { tgtX: 50, tgtY: 20, defs: [53, 24, 60, 20, 50, 30] } }), 5);
  assert.equal(rowSeparation({ sp: { tgtX: null, tgtY: null, defs: [53, 24] } }), null, 'no intended receiver (throwaway)');
  assert.equal(rowSeparation({ sp: { tgtX: 50, tgtY: 20, defs: null } }), null);
  assert.equal(rowSeparation({}), null, 'a row without spatial samples');
  const ci = batchIntervals(SPATIAL.plays);
  const seps = SPATIAL.plays.map(rowSeparation).filter((v) => v !== null);
  assert.equal(ci.separation.n, seps.length);
  assert.equal(seps.length, SPATIAL.plays.filter((r) => r.sp.tgtX !== null).length);
  assert.ok(Math.abs(ci.separation.mean - seps.reduce((a, b) => a + b, 0) / seps.length) < 1e-9);
  assert.ok(ci.separation.mean > 0.3 && ci.separation.mean < 15, `a plausible separation (${ci.separation.mean.toFixed(2)} yd)`);
  assert.equal(batchIntervals(FULL.plays).separation.n, 0, 'unknown without spatial samples, never guessed');
});
