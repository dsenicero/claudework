import test from 'node:test';
import assert from 'node:assert/strict';
import { FIELD, PLAYER_COUNT, MAX_TICKS } from '../../src/core/constants.js';
import { DERIVED_FUNCTION_FIELDS } from '../../src/core/attributes.js';
import { defaultPlay, buildPlay, clonePlay } from '../../src/offense/playbuilder.js';
import {
  createWorld, offense, defense, getPlayer, eligibleReceivers, qbOf, ballCarrier, isOffenseIdx, timeSinceSnap,
  fieldX, fieldY, createMetrics, createStats, DEF_START, PLAYER_STATES,
} from '../../src/sim/world.js';

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}

// Everything derive() produced, minus the closures, for comparisons.
function dNumbers(p) {
  const out = {};
  for (const k of Object.keys(p.d)) if (DERIVED_FUNCTION_FIELDS.indexOf(k) < 0) out[k] = p.d[k];
  return out;
}

test('createWorld: 22 in-bounds players, offense 0..10 then defense 11..21', () => {
  const play = defaultPlay();
  const w = createWorld(play);
  assert.equal(w.players.length, PLAYER_COUNT);
  assert.equal(DEF_START, 11);
  for (let i = 0; i < w.players.length; i++) {
    const p = w.players[i];
    assert.equal(p.idx, i);
    assert.equal(p.team, i < 11 ? 'O' : 'D');
    assert.equal(w.byId[p.id], i);
    assert.ok(p.x > 0 && p.x < FIELD.LENGTH && p.y > 0 && p.y < FIELD.WIDTH, `${p.id} in bounds`);
    assert.equal(p.vx, 0);
    assert.equal(p.vy, 0);
    assert.equal(p.speed, 0);
    assert.equal(p.heading, i < 11 ? 0 : Math.PI);
    assert.equal(p.state, 'stance');
    assert.equal(p.engagedWith, -1);
    assert.equal(p.balance, 1);
    assert.equal(p.stun, 0);
    assert.equal(p.intent.mode, 'stand');
    assert.equal(p.intent.tx, p.x);
    assert.equal(p.intent.ty, p.y);
    assert.deepEqual(p.brain, {});
    assert.ok(p.d && p.d.maxSpeed > 5 && p.d.maxSpeed < 12);
    assert.ok(PLAYER_STATES.includes(p.state));
  }
  assert.deepEqual(w.players.slice(0, 11).map((p) => p.id), play.offense.players.map((p) => p.id));
  assert.deepEqual(w.players.slice(11).map((p) => p.id), play.defense.players.map((p) => p.id));
});

test('createWorld: positions come from align + losX / ballY', () => {
  const play = defaultPlay();
  const w = createWorld(play);
  assert.equal(w.losX, 45);
  assert.ok(Math.abs(w.ballY - FIELD.CENTER_Y) < 1e-9);
  assert.equal(w.firstDownX, 55);
  play.offense.players.forEach((src, i) => {
    assert.ok(Math.abs(w.players[i].x - (45 + src.align.dx)) < 1e-9);
    assert.ok(Math.abs(w.players[i].y - (w.ballY + src.align.dy)) < 1e-9);
    assert.equal(w.players[i].homeX, w.players[i].x);
    assert.equal(w.players[i].role, src.role);
  });
  play.defense.players.forEach((src, i) => {
    const p = w.players[11 + i];
    assert.ok(Math.abs(p.x - (45 + src.align.dx)) < 1e-9);
    assert.ok(p.x > w.losX, 'defense on its side of the ball');
    // every world owns its copy of the assignment (brains cache per-assignment state by identity: sharing the
    // play's object between worlds leaked one world's cache into the next)
    assert.deepEqual(p.assignment, src.assignment);
    assert.notEqual(p.assignment, src.assignment);
    assert.equal(p.role, null);
  });
  for (let i = 0; i < 11; i++) assert.ok(w.players[i].x < w.losX, 'offense behind the ball');
});

test('createWorld: initial world state per the contract', () => {
  const play = defaultPlay();
  const w = createWorld(play);
  assert.equal(w.tick, 0);
  assert.equal(w.time, 0);
  assert.equal(w.snapTick, 0);
  assert.equal(w.maxTick, MAX_TICKS);
  assert.equal(w.phase, 'presnap');
  assert.equal(w.play, play);
  assert.equal(typeof w.rng.s, 'number');
  assert.equal(w.P.gravity, 10.725);
  assert.deepEqual(w.ball, { x: 45, y: w.ballY, z: 0.15, vx: 0, vy: 0, vz: 0, state: 'dead_presnap', carrier: -1, throw: null });
  assert.deepEqual(w.events, []);
  assert.equal(w.result, null);
  assert.equal(w.dead, null);
  assert.ok(w.hist, 'perception history is initialised');
  assert.ok(w.recorder, 'full recorder by default');
  assert.equal(w.qb.idx, w.byId.QB);
  assert.equal(w.qb.readIdx, 0);
  assert.equal(w.qb.dropDone, false);
  assert.equal(w.qb.windup, 0);
  assert.equal(w.qb.pressure, 0);
  assert.equal(w.qb.targetIdx, -1);
  assert.ok(Math.abs(w.qb.visionHalfAngle - (32 * Math.PI) / 180) < 1e-9);
  assert.deepEqual(w.metrics, createMetrics());
  assert.deepEqual(w.stats, createStats());
  assert.equal(w.metrics.separation.length, PLAYER_COUNT);
});

test('createWorld: first-down marker is capped at the goal line', () => {
  const w = createWorld(buildPlay({ situation: { losX: 106, distance: 10 } }));
  assert.equal(w.firstDownX, FIELD.GOAL_FAR);
  const w2 = createWorld(buildPlay({ situation: { losX: 30, distance: 3 } }));
  assert.equal(w2.firstDownX, 33);
});

test('createWorld: record option', () => {
  const play = defaultPlay();
  assert.equal(createWorld(play, { record: false }).recorder, null);
  assert.equal(createWorld(play, { record: 'light' }).recorder.mode, 'light');
  assert.equal(createWorld(play, { record: true }).recorder.mode, 'full');
});

test('createWorld: seed option overrides play.seed and both are deterministic', () => {
  const play = defaultPlay();
  const a = createWorld(play);
  const b = createWorld(play);
  const c = createWorld(play, { seed: play.seed });
  const d = createWorld(play, { seed: 777 });
  assert.equal(a.seed, play.seed);
  assert.equal(a.rng.s, b.rng.s);
  assert.equal(a.rng.s, c.rng.s);
  assert.notEqual(a.rng.s, d.rng.s);
  for (let i = 0; i < 22; i++) {
    assert.deepEqual(dNumbers(a.players[i]), dNumbers(b.players[i]));
    assert.deepEqual(a.players[i].variance, b.players[i].variance);
  }
  assert.ok(a.players.some((p, i) => p.d.maxSpeed !== d.players[i].d.maxSpeed), 'another seed, another day');
});

test('createWorld: variance is sampled once; world.rng advances by exactly one draw whatever the roster', () => {
  const play = defaultPlay();
  const a = createWorld(play, { seed: 5 });
  const noVar = clonePlay(play);
  for (const k of Object.keys(noVar.variance)) noVar.variance[k] = 0;
  const b = createWorld(noVar, { seed: 5 });
  assert.equal(a.rng.s, b.rng.s, 'variance amounts do not shift the in-play random stream');
  for (const p of b.players) {
    assert.deepEqual(p.variance, { physical: 1, reaction: 1, skill: 1, recognition: 1, rush: 1, qbAccuracy: 1 });
  }
  assert.ok(a.players.some((p) => p.variance.physical !== 1));
  for (const p of a.players) {
    assert.ok(p.variance.physical >= 0.88 && p.variance.physical <= 1.08);
    assert.ok(p.variance.reaction >= 0.7 && p.variance.reaction <= 1.6);
    assert.ok(p.variance.qbAccuracy >= 0.7 && p.variance.qbAccuracy <= 1.5);
  }
});

test('createWorld: editing one player does not change any other player\'s variance sample', () => {
  const play = defaultPlay();
  const a = createWorld(play, { seed: 9 });
  const edited = clonePlay(play);
  edited.offense.players.find((p) => p.id === 'Z').attrs.spd = 99;
  const b = createWorld(edited, { seed: 9 });
  for (let i = 0; i < 22; i++) {
    if (a.players[i].id === 'Z') continue;
    assert.deepEqual(a.players[i].variance, b.players[i].variance);
    assert.deepEqual(dNumbers(a.players[i]), dNumbers(b.players[i]));
  }
  const za = a.players[a.byId.Z];
  const zb = b.players[b.byId.Z];
  assert.deepEqual(za.variance, zb.variance, 'same luck, better legs');
  assert.ok(zb.d.maxSpeed > za.d.maxSpeed, 'attributes are live');
});

test('createWorld: situation fatigue and params reach player.d', () => {
  const fresh = createWorld(defaultPlay(), { seed: 3 });
  const tired = createWorld(defaultPlay({ situation: { fatigue: 0.9 } }), { seed: 3 });
  const fast = createWorld(defaultPlay({ params: { topSpeedScale: 1.2 } }), { seed: 3 });
  for (let i = 0; i < 22; i++) {
    assert.ok(tired.players[i].d.maxSpeed < fresh.players[i].d.maxSpeed);
    assert.equal(tired.players[i].fatigue, 0.9);
    assert.ok(fast.players[i].d.maxSpeed > fresh.players[i].d.maxSpeed);
  }
  assert.equal(fast.P.topSpeedScale, 1.2);
});

test('createWorld: alignment variance moves only detached players, never linemen or the QB', () => {
  const base = createWorld(defaultPlay(), { seed: 11 });
  const jit = createWorld(defaultPlay({ variance: { alignment: 1 } }), { seed: 11 });
  let moved = 0;
  for (let i = 0; i < 22; i++) {
    const a = base.players[i];
    const b = jit.players[i];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (a.pos === 'OL' || a.pos === 'QB' || a.pos === 'DE' || a.pos === 'DT' || a.pos === 'RB') assert.equal(d, 0, `${a.id} exact`);
    if (d > 0) moved++;
    assert.ok(d < 2.2, 'jitter is small');
    if (i < 11) assert.equal(a.x, b.x, 'offense never moves along x (legality)');
    else assert.ok(b.x >= jit.losX + 1.5 || d === 0);
    assert.ok(b.y > 0 && b.y < FIELD.WIDTH);
  }
  assert.ok(moved >= 6, 'several detached players moved');
  assert.equal(base.rng.s, jit.rng.s);
});

test('createWorld never mutates the play (deep-frozen play works)', () => {
  const play = deepFreeze(defaultPlay());
  const before = JSON.stringify(play);
  const w = createWorld(play);
  assert.equal(w.players.length, 22);
  assert.equal(JSON.stringify(play), before);
});

test('createWorld: eligible receivers are the route runners', () => {
  const w = createWorld(defaultPlay());
  const ids = eligibleReceivers(w).map((p) => p.id).sort();
  assert.deepEqual(ids, ['H', 'RB', 'X', 'Y', 'Z']);
  for (const p of w.players) assert.equal(p.eligible, ids.includes(p.id));
  assert.deepEqual(w.eligible.map((i) => w.players[i].id).sort(), ids);
});

test('createWorld: pre-snap motion delays the snap and starts the motion man at his alignment', () => {
  const play = buildPlay({ motion: { playerId: 'H', type: 'jet' } });
  const w = createWorld(play);
  const src = play.offense.players.find((p) => p.id === 'H');
  const h = getPlayer(w, 'H');
  assert.ok(w.snapTick > 30, `snapTick ${w.snapTick}`);
  assert.equal(w.maxTick, w.snapTick + MAX_TICKS);
  assert.ok(Math.abs(h.x - (w.losX + src.align.dx)) < 1e-9);
  assert.ok(Math.abs(h.y - (w.ballY + src.align.dy)) < 1e-9);
  const end = src.motion.points[src.motion.points.length - 1];
  assert.ok(Math.abs(h.homeX - (w.losX + end.dx)) < 1e-9);
  assert.ok(Math.abs(h.homeY - (w.ballY + end.dy)) < 1e-9);
  assert.equal(h.motion, src.motion);
  assert.ok(timeSinceSnap(w) < 0);
});

test('createWorld rejects plays it cannot simulate', () => {
  assert.throws(() => createWorld(null), /required/);
  assert.throws(() => createWorld({ offense: { players: [] }, defense: { players: [] } }), /11 v 11/);
  const dup = clonePlay(defaultPlay());
  dup.defense.players[0].id = 'QB';
  assert.throws(() => createWorld(dup), /duplicate player id/);
  const noQb = clonePlay(defaultPlay());
  noQb.offense.players[0].id = 'Q1';
  noQb.offense.players[0].pos = 'WR';
  assert.throws(() => createWorld(noQb), /no quarterback/);
});

test('accessors', () => {
  const w = createWorld(defaultPlay());
  assert.equal(offense(w).length, 11);
  assert.equal(defense(w).length, 11);
  assert.ok(offense(w).every((p) => p.team === 'O'));
  assert.ok(defense(w).every((p) => p.team === 'D'));
  assert.equal(getPlayer(w, 'MIKE').id, 'MIKE');
  assert.equal(getPlayer(w, 'nobody'), null);
  assert.equal(qbOf(w).pos, 'QB');
  assert.equal(ballCarrier(w), null);
  w.ball.state = 'held';
  w.ball.carrier = w.byId.Z;
  assert.equal(ballCarrier(w).id, 'Z');
  assert.equal(isOffenseIdx(0), true);
  assert.equal(isOffenseIdx(10), true);
  assert.equal(isOffenseIdx(11), false);
  assert.equal(isOffenseIdx(-1), false);
  assert.equal(timeSinceSnap(w), 0);
  assert.equal(fieldX(w, 5), 50);
  assert.ok(Math.abs(fieldY(w, -3) - (FIELD.CENTER_Y - 3)) < 1e-9);
});

test('a world works for all coverages and personnel packages', () => {
  for (const coverageId of ['cover0_blitz', 'zone_blitz', 'quarters_match', 'cover2_man']) {
    for (const personnel of ['43', '34', 'nickel', 'dime', 'quarter']) {
      const w = createWorld(buildPlay({ defense: { coverageId, personnel } }));
      assert.equal(w.players.length, 22);
      for (const p of w.players) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.d.maxSpeed));
    }
  }
});
