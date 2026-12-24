// Replay: the clock, the rAF-driven player, display frames decoded from a real recording, scrubber markers.
// Playback must only READ the recording.
import test from 'node:test';
import assert from 'node:assert/strict';

import { advanceTick, createReplayPlayer, MAX_FRAME_DT } from '../../src/ui/replay/player.js';
import { eventMarkers, MARKER_TYPES } from '../../src/ui/replay/transport.js';
import { createStore, actions, lastTick, deepFreeze } from '../../src/ui/store.js';
import { createFrame, designFrame, replayFrame, framePlayer, createAssignmentTracker, playAssignments } from '../../src/ui/renderer/frame.js';
import { defaultPlay } from '../../src/offense/playbuilder.js';
import { runPlay } from '../../src/sim/engine.js';
import { frameAt, assignmentsAt } from '../../src/sim/recording.js';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ~ ${b}`);

/** Manual requestAnimationFrame + clock. */
function fakeRaf() {
  let t = 0;
  let next = 1;
  const queue = new Map();
  return {
    raf: (fn) => { queue.set(next, fn); return next++; },
    caf: (id) => queue.delete(id),
    now: () => t,
    pending: () => queue.size,
    /** Advance the clock by ms and run the callbacks that were pending. */
    frame(ms) {
      t += ms;
      const fns = Array.from(queue.values());
      queue.clear();
      for (const fn of fns) fn(t);
    },
  };
}

test('advanceTick: wall time x speed at 60 Hz, clamped at the end, wraps when looping', () => {
  near(advanceTick(10, 1 / 60, 1, 200, false, 60).tick, 11);
  near(advanceTick(10, 0.05, 1, 200, false, 60).tick, 13);
  near(advanceTick(10, 0.05, 0.1, 200, false, 60).tick, 10.3);
  near(advanceTick(10, 0.05, 4, 200, false, 60).tick, 22);
  near(advanceTick(10, 1 / 120, 0.25, 200, false, 60).tick, 10.125, 1e-9);
  assert.deepEqual(advanceTick(198, 0.05, 1, 200, false, 60), { tick: 199, ended: true });
  const loop = advanceTick(198, 0.05, 1, 200, true, 60);
  assert.equal(loop.ended, false);
  near(loop.tick, 2);
  // A background tab must not fast-forward: at most MAX_FRAME_DT of wall time per frame.
  near(advanceTick(0, 5, 1, 2000, false, 60).tick, MAX_FRAME_DT * 60);
  near(advanceTick(7, -1, 1, 200, false, 60).tick, 7);
  assert.deepEqual(advanceTick(0, 0.1, 1, 1, false, 60), { tick: 0, ended: true });
  assert.deepEqual(advanceTick(0, 0.1, 1, 0, true, 60), { tick: 0, ended: true });
  near(advanceTick(10, 0.05, 1, 200, false, 0).tick, 13, 1e-9);
});

test('replay player: auto-plays after runSim in real time, pauses, resumes, stops at the end', () => {
  const store = createStore();
  const clock = fakeRaf();
  const player = createReplayPlayer({ store, raf: clock.raf, caf: clock.caf, now: clock.now });
  assert.equal(player.isRunning(), false);
  store.dispatch(actions.runSim());
  assert.equal(player.isRunning(), true, 'runSim switches to replay and playback starts by itself');
  const rec = store.getState().sim.recording;
  const json = JSON.stringify(rec);
  for (let i = 0; i < 30; i++) clock.frame(1000 / 60);
  near(store.getState().replay.tick, 30, 1e-6);
  // 120 Hz display: same real-time speed.
  for (let i = 0; i < 24; i++) clock.frame(1000 / 120);
  near(store.getState().replay.tick, 42, 1e-6);
  store.dispatch(actions.setSpeed(0.25));
  for (let i = 0; i < 8; i++) clock.frame(1000 / 60);
  near(store.getState().replay.tick, 44, 1e-6);
  store.dispatch(actions.togglePlay(false));
  assert.equal(player.isRunning(), false);
  assert.equal(clock.pending(), 0, 'no animation frame is requested while paused');
  const paused = store.getState().replay.tick;
  clock.frame(500);
  assert.equal(store.getState().replay.tick, paused);
  store.dispatch(actions.togglePlay(true));
  clock.frame(1000 / 60);
  assert.ok(store.getState().replay.tick > paused && store.getState().replay.tick < paused + 1, 'the pause is not counted as elapsed time');
  store.dispatch(actions.setSpeed(4));
  for (let i = 0; i < 400 && store.getState().replay.playing; i++) clock.frame(1000 / 60);
  assert.equal(store.getState().replay.tick, lastTick(store.getState()));
  assert.equal(store.getState().replay.playing, false);
  assert.equal(player.isRunning(), false);
  assert.equal(JSON.stringify(rec), json, 'playback never writes to the recording');
  player.destroy();
});

test('replay player: loop wraps, Edit (design mode) stops playback, destroy unsubscribes', () => {
  const store = createStore();
  const clock = fakeRaf();
  const player = createReplayPlayer({ store, raf: clock.raf, caf: clock.caf, now: clock.now });
  store.dispatch(actions.runSim());
  store.dispatch(actions.setLoop(true));
  store.dispatch(actions.setSpeed(4));
  const last = lastTick(store.getState());
  let wrapped = false;
  let prev = 0;
  for (let i = 0; i < Math.ceil(last / 4) + 20; i++) {
    clock.frame(1000 / 60);
    const t = store.getState().replay.tick;
    if (t < prev) wrapped = true;
    prev = t;
  }
  assert.ok(wrapped, 'the cursor wrapped to the start');
  assert.equal(store.getState().replay.playing, true);
  store.dispatch(actions.setMode('design'));
  assert.equal(player.isRunning(), false);
  clock.frame(100);
  assert.equal(clock.pending(), 0);
  player.destroy();
  store.dispatch(actions.setMode('replay'));
  store.dispatch(actions.togglePlay(true));
  assert.equal(player.isRunning(), false, 'a destroyed player ignores the store');
});

test('replay on a deep-frozen recording: stepping, scrubbing and frame decoding never mutate it', () => {
  const out = runPlay(defaultPlay(), { seed: 12345, record: true });
  const rec = deepFreeze(out.recording);
  const store = createStore({ runPlay: () => ({ recording: rec, result: rec.result, events: rec.events }) });
  store.dispatch(actions.runSim({ autoplay: false }));
  const f = createFrame();
  const tracker = createAssignmentTracker();
  const last = rec.frames.length - 1;
  for (const t of [0, 0.5, 17.25, last / 2, last - 0.01, last, last + 50, -3]) {
    store.dispatch(actions.setReplayTick(t));
    const tick = store.getState().replay.tick;
    assert.ok(tick >= 0 && tick <= last);
    assert.ok(replayFrame(rec, tick, f));
    tracker.at(rec, tick);
  }
  store.dispatch(actions.stepReplay(1));
  store.dispatch(actions.stepReplay(-1));
  assert.ok(Object.isFrozen(rec.frames[3].p));
});

test('replayFrame decodes all 22 players and the ball, interpolating between stored frames', () => {
  const play = defaultPlay();
  const rec = runPlay(play, { seed: 12345, record: true }).recording;
  const f = createFrame();
  assert.equal(replayFrame(rec, 40, f), f);
  assert.equal(f.source, 'replay');
  assert.equal(f.players.length, 22);
  assert.equal(f.index, 40);
  const raw = frameAt(rec, 40);
  const stride = rec.meta.stride;
  for (let i = 0; i < 22; i++) {
    const p = f.players[i];
    assert.equal(p.idx, i);
    assert.equal(p.id, rec.meta.playerIds[i]);
    assert.equal(p.team, i < 11 ? 'O' : 'D');
    assert.equal(p.x, raw.p[i * stride]);
    assert.equal(p.y, raw.p[i * stride + 1]);
    near(p.speed, Math.hypot(raw.p[i * stride + 2], raw.p[i * stride + 3]), 1e-9);
    assert.equal(typeof p.state, 'string');
    assert.ok(p.label && p.pos);
  }
  near(f.t, (40 - rec.meta.snapTick) * rec.meta.dt, 1e-3);
  // Half-way between two frames the receiver is half-way between his two recorded spots.
  const zi = rec.meta.playerIds.indexOf('Z');
  const a = frameAt(rec, 60).p;
  const b = frameAt(rec, 61).p;
  replayFrame(rec, 60.5, f);
  near(framePlayer(f, 'Z').x, (a[zi * stride] + b[zi * stride]) / 2, 2e-3);
  near(framePlayer(f, 'Z').y, (a[zi * stride + 1] + b[zi * stride + 1]) / 2, 2e-3);
  assert.equal(framePlayer(f, 'NOPE'), null);
  // The ball: held by the QB early, in the air later with height above the turf.
  replayFrame(rec, 30, f);
  assert.equal(typeof f.ball.state, 'string');
  const throwEv = rec.events.find((e) => e.type === 'throw_release');
  if (throwEv) {
    replayFrame(rec, throwEv.tick + 6, f);
    assert.equal(f.ball.state, 'air');
    assert.ok(f.ball.z > 0.3, `ball height ${f.ball.z}`);
    assert.ok(Number.isFinite(f.ball.heading));
  }
  // The frame object is reused: no per-draw allocation of player objects.
  const p0 = f.players[0];
  replayFrame(rec, 10, f);
  assert.equal(f.players[0], p0);
  assert.equal(replayFrame({ meta: rec.meta, frames: [], statics: rec.statics }, 0, f), null);
});

test('designFrame lines up 22 players from the PlayConfig without touching it', () => {
  const play = deepFreeze(defaultPlay());
  const f = designFrame(play);
  assert.equal(f.source, 'design');
  assert.equal(f.players.length, 22);
  const z = play.offense.players.find((p) => p.id === 'Z');
  const fz = framePlayer(f, 'Z');
  assert.deepEqual([fz.x, fz.y, fz.team, fz.heading], [play.situation.losX + z.align.dx, play.situation.ballY + z.align.dy, 'O', 0]);
  const fs = framePlayer(f, 'FS');
  assert.equal(fs.team, 'D');
  assert.equal(fs.heading, Math.PI, 'defenders face the offense');
  assert.deepEqual([f.ball.x, f.ball.y, f.ball.z], [play.situation.losX, play.situation.ballY, 0]);
  assert.deepEqual(f.players.map((p) => p.idx), Array.from({ length: 22 }, (_, i) => i));
  // Matches the engine's tick-0 picture (same player order, same spots) to recording precision.
  const rec = runPlay(play, { seed: 1, record: true }).recording;
  assert.deepEqual(f.players.map((p) => p.id), rec.meta.playerIds);
  const r0 = replayFrame(rec, 0);
  for (let i = 0; i < 22; i++) {
    near(f.players[i].x, r0.players[i].x, 0.6);
    near(f.players[i].y, r0.players[i].y, 0.6);
  }
});

test('assignment tracker follows mid-play assignment changes exactly like recording.assignmentsAt', () => {
  const play = defaultPlay();
  play.defense.coverageId = 'quarters_match';
  const store = createStore({ play });
  store.dispatch(actions.setCoverage('quarters_match'));
  const rec = runPlay(JSON.parse(JSON.stringify(store.getState().play)), { seed: 77, record: true }).recording;
  const tracker = createAssignmentTracker();
  const last = rec.frames.length - 1;
  for (const t of [0, 10, 45.5, 90, last, 30, 0]) {
    assert.deepEqual(tracker.at(rec, t), assignmentsAt(rec, Math.floor(t)), `tick ${t}`);
  }
  assert.equal(tracker.at(rec, 5), tracker.at(rec, 5), 'cached between frames with no change');
  const d = playAssignments(store.getState().play);
  assert.deepEqual(Object.keys(d).sort(), store.getState().play.defense.players.map((p) => p.id).sort());
});

test('scrubber markers: snap, throw and catch are marked at their tick position', () => {
  // Whatever the outcome of a given seed is today, some seed throws the ball: use the first one that does.
  let rec = null;
  for (let seed = 1; seed <= 40 && !rec; seed++) {
    const r = runPlay(defaultPlay(), { seed, record: true }).recording;
    if (r.events.some((e) => e.type === 'throw_release')) rec = r;
  }
  assert.ok(rec, 'a seed in 1..40 produces a throw');
  const m = eventMarkers(rec);
  const types = m.map((x) => x.type);
  assert.ok(types.includes('snap'));
  assert.ok(types.includes('throw_release'), `markers: ${types.join(',')}`);
  assert.equal(types.includes('catch'), rec.events.some((e) => e.type === 'catch'));
  const thrown = rec.events.find((e) => e.type === 'throw_release');
  assert.equal(m.find((x) => x.type === 'throw_release').tick, thrown.tick);
  for (const x of m) {
    assert.ok(x.pos >= 0 && x.pos <= 1);
    near(x.pos, x.tick / (rec.frames.length - 1), 1e-9);
    assert.ok(MARKER_TYPES[x.type] === x.tone);
    assert.match(x.label, /\d\.\d\ds$/);
  }
  assert.equal(m.filter((x) => x.type === 'pressure').length <= 1, true);
  assert.deepEqual(eventMarkers(null), []);
});
