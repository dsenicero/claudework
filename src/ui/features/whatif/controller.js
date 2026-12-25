// What-If feature - the verbs of the lab loop. No DOM: it only talks to the store, the batch client and the pure
// analysis module, so it is unit-tested in Node (tests/analysis-whatif/controller.test.js).
//
//   const lab = createWhatIfController({ store, actions, toast?, startBatch? });
//   lab.snapshot()            play in the editor -> play A (the editor keeps play B)
//   lab.clearA() / lab.restoreA() / lab.swap()
//   lab.runPair({ newSeed })  simulate B on the play's seed (store.runSim); A is simulated on the SAME seed
//   lab.runBatch() / lab.cancelBatch()      paired batch: A and B on identical seeds -> state.whatif.batch
//   lab.runSweep() / lab.cancelSweep()      one-variable experiment on play B -> state.whatif.sweepRun
//   lab.applySweepValue(value)              write one swept value into play B (a normal, undoable play edit)
//   lab.sweepPlan(state)                    -> { def, values: [{ value, label }], problems } for the current settings
//
// Integrity: every number comes from completed engine runs (store.runSim, analysis/whatif.runRecorded, the Monte
// Carlo batch rows). The controller changes PlayConfig fields or view settings, never an outcome.

import { runRecorded, pairedCompare, variableDef, applyVariable, setVariable, sweepValues } from '../../../analysis/whatif.js';
import { startBatch as defaultStartBatch } from '../../batchClient.js';
import { whatifState, compareInSync, GHOST_OVERLAY_ID } from './state.js';
import { validatePlay } from '../../../offense/playbuilder.js';

export const WHATIF_SET = 'whatif/set';

function message(err) {
  return err && err.message ? err.message : String(err);
}

export function createWhatIfController(deps) {
  const store = deps.store;
  const actions = deps.actions;
  const toast = typeof deps.toast === 'function' ? deps.toast : () => {};
  const startBatch = typeof deps.startBatch === 'function' ? deps.startBatch : defaultStartBatch;
  const batchOpts = deps.batchOpts || {};
  let batchJobs = null;
  let sweepJob = null;
  let batchToken = 0;
  let sweepToken = 0;

  const get = () => store.getState();
  const wi = () => whatifState(get());
  const set = (patch) => store.dispatch({ type: WHATIF_SET, patch });

  /** Keep the compare slot = play A's run on the seed that is on screen (a real engine run, same seed as B). */
  function syncA() {
    const s = get();
    const a = whatifState(s).a;
    if (!a || !s.sim.recording) return false;
    if (compareInSync(s)) return false;
    let run;
    try {
      run = runRecorded(a.play, s.sim.seed);
    } catch (err) {
      toast(`Play A could not be simulated: ${message(err)}`, { kind: 'bad' });
      return false;
    }
    store.dispatch({ type: 'setCompare', compare: { label: a.label, recording: run.recording, result: run.result, events: run.events, play: a.play, seed: run.seed } });
    return true;
  }

  const unsub = store.subscribe((s) => [s.sim.runId, whatifState(s).a], () => syncA());

  function snapshot() {
    cancelBatch();
    const s = get();
    set({ a: { play: s.play, label: 'A' }, batch: null });
    syncA();
    toast('Snapshot saved as play A. Keep editing: the play in the editor is play B.', { kind: 'good' });
  }

  function clearA() {
    cancelBatch();
    set({ a: null, batch: null, split: false });
    store.dispatch(actions.clearCompare());
    store.dispatch(actions.toggleOverlay(GHOST_OVERLAY_ID, false, false));
  }

  /** Put play A back into the editor (undoable); A stays where it is. */
  function restoreA() {
    const a = wi().a;
    if (!a) return;
    store.dispatch(actions.setPlay(a.play, { keepHistory: true }));
  }

  /** A <-> B: the editor's play becomes A and the old A is loaded into the editor. */
  function swap() {
    const a = wi().a;
    if (!a) return;
    cancelBatch();
    const b = get().play;
    set({ a: { play: b, label: 'A' }, batch: null });
    store.dispatch(actions.setPlay(a.play, { keepHistory: true }));
  }

  function runPair(opts) {
    if (opts && opts.newSeed) store.dispatch(actions.newSeed());
    const out = store.dispatch(actions.runSim({ autoplay: !(opts && opts.autoplay === false) }));
    syncA();
    return out;
  }

  function setSplit(on) {
    set({ split: !!on });
  }

  function setGhost(on) {
    store.dispatch(actions.toggleOverlay(GHOST_OVERLAY_ID, !!on, false));
  }

  // ---- paired batch ---------------------------------------------------------------------------------------------

  function cancelBatch() {
    if (!batchJobs) return;
    for (const j of batchJobs) j.cancel();
  }

  /** Run A and B on the same n seeds (seedBase = play B's seed). Resolves when both are done or cancelled. */
  function runBatch() {
    const s = get();
    const w = whatifState(s);
    if (!w.a) {
      toast('Snapshot a play as A first.', { kind: 'bad' });
      return Promise.resolve(null);
    }
    if (batchJobs) return Promise.resolve(null);
    const token = ++batchToken;
    const playA = w.a.play;
    const playB = s.play;
    const n = w.batchN;
    const seedBase = playB.seed;
    const done = [0, 0];
    const base = { status: 'running', done: 0, total: 2 * n, mode: null, n, seedBase, report: null, statsA: null, statsB: null, playA, playB, error: null };
    const bad = validatePlay(playA).length > 0 ? ['A', validatePlay(playA)] : validatePlay(playB).length > 0 ? ['B', validatePlay(playB)] : null;
    if (bad) {
      set({ batch: { ...base, status: 'error', total: 0, error: `play ${bad[0]} cannot be simulated: ${bad[1][0]}` } });
      return Promise.resolve(null);
    }
    set({ batch: base });
    const progress = (k) => (d, total, mode) => {
      done[k] = d;
      if (token !== batchToken) return;
      const cur = wi().batch;
      if (cur && cur.status === 'running') set({ batch: { ...cur, done: done[0] + done[1], mode } });
    };
    let jobs;
    try {
      jobs = [
        startBatch(playA, { ...batchOpts, n, seedBase, onProgress: progress(0) }),
        startBatch(playB, { ...batchOpts, n, seedBase, onProgress: progress(1) }),
      ];
    } catch (err) {
      set({ batch: { ...base, status: 'error', error: message(err) } });
      return Promise.resolve(null);
    }
    batchJobs = jobs;
    return Promise.all(jobs.map((j) => j.promise)).then((res) => {
      batchJobs = null;
      if (token !== batchToken) return null;
      const report = pairedCompare(res[0].plays, res[1].plays);
      const cancelled = !!(res[0].cancelled || res[1].cancelled);
      const out = {
        ...base, status: cancelled ? 'cancelled' : 'done', done: res[0].n + res[1].n, mode: res[1].mode, report,
        statsA: res[0].stats, statsB: res[1].stats,
      };
      set({ batch: out });
      return out;
    }, (err) => {
      batchJobs = null;
      if (token !== batchToken) return null;
      set({ batch: { ...base, status: 'error', error: message(err) } });
      return null;
    });
  }

  // ---- one-variable experiment ------------------------------------------------------------------------------------

  /** The values the current sweep settings would run, with any that do not make a legal play taken out. */
  function sweepPlan(state) {
    const s = state || get();
    const cfg = whatifState(s).sweep;
    const def = variableDef(s.play, cfg.variableId);
    if (!def) return { def: null, values: [], problems: ['Pick a variable. Player variables need a selected player.'] };
    let raw;
    if (def.kind === 'choice') {
      raw = def.options.map((o) => o.value).filter((v) => cfg.coverages.indexOf(v) >= 0);
      if (raw.indexOf(def.current) < 0) raw.unshift(def.current); // always compare against what play B runs now
      raw = raw.slice(0, 7);
    } else raw = sweepValues(def, cfg.count, cfg.from, cfg.to);
    const values = [];
    const problems = [];
    for (const v of raw) {
      const out = applyVariable(s.play, def.id, v);
      if (out.problems.length > 0) problems.push(`${def.format(v)}: ${out.problems[0]}`);
      else values.push({ value: v, label: def.format(v), play: out.play });
    }
    if (values.length < 2) problems.push('Fewer than two usable values: widen the range.');
    return { def, values, problems };
  }

  function cancelSweep() {
    if (sweepJob) sweepJob.cancelled = true;
    if (sweepJob && sweepJob.current) sweepJob.current.cancel();
  }

  /** Run one batch per value, all on the same seeds, one after another. */
  function runSweep() {
    if (sweepJob) return Promise.resolve(null);
    const s = get();
    const cfg = whatifState(s).sweep;
    const plan = sweepPlan(s);
    if (!plan.def || plan.values.length < 2) {
      toast(plan.problems[0] || 'Nothing to sweep.', { kind: 'bad' });
      return Promise.resolve(null);
    }
    const token = ++sweepToken;
    const n = cfg.n;
    const seedBase = s.play.seed;
    const total = plan.values.length * n;
    let baseIndex = plan.values.findIndex((v) => (typeof v.value === 'number' ? Math.abs(v.value - plan.def.current) < 1e-9 : v.value === plan.def.current));
    const hasCurrent = baseIndex >= 0;
    if (!hasCurrent) baseIndex = 0;
    const base = {
      status: 'running', done: 0, total, mode: null, variableId: plan.def.id, label: plan.def.label, unit: plan.def.unit, kind: plan.def.kind,
      n, seedBase, play: s.play, baseIndex, baseIsCurrent: hasCurrent, runs: [], skipped: plan.problems.filter((p) => !/^Fewer/.test(p)), error: null,
    };
    const playProblems = validatePlay(s.play);
    if (playProblems.length > 0) {
      set({ sweepRun: { ...base, status: 'error', total: 0, error: `the play cannot be simulated: ${playProblems[0]}` } });
      return Promise.resolve(null);
    }
    set({ sweepRun: base });
    const job = { cancelled: false, current: null };
    sweepJob = job;
    const runs = [];
    const finish = (status, error) => {
      sweepJob = null;
      if (token !== sweepToken) return null;
      const out = { ...base, status, done: runs.reduce((sum, r) => sum + r.rows.length, 0), runs: runs.slice(), mode: wi().sweepRun ? wi().sweepRun.mode : null, error: error || null };
      set({ sweepRun: out });
      return out;
    };
    const step = (k) => {
      if (job.cancelled) return finish('cancelled');
      if (k >= plan.values.length) return finish('done');
      const v = plan.values[k];
      let handle;
      try {
        handle = startBatch(v.play, {
          ...batchOpts, n, seedBase,
          onProgress: (d, t, mode) => {
            if (token !== sweepToken) return;
            const cur = wi().sweepRun;
            if (cur && cur.status === 'running') set({ sweepRun: { ...cur, done: k * n + d, mode } });
          },
        });
      } catch (err) {
        return finish('error', message(err));
      }
      job.current = handle;
      return handle.promise.then((res) => {
        job.current = null;
        // a cancelled value's partial rows are still completed plays: keep them, they are reported with their own n
        if (res.plays.length > 0) runs.push({ value: v.value, label: v.label, rows: res.plays });
        if (token === sweepToken) {
          const cur = wi().sweepRun;
          if (cur && cur.status === 'running') set({ sweepRun: { ...cur, runs: runs.slice(), mode: res.mode } });
        }
        return res.cancelled ? finish('cancelled') : step(k + 1);
      }, (err) => finish('error', message(err)));
    };
    return Promise.resolve(step(0));
  }

  /** Write one value of the swept variable into play B (undoable like any other edit). */
  function applySweepValue(variableId, value) {
    let ok = false;
    store.dispatch(actions.updatePlay((draft) => { ok = setVariable(draft, variableId, value); }));
    if (!ok) toast('That value cannot be applied to the current play.', { kind: 'bad' });
    return ok;
  }

  return {
    snapshot, clearA, restoreA, swap, runPair, setSplit, setGhost, syncA,
    runBatch, cancelBatch, runSweep, cancelSweep, sweepPlan, applySweepValue,
    isBatchRunning: () => batchJobs !== null,
    isSweepRunning: () => sweepJob !== null,
    destroy() {
      unsub();
      cancelBatch();
      cancelSweep();
    },
  };
}
