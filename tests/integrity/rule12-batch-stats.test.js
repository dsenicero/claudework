// SIMULATION INTEGRITY RULE 12 (SPEC section 16):
//   "Batch simulation statistics must be calculated from completed simulations."
//
// The Monte Carlo runner (src/analysis/montecarlo.js) must not estimate, extrapolate or fake: every number it shows
// has to come from plays that were actually simulated to the whistle. Proofs, all black-box:
//   (1) a batch of n returns n rows, and every row is a real finished play: re-simulating the row's seed with the
//       engine reproduces the row exactly (outcome, yards, target, timing ...);
//   (2) every reported statistic is recomputed here, independently, from the returned rows, and must match exactly;
//   (3) the same seedBase reproduces the identical batch; a different seedBase gives different plays;
//   (4) cancelling the asynchronous runner mid-way returns exactly the rows that completed, statistics computed
//       from those rows only (not scaled up to the requested n), and they are a prefix of the full batch;
//   (5) the asynchronous runner really yields to the event loop between chunks (the UI never freezes) and reports
//       progress, yet produces the same rows as the synchronous runner;
//   (6) the Coverage Comparison Matrix (coverageIds) is one honest batch per coverage on identical seeds.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  runBatch, runBatchSync, aggregate, resultRow, playSeed, EXPLOSIVE_YARDS,
} from '../../src/analysis/montecarlo.js';
import { defaultPlay, runPlayLight, withCoverage, deepFreeze } from './helpers.js';

const PLAY = defaultPlay();
const N = 60;
const SEED_BASE = 2024;

// ---- an independent re-implementation of the statistics, written from the definitions in the module's docs ----
function independentStats(rows) {
  const n = rows.length;
  const count = (pred) => rows.filter(pred).length;
  const total = (list, f) => { let s = 0; for (const r of list) s += f(r); return s; };
  const pct = (c, d) => (d > 0 ? (100 * c) / d : 0);
  const avg = (s, d) => (d > 0 ? s / d : 0);
  const completions = rows.filter((r) => r.outcome === 'complete');
  const attempts = count((r) => ['complete', 'incomplete', 'interception', 'throwaway'].includes(r.outcome));
  const sortedYards = rows.map((r) => r.yards).sort((a, b) => a - b);
  const median = n === 0 ? 0 : n % 2 ? sortedYards[(n - 1) / 2] : (sortedYards[n / 2 - 1] + sortedYards[n / 2]) / 2;
  const thrown = rows.filter((r) => r.timeToThrow !== null);
  const pressured = rows.filter((r) => r.timeToPressure !== null);
  const targeted = rows.filter((r) => typeof r.targetId === 'string');
  const targetShare = {};
  for (const id of [...new Set(targeted.map((r) => r.targetId))].sort()) {
    targetShare[id] = pct(targeted.filter((r) => r.targetId === id).length, targeted.length);
  }
  return {
    n,
    attempts,
    completions: completions.length,
    completionPct: pct(completions.length, attempts),
    yardsPerPlay: avg(total(rows, (r) => r.yards), n),
    medianYards: median,
    yardsPerAttempt: avg(total(completions, (r) => r.yards), attempts),
    yardsPerCompletion: avg(total(completions, (r) => r.yards), completions.length),
    intPct: pct(count((r) => r.outcome === 'interception'), n),
    sackPct: pct(count((r) => r.outcome === 'sack'), n),
    scramblePct: pct(count((r) => r.outcome === 'scramble'), n),
    throwawayPct: pct(count((r) => r.outcome === 'throwaway'), n),
    explosivePct: pct(count((r) => (r.outcome === 'complete' || r.outcome === 'scramble') && r.yards >= EXPLOSIVE_YARDS), n),
    firstDownPct: pct(count((r) => r.firstDown), n),
    touchdownPct: pct(count((r) => r.touchdown), n),
    turnoverPct: pct(count((r) => r.turnover), n),
    pressurePct: pct(count((r) => r.pressured), n),
    avgTimeToThrow: avg(total(thrown, (r) => r.timeToThrow), thrown.length),
    avgTimeToPressure: avg(total(pressured, (r) => r.timeToPressure), pressured.length),
    avgAirYards: avg(total(completions, (r) => r.airYards), completions.length),
    avgYac: avg(total(completions, (r) => r.yac), completions.length),
    targetShare,
  };
}

function assertStatsMatchRows(stats, rows, label) {
  const want = independentStats(rows);
  for (const key of Object.keys(want)) {
    assert.deepStrictEqual(stats[key], want[key], `${label}: stats.${key} is ${JSON.stringify(stats[key])} but the rows give ${JSON.stringify(want[key])}`);
  }
  // outcome counts add up to the number of rows, and each count matches the rows
  let sum = 0;
  for (const [outcome, c] of Object.entries(stats.outcomes)) {
    assert.equal(c, rows.filter((r) => r.outcome === outcome).length, `${label}: outcomes.${outcome}`);
    sum += c;
  }
  assert.equal(sum, rows.length, `${label}: outcome counts must add up to the number of completed plays`);
  // every number is finite (no NaN from an empty denominator)
  for (const [k, v] of Object.entries(stats)) if (typeof v === 'number') assert.ok(Number.isFinite(v), `${label}: stats.${k} is not finite`);
}

const FULL = runBatchSync(PLAY, { n: N, seedBase: SEED_BASE });

test('rule 12: a batch of 60 returns 60 rows and every row is a real, completed simulation', () => {
  assert.equal(FULL.n, N);
  assert.equal(FULL.plays.length, N);
  assert.equal(FULL.requested, N);
  assert.equal(FULL.cancelled, false);
  const seeds = new Set();
  for (let i = 0; i < N; i++) {
    const row = FULL.plays[i];
    assert.equal(row.i, i);
    assert.equal(row.seed, playSeed(SEED_BASE, i), 'documented seed derivation');
    seeds.add(row.seed);
    assert.equal(typeof row.outcome, 'string');
    assert.ok(row.outcome.length > 0, 'outcome must be non-null');
    assert.ok(row.ticks > 0, `row ${i}: a completed play has run for some ticks`);
    assert.ok(row.duration > 0);
    assert.ok(Number.isFinite(row.yards));
  }
  assert.equal(seeds.size, N, 'every play of the batch has its own seed');
  // The rows are what the engine really produces for those seeds: re-simulate a third of them (and the first and
  // last) and compare every field.
  for (let i = 0; i < N; i += 1) {
    if (i % 3 !== 0 && i !== N - 1) continue;
    const row = FULL.plays[i];
    const again = runPlayLight(PLAY, row.seed);
    assert.equal(again.world.phase, 'dead', 'the engine ran the play to the whistle');
    assert.deepStrictEqual(row, resultRow(again.result, i, row.seed, null), `row ${i} does not match a fresh simulation of seed ${row.seed}`);
    assert.equal(row.outcome, again.result.outcome);
    assert.equal(row.yards, again.result.yards);
    assert.equal(row.ticks, again.result.ticks);
  }
  // A batch is not 60 copies of one play.
  assert.ok(new Set(FULL.plays.map((r) => `${r.outcome}:${r.yards}:${r.ticks}`)).size >= 10, 'the plays of a batch must differ from one another');
});

test('rule 12: every reported statistic equals an independent recomputation from the rows', (t) => {
  assertStatsMatchRows(FULL.stats, FULL.plays, 'full batch');
  // aggregate() is the pure function behind it: same rows -> same stats, input untouched (rows frozen here).
  const frozen = deepFreeze(JSON.parse(JSON.stringify(FULL.plays)));
  assert.deepStrictEqual(aggregate(frozen), FULL.stats);
  // ... and it follows the rows, not the play: statistics of a subset are the subset's.
  const evens = FULL.plays.filter((r) => r.i % 2 === 0);
  assertStatsMatchRows(aggregate(evens), evens, 'even rows');
  const firstTen = FULL.plays.slice(0, 10);
  assertStatsMatchRows(aggregate(firstTen), firstTen, 'first ten rows');
  // degenerate inputs give zeros, never NaN
  assertStatsMatchRows(aggregate([]), [], 'empty batch');
  assert.equal(aggregate([]).n, 0);
  const s = FULL.stats;
  t.diagnostic(`n ${s.n}: comp ${s.completionPct.toFixed(1)} %, ${s.yardsPerPlay.toFixed(2)} yd/play (median ${s.medianYards}), INT ${s.intPct.toFixed(1)} %, sack ${s.sackPct.toFixed(1)} %, explosive ${s.explosivePct.toFixed(1)} %, time to throw ${s.avgTimeToThrow.toFixed(2)} s, targets ${JSON.stringify(s.targetShare)}`);
});

test('rule 12: statistics respond to the rows - hand-made rows give hand-computable numbers', () => {
  const mk = (i, outcome, yards, extra = {}) => ({
    i, seed: i, coverageId: null, outcome, yards, airYards: 0, yac: 0, targetId: null, receiverId: null, interceptedById: null,
    timeToThrow: null, timeToPressure: null, pressured: false, sacked: outcome === 'sack', qbHit: false, scrambled: false,
    touchdown: false, firstDown: false, turnover: outcome === 'interception', endX: 0, endY: 0, catchX: null, catchY: null, ticks: 100, duration: 1.65, ...extra,
  });
  const rows = [
    mk(0, 'complete', 25, { targetId: 'Z', receiverId: 'Z', airYards: 15, yac: 10, timeToThrow: 2.0, firstDown: true }),
    mk(1, 'complete', 5, { targetId: 'Z', receiverId: 'Z', airYards: 4, yac: 1, timeToThrow: 3.0 }),
    mk(2, 'incomplete', 0, { targetId: 'X', timeToThrow: 2.5 }),
    mk(3, 'interception', 0, { targetId: 'H', timeToThrow: 2.5 }),
    mk(4, 'sack', -7, { timeToPressure: 1.5, pressured: true }),
    mk(5, 'scramble', 21, { firstDown: true, scrambled: true }),
    mk(6, 'throwaway', 0, { timeToThrow: 4.0 }),
    mk(7, 'complete', 60, { targetId: 'Y', receiverId: 'Y', airYards: 40, yac: 20, timeToThrow: 3.0, touchdown: true, firstDown: true }),
  ];
  const s = aggregate(rows);
  assert.equal(s.n, 8);
  assert.equal(s.attempts, 6);
  assert.equal(s.completions, 3);
  assert.equal(s.completionPct, 50);
  assert.equal(s.yardsPerPlay, (25 + 5 - 7 + 21 + 60) / 8);
  assert.equal(s.medianYards, 2.5);
  assert.equal(s.intPct, 12.5);
  assert.equal(s.sackPct, 12.5);
  assert.equal(s.explosivePct, 37.5); // 25, 21 (scramble) and 60
  assert.equal(s.firstDownPct, 37.5);
  assert.equal(s.touchdownPct, 12.5);
  assert.equal(s.avgTimeToThrow, (2 + 3 + 2.5 + 2.5 + 4 + 3) / 6);
  assert.equal(s.avgTimeToPressure, 1.5);
  assert.equal(s.avgAirYards, (15 + 4 + 40) / 3);
  assert.equal(s.avgYac, (10 + 1 + 20) / 3);
  assert.deepStrictEqual(s.targetShare, { H: 20, X: 20, Y: 20, Z: 40 });
  // one more completed play changes the numbers accordingly
  const s2 = aggregate([...rows, mk(8, 'complete', 10, { targetId: 'X', receiverId: 'X', timeToThrow: 2.0 })]);
  assert.equal(s2.n, 9);
  assert.equal(s2.completionPct, (100 * 4) / 7);
});

test('rule 12: same seedBase -> identical batch; different seedBase -> different plays', () => {
  const again = runBatchSync(PLAY, { n: N, seedBase: SEED_BASE });
  assert.deepStrictEqual(again.plays, FULL.plays);
  assert.deepStrictEqual(again.stats, FULL.stats);
  assert.equal(JSON.stringify(again), JSON.stringify(FULL));
  const other = runBatchSync(PLAY, { n: N, seedBase: SEED_BASE + 1 });
  assert.equal(other.n, N);
  assert.notDeepStrictEqual(other.plays.map((r) => r.seed), FULL.plays.map((r) => r.seed));
  assert.notEqual(JSON.stringify(other.plays), JSON.stringify(FULL.plays));
  assertStatsMatchRows(other.stats, other.plays, 'other seedBase');
  // a smaller batch is a prefix of a larger one (statistics of 20 plays come from 20 plays)
  const small = runBatchSync(PLAY, { n: 20, seedBase: SEED_BASE });
  assert.deepStrictEqual(small.plays, FULL.plays.slice(0, 20));
  assertStatsMatchRows(small.stats, small.plays, 'n = 20');
  // the runner must not mutate the play it is given
  const frozen = deepFreeze(defaultPlay());
  assert.equal(runBatchSync(frozen, { n: 3, seedBase: 1 }).n, 3);
});

test('rule 12: the async runner yields to the event loop, reports progress and matches the sync runner', async () => {
  const progress = [];
  let macrotasks = 0;
  let pendingTimers = 0;
  const result = await runBatch(PLAY, {
    n: N,
    seedBase: SEED_BASE,
    chunk: 10,
    onProgress(done, total) {
      progress.push([done, total]);
      // A 0 ms timer set now can only fire if the runner gives the event loop a turn before its next chunk.
      pendingTimers++;
      setTimeout(() => { macrotasks++; }, 0);
    },
  });
  assert.equal(result.n, N);
  assert.deepStrictEqual(result.plays, FULL.plays, 'chunking must not change which plays are run or their order');
  assert.deepStrictEqual(result.stats, FULL.stats);
  assert.equal(result.cancelled, false);
  // progress: several calls, monotonic, ending at n / n
  assert.equal(progress.length, 6, `expected one progress call per chunk of 10, got ${progress.length}`);
  for (let i = 0; i < progress.length; i++) {
    assert.equal(progress[i][1], N);
    assert.equal(progress[i][0], (i + 1) * 10);
  }
  // yielding: the timers armed in the first five progress calls had fired before the runner finished
  assert.ok(macrotasks >= pendingTimers - 1, `only ${macrotasks} of ${pendingTimers} timers fired while the batch ran: the runner does not yield between chunks`);
});

test('rule 12: the async runner does not start (or finish) synchronously', async () => {
  let sawProgress = false;
  const promise = runBatch(PLAY, { n: 12, seedBase: 5, chunk: 4, onProgress() { sawProgress = true; } });
  assert.equal(typeof promise.then, 'function');
  assert.equal(sawProgress, false, 'no play may run inside the call itself (the UI thread must get control back first)');
  const result = await promise;
  assert.equal(result.n, 12);
  assert.ok(sawProgress);
});

test('rule 12: cancel mid-way -> exactly the completed rows, statistics from those rows only', async () => {
  // cancel after 25 plays, in the middle of a chunk of 10
  let asked = 0;
  const progress = [];
  const result = await runBatch(PLAY, {
    n: N,
    seedBase: SEED_BASE,
    chunk: 10,
    shouldCancel() {
      asked++;
      return asked > 25; // asked before every play: plays 0..24 run, the 26th question cancels
    },
    onProgress(done, total) { progress.push([done, total]); },
  });
  assert.equal(result.cancelled, true);
  assert.equal(result.requested, N);
  assert.equal(result.n, 25, 'exactly the plays that completed before the cancel');
  assert.equal(result.plays.length, 25);
  assert.deepStrictEqual(result.plays, FULL.plays.slice(0, 25), 'the completed rows are the first 25 plays of the full batch');
  assertStatsMatchRows(result.stats, result.plays, 'cancelled batch');
  assert.equal(result.stats.n, 25, 'statistics are not scaled up to the requested 60');
  assert.deepStrictEqual(result.stats, aggregate(FULL.plays.slice(0, 25)));
  assert.deepStrictEqual(progress[progress.length - 1], [25, N], 'progress reports what really finished');

  // cancel before anything ran: an empty, well-formed result
  const none = await runBatch(PLAY, { n: N, seedBase: SEED_BASE, shouldCancel: () => true });
  assert.equal(none.n, 0);
  assert.equal(none.cancelled, true);
  assert.deepStrictEqual(none.plays, []);
  assertStatsMatchRows(none.stats, [], 'cancelled before the first play');

  // cancel from a UI event (a timer firing between chunks), as the Cancel button would do it
  let cancelled = false;
  let done = 0;
  const ui = await runBatch(PLAY, {
    n: 400,
    seedBase: SEED_BASE,
    chunk: 5,
    shouldCancel: () => cancelled,
    onProgress(d) {
      done = d;
      if (d === 15) setTimeout(() => { cancelled = true; }, 0);
    },
  });
  assert.equal(ui.cancelled, true);
  assert.ok(ui.n >= 15 && ui.n < 400, `the button cancel stopped the batch after ${ui.n} plays`);
  assert.equal(ui.n, done);
  assert.equal(ui.n % 5, 0, 'a cancel delivered between chunks stops on a chunk boundary');
  assert.deepStrictEqual(ui.plays.slice(0, N), FULL.plays.slice(0, Math.min(ui.n, N)), 'the rows are the first plays of the same seeded batch');
  assertStatsMatchRows(ui.stats, ui.plays, 'button-cancelled batch');

  // the sync runner honours shouldCancel the same way
  let k = 0;
  const sync = runBatchSync(PLAY, { n: N, seedBase: SEED_BASE, shouldCancel: () => ++k > 7 });
  assert.equal(sync.n, 7);
  assert.deepStrictEqual(sync.plays, FULL.plays.slice(0, 7));
  assertStatsMatchRows(sync.stats, sync.plays, 'sync cancel');
});

test('rule 12: the coverage matrix is one honest batch per coverage, on identical seeds', () => {
  const ids = ['cover3', 'tampa2', 'cover1'];
  const n = 15;
  const matrix = runBatchSync(PLAY, { n, seedBase: SEED_BASE, coverageIds: ids });
  assert.equal(matrix.n, n * ids.length);
  assert.equal(matrix.plays.length, n * ids.length);
  assertStatsMatchRows(matrix.stats, matrix.plays, 'matrix total');
  assert.deepStrictEqual(Object.keys(matrix.byCoverage), ids);
  for (const id of ids) {
    const cell = matrix.byCoverage[id];
    assert.equal(cell.n, n);
    assert.ok(cell.plays.every((r) => r.coverageId === id));
    assert.deepStrictEqual(cell.plays.map((r) => r.seed), FULL.plays.slice(0, n).map((r) => r.seed), 'every coverage faces the same seeds');
    assertStatsMatchRows(cell.stats, cell.plays, `matrix cell ${id}`);
    // each cell equals a stand-alone batch of the play with that coverage dialled up
    const alone = runBatchSync(withCoverage(PLAY, id), { n, seedBase: SEED_BASE });
    assert.deepStrictEqual(cell.plays.map((r) => ({ ...r, coverageId: null })), alone.plays, `matrix cell ${id} differs from a stand-alone batch against ${id}`);
    assert.deepStrictEqual(cell.stats, alone.stats);
  }
  // the cover 3 cell is the plain batch (the demo play is cover 3)
  assert.deepStrictEqual(matrix.byCoverage.cover3.stats, aggregate(FULL.plays.slice(0, n)));
  // and the caller's play was not switched to another coverage
  assert.equal(PLAY.defense.coverageId, 'cover3');
});
