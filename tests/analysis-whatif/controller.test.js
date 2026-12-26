// What-If feature: state slice, synchronized pane state, and the lab controller driven against the real store,
// the real engine and the real (main-thread) batch runner. No DOM.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createStore, actions } from '../../src/ui/store.js';
import { runBatchSync, playSeed } from '../../src/analysis/montecarlo.js';
import { runRecorded, pairedCompare } from '../../src/analysis/whatif.js';
import {
  WHATIF_DEFAULT, whatifState, reduceWhatIf, syncedTick, compareInSync, paneState, createPaneStore, metricTone, signed, fixed, GHOST_OVERLAY_ID,
} from '../../src/ui/features/whatif/state.js';
import { createWhatIfController, WHATIF_SET } from '../../src/ui/features/whatif/controller.js';
import { layoutErrorChart } from '../../src/ui/features/whatif/errorChart.js';

function setup() {
  const store = createStore();
  store.registerReducer(WHATIF_SET, reduceWhatIf);
  const toasts = [];
  const lab = createWhatIfController({ store, actions, toast: (m) => toasts.push(m), batchOpts: { useWorker: false, chunk: 4 } });
  return { store, lab, toasts, wi: () => whatifState(store.getState()) };
}

test('state slice: defaults, shallow merge, sweep merged one level deeper, no-op patches keep the state object', () => {
  const store = createStore();
  store.registerReducer(WHATIF_SET, reduceWhatIf);
  assert.equal(whatifState(store.getState()), WHATIF_DEFAULT);
  store.dispatch({ type: WHATIF_SET, patch: { sweep: { count: 7 } } });
  const s1 = store.getState();
  assert.equal(s1.whatif.sweep.count, 7);
  assert.equal(s1.whatif.sweep.variableId, 'def.cushion');
  assert.equal(s1.whatif.batchN, 100);
  store.dispatch({ type: WHATIF_SET, patch: { sweep: { count: 7 }, batchN: 100 } });
  assert.equal(store.getState(), s1, 'nothing changed -> same state object, no notifications');
  store.dispatch({ type: WHATIF_SET, patch: { split: true } });
  assert.equal(store.getState().whatif.split, true);
  assert.equal(store.getState().whatif.sweep, s1.whatif.sweep);
  assert.equal(WHATIF_DEFAULT.sweep.count, 5, 'defaults are never mutated');
});

test('syncedTick aligns two recordings on the snap and clamps to play A', () => {
  const rec = (snapTick, frames) => ({ meta: { snapTick }, frames: new Array(frames).fill(0) });
  assert.equal(syncedTick(10, rec(0, 100), rec(0, 50)), 10);
  assert.equal(syncedTick(80, rec(0, 100), rec(0, 50)), 49, 'a shorter play holds its last frame');
  assert.equal(syncedTick(30, rec(20, 100), rec(0, 50)), 10, 'B has 20 ticks of motion before the snap');
  assert.equal(syncedTick(5, rec(20, 100), rec(0, 50)), 0);
  assert.equal(syncedTick(10.5, rec(0, 100), rec(30, 90)), 40.5);
  assert.equal(syncedTick(3, null, null), 0);
});

test('snapshot keeps play A while the editor moves on as play B; run pair simulates both on the same seed', () => {
  const { store, lab, wi } = setup();
  const original = store.getState().play;
  lab.snapshot();
  assert.equal(wi().a.play, original);
  assert.equal(store.getState().compare, null, 'nothing has been simulated yet');
  store.dispatch(actions.setCoverage('tampa2'));
  assert.notEqual(store.getState().play, original);
  assert.equal(wi().a.play, original, 'A does not follow the editor');
  assert.equal(compareInSync(store.getState()), false);

  lab.runPair({ autoplay: false });
  const s = store.getState();
  assert.equal(compareInSync(s), true);
  assert.equal(s.compare.seed, s.sim.seed);
  assert.equal(s.compare.play, original);
  assert.equal(s.sim.play, s.play);
  // the A slot is exactly what the engine produces for play A on that seed - nothing else
  assert.equal(JSON.stringify(s.compare.recording), JSON.stringify(runRecorded(original, s.sim.seed).recording));
  assert.notEqual(JSON.stringify(s.compare.recording.frames[0].p), JSON.stringify(s.sim.recording.frames[0].p), 'Tampa 2 lines up differently');
});

test('whatever re-runs play B (new seed, the toolbar Run button), play A is re-run on that same seed', () => {
  const { store, lab } = setup();
  lab.snapshot();
  lab.runPair({ autoplay: false });
  const firstSeed = store.getState().sim.seed;
  lab.runPair({ newSeed: true, autoplay: false });
  let s = store.getState();
  assert.notEqual(s.sim.seed, firstSeed);
  assert.equal(s.compare.seed, s.sim.seed);
  store.dispatch(actions.runSim({ seed: 777, autoplay: false })); // not through the lab at all
  s = store.getState();
  assert.equal(s.sim.seed, 777);
  assert.equal(s.compare.seed, 777);
  assert.equal(compareInSync(s), true);
  // re-snapshot: the compare slot follows the new play A
  store.dispatch(actions.setCoverage('cover1'));
  lab.snapshot();
  s = store.getState();
  assert.equal(s.compare.play, s.play);
  assert.equal(s.compare.seed, s.sim.seed);
  assert.equal(compareInSync(s), true);
});

test('paneState / createPaneStore: the A pane sees play A, A\'s recording and a synchronized cursor - read only', () => {
  const { store, lab } = setup();
  assert.equal(paneState(store.getState()), store.getState(), 'no play A: untouched');
  const original = store.getState().play;
  lab.snapshot();
  store.dispatch(actions.setCoverage('tampa2'));
  const pane = createPaneStore(store);
  let p = pane.getState();
  assert.equal(p.whatifPane, 'A');
  assert.equal(p.play, original);
  assert.equal(p.mode, 'design');
  assert.equal(pane.getState(), p, 'memoized per state object');
  lab.runPair({ autoplay: false });
  store.dispatch(actions.setReplayTick(1e9));
  p = pane.getState();
  const s = store.getState();
  assert.equal(p.mode, 'replay');
  assert.equal(p.sim.recording, s.compare.recording);
  assert.equal(p.sim.play, original);
  assert.equal(p.replay.tick, syncedTick(s.replay.tick, s.sim.recording, s.compare.recording));
  assert.ok(p.replay.tick <= s.compare.recording.frames.length - 1, 'never past A\'s last frame');
  assert.equal(p.ui.follow, 'none');
  assert.equal(s.sim.recording !== p.sim.recording, true);
  // subscriptions see mapped values
  const seen = [];
  const off = pane.subscribe((st) => st.replay.tick, (v, prev, st) => seen.push([v, st.whatifPane]));
  let all = 0;
  const offAll = pane.subscribe(() => { all++; });
  store.dispatch(actions.setReplayTick(12));
  assert.deepEqual(seen, [[12, 'A']]);
  assert.equal(all, 1);
  off();
  offAll();
  assert.throws(() => pane.dispatch({ type: 'x' }), /read-only/);
  // editing B after the run: the pane falls back to A's line-up, it never shows a stale pairing as if it were live
  store.dispatch(actions.updatePlay((d) => { d.defense.cushion = 3; }));
  assert.equal(store.getState().mode, 'design');
  assert.equal(pane.getState().mode, 'design');
});

test('paired batch: same seeds for A and B, report equals pairing two ordinary Monte Carlo batches', async () => {
  const { store, lab, wi } = setup();
  assert.equal(await lab.runBatch(), null, 'needs a play A');
  lab.snapshot();
  const playA = store.getState().play;
  store.dispatch(actions.setCoverage('tampa2'));
  const playB = store.getState().play;
  store.dispatch({ type: WHATIF_SET, patch: { batchN: 6 } });
  const progress = [];
  const off = store.subscribe((s) => whatifState(s).batch, (b) => { if (b) progress.push([b.status, b.done]); });
  const out = await lab.runBatch();
  off();
  assert.equal(out.status, 'done');
  assert.equal(out.report.n, 6);
  assert.equal(out.seedBase, playB.seed);
  assert.equal(wi().batch, out);
  assert.equal(progress[0][0], 'running');
  assert.ok(progress.some((p) => p[0] === 'running' && p[1] > 0), 'progress was reported while running');
  const a = runBatchSync(playA, { n: 6, seedBase: playB.seed });
  const b = runBatchSync(playB, { n: 6, seedBase: playB.seed });
  assert.deepEqual(out.report.metrics, pairedCompare(a.plays, b.plays).metrics);
  assert.deepEqual(out.statsB, b.stats);
  assert.equal(a.plays[3].seed, playSeed(playB.seed, 3));
  assert.equal(lab.isBatchRunning(), false);
});

test('paired batch: cancel reports only completed pairs', async () => {
  const { store, lab } = setup();
  lab.snapshot();
  store.dispatch({ type: WHATIF_SET, patch: { batchN: 50 } });
  const p = lab.runBatch();
  assert.equal(lab.isBatchRunning(), true);
  assert.equal(await lab.runBatch(), null, 'a second batch cannot start while one runs');
  lab.cancelBatch();
  const out = await p;
  assert.equal(out.status, 'cancelled');
  assert.ok(out.report.n < 50);
  assert.equal(out.done, 2 * out.report.n + out.report.unpaired);
});

test('experiment: one batch per value on shared seeds; the current value is the baseline; a value can be applied to play B', async () => {
  const { store, lab, wi } = setup();
  store.dispatch({ type: WHATIF_SET, patch: { sweep: { variableId: 'def.safetyDepth', count: 3, n: 4 } } });
  const plan = lab.sweepPlan();
  assert.deepEqual(plan.values.map((v) => v.value), [8, 12, 16]);
  assert.deepEqual(plan.problems, []);
  const before = store.getState().play;
  const out = await lab.runSweep();
  assert.equal(out.status, 'done');
  assert.equal(out.runs.length, 3);
  assert.equal(out.baseIndex, 1);
  assert.equal(out.baseIsCurrent, true);
  assert.equal(out.done, 12);
  for (const r of out.runs) {
    assert.equal(r.rows.length, 4);
    assert.deepEqual(r.rows.map((x) => x.seed), out.runs[0].rows.map((x) => x.seed));
  }
  assert.equal(store.getState().play, before, 'sweeping never edits play B');
  assert.equal(wi().sweepRun, out);
  // the middle run is the unchanged play: identical to an ordinary batch of play B
  assert.deepEqual(out.runs[1].rows, runBatchSync(before, { n: 4, seedBase: before.seed }).plays);

  assert.equal(lab.applySweepValue('def.safetyDepth', 16), true);
  assert.equal(store.getState().play.defense.safetyDepth, 16);
  store.dispatch(actions.undo());
  assert.equal(store.getState().play, before);
  assert.equal(lab.applySweepValue('attr.NOBODY.spd', 50), false);
});

test('experiment: coverage choices always include the current coverage; unusable settings are refused with a reason', async () => {
  const { store, lab, toasts } = setup();
  store.dispatch({ type: WHATIF_SET, patch: { sweep: { variableId: 'def.coverageId', coverages: ['tampa2', 'cover1'] } } });
  const plan = lab.sweepPlan();
  assert.equal(plan.def.kind, 'choice');
  assert.deepEqual(plan.values.map((v) => v.value).sort(), ['cover1', 'cover3', 'tampa2']);
  store.dispatch({ type: WHATIF_SET, patch: { sweep: { variableId: 'attr.GONE.spd' } } });
  assert.equal(lab.sweepPlan().def, null);
  assert.equal(await lab.runSweep(), null);
  assert.equal(toasts.length, 1);
});

test('swap / restore / forget', () => {
  const { store, lab, wi } = setup();
  const first = store.getState().play;
  lab.snapshot();
  store.dispatch(actions.setCoverage('tampa2'));
  const second = store.getState().play;
  lab.swap();
  assert.equal(wi().a.play, second);
  assert.equal(JSON.stringify(store.getState().play), JSON.stringify(first));
  lab.restoreA();
  assert.equal(JSON.stringify(store.getState().play), JSON.stringify(second));
  lab.setSplit(true);
  lab.setGhost(true);
  assert.equal(store.getState().overlays[GHOST_OVERLAY_ID], true);
  lab.runPair({ autoplay: false });
  assert.ok(store.getState().compare);
  lab.clearA();
  assert.equal(wi().a, null);
  assert.equal(wi().split, false);
  assert.equal(store.getState().compare, null);
  assert.equal(store.getState().overlays[GHOST_OVERLAY_ID], false);
});

test('formatters and the error-bar chart layout', () => {
  assert.equal(signed(8, 1), '+8.0');
  assert.equal(signed(-2.55, 1), '-2.5');
  assert.equal(signed(0, 2), '0.00');
  assert.equal(signed(NaN, 1), '-');
  assert.equal(fixed(3.14159, 2), '3.14');
  assert.equal(fixed(null, 1), '-');
  assert.equal(metricTone({ clear: true, favors: 'B' }), 'good');
  assert.equal(metricTone({ clear: true, favors: 'A' }), 'bad');
  assert.equal(metricTone({ clear: false, favors: null }), 'neutral');

  assert.equal(layoutErrorChart(null, 300, 200), null);
  assert.equal(layoutErrorChart({ points: [] }, 300, 200), null);
  const lay = layoutErrorChart({
    kind: 'number', unit: '%',
    points: [{ x: 4, label: '4', mean: 60, lo: 45, hi: 75 }, { x: 7, label: '7', mean: 70, lo: 56, hi: 84, base: true }, { x: 10, label: '10', mean: 90, lo: 76, hi: 104 }],
  }, 360, 210);
  assert.equal(lay.points.length, 3);
  assert.ok(lay.points[0].px < lay.points[1].px && lay.points[1].px < lay.points[2].px);
  assert.ok(Math.abs((lay.points[1].px - lay.points[0].px) - (lay.points[2].px - lay.points[1].px)) < 1e-6, 'numeric x is to scale');
  assert.ok(lay.points[0].py > lay.points[1].py && lay.points[1].py > lay.points[2].py, 'higher values are drawn higher');
  for (const p of lay.points) assert.ok(p.pyHi <= p.py && p.py <= p.pyLo && p.px > lay.margins.left && p.px < 360 - lay.margins.right);
  assert.ok(lay.ticks.max <= 100, 'a percentage axis never goes past 100');
  assert.equal(lay.points[1].base, true);
  const cats = layoutErrorChart({ kind: 'choice', unit: 'yd', points: [{ label: 'Cover 3', mean: 5, lo: 4, hi: 6 }, { label: 'Tampa 2', mean: 5, lo: 4, hi: 6 }] }, 360, 210);
  assert.equal(cats.line, false);
  assert.ok(cats.points[0].px < cats.points[1].px);
});
