// What-If feature - state slice and the pure helpers behind the synchronized A | B view. No DOM: unit-tested in
// tests/analysis-whatif/state.test.js.
//
//   state.whatif = {
//     a          null | { play (frozen PlayConfig snapshot = "play A"), label }
//     split      boolean   side-by-side canvases (A left, B right)
//     batchN     paired seeds of the A/B batch
//     batch      null | { status: 'running' | 'done' | 'cancelled' | 'error', done, total, mode, n, seedBase, report,
//                         statsA, statsB, playA, playB, error }
//     sweep      { variableId, count, from, to, n, metric, coverages: [ids] }      the experiment's settings
//     sweepRun   null | { status, done, total, variableId, label, unit, kind, runs: [{ value, label, rows }],
//                         seedBase, play (the play that was swept), baseIndex, error }
//   }
//
// Play B is always the live play in the editor (state.play). Play A's recorded run for the seed on screen lives in
// the store's existing compare slot (state.compare), filled by a real engine run (analysis/whatif.runRecorded).

export const GHOST_OVERLAY_ID = 'whatif-ghost';

export const BATCH_SIZES = Object.freeze([50, 100, 200, 500, 1000]);
export const SWEEP_SIZES = Object.freeze([20, 40, 100, 200]);

export const WHATIF_DEFAULT = Object.freeze({
  a: null,
  split: false,
  batchN: 100,
  batch: null,
  sweep: Object.freeze({ variableId: 'def.cushion', count: 5, from: null, to: null, n: 40, metric: 'complete', coverages: Object.freeze(['cover1', 'cover2', 'cover3', 'tampa2', 'quarters_match']) }),
  sweepRun: null,
});

/** The feature's slice (defaults until the first action). */
export function whatifState(state) {
  return state && state.whatif ? state.whatif : WHATIF_DEFAULT;
}

/** Reducer for 'whatif/set': shallow-merges action.patch into the slice (sweep is merged one level deeper). */
export function reduceWhatIf(state, action) {
  const cur = whatifState(state);
  const patch = action && action.patch ? action.patch : {};
  const next = { ...cur };
  let changed = !state.whatif;
  for (const k of Object.keys(patch)) {
    if (k === 'sweep') {
      const sweep = { ...cur.sweep, ...patch.sweep };
      if (Object.keys(sweep).some((key) => sweep[key] !== cur.sweep[key])) {
        next.sweep = sweep;
        changed = true;
      }
    } else if (patch[k] !== cur[k]) {
      next[k] = patch[k];
      changed = true;
    }
  }
  return changed ? { ...state, whatif: next } : state;
}

/**
 * Replay cursor of recording A that shows the same moment as cursor `tickB` of recording B: both are aligned on
 * the snap (pre-snap motion can make the snap ticks differ) and clamped to A's frames. A shorter play simply holds
 * its last frame.
 */
export function syncedTick(tickB, recB, recA) {
  if (!recA || !Array.isArray(recA.frames) || recA.frames.length === 0) return 0;
  const snapB = recB && recB.meta ? recB.meta.snapTick : 0;
  const t = (Number.isFinite(tickB) ? tickB : 0) - snapB + recA.meta.snapTick;
  const last = recA.frames.length - 1;
  return t < 0 ? 0 : t > last ? last : t;
}

/** Is the compare slot a run of play A on the same seed as the run on screen? */
export function compareInSync(state) {
  const wi = whatifState(state);
  const c = state.compare;
  return !!(wi.a && c && c.recording && state.sim.recording && c.play === wi.a.play && c.seed === state.sim.seed);
}

/**
 * The state the A pane's renderer sees: the SAME app state with play A in place of play B. In replay mode the
 * recording is A's run of the seed on screen and the cursor is synchronized on the snap; otherwise it is A's
 * line-up. `whatifPane: 'A'` lets overlays know which canvas they are drawing on. Pure; returns `state` itself when
 * there is no play A.
 */
export function paneState(state) {
  const wi = whatifState(state);
  if (!wi.a) return state;
  const c = state.compare;
  const replay = state.mode === 'replay' && compareInSync(state);
  const ui = state.ui.follow === 'none' ? state.ui : { ...state.ui, follow: 'none' }; // the pane mirrors the main camera
  if (replay) {
    return {
      ...state,
      whatifPane: 'A',
      play: wi.a.play,
      mode: 'replay',
      sim: { ...state.sim, recording: c.recording, result: c.result, events: c.events, play: c.play, seed: c.seed, stale: false },
      replay: { ...state.replay, tick: syncedTick(state.replay.tick, state.sim.recording, c.recording) },
      ui,
    };
  }
  return { ...state, whatifPane: 'A', play: wi.a.play, mode: 'design', ui };
}

/**
 * A read-only store facade for a second renderer: getState() is paneState(real state) (memoized per state object,
 * so selectors see stable references), subscribe() has the real store's signature. Nothing can be dispatched
 * through it.
 */
export function createPaneStore(store) {
  let lastIn = null;
  let lastOut = null;
  const map = (s) => {
    if (s !== lastIn) {
      lastIn = s;
      lastOut = paneState(s);
    }
    return lastOut;
  };
  return {
    getState: () => map(store.getState()),
    subscribe(selector, cb, opts) {
      if (typeof cb !== 'function') {
        const listener = selector; // subscribe(listener, opts): every change
        return store.subscribe((s) => listener(map(s), undefined, map(s)), cb);
      }
      return store.subscribe((s) => selector(map(s)), (v, prev, s) => cb(v, prev, map(s)), opts);
    },
    dispatch() {
      throw new Error('the comparison pane is read-only');
    },
  };
}

/** Short tone word for a paired metric from the offense's point of view: 'good' | 'bad' | 'neutral'. */
export function metricTone(m) {
  if (!m || !m.clear || !m.favors) return 'neutral';
  return m.favors === 'B' ? 'good' : 'bad';
}

/** "+8.0" / "-2.5" / "0" with the metric's digits. */
export function signed(v, digits) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '-';
  const m = Math.pow(10, digits === undefined ? 1 : digits);
  const r = Math.round(v * m) / m || 0;
  return `${r > 0 ? '+' : ''}${r.toFixed(digits === undefined ? 1 : digits)}`;
}

/** Fixed-digits number text, '-' for a missing value. */
export function fixed(v, digits) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '-';
  return (Math.round(v * Math.pow(10, digits)) / Math.pow(10, digits) || 0).toFixed(digits);
}
