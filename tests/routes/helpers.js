// Helpers for the route-runner tests: small synthetic worlds (a quarterback, receivers with hand-written routes and
// only the defenders a test needs) stepped with the real perception -> routeRunner -> kinematics loop.

import { DT } from '../../src/core/constants.js';
import { makeAttrs } from '../../src/core/attributes.js';
import { resolveParams } from '../../src/core/params.js';
import { makePlayer, makeWorld } from '../sim/helpers.js';
import { createMetrics, createStats } from '../../src/sim/world.js';
import { record } from '../../src/sim/perception.js';
import { integrate } from '../../src/sim/kinematics.js';
import { init, update } from '../../src/sim/routeRunner.js';

export const LOS = 35;
export const BALL_Y = 26.6667;

/** Every attribute at `rating`, then the overrides. */
export function flatAttrs(rating, overrides = {}) {
  const attrs = {};
  for (const k of Object.keys(makeAttrs('none'))) attrs[k] = rating;
  return { ...attrs, ...overrides };
}

/** Route literal: pts = [[dx, dy, cut?, speed?, pause?], ...]. */
export function route(pts, extra = {}) {
  return {
    name: extra.name ?? 'test',
    points: pts.map((q) => {
      const pt = { dx: q[0], dy: q[1], cut: q[2] ?? 'sharp', speed: q[3] ?? 1 };
      if (q[4]) pt.pause = q[4];
      return pt;
    }),
    releaseDelay: extra.releaseDelay ?? 0,
    stem: extra.stem ?? 'straight',
    afterEnd: extra.afterEnd ?? 'continue',
    option: extra.option ?? null,
  };
}

/**
 * Offensive player on a route. spec = { id, pos, attrs, x (default LOS - 0.5), y, role ('route'), route, params
 * (Coaching-Lab overrides baked into his derived numbers; pass the same ones to routeWorld) }.
 */
export function receiver(spec) {
  const p = makePlayer({ id: spec.id ?? 'Z', team: 'O', pos: spec.pos ?? 'WR', attrs: spec.attrs, x: spec.x ?? LOS - 0.5, y: spec.y ?? 10, heading: 0, state: 'stance', params: spec.params ? resolveParams(spec.params) : undefined });
  p.role = spec.role ?? 'route';
  p.route = spec.route ?? null;
  p.homeX = p.x;
  p.homeY = p.y;
  p.motion = null;
  p.block = null;
  p.eligible = true;
  p.variance = { physical: 1, reaction: 1, skill: 1, recognition: 1, rush: 1, qbAccuracy: 1 };
  return p;
}

/** Defender standing at (x, y) (he never moves unless the test moves him or gives him an intent). */
export function defender(spec) {
  const p = makePlayer({ id: spec.id ?? 'CB1', team: 'D', pos: spec.pos ?? 'CB', attrs: spec.attrs, x: spec.x, y: spec.y, heading: Math.PI, state: 'zone' });
  p.homeX = p.x;
  p.homeY = p.y;
  p.variance = { physical: 1, reaction: 1, skill: 1, recognition: 1, rush: 1, qbAccuracy: 1 };
  return p;
}

/**
 * World of 11 offense slots + defenders. `offense` = receivers (a QB is added at idx 0; the rest of the 11 are
 * blockers parked 23 yd behind the line with role 'block'), `defenders` = any number of defenders (idx 11...).
 */
export function routeWorld(offense, defenders = [], opts = {}) {
  const players = [];
  const qb = makePlayer({ id: 'QB', team: 'O', pos: 'QB', x: LOS - 5, y: BALL_Y, heading: 0, state: 'qb_set' });
  qb.role = 'qb';
  qb.route = null;
  qb.motion = null;
  qb.homeX = qb.x;
  qb.homeY = qb.y;
  players.push(qb);
  for (const p of offense) players.push(p);
  let k = 0;
  while (players.length < 11) {
    const b = makePlayer({ id: `OL${k}`, team: 'O', pos: 'OL', x: 12, y: 6 + 4 * k, heading: 0, state: 'block' }); // parked far behind the play
    b.role = 'block';
    b.route = null;
    b.motion = null;
    b.homeX = b.x;
    b.homeY = b.y;
    players.push(b);
    k++;
  }
  for (const d of defenders) players.push(d);
  const world = makeWorld(players, { phase: 'live', seed: opts.seed ?? 1, params: opts.params });
  world.losX = LOS;
  world.ballY = BALL_Y;
  world.qb = { idx: 0, readIdx: 0, lookX: LOS + 10, lookY: BALL_Y, visionHalfAngle: 0.56, dropDone: true, windup: 0, pressure: 0, pocketTime: 0, targetIdx: -1, scramble: false, lastEval: null };
  world.ball = { x: qb.x, y: qb.y, z: 1.1, vx: 0, vy: 0, vz: 0, state: 'held', carrier: 0, throw: null };
  world.metrics = createMetrics();
  world.stats = createStats();
  world.play = { offense: { players: [] }, defense: { players: [] }, situation: {} };
  init(world);
  return world;
}

/** One tick of the minimal loop: perception, the route brain, kinematics. `hook(world)` runs before the brain. */
export function tick(world, hook) {
  record(world);
  if (hook) hook(world);
  update(world);
  integrate(world);
  world.tick += 1;
  world.time = world.tick * DT;
}

/** Run `seconds` and return a per-tick trace of player `p`: [{ t, x, y, vx, vy, speed, heading, state, phase }]. */
export function trace(world, p, seconds, hook) {
  const out = [];
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) {
    tick(world, hook);
    out.push({ t: world.tick * DT, x: p.x, y: p.y, vx: p.vx, vy: p.vy, speed: p.speed, heading: p.heading, state: p.state, phase: p.brain.rr ? p.brain.rr.phase : '' });
  }
  return out;
}

/** First trace time at which pred(sample) holds, or Infinity. */
export function firstTime(tr, pred) {
  for (const s of tr) if (pred(s)) return s.t;
  return Infinity;
}
