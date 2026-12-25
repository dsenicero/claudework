// GRIDIRON LAB - Defensive Conflict Analyzer: the DOM-free part of the UI feature (tests/analysis-conflict/model.test.js).
//
//   conflictState(state)            the feature's own slice with defaults: { focusId, source, n }
//   conflictReducers                'conflict/focus' | 'conflict/source' | 'conflict/n'
//   sourceFor(state)                'design' | 'recording': which analysis the panel and the overlay show
//   analysisFor(state)              analyzeConflicts for that source, memoised on the (frozen) play / recording objects
//   findItem / focusedItem          look a conflict or mismatch up by id
//   jumpTick(recording, seconds)    replay tick for a time after the snap
//   measureKey / measurement store  counterfactual runs, kept per (play object, conflict id)
//
// Read-only with respect to the simulation: the only writes are this feature's slice, the selection, the replay
// cursor and its own overlay toggle.

import { analyzeConflicts } from '../../../analysis/conflict.js';

export const OVERLAY_ID = 'conflict-binds';
export const PANEL_ID = 'conflict';
export const SOURCES = Object.freeze(['auto', 'design', 'recording']);
export const SAMPLE_SIZES = Object.freeze([20, 50, 100]);

const DEFAULT_SLICE = Object.freeze({ focusId: null, source: 'auto', n: 20 });

/** The feature's state slice, with defaults when it has never been written. */
export function conflictState(state) {
  const s = state && state.conflict;
  if (!s) return DEFAULT_SLICE;
  return s;
}

function patch(state, change) {
  return { ...state, conflict: { ...conflictState(state), ...change } };
}

/** Reducers by action type (registered through ctx.registerReducer). */
export const conflictReducers = Object.freeze({
  'conflict/focus': (state, action) => {
    const id = typeof action.id === 'string' && action.id ? action.id : null;
    return conflictState(state).focusId === id ? state : patch(state, { focusId: id });
  },
  'conflict/source': (state, action) => (SOURCES.indexOf(action.source) < 0 || conflictState(state).source === action.source
    ? state : patch(state, { source: action.source })),
  'conflict/n': (state, action) => (SAMPLE_SIZES.indexOf(action.n) < 0 || conflictState(state).n === action.n ? state : patch(state, { n: action.n })),
});

/** Is there a run of exactly the play on screen? */
export function hasFreshRun(state) {
  const sim = state && state.sim;
  return !!(sim && sim.recording && !sim.stale && Array.isArray(sim.recording.frames) && sim.recording.frames.length > 1);
}

/**
 * Which analysis to show: the recorded run when the user asked for it (or, on 'auto', while replaying) and a run of
 * this exact play exists; otherwise the projection of the design.
 */
export function sourceFor(state) {
  const want = conflictState(state).source;
  if (want === 'design' || !hasFreshRun(state)) return 'design';
  if (want === 'recording') return 'recording';
  return state.mode === 'replay' ? 'recording' : 'design';
}

const EMPTY = Object.freeze({ ok: false, mode: 'design', conflicts: Object.freeze([]), mismatches: Object.freeze([]), receivers: Object.freeze([]), defenders: Object.freeze([]), summary: Object.freeze({ headline: '', lines: Object.freeze([]) }) });

const cache = { design: { play: null, value: null }, recording: { play: null, rec: null, value: null } };

/** The analysis for the current source. Memoised: plays are frozen and replaced on every edit, recordings on every run. */
export function analysisFor(state, analyze) {
  if (!state || !state.play) return EMPTY;
  const fn = typeof analyze === 'function' ? analyze : analyzeConflicts;
  if (sourceFor(state) === 'recording') {
    const play = state.sim.play || state.play;
    const rec = state.sim.recording;
    const c = cache.recording;
    if (c.play !== play || c.rec !== rec || !c.value) {
      c.play = play;
      c.rec = rec;
      c.value = fn(play, { recording: rec });
    }
    return c.value;
  }
  const c = cache.design;
  if (c.play !== state.play || !c.value) {
    c.play = state.play;
    c.value = fn(state.play, {});
  }
  return c.value;
}

/** Forget the memoised analyses (tests). */
export function resetAnalysisCache() {
  cache.design.play = null;
  cache.design.value = null;
  cache.recording.play = null;
  cache.recording.rec = null;
  cache.recording.value = null;
}

/** A conflict or leverage mismatch of an analysis by id, or null. */
export function findItem(analysis, id) {
  if (!analysis || typeof id !== 'string') return null;
  for (let i = 0; i < analysis.conflicts.length; i++) if (analysis.conflicts[i].id === id) return analysis.conflicts[i];
  for (let i = 0; i < analysis.mismatches.length; i++) if (analysis.mismatches[i].id === id) return analysis.mismatches[i];
  return null;
}

/** The focused item of the current analysis, or null (a focus left over from another play matches nothing). */
export function focusedItem(state) {
  const id = conflictState(state).focusId;
  return id ? findItem(analysisFor(state), id) : null;
}

/** Replay tick (integer, clamped to the recording) for `seconds` after the snap. */
export function jumpTick(recording, seconds) {
  if (!recording || !recording.meta || !Array.isArray(recording.frames) || recording.frames.length === 0) return 0;
  const t = recording.meta.snapTick + (Number.isFinite(seconds) ? seconds : 0) / recording.meta.dt;
  return Math.max(0, Math.min(recording.frames.length - 1, Math.round(t)));
}

/** Everybody a conflict is about, defender first (for selection and the field rings). */
export function playersOf(item) {
  if (!item) return [];
  const out = [];
  const add = (id) => { if (typeof id === 'string' && id && out.indexOf(id) < 0) out.push(id); };
  add(item.defenderId);
  (item.defenderIds || []).forEach(add);
  (item.receiverIds || []).forEach(add);
  return out;
}

/** 'NB' + ['H', 'Y'] -> '2.3-2.9 s' style window text. */
export function windowText(item) {
  if (!item || !item.window) return '';
  const a = item.window.t0;
  const b = item.window.t1;
  return Math.abs(a - b) < 0.05 ? `${a.toFixed(1)} s` : `${a.toFixed(1)}\u2013${b.toFixed(1)} s`;
}

// ---- counterfactual measurements: per play object, per conflict id ---------------------------------------------------

const runs = new WeakMap(); // play -> Map(conflictId -> { status, done, total, n, result, error, cancel })

/** The measurement record of (play, conflict id), or null. */
export function measurementOf(play, id) {
  const m = play ? runs.get(play) : null;
  return m && m.has(id) ? m.get(id) : null;
}

/** Store / replace the measurement record of (play, conflict id). */
export function setMeasurement(play, id, record) {
  if (!play || typeof play !== 'object') return null;
  let m = runs.get(play);
  if (!m) {
    m = new Map();
    runs.set(play, m);
  }
  m.set(id, record);
  return record;
}
