// Test helpers for the ball / catch area: a 22-player synthetic world (offense idx 0..10, defense 11..21) with
// everybody parked far from the action, plus tools to place players, throw an exact ball and fly it to a result.

import { DT } from '../../src/core/constants.js';
import { makeRng } from '../../src/core/rng.js';
import { derive } from '../../src/core/attributes.js';
import { createStats } from '../../src/sim/world.js';
import { init as initBall, throwBall, update as updateBall } from '../../src/sim/ball.js';
import { makeFullWorld } from '../sim/helpers.js';

export const QB = 0;
export const WR = 1;
export const WR2 = 2;
export const DB = 11;
export const DB2 = 12;
export const DL = 13;

/** World with the QB at (30, 26.67) and the other 21 players parked out of the way (and not eligible). */
export function makeBallWorld(opts = {}) {
  const w = makeFullWorld(opts);
  w.stats = createStats();
  w.dead = null;
  w.play = opts.play ?? null;
  w.qb = { idx: QB, lookX: 45, lookY: 26.67, pressure: 0, scramble: false };
  w.losX = opts.losX ?? 35;
  for (let i = 0; i < w.players.length; i++) {
    const p = w.players[i];
    p.x = 3 + (i % 11) * 0.9;
    p.y = i < 11 ? 2 : 51;
    p.vx = 0;
    p.vy = 0;
    p.eligible = false;
    p.variance = { physical: 1, reaction: 1, skill: 1, recognition: 1, rush: 1, qbAccuracy: 1 };
    p.state = i < 11 ? 'route' : 'zone';
  }
  const q = w.players[QB];
  q.id = 'QB';
  q.pos = 'QB';
  q.x = opts.qbX ?? 30;
  q.y = opts.qbY ?? 26.67;
  q.heading = 0;
  q.state = 'qb_set';
  initBall(w);
  hold(w);
  return w;
}

/** Re-derive a player's numbers after changing attrs / body / pos. */
export function setAttrs(world, idx, attrs, body) {
  const p = world.players[idx];
  Object.assign(p.attrs, attrs || {});
  if (body) Object.assign(p.body, body);
  p.d = derive(p, world.P);
  return p;
}

/** Put a player on a spot (optionally moving, facing, eligible...). */
export function place(world, idx, x, y, o = {}) {
  const p = world.players[idx];
  p.x = x;
  p.y = y;
  p.vx = o.vx ?? 0;
  p.vy = o.vy ?? 0;
  p.speed = Math.hypot(p.vx, p.vy);
  if (o.heading !== undefined) p.heading = o.heading;
  else if (p.speed > 0.5) p.heading = Math.atan2(p.vy, p.vx);
  if (o.lookAt !== undefined) p.brain.lookAt = o.lookAt;
  if (o.eligible !== undefined) p.eligible = o.eligible;
  else if (idx < 11 && idx !== QB) p.eligible = true;
  if (o.pos) p.pos = o.pos;
  if (o.id) p.id = o.id;
  if (o.state) p.state = o.state;
  if (o.engagedWith !== undefined) p.engagedWith = o.engagedWith;
  return p;
}

/** Give the ball back to the QB and reset everything a throw touches (same players, new seed). */
export function hold(world, seed) {
  const q = world.players[world.qb.idx];
  const b = world.ball;
  b.state = 'held';
  b.carrier = q.idx;
  b.x = q.x;
  b.y = q.y;
  b.z = 1.1;
  b.vx = 0;
  b.vy = 0;
  b.vz = 0;
  b.throw = null;
  b.windupTick = -1;
  world.tick = 100;
  world.time = world.tick * DT;
  world.events.length = 0;
  world.dead = null;
  world.stats = createStats();
  if (seed !== undefined) world.rng = makeRng(seed);
  for (const p of world.players) if (p.state === 'carrier') p.state = p.idx < 11 ? 'route' : 'zone';
  return world;
}

/** Throw with ZERO execution error (variance.qbAccuracy = 0) unless o.error is true. Returns ball.throw. */
export function throwTo(world, x, y, o = {}) {
  const q = world.players[world.qb.idx];
  q.variance.qbAccuracy = o.error ? 1 : 0;
  return throwBall(world, { targetIdx: o.targetIdx ?? -1, aimX: x, aimY: y, aimZ: o.aimZ, type: o.type ?? 'bullet', clearance: o.clearance, throwaway: o.throwaway, hit: o.hit, speedFrac: o.speedFrac });
}

/**
 * Advance the ball (and move players along their velocities) until the play is dead or the ball is held again.
 * onTick(world) runs before each ball update. Returns the event types seen, in order.
 */
export function flyOut(world, o = {}) {
  const max = o.maxTicks ?? 600;
  for (let i = 0; i < max; i++) {
    world.tick += 1;
    world.time = world.tick * DT;
    for (const p of world.players) {
      p.x += p.vx * DT;
      p.y += p.vy * DT;
    }
    if (o.onTick) o.onTick(world);
    updateBall(world);
    if (world.dead || world.ball.state !== 'air') break;
  }
  return world.events.map((e) => e.type);
}

export function count(arr, v) {
  let n = 0;
  for (const a of arr) if (a === v) n++;
  return n;
}

export function lastOf(world, type) {
  for (let i = world.events.length - 1; i >= 0; i--) if (world.events[i].type === type) return world.events[i];
  return undefined;
}
