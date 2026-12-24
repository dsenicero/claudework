import { test } from 'node:test';
import assert from 'node:assert/strict';

import { DT } from '../../src/core/constants.js';
import {
  init, record, observe, observeAt, extrapolate, inVisionCone, canSee, perceive, gazeAngle, reactionTicks,
  ticksSinceSnap, ballReleased, releasePerceived, ballObservation,
  MIN_HISTORY_TICKS, DEFAULT_FOV_HALF_ANGLE, BALL_STATES,
} from '../../src/sim/perception.js';
import { ratedPlayer, makeWorld, makeFullWorld, advanceTick } from './helpers.js';

const QUIET = { perceptionNoise: 0 };

/** Target (idx 0, offense) moves so that at tick T: x = 10 + T, y = 20 - 0.5 T, vx = T, vy = -T. */
function scriptTarget(world) {
  const t = world.tick;
  const p = world.players[0];
  p.x = 10 + t;
  p.y = 20 - 0.5 * t;
  p.vx = t;
  p.vy = -t;
}

/** Engine-like loop: record at the start of each tick, then the "brain" callback, then advance. */
function runTicks(world, n, onTick) {
  for (let i = 0; i < n; i++) {
    scriptTarget(world);
    record(world);
    if (onTick) onTick(world);
    advanceTick(world);
  }
}

function twoPlayerWorld(reaObserver = 50, params = QUIET) {
  const target = ratedPlayer(50, {}, { idx: 0, team: 'O', id: 'X' });
  const observer = ratedPlayer(50, { rea: reaObserver }, { idx: 1, team: 'D', id: 'CB1', x: 40 });
  const w = makeWorld([target, observer], { params });
  scriptTarget(w);
  init(w);
  return w;
}

test('init builds a typed-array history of at least 90 ticks sized from params', () => {
  const w = makeFullWorld();
  const h = init(w);
  assert.equal(w.hist, h);
  assert.ok(h.n >= MIN_HISTORY_TICKS);
  assert.equal(h.n, 92); // 1.5 s default -> 90 ticks + 2
  assert.ok(h.px instanceof Float64Array);
  assert.equal(h.px.length, h.n * 22);
  assert.equal(h.qbIdx, 0);
  const big = makeFullWorld({ params: { perceptionHistorySec: 3 } });
  assert.equal(init(big).n, 182);
  const small = makeFullWorld({ params: { perceptionHistorySec: 0.5 } });
  assert.equal(init(small).n, 92);
});

test('history is excluded from JSON so world snapshots / recordings stay deterministic', () => {
  const w = makeFullWorld();
  init(w);
  record(w);
  const parsed = JSON.parse(JSON.stringify(w));
  assert.equal('hist' in parsed, false);
  assert.equal(JSON.stringify({ hist: w.hist }), '{}');
});

test('observe() returns the state exactly k = round(reactionTime / DT) ticks old', () => {
  for (const rea of [10, 50, 75, 99]) {
    const w = twoPlayerWorld(rea);
    const obsP = w.players[1];
    const k = Math.round(obsP.d.reactionTime / DT);
    assert.equal(reactionTicks(obsP), k);
    assert.ok(k >= 1);
    const out = { x: 0, y: 0, vx: 0, vy: 0, age: 0 };
    let checked = 0;
    runTicks(w, 80, (world) => {
      if (world.tick < k) return;
      observe(world, 1, 0, out);
      const past = world.tick - k;
      assert.equal(out.x, 10 + past);
      assert.equal(out.y, 20 - 0.5 * past);
      assert.equal(out.vx, past);
      assert.equal(out.vy, -past);
      assert.equal(out.ticks, k);
      assert.ok(Math.abs(out.age - k * DT) < 1e-12);
      checked++;
    });
    assert.ok(checked > 40);
  }
});

test('extra delay adds whole ticks; observeAt reads an explicit delay', () => {
  const w = twoPlayerWorld(50);
  const k = reactionTicks(w.players[1]);
  const out = {};
  runTicks(w, 70);
  scriptTarget(w);
  record(w); // tick 70
  observe(w, 1, 0, out, 7);
  assert.equal(out.x, 10 + 70 - k - 7);
  assert.equal(out.ticks, k + 7);
  observe(w, 1, 0, out, 2.4); // rounded
  assert.equal(out.x, 10 + 70 - k - 2);
  observe(w, 1, 0, out, -5); // negative extra ignored
  assert.equal(out.x, 10 + 70 - k);
  observeAt(w, 0, 13, out);
  assert.equal(out.x, 10 + 70 - 13);
  assert.equal(out.vy, -(70 - 13));
  assert.ok(Math.abs(out.age - 13 * DT) < 1e-12);
});

test('faster reaction = fresher data', () => {
  const slow = twoPlayerWorld(20);
  const fast = twoPlayerWorld(95);
  const a = {};
  const b = {};
  runTicks(slow, 60);
  runTicks(fast, 60);
  scriptTarget(slow);
  scriptTarget(fast);
  record(slow);
  record(fast);
  observe(slow, 1, 0, a);
  observe(fast, 1, 0, b);
  assert.ok(b.age < a.age);
  assert.ok(b.x > a.x, 'the quicker observer sees the target further along');
  assert.ok(60 - b.x + 10 < 60 - a.x + 10);
});

test('never newer than the current tick minus one', () => {
  const w = twoPlayerWorld(50);
  const out = {};
  runTicks(w, 50);
  scriptTarget(w);
  record(w); // tick 50
  for (const delay of [0, -3, 0.2, NaN, undefined]) {
    observeAt(w, 0, delay, out);
    assert.equal(out.x, 10 + 49, `delay ${delay}`);
    assert.equal(out.ticks, 1);
  }
  // even if a hyper-quick observer had a reaction time below one tick
  w.players[1].d.reactionTime = 0.001;
  observe(w, 1, 0, out);
  assert.equal(out.x, 10 + 49);
  // if this tick has not been recorded yet, the newest sample is already one tick old and is used as is
  advanceTick(w); // tick 51, no record
  observeAt(w, 0, 1, out);
  assert.equal(out.x, 10 + 50);
  assert.equal(out.ticks, 1);
  observeAt(w, 0, 3, out);
  assert.equal(out.x, 10 + 48);
});

test('history warm-up: at tick 0 every observation is the initial (pre-snap) state', () => {
  const w = twoPlayerWorld(50);
  const out = {};
  record(w); // engine step 1 at tick 0
  observe(w, 1, 0, out);
  assert.equal(out.x, 10);
  assert.equal(out.y, 20);
  assert.equal(out.vx, 0);
  assert.ok(Number.isFinite(out.age));
  observeAt(w, 0, 5000, out);
  assert.equal(out.x, 10);
  // during the first k ticks the observer still sees the initial state, then the delayed motion
  const k = reactionTicks(w.players[1]);
  advanceTick(w);
  runTicks(w, k + 5, (world) => {
    observe(world, 1, 0, out);
    assert.equal(out.x, 10 + Math.max(0, world.tick - k));
  });
});

test('delay is clamped to the oldest sample held', () => {
  const w = twoPlayerWorld(50);
  const n = w.hist.n;
  const out = {};
  runTicks(w, 300);
  scriptTarget(w);
  record(w); // tick 300; buffer holds ticks 300-(n-1) .. 300
  observeAt(w, 0, 100000, out);
  assert.equal(out.x, 10 + 300 - (n - 1));
  assert.equal(out.ticks, n - 1);
  observeAt(w, 0, n - 1, out);
  assert.equal(out.x, 10 + 300 - (n - 1));
  observeAt(w, 0, n - 2, out);
  assert.equal(out.x, 10 + 300 - (n - 2));
});

test('record is idempotent within a tick, fills skipped ticks, and survives a missing history', () => {
  const w = twoPlayerWorld(50);
  const out = {};
  runTicks(w, 20);
  scriptTarget(w);
  record(w);
  w.players[0].x = 999; // changed again within the same tick
  record(w);
  advanceTick(w);
  scriptTarget(w);
  record(w);
  observeAt(w, 0, 1, out);
  assert.equal(out.x, 999, 'second record of a tick overwrites that tick');
  observeAt(w, 0, 2, out);
  assert.equal(out.x, 10 + 19, 'and does not shift older samples');
  // skip 3 ticks without recording
  for (let i = 0; i < 4; i++) advanceTick(w);
  scriptTarget(w);
  record(w); // tick 25
  observeAt(w, 0, 4, out);
  assert.equal(out.x, 10 + 21, 'tick offsets stay aligned after a gap');
  // lost history (e.g. a world restored from JSON): lazily re-warmed from the current state
  w.hist = undefined;
  observe(w, 1, 0, out);
  assert.equal(out.x, 10 + 25);
  assert.ok(w.hist && w.hist.n >= MIN_HISTORY_TICKS);
  // time going backwards resets instead of returning garbage
  w.tick = 3;
  scriptTarget(w);
  record(w);
  observeAt(w, 0, 10, out);
  assert.equal(out.x, 13);
});

test('observing yourself returns your current state with zero age', () => {
  const w = twoPlayerWorld(50);
  const out = {};
  runTicks(w, 30);
  w.players[1].x = 41.5;
  w.players[1].vx = 2;
  observe(w, 1, 1, out);
  assert.equal(out.x, 41.5);
  assert.equal(out.vx, 2);
  assert.equal(out.age, 0);
});

test('perceived opponent velocity carries a bounded, range-dependent, deterministic error; position is exact', () => {
  function sample(params, seed, observerX) {
    const target = ratedPlayer(50, {}, { idx: 0, team: 'O', id: 'X' });
    const observer = ratedPlayer(50, {}, { idx: 1, team: 'D', id: 'CB1', x: observerX, y: 20 });
    const mate = ratedPlayer(50, {}, { idx: 2, team: 'O', id: 'Z', x: 0, y: 0 });
    const w = makeWorld([target, observer, mate], { params, seed });
    scriptTarget(w);
    init(w);
    const errs = [];
    const out = {};
    const exact = {};
    const k = reactionTicks(observer);
    runTicks(w, 200, (world) => {
      if (world.tick < k) return;
      // keep the range roughly constant: the observer rides along with the target
      observer.x = 10 + world.tick - k + observerX;
      observer.y = 20 - 0.5 * (world.tick - k);
      observe(world, 1, 0, out);
      observeAt(world, 0, k, exact);
      assert.equal(out.x, exact.x);
      assert.equal(out.y, exact.y);
      errs.push(out.vx - exact.vx, out.vy - exact.vy);
      // a team-mate sees his own side without error
      observe(world, 2, 0, out);
      observeAt(world, 0, reactionTicks(mate), exact);
      assert.equal(out.vx, exact.vx);
    });
    return errs;
  }
  const rms = (a) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);
  const near = sample({}, 7, 2);
  const far = sample({}, 7, 30);
  const again = sample({}, 7, 30);
  const otherSeed = sample({}, 8, 30);
  const quiet = sample(QUIET, 7, 30);
  const loud = sample({ perceptionNoise: 2 }, 7, 30);
  assert.deepEqual(far, again, 'same seed, same errors');
  assert.notDeepEqual(far, otherSeed);
  assert.ok(quiet.every((v) => v === 0));
  assert.ok(rms(near) > 0 && rms(far) > 2 * rms(near), `near ${rms(near)} far ${rms(far)}`);
  assert.ok(Math.abs(rms(loud) / rms(far) - 2) < 0.01);
  assert.ok(far.every((v) => Math.abs(v) < 3), 'bounded');
  assert.ok(rms(far) > 0.2 && rms(far) < 1.2, `rms at 30 yd = ${rms(far)}`);
  // smooth in time: consecutive errors differ by much less than their size
  let maxStep = 0;
  for (let i = 2; i < far.length; i++) maxStep = Math.max(maxStep, Math.abs(far[i] - far[i - 2]));
  assert.ok(maxStep < 0.5, `largest tick-to-tick change ${maxStep}`);
});

test('observation does not consume world.rng', () => {
  const w = twoPlayerWorld(50, {});
  const s0 = w.rng.s;
  const out = {};
  runTicks(w, 40, (world) => {
    observe(world, 1, 0, out);
    canSee(world, 1, 0);
    ballObservation(world, 1, out);
  });
  assert.equal(w.rng.s, s0);
});

test('extrapolate projects linearly from stale data and may write in place', () => {
  const obs = { x: 10, y: 20, vx: 4, vy: -2, age: 0.3, ticks: 18 };
  const out = {};
  extrapolate(obs, 0.5, out);
  assert.deepEqual(out, { x: 12, y: 19, vx: 4, vy: -2, age: 0.3, ticks: 18 });
  extrapolate(obs, 0, out);
  assert.equal(out.x, 10);
  extrapolate(obs, NaN, out);
  assert.equal(out.x, 10);
  extrapolate(obs, obs.age, obs);
  assert.ok(Math.abs(obs.x - 11.2) < 1e-12 && Math.abs(obs.y - 19.4) < 1e-12);
  assert.equal(obs.vx, 4);
});

test('the belief built from a delayed observation is wrong by what the target did since (a cut fools the defender)', () => {
  const target = ratedPlayer(50, {}, { idx: 0, team: 'O', id: 'X', x: 40, y: 10 });
  const def = ratedPlayer(50, {}, { idx: 1, team: 'D', id: 'CB1', x: 47, y: 10 });
  const w = makeWorld([target, def], { params: QUIET });
  init(w);
  const k = reactionTicks(def);
  const out = {};
  const belief = {};
  let errBeforeCut = 0;
  let errAfterCut = 0;
  let errLater = 0;
  for (let t = 0; t < 120; t++) {
    // runs straight at 8 yd/s for 60 ticks, then breaks 90 degrees
    if (t < 60) {
      target.vx = 8;
      target.vy = 0;
    } else {
      target.vx = 0;
      target.vy = 8;
    }
    record(w);
    observe(w, 1, 0, out);
    extrapolate(out, out.age, belief);
    const err = Math.hypot(belief.x - target.x, belief.y - target.y);
    if (t === 55) errBeforeCut = err;
    if (t === 60 + k - 1) errAfterCut = err;
    if (t === 60 + 2 * k + 2) errLater = err;
    target.x += target.vx * DT;
    target.y += target.vy * DT;
    advanceTick(w);
  }
  assert.ok(errBeforeCut < 1e-9, 'steady motion is predicted perfectly');
  assert.ok(errAfterCut > 2, `just after the break the belief is off by ${errAfterCut} yd`);
  assert.ok(errLater < 1e-9, 'and recovers one reaction time later');
});

test('inVisionCone', () => {
  const o = { x: 10, y: 10 };
  assert.equal(inVisionCone(o, 0, Math.PI / 4, 20, 10), true);
  assert.equal(inVisionCone(o, 0, Math.PI / 4, 20, 19.9), true);
  assert.equal(inVisionCone(o, 0, Math.PI / 4, 20, 20.1), false);
  assert.equal(inVisionCone(o, 0, Math.PI / 4, 0, 10), false);
  assert.equal(inVisionCone(o, Math.PI, Math.PI / 4, 0, 10), true);
  // wrap-around: facing just below -PI, point just below +PI
  assert.equal(inVisionCone(o, -Math.PI + 0.05, 0.2, 0, 10.5), true);
  assert.equal(inVisionCone(o, 7 * Math.PI, 0.2, 0, 10), true, 'unwrapped facing angles work');
  assert.equal(inVisionCone(o, 0, 0.1, 10, 10), true, 'a point on the observer is always seen');
  assert.equal(inVisionCone(o, 0, Math.PI, 0, 10), true);
  assert.equal(inVisionCone(o, 0, 0, 20, 10), true);
});

test('canSee depends on where the brain points the eyes (lookAt): zone eyes on QB vs man eyes on receiver', () => {
  const qb = ratedPlayer(50, {}, { idx: 0, team: 'O', id: 'QB', pos: 'QB', x: 30, y: 26 });
  const wrBehind = ratedPlayer(50, {}, { idx: 1, team: 'O', id: 'X', x: 55, y: 30 });
  const wrFront = ratedPlayer(50, {}, { idx: 2, team: 'O', id: 'Z', x: 38, y: 20 });
  const lb = ratedPlayer(50, {}, { idx: 3, team: 'D', id: 'MIKE', x: 45, y: 26, heading: Math.PI });
  const w = makeWorld([qb, wrBehind, wrFront, lb], { params: QUIET });
  w.ball.x = qb.x;
  w.ball.y = qb.y;
  w.ball.carrier = 0;
  init(w);
  record(w);

  lb.brain.lookAt = 'QB'; // zone eyes
  assert.ok(Math.abs(Math.abs(gazeAngle(w, 3)) - Math.PI) < 1e-9);
  assert.equal(canSee(w, 3, 0), true);
  assert.equal(canSee(w, 3, 2), true, 'a route in front of him is in view');
  assert.equal(canSee(w, 3, 1), false, 'a receiver behind him is not');

  lb.brain.lookAt = 'ball';
  assert.equal(canSee(w, 3, 1), false);

  lb.brain.lookAt = 'X'; // man eyes on the receiver
  assert.equal(canSee(w, 3, 1), true);
  assert.equal(canSee(w, 3, 0), false, 'now the QB is behind his eyes');

  lb.brain.lookAt = 1; // by index
  assert.equal(canSee(w, 3, 1), true);
  lb.brain.lookAt = { x: 45, y: 50 }; // a field point to his left
  assert.ok(Math.abs(gazeAngle(w, 3) - Math.PI / 2) < 1e-9);
  assert.equal(canSee(w, 3, 1), true);
  assert.equal(canSee(w, 3, 2), false);

  delete lb.brain.lookAt; // falls back to heading
  assert.equal(gazeAngle(w, 3), Math.PI);
  assert.equal(canSee(w, 3, 0), true);
  lb.brain.lookAt = 'NOBODY';
  assert.equal(gazeAngle(w, 3), Math.PI);

  // field of view overrides
  lb.brain.lookAt = 'QB';
  assert.equal(canSee(w, 3, 1, Math.PI), true);
  assert.equal(canSee(w, 3, 2, 0.1), false);
  lb.brain.fovHalfAngle = 0.1;
  assert.equal(canSee(w, 3, 2), false);
  delete lb.brain.fovHalfAngle;
  assert.equal(canSee(w, 3, 3), true);
  assert.ok(DEFAULT_FOV_HALF_ANGLE > Math.PI / 2 && DEFAULT_FOV_HALF_ANGLE < Math.PI);

  // perceive = observe + visibility
  const out = {};
  assert.equal(perceive(w, 3, 2, out), true);
  assert.equal(out.x, 38);
  assert.equal(perceive(w, 3, 1, out), false);
  assert.equal(out.x, 55);
});

test('canSee uses the delayed position of the target, not the live one', () => {
  const wr = ratedPlayer(50, {}, { idx: 0, team: 'O', id: 'X', x: 40, y: 26 });
  const db = ratedPlayer(50, {}, { idx: 1, team: 'D', id: 'FS', x: 45, y: 26, heading: Math.PI });
  const w = makeWorld([wr, db], { params: QUIET });
  init(w);
  record(w);
  advanceTick(w);
  wr.x = 60; // teleport behind the defender this tick (for the test only)
  record(w);
  assert.equal(canSee(w, 1, 0), true, 'he still sees where the receiver was');
  for (let i = 0; i < reactionTicks(db) + 1; i++) {
    advanceTick(w);
    record(w);
  }
  assert.equal(canSee(w, 1, 0), false);
});

test('public events: ticksSinceSnap and ballReleased', () => {
  const w = makeFullWorld();
  w.snapTick = 30;
  w.tick = 10;
  assert.equal(ticksSinceSnap(w), -20);
  w.tick = 75;
  assert.equal(ticksSinceSnap(w), 45);
  assert.equal(ballReleased(w), false);
  w.ball.state = 'air';
  assert.equal(ballReleased(w), true);
  w.ball.state = 'held';
  w.ball.throw = { tick: 70 };
  assert.equal(ballReleased(w), true);
  assert.equal(ballReleased({}), false);
  assert.deepEqual([...BALL_STATES], ['dead_presnap', 'snap', 'held', 'air', 'loose', 'dead']);
});

test('ballObservation: before release only the QB position and delayed look point; after release the delayed flight', () => {
  const w = makeFullWorld({ params: QUIET });
  const qb = w.players[0];
  const def = w.players[15];
  const k = reactionTicks(def);
  w.ball.carrier = 0;
  w.ball.state = 'held';
  qb.vx = -3;
  w.qb.lookX = 50;
  w.qb.lookY = 0;
  init(w);
  const out = {};
  const RELEASE = 40;
  for (let t = 0; t < 100; t++) {
    // QB drifts back; look point sweeps across the field
    qb.x = 30 - 0.05 * t;
    qb.vx = -3;
    w.qb.lookX = 50;
    w.qb.lookY = t;
    if (t < RELEASE) {
      w.ball.x = qb.x;
      w.ball.y = qb.y;
      w.ball.z = 2;
    } else {
      if (t === RELEASE) {
        w.ball.state = 'air';
        w.ball.carrier = -1;
        w.ball.throw = { tick: RELEASE, targetIdx: 3 };
        w.ball.vx = 20;
        w.ball.vy = 1;
        w.ball.vz = 3;
      }
      w.ball.x = 28 + (t - RELEASE) * 20 * DT;
      w.ball.y = 4 + (t - RELEASE) * DT;
      w.ball.z = 2 + 0.01 * (t - RELEASE);
    }
    record(w);
    ballObservation(w, 15, out);
    const past = Math.max(0, t - k);
    assert.equal(out.ticks, k);
    if (past < RELEASE) {
      assert.equal(out.released, false);
      assert.equal(out.state, 'held');
      assert.equal(out.holder, 0);
      assert.ok(Math.abs(out.x - (30 - 0.05 * past)) < 1e-12, 'holder (QB) position, delayed');
      assert.equal(out.y, qb.y);
      assert.equal(out.vx, -3);
      assert.equal(out.lookX, 50);
      assert.equal(out.lookY, past, 'look point is delayed too');
      assert.equal(releasePerceived(w, 15), false);
    } else {
      assert.equal(out.released, true);
      assert.equal(out.state, 'air');
      assert.equal(out.holder, -1);
      assert.ok(Math.abs(out.x - (28 + (past - RELEASE) * 20 * DT)) < 1e-12);
      assert.ok(Math.abs(out.z - (2 + 0.01 * (past - RELEASE))) < 1e-12);
      assert.equal(out.vx, 20);
      assert.equal(out.vz, 3);
      assert.equal(releasePerceived(w, 15), true);
    }
    assert.equal('targetIdx' in out, false, 'the intended target is never exposed');
    // ground truth flips at release, the defender's view k ticks later
    assert.equal(ballReleased(w), t >= RELEASE);
    advanceTick(w);
  }
  // extra delay
  record(w);
  ballObservation(w, 15, out, 6);
  assert.equal(out.ticks, k + 6);
});

test('ballObservation tolerates a missing qb state and a dead ball', () => {
  const w = makeFullWorld({ params: QUIET });
  w.qb = undefined;
  w.ball.state = 'dead';
  w.ball.x = 61;
  w.ball.y = 12;
  init(w);
  record(w);
  const out = {};
  ballObservation(w, 12, out);
  assert.equal(out.released, false);
  assert.equal(out.state, 'dead');
  assert.equal(out.holder, -1);
  assert.equal(out.x, 61);
  assert.equal(out.y, 12);
  assert.equal(out.lookX, w.players[0].x);
  assert.ok(Number.isFinite(out.lookY));
  // releasePerceived without a throw record falls back to the delayed ball state
  w.ball.throw = null;
  assert.equal(releasePerceived(w, 12), false);
});

test('recording the same sequence twice gives bit-identical observations', () => {
  function run() {
    const w = twoPlayerWorld(60, {});
    const out = {};
    const trace = [];
    runTicks(w, 150, (world) => {
      observe(world, 1, 0, out);
      trace.push(out.x, out.y, out.vx, out.vy, out.age);
    });
    return trace;
  }
  const a = run();
  const b = run();
  assert.equal(a.length, b.length);
  for (let i = 0; i < a.length; i++) assert.ok(Object.is(a[i], b[i]));
});
