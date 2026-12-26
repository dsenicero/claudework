// Seed lock (store.js honours ui.seedLock), the lab state slice and the edit helper (re-run with the same seed).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createStore, mutateSituation } from '../../src/ui/store.js';
import { labState, seedLocked, reduceLabSet, shouldRerunAfterEdit, createLabEditor } from '../../src/ui/features/lab/shared.js';
import { setParam } from '../../src/analysis/labParams.js';

function randomSeq(values) {
  let i = 0;
  return () => values[i++ % values.length];
}

function labStore(opts) {
  const store = createStore(opts);
  store.registerReducer('lab/set', reduceLabSet);
  return store;
}

test('seed lock: locked by default - Run keeps the seed', () => {
  const store = createStore({ random: randomSeq([0.25]) });
  assert.equal(seedLocked(store.getState()), true);
  const seed = store.getState().play.seed;
  store.dispatch(store.actions.runSim({ autoplay: false }));
  store.dispatch(store.actions.runSim({ autoplay: false }));
  assert.equal(store.getState().play.seed, seed);
  assert.equal(store.getState().sim.seed, seed);
});

test('seed lock off: each plain Run draws a new seed first, and the run on screen is not stale', () => {
  const store = createStore({ random: randomSeq([0.25, 0.5]) });
  const { actions } = store;
  const first = store.getState().play.seed;
  store.dispatch(actions.setUi({ seedLock: false }));
  assert.equal(seedLocked(store.getState()), false);
  store.dispatch(actions.runSim({ autoplay: false }));
  const s1 = store.getState();
  assert.equal(s1.play.seed, Math.floor(0.25 * 0xffffffff) >>> 0);
  assert.notEqual(s1.play.seed, first);
  assert.equal(s1.sim.seed, s1.play.seed);
  assert.equal(s1.sim.stale, false);
  assert.equal(s1.mode, 'replay');
  assert.equal(s1.history.undo.length, 0, 'drawing a seed for a run is not an undo step');
  store.dispatch(actions.runSim({ autoplay: false }));
  assert.equal(store.getState().play.seed, Math.floor(0.5 * 0xffffffff) >>> 0);
  assert.equal(store.getState().sim.stale, false);
});

test('seed lock off: explicit seeds, keepSeed re-runs and coverage switches keep the seed', () => {
  const store = createStore({ random: randomSeq([0.25, 0.5, 0.75]) });
  const { actions } = store;
  store.dispatch(actions.setUi({ seedLock: false }));
  store.dispatch(actions.runSim({ autoplay: false }));
  const seed = store.getState().play.seed;
  store.dispatch(actions.runSim({ keepSeed: true, autoplay: false }));
  assert.equal(store.getState().play.seed, seed);
  store.dispatch(actions.setCoverage('tampa2', { rerun: true, autoplay: false }));
  assert.equal(store.getState().play.seed, seed);
  assert.equal(store.getState().sim.seed, seed);
  assert.equal(store.getState().play.defense.coverageId, 'tampa2');
  store.dispatch(actions.runSim({ seed: 99, autoplay: false }));
  assert.equal(store.getState().sim.seed, 99);
  assert.equal(store.getState().play.seed, seed, 'an explicit one-off seed does not replace the play\'s seed');
  store.dispatch(actions.setUi({ seedLock: true }));
  store.dispatch(actions.runSim({ autoplay: false }));
  assert.equal(store.getState().play.seed, seed, 'locked again');
});

test('lab state: auto re-run defaults to on and is switched with lab/set', () => {
  const store = labStore();
  assert.deepEqual(labState(store.getState()), { autoRerun: true });
  store.dispatch({ type: 'lab/set', patch: { autoRerun: false } });
  assert.deepEqual(labState(store.getState()), { autoRerun: false });
  const before = store.getState();
  store.dispatch({ type: 'lab/set', patch: { autoRerun: false } });
  assert.equal(store.getState(), before, 'no change, no new state');
  store.dispatch({ type: 'lab/set', patch: { nonsense: 1 } });
  assert.deepEqual(labState(store.getState()), { autoRerun: false });
});

test('edit helper in design mode: one undo step per gesture, nothing is simulated', () => {
  const store = labStore();
  const editor = createLabEditor(store);
  assert.equal(shouldRerunAfterEdit(store.getState()), false);
  editor.change('param:accelScale', (d) => { setParam(d, 'accelScale', 1.1); }, { applyDefense: false });
  editor.change('param:accelScale', (d) => { setParam(d, 'accelScale', 1.2); }, { applyDefense: false });
  editor.commit();
  const s = store.getState();
  assert.deepEqual(s.play.params, { accelScale: 1.2 });
  assert.equal(s.history.undo.length, 1);
  assert.equal(s.sim.runId, 0);
  assert.equal(s.mode, 'design');
});

test('edit helper on a replay: the play is simulated again with the SAME seed, even with the seed unlocked', () => {
  const store = labStore({ random: randomSeq([0.25, 0.5]) });
  const { actions } = store;
  const editor = createLabEditor(store);
  store.dispatch(actions.setUi({ seedLock: false }));
  store.dispatch(actions.runSim({ autoplay: false }));
  const seed = store.getState().play.seed;
  const runId = store.getState().sim.runId;
  const before = store.getState().sim.recording;
  assert.equal(shouldRerunAfterEdit(store.getState()), true);
  editor.change('param:topSpeedScale', (d) => { setParam(d, 'topSpeedScale', 1.2); }, { applyDefense: false });
  assert.equal(store.getState().mode, 'replay', 'stays on the replay while the slider is dragged');
  assert.equal(store.getState().sim.stale, true);
  assert.equal(store.getState().sim.runId, runId, 'no simulation until the slider is released');
  editor.commit();
  const s = store.getState();
  assert.equal(s.sim.runId, runId + 1);
  assert.equal(s.sim.stale, false);
  assert.equal(s.sim.seed, seed);
  assert.equal(s.play.seed, seed);
  assert.equal(s.sim.play.params.topSpeedScale, 1.2);
  assert.notEqual(JSON.stringify(s.sim.recording.frames), JSON.stringify(before.frames), 'the edit changed the run');
  // situation edits go the same way
  editor.once('sit:down', (d) => { mutateSituation(d, { down: 3, distance: 9 }); });
  assert.equal(store.getState().sim.runId, runId + 2);
  assert.equal(store.getState().sim.seed, seed);
  assert.equal(store.getState().sim.play.situation.down, 3);
});

test('edit helper with auto re-run off: the replay goes stale and the app returns to design mode', () => {
  const store = labStore();
  const editor = createLabEditor(store);
  store.dispatch(store.actions.runSim({ autoplay: false }));
  store.dispatch({ type: 'lab/set', patch: { autoRerun: false } });
  editor.once('param:gravity', (d) => { setParam(d, 'gravity', 12); }, { applyDefense: false });
  const s = store.getState();
  assert.equal(s.sim.runId, 1);
  assert.equal(s.sim.stale, true);
  assert.equal(s.mode, 'design');
});

test('an edit that changes nothing (slider put back where it was) does not trigger a run', () => {
  const store = labStore();
  const editor = createLabEditor(store);
  store.dispatch(store.actions.runSim({ autoplay: false }));
  editor.once('param:gravity', (d) => { setParam(d, 'gravity', 10.725); }, { applyDefense: false });
  assert.equal(store.getState().sim.runId, 1);
  assert.equal(store.getState().sim.stale, false);
});

test('module rules: lab UI files reach the engine only through src/analysis and the store', () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), '../../src/ui/features/lab');
  const files = readdirSync(dir).filter((f) => f.endsWith('.js'));
  assert.ok(files.length >= 5);
  for (const f of files) {
    const src = readFileSync(join(dir, f), 'utf8');
    assert.ok(!/from\s+'[^']*\/sim\//.test(src), `${f} imports a simulation module directly`);
    assert.ok(!/export\s+default|export\s+\*|import\s+\*|\bimport\(/.test(src), `${f}: module rule`);
    assert.ok(!/Math\.random|innerHTML/.test(src), `${f}: no randomness or HTML strings in the lab UI`);
  }
  for (const f of ['labParams.js', 'labSituation.js', 'labDiagnostics.js', 'labChecks.js']) {
    const src = readFileSync(join(dir, '../../../analysis', f), 'utf8');
    assert.ok(!/\bdocument\.|\bwindow\.|Math\.random|Date\.now|performance\.now|new Date|\bprocess\b|\brequire\(/.test(src), `${f}: analysis modules are pure and deterministic`);
    assert.ok(!/export\s+default|export\s+\*|import\s+\*|\bimport\(/.test(src), `${f}: module rule`);
  }
});
