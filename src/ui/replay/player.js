// GRIDIRON LAB - replay clock. Playback ONLY moves the store's replay cursor (state.replay.tick, a fractional frame
// index); the renderer turns that cursor into a picture with recording.interpolateFrame. Nothing here (or anywhere in
// replay) calls the simulation or writes to the recording, so scrubbing can never change a result.
//
//   advanceTick(tick, dtSeconds, speed, frameCount, loop, tickHz) -> { tick, ended }       (pure)
//   createReplayPlayer({ store, raf?, caf?, now? }) -> { start, stop, isRunning, destroy }
//
// The player subscribes to state.replay.playing and runs a requestAnimationFrame loop while it is true. Recordings
// are 60 Hz; at 1x the cursor advances one frame per 1/60 s of wall time whatever the display refresh rate is.

import { actions } from '../store.js';
import { frameCount } from '../../sim/recording.js';

/** Largest wall-clock step honoured per animation frame (a background tab must not fast-forward the replay). */
export const MAX_FRAME_DT = 0.1;

/**
 * Advance a replay cursor. Returns the new fractional tick and whether playback reached the end (never when looping).
 */
export function advanceTick(tick, dtSeconds, speed, frames, loop, tickHz) {
  const last = frames > 0 ? frames - 1 : 0;
  if (last === 0) return { tick: 0, ended: true };
  const hz = tickHz > 0 ? tickHz : 60;
  const dt = dtSeconds > MAX_FRAME_DT ? MAX_FRAME_DT : dtSeconds > 0 ? dtSeconds : 0;
  let t = tick + dt * hz * speed;
  if (t >= last) {
    if (loop) {
      t = (t - last) % last;
      return { tick: t, ended: false };
    }
    return { tick: last, ended: true };
  }
  return { tick: t < 0 ? 0 : t, ended: false };
}

export function createReplayPlayer(opts) {
  const store = opts.store;
  const raf = opts.raf || ((fn) => requestAnimationFrame(fn));
  const caf = opts.caf || ((id) => cancelAnimationFrame(id));
  const now = opts.now || (() => performance.now());
  let id = 0;
  let last = 0;
  let running = false;

  function frame() {
    id = 0;
    if (!running) return;
    const state = store.getState();
    const rec = state.sim.recording;
    if (!state.replay.playing || !rec || state.mode !== 'replay') {
      running = false;
      return;
    }
    const t = now();
    const dt = (t - last) / 1000;
    last = t;
    const hz = rec.meta && rec.meta.dt > 0 ? 1 / rec.meta.dt : 60;
    const out = advanceTick(state.replay.tick, dt, state.replay.speed, frameCount(rec), state.replay.loop, hz);
    store.dispatch(actions.setReplayTick(out.tick));
    if (out.ended) {
      running = false;
      store.dispatch(actions.togglePlay(false));
      return;
    }
    id = raf(frame);
  }

  function start() {
    if (running) return;
    running = true;
    last = now();
    id = raf(frame);
  }

  function stop() {
    running = false;
    if (id) caf(id);
    id = 0;
  }

  const unsub = store.subscribe((s) => s.replay.playing && s.mode === 'replay', (playing) => {
    if (playing) start();
    else stop();
  });
  if (store.getState().replay.playing && store.getState().mode === 'replay') start();

  return { start, stop, isRunning: () => running, destroy: () => { stop(); unsub(); } };
}
