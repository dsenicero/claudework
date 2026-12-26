// UI store: pure reducers, undo / redo, selection, replay cursor, overlays, compound actions and the runSim effect.
// No DOM: the store must run under plain node.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createStore, initialState, actions, deepFreeze, autoPlayName, findPlayer, overlayOn, lastTick, replayTime,
  HISTORY_LIMIT, SPEEDS, QUICK_COVERAGES, mutateCoverage, mutateOffense, mutateDefense,
} from '../../src/ui/store.js';
import { defaultPlay, clonePlay, validatePlay } from '../../src/offense/playbuilder.js';
import { runPlay } from '../../src/sim/engine.js';

const off = (s, id) => s.play.offense.players.find((p) => p.id === id);
const def = (s, id) => s.play.defense.players.find((p) => p.id === id);

/** A store whose engine is a spy around the real one. */
function spyStore(opts) {
  const calls = [];
  let clock = 0;
  const store = createStore({
    ...opts,
    now: () => (clock += 5),
    random: () => 0.5,
    runPlay: (play, o) => {
      calls.push({ play, opts: o });
      return runPlay(play, o);
    },
  });
  return { store, calls };
}

test('initial state: the Dagger demo, design mode, empty history, frozen play', () => {
  const s = createStore().getState();
  assert.equal(s.mode, 'design');
  assert.equal(s.play.offense.conceptId, 'dagger');
  assert.equal(s.play.offense.formationId, 'gun_trips_r');
  assert.equal(s.play.defense.coverageId, 'cover3');
  assert.equal(s.play.offense.players.length, 11);
  assert.equal(s.play.defense.players.length, 11);
  assert.deepEqual(s.selection, { playerId: null, routePointIndex: -1 });
  assert.deepEqual(s.replay, { tick: 0, playing: false, speed: 1, loop: false });
  assert.deepEqual(s.history, { undo: [], redo: [], gesture: null });
  assert.equal(s.sim.recording, null);
  assert.equal(s.compare, null);
  assert.deepEqual(s.overlays, {});
  assert.equal(s.ui.fieldOrientation, 'auto');
  assert.equal(s.ui.activeSheet, null);
  assert.deepEqual(s.ui.panels, { left: true, right: true, bottom: true });
  assert.ok(Object.isFrozen(s.play) && Object.isFrozen(s.play.offense.players[0].align), 'play is deep-frozen');
  assert.throws(() => { 'use strict'; s.play.offense.players[0].align.dx = 3; }, TypeError);
  assert.deepEqual(validatePlay(s.play), []);
});

test('initialState accepts a play and ui overrides', () => {
  const p = defaultPlay();
  p.name = 'Mine';
  const s = initialState({ play: p, ui: { layout: 'mobile' } });
  assert.equal(s.play.name, 'Mine');
  assert.equal(s.ui.layout, 'mobile');
  assert.equal(s.ui.snap, true);
  assert.notEqual(s.play, p, 'the caller keeps his own object');
});

test('dispatch validates actions; unknown types throw', () => {
  const store = createStore();
  assert.throws(() => store.dispatch(null), TypeError);
  assert.throws(() => store.dispatch({}), TypeError);
  assert.throws(() => store.dispatch({ type: 'nope' }), /unknown action/);
  let seen = null;
  store.dispatch((dispatch, getState) => { seen = getState().mode; });
  assert.equal(seen, 'design', 'thunks get dispatch and getState');
});

test('subscribe: selector subscriptions fire only when their slice changes', () => {
  const store = createStore();
  const ticks = [];
  const all = [];
  const arr = [];
  const off1 = store.subscribe((s) => s.replay.speed, (v, prev) => ticks.push([v, prev]));
  store.subscribe(() => all.push(1));
  store.subscribe((s) => [s.mode, s.replay.loop], (v) => arr.push(v.join('/')));
  store.dispatch(actions.toggleOverlay('routes', false));
  assert.equal(ticks.length, 0);
  assert.equal(all.length, 1);
  store.dispatch(actions.setSpeed(2));
  assert.deepEqual(ticks, [[2, 1]]);
  store.dispatch(actions.setSpeed(2));
  assert.deepEqual(ticks, [[2, 1]], 'a no-op dispatch notifies nobody');
  assert.equal(all.length, 2);
  store.dispatch(actions.setLoop(true));
  assert.deepEqual(arr, ['design/true'], 'array selectors compare element-wise');
  off1();
  store.dispatch(actions.setSpeed(4));
  assert.equal(ticks.length, 1, 'unsubscribed');
  const now = [];
  store.subscribe((s) => s.mode, (v, prev) => now.push([v, prev]), { fireNow: true });
  assert.deepEqual(now, [['design', undefined]]);
  assert.throws(() => store.subscribe(null, 'nope'), TypeError);
});

test('subscribe: a dispatch from inside a listener is delivered after the current round', () => {
  const store = createStore();
  const order = [];
  store.subscribe((s) => s.replay.speed, (v) => {
    order.push(`speed ${v}`);
    if (v === 2) store.dispatch(actions.setLoop(true));
  });
  store.subscribe((s) => s.replay.loop, (v) => order.push(`loop ${v} speed ${store.getState().replay.speed}`));
  store.dispatch(actions.setSpeed(2));
  assert.deepEqual(order, ['speed 2', 'loop true speed 2']);
});

test('updatePlay: the mutator edits a private clone; one undo checkpoint; redo cleared', () => {
  const store = createStore();
  const before = store.getState().play;
  let draftSeen = null;
  store.dispatch(actions.updatePlay((d) => {
    draftSeen = d;
    d.offense.players.find((p) => p.id === 'X').align.dy += 2;
  }));
  const s = store.getState();
  assert.notEqual(s.play, before);
  assert.notEqual(draftSeen, before);
  assert.equal(off(s, 'X').align.dy, findPlayer(before, 'X').player.align.dy + 2);
  assert.equal(findPlayer(before, 'X').player.align.dy, off({ play: before }, 'X').align.dy, 'the previous play is untouched');
  assert.equal(s.history.undo.length, 1);
  assert.equal(s.history.undo[0], before);
  assert.ok(Object.isFrozen(s.play));
  // No-op mutators change nothing.
  store.dispatch(actions.updatePlay(() => {}));
  assert.equal(store.getState(), s);
  store.dispatch({ type: 'updatePlay', mutator: 'nope' });
  assert.equal(store.getState(), s);
});

test('updatePlay re-applies the defense: defenders follow the offense they line up against', () => {
  const store = createStore();
  const cb = store.getState().play.defense.players.map((p) => ({ id: p.id, dy: p.align.dy }));
  const xDy = off(store.getState(), 'X').align.dy;
  store.dispatch(actions.updatePlay((d) => { d.offense.players.find((p) => p.id === 'X').align.dy = xDy - 6; }));
  const moved = store.getState().play.defense.players.filter((p, i) => Math.abs(p.align.dy - cb[i].dy) > 0.5);
  assert.ok(moved.length >= 1, 'at least the corner over X moved with him');
  // applyDefense: false leaves the defense exactly as it was.
  const store2 = createStore();
  const d0 = JSON.stringify(store2.getState().play.defense);
  store2.dispatch(actions.updatePlay((d) => { d.seed = 99; }, { applyDefense: false }));
  assert.equal(JSON.stringify(store2.getState().play.defense), d0);
  assert.equal(store2.getState().play.seed, 99);
});

test('updatePlay coalesce: one gesture = one undo step until endGesture', () => {
  const store = createStore();
  const start = off(store.getState(), 'Z').align.dy;
  for (let i = 1; i <= 5; i++) {
    store.dispatch(actions.updatePlay((d) => { d.offense.players.find((p) => p.id === 'Z').align.dy = start + i * 0.5; }, { coalesce: 'move:Z:1' }));
  }
  assert.equal(store.getState().history.undo.length, 1);
  assert.equal(store.getState().history.gesture, 'move:Z:1');
  store.dispatch(actions.endGesture());
  assert.equal(store.getState().history.gesture, null);
  store.dispatch(actions.updatePlay((d) => { d.offense.players.find((p) => p.id === 'Z').align.dy = start + 4; }, { coalesce: 'move:Z:1' }));
  assert.equal(store.getState().history.undo.length, 2, 'after endGesture the same key starts a new step');
  store.dispatch(actions.undo());
  assert.equal(off(store.getState(), 'Z').align.dy, start + 2.5);
  store.dispatch(actions.undo());
  assert.equal(off(store.getState(), 'Z').align.dy, start);
  // checkpoint: false records nothing.
  store.dispatch(actions.updatePlay((d) => { d.seed = 5; }, { checkpoint: false, applyDefense: false }));
  assert.equal(store.getState().history.undo.length, 0);
  assert.equal(store.getState().history.redo.length, 0, 'but a new edit still invalidates redo');
});

test('undo / redo walk the snapshots and are no-ops at the ends', () => {
  const store = createStore();
  const p0 = store.getState().play;
  store.dispatch(actions.undo());
  store.dispatch(actions.redo());
  assert.equal(store.getState().play, p0);
  store.dispatch(actions.setSeed(1));
  store.dispatch(actions.endGesture());
  const p1 = store.getState().play;
  store.dispatch(actions.setCoverage('tampa2'));
  const p2 = store.getState().play;
  assert.equal(store.getState().history.undo.length, 2);
  store.dispatch(actions.undo());
  assert.equal(store.getState().play, p1, 'undo restores the identical snapshot object');
  store.dispatch(actions.undo());
  assert.equal(store.getState().play, p0);
  assert.equal(store.getState().history.redo.length, 2);
  store.dispatch(actions.redo());
  store.dispatch(actions.redo());
  assert.equal(store.getState().play, p2);
  store.dispatch(actions.undo());
  store.dispatch(actions.setSeed(7));
  assert.equal(store.getState().history.redo.length, 0, 'a new edit clears redo');
});

test('history is capped', () => {
  const store = createStore();
  for (let i = 0; i < HISTORY_LIMIT + 20; i++) store.dispatch(actions.updatePlay((d) => { d.seed = i + 1; }, { applyDefense: false }));
  assert.equal(store.getState().history.undo.length, HISTORY_LIMIT);
});

test('select: players and route points; invalid ids are ignored; selection is repaired after edits', () => {
  const store = createStore();
  store.dispatch(actions.select('Z'));
  assert.deepEqual(store.getState().selection, { playerId: 'Z', routePointIndex: -1 });
  const s1 = store.getState();
  store.dispatch(actions.select('Z'));
  assert.equal(store.getState(), s1, 'same selection = same state');
  store.dispatch(actions.select('Z', 1));
  assert.equal(store.getState().selection.routePointIndex, 1);
  store.dispatch(actions.select('NOBODY'));
  assert.equal(store.getState().selection.playerId, 'Z');
  store.dispatch(actions.select('FS'));
  assert.equal(store.getState().selection.playerId, 'FS');
  // The selected route point disappears: the index is dropped, the player stays selected.
  store.dispatch(actions.select('Z', 1));
  store.dispatch(actions.updatePlay((d) => { d.offense.players.find((p) => p.id === 'Z').route.points.length = 1; }));
  assert.deepEqual(store.getState().selection, { playerId: 'Z', routePointIndex: -1 });
  // The selected player disappears (package change): selection cleared.
  store.dispatch(actions.select('NB'));
  assert.equal(store.getState().selection.playerId, 'NB');
  store.dispatch(actions.setDefense({ personnel: '43' }));
  assert.equal(store.getState().selection.playerId, null);
  store.dispatch(actions.select(null));
  assert.equal(store.getState().selection.playerId, null);
});

test('runSim: stores the recording, switches to replay and auto-plays', () => {
  const { store, calls } = spyStore();
  const out = store.dispatch(actions.runSim());
  const s = store.getState();
  assert.ok(out && out.recording);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].opts.seed, s.play.seed);
  assert.equal(calls[0].opts.record, true);
  assert.equal(s.mode, 'replay');
  assert.equal(s.replay.playing, true);
  assert.equal(s.replay.tick, 0);
  assert.equal(s.sim.recording, out.recording);
  assert.equal(s.sim.result, out.result);
  assert.ok(s.sim.events.length > 3);
  assert.equal(s.sim.play, s.play, 'the simulated snapshot is the frozen play that was on screen');
  assert.equal(s.sim.stale, false);
  assert.equal(s.sim.runId, 1);
  assert.equal(s.sim.seed, s.play.seed);
  assert.equal(s.sim.ms, 5);
  assert.equal(s.sim.error, null);
  assert.equal(lastTick(s), s.sim.recording.frames.length - 1);
});

test('runSim: the engine gets a CLONE - a live world never shares objects with the editor', () => {
  const { store, calls } = spyStore();
  store.dispatch(actions.runSim());
  const given = calls[0].play;
  const mine = store.getState().play;
  assert.notEqual(given, mine);
  assert.notEqual(given.offense, mine.offense);
  assert.notEqual(given.offense.players[0], mine.offense.players[0]);
  assert.notEqual(given.offense.players[0].align, mine.offense.players[0].align);
  assert.notEqual(given.defense.players[3].assignment, mine.defense.players[3].assignment);
  assert.deepEqual(JSON.parse(JSON.stringify(given)), JSON.parse(JSON.stringify(mine)));
  // Later edits do not reach the recording or the snapshot that was simulated.
  const recJson = JSON.stringify(store.getState().sim.recording);
  const simPlay = store.getState().sim.play;
  const simJson = JSON.stringify(simPlay);
  store.dispatch(actions.updatePlay((d) => { d.offense.players.find((p) => p.id === 'X').align.dy -= 3; }));
  assert.equal(JSON.stringify(store.getState().sim.recording), recJson);
  assert.equal(store.getState().sim.play, simPlay);
  assert.equal(JSON.stringify(simPlay), simJson);
});

test('runSim is deterministic: same play + seed = byte-identical recording; another seed differs', () => {
  const a = createStore();
  const b = createStore();
  a.dispatch(actions.runSim());
  b.dispatch(actions.runSim());
  assert.equal(JSON.stringify(a.getState().sim.recording), JSON.stringify(b.getState().sim.recording));
  b.dispatch(actions.runSim({ seed: 4242 }));
  assert.equal(b.getState().sim.seed, 4242);
  assert.equal(b.getState().sim.recording.meta.seed, 4242);
  assert.notEqual(JSON.stringify(a.getState().sim.recording), JSON.stringify(b.getState().sim.recording));
  assert.equal(b.getState().play.seed, a.getState().play.seed, 'a one-off seed does not edit the play');
});

test('runSim options and failures', () => {
  const { store } = spyStore();
  store.dispatch(actions.runSim({ autoplay: false }));
  assert.equal(store.getState().replay.playing, false);
  assert.equal(store.getState().mode, 'replay');
  // An engine exception is reported, not thrown; the previous run stays.
  const boom = createStore({ runPlay: () => { throw new Error('kaboom'); } });
  assert.equal(boom.dispatch(actions.runSim()), null);
  assert.match(boom.getState().sim.error, /kaboom/);
  assert.equal(boom.getState().mode, 'design');
  assert.equal(boom.getState().sim.recording, null);
  // An illegal play is refused before the engine is called.
  let called = 0;
  const bad = createStore({ runPlay: () => { called++; return {}; } });
  bad.dispatch(actions.updatePlay((d) => { d.offense.players.length = 10; }, { applyDefense: false }));
  assert.equal(bad.dispatch(actions.runSim()), null);
  assert.equal(called, 0);
  assert.match(bad.getState().sim.error, /Cannot simulate/);
});

test('editing after a run marks it stale and returns to design mode; undo back to the simulated play un-stales it', () => {
  const { store } = spyStore();
  store.dispatch(actions.runSim());
  store.dispatch(actions.updatePlay((d) => { d.offense.players.find((p) => p.id === 'Z').align.dy += 1; }));
  let s = store.getState();
  assert.equal(s.sim.stale, true);
  assert.equal(s.mode, 'design');
  assert.equal(s.replay.playing, false);
  assert.ok(s.sim.recording, 'the old recording is kept for reference');
  store.dispatch(actions.undo());
  s = store.getState();
  assert.equal(s.sim.stale, false);
  store.dispatch(actions.setMode('replay'));
  assert.equal(store.getState().mode, 'replay');
});

test('setMode: replay needs a recording; leaving replay pauses and resets the tool', () => {
  const { store } = spyStore();
  store.dispatch(actions.setMode('replay'));
  assert.equal(store.getState().mode, 'design');
  store.dispatch(actions.setUi({ tool: 'draw' }));
  store.dispatch(actions.runSim());
  assert.equal(store.getState().ui.tool, 'select', 'running leaves the draw tool');
  store.dispatch(actions.setMode('design'));
  assert.equal(store.getState().mode, 'design');
  assert.equal(store.getState().replay.playing, false);
  store.dispatch(actions.setMode('bogus'));
  assert.equal(store.getState().mode, 'design');
});

test('replay cursor: setReplayTick clamps, stepReplay pauses and moves whole ticks, togglePlay restarts at the end', () => {
  const { store } = spyStore();
  store.dispatch(actions.setReplayTick(50));
  assert.equal(store.getState().replay.tick, 0, 'no recording: stays at 0');
  store.dispatch(actions.togglePlay());
  assert.equal(store.getState().replay.playing, false);
  store.dispatch(actions.runSim());
  const last = lastTick(store.getState());
  store.dispatch(actions.setReplayTick(12.4));
  assert.equal(store.getState().replay.tick, 12.4);
  assert.ok(Math.abs(replayTime(store.getState()) - 12.4 / 60) < 1e-9);
  store.dispatch(actions.setReplayTick(1e9));
  assert.equal(store.getState().replay.tick, last);
  store.dispatch(actions.setReplayTick(-5));
  assert.equal(store.getState().replay.tick, 0);
  store.dispatch(actions.setReplayTick(NaN));
  assert.equal(store.getState().replay.tick, 0);
  store.dispatch(actions.setReplayTick(12.4));
  store.dispatch(actions.stepReplay(1));
  assert.equal(store.getState().replay.tick, 13);
  assert.equal(store.getState().replay.playing, false);
  store.dispatch(actions.setReplayTick(12.4));
  store.dispatch(actions.stepReplay(-1));
  assert.equal(store.getState().replay.tick, 12);
  store.dispatch(actions.stepReplay(-100));
  assert.equal(store.getState().replay.tick, 0);
  store.dispatch(actions.setReplayTick(last));
  store.dispatch(actions.togglePlay());
  assert.deepEqual([store.getState().replay.playing, store.getState().replay.tick], [true, 0]);
  store.dispatch(actions.togglePlay(true));
  assert.equal(store.getState().replay.playing, true);
  store.dispatch(actions.togglePlay(false));
  assert.equal(store.getState().replay.playing, false);
  // Pressing play from design mode (fresh run) goes back to the film.
  store.dispatch(actions.setMode('design'));
  store.dispatch(actions.togglePlay(true));
  assert.equal(store.getState().mode, 'replay');
});

test('setSpeed / setLoop', () => {
  const store = createStore();
  assert.deepEqual(SPEEDS.slice(), [0.1, 0.25, 0.5, 1, 2, 4]);
  for (const v of SPEEDS) {
    store.dispatch(actions.setSpeed(v));
    assert.equal(store.getState().replay.speed, v);
  }
  store.dispatch(actions.setSpeed(-1));
  store.dispatch(actions.setSpeed('x'));
  assert.equal(store.getState().replay.speed, 4);
  store.dispatch(actions.setSpeed(100));
  assert.equal(store.getState().replay.speed, 8, 'clamped');
  store.dispatch(actions.setLoop());
  assert.equal(store.getState().replay.loop, true);
  store.dispatch(actions.setLoop(false));
  assert.equal(store.getState().replay.loop, false);
});

test('toggleOverlay: explicit value, toggle from the overlay default, helper', () => {
  const store = createStore();
  assert.equal(overlayOn(store.getState(), 'zones', true), true);
  assert.equal(overlayOn(store.getState(), 'velocity', false), false);
  store.dispatch(actions.toggleOverlay('zones', undefined, true));
  assert.equal(store.getState().overlays.zones, false, 'first toggle of a default-on overlay turns it off');
  store.dispatch(actions.toggleOverlay('zones'));
  assert.equal(store.getState().overlays.zones, true);
  store.dispatch(actions.toggleOverlay('velocity', true));
  assert.equal(overlayOn(store.getState(), 'velocity', false), true);
  const s = store.getState();
  store.dispatch(actions.toggleOverlay('velocity', true));
  assert.equal(store.getState(), s);
  store.dispatch(actions.toggleOverlay(''));
  assert.equal(store.getState(), s);
});

test('setCoverage re-applies the defense (alignment + assignments) with an undo checkpoint', () => {
  const store = createStore();
  const before = store.getState().play;
  const ret = store.dispatch(actions.setCoverage('tampa2'));
  const s = store.getState();
  assert.equal(ret, null, 'no recording yet: no re-run');
  assert.equal(s.play.defense.coverageId, 'tampa2');
  const zones = s.play.defense.players.map((p) => p.assignment && (p.assignment.zone || p.assignment.type));
  assert.ok(zones.includes('tampa_middle'), `Tampa 2 middle runner assigned (${zones.join(',')})`);
  assert.equal(zones.filter((z) => z === 'deep_half_L' || z === 'deep_half_R').length, 2);
  assert.notDeepEqual(s.play.defense.players.map((p) => p.align), before.defense.players.map((p) => p.align));
  assert.equal(s.history.undo.length, 1);
  assert.match(s.play.name, /Tampa 2/, 'the automatic play name follows');
  assert.equal(s.mode, 'design');
  store.dispatch(actions.undo());
  assert.equal(store.getState().play, before);
  // Loose spellings resolve through the coverage library.
  store.dispatch(actions.setCoverage('Quarters'));
  assert.equal(store.getState().play.defense.coverageId, 'quarters_match');
  for (const q of QUICK_COVERAGES) {
    store.dispatch(actions.setCoverage(q.id));
    assert.equal(store.getState().play.defense.coverageId, q.id);
    assert.deepEqual(validatePlay(store.getState().play), []);
  }
});

test('setCoverage re-runs the same seed while watching a replay (and on request)', () => {
  const { store, calls } = spyStore();
  store.dispatch(actions.runSim());
  const seed = store.getState().sim.seed;
  const first = JSON.stringify(store.getState().sim.result);
  const out = store.dispatch(actions.setCoverage('tampa2'));
  let s = store.getState();
  assert.ok(out && out.recording, 'auto re-run in replay mode');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].opts.seed, seed);
  assert.equal(calls[1].play.defense.coverageId, 'tampa2');
  assert.equal(s.mode, 'replay');
  assert.equal(s.sim.stale, false);
  assert.equal(s.sim.runId, 2);
  assert.equal(s.sim.play.defense.coverageId, 'tampa2');
  assert.equal(s.replay.tick, 0);
  assert.equal(s.sim.recording.statics.assignments.MIKE.zone, 'tampa_middle');
  // rerun: false only edits.
  store.dispatch(actions.setCoverage('cover3', { rerun: false }));
  s = store.getState();
  assert.equal(calls.length, 2);
  assert.equal(s.sim.stale, true);
  assert.equal(s.mode, 'design');
  // rerun: true from design mode (the one-tap buttons).
  store.dispatch(actions.setCoverage('quarters_match', { rerun: true }));
  assert.equal(calls.length, 3);
  assert.equal(store.getState().mode, 'replay');
  assert.equal(calls[2].opts.seed, seed);
  // Back on Cover 3 with the same seed the result is the first one again.
  store.dispatch(actions.setCoverage('cover3', { rerun: true }));
  assert.equal(JSON.stringify(store.getState().sim.result), first);
});

test('setOffense rebuilds formation / personnel / concept and keeps situation, defense call, seed and player cards', () => {
  const store = createStore();
  store.dispatch(actions.setSituation({ down: 3, distance: 7, losX: 60 }));
  store.dispatch(actions.setCoverage('cover2'));
  store.dispatch(actions.updatePlay((d) => { d.offense.players.find((p) => p.id === 'Z').attrs.spd = 99; d.seed = 321; }, { applyDefense: false }));
  const sit = JSON.stringify(store.getState().play.situation);
  store.dispatch(actions.setOffense({ conceptId: 'mesh' }));
  let s = store.getState();
  assert.equal(s.play.offense.conceptId, 'mesh');
  assert.equal(s.play.offense.formationId, 'gun_trips_r');
  assert.equal(JSON.stringify(s.play.situation), sit);
  assert.equal(s.play.defense.coverageId, 'cover2');
  assert.equal(s.play.seed, 321);
  assert.equal(off(s, 'Z').attrs.spd, 99, 'player cards survive a rebuild');
  assert.match(s.play.name, /Mesh/);
  assert.deepEqual(validatePlay(s.play), []);
  store.dispatch(actions.setOffense({ formationId: 'gun_2x2' }));
  s = store.getState();
  assert.equal(s.play.offense.formationId, 'gun_2x2');
  assert.equal(s.play.offense.conceptId, 'mesh');
  assert.equal(s.play.offense.players.length, 11);
  assert.equal(s.play.defense.players.length, 11);
  assert.deepEqual(validatePlay(s.play), []);
  store.dispatch(actions.setOffense({ formationId: 'not_a_formation' }));
  assert.equal(store.getState().play.offense.formationId, 'gun_trips_r', 'unknown formation falls back');
  assert.ok(store.getState().history.undo.length >= 5);
});

test('setDefense: package change resets the front and hand-placed defenders; technique sliders coalesce', () => {
  const store = createStore();
  store.dispatch(actions.updatePlay((d) => { d.defense.alignOverrides = { FS: { dx: 20, dy: 0 } }; }));
  assert.equal(def(store.getState(), 'FS').align.dx, 20, 'alignOverrides place the defender');
  store.dispatch(actions.setDefense({ personnel: 'dime' }));
  let s = store.getState();
  assert.equal(s.play.defense.personnel, 'dime');
  assert.equal(s.play.defense.alignOverrides, undefined);
  assert.equal(s.play.defense.players.length, 11);
  assert.deepEqual(validatePlay(s.play), []);
  const n = s.history.undo.length;
  for (const v of [5, 5.5, 6, 6.5]) store.dispatch(actions.setDefense({ cushion: v }, { coalesce: 'def-cushion', rerun: false }));
  s = store.getState();
  assert.equal(s.play.defense.cushion, 6.5);
  assert.equal(s.history.undo.length, n + 1);
});

test('setSituation normalises, and the alignment follows the ball to a hash', () => {
  const store = createStore();
  const x0 = off(store.getState(), 'X').align.dy;
  store.dispatch(actions.setSituation({ ballY: 'L' }));
  const s = store.getState();
  assert.ok(Math.abs(s.play.situation.ballY - 29.75) < 0.01);
  assert.notEqual(off(s, 'X').align.dy, x0, 'splits are rebuilt for the new spot');
  for (const p of [...s.play.offense.players, ...s.play.defense.players]) {
    const y = s.play.situation.ballY + p.align.dy;
    assert.ok(y > 0 && y < 53.34, `${p.id} is in bounds (${y.toFixed(1)})`);
  }
  assert.deepEqual(validatePlay(s.play), []);
});

test('seed actions', () => {
  const store = createStore({ random: () => 0.25 });
  store.dispatch(actions.setSeed(42.9));
  assert.equal(store.getState().play.seed, 42);
  store.dispatch(actions.setSeed('abc'));
  assert.equal(store.getState().play.seed, 42);
  const v = store.dispatch(actions.newSeed());
  assert.equal(v, Math.floor(0.25 * 0xffffffff) >>> 0);
  assert.equal(store.getState().play.seed, v);
  assert.equal(store.getState().history.undo.length, 1, 'seed changes share one checkpoint');
});

test('setPlay replaces the play, clears history / selection and normalises the input', () => {
  const store = createStore();
  store.dispatch(actions.setSeed(9));
  store.dispatch(actions.select('Z'));
  const p = clonePlay(defaultPlay());
  p.name = 'Loaded';
  delete p.variance;
  store.dispatch(actions.setPlay(p));
  let s = store.getState();
  assert.equal(s.play.name, 'Loaded');
  assert.ok(s.play.variance, 'normalizePlay filled the missing block');
  assert.deepEqual(s.history, { undo: [], redo: [], gesture: null });
  assert.equal(s.selection.playerId, null);
  assert.equal(s.mode, 'design');
  store.dispatch(actions.setPlay(defaultPlay(), { keepHistory: true }));
  s = store.getState();
  assert.equal(s.history.undo.length, 1);
  store.dispatch(actions.undo());
  assert.equal(store.getState().play.name, 'Loaded');
});

test('ui actions: panels, active panels, sheets, generic patch', () => {
  const store = createStore();
  store.dispatch(actions.togglePanel('left'));
  assert.equal(store.getState().ui.panels.left, false);
  store.dispatch(actions.togglePanel('left', true));
  assert.equal(store.getState().ui.panels.left, true);
  store.dispatch(actions.togglePanel('nowhere'));
  store.dispatch(actions.togglePanel('bottom', false));
  store.dispatch(actions.setActivePanel('bottom', 'summary'));
  assert.equal(store.getState().ui.activePanel.bottom, 'summary');
  assert.equal(store.getState().ui.panels.bottom, true, 'choosing a panel opens its region');
  store.dispatch(actions.openSheet('defense', 'half'));
  assert.deepEqual([store.getState().ui.activeSheet, store.getState().ui.sheetSize], ['defense', 'half']);
  store.dispatch(actions.openSheet('defense', 'full'));
  assert.equal(store.getState().ui.sheetSize, 'full');
  store.dispatch(actions.openSheet('players', undefined, 'roster'));
  assert.equal(store.getState().ui.sheetPanel.players, 'roster');
  assert.equal(store.getState().ui.sheetSize, 'full', 'size is kept when not given');
  store.dispatch(actions.closeSheet());
  assert.equal(store.getState().ui.activeSheet, null);
  const s = store.getState();
  store.dispatch(actions.setUi({ snap: true }));
  assert.equal(store.getState(), s, 'a patch that changes nothing is a no-op');
  store.dispatch(actions.setUi({ fieldOrientation: 'up', follow: 'none' }));
  assert.equal(store.getState().ui.fieldOrientation, 'up');
  assert.equal(store.getState().ui.follow, 'none');
});

test('compare slot B: capture, clear', () => {
  const { store } = spyStore();
  store.dispatch(actions.captureCompare('A'));
  assert.equal(store.getState().compare, null, 'nothing to capture before a run');
  store.dispatch(actions.runSim());
  store.dispatch(actions.captureCompare('Cover 3'));
  const c = store.getState().compare;
  assert.equal(c.label, 'Cover 3');
  assert.equal(c.recording, store.getState().sim.recording);
  store.dispatch(actions.setCoverage('tampa2'));
  assert.equal(store.getState().compare.recording, c.recording, 'slot B keeps the earlier run');
  assert.notEqual(store.getState().sim.recording, c.recording);
  store.dispatch(actions.clearCompare());
  assert.equal(store.getState().compare, null);
});

test('registerReducer adds an action without touching the built-ins', () => {
  const store = createStore();
  store.registerReducer('setNote', (s, a) => ({ ...s, ui: { ...s.ui, note: a.note } }));
  store.dispatch({ type: 'setNote', note: 'hi' });
  assert.equal(store.getState().ui.note, 'hi');
  assert.throws(() => store.registerReducer('undo', (s) => s), /built-in/);
  assert.throws(() => store.registerReducer('runSim', (s) => s), /built-in/);
});

test('helpers: deepFreeze, autoPlayName, findPlayer, draft mutators', () => {
  const o = deepFreeze({ a: [{ b: 1 }], c: null });
  assert.ok(Object.isFrozen(o.a[0]));
  const play = defaultPlay();
  assert.equal(autoPlayName(play), 'Trips Right Dagger vs Nickel Cover 3');
  assert.equal(autoPlayName(null), 'Untitled play');
  assert.deepEqual([findPlayer(play, 'QB').team, findPlayer(play, 'FS').team, findPlayer(play, 'ZZ')], ['O', 'D', null]);
  mutateCoverage(play, 'tampa 2');
  assert.equal(play.defense.coverageId, 'tampa2');
  mutateDefense(play, { cushion: 3, pressLevel: 1 });
  assert.deepEqual([play.defense.cushion, play.defense.pressLevel], [3, 1]);
  mutateOffense(play, { conceptId: 'four_verticals' });
  assert.equal(play.offense.conceptId, 'four_verticals');
  // A user-typed name is never overwritten by the automatic one.
  const store = createStore();
  store.dispatch(actions.updatePlay((d) => { d.name = 'My shot play'; }, { applyDefense: false }));
  store.dispatch(actions.setCoverage('cover1'));
  assert.equal(store.getState().play.name, 'My shot play');
});
