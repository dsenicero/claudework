// src/ui/features/montecarlo/model.js: lab state, staleness, live statistics and the pure helpers behind the panel.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createLabModel, playSignature, describeProgress, describeDuration, matrixRows, sortMatrixRows, bestWorst, cellTone, hottestCells,
  describeSpot, MATRIX_COLUMNS, BATCH_SIZES, MATRIX_SIZES, OUTCOME_LABELS, PICK_LABELS,
} from '../../src/ui/features/montecarlo/model.js';
import { startLabBatch } from '../../src/ui/features/montecarlo/runner.js';
import { runBatchSync, aggregate, batchIntervals, OUTCOME_KEYS, PICK_KINDS, yardsHistogram } from '../../src/analysis/montecarlo.js';
import { buildHeatLayer } from '../../src/analysis/heatmap.js';
import { createStore } from '../../src/ui/store.js';
import { COVERAGE_IDS } from '../../src/defense/coverages.js';
import { demoPlay, fakeLabWorker } from './helpers.js';

test('sizes and labels: the four batch sizes of the brief; every outcome and replay choice has plain-English text', () => {
  assert.deepEqual(BATCH_SIZES, [10, 100, 1000, 10000]);
  assert.deepEqual(MATRIX_SIZES, [10, 100, 1000]);
  for (const k of OUTCOME_KEYS) assert.ok(OUTCOME_LABELS[k], k);
  for (const k of PICK_KINDS) assert.ok(PICK_LABELS[k], k);
  const stats = aggregate([]);
  for (const c of MATRIX_COLUMNS) {
    assert.ok(c.key in stats, `${c.key} is a real aggregate() statistic`);
    assert.ok(PICK_KINDS.includes(c.pick));
    assert.ok(c.better === 'high' || c.better === 'low');
    assert.ok(c.key in batchIntervals([]), `${c.key} has an interval`);
  }
});

test('playSignature: changes with anything the engine reads, not with labels or the play seed', () => {
  const store = createStore();
  const { actions } = store;
  const base = store.getState().play;
  const sig = playSignature(base);
  assert.equal(playSignature(JSON.parse(JSON.stringify(base))), sig, 'a copy has the same signature');
  store.dispatch(actions.setSeed(999));
  assert.equal(playSignature(store.getState().play), sig, 'the play seed is not part of a batch (it has its own seed base)');
  store.dispatch(actions.updatePlay((d) => { d.name = 'Renamed'; d.tags = ['x']; }));
  assert.equal(playSignature(store.getState().play), sig, 'name and tags are labels');
  store.dispatch(actions.setDefense({ cushion: 3 }));
  assert.notEqual(playSignature(store.getState().play), sig, 'cushion changes the play');
  store.dispatch(actions.undo());
  assert.equal(playSignature(store.getState().play), sig, 'undo restores it');
  store.dispatch(actions.updatePlay((d) => { d.offense.players.find((p) => p.id === 'X').attrs.spd = 40; }));
  assert.notEqual(playSignature(store.getState().play), sig, 'an attribute changes the play');
  store.dispatch(actions.undo());

  // coverage: part of a single batch, NOT part of a coverage comparison (which replaces it anyway)
  const msig = playSignature(base, 'matrix');
  store.dispatch(actions.setCoverage('cover1'));
  assert.notEqual(playSignature(store.getState().play), sig);
  assert.equal(playSignature(store.getState().play, 'matrix'), msig);
  store.dispatch(actions.setDefense({ cushion: 3 }));
  assert.notEqual(playSignature(store.getState().play, 'matrix'), msig, 'other defensive settings still count for the comparison');
  store.dispatch(actions.undo());
  store.dispatch(actions.updatePlay((d) => { d.defense.players[0].attrs.spd = 99; }));
  assert.notEqual(playSignature(store.getState().play, 'matrix'), msig, 'so do defender attributes');
  assert.equal(playSignature(null), '');
});

test('describeProgress: plays per second, time left, where it runs, and honest text after a cancel', () => {
  const p = describeProgress({ status: 'running', done: 250, total: 1000, elapsedMs: 5000, mode: 'worker', workers: 3 });
  assert.equal(p.fraction, 0.25);
  assert.equal(p.rate, 50);
  assert.equal(p.etaSec, 15);
  assert.equal(p.text, '250 of 1,000 plays simulated · 50 plays/s · about 15 s left · on 3 background workers');
  assert.match(describeProgress({ status: 'running', done: 4, total: 10000, elapsedMs: 1000, mode: 'main', workers: 0 }).text, /4\.0 plays\/s · about 42 min left · on the main thread/);
  assert.equal(describeProgress({ status: 'running', done: 0, total: 100, elapsedMs: 0 }).text, '0 of 100 plays simulated');
  assert.match(describeProgress({ status: 'cancelled', done: 312, total: 1000, elapsedMs: 6000 }).text, /Cancelled after 312 of 1,000 plays\. The numbers below count only the 312 that finished\./);
  assert.match(describeProgress({ status: 'done', done: 100, total: 100, elapsedMs: 2000, mode: 'worker', workers: 1 }).text, /^100 plays simulated in 2\.0 s \(50 plays\/s, on 1 background worker\)\.$/);
  assert.equal(describeProgress({ status: 'error', error: 'Bad play' }).text, 'Bad play');
  assert.equal(describeProgress({ status: 'idle' }).text, '');
  assert.equal(describeDuration(0.4), 'about 1 s');
  assert.equal(describeDuration(59), 'about 59 s');
  assert.equal(describeDuration(600), 'about 10 min');
});

const row = (id, label, ypp, lo, hi, extra) => ({
  id, label, n: 100, plays: [],
  stats: { yardsPerPlay: ypp, completionPct: 60, intPct: 2, sackPct: 5, explosivePct: 10, firstDownPct: 30, ...(extra || {}) },
  ci: { yardsPerPlay: { lo, hi } },
});

test('matrix helpers: rows from byCoverage, sorting, best / worst call, cell colour position', () => {
  const play = demoPlay();
  const ids = ['cover3', 'cover1', 'tampa2'];
  const batch = runBatchSync(play, { n: 8, seedBase: 5, coverageIds: ids });
  const rows = matrixRows(batch.byCoverage, ids, { cover3: 'Cover 3', cover1: 'Cover 1' });
  assert.deepEqual(rows.map((r) => r.label), ['Cover 3', 'Cover 1', 'tampa2']);
  for (const r of rows) {
    assert.equal(r.n, 8);
    assert.deepEqual(r.stats, aggregate(batch.byCoverage[r.id].plays), 'each row is counted from its own plays');
    assert.deepEqual(r.ci, batchIntervals(r.plays));
  }
  assert.deepEqual(matrixRows({ cover3: batch.byCoverage.cover3, cover1: { n: 0, plays: [], stats: aggregate([]) } }, ids, {}).map((r) => r.id), ['cover3'],
    'a coverage with no finished play (cancelled early) is not shown');

  const fake = [row('a', 'Bravo', 7, 6, 8), row('b', 'Alpha', 4, 3.5, 4.5, { intPct: 6 }), row('c', 'Charlie', 9, 8.2, 9.8), row('d', 'Delta', 7, 6, 8)];
  assert.deepEqual(sortMatrixRows(fake, 'yardsPerPlay', 'asc').map((r) => r.id), ['b', 'a', 'd', 'c'], 'ties keep their order');
  assert.deepEqual(sortMatrixRows(fake, 'yardsPerPlay', 'desc').map((r) => r.id), ['c', 'a', 'd', 'b']);
  assert.deepEqual(sortMatrixRows(fake, 'label', 'asc').map((r) => r.label), ['Alpha', 'Bravo', 'Charlie', 'Delta']);
  assert.deepEqual(sortMatrixRows(fake, 'intPct', 'desc')[0].id, 'b');
  assert.equal(fake[0].id, 'a', 'input untouched');

  const bw = bestWorst(fake);
  assert.equal(bw.best.id, 'b', 'fewest yards per play allowed');
  assert.equal(bw.worst.id, 'c');
  assert.equal(bw.separated, true, '4.5 < 8.2: the ranges do not overlap');
  assert.equal(bestWorst([row('a', 'A', 5, 3, 7), row('b', 'B', 6, 4, 8)]).separated, false, 'overlapping ranges: could be chance');
  assert.equal(bestWorst([fake[0]]), null);

  assert.equal(cellTone(9, 4, 9, 'high'), 1, 'most yards = best for the offense');
  assert.equal(cellTone(4, 4, 9, 'high'), 0);
  assert.equal(cellTone(6, 2, 6, 'low'), 0, 'most interceptions = worst for the offense');
  assert.equal(cellTone(2, 2, 6, 'low'), 1);
  assert.equal(cellTone(5, 5, 5, 'high'), 0.5, 'a flat column has no best or worst');
});

test('hottestCells / describeSpot: the busiest areas in ball-frame words', () => {
  assert.equal(describeSpot(12.4, 7.6), '12 yd downfield, 8 yd left of the ball');
  assert.equal(describeSpot(-5, -10), '5 yd behind the line, 10 yd right of the ball');
  assert.equal(describeSpot(0.2, 1), 'at the line, over the ball');
  const rows = [];
  for (let k = 0; k < 5; k++) rows.push({ outcome: k < 4 ? 'complete' : 'incomplete', sp: { aimX: 47.5, aimY: 30.5 } });
  for (let k = 0; k < 3; k++) rows.push({ outcome: 'incomplete', sp: { aimX: 60.5, aimY: 10.5 } });
  rows.push({ outcome: 'complete', sp: { aimX: 36.5, aimY: 26.5 } });
  const layer = buildHeatLayer(rows, 'targets', { losX: 35, cell: 2 });
  const hot = hottestCells(layer, 35, 26.667, 5);
  assert.deepEqual(hot.map((c) => c.count), [5, 3, 1]);
  assert.ok(Math.abs(hot[0].share - 5 / 9) < 1e-12);
  assert.equal(hot[0].x, 48);
  assert.equal(hot[0].y, 31);
  assert.equal(describeSpot(hot[0].depth, hot[0].lateral), '13 yd downfield, 4 yd left of the ball');
  assert.equal(hottestCells(layer, 35, 26.667, 2).length, 2);
  const rate = hottestCells(buildHeatLayer(rows, 'completion', { losX: 35, cell: 2 }), 35, 26.667, 5);
  assert.deepEqual(rate.map((c) => [c.count, c.hits, c.rate]), [[5, 4, 0.8], [3, 0, 0]], 'cells with too few throws for a rate are left out');
  assert.deepEqual(hottestCells(buildHeatLayer([], 'targets', { losX: 35 }), 35, 26.667, 5), []);
  assert.deepEqual(hottestCells(null, 35, 26.667, 5), []);
});

test('model: a batch fills live statistics from completed rows, keeps them, and flags them stale when the play changes', async () => {
  const store = createStore();
  const { actions } = store;
  let clock = 0;
  const model = createLabModel({ startBatch: (play, o) => startLabBatch(play, o, { createWorker: () => fakeLabWorker(), cores: 3 }), now: () => (clock += 400) });
  const snaps = [];
  model.subscribe(() => { const b = model.state.batch; snaps.push({ status: b.status, done: b.done, n: b.result ? b.result.n : 0, statsN: b.result ? b.result.stats.n : 0 }); });
  model.set({ n: 44, seedBase: 77 });
  assert.equal(model.isStale('batch', store.getState().play), false, 'nothing to be stale yet');
  assert.equal(model.heatLayer(), null);
  const play = store.getState().play;
  const p = model.runBatch(play);
  assert.equal(model.running('batch'), true);
  assert.equal(model.runBatch(play), null, 'one batch at a time');
  const result = await p;
  const ref = runBatchSync(play, { n: 44, seedBase: 77, spatial: true });
  assert.deepEqual(result.plays, ref.plays);
  const b = model.state.batch;
  assert.equal(b.status, 'done');
  assert.equal(b.done, 44);
  assert.equal(b.mode, 'worker');
  assert.equal(b.workers, 2);
  assert.equal(b.coverageId, play.defense.coverageId);
  assert.equal(b.seedBase, 77);
  assert.equal(b.small, true, '44 plays is a small sample');
  assert.deepEqual(b.result.stats, ref.stats);
  assert.deepEqual(b.ci, batchIntervals(ref.plays));
  assert.deepEqual(b.hist, yardsHistogram(ref.plays, 5));
  // live: statistics were published while it ran, and always described exactly the rows received so far
  const live = snaps.filter((s) => s.status === 'running' && s.n > 0);
  assert.ok(live.length >= 2, 'statistics appeared before the batch finished');
  assert.ok(live.some((s) => s.n < 44));
  for (const s of snaps) assert.equal(s.n, s.statsN);
  for (const s of live) assert.ok(s.n <= s.done, 'never ahead of the completed plays');

  // persists and goes stale
  assert.equal(model.isStale('batch', store.getState().play), false);
  store.dispatch(actions.newSeed());
  assert.equal(model.isStale('batch', store.getState().play), false, 'a new play seed does not change the batch');
  store.dispatch(actions.setCoverage('cover1'));
  assert.equal(model.isStale('batch', store.getState().play), true, 'a different coverage: the batch describes the old play');
  assert.deepEqual(model.state.batch.result.stats, ref.stats, 'the numbers stay on screen');
  store.dispatch(actions.setCoverage(play.defense.coverageId));
  assert.equal(model.isStale('batch', store.getState().play), false, 'back to the simulated play: current again');

  // heat layer: built from the batch rows, cached, rebuilt when a setting changes
  const layer = model.heatLayer();
  assert.deepEqual(layer, buildHeatLayer(ref.plays, 'targets', { losX: play.situation.losX, cell: 2 }));
  assert.equal(model.heatLayer(), layer, 'cached');
  model.set({ heatLayer: 'defenders', heatCell: 4 });
  assert.deepEqual(model.heatLayer(), buildHeatLayer(ref.plays, 'defenders', { losX: play.situation.losX, cell: 4 }));
});

test('model: cancel keeps exactly the finished plays; the comparison runs every coverage with the same seeds', async () => {
  const play = demoPlay();
  const model = createLabModel({ startBatch: (pl, o) => startLabBatch(pl, o, { createWorker: () => null }) });
  model.set({ n: 1000, seedBase: 9 });
  const off = model.subscribe(() => { if (model.state.batch.done >= 6) model.cancel('batch'); });
  const cancelled = await model.runBatch(play);
  off();
  assert.equal(cancelled.cancelled, true);
  assert.equal(model.state.batch.status, 'cancelled');
  assert.equal(model.state.batch.mode, 'main');
  assert.ok(cancelled.n >= 6 && cancelled.n < 100);
  assert.equal(model.state.batch.done, cancelled.n);
  assert.equal(model.state.batch.total, 1000);
  assert.deepEqual(model.state.batch.result.stats, aggregate(cancelled.plays));
  assert.deepEqual(cancelled.plays.map((r) => r.i), cancelled.plays.map((_, k) => k));
  assert.equal(model.running('batch'), false);

  model.set({ matrixN: 10 });
  assert.equal(model.runMatrix(play, []), null, 'nothing chosen: nothing to run');
  const ids = ['cover3', 'quarters_match'];
  const m = await model.runMatrix(play, ids);
  const ref = runBatchSync(play, { n: 10, seedBase: 9, coverageIds: ids });
  assert.deepEqual(m.plays, ref.plays);
  assert.deepEqual(Object.keys(model.state.matrix.result.byCoverage), ids);
  assert.equal(model.state.matrix.small, true);
  assert.ok(m.plays.every((r) => !('sp' in r)), 'the comparison carries no spatial samples');
  assert.deepEqual(m.byCoverage.cover3.plays.map((r) => r.seed), m.byCoverage.quarters_match.plays.map((r) => r.seed));
  // changing coverage does not make the comparison stale; changing the offense does
  const store = createStore();
  const model2 = createLabModel({ startBatch: (pl, o) => startLabBatch(pl, o, { createWorker: () => null }) });
  model2.set({ matrixN: 10 });
  await model2.runMatrix(store.getState().play, ['cover3']);
  store.dispatch(store.actions.setCoverage('cover2'));
  assert.equal(model2.isStale('matrix', store.getState().play), false);
  store.dispatch(store.actions.setSituation({ distance: 3 }));
  assert.equal(model2.isStale('matrix', store.getState().play), true);
  assert.ok(COVERAGE_IDS.includes('quarters_match'));
});

test('model: a play that cannot be simulated ends in a readable error, not a stuck "running"', async () => {
  const model = createLabModel({ startBatch: (pl, o) => startLabBatch(pl, o, { createWorker: () => null }) });
  model.set({ n: 10 });
  const r = await model.runBatch({ seed: 1, defense: {}, situation: {} });
  assert.equal(r, null);
  assert.equal(model.state.batch.status, 'error');
  assert.ok(model.state.batch.error.length > 10);
  assert.equal(model.running('batch'), false);
});
