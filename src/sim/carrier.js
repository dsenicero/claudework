// BASELINE STUB - to be replaced.
// =====================================================================================================================
// WORK ORDER: carrier.js - the ball carrier after the catch (and the interceptor on a return): running lanes,
// cuts away from pursuit, sideline awareness, going down / out of bounds.
// =====================================================================================================================
// Engine contract:
//   init(world)     once after createWorld.
//   update(world)   engine step 3, ONLY in phases 'after_catch' and 'return'. Owns the intent / state / brain of
//                   world.players[world.ball.carrier] (a scrambling quarterback in phase 'live' stays with qbBrain).
//
// Reads:  the carrier's own state, opponents through perception.observe(world, carrierIdx, oppIdx, ...), the field
//         (FIELD, world.firstDownX), own d.{maxSpeed, elusiveness, breakTackle}; cut limits from
//         kinematics.maxCornerSpeed(player, angle) - WITHOUT a depth class (route ratings do not apply to a runner).
// Writes: the carrier's intent / state ('carrier') / brain. Nothing else: tackles are pursuit.resolveTackles',
//         out of bounds / touchdown are the engine's.
// Events: none required (optional 'route_break'-style cut logging is not wanted here).
//
// What the full version must add: lane selection (score candidate headings by time-to-contact against every
// perceived pursuer's intercept course), cutbacks, stiff-arm / juke as physical moves whose outcome
// pursuit.resolveTackles decides, sideline and first-down awareness, sliding / giving himself up late in a half.
// Helpers other modules rely on: carrierGoalDir.

import { FIELD, OFFENSE_COUNT } from '../core/constants.js';
import { setIntent } from './kinematics.js';
import { observe } from './perception.js';

/** Defenders farther than this (yd) do not affect the baseline carrier's path. */
export const AVOID_RANGE = 7;
/** The baseline carrier aims this far ahead (yd). */
export const LOOK_AHEAD = 10;

const OBS = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };

/** +1 when the carrier runs toward x = 120 (offense), -1 toward x = 0 (a defender returning the ball). */
export function carrierGoalDir(player) {
  return player.idx < OFFENSE_COUNT ? 1 : -1;
}

/** Engine hook: nothing to prepare in the stub. */
export function init() {}

/** Engine step 3 (after_catch / return): run for the goal line, drifting away from the nearest pursuer ahead. */
export function update(world) {
  const b = world.ball;
  if (b.state !== 'held' || b.carrier < 0) return;
  if (world.phase !== 'after_catch' && world.phase !== 'return') return;
  const c = world.players[b.carrier];
  if (c.state === 'down') return;
  const dir = carrierGoalDir(c);
  const from = c.idx < OFFENSE_COUNT ? OFFENSE_COUNT : 0;
  const to = c.idx < OFFENSE_COUNT ? world.players.length : OFFENSE_COUNT;
  let nearD = Infinity;
  let nearY = 0;
  for (let i = from; i < to; i++) {
    if (world.players[i].state === 'down') continue;
    observe(world, c.idx, i, OBS);
    const dx = (OBS.x - c.x) * dir;
    if (dx < -1) continue; // already behind him
    const dy = OBS.y - c.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d < nearD) {
      nearD = d;
      nearY = dy;
    }
  }
  let ty = c.y;
  if (nearD < AVOID_RANGE) {
    const push = (1 - nearD / AVOID_RANGE) * 5;
    ty += nearY >= 0 ? -push : push;
  }
  const lo = 1.5;
  const hi = FIELD.WIDTH - 1.5;
  ty = ty < lo ? lo : ty > hi ? hi : ty;
  c.state = 'carrier';
  setIntent(c, c.x + dir * LOOK_AHEAD, ty, c.d.maxSpeed, 'run');
}
