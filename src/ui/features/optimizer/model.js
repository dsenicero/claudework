// GRIDIRON LAB - Optimizer: the feature's state and verbs. No DOM (unit-tested in tests/analysis-optimizer/model.test.js).
//
//   const model = createOptimizerModel({ startSearchJob?, now? });
//   model.state = {
//     settings: { objective, budget, opponent: 'own' | 'mix', mix: { [coverageId]: weight }, kinds: { [kindId]: bool },
//                 defense: { fronts, techniques, disguises } },
//     offense:  slot      the play-variation search          ("Improve this play")
//     defense:  slot      the defensive counterplay search   ("Best defensive answers")
//   }
//   slot = { status: 'idle' | 'running' | 'done' | 'cancelled' | 'error', done, total, mode, result, error,
//            signature (of the play that was searched), startedAt, elapsedMs }
//
//   model.setSetting(patch) / setMix(id, weight) / setKind(id, on) / setDefenseOption(key, on)
//   model.estimate(play)            -> { offense: { variations, scenarios, plays }, defense: { calls, plays } } (nothing is simulated)
//   model.run('offense' | 'defense', play)  -> Promise<result>      model.cancel(slot)
//   model.isStale(slot, play)       the play was edited since the search ran
//   model.subscribe(fn) -> unsubscribe
//
// Every number in a result comes from analysis/optimizer.js / analysis/counterplay.js, i.e. from rows of plays the
// engine completed. The settings only choose WHAT is searched (objective, opponent, budget, kinds of change).

import {
  OBJECTIVES, BUDGET_IDS, VARIATION_KINDS, createOptimizer, optimizerResult, estimateOptimizer, getObjective, getBudget,
} from '../../../analysis/optimizer.js';
import { createCounterplay, counterplayResult, estimateCounterplay } from '../../../analysis/counterplay.js';
import { COVERAGE_IDS } from '../../../defense/coverages.js';
import { startSearchJob as defaultStart } from './runner.js';

/** How often (ms) a running search refreshes its partial result. */
export const REFRESH_MS = 600;
/** Largest weight of one coverage in the mix. */
export const MIX_MAX = 5;

export const DEFAULT_MIX = Object.freeze({ cover1: 1, cover3: 1, tampa2: 1, quarters_match: 1 });

function emptySlot() {
  return { status: 'idle', done: 0, total: 0, mode: null, result: null, error: null, signature: null, startedAt: 0, elapsedMs: 0 };
}

/** What a search depends on: the play without its name / id / tags (renaming a play does not make a result stale). */
export function playSignature(play) {
  if (!play) return '';
  return JSON.stringify({ seed: play.seed, situation: play.situation, offense: play.offense, defense: play.defense, variance: play.variance, params: play.params });
}

/** The coverage list handed to the optimizer for these settings: null (the play's own call) or [{ id, weight }]. */
export function coveragesFor(settings) {
  if (settings.opponent !== 'mix') return null;
  const out = [];
  for (let i = 0; i < COVERAGE_IDS.length; i++) {
    const w = settings.mix[COVERAGE_IDS[i]];
    if (typeof w === 'number' && w > 0) out.push({ id: COVERAGE_IDS[i], weight: w });
  }
  return out.length ? out : null;
}

/** The enabled kinds of change, in library order. */
export function kindsFor(settings) {
  return VARIATION_KINDS.map((k) => k.id).filter((id) => settings.kinds[id] !== false);
}

/** "1 min 20 s" / "45 s". */
export function durationText(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  return `${Math.floor(s / 60)} min ${s % 60} s`;
}

/**
 * One status line for a slot: what is running, how far, how fast, how long still.
 * -> { text, fraction (0..1) }
 */
export function describeSlot(slot, nowMs) {
  if (!slot || slot.status === 'idle') return { text: '', fraction: 0 };
  const frac = slot.total > 0 ? Math.min(1, slot.done / slot.total) : 0;
  if (slot.status === 'running') {
    const elapsed = Math.max(0, (nowMs || 0) - slot.startedAt);
    const rate = elapsed > 500 && slot.done > 0 ? slot.done / (elapsed / 1000) : 0;
    const left = rate > 0 ? (slot.total - slot.done) / rate : 0;
    const where = slot.mode === 'worker' ? 'in the background' : 'on this page (slower)';
    const phase = slot.result && slot.result.phase === 'held' ? 'Re-testing the best on held-out seeds' : 'Searching';
    return { text: `${phase}: ${slot.done} of about ${slot.total} simulations ${where}${rate > 0 ? ` - ${rate.toFixed(0)} per second, about ${durationText(left * 1000)} left` : ''}.`, fraction: frac };
  }
  if (slot.status === 'error') return { text: `The search failed: ${slot.error}`, fraction: frac };
  const took = slot.elapsedMs > 0 ? ` in ${durationText(slot.elapsedMs)}` : '';
  if (slot.status === 'cancelled') return { text: `Cancelled after ${slot.done} simulations${took}. What finished is shown below.`, fraction: frac };
  return { text: `Done: ${slot.done} simulations${took}.`, fraction: 1 };
}

export function createOptimizerModel(deps) {
  const d = deps || {};
  const start = typeof d.startSearchJob === 'function' ? d.startSearchJob : defaultStart;
  const now = typeof d.now === 'function' ? d.now : () => Date.now();
  const listeners = [];
  const runs = { offense: null, defense: null };
  const kinds = {};
  for (let i = 0; i < VARIATION_KINDS.length; i++) kinds[VARIATION_KINDS[i].id] = true;
  const state = {
    settings: { objective: OBJECTIVES[0].id, budget: 'quick', opponent: 'own', mix: { ...DEFAULT_MIX }, kinds, defense: { fronts: false, techniques: true, disguises: false } },
    offense: emptySlot(),
    defense: emptySlot(),
  };

  function emit() {
    for (let i = 0; i < listeners.length; i++) listeners[i](state);
  }

  function setSetting(patch) {
    const s = state.settings;
    const p = patch || {};
    if (p.objective !== undefined && getObjective(p.objective).id === p.objective) s.objective = p.objective;
    if (p.budget !== undefined && BUDGET_IDS.indexOf(p.budget) >= 0) s.budget = p.budget;
    if (p.opponent === 'own' || p.opponent === 'mix') s.opponent = p.opponent;
    emit();
  }

  function setMix(id, weight) {
    if (COVERAGE_IDS.indexOf(id) < 0) return;
    const w = Math.max(0, Math.min(MIX_MAX, Math.round(Number(weight) || 0)));
    if (w > 0) state.settings.mix[id] = w;
    else delete state.settings.mix[id];
    emit();
  }

  function setKind(id, on) {
    if (state.settings.kinds[id] === undefined) return;
    state.settings.kinds[id] = !!on;
    emit();
  }

  function setDefenseOption(key, on) {
    if (state.settings.defense[key] === undefined) return;
    state.settings.defense[key] = !!on;
    emit();
  }

  function optionsFor(slot) {
    const s = state.settings;
    if (slot === 'defense') return { objective: s.objective, budget: s.budget, fronts: s.defense.fronts, techniques: s.defense.techniques, disguises: s.defense.disguises };
    return { objective: s.objective, budget: s.budget, coverages: coveragesFor(s), kinds: kindsFor(s) };
  }

  function estimate(play) {
    return { offense: estimateOptimizer(play, optionsFor('offense')), defense: estimateCounterplay(play, optionsFor('defense')), budget: getBudget(state.settings.budget) };
  }

  function run(slot, play) {
    const key = slot === 'defense' ? 'defense' : 'offense';
    if (runs[key]) return Promise.resolve(null);
    const finishOf = key === 'defense' ? counterplayResult : optimizerResult;
    let job;
    try {
      job = key === 'defense' ? createCounterplay(play, optionsFor('defense')) : createOptimizer(play, optionsFor('offense'));
    } catch (err) {
      state[key] = { ...emptySlot(), status: 'error', error: err && err.message ? err.message : String(err) };
      emit();
      return Promise.resolve(null);
    }
    const startedAt = now();
    let lastRefresh = startedAt;
    state[key] = { ...emptySlot(), status: 'running', signature: playSignature(play), startedAt, result: finishOf(job) };
    state[key].total = state[key].result.progress.total;
    emit();
    const handle = start(job, {
      onProgress(done, total, mode) {
        const cur = state[key];
        if (cur.status !== 'running') return;
        cur.done = done;
        cur.total = total;
        cur.mode = mode;
        const t = now();
        if (t - lastRefresh >= REFRESH_MS) {
          lastRefresh = t;
          cur.result = finishOf(job); // the ranking so far, counted from the plays that finished
        }
        emit();
      },
    });
    runs[key] = handle;
    return handle.promise.then(() => {
      runs[key] = null;
      const result = finishOf(job);
      state[key] = { ...state[key], status: result.complete ? 'done' : 'cancelled', result, done: result.plays, total: result.complete ? result.plays : state[key].total, mode: handle.mode(), elapsedMs: now() - startedAt };
      emit();
      return result;
    }, (err) => {
      runs[key] = null;
      state[key] = { ...state[key], status: 'error', error: err && err.message ? err.message : String(err), elapsedMs: now() - startedAt };
      emit();
      return null;
    });
  }

  function cancel(slot) {
    const key = slot === 'defense' ? 'defense' : 'offense';
    if (runs[key]) runs[key].cancel();
  }

  function isStale(slot, play) {
    const s = state[slot === 'defense' ? 'defense' : 'offense'];
    return !!s.signature && s.signature !== playSignature(play);
  }

  return {
    state,
    setSetting,
    setMix,
    setKind,
    setDefenseOption,
    optionsFor,
    estimate,
    run,
    cancel,
    isStale,
    running: (slot) => !!runs[slot === 'defense' ? 'defense' : 'offense'],
    subscribe(fn) {
      listeners.push(fn);
      return () => {
        const i = listeners.indexOf(fn);
        if (i >= 0) listeners.splice(i, 1);
      };
    },
  };
}
