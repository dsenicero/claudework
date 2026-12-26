// GRIDIRON LAB - application store (docs/UI_GUIDE.md section 2).
//
// One plain state object, replaced (never mutated) on every change:
//
//   state = {
//     play        PlayConfig, DEEP-FROZEN. Change it only through updatePlay / setPlay / the helpers below.
//     selection   { playerId: string|null, routePointIndex: number }      (-1 = no route point)
//     mode        'design' | 'replay'
//     sim         { recording, result, events, play (the frozen snapshot that was simulated), seed, ms, runId,
//                   stale (the play changed since the run), error }
//     compare     null | { recording, result, events, play, seed, label }   (slot B of the comparison view)
//     replay      { tick (float frame index), playing, speed, loop }
//     overlays    { [overlayId]: boolean }   only ids the user touched; otherwise the overlay's defaultOn applies
//     ui          { layout:'desktop'|'mobile', panels:{left,right,bottom: bool}, bottomSize:'s'|'m'|'l',
//                   activePanel:{left,right,bottom: panelId|null}, activeSheet: tabId|null, sheetSize:'half'|'full',
//                   sheetPanel:{[tabId]: panelId}, fieldOrientation:'auto'|'right'|'up', tool:'select'|'draw',
//                   snap, showNames, follow:'none'|'ball'|'player' }
//     history     { undo: PlayConfig[], redo: PlayConfig[], gesture: string|null }
//   }
//
//   const store = createStore();
//   store.dispatch({ type: 'toggleOverlay', key: 'trails' });      // plain action -> reducer
//   store.dispatch(actions.runSim());                               // same thing through the action creators
//   store.subscribe((s) => s.replay.tick, (tick, prev, state) => { ... });
//
// Reducers are pure functions of (state, action). The only effect is `runSim`, which calls the engine with a CLONE of
// the play (a live world never shares objects with the editor) and then reduces the outcome with `simDone`.
// This module has no DOM dependency: it runs under node:test.

import { clonePlay, defaultPlay, normalizePlay, validatePlay } from '../offense/playbuilder.js';
import { buildOffense } from '../offense/offenseBuilder.js';
import { getFormation } from '../offense/formations.js';
import { getConcept } from '../offense/concepts.js';
import { applyDefense, getCoverage } from '../defense/coverages.js';
import { getPackage, defaultFrontFor } from '../defense/personnel.js';
import { runPlay as engineRunPlay } from '../sim/engine.js';
import { frameCount } from '../sim/recording.js';

export const HISTORY_LIMIT = 100;
export const SPEEDS = Object.freeze([0.1, 0.25, 0.5, 1, 2, 4]);
export const MODES = Object.freeze(['design', 'replay']);
export const QUICK_COVERAGES = Object.freeze([
  Object.freeze({ id: 'cover3', label: 'Cover 3' }),
  Object.freeze({ id: 'tampa2', label: 'Tampa 2' }),
  Object.freeze({ id: 'quarters_match', label: 'Quarters Match' }),
]);

// ---------------------------------------------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------------------------------------------

/** Recursively Object.freeze plain data (returns its argument). */
export function deepFreeze(v) {
  if (v === null || typeof v !== 'object' || Object.isFrozen(v)) return v;
  Object.freeze(v);
  if (Array.isArray(v)) for (let i = 0; i < v.length; i++) deepFreeze(v[i]);
  else {
    const keys = Object.keys(v);
    for (let i = 0; i < keys.length; i++) deepFreeze(v[keys[i]]);
  }
  return v;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function stripParens(s) {
  return String(s).replace(/\s*\(.*?\)\s*/g, ' ').trim();
}

/** "Trips Right Dagger vs Nickel Cover 3": the name a play gets while the user has not typed one. */
export function autoPlayName(play) {
  if (!play || !play.offense || !play.defense) return 'Untitled play';
  const f = getFormation(play.offense.formationId);
  const c = play.offense.conceptId ? getConcept(play.offense.conceptId) : null;
  const fName = f ? stripParens(f.name).replace(/^Shotgun\s+/i, '') : 'Custom';
  const pkg = typeof play.defense.personnel === 'string' ? stripParens(getPackage(play.defense.personnel).label) : 'Custom';
  const cov = stripParens(getCoverage(play.defense.coverageId).label);
  return `${fName} ${c ? c.name : 'Custom'} vs ${pkg} ${cov}`;
}

/** Find a player in a play by id: { player, team: 'O' | 'D', index } or null. */
export function findPlayer(play, id) {
  if (!play || id === null || id === undefined) return null;
  const off = play.offense && Array.isArray(play.offense.players) ? play.offense.players : [];
  for (let i = 0; i < off.length; i++) if (off[i].id === id) return { player: off[i], team: 'O', index: i };
  const def = play.defense && Array.isArray(play.defense.players) ? play.defense.players : [];
  for (let i = 0; i < def.length; i++) if (def[i].id === id) return { player: def[i], team: 'D', index: i };
  return null;
}

/** Is overlay `id` on? `defaultOn` is used until the user has toggled it. */
export function overlayOn(state, id, defaultOn) {
  const v = state.overlays[id];
  return v === undefined ? !!defaultOn : !!v;
}

/** Last valid replay tick of the current recording (0 without one). */
export function lastTick(state) {
  const n = frameCount(state.sim.recording);
  return n > 0 ? n - 1 : 0;
}

/** Seconds since the snap for the replay cursor (0 without a recording). */
export function replayTime(state) {
  const rec = state.sim.recording;
  if (!rec) return 0;
  return (state.replay.tick - rec.meta.snapTick) * rec.meta.dt;
}

function freezePlay(play) {
  return deepFreeze(play);
}

/** Fresh state. opts: { play?, ui? } */
export function initialState(opts) {
  const o = opts || {};
  const play = freezePlay(o.play ? normalizePlay(o.play) : defaultPlay());
  return {
    play,
    selection: { playerId: null, routePointIndex: -1 },
    mode: 'design',
    sim: { recording: null, result: null, events: [], play: null, seed: null, ms: 0, runId: 0, stale: false, error: null },
    compare: null,
    replay: { tick: 0, playing: false, speed: 1, loop: false },
    overlays: {},
    ui: {
      layout: 'desktop',
      panels: { left: true, right: true, bottom: true },
      bottomSize: 'm',
      activePanel: { left: null, right: null, bottom: null },
      activeSheet: null,
      sheetSize: 'half',
      sheetPanel: {},
      fieldOrientation: 'auto',
      tool: 'select',
      snap: true,
      showNames: false,
      follow: 'ball',
      ...(o.ui || {}),
    },
    history: { undo: [], redo: [], gesture: null },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Reducers
// ---------------------------------------------------------------------------------------------------------------

function withPlay(state, play, opts) {
  // Central place for "the play changed": undo bookkeeping, selection repair, staleness of the last simulation.
  const o = opts || {};
  let history = state.history;
  if (o.history) history = o.history;
  let selection = state.selection;
  if (selection.playerId !== null) {
    const hit = findPlayer(play, selection.playerId);
    if (!hit) selection = { playerId: null, routePointIndex: -1 };
    else if (selection.routePointIndex >= 0) {
      const n = hit.player.route && Array.isArray(hit.player.route.points) ? hit.player.route.points.length : 0;
      if (selection.routePointIndex >= n) selection = { playerId: selection.playerId, routePointIndex: -1 };
    }
  }
  const stale = state.sim.recording !== null && state.sim.play !== play;
  const sim = stale === state.sim.stale ? state.sim : { ...state.sim, stale };
  let mode = state.mode;
  let replay = state.replay;
  if (stale && mode === 'replay' && !o.keepMode) {
    mode = 'design';
    replay = replay.playing ? { ...replay, playing: false } : replay;
  }
  return { ...state, play, history, selection, sim, mode, replay };
}

function pushUndo(history, play, gesture) {
  const undo = history.undo.length >= HISTORY_LIMIT ? history.undo.slice(history.undo.length - HISTORY_LIMIT + 1) : history.undo.slice();
  undo.push(play);
  return { undo, redo: [], gesture: gesture || null };
}

function reduceUpdatePlay(state, action) {
  if (typeof action.mutator !== 'function') return state;
  const prev = state.play;
  const draft = clonePlay(prev);
  const out = action.mutator(draft);
  const next = out && typeof out === 'object' && out !== draft ? clonePlay(out) : draft;
  // The defense's alignment and assignments are a function of the offense's alignment (notes/defense.md).
  if (action.applyDefense !== false) applyDefense(next);
  // An automatic name follows the play; a name the user typed (now or earlier) is never overwritten.
  if (next.name === prev.name && prev.name === autoPlayName(prev)) next.name = autoPlayName(next);
  if (JSON.stringify(next) === JSON.stringify(prev)) return state;
  freezePlay(next);
  const coalesce = typeof action.coalesce === 'string' && action.coalesce ? action.coalesce : null;
  let history = state.history;
  if (action.checkpoint === false) {
    history = history.redo.length ? { ...history, redo: [] } : history;
  } else if (coalesce !== null && history.gesture === coalesce && history.undo.length > 0) {
    history = history.redo.length ? { ...history, redo: [] } : history; // same gesture: keep its single checkpoint
  } else {
    history = pushUndo(history, prev, coalesce);
  }
  return withPlay(state, next, { history, keepMode: !!action.keepMode });
}

function reduceSetPlay(state, action) {
  const next = freezePlay(normalizePlay(action.play));
  const history = action.keepHistory ? pushUndo(state.history, state.play, null) : { undo: [], redo: [], gesture: null };
  const s = withPlay(state, next, { history });
  return { ...s, selection: { playerId: null, routePointIndex: -1 }, mode: 'design', replay: { ...s.replay, playing: false } };
}

function reduceUndo(state) {
  const h = state.history;
  if (h.undo.length === 0) return state;
  const undo = h.undo.slice();
  const play = undo.pop();
  return withPlay(state, play, { history: { undo, redo: h.redo.concat([state.play]), gesture: null } });
}

function reduceRedo(state) {
  const h = state.history;
  if (h.redo.length === 0) return state;
  const redo = h.redo.slice();
  const play = redo.pop();
  return withPlay(state, play, { history: { undo: h.undo.concat([state.play]), redo, gesture: null } });
}

function reduceSelect(state, action) {
  const playerId = action.playerId === undefined ? state.selection.playerId : action.playerId;
  const idx = Number.isInteger(action.routePointIndex) ? action.routePointIndex : -1;
  if (playerId !== null && !findPlayer(state.mode === 'replay' && state.sim.play ? state.sim.play : state.play, playerId)) return state;
  if (playerId === state.selection.playerId && idx === state.selection.routePointIndex) return state;
  return { ...state, selection: { playerId: playerId === undefined ? null : playerId, routePointIndex: playerId === null ? -1 : idx } };
}

function reduceTick(state, tick) {
  const t = clamp(Number.isFinite(tick) ? tick : 0, 0, lastTick(state));
  return t === state.replay.tick ? state : { ...state, replay: { ...state.replay, tick: t } };
}

function reduceSetMode(state, action) {
  const mode = action.mode === 'replay' ? 'replay' : 'design';
  if (mode === state.mode) return state;
  if (mode === 'replay' && !state.sim.recording) return state;
  return {
    ...state,
    mode,
    replay: { ...state.replay, playing: false },
    ui: state.ui.tool === 'select' ? state.ui : { ...state.ui, tool: 'select' },
    history: state.history.gesture ? { ...state.history, gesture: null } : state.history,
  };
}

function reduceTogglePlay(state, action) {
  if (!state.sim.recording) return state;
  const want = typeof action.playing === 'boolean' ? action.playing : !state.replay.playing;
  if (want === state.replay.playing) return state;
  let tick = state.replay.tick;
  if (want && tick >= lastTick(state)) tick = 0; // pressing Play at the end restarts
  return { ...state, mode: 'replay', replay: { ...state.replay, playing: want, tick } };
}

function reduceSimDone(state, action) {
  const runId = state.sim.runId + 1;
  if (action.error) {
    return { ...state, sim: { ...state.sim, error: String(action.error), runId } };
  }
  const sim = {
    recording: action.recording, result: action.result, events: action.events || [], play: action.play,
    seed: action.seed, ms: action.ms || 0, runId, stale: action.play !== state.play, error: null,
  };
  const autoplay = action.autoplay !== false;
  return {
    ...state,
    sim,
    mode: action.recording ? 'replay' : state.mode,
    replay: { ...state.replay, tick: 0, playing: !!action.recording && autoplay },
    ui: state.ui.tool === 'select' ? state.ui : { ...state.ui, tool: 'select' },
    history: state.history.gesture ? { ...state.history, gesture: null } : state.history,
  };
}

function shallowMerge(a, b) {
  let changed = false;
  const keys = Object.keys(b || {});
  for (let i = 0; i < keys.length; i++) if (a[keys[i]] !== b[keys[i]]) changed = true;
  return changed ? { ...a, ...b } : a;
}

function reduceUi(state, patch) {
  const ui = shallowMerge(state.ui, patch);
  return ui === state.ui ? state : { ...state, ui };
}

const REDUCERS = {
  setPlay: reduceSetPlay,
  updatePlay: reduceUpdatePlay,
  endGesture: (s) => (s.history.gesture === null ? s : { ...s, history: { ...s.history, gesture: null } }),
  undo: reduceUndo,
  redo: reduceRedo,
  select: reduceSelect,
  setMode: reduceSetMode,
  simDone: reduceSimDone,
  setReplayTick: (s, a) => reduceTick(s, a.tick),
  stepReplay: (s, a) => {
    if (!s.sim.recording) return s;
    const base = (a.delta || 0) > 0 ? Math.floor(s.replay.tick) : Math.ceil(s.replay.tick);
    const t = reduceTick(s, base + (a.delta || 0));
    return t.replay.playing ? { ...t, replay: { ...t.replay, playing: false } } : t;
  },
  togglePlay: reduceTogglePlay,
  setSpeed: (s, a) => {
    const v = Number(a.speed);
    if (!Number.isFinite(v) || v <= 0 || v === s.replay.speed) return s;
    return { ...s, replay: { ...s.replay, speed: clamp(v, 0.05, 8) } };
  },
  setLoop: (s, a) => {
    const loop = typeof a.loop === 'boolean' ? a.loop : !s.replay.loop;
    return loop === s.replay.loop ? s : { ...s, replay: { ...s.replay, loop } };
  },
  toggleOverlay: (s, a) => {
    if (typeof a.key !== 'string' || !a.key) return s;
    const cur = s.overlays[a.key];
    const next = typeof a.value === 'boolean' ? a.value : !(cur === undefined ? !!a.defaultOn : cur);
    return cur === next ? s : { ...s, overlays: { ...s.overlays, [a.key]: next } };
  },
  setUi: (s, a) => reduceUi(s, a.patch),
  togglePanel: (s, a) => {
    if (!(a.region in s.ui.panels)) return s;
    const open = typeof a.open === 'boolean' ? a.open : !s.ui.panels[a.region];
    return open === s.ui.panels[a.region] ? s : reduceUi(s, { panels: { ...s.ui.panels, [a.region]: open } });
  },
  setActivePanel: (s, a) => {
    if (!(a.region in s.ui.activePanel)) return s;
    const patch = {};
    if (s.ui.activePanel[a.region] !== a.id) patch.activePanel = { ...s.ui.activePanel, [a.region]: a.id };
    if (a.open !== false && !s.ui.panels[a.region]) patch.panels = { ...s.ui.panels, [a.region]: true };
    return reduceUi(s, patch);
  },
  openSheet: (s, a) => {
    const patch = { activeSheet: a.tab || null };
    if (a.size === 'half' || a.size === 'full') patch.sheetSize = a.size;
    if (a.panel && a.tab) patch.sheetPanel = { ...s.ui.sheetPanel, [a.tab]: a.panel };
    return reduceUi(s, patch);
  },
  closeSheet: (s) => reduceUi(s, { activeSheet: null }),
  setCompare: (s, a) => ({ ...s, compare: a.compare || null }),
  captureCompare: (s, a) => (s.sim.recording
    ? { ...s, compare: { recording: s.sim.recording, result: s.sim.result, events: s.sim.events, play: s.sim.play, seed: s.sim.seed, label: a.label || s.sim.play.name } }
    : s),
  clearCompare: (s) => (s.compare === null ? s : { ...s, compare: null }),
};

// ---------------------------------------------------------------------------------------------------------------
// Action creators (every UI module should go through these so the action shapes live in one place)
// ---------------------------------------------------------------------------------------------------------------

export const actions = Object.freeze({
  /** Replace the whole play (import / load / reset). Clears undo history unless keepHistory. */
  setPlay: (play, opts) => ({ type: 'setPlay', play, keepHistory: !!(opts && opts.keepHistory) }),
  /**
   * Edit the play. `mutator(draft)` receives a private deep clone; mutate it in place (or return a new play).
   * opts: { checkpoint (default true), coalesce: 'gesture-key' (successive updates with the same key share ONE undo
   *         checkpoint until endGesture), applyDefense (default true), keepMode }
   */
  updatePlay: (mutator, opts) => ({ type: 'updatePlay', mutator, ...(opts || {}) }),
  endGesture: () => ({ type: 'endGesture' }),
  undo: () => ({ type: 'undo' }),
  redo: () => ({ type: 'redo' }),
  select: (playerId, routePointIndex) => ({ type: 'select', playerId, routePointIndex: routePointIndex === undefined ? -1 : routePointIndex }),
  setMode: (mode) => ({ type: 'setMode', mode }),
  /** Simulate the current play. opts: { seed?, autoplay (default true) } */
  runSim: (opts) => ({ type: 'runSim', ...(opts || {}) }),
  setReplayTick: (tick) => ({ type: 'setReplayTick', tick }),
  stepReplay: (delta) => ({ type: 'stepReplay', delta }),
  togglePlay: (playing) => ({ type: 'togglePlay', playing }),
  setSpeed: (speed) => ({ type: 'setSpeed', speed }),
  setLoop: (loop) => ({ type: 'setLoop', loop }),
  toggleOverlay: (key, value, defaultOn) => ({ type: 'toggleOverlay', key, value, defaultOn }),
  /** Switch coverage. opts.rerun: true = simulate again with the same seed (default: only when a run exists). */
  setCoverage: (coverageId, opts) => ({ type: 'setCoverage', coverageId, ...(opts || {}) }),
  /** Patch defense settings: { personnel, frontId, coverageId, disguiseId, cushion, cornerLeverage, safetyDepth, pressLevel } */
  setDefense: (patch, opts) => ({ type: 'setDefense', patch, ...(opts || {}) }),
  /** Rebuild the offense from { formationId?, personnel?, conceptId? } keeping situation, defense settings and seed. */
  setOffense: (patch) => ({ type: 'setOffense', patch }),
  setSituation: (patch) => ({ type: 'setSituation', patch }),
  setSeed: (seed) => ({ type: 'setSeed', seed }),
  newSeed: () => ({ type: 'newSeed' }),
  setUi: (patch) => ({ type: 'setUi', patch }),
  togglePanel: (region, open) => ({ type: 'togglePanel', region, open }),
  setActivePanel: (region, id) => ({ type: 'setActivePanel', region, id }),
  openSheet: (tab, size, panel) => ({ type: 'openSheet', tab, size, panel }),
  closeSheet: () => ({ type: 'closeSheet' }),
  captureCompare: (label) => ({ type: 'captureCompare', label }),
  clearCompare: () => ({ type: 'clearCompare' }),
});

// ---------------------------------------------------------------------------------------------------------------
// Play-level mutators used by the compound actions (exported: they are plain functions of a draft play)
// ---------------------------------------------------------------------------------------------------------------

/** Draft mutator: switch the coverage (alignment and assignments follow through applyDefense). */
export function mutateCoverage(draft, coverageId) {
  draft.defense.coverageId = getCoverage(coverageId).id;
}

/** Draft mutator: patch defense settings. A package change resets the front to that package's default. */
export function mutateDefense(draft, patch) {
  const d = draft.defense;
  const p = patch || {};
  if (p.personnel !== undefined && p.personnel !== d.personnel) {
    d.personnel = p.personnel;
    d.frontId = p.frontId || defaultFrontFor(p.personnel);
    delete d.alignOverrides; // hand-placed defenders belong to the old package
    d.overrides = {};
  } else if (p.frontId !== undefined) d.frontId = p.frontId;
  if (p.coverageId !== undefined) d.coverageId = getCoverage(p.coverageId).id;
  for (const k of ['disguiseId', 'cushion', 'cornerLeverage', 'safetyDepth', 'pressLevel']) if (p[k] !== undefined) d[k] = p[k];
}

/**
 * Draft mutator: rebuild the offense from formation / personnel / concept. Player cards (attributes, names) of ids that
 * survive are kept; situation, defense settings, seed, variance and params are untouched.
 */
export function mutateOffense(draft, patch) {
  const p = patch || {};
  const o = draft.offense;
  const spec = {
    formationId: p.formationId || o.formationId,
    personnel: p.personnel === undefined ? o.personnel : p.personnel,
    conceptId: p.conceptId === undefined ? (o.conceptId || 'dagger') : p.conceptId,
    ballY: draft.situation.ballY,
    losX: draft.situation.losX,
    sandbox: !!o.sandbox,
    roster: o.players,
  };
  if (!getFormation(spec.formationId)) spec.formationId = 'gun_trips_r';
  draft.offense = buildOffense(spec);
}

/** Draft mutator: patch the situation; alignments follow the ball when the hash changes. */
export function mutateSituation(draft, patch) {
  const before = draft.situation.ballY;
  Object.assign(draft.situation, patch || {});
  const norm = normalizePlay(draft);
  draft.situation = norm.situation;
  if (norm.situation.ballY !== before && draft.offense.formationId !== 'custom' && getFormation(draft.offense.formationId)) {
    // Detached splits depend on the room to each sideline: rebuild the alignment for the new spot.
    mutateOffense(draft, {});
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------------------------------------------

function sameSelected(a, b) {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
    for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
    return true;
  }
  return false;
}

/**
 * createStore({ play?, ui?, runPlay? (engine override for tests), now? () => ms, random? () => [0,1) })
 * -> { getState, dispatch, subscribe, actions, registerReducer }
 */
export function createStore(opts) {
  const o = opts || {};
  const runPlay = typeof o.runPlay === 'function' ? o.runPlay : engineRunPlay;
  const now = typeof o.now === 'function' ? o.now : () => (typeof performance !== 'undefined' && performance.now ? performance.now() : 0);
  const random = typeof o.random === 'function' ? o.random : Math.random;
  let state = initialState(o);
  const subs = [];
  const extra = {};
  let depth = 0;
  let pending = false;

  function getState() {
    return state;
  }

  function notify() {
    if (depth > 0) {
      pending = true;
      return;
    }
    depth++;
    try {
      let guard = 0;
      do {
        pending = false;
        const list = subs.slice();
        for (let i = 0; i < list.length; i++) {
          const sub = list[i];
          if (sub.dead) continue;
          const v = sub.selector ? sub.selector(state) : state;
          if (sameSelected(v, sub.last)) continue;
          const prev = sub.last;
          sub.last = v;
          sub.cb(v, prev, state);
        }
      } while (pending && ++guard < 50);
    } finally {
      depth--;
    }
  }

  function commit(next) {
    if (next === state || !next) return false;
    state = next;
    notify();
    return true;
  }

  function doRunSim(action) {
    const playRef = state.play;
    const problems = validatePlay(playRef);
    if (problems.length > 0) {
      commit(reduceSimDone(state, { error: `Cannot simulate: ${problems[0]}${problems.length > 1 ? ` (+${problems.length - 1} more)` : ''}` }));
      return null;
    }
    const seed = Number.isFinite(action.seed) ? action.seed >>> 0 : playRef.seed;
    const t0 = now();
    let out;
    try {
      out = runPlay(clonePlay(playRef), { seed, record: true });
    } catch (err) {
      commit(reduceSimDone(state, { error: `Simulation failed: ${err && err.message ? err.message : err}` }));
      return null;
    }
    commit(reduceSimDone(state, {
      recording: out.recording, result: out.result, events: out.events, play: playRef, seed, ms: now() - t0, autoplay: action.autoplay,
    }));
    return out;
  }

  function shouldRerun(action) {
    if (typeof action.rerun === 'boolean') return action.rerun;
    return state.sim.recording !== null && state.mode === 'replay';
  }

  function dispatch(action) {
    if (typeof action === 'function') return action(dispatch, getState);
    if (!action || typeof action.type !== 'string') throw new TypeError('dispatch: action needs a string type');
    switch (action.type) {
      case 'runSim':
        // Seed lock (Coaching Lab, ui.seedLock): only when it is explicitly OFF does a plain Run draw a fresh seed
        // first. An explicit action.seed, action.keepSeed and the coverage / defense re-runs always keep the seed.
        if (state.ui.seedLock === false && !Number.isFinite(action.seed) && action.keepSeed !== true) {
          const fresh = Math.floor(random() * 0xffffffff) >>> 0;
          commit(reduceUpdatePlay(state, { mutator: (d) => { d.seed = fresh; }, applyDefense: false, checkpoint: false, keepMode: true }));
        }
        return doRunSim(action);
      case 'setCoverage': {
        const rerun = shouldRerun(action);
        const id = getCoverage(action.coverageId).id;
        commit(reduceUpdatePlay(state, { mutator: (d) => mutateCoverage(d, id), keepMode: rerun }));
        return rerun ? doRunSim({ autoplay: action.autoplay }) : null;
      }
      case 'setDefense': {
        const rerun = shouldRerun(action);
        commit(reduceUpdatePlay(state, { mutator: (d) => mutateDefense(d, action.patch), keepMode: rerun, coalesce: action.coalesce }));
        return rerun ? doRunSim({ autoplay: action.autoplay }) : null;
      }
      case 'setOffense':
        commit(reduceUpdatePlay(state, { mutator: (d) => mutateOffense(d, action.patch) }));
        return null;
      case 'setSituation':
        commit(reduceUpdatePlay(state, { mutator: (d) => mutateSituation(d, action.patch), coalesce: action.coalesce }));
        return null;
      case 'setSeed': {
        const seed = Math.floor(Number(action.seed));
        if (!Number.isFinite(seed)) return null;
        commit(reduceUpdatePlay(state, { mutator: (d) => { d.seed = seed >>> 0; }, applyDefense: false, coalesce: 'seed' }));
        return null;
      }
      case 'newSeed': {
        const seed = Math.floor(random() * 0xffffffff) >>> 0;
        commit(reduceUpdatePlay(state, { mutator: (d) => { d.seed = seed; }, applyDefense: false, coalesce: 'seed' }));
        return seed;
      }
      default: {
        const r = REDUCERS[action.type] || extra[action.type];
        if (!r) throw new Error(`dispatch: unknown action type '${action.type}'`);
        commit(r(state, action));
        return null;
      }
    }
  }

  /**
   * subscribe(selector, cb) -> unsubscribe. `cb(selected, previousSelected, state)` runs after a dispatch whenever the
   * selected value changed (Object.is; arrays are compared element-wise, so a selector may return [a, b, c]).
   * subscribe(cb) listens to every state change. opts.fireNow calls cb immediately.
   */
  function subscribe(selector, cb, sopts) {
    let sel = selector;
    let fn = cb;
    let so = sopts;
    if (typeof cb !== 'function') {
      fn = selector;
      sel = null;
      so = cb;
    }
    if (typeof fn !== 'function') throw new TypeError('subscribe: callback must be a function');
    const sub = { selector: sel, cb: fn, last: sel ? sel(state) : state, dead: false };
    subs.push(sub);
    if (so && so.fireNow) fn(sub.last, undefined, state);
    return () => {
      sub.dead = true;
      const i = subs.indexOf(sub);
      if (i >= 0) subs.splice(i, 1);
    };
  }

  /** Add a pure reducer for a new action type: registerReducer('myAction', (state, action) => newState). */
  function registerReducer(type, reducer) {
    if (REDUCERS[type] || ['runSim', 'setCoverage', 'setDefense', 'setOffense', 'setSituation', 'setSeed', 'newSeed'].indexOf(type) >= 0) {
      throw new Error(`registerReducer: '${type}' is a built-in action`);
    }
    extra[type] = reducer;
  }

  return { getState, dispatch, subscribe, actions, registerReducer };
}
