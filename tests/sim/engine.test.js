import test from 'node:test';
import assert from 'node:assert/strict';
import { DT, FIELD, MAX_TICKS } from '../../src/core/constants.js';
import { resolveParams } from '../../src/core/params.js';
import { defaultPlay, buildPlay, clonePlay } from '../../src/offense/playbuilder.js';
import { createWorld as createWorldState } from '../../src/sim/world.js';
import {
  createWorld, step, runPlay, runPlayLight, finalizeResult, initSubsystems, PHASES, OUTCOMES,
} from '../../src/sim/engine.js';
import {
  emit, endPlay, formatEvent, formatEvents, isEventType, eventTime, findEvent, lastEvent, eventsOfType,
  EVENT_TYPES, DEAD_REASONS,
} from '../../src/sim/events.js';
import { solveLaunch, stepFlight, predictLanding, estimateFlightTime, throwBall, THROW_TYPES } from '../../src/sim/ball.js';
import { catchProbability, canReach } from '../../src/sim/catch.js';
import { evaluateTarget, laneObstruction } from '../../src/sim/qbEval.js';
import { routeWaypoints, routeProgress, expectedPosition, isReleased } from '../../src/sim/routeRunner.js';
import { isBlocker, isActiveRusher } from '../../src/sim/linePlay.js';
import { classifyRelease } from '../../src/sim/matchRules.js';

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}

// Every number in the world that the sim writes must be finite.
function assertFiniteWorld(w, label) {
  const bad = (what) => assert.fail(`${label}: non-finite ${what} at tick ${w.tick}`);
  for (const p of w.players) {
    for (const k of ['x', 'y', 'vx', 'vy', 'heading', 'speed', 'fatigue', 'stun', 'balance']) if (!Number.isFinite(p[k])) bad(`${p.id}.${k}`);
    for (const k of ['tx', 'ty', 'speed']) if (!Number.isFinite(p.intent[k])) bad(`${p.id}.intent.${k}`);
    if (!Number.isInteger(p.engagedWith)) bad(`${p.id}.engagedWith`);
    if (typeof p.state !== 'string') bad(`${p.id}.state`);
  }
  for (const k of ['x', 'y', 'z', 'vx', 'vy', 'vz']) if (!Number.isFinite(w.ball[k])) bad(`ball.${k}`);
  for (const k of ['lookX', 'lookY', 'visionHalfAngle', 'windup', 'pressure', 'pocketTime']) if (!Number.isFinite(w.qb[k])) bad(`qb.${k}`);
  const m = w.metrics;
  for (const k of ['separation', 'nearestDefenderIdx', 'laneBlocked', 'windowScore', 'rusherDist']) {
    for (let i = 0; i < m[k].length; i++) if (!Number.isFinite(m[k][i])) bad(`metrics.${k}[${i}]`);
  }
  if (!Number.isFinite(m.qbPressure)) bad('metrics.qbPressure');
  if (!Number.isFinite(w.time) || !Number.isInteger(w.tick)) bad('time');
}

function assertPlainJson(v, path = 'value') {
  if (v === null) return;
  const t = typeof v;
  if (t === 'number') return assert.ok(Number.isFinite(v), `${path} is a non-finite number`);
  if (t === 'string' || t === 'boolean') return;
  assert.equal(t, 'object', `${path} has type ${t}`);
  if (Array.isArray(v)) return v.forEach((x, i) => assertPlainJson(x, `${path}[${i}]`));
  assert.equal(Object.getPrototypeOf(v), Object.prototype, `${path} is not a plain object`);
  for (const k of Object.keys(v)) assertPlainJson(v[k], `${path}.${k}`);
}

const SEED = 20240607;

test('the default play runs to a non-null result within MAX ticks', () => {
  const { world, result, events, recording } = runPlay(defaultPlay(), { seed: SEED });
  assert.ok(result, 'result is set');
  assert.equal(world.phase, 'dead');
  assert.equal(world.result, result);
  assert.ok(world.tick <= MAX_TICKS, `ended at tick ${world.tick}`);
  assert.ok(world.tick > 60, 'the play lasted more than a second');
  assert.ok(OUTCOMES.includes(result.outcome), result.outcome);
  assert.equal(events[0].type, 'snap');
  assert.equal(events[events.length - 1].type, 'play_end');
  assert.ok(recording && recording.frames.length > 0);
  assertPlainJson(result, 'result');
});

test('DETERMINISM: same seed gives a byte-identical recording, another seed differs', () => {
  const play = defaultPlay();
  const a = JSON.stringify(runPlay(play, { seed: SEED }).recording);
  const b = JSON.stringify(runPlay(play, { seed: SEED }).recording);
  const c = JSON.stringify(runPlay(play, { seed: SEED + 1 }).recording);
  assert.equal(a, b);
  assert.notEqual(a, c);
  // A structurally identical but separately built play gives the same bytes too (nothing depends on object identity).
  const d = JSON.stringify(runPlay(clonePlay(defaultPlay()), { seed: SEED }).recording);
  assert.equal(a, d);
  // play.seed is used when no seed option is given
  const e = JSON.stringify(runPlay(defaultPlay({ seed: SEED })).recording);
  assert.equal(a, e);
});

test('determinism holds across coverages and with interleaved worlds', () => {
  for (const coverageId of ['tampa2', 'quarters_match', 'cover1', 'cover0_blitz']) {
    const play = defaultPlay({ defense: { coverageId } });
    const w1 = createWorld(play, { seed: 5 });
    const w2 = createWorld(play, { seed: 5 });
    // interleave the two simulations: module-level scratch must not leak between worlds
    let guard = 0;
    while ((w1.phase !== 'dead' || w2.phase !== 'dead') && guard++ < 2000) {
      step(w1);
      step(w2);
    }
    assert.equal(JSON.stringify(w1.result), JSON.stringify(w2.result), coverageId);
    assert.equal(JSON.stringify(w1.events), JSON.stringify(w2.events), coverageId);
    assert.equal(JSON.stringify(w1.result), JSON.stringify(runPlayLight(play, 5).result), coverageId);
  }
});

test('the recording has exactly one frame per tick', () => {
  const { world, recording } = runPlay(defaultPlay(), { seed: SEED });
  assert.equal(recording.frames.length, world.tick);
  assert.equal(recording.meta.ticks, world.tick);
  recording.frames.forEach((f, i) => assert.equal(f.tick, i));
  assert.equal(recording.frames[recording.frames.length - 1].phase, 'dead');
  assert.equal(recording.result.ticks, world.tick);
});

test('step() is a no-op once the play is dead', () => {
  const { world } = runPlay(defaultPlay(), { seed: SEED });
  const snap = () => JSON.stringify({
    tick: world.tick, time: world.time, phase: world.phase, rng: world.rng, ball: world.ball, result: world.result,
    events: world.events, players: world.players.map((p) => [p.x, p.y, p.vx, p.vy, p.heading, p.state, p.intent]),
    frames: world.recorder.frames.length, qb: world.qb, stats: world.stats, metrics: world.metrics,
  });
  const before = snap();
  for (let i = 0; i < 25; i++) assert.equal(step(world), world);
  assert.equal(snap(), before);
});

test('runPlayLight gives the same result and events as the full run, with no recording', () => {
  const play = defaultPlay();
  for (const seed of [1, 2, 3, SEED]) {
    const full = runPlay(play, { seed });
    const light = runPlayLight(play, seed);
    assert.equal(light.recording, null);
    assert.equal(light.world.recorder, null);
    assert.deepEqual(light.result, full.result);
    assert.deepEqual(light.events, full.events);
    const mid = runPlay(play, { seed, record: 'light' });
    assert.deepEqual(mid.result, full.result);
    assert.equal(mid.recording.frames.length, 0);
    assert.deepEqual(mid.recording.events, full.events);
  }
});

test('the world never contains NaN (scanned every tick, several matchups)', () => {
  const plays = [
    ['demo', defaultPlay()],
    ['tampa2', defaultPlay({ defense: { coverageId: 'tampa2' } })],
    ['quarters', defaultPlay({ defense: { coverageId: 'quarters_match' } })],
    ['cover0 blitz', defaultPlay({ defense: { coverageId: 'cover0_blitz' } })],
    ['mesh vs cover1 dime', buildPlay({ conceptId: 'mesh', formationId: 'gun_2x2', defense: { coverageId: 'cover1', personnel: 'dime' } })],
    ['goal line', buildPlay({ conceptId: 'four_verticals', situation: { losX: 104, distance: 6, ballY: 'L' } })],
    ['backed up', buildPlay({ conceptId: 'smash', situation: { losX: 11, ballY: 'R' } })],
    ['jet motion', buildPlay({ motion: { playerId: 'H', type: 'jet' } })],
    ['windy', buildPlay({ situation: { weather: { windX: -6, windY: 8, rain: 1 } } })],
  ];
  for (const [label, play] of plays) {
    for (const seed of [1, 2, 3]) {
      const w = createWorld(play, { seed });
      assertFiniteWorld(w, `${label} (created)`);
      let guard = 0;
      while (w.phase !== 'dead') {
        step(w);
        assertFiniteWorld(w, `${label} seed ${seed}`);
        assert.ok(guard++ <= w.maxTick + 2, `${label}: did not terminate`);
      }
      assert.ok(w.result, label);
      assertPlainJson(w.result, `${label} result`);
      assertPlainJson(w.events, `${label} events`);
      for (const p of w.players) {
        assert.ok(p.x >= -4.01 && p.x <= FIELD.LENGTH + 4.01 && p.y >= -4.01 && p.y <= FIELD.WIDTH + 4.01, `${label}: ${p.id} left the stadium`);
      }
    }
  }
});

test('performance: 200 light plays run in well under 5 s', () => {
  const play = defaultPlay();
  runPlayLight(play, 0); // warm up
  // (Phase 5 final: the claim is unchanged - 200 light plays in well under 5 s - but it is measured in CPU time of
  //  this process (process.cpuUsage: user + system), not on the wall clock. With the suite running in parallel on a
  //  loaded host the wall-clock sample read 7.7 s for 1.8 s of work and failed two of three full runs.)
  const c0 = process.cpuUsage();
  const t0 = performance.now();
  const tally = {};
  let ticks = 0;
  for (let i = 0; i < 200; i++) {
    const r = runPlayLight(play, 1000 + i);
    tally[r.result.outcome] = (tally[r.result.outcome] || 0) + 1;
    ticks += r.world.tick;
  }
  const wall = performance.now() - t0;
  const cu = process.cpuUsage(c0);
  const ms = (cu.user + cu.system) / 1000;
  console.log(`# 200 light plays in ${ms.toFixed(0)} ms of CPU (${wall.toFixed(0)} ms on the wall clock) = ${(200000 / ms).toFixed(0)} plays/s (${(ticks / 200).toFixed(0)} ticks/play avg) ${JSON.stringify(tally)}`);
  assert.ok(ms < 5000, `200 plays took ${ms.toFixed(0)} ms`);
  assert.ok(Object.keys(tally).length >= 2, 'outcomes vary with the seed');
});

test('phases only move forward and frames agree with the ball state', () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    for (const coverageId of ['cover3', 'tampa2', 'cover0_blitz']) {
      const { recording } = runPlay(defaultPlay({ defense: { coverageId } }), { seed });
      let last = 0;
      const allowed = { presnap: 0, live: 1, ball_in_air: 2, after_catch: 3, return: 3, dead: 4 };
      for (const f of recording.frames) {
        assert.ok(PHASES.includes(f.phase));
        assert.ok(allowed[f.phase] >= last, `phase went backwards: ${f.phase} after rank ${last}`);
        last = allowed[f.phase];
        const ballState = recording.meta.ballStates[f.ball[3]];
        if (f.phase === 'ball_in_air') assert.ok(ballState === 'air' || ballState === 'loose');
        if (f.phase === 'after_catch' || f.phase === 'return') assert.equal(ballState, 'held');
        if (f.phase === 'dead') assert.equal(ballState, 'dead');
      }
      assert.equal(recording.frames[0].phase, 'live', 'no motion: the first tick is the snap');
    }
  }
});

test('events: contract types, ordered, timed from the snap, formatted', () => {
  const { events, world } = runPlay(defaultPlay(), { seed: SEED });
  let lastTick = -1;
  for (const e of events) {
    assert.ok(isEventType(e.type), `unknown event type ${e.type}`);
    assert.ok(e.tick >= lastTick, 'events are in tick order');
    lastTick = e.tick;
    assert.equal(e.t, Math.round((e.tick - world.snapTick) * DT * 100) / 100);
    assert.equal(typeof e.text, 'string');
    assert.ok(e.text.length > 3);
    if (e.actor !== undefined) assert.ok(world.byId[e.actor] !== undefined, `actor ${e.actor}`);
    if (e.target !== undefined) assert.ok(world.byId[e.target] !== undefined, `target ${e.target}`);
    assert.match(formatEvent(e), /^-?\d+\.\d\ds: /);
  }
  assert.equal(events[0].t, 0);
  assert.equal(findEvent(events, 'snap'), events[0]);
  assert.equal(lastEvent(events, 'play_end'), events[events.length - 1]);
  assert.equal(eventsOfType(events, 'snap').length, 1);
  assert.equal(eventsOfType(events, 'play_end').length, 1);
  assert.ok(findEvent(events, 'dropback_set'));
  assert.ok(findEvent(events, 'read_start'));
  assert.ok(events.some((e) => e.type === 'route_break'));
  assert.equal(formatEvents(events).length, events.length);
  assert.equal(formatEvent({ t: 1.68, text: 'Underneath LB occupies throwing lane' }), '1.68s: Underneath LB occupies throwing lane');
  assert.equal(formatEvent({ t: 2, type: 'snap' }), '2.00s: snap');
});

test('events.emit and endPlay semantics', () => {
  const w = createWorld(defaultPlay(), { seed: 1 });
  w.tick = 101;
  const e = emit(w, 'catch', { actor: 7, target: w.players[12], text: 'x', data: { a: 1 } });
  assert.deepEqual(e, { t: 1.68, tick: 101, type: 'catch', actor: w.players[7].id, target: w.players[12].id, text: 'x', data: { a: 1 } });
  assert.equal(w.events[w.events.length - 1], e);
  const bare = emit(w, 'tip');
  assert.deepEqual(bare, { t: 1.68, tick: 101, type: 'tip', text: 'tip' });
  assert.equal(emit(w, 'pbu', { actor: 'MIKE' }).actor, 'MIKE');
  w.snapTick = 131;
  assert.equal(eventTime(w), -0.5);
  assert.equal(eventTime(w, 131), 0);
  assert.ok(Object.is(eventTime(w, 131), 0), 'never -0');
  assert.ok(EVENT_TYPES.includes('handoff_pass_off') && EVENT_TYPES.includes('throwaway') && EVENT_TYPES.length === 39);
  assert.equal(isEventType('nonsense'), false);

  assert.equal(endPlay(w, 'tackle', { x: 50, y: 20, byIdx: 13 }), true);
  assert.deepEqual(w.dead, { reason: 'tackle', tick: 101, x: 50, y: 20, byIdx: 13 });
  assert.equal(endPlay(w, 'incomplete'), false, 'the first request wins');
  assert.equal(w.dead.reason, 'tackle');
  assert.ok(DEAD_REASONS.includes('tackle'));
});

test('the result is measured from the line of scrimmage and is self-consistent', () => {
  const seen = {};
  for (const coverageId of ['cover3', 'tampa2', 'cover2_man', 'cover0_blitz']) {
    const play = defaultPlay({ defense: { coverageId } });
    for (let seed = 0; seed < 30; seed++) {
      const { result: r, world: w, events } = runPlayLight(play, seed);
      seen[r.outcome] = true;
      assert.ok(OUTCOMES.includes(r.outcome));
      assert.equal(lastEvent(events, 'play_end').data.outcome, r.outcome);
      assert.ok(Math.abs(r.duration - (r.ticks - 1 - w.snapTick) * DT) < 0.006);
      if (r.outcome === 'complete') {
        assert.ok(Math.abs(r.yards - (Math.min(r.endX, 110) - w.losX)) < 0.011);
        assert.ok(Math.abs(r.airYards + r.yac - r.yards) < 0.021);
        assert.equal(r.firstDown, r.yards >= 10 - 1e-9 || r.touchdown);
        assert.ok(r.receiverId && r.targetId);
        assert.ok(r.timeToThrow > 0);
        assert.equal(r.turnover, false);
        assert.ok(findEvent(events, 'catch'));
        assert.ok(findEvent(events, 'throw_release'));
      } else if (r.outcome === 'incomplete' || r.outcome === 'throwaway') {
        assert.equal(r.yards, 0);
        assert.equal(r.firstDown, false);
        assert.equal(r.endX, w.losX);
      } else if (r.outcome === 'sack') {
        assert.ok(r.yards < 0);
        assert.equal(r.sacked, true);
        assert.equal(r.pressured, true);
        assert.equal(r.timeToThrow, null);
        assert.ok(r.tacklerId);
        assert.ok(findEvent(events, 'sack'));
      } else if (r.outcome === 'interception') {
        assert.equal(r.turnover, true);
        assert.equal(r.yards, 0);
        assert.equal(r.firstDown, false);
        assert.ok(r.interceptedById);
        assert.ok(findEvent(events, 'interception'));
      }
      assert.deepEqual(r.readSequence, w.stats.readSequence);
      assert.ok(r.pocketDuration >= 0);
    }
  }
  assert.ok(seen.complete && seen.incomplete, `outcomes seen: ${Object.keys(seen)}`);
  assert.ok(seen.sack, 'an all-out blitz gets home against a QB who holds the ball 2.5 s');
});

test('finalizeResult: touchdown, first down, interception, scramble, timeout bookkeeping', () => {
  const mk = () => initSubsystems(createWorldState(defaultPlay(), { seed: 1, record: false }));
  // Completed pass carried over the goal line.
  let w = mk();
  const z = w.players[w.byId.Z];
  z.x = 111.4;
  z.y = 20;
  w.ball.state = 'held';
  w.ball.carrier = z.idx;
  Object.assign(w.stats, { throwTick: 150, targetIdx: z.idx, catchTick: 200, catchX: 80, catchY: 20, catcherIdx: z.idx });
  w.dead = { reason: 'touchdown', tick: 420, x: z.x, y: z.y, byIdx: -1 };
  let r = finalizeResult(w);
  assert.equal(r.outcome, 'complete');
  assert.equal(r.touchdown, true);
  assert.equal(r.firstDown, true);
  assert.equal(r.yards, 65, 'yards stop at the goal line');
  assert.equal(r.airYards, 35);
  assert.equal(r.yac, 30);
  assert.equal(r.targetId, 'Z');
  assert.equal(r.receiverId, 'Z');
  assert.equal(r.timeToThrow, 2.5);
  assert.equal(r.duration, 7);
  assert.equal(r.catchX, 80);

  // Short completion: no first down.
  w = mk();
  const h = w.players[w.byId.H];
  h.x = 51;
  w.ball.state = 'held';
  w.ball.carrier = h.idx;
  Object.assign(w.stats, { throwTick: 150, targetIdx: z.idx, catchTick: 190, catchX: 49, catchY: 30, catcherIdx: h.idx, tacklerIdx: w.byId.MIKE });
  w.dead = { reason: 'tackle', tick: 230, x: 51, y: 30, byIdx: w.byId.MIKE };
  r = finalizeResult(w);
  assert.equal(r.outcome, 'complete');
  assert.equal(r.yards, 6);
  assert.equal(r.firstDown, false);
  assert.equal(r.touchdown, false);
  assert.equal(r.targetId, 'Z');
  assert.equal(r.receiverId, 'H');
  assert.equal(r.tacklerId, 'MIKE');
  h.x = 55;
  assert.equal(finalizeResult(w).firstDown, true, 'exactly at the sticks is a first down');

  // Interception returned to the offense's goal line.
  w = mk();
  const fs = w.players[w.byId.FS];
  fs.x = 9;
  w.ball.state = 'held';
  w.ball.carrier = fs.idx;
  Object.assign(w.stats, { throwTick: 150, targetIdx: z.idx, catchTick: 210, catchX: 62, catchY: 25, catcherIdx: fs.idx, interceptedByIdx: fs.idx });
  w.dead = { reason: 'touchdown', tick: 600, x: 9, y: 25, byIdx: -1 };
  r = finalizeResult(w);
  assert.equal(r.outcome, 'interception');
  assert.equal(r.turnover, true);
  assert.equal(r.touchdown, false);
  assert.equal(r.defensiveTouchdown, true);
  assert.equal(r.yards, 0);
  assert.equal(r.airYards, 17);
  assert.equal(r.firstDown, false);
  assert.equal(r.interceptedById, 'FS');
  assert.equal(r.receiverId, null);

  // Quarterback tackled past the line: scramble. Behind it: sack.
  w = mk();
  const qb = w.players[w.qb.idx];
  qb.x = 49.5;
  w.ball.state = 'held';
  w.ball.carrier = qb.idx;
  w.dead = { reason: 'tackle', tick: 300, x: 49.5, y: qb.y, byIdx: 12 };
  r = finalizeResult(w);
  assert.equal(r.outcome, 'scramble');
  assert.equal(r.yards, 4.5);
  assert.equal(r.scrambled, true);
  assert.equal(r.timeToThrow, null);
  qb.x = 40;
  w.dead = { reason: 'out_of_bounds', tick: 300, x: 40, y: 0, byIdx: -1 };
  r = finalizeResult(w);
  assert.equal(r.outcome, 'sack');
  assert.equal(r.yards, -5);

  // Time limit with the QB still holding the ball.
  w.dead = { reason: 'timeout', tick: 899, x: 40, y: 20, byIdx: -1 };
  r = finalizeResult(w);
  assert.equal(r.outcome, 'timeout');
  assert.equal(r.yards, 0);
  assert.equal(r.endX, w.losX);

  // Thrown away.
  w = mk();
  Object.assign(w.stats, { throwTick: 240, targetIdx: -1, throwaway: true });
  w.ball.state = 'loose';
  w.dead = { reason: 'incomplete', tick: 330, x: 60, y: -2, byIdx: -1 };
  r = finalizeResult(w);
  assert.equal(r.outcome, 'throwaway');
  assert.equal(r.targetId, null);
  assert.equal(r.yards, 0);
  assert.equal(r.timeToThrow, 4);
});

test('hard stop at MAX_PLAY_SECONDS', () => {
  // Nobody runs a route: the baseline QB throws it away. Cut the clock short to force the time limit instead.
  const play = buildPlay({ conceptId: null });
  const w = createWorld(play, { seed: 2 });
  w.maxTick = w.snapTick + 45;
  let guard = 0;
  while (w.phase !== 'dead' && guard++ < 500) step(w);
  assert.equal(w.phase, 'dead');
  assert.equal(w.tick, 45);
  assert.equal(w.result.outcome, 'timeout');
  assert.equal(w.result.reason, 'timeout');
  assert.equal(w.recorder.frames.length, 45);

  // The real limit: MAX_TICKS after the snap.
  const w2 = createWorld(play, { seed: 2 });
  assert.equal(w2.maxTick, MAX_TICKS);
  const full = runPlay(play, { seed: 2 });
  assert.ok(full.world.tick <= MAX_TICKS);
  assert.ok(full.result);
});

test('a play with no eligible receiver ends in a throwaway, a sack or the quarterback running, never a hang', () => {
  const play = buildPlay({ conceptId: null });
  for (const seed of [1, 2, 3]) {
    const { result, events } = runPlayLight(play, seed);
    // (from inside the tackle box with nobody out in a route a throwaway is intentional grounding: he has to move)
    assert.ok(['throwaway', 'sack', 'incomplete', 'scramble'].includes(result.outcome), result.outcome);
    assert.notEqual(result.outcome, 'timeout');
    if (result.outcome === 'throwaway') assert.ok(findEvent(events, 'throwaway'));
  }
});

test('the simulation never mutates the play (deep-frozen play)', () => {
  const play = deepFreeze(defaultPlay({ defense: { coverageId: 'quarters_match' } }));
  const before = JSON.stringify(play);
  const { result } = runPlay(play, { seed: 4 });
  assert.ok(result);
  assert.equal(JSON.stringify(play), before);
});

test('step() initialises subsystems lazily on a raw world', () => {
  const play = defaultPlay();
  const raw = createWorldState(play, { seed: 12 });
  assert.equal(raw.ready, false);
  step(raw);
  assert.equal(raw.ready, true);
  while (raw.phase !== 'dead') step(raw);
  assert.deepEqual(raw.result, runPlayLight(play, 12).result);
});

test('runPlay onTick hook sees every tick', () => {
  let n = 0;
  let lastTick = 0;
  const { world } = runPlay(defaultPlay(), { seed: 3, onTick: (w) => { n++; lastTick = w.tick; } });
  assert.equal(n, world.tick);
  assert.equal(lastTick, world.tick);
});

test('the snap: tick 0 without motion; after the motion with it, and nobody else moves pre-snap', () => {
  const plain = runPlay(defaultPlay(), { seed: 1 });
  assert.equal(findEvent(plain.events, 'snap').tick, 0);

  const play = buildPlay({ motion: { playerId: 'H', type: 'jet' } });
  const w = createWorld(play, { seed: 1 });
  const start = w.players.map((p) => [p.x, p.y]);
  const h = w.players[w.byId.H];
  while (w.tick < w.snapTick) {
    step(w);
    assert.equal(w.phase, 'presnap');
    assert.equal(w.ball.state, 'dead_presnap');
  }
  assert.equal(w.events.length, 0, 'nothing happens before the snap');
  w.players.forEach((p, i) => {
    if (p.id === 'H') return;
    assert.equal(p.x, start[i][0], `${p.id} stayed set`);
    assert.equal(p.y, start[i][1], `${p.id} stayed set`);
  });
  assert.ok(Math.hypot(h.x - start[h.idx][0], h.y - start[h.idx][1]) > 3, 'the motion man moved');
  assert.ok(Math.hypot(h.x - h.homeX, h.y - h.homeY) < 2.5, `motion man is near his snap spot (${Math.hypot(h.x - h.homeX, h.y - h.homeY).toFixed(2)} yd)`);
  assert.ok(h.x < w.losX, 'and still onside');
  step(w);
  assert.equal(w.phase, 'live');
  assert.equal(w.events[0].type, 'snap');
  assert.equal(w.events[0].t, 0);
  while (w.phase !== 'dead') step(w);
  assert.ok(w.result);
  assert.ok(w.tick <= w.snapTick + MAX_TICKS);
});

test('baseline behaviour is physically honest: receivers run their routes, the pocket forms, the ball flies', () => {
  const w = createWorld(defaultPlay(), { seed: 7 });
  const z = w.players[w.byId.Z];
  const rb = w.players[w.byId.RB];
  const qb = w.players[w.qb.idx];
  const wps = routeWaypoints(w, z.idx);
  assert.equal(wps.length, 2);
  assert.ok(Math.abs(wps[0].x - (w.losX + 15)) < 1e-6, 'dig stem is 15 yd past the line');
  assert.ok(wps[0].turn > 1.4, 'a 90 degree break');
  assert.equal(routeWaypoints(w, qb.idx), null);
  const exp = expectedPosition(w, z.idx, 1, {});
  assert.ok(exp.x > z.x + 5 && exp.x < z.x + 12);
  assert.equal(isBlocker(w.players[w.byId.C]), true);
  assert.equal(isBlocker(rb), true, 'check-release back protects first');
  assert.equal(isBlocker(z), false);
  assert.equal(isActiveRusher(w, w.players[w.byId.LE]), true);
  assert.equal(isActiveRusher(w, w.players[w.byId.FS]), false);

  let maxStep = 0;
  let rbReleaseTick = -1;
  let prev = w.players.map((p) => [p.x, p.y]);
  let zAtOneSec = 0;
  let sawAir = false;
  let ballPeak = 0;
  while (w.phase !== 'dead') {
    step(w);
    w.players.forEach((p, i) => {
      const d = Math.hypot(p.x - prev[i][0], p.y - prev[i][1]);
      if (d > maxStep) maxStep = d;
      prev[i][0] = p.x;
      prev[i][1] = p.y;
    });
    if (rbReleaseTick < 0 && isReleased(rb)) rbReleaseTick = w.tick;
    if (w.tick === 60) zAtOneSec = z.x - z.homeX;
    if (w.ball.state === 'air') {
      sawAir = true;
      if (w.ball.z > ballPeak) ballPeak = w.ball.z;
    }
  }
  assert.ok(maxStep < 0.35, `nobody teleports (max ${maxStep.toFixed(3)} yd in one tick)`);
  assert.ok(zAtOneSec > 3 && zAtOneSec < 9.5, `Z covered ${zAtOneSec.toFixed(1)} yd in the first second`);
  assert.ok(rbReleaseTick >= Math.round(0.9 / DT), `RB released at tick ${rbReleaseTick}, not before his 0.9 s check`);
  assert.ok(sawAir, 'the ball was thrown');
  assert.ok(ballPeak > 1.5 && ballPeak < 15, `ball peak height ${ballPeak.toFixed(1)} yd`);
  assert.ok(qb.x < w.losX - 6.5, 'the quarterback dropped back');
  assert.ok(routeProgress(w, z.idx, {}).leg >= 1, 'Z got through his break');
  for (const id of ['LT', 'LG', 'C', 'RG', 'RT']) {
    const ol = w.players[w.byId[id]];
    assert.ok(ol.x < w.losX + 0.5, `${id} did not go downfield`);
  }
});

test('ball flight: the launch solver hits what it aims at, and the helpers agree with the integrator', () => {
  const P = resolveParams();
  for (const [dist, speed] of [[6, 22], [15, 24], [25, 25.6], [32, 26]]) {
    const sol = solveLaunch(P, dist, 2.1, 1.4, speed, {});
    assert.ok(sol.ok, `${dist} yd at ${speed} yd/s is in range`);
    const s = { x: 0, y: 0, z: 2.1, vx: speed * Math.cos(sol.angle), vy: 0, vz: speed * Math.sin(sol.angle) };
    let t = 0;
    let zAt = null;
    while (t < 6 && zAt === null) {
      const px = s.x;
      const pz = s.z;
      stepFlight(s, P, 0, 0, DT);
      t += DT;
      if (s.x >= dist) zAt = pz + ((s.z - pz) * (dist - px)) / (s.x - px);
    }
    assert.ok(Math.abs(zAt - 1.4) < 0.05, `arrives at ${zAt.toFixed(2)} yd high`);
    assert.ok(Math.abs(sol.time - t) < 0.03);
    assert.ok(Math.abs(estimateFlightTime(P, dist, speed) - sol.time) / sol.time < 0.12, 'quick estimate within 12%');
    const land = predictLanding({ x: 0, y: 0, z: 2.1, vx: speed * Math.cos(sol.angle), vy: 0, vz: speed * Math.sin(sol.angle) }, P, 1.4, {});
    if (sol.angle > 0.05) assert.ok(Math.abs(land.x - dist) < 0.8, `predicted landing ${land.x.toFixed(1)} vs ${dist}`);
  }
  const far = solveLaunch(P, 90, 2.1, 1.4, 20, {});
  assert.equal(far.ok, false);
  assert.ok(far.angle > 0.4, 'out of range: a high heave, not NaN');
  assert.ok(Number.isFinite(far.time));
  assert.ok(estimateFlightTime(P, 20, 25) < estimateFlightTime(P, 20, 18));
  assert.ok(THROW_TYPES.bullet.speed > THROW_TYPES.touch.speed);
  // Heavier drag (a live Coaching-Lab slider) shortens the range.
  const heavy = resolveParams({ airDrag: 0.04 });
  assert.equal(solveLaunch(heavy, 32, 2.1, 1.4, 26, {}).ok, false);
});

test('throwBall: aim error scales with pressure and is logged; the target stays private to ball.throw', () => {
  const mk = (pressure, seed) => {
    const w = createWorld(defaultPlay(), { seed, record: false });
    for (let i = 0; i < 60; i++) step(w);
    assert.equal(w.ball.state, 'held');
    w.qb.pressure = pressure;
    const qb = w.players[w.qb.idx];
    const th = throwBall(w, { targetIdx: w.byId.Z, aimX: qb.x + 20, aimY: qb.y - 6, type: 'bullet' });
    return { w, th, miss: Math.hypot(th.aimX - th.intendedX, th.aimY - th.intendedY) };
  };
  let clean = 0;
  let hurried = 0;
  for (let seed = 1; seed <= 40; seed++) {
    clean += mk(0, seed).miss;
    hurried += mk(1, seed).miss;
  }
  assert.ok(hurried > clean * 1.15, `pressure hurts accuracy (${(clean / 40).toFixed(2)} vs ${(hurried / 40).toFixed(2)} yd)`);
  const { w, th } = mk(0, 3);
  assert.equal(w.ball.state, 'air');
  assert.equal(w.ball.carrier, -1);
  assert.equal(th.tick, w.tick);
  assert.equal(th.targetIdx, w.byId.Z);
  assert.equal(th.tipped, false);
  assert.ok(th.eta > 0.4 && th.eta < 2);
  assert.equal(w.stats.throwTick, w.tick);
  const e = lastEvent(w.events, 'throw_release');
  assert.equal(e.target, 'Z');
  assert.ok(e.data.sigma > 0 && Number.isFinite(e.data.errX));
  assert.equal(throwBall(w, { targetIdx: 1, aimX: 0, aimY: 0 }), null, 'cannot throw a ball nobody holds');
});

test('catch geometry: closer ball, less traffic and better hands all raise the catch probability', () => {
  const w = createWorld(defaultPlay(), { seed: 1, record: false });
  const z = w.players[w.byId.Z];
  const cb = w.players[w.byId.CB2];
  z.x = 60; z.y = 20;
  for (const p of w.players) if (p.team === 'D') { p.x = 90; p.y = 40; }
  const onHands = catchProbability(w, z.idx, 60.1, 20, 1.4, 15, 0, -2, {});
  const fingertips = catchProbability(w, z.idx, 60 + z.d.catchRadius * 0.98, 20, 1.4, 15, 0, -2, {});
  const high = catchProbability(w, z.idx, 60.1, 20, z.d.jumpReach - 0.05, 15, 0, -2, {});
  assert.ok(onHands > fingertips + 0.1);
  assert.ok(onHands > high + 0.1);
  cb.x = 60.5; cb.y = 20.3;
  const g = {};
  const contested = catchProbability(w, z.idx, 60.1, 20, 1.4, 15, 0, -2, g);
  assert.ok(onHands > contested + 0.1, 'a defender on his hip makes it harder');
  assert.ok(g.contest > 0.5 && g.nearestOpponent < 1);
  const dbPick = catchProbability(w, cb.idx, 60.5, 20.3, 1.4, 15, 0, -2, {});
  assert.ok(dbPick > 0.05 && dbPick < onHands, 'defenders catch worse than receivers');
  const harder = createWorld(defaultPlay({ params: { catchDifficulty: 2 } }), { seed: 1, record: false });
  const hz = harder.players[harder.byId.Z];
  hz.x = 60; hz.y = 20;
  for (const p of harder.players) if (p.team === 'D') { p.x = 90; p.y = 40; }
  assert.ok(catchProbability(harder, hz.idx, 60.1, 20, 1.4, 15, 0, -2, {}) < onHands, 'catchDifficulty is live');
  assert.equal(canReach(z, 60.5, 20, 1.4), true);
  assert.equal(canReach(z, 63, 20, 1.4), false);
  assert.equal(canReach(z, 60.5, 20, 5), false);
});

test('qbEval: a defender in the lane or on the receiver lowers the evaluation (uses perception only)', () => {
  const w = createWorld(defaultPlay(), { seed: 1, record: false });
  for (let i = 0; i < 90; i++) step(w);
  const qb = w.players[w.qb.idx];
  const z = w.players[w.byId.Z];
  const mike = w.players[w.byId.MIKE];
  // Park the defense far away, hold everything still long enough for perception to catch up.
  const settle = (fn) => {
    for (const p of w.players) { p.vx = 0; p.vy = 0; }
    fn();
    w.hist = null; // re-warm the perception history from the current state
  };
  settle(() => {
    for (const p of w.players) if (p.team === 'D') { p.x = 100; p.y = 50; }
    z.x = qb.x + 20; z.y = qb.y - 5;
  });
  const open = evaluateTarget(w, z.idx, {});
  assert.equal(open.laneBlocked, false);
  assert.ok(open.windowScore > 0.9);
  assert.ok(open.separation > 20);
  assert.ok(Math.abs(open.dist - Math.hypot(20, 5)) < 0.5);
  settle(() => { mike.x = qb.x + 10; mike.y = qb.y - 2.5; }); // exactly on the line to Z, halfway
  const lane = evaluateTarget(w, z.idx, {});
  assert.equal(lane.laneBlocked, true);
  assert.equal(lane.laneDefenderIdx, mike.idx);
  assert.ok(lane.separation > 9, 'the receiver is still wide open');
  assert.ok(lane.windowScore < open.windowScore - 0.3, 'but the lane defender closes the window (integrity rule 4)');
  assert.ok(lane.completionProb < open.completionProb);
  assert.ok(lane.interceptionProb > open.interceptionProb);
  const lo = laneObstruction(w, qb.x, qb.y, z.x, z.y, {});
  assert.equal(lo.blocked, true);
  assert.ok(lo.clearance < 0.3 && lo.t > 0.4 && lo.t < 0.6);
  settle(() => { mike.x = z.x + 0.5; mike.y = z.y; });
  const covered = evaluateTarget(w, z.idx, {});
  assert.equal(covered.laneBlocked, false);
  assert.ok(covered.windowScore < 0.3);
  assert.ok(covered.separation < 1);
});

test('matchRules.classifyRelease reads releases from perceived motion', () => {
  const w = createWorld(defaultPlay({ defense: { coverageId: 'quarters_match' } }), { seed: 2, record: false });
  const fs = w.byId.FS;
  const y = w.byId.Y; // seam
  const h = w.byId.H; // shallow cross
  assert.equal(classifyRelease(w, fs, y), 'undeclared');
  for (let i = 0; i < 100; i++) step(w);
  assert.equal(classifyRelease(w, fs, y), 'vertical');
  assert.ok(['under', 'cross'].includes(classifyRelease(w, fs, h)), classifyRelease(w, fs, h));
  assert.equal(classifyRelease(w, fs, w.byId.LT), 'absent');
});
