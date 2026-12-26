// Shared helpers for tests/ui-playbook (playbook library, import / export, history labels, starter plays).
import { createStore, actions } from '../../src/ui/store.js';
import { createStorage } from '../../src/ui/storage.js';
import { clonePlay } from '../../src/offense/playbuilder.js';
import { runPlay } from '../../src/sim/engine.js';
import { movePlayer, moveRoutePoint, insertRoutePoint } from '../../src/ui/editor/edits.js';
import { createPlaybookController, reducePlaybook } from '../../src/ui/features/playbook/controller.js';

/** A play that went through real editor actions: moved player, reshaped route, new coverage, rating, situation, seed. */
export function editedPlay() {
  const store = createStore();
  const z = store.getState().play.offense.players.find((p) => p.id === 'Z');
  store.dispatch(actions.updatePlay((d) => { movePlayer(d, 'Z', z.align.dx, z.align.dy - 1.5, { snap: 0 }); }));
  store.dispatch(actions.updatePlay((d) => { moveRoutePoint(d, 'Z', 0, 13, 0.5, { snap: 0 }); }));
  store.dispatch(actions.updatePlay((d) => { insertRoutePoint(d, 'X', 1, { dx: 9, dy: 1 }, { snap: 0 }); }));
  store.dispatch(actions.setCoverage('tampa2'));
  store.dispatch(actions.updatePlay((d) => { d.offense.players.find((p) => p.id === 'H').attrs.spd = 97; }, { applyDefense: false }));
  store.dispatch(actions.updatePlay((d) => { d.variance.performance = 0.8; }, { applyDefense: false }));
  store.dispatch(actions.setSituation({ down: 3, distance: 7 }));
  store.dispatch(actions.setSeed(777));
  store.dispatch(actions.updatePlay((d) => { d.name = 'My edited Dagger'; }, { applyDefense: false }));
  return clonePlay(store.getState().play);
}

/** Everything a run produces that a second identical run must reproduce, as strings. */
export function simulate(play, seed) {
  const out = runPlay(clonePlay(play), { seed, record: true });
  return { result: JSON.stringify(out.result), frames: JSON.stringify(out.recording.frames), events: JSON.stringify(out.events) };
}

/** A Storage-like backend whose setItem can be made to fail (quota). */
export function fakeBackend() {
  const map = new Map();
  const b = {
    full: false,
    writes: 0,
    map,
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      if (b.full) {
        const err = new Error('quota');
        err.name = 'QuotaExceededError';
        throw err;
      }
      b.writes++;
      map.set(k, String(v));
    },
    removeItem: (k) => { map.delete(k); },
  };
  return b;
}

/** A store + controller over a fake backend, with manual timers and a manual clock. */
export function harness(opts) {
  const o = opts || {};
  const backend = o.backend || fakeBackend();
  const storage = createStorage(backend);
  const store = createStore();
  store.registerReducer('playbook/set', reducePlaybook);
  const timers = [];
  let clock = o.clock || 1000;
  const controller = createPlaybookController({
    store, storage,
    now: () => { clock += 1000; return clock; },
    setTimer: (fn) => { timers.push(fn); return timers.length; },
    clearTimer: (id) => { timers[id - 1] = null; },
  });
  const tick = () => {
    const due = timers.splice(0, timers.length);
    for (const fn of due) if (fn) fn();
  };
  return { backend, storage, store, controller, tick, pb: () => store.getState().playbook };
}

export { actions };
