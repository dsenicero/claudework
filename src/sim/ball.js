// ball.js - the football: snap, carry, 3D flight, the throw (solver + execution error), ground / out of bounds.
// =====================================================================================================================
// Engine contract (signatures are fixed by docs/SUBSYSTEMS.md 7.7):
//   init(world)              once, after createWorld.
//   snapBall(world)          engine, on the snap tick: the ball leaves the center (ball.state = 'snap').
//   update(world)            engine step 7, every tick, every phase. Owns ALL writes to world.ball.{x,y,z,vx,vy,vz}
//                            (catch.js writes them at a touch).
//   throwBall(world, spec)   qbBrain, at the release. Puts the ball in the air; returns world.ball.throw (or null when
//                            nobody holds the ball).
//
// Ball state machine (world.ball.state):
//   'dead_presnap' -> 'snap' (in the air between the center and the quarterback: 0.25-0.4 s from the shotgun, an
//   immediate exchange under center) -> 'held' -> 'air' (throwBall) -> 'held' (catch / interception, catch.js) |
//   'loose' (on the ground: incomplete).  'dead' is the engine's.
//   A tipped / dropped / batted ball STAYS 'air' with a deflected velocity until somebody catches it or it lands.
//
// Flight physics (stepFlight, shared by update, the solver and predictLanding so they agree exactly):
//   a = -k |v| v  -  g z^  +  k WIND_COUPLING |v| w        k = P.airDrag (1/yd), g = P.gravity (yd/s^2),
//   w = play.situation.weather.{windX, windY} (yd/s; 1 yd/s is about 2 mph) x P.windEffect.
//   Semi-implicit Euler at DT. The wind term is a deliberate simplification: a football presents far more area to a
//   cross wind than nose-on, so the wind pushes WIND_COUPLING times harder than nose-on drag alone would.
//
// The throw:
//   solveThrow(...)   pure launch solver (bisection against the real integrator, so it lands on the aim point WITH
//                     drag): bullet / lead / high / low / back_shoulder = flattest arc at the type's pace; touch = a
//                     slower, higher arc, optionally the flattest one that clears an obstacle {dist, height}; lob =
//                     fixed 47 degree launch, pace solved (maximum hang). Reports inRange: false honestly.
//   throwBall(...)    solves for the INTENDED point (partly compensating for the wind), then applies the passer's
//                     execution error as PHYSICAL launch errors - yaw (rad), pace (fraction), pitch (rad) - three
//                     Gaussian draws (6 uniform draws from world.rng per throw, always) whose sigma is
//                       d.accuracySigmaAt(accDist)                  short / medium / deep accuracy (sac / mac / dac);
//                                                                   P.throwAccuracyScale is already inside it;
//                                                                   accDist = (air distance + depth past the line) / 2
//                       x (1 + d.pressurePenalty x world.qb.pressure)   tup, P.pressureSensitivity
//                       x platform (feet not set / on the run)      1 + 0.07 x his speed (<= 1.7), + 0.15 scrambling
//                       x hit (stunned or a defender on him)        x (1.5 + 0.9 pressurePenalty): 2.4 for an average
//                                                                   passer; and the ball flutters (pace x 0.72)
//                       x (1 + 0.35 rain)  x  player.variance.qbAccuracy (play.variance.qbAccuracy).
//                     The resulting trajectory is then simulated to record where the ball will actually be.
//
// Reads:  world.P.{gravity, airDrag, windEffect}, play.situation.weather, world.qb.{pressure, scramble, idx},
//         the passer's d.{throwVelMax, accuracySigmaAt, pressurePenalty, heightIn}, attrs.awr (wind judgement),
//         player.variance.qbAccuracy, x, y, vx, vy, stun, defenders' positions (contact at the release).
// Writes: world.ball (everything), world.stats.{throwTick, throwX, throwY, targetIdx, throwType, throwaway}, world.rng.
// Events: 'throw_release', 'throwaway', 'incomplete' (+ endPlay 'incomplete'). 'tip' / 'pbu' come from catch.js.
// No omniscience: ball.throw.targetIdx / aimX / aimY / intendedX / intendedY are passer-private. Everybody else learns
// about the flight through perception.ballObservation() and predictLanding().

import { DT, FIELD, OFFENSE_COUNT, inBounds } from '../core/constants.js';
import { rngGauss } from '../core/rng.js';
import { emit, endPlay } from './events.js';
import { resolve as resolveCatch, classifyThrowMiss } from './catch.js';

/** Nominal speed of the snap (yd/s); the actual travel time is clamped to SNAP_MIN_SEC..SNAP_MAX_SEC. */
export const SNAP_SPEED = 18;
/** A quarterback closer than this (yd) to the ball takes a direct exchange (under center). */
export const UNDER_CENTER_DIST = 1.6;
/** Shortest / longest time (s) a shotgun or pistol snap is in the air. */
export const SNAP_MIN_SEC = 0.25;
export const SNAP_MAX_SEC = 0.4;
/** Height the ball is carried at (yd). */
export const CARRY_HEIGHT = 1.1;
/** Most the held ball's height changes in one tick (yd): 6 yd/s, the speed of a tuck. */
export const TUCK_STEP = 0.1;
/** Steepest launch angle the solver will use (rad, 47 degrees). */
export const MAX_LAUNCH_ANGLE = 0.82;
/** Launch angle of a lob (rad): the steepest the solver allows = maximum hang time. */
export const LOB_ANGLE = MAX_LAUNCH_ANGLE;
/** How much harder the wind pushes on the ball than nose-on drag alone would (see the header). */
export const WIND_COUPLING = 8;
/** Clearance (yd) a touch pass keeps above the obstacle it is asked to clear. */
export const CLEARANCE_MARGIN = 0.3;
/** Launch-error split: pace error (fraction of speed) and pitch error (rad), per yard of sigma per yard of throw. */
export const PACE_ERROR_SHARE = 0.4;
export const PITCH_ERROR_SHARE = 0.4;
/** A ball more than this far (yd) outside the field in the air is dead. */
export const OUT_OF_PLAY_MARGIN = 6;

/**
 * Throw types: `speed` = fraction of the passer's d.throwVelMax, `aimZ` = default arrival height (yd), `arc` =
 * trajectory family ('flat' lowest arc at that pace, 'touch' slower and higher, 'lob' fixed steep launch).
 */
export const THROW_TYPES = Object.freeze({
  bullet: Object.freeze({ speed: 1.0, aimZ: 1.4, arc: 'flat' }),
  lead: Object.freeze({ speed: 0.95, aimZ: 1.4, arc: 'flat' }),
  touch: Object.freeze({ speed: 0.8, aimZ: 1.5, arc: 'touch' }),
  lob: Object.freeze({ speed: 0.9, aimZ: 1.7, arc: 'lob' }),
  back_shoulder: Object.freeze({ speed: 0.9, aimZ: 1.6, arc: 'flat' }),
  high: Object.freeze({ speed: 0.95, aimZ: 2.8, arc: 'flat' }),
  low: Object.freeze({ speed: 0.95, aimZ: 0.5, arc: 'flat' }),
});

/** Yards a 'lead' throw is placed further along the receiver's path / a 'back_shoulder' throw behind it and outside. */
export const LEAD_EXTRA = 1.0;
export const BACK_SHOULDER_SHORT = 1.2;
export const BACK_SHOULDER_OUTSIDE = 0.6;

function num(v, d) {
  return typeof v === 'number' && Number.isFinite(v) ? v : d;
}

function r2(v) {
  const r = Math.round(v * 100) / 100;
  return r === 0 || !Number.isFinite(r) ? 0 : r;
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

// ---------------------------------------------------------------------------------------------------------------------
// Flight
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Advance a flight state {x, y, z, vx, vy, vz} by dt: gravity P.gravity, quadratic drag P.airDrag, wind (wx, wy in
 * yd/s, already scaled by P.windEffect). Semi-implicit Euler.
 */
export function stepFlight(s, P, wx, wy, dt) {
  const k = num(P && P.airDrag, 0.002);
  const g = num(P && P.gravity, 10.725);
  const sp = Math.sqrt(s.vx * s.vx + s.vy * s.vy + s.vz * s.vz);
  const ks = k * sp;
  s.vx += (-ks * s.vx + ks * WIND_COUPLING * wx) * dt;
  s.vy += (-ks * s.vy + ks * WIND_COUPLING * wy) * dt;
  s.vz -= (ks * s.vz + g) * dt;
  s.x += s.vx * dt;
  s.y += s.vy * dt;
  s.z += s.vz * dt;
}

const SIM = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };
// Result of the last fly(): t = time at `dist` (or at the ground when short), apex = highest point up to there,
// probeZ = height at the probe distance (NaN when there is none), short = landed before `dist`.
const FL = { t: 0, apex: 0, probeZ: NaN, short: false, landX: 0 };
const SHORT_BASE = -1000;

// No-wind flight in the vertical plane: height at horizontal distance `dist`, or SHORT_BASE + (distance carried) when
// the ball lands short (a continuous, increasing-with-carry stand-in so searches still work).
function fly(P, dist, speed, angle, z0, probe) {
  const s = SIM;
  s.x = 0;
  s.y = 0;
  s.z = z0;
  s.vx = speed * Math.cos(angle);
  s.vy = 0;
  s.vz = speed * Math.sin(angle);
  let t = 0;
  let apex = z0;
  FL.probeZ = NaN;
  FL.short = false;
  const useProbe = probe > 0 && probe < dist;
  for (let i = 0; i < 1200; i++) {
    const px = s.x;
    const pz = s.z;
    stepFlight(s, P, 0, 0, DT);
    t += DT;
    if (s.z > apex) apex = s.z;
    if (useProbe && px < probe && s.x >= probe) FL.probeZ = pz + ((s.z - pz) * (probe - px)) / (s.x - px);
    if (s.x >= dist) {
      const f = s.x - px > 1e-9 ? (dist - px) / (s.x - px) : 1;
      FL.t = t - DT + f * DT;
      FL.apex = apex;
      FL.landX = dist;
      return pz + (s.z - pz) * f;
    }
    if (s.z <= 0 || s.vx < 0.05) {
      const f = pz > 0 && pz - s.z > 1e-9 ? pz / (pz - s.z) : 1;
      const lx = px + (s.x - px) * (f > 1 ? 1 : f);
      FL.t = t;
      FL.apex = apex;
      FL.short = true;
      FL.landX = lx;
      return SHORT_BASE + lx;
    }
  }
  FL.t = t;
  FL.apex = apex;
  FL.short = true;
  FL.landX = s.x;
  return SHORT_BASE + s.x;
}

// Angle in [0.15, MAX_LAUNCH_ANGLE] that puts the ball highest at `dist` (or carries it farthest when it cannot get
// there). Ternary search; the function is unimodal on that interval.
function peakAngle(P, dist, speed, z0) {
  let a = 0.15;
  let b = MAX_LAUNCH_ANGLE;
  for (let i = 0; i < 12; i++) {
    const m1 = a + (b - a) / 3;
    const m2 = b - (b - a) / 3;
    if (fly(P, dist, speed, m1, z0, 0) < fly(P, dist, speed, m2, z0, 0)) a = m1;
    else b = m2;
  }
  return (a + b) / 2;
}

const ARC = { ok: false, angle: 0, speed: 0, time: 0, apex: 0, probeZ: NaN };

// Flattest launch angle at `speed` that passes through aimZ at `dist`. Fills ARC; ok false = cannot get there (ARC is
// then the farthest heave at that speed).
function solveFlat(P, dist, z0, aimZ, speed, probe) {
  let hi = MAX_LAUNCH_ANGLE;
  if (fly(P, dist, speed, hi, z0, 0) < aimZ) {
    // either out of range, or the steepest angle is past the peak for this distance
    const pk = peakAngle(P, dist, speed, z0);
    if (fly(P, dist, speed, pk, z0, 0) < aimZ) {
      fly(P, dist, speed, pk, z0, probe);
      ARC.ok = false;
      ARC.angle = pk;
      ARC.speed = speed;
      ARC.time = FL.t;
      ARC.apex = FL.apex;
      ARC.probeZ = FL.probeZ;
      return ARC;
    }
    hi = pk;
  }
  let lo = -1.2;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    if (fly(P, dist, speed, mid, z0, 0) < aimZ) lo = mid;
    else hi = mid;
  }
  fly(P, dist, speed, hi, z0, probe);
  ARC.ok = true;
  ARC.angle = hi;
  ARC.speed = speed;
  ARC.time = FL.t;
  ARC.apex = FL.apex;
  ARC.probeZ = FL.probeZ;
  return ARC;
}

// Steepest launch angle (<= MAX_LAUNCH_ANGLE) at `speed` that comes down through aimZ at `dist`.
function solveSteep(P, dist, z0, aimZ, speed, probe) {
  const pk = peakAngle(P, dist, speed, z0);
  if (fly(P, dist, speed, pk, z0, 0) < aimZ) {
    fly(P, dist, speed, pk, z0, probe);
    ARC.ok = false;
    ARC.angle = pk;
  } else if (fly(P, dist, speed, MAX_LAUNCH_ANGLE, z0, 0) >= aimZ) {
    // even the steepest launch still carries past: flatten is not possible on this branch, take the steepest
    ARC.ok = true;
    ARC.angle = MAX_LAUNCH_ANGLE;
    // (the ball would arrive above aimZ; the caller solves the pace instead - see solvePace)
    fly(P, dist, speed, MAX_LAUNCH_ANGLE, z0, probe);
  } else {
    let lo = pk; // reaches
    let hi = MAX_LAUNCH_ANGLE; // falls short
    for (let i = 0; i < 20; i++) {
      const mid = (lo + hi) / 2;
      if (fly(P, dist, speed, mid, z0, 0) >= aimZ) lo = mid;
      else hi = mid;
    }
    fly(P, dist, speed, lo, z0, probe);
    ARC.ok = true;
    ARC.angle = lo;
  }
  ARC.speed = speed;
  ARC.time = FL.t;
  ARC.apex = FL.apex;
  ARC.probeZ = FL.probeZ;
  return ARC;
}

// Pace that makes a launch at the fixed `angle` pass through aimZ at `dist` (height there grows with pace).
// ok false = it needs more than vMax (ARC is then the vMax attempt) or the angle cannot see the target at all.
function solvePace(P, dist, z0, aimZ, angle, vMax, probe) {
  if (fly(P, dist, vMax, angle, z0, 0) < aimZ) {
    fly(P, dist, vMax, angle, z0, probe);
    ARC.ok = false;
    ARC.angle = angle;
    ARC.speed = vMax;
    ARC.time = FL.t;
    ARC.apex = FL.apex;
    ARC.probeZ = FL.probeZ;
    return ARC;
  }
  let lo = 0.5;
  let hi = vMax;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    if (fly(P, dist, mid, angle, z0, 0) < aimZ) lo = mid;
    else hi = mid;
  }
  fly(P, dist, hi, angle, z0, probe);
  ARC.ok = true;
  ARC.angle = angle;
  ARC.speed = hi;
  ARC.time = FL.t;
  ARC.apex = FL.apex;
  ARC.probeZ = FL.probeZ;
  return ARC;
}

function clearsProbe(probe, need) {
  if (!(probe > 0)) return true;
  if (ARC.probeZ !== ARC.probeZ) return true; // the probe is not between the passer and the target
  return ARC.probeZ >= need;
}

/**
 * Launch angle (rad above horizontal) for a throw of `speed` yd/s released at height z0 to pass through height aimZ
 * after `dist` yards, with drag and gravity from P (no wind). Flattest arc that gets there.
 * out = { ok, angle, time, apex }; ok false = out of range (angle is then the farthest heave and the ball falls short).
 */
export function solveLaunch(P, dist, z0, aimZ, speed, out) {
  const o = out || {};
  if (!(dist > 0.05) || !(speed > 0)) {
    o.ok = dist <= 0.05;
    o.angle = 0;
    o.time = 0;
    o.apex = z0;
    return o;
  }
  solveFlat(P, dist, z0, aimZ, speed, 0);
  o.ok = ARC.ok;
  o.angle = ARC.angle;
  o.time = ARC.time;
  o.apex = ARC.apex;
  return o;
}

/**
 * Farthest a ball thrown at `speed` from height z0 can carry before coming down to height catchZ (yd), with drag.
 * (99 throw power: about 60 yd; 50: about 43 yd at the default airDrag.)
 */
export function maxRange(P, speed, z0, catchZ) {
  const cz = num(catchZ, 0);
  const h0 = num(z0, 2.1);
  let lo = 0;
  let hi = 150;
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) / 2;
    const pk = peakAngle(P, mid, speed, h0);
    if (fly(P, mid, speed, pk, h0, 0) >= cz) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * The launch for a throw from (fromX, fromY, fromZ) to arrive at (toX, toY, toZ). Pure (no world, no draws, no wind).
 *   type        THROW_TYPES key (unknown -> bullet). toZ omitted / NaN -> the type's default arrival height.
 *   qbDerived   the passer's derived numbers (needs throwVelMax)
 *   opts        optional. Either a clearance constraint itself { dist, height } or
 *               { clearance: { dist (yd from the passer along the throw), height (yd the ball must clear) },
 *                 speedFrac (0.5..1 multiplier on the type's pace), recvVx, recvVy (the receiver's velocity: 'lead'
 *                 is then placed LEAD_EXTRA yd further along his path, 'back_shoulder' BACK_SHOULDER_SHORT yd behind
 *                 it and BACK_SHOULDER_OUTSIDE yd toward the near sideline) }
 * out = { inRange, vx, vy, vz (launch velocity), speed, angle (pitch, rad), yaw (rad), time (s of flight), apex (yd),
 *         dist, aimX, aimY, aimZ (the point actually solved for), type, clears (true / false against the clearance,
 *         null when none was given), clearZ (ball height at the clearance distance) }
 *
 *   bullet / lead / high / low / back_shoulder: the type's pace, flattest arc that arrives.
 *   touch: 80% pace, flattest arc; with a clearance, the flattest arc that clears it (steeper and slower as needed,
 *          up to the lob); never flatter than its unconstrained arc.
 *   lob:   launch at LOB_ANGLE, pace solved; beyond the lob's range the steepest arc full power allows.
 * When the type's own pace cannot reach, full power is used; when even that falls short, inRange is false and the
 * launch is the farthest heave.
 */
export function solveThrow(fromX, fromY, fromZ, toX, toY, toZ, type, qbDerived, P, out, opts) {
  const o = out || {};
  const key = THROW_TYPES[type] ? type : 'bullet';
  const def = THROW_TYPES[key];
  const vMax = num(qbDerived && qbDerived.throwVelMax, 20);
  let clearance = null;
  let frac = 1;
  let rvx = 0;
  let rvy = 0;
  if (opts) {
    if (typeof opts.dist === 'number' && typeof opts.height === 'number') clearance = opts;
    else {
      if (opts.clearance && typeof opts.clearance.dist === 'number') clearance = opts.clearance;
      frac = num(opts.speedFrac, 1);
      rvx = num(opts.recvVx, 0);
      rvy = num(opts.recvVy, 0);
    }
  }
  frac = frac < 0.5 ? 0.5 : frac > 1 ? 1 : frac;
  let ax = toX;
  let ay = toY;
  const rsp = Math.sqrt(rvx * rvx + rvy * rvy);
  if (rsp > 0.5) {
    const ramp = rsp >= 5 ? 1 : rsp / 5;
    if (key === 'lead') {
      ax += (rvx / rsp) * LEAD_EXTRA * ramp;
      ay += (rvy / rsp) * LEAD_EXTRA * ramp;
    } else if (key === 'back_shoulder') {
      ax -= (rvx / rsp) * BACK_SHOULDER_SHORT * ramp;
      ay -= (rvy / rsp) * BACK_SHOULDER_SHORT * ramp;
      ay += ay < FIELD.WIDTH / 2 ? -BACK_SHOULDER_OUTSIDE : BACK_SHOULDER_OUTSIDE;
    }
  }
  const az = num(toZ, def.aimZ);
  const z0 = num(fromZ, 2.1);
  const dx = ax - fromX;
  const dy = ay - fromY;
  const dist = Math.sqrt(dx * dx + dy * dy);
  const probe = clearance ? num(clearance.dist, 0) : 0;
  const need = clearance ? num(clearance.height, 0) + CLEARANCE_MARGIN : 0;
  let ok = true;

  if (!(dist > 0.05)) {
    ARC.ok = true;
    ARC.angle = 0;
    ARC.speed = vMax * def.speed * frac;
    ARC.time = 0;
    ARC.apex = z0;
    ARC.probeZ = NaN;
    FL.probeZ = NaN;
  } else if (def.arc === 'lob') {
    solvePace(P, dist, z0, az, LOB_ANGLE, vMax, probe);
    if (!ARC.ok) {
      solveSteep(P, dist, z0, az, vMax, probe);
      ok = ARC.ok;
    }
  } else {
    const pace = vMax * def.speed * frac;
    solveFlat(P, dist, z0, az, pace, probe);
    if (!ARC.ok && pace < vMax) solveFlat(P, dist, z0, az, vMax, probe); // out of range at this pace: everything he has
    ok = ARC.ok;
    if (ok && def.arc === 'touch' && probe > 0 && !clearsProbe(probe, need)) {
      // steepen (and slow) the arc until it clears: every arc through the target at a steeper angle is higher
      // everywhere on the way, so bisect on the launch angle
      const flatAngle = ARC.angle;
      solvePace(P, dist, z0, az, LOB_ANGLE, vMax, probe);
      if (ARC.ok && clearsProbe(probe, need)) {
        let lo = flatAngle; // does not clear
        let hi = LOB_ANGLE; // clears
        for (let i = 0; i < 10; i++) {
          const mid = (lo + hi) / 2;
          solvePace(P, dist, z0, az, mid, vMax, probe);
          if (ARC.ok && clearsProbe(probe, need)) hi = mid;
          else lo = mid;
        }
        solvePace(P, dist, z0, az, hi, vMax, probe);
      } else if (!ARC.ok) {
        // too far for a lob: the steepest arc full power allows is the highest he can make it
        solveSteep(P, dist, z0, az, vMax, probe);
        if (!ARC.ok) solveFlat(P, dist, z0, az, vMax, probe);
      }
    }
  }

  const ux = dist > 1e-6 ? dx / dist : 1;
  const uy = dist > 1e-6 ? dy / dist : 0;
  const ch = Math.cos(ARC.angle) * ARC.speed;
  o.inRange = ok;
  o.vx = ux * ch;
  o.vy = uy * ch;
  o.vz = Math.sin(ARC.angle) * ARC.speed;
  o.speed = ARC.speed;
  o.angle = ARC.angle;
  o.yaw = Math.atan2(uy, ux);
  o.time = ARC.time;
  o.apex = ARC.apex;
  o.dist = dist;
  o.aimX = ax;
  o.aimY = ay;
  o.aimZ = az;
  o.type = key;
  if (probe > 0 && ARC.probeZ === ARC.probeZ) {
    o.clears = ARC.probeZ >= need;
    o.clearZ = ARC.probeZ;
  } else {
    o.clears = probe > 0 ? true : null;
    o.clearZ = NaN;
  }
  return o;
}

/**
 * Quick flight-time estimate (s) for a throw of `speed` over `dist` yards on its flattest arc with quadratic drag
 * (closed form: vacuum launch angle, drag along the path; within a few percent of solveLaunch).
 */
export function estimateFlightTime(P, dist, speed) {
  const k = num(P && P.airDrag, 0.002);
  const g = num(P && P.gravity, 10.725);
  if (!(speed > 0)) return Infinity;
  if (!(dist > 0)) return 0;
  let sin2 = (g * dist) / (speed * speed);
  if (sin2 > 1) sin2 = 1;
  const theta = 0.5 * Math.asin(sin2);
  const path = dist / Math.cos(theta);
  if (k < 1e-6) return path / speed;
  return (Math.exp(k * path) - 1) / (k * speed);
}

/**
 * Fast, allocation-free time of flight (s) of a `type` throw over `dist` yards by a passer with derived numbers `qb`
 * (needs throwVelMax). For qbEval's loops; closed form, within about 10% of solveThrow inside the passer's range.
 * P (optional) supplies gravity / airDrag (defaults otherwise).
 */
export function flightTime(dist, type, qb, P) {
  const def = THROW_TYPES[type] || THROW_TYPES.bullet;
  const vMax = num(qb && qb.throwVelMax, 20);
  if (!(dist > 0)) return 0;
  if (def.arc === 'lob') {
    const k = num(P && P.airDrag, 0.002);
    const g = num(P && P.gravity, 10.725);
    const tan = Math.tan(LOB_ANGLE);
    const t = Math.sqrt((2 * (dist * tan + 0.4)) / g) * (1 + 0.45 * k * dist);
    const need = dist / (Math.cos(LOB_ANGLE) * t);
    if (need <= vMax * 0.97) return t;
    return estimateFlightTime(P, dist, vMax) * 1.12; // past the lob's range: the steepest arc full power allows
  }
  const t = estimateFlightTime(P, dist, vMax * def.speed);
  if (def.speed < 1) {
    // a slower type that cannot reach is thrown at full power instead
    const g = num(P && P.gravity, 10.725);
    const v = vMax * def.speed;
    if ((g * dist) / (v * v) > 0.95) return estimateFlightTime(P, dist, vMax);
  }
  return t;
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
  for (let i = 0; i < 300; i++) {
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
  const eff = num(world.P && world.P.windEffect, 1);
  out.x = w ? num(w.windX, 0) * eff : 0;
  out.y = w ? num(w.windY, 0) * eff : 0;
  out.rain = w ? num(w.rain, 0) : 0;
  if (out.rain < 0) out.rain = 0;
  if (out.rain > 1) out.rain = 1;
  return out;
}

// Simulate a real launch (with wind) exactly as update() will fly it. Fills TRJ:
//   atX, atY, atZ, atT   the ball when it has covered `range` yards of ground from the release point (or where it
//                        hit the ground first: short = true)
//   landX, landY, landT  where it comes DOWN through height catchZ (the ground when it never gets that high)
//   apex
const TRJ = { atX: 0, atY: 0, atZ: 0, atT: 0, short: false, landX: 0, landY: 0, landT: 0, apex: 0 };
const TS = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };
function traceThrow(P, fromX, fromY, fromZ, vx, vy, vz, wx, wy, range, catchZ) {
  const s = TS;
  s.x = fromX;
  s.y = fromY;
  s.z = fromZ;
  s.vx = vx;
  s.vy = vy;
  s.vz = vz;
  let t = 0;
  let gotAt = false;
  let gotLand = false;
  let apex = fromZ;
  const r2max = range * range;
  for (let i = 0; i < 1200; i++) {
    const px = s.x;
    const py = s.y;
    const pz = s.z;
    stepFlight(s, P, wx, wy, DT);
    t += DT;
    if (s.z > apex) apex = s.z;
    if (!gotAt) {
      const ddx = s.x - fromX;
      const ddy = s.y - fromY;
      const d2 = ddx * ddx + ddy * ddy;
      if (d2 >= r2max) {
        const d1 = Math.sqrt(d2);
        const d0 = Math.sqrt((px - fromX) * (px - fromX) + (py - fromY) * (py - fromY));
        const f = d1 - d0 > 1e-9 ? (range - d0) / (d1 - d0) : 1;
        TRJ.atX = px + (s.x - px) * f;
        TRJ.atY = py + (s.y - py) * f;
        TRJ.atZ = pz + (s.z - pz) * f;
        TRJ.atT = t - DT + f * DT;
        TRJ.short = false;
        gotAt = true;
      }
    }
    if (!gotLand && s.vz < 0 && pz > catchZ && s.z <= catchZ) {
      const f = pz - s.z > 1e-9 ? (pz - catchZ) / (pz - s.z) : 1;
      TRJ.landX = px + (s.x - px) * f;
      TRJ.landY = py + (s.y - py) * f;
      TRJ.landT = t - DT + f * DT;
      gotLand = true;
    }
    if (s.z <= 0) {
      const f = pz > 0 && pz - s.z > 1e-9 ? pz / (pz - s.z) : 1;
      const gx = px + (s.x - px) * f;
      const gy = py + (s.y - py) * f;
      if (!gotAt) {
        TRJ.atX = gx;
        TRJ.atY = gy;
        TRJ.atZ = 0;
        TRJ.atT = t;
        TRJ.short = true;
        gotAt = true;
      }
      if (!gotLand) {
        TRJ.landX = gx;
        TRJ.landY = gy;
        TRJ.landT = t;
        gotLand = true;
      }
      break;
    }
  }
  if (!gotAt) {
    TRJ.atX = s.x;
    TRJ.atY = s.y;
    TRJ.atZ = s.z;
    TRJ.atT = t;
    TRJ.short = true;
  }
  if (!gotLand) {
    TRJ.landX = s.x;
    TRJ.landY = s.y;
    TRJ.landT = t;
  }
  TRJ.apex = apex;
  return TRJ;
}

// ---------------------------------------------------------------------------------------------------------------------
// Engine hooks
// ---------------------------------------------------------------------------------------------------------------------

const WIND = { x: 0, y: 0, rain: 0 };
const SOL = {
  inRange: false, vx: 0, vy: 0, vz: 0, speed: 0, angle: 0, yaw: 0, time: 0, apex: 0, dist: 0, aimX: 0, aimY: 0, aimZ: 0,
  type: 'bullet', clears: null, clearZ: NaN,
};
const QB_TMP = { throwVelMax: 20 };
const SOLVE_OPTS = { clearance: null, speedFrac: 1, recvVx: 0, recvVy: 0 };
const MISS = { kind: '', missBy: 0, text: '' };
const GEO = {
  fromX: 0, fromY: 0, targetX: 0, targetY: 0, targetVx: 0, targetVy: 0, ballX: 0, ballY: 0, ballZ: 0, landX: 0, landY: 0,
  reach: 1.1, jumpReach: 3.3, tipped: false, throwaway: false,
};

/** Engine hook: the ball starts at rest on the line (createWorld placed it). */
export function init(world) {
  const b = world.ball;
  b.vx = 0;
  b.vy = 0;
  b.vz = 0;
  b.px = b.x;
  b.py = b.y;
  b.pz = b.z;
  b.windupTick = -1;
  b.snapTick = -1;
  b.snapTicks = 0;
  b.snapX = b.x;
  b.snapY = b.y;
}

/**
 * Engine hook on the snap tick: the ball leaves the center's hands. Under center (quarterback within
 * UNDER_CENTER_DIST) it is an immediate exchange (he holds it at the end of this tick); from the shotgun / pistol it
 * is in the air for distance / SNAP_SPEED seconds, clamped to SNAP_MIN_SEC..SNAP_MAX_SEC.
 */
export function snapBall(world) {
  const b = world.ball;
  if (b.state !== 'dead_presnap') return;
  b.state = 'snap';
  b.carrier = -1;
  b.snapTick = world.tick;
  b.snapX = b.x;
  b.snapY = b.y;
  const q = world.qb ? world.players[world.qb.idx] : null;
  let ticks = 0;
  if (q) {
    const dx = q.x - b.x;
    const dy = q.y - b.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist > UNDER_CENTER_DIST) {
      let sec = dist / SNAP_SPEED;
      sec = sec < SNAP_MIN_SEC ? SNAP_MIN_SEC : sec > SNAP_MAX_SEC ? SNAP_MAX_SEC : sec;
      ticks = Math.round(sec / DT);
    }
  }
  b.snapTicks = ticks;
}

function passerContact(world, passer) {
  // a defender's body on the passer at the release (true positions: contact is physical)
  const players = world.players;
  const off = passer.idx < OFFENSE_COUNT;
  for (let i = 0; i < players.length; i++) {
    const q = players[i];
    if (!q || q === passer || q.state === 'down') continue;
    if ((i < OFFENSE_COUNT) === off) continue;
    if (q.engagedWith >= 0 && q.engagedWith !== passer.idx) continue; // locked up with a blocker
    const dx = q.x - passer.x;
    const dy = q.y - passer.y;
    const reach = num(q.d && q.d.bodyRadius, 0.45) + num(passer.d && passer.d.bodyRadius, 0.4) + 0.15;
    if (dx * dx + dy * dy <= reach * reach) return true;
  }
  return false;
}

/** A free defender closing inside this distance (yd) at the release crowds the throw (no room to step into it). */
export const CROWD_FAR = 2.8;
export const CROWD_NEAR = 1.2;

// 0..1: how much a free, closing defender is in the passer's face at the release (true positions: it is physical).
function passerCrowd(world, passer) {
  const players = world.players;
  const off = passer.idx < OFFENSE_COUNT;
  let crowd = 0;
  for (let i = 0; i < players.length; i++) {
    const q = players[i];
    if (!q || q === passer || q.state === 'down') continue;
    if ((i < OFFENSE_COUNT) === off) continue;
    if (q.engagedWith >= 0 && q.engagedWith !== passer.idx) continue;
    const dx = passer.x - q.x;
    const dy = passer.y - q.y;
    const dd = Math.sqrt(dx * dx + dy * dy);
    if (dd >= CROWD_FAR) continue;
    const closing = dd > 1e-6 ? ((q.vx - passer.vx) * dx + (q.vy - passer.vy) * dy) / dd : 0;
    if (closing < 1.5) continue;
    let c = (CROWD_FAR - dd) / (CROWD_FAR - CROWD_NEAR);
    if (c > 1) c = 1;
    if (c > crowd) crowd = c;
  }
  return crowd;
}

/**
 * Put the ball in the air.
 * spec = { targetIdx (intended receiver idx, -1 for a throwaway), aimX, aimY (field-frame point the passer wants the
 *          ball to arrive at), aimZ? (arrival height, default from the type), type? (THROW_TYPES key, default
 *          'bullet'), speedFrac? (0.5..1 on the type's pace), clearance? ({ dist, height } an obstacle a touch pass
 *          must clear), recvVx?, recvVy? (receiver velocity for 'lead' / 'back_shoulder' placement, see solveThrow),
 *          throwaway?, hit? (the passer is being hit as he throws) }
 * Returns world.ball.throw = { tick, fromX, fromY, fromZ, aimX, aimY, aimZ (where the ball will ACTUALLY be when it
 *   has covered the intended distance, error and wind included), type, targetIdx, eta (s to that point), tipped,
 *   passerIdx, intendedX, intendedY, intendedZ, speed, angle, yaw, apex, inRange, landX, landY, landT (where it comes
 *   down to catch height), errLat, errVert, errLong, missYd (error vector at the target, yd: + = left of the line /
 *   high / long), sigma, flutter, throwaway, windupTick, tried: [], seen: [...] }.
 * See the header for the error model. Always consumes exactly 6 uniform draws.
 */
export function throwBall(world, spec) {
  const b = world.ball;
  if (b.state !== 'held' || b.carrier < 0) return null;
  const passer = world.players[b.carrier];
  const d = passer.d;
  const P = world.P;
  const s = spec || {};
  const throwaway = !!s.throwaway;
  let type = THROW_TYPES[s.type] ? s.type : 'bullet';
  const fromX = passer.x;
  const fromY = passer.y;
  const fromZ = releaseHeight(passer);
  let wantX = num(s.aimX, fromX + 10);
  let wantY = num(s.aimY, fromY);
  if (throwaway && !s.ground) {
    // out of bounds and out of reach: past the nearer sideline, beyond the line of scrimmage
    if (inBounds(wantX, wantY) || (wantY > -2 && wantY < FIELD.WIDTH + 2)) {
      wantY = (wantY < FIELD.WIDTH / 2 ? -2.5 : FIELD.WIDTH + 2.5);
    }
    const minX = num(world.losX, fromX) + 2;
    if (wantX < minX) wantX = minX;
  }
  // A throwaway is a flat, driven ball (a 2-3 s rainbow is a jump ball): never a touch pass or a lob.
  if (throwaway) type = 'bullet';
  windOf(world, WIND);
  const rain = WIND.rain;
  const pressure = world.qb ? num(world.qb.pressure, 0) : 0;

  // ---- platform: feet, contact
  const psp = Math.sqrt(passer.vx * passer.vx + passer.vy * passer.vy);
  let tdx = wantX - fromX;
  let tdy = wantY - fromY;
  const dist0 = Math.sqrt(tdx * tdx + tdy * tdy);
  if (dist0 > 1e-6) {
    tdx /= dist0;
    tdy /= dist0;
  } else {
    tdx = 1;
    tdy = 0;
  }
  const away = -(passer.vx * tdx + passer.vy * tdy); // > 0: moving away from the target
  let platform = 1 + 0.07 * psp;
  if (platform > 1.7) platform = 1.7;
  if (world.qb && world.qb.scramble) platform += 0.15;
  const hit = s.hit === true || passer.stun > 0 || passerContact(world, passer);
  let vMax = num(d.throwVelMax, 20) * (1 - 0.04 * rain);
  if (away > 0) vMax -= 0.5 * away; // fading away costs pace
  // a free rusher in his face: he cannot step into it (arm throw), worse for a passer who folds under pressure
  const crowd = hit ? 0 : passerCrowd(world, passer);
  let ppc = num(d.pressurePenalty, 1);
  ppc = ppc < 0 ? 0 : ppc > 2 ? 2 : ppc;
  if (hit) vMax *= 0.72;
  else if (crowd > 0) vMax *= 1 - crowd * (0.06 + 0.1 * ppc);
  if (vMax < 8) vMax = 8;

  // ---- the launch he means to make
  QB_TMP.throwVelMax = vMax;
  SOLVE_OPTS.clearance = s.clearance && typeof s.clearance.dist === 'number' ? s.clearance : null;
  SOLVE_OPTS.speedFrac = num(s.speedFrac, 1);
  SOLVE_OPTS.recvVx = num(s.recvVx, 0);
  SOLVE_OPTS.recvVy = num(s.recvVy, 0);
  solveThrow(fromX, fromY, fromZ, wantX, wantY, s.aimZ, type, QB_TMP, P, SOL, SOLVE_OPTS);
  const intendedX = SOL.aimX;
  const intendedY = SOL.aimY;
  const intendedZ = SOL.aimZ;
  const range = SOL.dist;
  let windComp = 0;
  if (WIND.x !== 0 || WIND.y !== 0) {
    // he leans the throw into the wind: 35% (awareness 0) to 90% (99) of the drift he should allow for
    traceThrow(P, fromX, fromY, fromZ, SOL.vx, SOL.vy, SOL.vz, WIND.x, WIND.y, range, intendedZ);
    const wxl = TRJ.landX;
    const wyl = TRJ.landY;
    traceThrow(P, fromX, fromY, fromZ, SOL.vx, SOL.vy, SOL.vz, 0, 0, range, intendedZ);
    const awr = passer.attrs ? num(passer.attrs.awr, 50) : 50;
    windComp = 0.35 + 0.55 * (awr < 0 ? 0 : awr > 99 ? 1 : awr / 99);
    const cx = (wxl - TRJ.landX) * windComp;
    const cy = (wyl - TRJ.landY) * windComp;
    SOLVE_OPTS.recvVx = 0; // the placement shift is already inside intendedX / intendedY
    SOLVE_OPTS.recvVy = 0;
    solveThrow(fromX, fromY, fromZ, intendedX - cx, intendedY - cy, intendedZ, type, QB_TMP, P, SOL, SOLVE_OPTS);
  }
  const inRange = SOL.inRange;

  // ---- execution error (always 3 Gaussian draws)
  // which accuracy rating applies: half the distance in the air, half the depth past the line of scrimmage (a 5 yd
  // hitch to the boundary travels 21 yd but is a "short" throw; a screen is as short as it gets)
  let depthLos = intendedX - num(world.losX, fromX);
  depthLos = depthLos < 0 ? 0 : depthLos > range ? range : depthLos;
  const accDist = 0.5 * (range + depthLos);
  let sigma = d.accuracySigmaAt(accDist) * (1 + num(d.pressurePenalty, 0) * pressure) * platform * (1 + 0.35 * rain)
    * (passer.variance ? num(passer.variance.qbAccuracy, 1) : 1);
  if (hit) {
    // hit as he throws: x 2.4 for an average passer, x 1.7 (tup 99) .. x 3.3 (tup 0)
    const pp = num(d.pressurePenalty, 1);
    sigma *= 1.5 + 0.9 * (pp < 0 ? 0 : pp > 2 ? 2 : pp);
  } else if (crowd > 0) {
    // crowded at the release (free defender closing inside CROWD_FAR): up to x 1.5 (tup 99) .. x 3.1 (tup 0)
    sigma *= 1 + crowd * (0.3 + 0.9 * ppc);
  }
  const g1 = rngGauss(world.rng);
  const g2 = rngGauss(world.rng);
  const g3 = rngGauss(world.rng);
  const yawErr = (g1 * sigma) / (range > 4 ? range : 4);
  const perYard = sigma / (range > 6 ? range : 6);
  let paceErr = g2 * PACE_ERROR_SHARE * perYard;
  if (paceErr > 0.25) paceErr = 0.25;
  if (paceErr < -0.4) paceErr = -0.4;
  const pitchErr = g3 * PITCH_ERROR_SHARE * perYard;
  let speed = SOL.speed * (1 + paceErr);
  if (speed > vMax * 1.03) speed = vMax * 1.03;
  let pitch = SOL.angle + pitchErr;
  if (pitch > 1.2) pitch = 1.2;
  const yaw = SOL.yaw + yawErr;
  const ch = Math.cos(pitch) * speed;
  const vx = Math.cos(yaw) * ch;
  const vy = Math.sin(yaw) * ch;
  const vz = Math.sin(pitch) * speed;

  // ---- where that launch really goes
  traceThrow(P, fromX, fromY, fromZ, vx, vy, vz, WIND.x, WIND.y, range, intendedZ);
  const aimX = TRJ.atX;
  const aimY = TRJ.atY;
  const aimZ = TRJ.atZ;
  const ex = aimX - intendedX;
  const ey = aimY - intendedY;
  const errLat = -ex * tdy + ey * tdx;
  const errVert = aimZ - intendedZ;
  const errLong = (TRJ.landX - intendedX) * tdx + (TRJ.landY - intendedY) * tdy;
  const errShort = ex * tdx + ey * tdy; // < 0 only when it hit the ground before getting there
  const missYd = Math.sqrt(errLat * errLat + errVert * errVert + errShort * errShort);

  b.x = fromX;
  b.y = fromY;
  b.z = fromZ;
  b.px = fromX;
  b.py = fromY;
  b.pz = fromZ;
  b.vx = vx;
  b.vy = vy;
  b.vz = vz;
  b.state = 'air';
  b.carrier = -1;
  const targetIdx = typeof s.targetIdx === 'number' && !throwaway ? s.targetIdx : -1;
  const n = world.players.length;
  const seen = new Array(n);
  for (let i = 0; i < n; i++) seen[i] = -1;
  b.throw = {
    tick: world.tick, fromX, fromY, fromZ, aimX, aimY, aimZ, type, targetIdx, eta: TRJ.atT, tipped: false,
    passerIdx: passer.idx, intendedX, intendedY, intendedZ, speed, angle: pitch, yaw, apex: TRJ.apex, inRange,
    landX: TRJ.landX, landY: TRJ.landY, landT: TRJ.landT, errLat, errVert, errLong, missYd, sigma, flutter: hit,
    throwaway, windupTick: typeof b.windupTick === 'number' ? b.windupTick : -1, tipTick: -1, tippedByIdx: -1,
    nearDist: Infinity, nearX: 0, nearY: 0, nearZ: 0, nearTx: 0, nearTy: 0, nearTvx: 0, nearTvy: 0,
    tried: [], seen,
  };
  b.windupTick = -1;
  const st = world.stats;
  if (st) {
    st.throwTick = world.tick;
    st.throwX = fromX;
    st.throwY = fromY;
    st.targetIdx = targetIdx;
    st.throwType = type;
    st.throwaway = throwaway;
    st.throwawayNearIdx = throwaway && typeof s.nearIdx === 'number' ? s.nearIdx : -1;
  }
  const target = targetIdx >= 0 ? world.players[targetIdx] : null;
  const depth = intendedX - num(world.losX, fromX);
  const data = {
    type, speed: r2(speed), angleDeg: r2((pitch * 180) / Math.PI), dist: r2(range), eta: r2(TRJ.atT),
    aimX: r2(aimX), aimY: r2(aimY), aimZ: r2(aimZ), errX: r2(ex), errY: r2(ey), sigma: r2(sigma), pressure: r2(pressure),
    accDist: r2(accDist),
    inRange, depth: r2(depth), apex: r2(TRJ.apex), errLat: r2(errLat), errVert: r2(errVert), errLong: r2(errLong),
    missYd: r2(missYd), yawErrDeg: r2((yawErr * 180) / Math.PI), paceErr: r2(paceErr), pitchErrDeg: r2((pitchErr * 180) / Math.PI),
    platform: r2(platform), hit, rain: r2(rain), windComp: r2(windComp), landX: r2(TRJ.landX), landY: r2(TRJ.landY),
  };
  if (throwaway) {
    emit(world, 'throwaway', {
      actor: passer,
      text: s.ground
        ? `${passer.id} throws the ball away, low at the ground${typeof s.nearIdx === 'number' && s.nearIdx >= 0 ? ` near ${world.players[s.nearIdx].id}` : ''} (${data.speed} yd/s, ${data.eta} s).`
        : `${passer.id} throws the ball away toward the ${wantY < FIELD.WIDTH / 2 ? 'right' : 'left'} sideline (${data.speed} yd/s, ${data.eta} s).`,
      data,
    });
    return b.throw;
  }
  const routeName = target && target.route && typeof target.route.name === 'string' ? target.route.name.replace(/_/g, ' ') : '';
  const who = target ? ` for ${target.id}${routeName ? ` (${routeName})` : ''}` : '';
  const where = depth >= 0 ? `${depth.toFixed(1)} yd downfield` : `${(-depth).toFixed(1)} yd behind the line`;
  const notes = [];
  if (!inRange) notes.push('beyond his arm: it will fall short');
  if (hit) notes.push('hit as he throws, the ball flutters');
  else if (pressure > 0.5) notes.push('under pressure');
  if (platform > 1.25 && !hit) notes.push('feet not set');
  emit(world, 'throw_release', {
    actor: passer,
    target: target || undefined,
    text: `Ball released toward the anticipated catch point ${where}${who}: ${type.replace('_', ' ')} pass, ${speed.toFixed(1)} yd/s, ${TRJ.atT.toFixed(2)} s flight over ${range.toFixed(1)} yd, peaking ${TRJ.apex.toFixed(1)} yd high; it will arrive ${Math.abs(errLat).toFixed(1)} yd ${errLat >= 0 ? 'left' : 'right'} and ${Math.abs(errVert).toFixed(1)} yd ${errVert >= 0 ? 'high' : 'low'} of the aim point${notes.length ? ` (${notes.join('; ')})` : ''}.`,
    data,
  });
  return b.throw;
}

function trackNearest(world, b, th) {
  if (th.targetIdx < 0) return;
  const t = world.players[th.targetIdx];
  if (!t) return;
  const dx = b.x - t.x;
  const dy = b.y - t.y;
  const dist = Math.sqrt(dx * dx + dy * dy);
  if (dist < th.nearDist) {
    th.nearDist = dist;
    th.nearX = b.x;
    th.nearY = b.y;
    th.nearZ = b.z;
    th.nearTx = t.x;
    th.nearTy = t.y;
    th.nearTvx = t.vx;
    th.nearTvy = t.vy;
  }
}

function groundBall(world, b, th) {
  const lx = b.x;
  const ly = b.y;
  b.z = 0;
  b.vx = 0;
  b.vy = 0;
  b.vz = 0;
  b.state = 'loose';
  const out = !inBounds(lx, ly);
  const t = th && th.targetIdx >= 0 ? world.players[th.targetIdx] : null;
  let reason = out ? 'out_of_bounds' : 'no_target';
  let text;
  let missBy = -1;
  if (th && th.throwaway) {
    reason = 'thrown_away';
    text = out ? 'The throwaway lands out of bounds: incomplete.' : 'The throwaway falls incomplete, nobody near it.';
  } else if (t && th.nearDist < Infinity) {
    GEO.fromX = th.fromX;
    GEO.fromY = th.fromY;
    GEO.targetX = th.nearTx;
    GEO.targetY = th.nearTy;
    GEO.targetVx = th.nearTvx;
    GEO.targetVy = th.nearTvy;
    GEO.ballX = th.nearX;
    GEO.ballY = th.nearY;
    GEO.ballZ = th.nearZ;
    GEO.landX = lx;
    GEO.landY = ly;
    GEO.reach = num(t.d && t.d.catchRadius, 1.1);
    GEO.jumpReach = num(t.d && t.d.jumpReach, 3.3);
    GEO.tipped = th.tipped === true;
    GEO.throwaway = false;
    classifyThrowMiss(GEO, MISS);
    reason = MISS.kind;
    missBy = MISS.missBy;
    if (th.tipped) text = `The deflected pass falls incomplete${out ? ' out of bounds' : ''}.`;
    else text = `Pass incomplete, intended for ${t.id}: ${MISS.text}${out ? '; it lands out of bounds' : ''} (closest it came to him: ${MISS.missBy.toFixed(1)} yd).`;
  } else {
    text = out ? 'Pass sails out of bounds: incomplete.' : th && th.tipped ? 'The deflected pass falls incomplete.' : 'Pass falls incomplete.';
  }
  emit(world, 'incomplete', {
    target: t || undefined,
    text,
    data: { x: r2(lx), y: r2(ly), outOfBounds: out, missBy: r2(missBy), reason, tipped: !!(th && th.tipped) },
  });
  endPlay(world, 'incomplete', { x: lx, y: ly });
}

/** Engine step 7. */
export function update(world) {
  const b = world.ball;
  const st = b.state;
  if (st === 'held') {
    const c = world.players[b.carrier];
    if (!c) return;
    // the ball rides in the carrier's hands: in front of a quarterback, tucked on the side of a runner
    const h = num(c.heading, 0);
    const isQb = world.qb && c.idx === world.qb.idx && world.stats && world.stats.catchTick < 0;
    let z = CARRY_HEIGHT;
    if (isQb) {
      if (c.state === 'qb_windup') {
        if (!(b.windupTick >= 0)) b.windupTick = world.tick;
        const f = (world.tick - b.windupTick) * DT / 0.3;
        z = CARRY_HEIGHT + (releaseHeight(c) - CARRY_HEIGHT) * (f > 1 ? 1 : f);
      } else b.windupTick = -1;
      b.x = c.x + Math.cos(h) * 0.2;
      b.y = c.y + Math.sin(h) * 0.2;
    } else {
      b.x = c.x - Math.sin(h) * 0.22;
      b.y = c.y + Math.cos(h) * 0.22;
    }
    // a ball caught high or low (or pulled down from the throwing motion) is brought to the carry at a hand's speed,
    // not in one tick
    const dz = z - b.z;
    b.z = dz > TUCK_STEP ? b.z + TUCK_STEP : dz < -TUCK_STEP ? b.z - TUCK_STEP : z;
    b.vx = c.vx;
    b.vy = c.vy;
    b.vz = 0;
    return;
  }
  if (st === 'air') {
    const th = b.throw;
    windOf(world, WIND);
    b.px = b.x;
    b.py = b.y;
    b.pz = b.z;
    stepFlight(b, world.P, WIND.x, WIND.y, DT);
    if (th) trackNearest(world, b, th);
    if (resolveCatch(world)) return;
    if (b.z <= 0) {
      // back up to the point of contact with the turf
      const dz = b.pz - b.z;
      if (b.pz > 0 && dz > 1e-9) {
        const f = b.pz / dz;
        b.x = b.px + (b.x - b.px) * f;
        b.y = b.py + (b.y - b.py) * f;
      }
      groundBall(world, b, th);
      return;
    }
    const m = OUT_OF_PLAY_MARGIN;
    if (b.x < -m || b.x > FIELD.LENGTH + m || b.y < -m || b.y > FIELD.WIDTH + m) groundBall(world, b, th);
    return;
  }
  if (st === 'snap') {
    const q = world.players[world.qb.idx];
    const t0 = typeof b.snapTick === 'number' && b.snapTick >= 0 ? b.snapTick : world.tick;
    const total = num(b.snapTicks, 0);
    const done = world.tick - t0 + 1;
    if (done >= total) {
      b.state = 'held';
      b.carrier = q.idx;
      b.x = q.x;
      b.y = q.y;
      b.z = CARRY_HEIGHT;
      b.vx = q.vx;
      b.vy = q.vy;
      b.vz = 0;
      return;
    }
    // in the air toward wherever the quarterback's hands are now
    const f = done / total;
    const sx = num(b.snapX, b.x);
    const sy = num(b.snapY, b.y);
    const nx = sx + (q.x - sx) * f;
    const ny = sy + (q.y - sy) * f;
    const nz = 0.15 + (CARRY_HEIGHT - 0.15) * f + 0.5 * f * (1 - f);
    b.vx = (nx - b.x) / DT;
    b.vy = (ny - b.y) / DT;
    b.vz = (nz - b.z) / DT;
    b.x = nx;
    b.y = ny;
    b.z = nz;
    return;
  }
  if (st === 'loose') {
    b.vx = 0;
    b.vy = 0;
    b.vz = 0;
    if (b.z < 0) b.z = 0;
    endPlay(world, 'incomplete', { x: b.x, y: b.y });
  }
}
