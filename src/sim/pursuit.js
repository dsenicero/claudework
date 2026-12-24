// BASELINE STUB - to be replaced.
// =====================================================================================================================
// WORK ORDER: pursuit.js - everybody chasing the ball carrier, and the tackle itself.
// =====================================================================================================================
// Engine contract:
//   init(world)             once after createWorld.
//   update(world)           engine step 4 (last defense brain). Called when phase is 'after_catch' or 'return', and
//                           also in 'live' while world.qb.scramble is true. Owns the intent / state / brain of every
//                           player on the team that does NOT have the ball (the defense after a catch or on a
//                           scramble; all eleven offensive players after an interception), except players locked in
//                           a block (engagedWith >= 0; linePlay releases them when the ball is caught).
//   resolveTackles(world)   engine step 8 (after ball.update), every tick. Contact between the carrier and the
//                           opponents within reach: tackle / broken tackle / missed tackle.
//                           NOT the sack: a quarterback with the ball BEHIND the line in phase 'live' belongs to
//                           linePlay.resolveEngagements. A quarterback past the line is a runner and belongs here.
//
// Reads:  the carrier through perception.observe (update) and directly (resolveTackles: contact is physical),
//         d.{maxSpeed, pursuitAngleSkill, tackleRange, tackleSkill, openFieldTackle, hitPower, mass} of the tackler,
//         d.{breakTackle, elusiveness, mass} of the carrier, world.P.tackleDifficulty.
// Writes: pursuers' intent / state ('pursue') / brain; in resolveTackles: carrier.state = 'down', player.stun of a
//         defender who misses, velocity through kinematics.applyImpulse, world.stats.tacklerIdx, world.rng draws.
// Events: 'tackle' (data: dist, closingSpeed, angle, prob, roll) + endPlay(world, 'tackle', { x, y, byIdx });
//         'broken_tackle', 'missed_tackle' (the full version).
//
// Integrity: a tackle is not a dice roll divorced from geometry - probability from closing speed, approach angle,
// reach, mass and the attributes above, one logged draw. The stub has NO misses: first contact ends the play.
//
// What the full version must add: pursuit angles scaled by d.pursuitAngleSkill (poor angles chase the carrier's
// current position, good ones the intercept point), leverage / force / cutback responsibilities, gang tackles,
// broken and missed tackles with physical consequences (stun on the defender, speed loss on the carrier),
// forward progress, hits that jar the ball loose at the catch point.
// Helpers other modules rely on: carrierIdx, pursuitPoint.

import { OFFENSE_COUNT } from '../core/constants.js';
import { intercept } from '../core/vec.js';
import { setIntent } from './kinematics.js';
import { observe } from './perception.js';
import { emit, endPlay } from './events.js';

/** Fraction of top speed a pursuer plans his intercept with. */
export const PURSUIT_SPEED_FRAC = 0.95;

const OBS = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };
const HIT = { ok: false, t: 0, x: 0, y: 0 };

/** Index of the player who holds the ball, or -1. */
export function carrierIdx(world) {
  const b = world.ball;
  return b.state === 'held' && b.carrier >= 0 ? b.carrier : -1;
}

/**
 * Where `pursuerIdx` should run to cut off `targetIdx`, from his reaction-delayed view of the target.
 * out = { x, y, t, ok } (falls back to the target's perceived position when he cannot be caught).
 */
export function pursuitPoint(world, pursuerIdx, targetIdx, out) {
  const o = out || {};
  const p = world.players[pursuerIdx];
  observe(world, pursuerIdx, targetIdx, OBS);
  const tx = OBS.x + OBS.vx * OBS.age;
  const ty = OBS.y + OBS.vy * OBS.age;
  intercept(p.x, p.y, p.d.maxSpeed * PURSUIT_SPEED_FRAC, tx, ty, OBS.vx, OBS.vy, HIT);
  if (HIT.ok && HIT.t < 6) {
    o.x = HIT.x;
    o.y = HIT.y;
    o.t = HIT.t;
    o.ok = true;
  } else {
    o.x = tx;
    o.y = ty;
    o.t = Infinity;
    o.ok = false;
  }
  return o;
}

/** Engine hook: nothing to prepare in the stub. */
export function init() {}

const PT = { x: 0, y: 0, t: 0, ok: false };

/** Engine step 4 (after_catch / return / scramble): everyone on the other team takes an intercept course. */
export function update(world) {
  const ci = carrierIdx(world);
  if (ci < 0) return;
  const from = ci < OFFENSE_COUNT ? OFFENSE_COUNT : 0;
  const to = ci < OFFENSE_COUNT ? world.players.length : OFFENSE_COUNT;
  for (let i = from; i < to; i++) {
    const p = world.players[i];
    if (p.state === 'down' || p.engagedWith >= 0) continue;
    pursuitPoint(world, i, ci, PT);
    p.state = 'pursue';
    setIntent(p, PT.x, PT.y, p.d.maxSpeed, 'run');
  }
}

/** Engine step 8: baseline - the nearest opponent within his tackle range brings the carrier down. */
export function resolveTackles(world) {
  const ci = carrierIdx(world);
  if (ci < 0 || world.dead) return;
  const c = world.players[ci];
  const phase = world.phase;
  const runner = phase === 'after_catch' || phase === 'return' || (ci === world.qb.idx && phase === 'live' && c.x >= world.losX);
  if (!runner || c.state === 'down') return;
  const from = ci < OFFENSE_COUNT ? OFFENSE_COUNT : 0;
  const to = ci < OFFENSE_COUNT ? world.players.length : OFFENSE_COUNT;
  let best = -1;
  let bestD = Infinity;
  for (let i = from; i < to; i++) {
    const p = world.players[i];
    if (p.state === 'down' || p.stun > 0 || p.engagedWith >= 0) continue;
    const dx = p.x - c.x;
    const dy = p.y - c.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d <= p.d.tackleRange && d < bestD) {
      bestD = d;
      best = i;
    }
  }
  if (best < 0) return;
  const t = world.players[best];
  const rvx = t.vx - c.vx;
  const rvy = t.vy - c.vy;
  c.state = 'down';
  world.stats.tacklerIdx = best;
  emit(world, 'tackle', {
    actor: t,
    target: c,
    text: `${t.id} tackles ${c.id} ${ci < OFFENSE_COUNT ? `after a gain of ${(c.x - world.losX).toFixed(1)} yd` : `at the ${c.x.toFixed(0)}`}.`,
    data: { dist: Math.round(bestD * 100) / 100, closingSpeed: Math.round(Math.sqrt(rvx * rvx + rvy * rvy) * 100) / 100, x: Math.round(c.x * 100) / 100, y: Math.round(c.y * 100) / 100 },
  });
  endPlay(world, 'tackle', { x: c.x, y: c.y, byIdx: best });
}
