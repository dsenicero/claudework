// BASELINE STUB - to be replaced.
// =====================================================================================================================
// WORK ORDER: ball.js - the football: snap, carry, 3D flight, tips, ground / out-of-bounds, arrival -> catch.resolve.
// =====================================================================================================================
// Engine contract (do not change these signatures):
//   init(world)              once, after createWorld. Nothing may be assumed about other subsystems' init order.
//   snapBall(world)          called by the engine on the snap tick (phase presnap -> live): ball.state = 'snap'.
//   update(world)            engine step 7, every tick, every phase. Owns ALL writes to world.ball.{x,y,z,vx,vy,vz}.
//   throwBall(world, spec)   called by qbBrain when the release happens. Puts the ball in the air and returns
//                            world.ball.throw (or null if nobody holds the ball).
//
// Ball state machine (world.ball.state):
//   'dead_presnap' -> 'snap' (snapBall) -> 'held' (reaches the QB; carrier = QB idx) -> 'air' (throwBall)
//   'air' -> 'held' (catch / interception, done by catch.resolve) | 'loose' (hit the ground, dropped, batted)
//   any  -> 'dead' (set by the engine when the play is finalized; never set it here)
//
// Reads:  world.P.gravity, .airDrag, .windEffect, .ballVelocityScale (already inside d.throwVelMax),
//         world.play.situation.weather, world.qb.pressure, players' d (throwVelMax, accuracySigmaAt, pressurePenalty,
//         heightIn), player.variance.qbAccuracy.
// Writes: world.ball (everything), world.stats.{throwTick, throwX, throwY, targetIdx, throwType, throwaway},
//         world.rng (throw error: exactly 4 draws per throw).
// Events: 'throw_release' (data: type, speed, angleDeg, dist, eta, aim, error, sigma, pressure),
//         'throwaway' (when spec.throwaway), 'incomplete' (ball hits the ground / lands out of bounds) followed by
//         endPlay(world, 'incomplete').  Tips: 'tip' (the full version; the stub has no tips).
// No omniscience: world.ball.throw.targetIdx / aimX / aimY are passer-private. Defenders and receivers learn about
// the flight only through perception.ballObservation() and predictLanding() below.
//
// What the full version must add (the stub does not):
//   * throw types that change the trajectory shape, not just speed and catch height (lob = high arc, back
//     shoulder = aim behind the receiver's hip, lead = aim in front), plus velocity error (yd/s), not only aim error;
//   * wind compensation by the passer (the stub lets wind push the ball off target), rain;
//   * tips at the line and by underneath defenders: reach test against d.jumpReach x P.tipReachScale along the
//     flight, 'tip' event, ball.throw.tipped = true, deflected velocity, ball stays 'air';
//   * a real 'loose' ball (bounce, roll) for batted passes;
//   * hand-offs / pitches if run plays are added.
// Helpers other modules rely on (keep them exported): estimateFlightTime, solveLaunch, predictLanding, stepFlight,
// throwSpeed, releaseHeight, THROW_TYPES.

import { DT, FIELD } from '../core/constants.js';
import { rngGauss } from '../core/rng.js';
import { emit, endPlay } from './events.js';
import { resolve as resolveCatch } from './catch.js';

/** Speed of the snap from the center to the quarterback (yd/s). */
export const SNAP_SPEED = 18;
/** Height the ball is carried at (yd). */
export const CARRY_HEIGHT = 1.1;
/** Steepest launch angle the solver will use (rad). */
export const MAX_LAUNCH_ANGLE = 0.82;

/** Throw types: fraction of the passer's throwVelMax and the height (yd) the ball is aimed to arrive at. */
export const THROW_TYPES = Object.freeze({
  bullet: Object.freeze({ speed: 1.0, aimZ: 1.4 }),
  lead: Object.freeze({ speed: 0.95, aimZ: 1.4 }),
  touch: Object.freeze({ speed: 0.85, aimZ: 1.5 }),
  lob: Object.freeze({ speed: 0.9, aimZ: 1.7 }),
  back_shoulder: Object.freeze({ speed: 0.92, aimZ: 1.5 }),
  high: Object.freeze({ speed: 0.95, aimZ: 2.4 }),
  low: Object.freeze({ speed: 0.95, aimZ: 0.6 }),
});

const SIM = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };

function num(v, d) {
  return typeof v === 'number' && Number.isFinite(v) ? v : d;
}

/** Launch speed (yd/s) of a throw type for a passer with derived stats `d`. Unknown type -> bullet. */
export function throwSpeed(d, type) {
  const t = THROW_TYPES[type] || THROW_TYPES.bullet;
  return num(d && d.throwVelMax, 20) * t.speed;
}

/** Height (yd) the ball leaves the passer's hand at. */
export function releaseHeight(player) {
  const h = player && player.d ? num(player.d.heightIn, 74) : 74;
  return (h / 36) * 1.05;
}

/**
 * Advance a flight state {x, y, z, vx, vy, vz} by dt: gravity P.gravity (yd/s^2), quadratic air drag P.airDrag
 * (1/yd) on the velocity relative to the wind (wx, wy in yd/s). Semi-implicit Euler; the same function is used by
 * update(), solveLaunch() and predictLanding() so their answers agree exactly.
 */
export function stepFlight(s, P, wx, wy, dt) {
  const k = num(P && P.airDrag, 0.003);
  const g = num(P && P.gravity, 10.725);
  const rx = s.vx - wx;
  const ry = s.vy - wy;
  const sp = Math.sqrt(rx * rx + ry * ry + s.vz * s.vz);
  s.vx -= k * sp * rx * dt;
  s.vy -= k * sp * ry * dt;
  s.vz -= (k * sp * s.vz + g) * dt;
  s.x += s.vx * dt;
  s.y += s.vy * dt;
  s.z += s.vz * dt;
}

// Height of a no-wind throw launched at `angle` when it has covered `dist` horizontally (-Infinity if it lands short).
// Writes the flight time into FLIGHT_T[0].
const FLIGHT_T = [0];
function heightAt(P, dist, speed, angle, z0) {
  const s = SIM;
  s.x = 0;
  s.y = 0;
  s.z = z0;
  s.vx = speed * Math.cos(angle);
  s.vy = 0;
  s.vz = speed * Math.sin(angle);
  let t = 0;
  for (let i = 0; i < 900; i++) {
    const px = s.x;
    const pz = s.z;
    stepFlight(s, P, 0, 0, DT);
    t += DT;
    if (s.x >= dist) {
      const f = s.x - px > 1e-9 ? (dist - px) / (s.x - px) : 1;
      FLIGHT_T[0] = t - DT + f * DT;
      return pz + (s.z - pz) * f;
    }
    if (s.z < -2 || s.vx < 0.5) break;
  }
  FLIGHT_T[0] = t;
  return -Infinity;
}

/**
 * Launch angle (rad above horizontal) for a throw of `speed` yd/s released at height z0 to pass through height
 * aimZ after `dist` yards, with drag and gravity from P (no wind). Lowest arc that gets there.
 * out = { ok, angle, time }; ok false = out of range (angle is then MAX_LAUNCH_ANGLE and the ball falls short).
 */
export function solveLaunch(P, dist, z0, aimZ, speed, out) {
  const o = out || {};
  let lo = -0.35;
  let hi = MAX_LAUNCH_ANGLE;
  if (!(dist > 0.05) || !(speed > 0)) {
    o.ok = dist <= 0.05;
    o.angle = 0;
    o.time = 0;
    return o;
  }
  if (heightAt(P, dist, speed, hi, z0) < aimZ) {
    // Out of range at the steepest angle: use the angle that carries farthest (coarse scan).
    let best = hi;
    let bestH = -Infinity;
    for (let a = 0.5; a <= MAX_LAUNCH_ANGLE + 1e-9; a += 0.04) {
      const h = heightAt(P, dist, speed, a, z0);
      if (h > bestH) {
        bestH = h;
        best = a;
      }
    }
    heightAt(P, dist, speed, best, z0);
    o.ok = false;
    o.angle = best;
    o.time = FLIGHT_T[0];
    return o;
  }
  for (let i = 0; i < 22; i++) {
    const mid = (lo + hi) / 2;
    if (heightAt(P, dist, speed, mid, z0) < aimZ) lo = mid;
    else hi = mid;
  }
  heightAt(P, dist, speed, hi, z0);
  o.ok = true;
  o.angle = hi;
  o.time = FLIGHT_T[0];
  return o;
}

/**
 * Quick flight-time estimate (s) for a throw of `speed` over `dist` yards with quadratic drag (flat-trajectory
 * closed form; within a few percent of solveLaunch for bullets). For QB evaluation loops that cannot afford a solve.
 */
export function estimateFlightTime(P, dist, speed) {
  const k = num(P && P.airDrag, 0.003);
  const v = speed * 0.97;
  if (!(v > 0)) return Infinity;
  if (k < 1e-6) return dist / v;
  return (Math.exp(k * dist) - 1) / (k * v);
}

/**
 * Where a ball seen at {x, y, z, vx, vy, vz} (e.g. a perception.ballObservation) will come down to height catchZ.
 * out = { x, y, t } (t seconds from the observation). Uses gravity and drag but not the wind (nobody sees wind).
 */
export function predictLanding(obs, P, catchZ, out) {
  const o = out || {};
  const s = SIM;
  s.x = obs.x;
  s.y = obs.y;
  s.z = obs.z;
  s.vx = obs.vx;
  s.vy = obs.vy;
  s.vz = obs.vz;
  const cz = num(catchZ, 1.4);
  const step = 2 * DT;
  let t = 0;
  for (let i = 0; i < 240; i++) {
    if (s.vz <= 0 && s.z <= cz) break;
    if (s.z <= 0) break;
    stepFlight(s, P, 0, 0, step);
    t += step;
  }
  o.x = s.x;
  o.y = s.y;
  o.t = t;
  return o;
}

function windOf(world, out) {
  const w = world.play && world.play.situation ? world.play.situation.weather : null;
  const eff = num(world.P.windEffect, 1);
  out.x = w ? num(w.windX, 0) * eff : 0;
  out.y = w ? num(w.windY, 0) * eff : 0;
  return out;
}

const WIND = { x: 0, y: 0 };
const LAUNCH = { ok: false, angle: 0, time: 0 };

/** Engine hook: nothing to prepare in the stub (the ball is placed by createWorld). */
export function init(world) {
  const b = world.ball;
  b.vx = 0;
  b.vy = 0;
  b.vz = 0;
}

/** Engine hook on the snap tick: the ball leaves the center's hands toward the quarterback. */
export function snapBall(world) {
  const b = world.ball;
  if (b.state !== 'dead_presnap') return;
  b.state = 'snap';
  b.carrier = -1;
}

/**
 * Put the ball in the air.
 * spec = { targetIdx (intended receiver idx, -1 for a throwaway), aimX, aimY (field-frame point the passer wants
 *          the ball to arrive at), aimZ? (arrival height, default from the type), type? (THROW_TYPES key, default
 *          'bullet'), speedFrac? (extra multiplier on the type's speed, 0.5..1), throwaway? }
 * Applies the passer's aim error (yards, Gaussian per axis): sigma = d.accuracySigmaAt(dist)
 *   x (1 + d.pressurePenalty x world.qb.pressure) x player.variance.qbAccuracy.
 * Returns world.ball.throw = { tick, fromX, fromY, fromZ, aimX, aimY, aimZ (ACTUAL arrival point incl. error),
 *   type, targetIdx, eta (s), tipped, passerIdx, intendedX, intendedY, speed, angle, inRange, tried: [] }.
 */
export function throwBall(world, spec) {
  const b = world.ball;
  if (b.state !== 'held' || b.carrier < 0) return null;
  const passer = world.players[b.carrier];
  const d = passer.d;
  const s = spec || {};
  const type = THROW_TYPES[s.type] ? s.type : 'bullet';
  const def = THROW_TYPES[type];
  const fromX = passer.x;
  const fromY = passer.y;
  const fromZ = releaseHeight(passer);
  const wantX = num(s.aimX, fromX + 10);
  const wantY = num(s.aimY, fromY);
  const aimZ = num(s.aimZ, def.aimZ);
  const dist0 = Math.sqrt((wantX - fromX) * (wantX - fromX) + (wantY - fromY) * (wantY - fromY));
  const pressure = world.qb ? num(world.qb.pressure, 0) : 0;
  const sigma = d.accuracySigmaAt(dist0) * (1 + num(d.pressurePenalty, 0) * pressure)
    * (passer.variance ? num(passer.variance.qbAccuracy, 1) : 1);
  const errX = rngGauss(world.rng) * sigma;
  const errY = rngGauss(world.rng) * sigma;
  const aimX = wantX + errX;
  const aimY = wantY + errY;
  const ddx = aimX - fromX;
  const ddy = aimY - fromY;
  const dist = Math.sqrt(ddx * ddx + ddy * ddy);
  let frac = num(s.speedFrac, 1);
  frac = frac < 0.5 ? 0.5 : frac > 1 ? 1 : frac;
  let speed = throwSpeed(d, type) * frac;
  solveLaunch(world.P, dist, fromZ, aimZ, speed, LAUNCH);
  if (!LAUNCH.ok && speed < num(d.throwVelMax, speed)) {
    // Out of range at this type's pace: he puts everything he has into it.
    speed = num(d.throwVelMax, speed);
    solveLaunch(world.P, dist, fromZ, aimZ, speed, LAUNCH);
  }
  const ux = dist > 1e-6 ? ddx / dist : 1;
  const uy = dist > 1e-6 ? ddy / dist : 0;
  const ch = Math.cos(LAUNCH.angle) * speed;
  b.x = fromX;
  b.y = fromY;
  b.z = fromZ;
  b.vx = ux * ch;
  b.vy = uy * ch;
  b.vz = Math.sin(LAUNCH.angle) * speed;
  b.state = 'air';
  b.carrier = -1;
  const targetIdx = typeof s.targetIdx === 'number' ? s.targetIdx : -1;
  b.throw = {
    tick: world.tick, fromX, fromY, fromZ, aimX, aimY, aimZ, type, targetIdx, eta: LAUNCH.time, tipped: false,
    passerIdx: passer.idx, intendedX: wantX, intendedY: wantY, speed, angle: LAUNCH.angle, inRange: LAUNCH.ok, tried: [],
  };
  const st = world.stats;
  st.throwTick = world.tick;
  st.throwX = fromX;
  st.throwY = fromY;
  st.targetIdx = targetIdx;
  st.throwType = type;
  st.throwaway = !!s.throwaway;
  const target = targetIdx >= 0 ? world.players[targetIdx] : null;
  const r2 = (v) => Math.round(v * 100) / 100;
  const data = {
    type, speed: r2(speed), angleDeg: r2((LAUNCH.angle * 180) / Math.PI), dist: r2(dist), eta: r2(LAUNCH.time),
    aimX: r2(aimX), aimY: r2(aimY), errX: r2(errX), errY: r2(errY), sigma: r2(sigma), pressure: r2(pressure), inRange: LAUNCH.ok,
  };
  if (s.throwaway) {
    emit(world, 'throwaway', { actor: passer, text: `${passer.id} throws the ball away.`, data });
  } else {
    emit(world, 'throw_release', {
      actor: passer,
      target: target || undefined,
      text: `${passer.id} releases a ${type.replace('_', ' ')} pass${target ? ` to ${target.id}` : ''}: ${data.dist} yd, ${data.eta}s in the air, ${Math.sqrt(errX * errX + errY * errY).toFixed(1)} yd off the aim point.`,
      data,
    });
  }
  return b.throw;
}

/** Engine step 7. */
export function update(world) {
  const b = world.ball;
  const st = b.state;
  if (st === 'held') {
    const c = world.players[b.carrier];
    if (c) {
      b.x = c.x;
      b.y = c.y;
      b.z = CARRY_HEIGHT;
      b.vx = c.vx;
      b.vy = c.vy;
      b.vz = 0;
    }
    return;
  }
  if (st === 'air') {
    windOf(world, WIND);
    stepFlight(b, world.P, WIND.x, WIND.y, DT);
    if (resolveCatch(world)) return;
    if (b.z <= 0) {
      b.z = 0;
      b.vx = 0;
      b.vy = 0;
      b.vz = 0;
      b.state = 'loose';
      const out = b.x <= 0 || b.x >= FIELD.LENGTH || b.y <= 0 || b.y >= FIELD.WIDTH;
      const t = b.throw && b.throw.targetIdx >= 0 ? world.players[b.throw.targetIdx] : null;
      const miss = t ? Math.sqrt((t.x - b.x) * (t.x - b.x) + (t.y - b.y) * (t.y - b.y)) : -1;
      emit(world, 'incomplete', {
        target: t || undefined,
        text: out ? 'Pass sails out of bounds: incomplete.' : `Pass falls incomplete${t ? `, ${miss.toFixed(1)} yd from ${t.id}` : ''}.`,
        data: { x: Math.round(b.x * 100) / 100, y: Math.round(b.y * 100) / 100, outOfBounds: out, missBy: Math.round(miss * 100) / 100 },
      });
      endPlay(world, 'incomplete', { x: b.x, y: b.y });
    }
    return;
  }
  if (st === 'snap') {
    const q = world.players[world.qb.idx];
    const dx = q.x - b.x;
    const dy = q.y - b.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    const stepLen = SNAP_SPEED * DT;
    if (dist <= stepLen + 0.6) {
      b.state = 'held';
      b.carrier = q.idx;
      b.x = q.x;
      b.y = q.y;
      b.z = CARRY_HEIGHT;
      b.vx = q.vx;
      b.vy = q.vy;
      b.vz = 0;
    } else {
      b.vx = (dx / dist) * SNAP_SPEED;
      b.vy = (dy / dist) * SNAP_SPEED;
      b.vz = 0;
      b.x += b.vx * DT;
      b.y += b.vy * DT;
      b.z = Math.min(CARRY_HEIGHT, b.z + 2.5 * DT);
    }
    return;
  }
  if (st === 'loose') {
    b.vx = 0;
    b.vy = 0;
    b.vz = 0;
    if (b.z < 0) b.z = 0;
    endPlay(world, 'incomplete', { x: b.x, y: b.y }); // the stub has no live loose ball
  }
}
