// Synthetic worlds for the coverage tests: a contract-shaped world with hand-placed players, a scripted offense
// (receivers follow field-frame waypoints through kinematics) and the real perception -> coverage -> kinematics loop.
// Nothing here uses the offense's route runner, so the defense can only learn about a "route" by watching it be run.

import { DT, OFFENSE_COUNT } from '../../src/core/constants.js';
import { resolveParams } from '../../src/core/params.js';
import { makeRng } from '../../src/core/rng.js';
import { makeAttrs, makeBody, derive } from '../../src/core/attributes.js';
import { createMetrics, createStats } from '../../src/sim/world.js';
import { init as initPerception, record } from '../../src/sim/perception.js';
import { integrate, setIntent, arriveIntent, stopIntent, arriveSpeed } from '../../src/sim/kinematics.js';
import { init as initMatch } from '../../src/sim/matchRules.js';
import { init as initCoverage, update as updateCoverage } from '../../src/sim/coverageBrain.js';

export const LOS = 35;
export const BALL_Y = 26.6667;

function allAttrs(rating, overrides) {
  const attrs = {};
  for (const k of Object.keys(makeAttrs('none'))) attrs[k] = rating;
  return { ...attrs, ...(overrides || {}) };
}

function player(idx, spec, team, P) {
  const attrs = allAttrs(spec.rating ?? 75, spec.attrs);
  const body = makeBody('none', spec.body);
  const p = {
    idx, id: spec.id, team, pos: spec.pos ?? (team === 'O' ? 'WR' : 'CB'), label: spec.id, num: idx, name: spec.id,
    attrs, body, d: null,
    x: spec.x, y: spec.y, vx: 0, vy: 0, heading: team === 'O' ? 0 : Math.PI, speed: 0,
    state: 'stance', role: team === 'O' ? (spec.pos === 'QB' ? 'qb' : spec.path ? 'route' : 'block') : null,
    assignment: team === 'D' ? spec.assignment ?? null : null,
    intent: { tx: spec.x, ty: spec.y, speed: 0, mode: 'stand', faceX: undefined, faceY: undefined, arrive: false },
    brain: {}, engagedWith: -1, balance: 1, fatigue: 0, stun: 0,
    homeX: spec.x, homeY: spec.y, onLine: !!spec.onLine, eligible: team === 'O' && !!spec.path,
    variance: { physical: 1, reaction: 1, skill: 1, recognition: 1, rush: 1, qbAccuracy: 1 },
    // test-only script (offense): waypoints in the field frame
    script: team === 'O' && spec.path ? { path: spec.path, i: 0, delay: spec.delay ?? 0, after: spec.after ?? 'continue', frac: spec.speedFrac ?? 1 } : null,
  };
  p.d = derive(p, P);
  return p;
}

/**
 * buildWorld({ receivers: [{ id, pos?, x, y, rating?, attrs?, path: [{x, y}], delay?, after?: 'continue'|'stop' }],
 *              defenders: [{ id, pos?, x, y, rating?, attrs?, assignment }], seed?, params?, qb?: {x, y}, phase? })
 * Offense: QB (idx 0), five linemen, the given receivers, inert fillers. Defense: the given defenders, then fillers who
 * "rush" from a parking spot far from the play (they never move: no line play runs here).
 */
export function buildWorld(spec) {
  const P = resolveParams(spec.params);
  const players = [];
  const qb = spec.qb ?? { x: LOS - 5, y: BALL_Y };
  players.push(player(0, { id: 'QB', pos: 'QB', x: qb.x, y: qb.y, rating: 75 }, 'O', P));
  const ol = ['LT', 'LG', 'C', 'RG', 'RT'];
  for (let i = 0; i < 5; i++) players.push(player(players.length, { id: ol[i], pos: 'OL', x: LOS - 0.5, y: BALL_Y + (2 - i) * 1.5, onLine: true }, 'O', P));
  for (const r of spec.receivers ?? []) players.push(player(players.length, r, 'O', P));
  let f = 0;
  while (players.length < OFFENSE_COUNT) players.push(player(players.length, { id: `OX${f}`, pos: 'OL', x: LOS - 9, y: BALL_Y - 2 + (f++) }, 'O', P));
  if (players.length !== OFFENSE_COUNT) throw new Error('too many offensive players');
  for (const d of spec.defenders ?? []) players.push(player(players.length, d, 'D', P));
  f = 0;
  while (players.length < 22) {
    players.push(player(players.length, { id: `DX${f}`, pos: 'DT', x: LOS + 1 + f * 0.01, y: 1.5 + (f++) * 1.2, assignment: { type: 'rush', lane: 'A_L', delay: 0, move: 'auto' } }, 'D', P));
  }
  const byId = {};
  players.forEach((p, i) => { byId[p.id] = i; });
  const world = {
    tick: 0, time: 0, snapTick: spec.snapTick ?? 0, maxTick: 900, phase: spec.phase ?? 'live', seed: spec.seed ?? 1,
    rng: makeRng(spec.seed ?? 1), play: null, P, losX: LOS, ballY: BALL_Y, firstDownX: LOS + 10,
    players, byId, eligible: players.filter((p) => p.eligible).map((p) => p.idx),
    ball: { x: qb.x, y: qb.y, z: 1.1, vx: 0, vy: 0, vz: 0, state: 'held', carrier: 0, throw: null },
    qb: { idx: 0, lookX: qb.x + 15, lookY: qb.y, windup: 0, scramble: false, pressure: 0 },
    hist: null, events: [], result: null, recorder: null, metrics: createMetrics(), stats: createStats(), dead: null, ready: true,
  };
  initPerception(world);
  initMatch(world);
  initCoverage(world);
  return world;
}

function runScript(world, p) {
  const s = p.script;
  const t = (world.tick - world.snapTick) * DT;
  if (t < s.delay) { stopIntent(p); return; }
  p.state = 'route';
  const vm = p.d.maxSpeed * s.frac;
  while (s.i < s.path.length) {
    const wp = s.path[s.i];
    const dx = wp.x - p.x;
    const dy = wp.y - p.y;
    if (dx * dx + dy * dy > (wp.sharp ? 0.05 : 0.36)) break;
    s.i++;
  }
  if (s.i < s.path.length) {
    const wp = s.path[s.i];
    // a `sharp` waypoint is a real break: brake into it, plant, redirect (no route runner here, so the script does it)
    const sp = wp.sharp ? Math.min(vm, arriveSpeed(p, Math.hypot(wp.x - p.x, wp.y - p.y), wp.cutSpeed ?? 1.5)) : vm;
    setIntent(p, wp.x, wp.y, sp, 'run');
    return;
  }
  const n = s.path.length;
  const last = s.path[n - 1];
  if (s.after === 'stop' || n === 0) { arriveIntent(p, last.x, last.y, vm, 'run'); return; }
  const prev = n > 1 ? s.path[n - 2] : { x: p.homeX, y: p.homeY };
  const dx = last.x - prev.x;
  const dy = last.y - prev.y;
  const l = Math.hypot(dx, dy) || 1;
  setIntent(p, last.x + (dx / l) * 60, last.y + (dy / l) * 60, vm, 'run');
}

/** One engine-like tick: perception, scripted offense, optional hook, coverage brain, kinematics. */
export function tick(world, hook) {
  record(world);
  for (let i = 0; i < OFFENSE_COUNT; i++) {
    const p = world.players[i];
    if (p.script && world.phase !== 'presnap') runScript(world, p);
  }
  if (hook) hook(world);
  updateCoverage(world);
  integrate(world);
  // the QB "holds" the ball
  if (world.ball.state === 'held') {
    const c = world.players[world.ball.carrier];
    world.ball.x = c.x;
    world.ball.y = c.y;
  }
  world.tick += 1;
  world.time = world.tick * DT;
}

/** Run until `seconds` after the snap; `each(world)` is called after every tick. */
export function run(world, seconds, each, hook) {
  const end = world.snapTick + Math.round(seconds / DT);
  while (world.tick < end) {
    tick(world, hook);
    if (each) each(world);
  }
  return world;
}

export function P(world, id) {
  return world.players[world.byId[id]];
}

export function eventsOf(world, type) {
  return world.events.filter((e) => e.type === type);
}

/** Throw a ball by hand: a drag-free ballistic flight from the QB to (tx, ty) taking `time` seconds, caught at 1.4 yd. */
export function launchBall(world, tx, ty, time) {
  const b = world.ball;
  const g = world.P.gravity;
  b.state = 'air';
  b.carrier = -1;
  b.z = 2;
  b.vx = (tx - b.x) / time;
  b.vy = (ty - b.y) / time;
  b.vz = (1.4 - b.z + 0.5 * g * time * time) / time;
  b.throw = { tick: world.tick, fromX: b.x, fromY: b.y, fromZ: b.z, type: 'bullet', eta: time, tipped: false, passerIdx: 0, tried: [] };
  world.phase = 'ball_in_air';
}

/** Advance a hand-thrown ball one tick (call from a `hook`). */
export function flyBall(world) {
  const b = world.ball;
  if (b.state !== 'air') return;
  b.x += b.vx * DT;
  b.y += b.vy * DT;
  b.z += b.vz * DT;
  b.vz -= world.P.gravity * DT;
  if (b.z <= 0) { b.state = 'dead'; b.z = 0; b.vx = 0; b.vy = 0; b.vz = 0; }
}

export const man = (targetId, technique = 'off', leverage = 'head', cushion = 7) => ({ type: 'man', targetId, technique, leverage, cushion });
