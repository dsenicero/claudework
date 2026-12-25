// GRIDIRON LAB - Coaching Lab: state slice and the edit helper shared by the Lab views.
//
// state.lab = { autoRerun: bool }   (registered with store.registerReducer('lab/set'))
// The seed lock lives in state.ui.seedLock because store.js itself honours it when Run is pressed.

/** The lab's own state with defaults (state.lab is undefined until the first lab/set). */
export function labState(state) {
  const s = state && state.lab ? state.lab : null;
  return { autoRerun: s ? s.autoRerun !== false : true };
}

/** Is the seed locked? Anything but an explicit false means locked (the app's behaviour before the lab existed). */
export function seedLocked(state) {
  return !(state && state.ui && state.ui.seedLock === false);
}

/** Reducer for 'lab/set': { type: 'lab/set', patch: { autoRerun } }. Pure. */
export function reduceLabSet(state, action) {
  const cur = labState(state);
  const patch = action && action.patch && typeof action.patch === 'object' ? action.patch : {};
  const next = { autoRerun: typeof patch.autoRerun === 'boolean' ? patch.autoRerun : cur.autoRerun };
  if (state.lab && state.lab.autoRerun === next.autoRerun) return state;
  return { ...state, lab: next };
}

/** Would a lab edit made now be followed by a re-run? (a run is on screen in replay mode and auto re-run is on) */
export function shouldRerunAfterEdit(state) {
  return labState(state).autoRerun && state.mode === 'replay' && !!state.sim.recording;
}

/**
 * Edit helper for sliders and one-shot controls.
 *   change(key, mutator, opts)   apply a PlayConfig edit; successive calls with the same key share one undo step
 *   commit()                     end the gesture and, when the edit started on a replay with auto re-run on,
 *                                simulate again WITH THE SAME SEED so the only difference is the edit
 *   once(key, mutator, opts)     change + commit
 * `store` needs { getState, dispatch, actions }.
 */
export function createLabEditor(store) {
  const { getState, dispatch, actions } = store;
  let active = null;
  let rerun = false;
  function change(key, mutator, opts) {
    if (active !== key) {
      active = key;
      rerun = shouldRerunAfterEdit(getState());
    }
    const o = opts || {};
    dispatch(actions.updatePlay(mutator, { coalesce: `lab:${key}`, keepMode: rerun, applyDefense: o.applyDefense !== false }));
  }
  function commit() {
    const again = rerun;
    active = null;
    rerun = false;
    dispatch(actions.endGesture());
    if (again && getState().sim.stale) dispatch(actions.runSim({ keepSeed: true }));
  }
  return {
    change,
    commit,
    once(key, mutator, opts) {
      change(key, mutator, opts);
      commit();
    },
  };
}
