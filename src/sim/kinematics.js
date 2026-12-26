// Movement physics. The ONLY module that turns player.intent into motion (x, y, vx, vy, heading, speed).
//
// Model (all per 1/60 s tick, semi-implicit Euler, allocation-free):
//   * Longitudinal drive   a(v) = driveAccel(d) * (1 - (v / maxSpeed)^accelCurveExp)      (see driveAccel)
//   * Braking              limited by d.decel
//   * Turning              the velocity direction rotates at most  min(maxTurnRate, grip(v) / v)  rad/s, where
//                          grip(v) = lateralAccel * (1 + PLANT_BOOST * lowSpeedFraction(v)).  At sprint speed this is
//                          exactly the contract's "turn rate = lateralAccel / speed" (a wide arc); below ~70% of top
//                          speed a planted foot adds grip, so a player who has slowed down can make a sharp cut.
//   * Friction circle      lateral grip in use reduces the forward drive that is left.
//   * Turn speed planning  when the target cannot be reached by arcing at the current speed, or lies more than
//                          ~50 degrees off the direction of travel, the player brakes toward a plant speed first.
//   * Backpedal / shuffle  capped at a fraction of maxSpeed, facing decoupled from the direction of travel.
//   * Hip turn             in 'run' mode the body turns toward the direction of travel at maxTurnRate and the speed
//                          cap blends from the backpedal fraction up to full speed as the hips come round.
// Units: yards, seconds, radians (docs/ARCHITECTURE.md section 1).

import { DT, FIELD } from '../core/constants.js';

const PI = Math.PI;
const HALF_PI = Math.PI / 2;

/** Default body radius (yd) when a player has no derived bodyRadius. */
export const BODY_RADIUS_DEFAULT = 0.45;
/** Players may leave the field (the engine rules on it) but are clamped this many yards beyond its edges. */
export const OUT_OF_BOUNDS_MARGIN = 2;
/** Nobody but the ball carrier steers at a spot outside the field: intent targets are pulled this far inside (yd). */
export const INTENT_FIELD_INSET = 0.3;
/** Largest displacement pushPlayer applies per call (yd); 0.3 yd per tick = 18 yd/s. */
export const MAX_PUSH_PER_CALL = 0.3;
/** Largest positional correction a single body collision applies to a pair per tick (yd). */
export const MAX_SEPARATION_PER_TICK = 0.06;
/** Reference arc length (yd) inside which a 90-degree plant-and-cut must be completed. */
export const PLANT_DISTANCE = 1.5;
/** Extra lateral grip (as a multiple of lateralAccel) available at low speed from a planted foot. */
export const PLANT_BOOST = 1.5;
/** Fraction of d.decel that arrival planning assumes, leaving margin so the stop is reachable in discrete ticks. */
export const ARRIVE_DECEL_FRAC = 0.9;

// Drive-phase calibration: groundAccel = DRIVE_REF * (d.accel / DRIVE_REF)^DRIVE_EXP.
// Chosen so the simulated 40-yard dash matches the contract (99 spd / 99 acc = ~4.3 s, 50 / 50 = ~5.1 s)
// with the contract top speeds (10.6 and 8.6 yd/s); see DECISIONS.md and notes/kinematics.md.
const DRIVE_REF = 18;
const DRIVE_EXP = 0.5;

const S_FREE = 0.3; // below this speed (yd/s) the direction of travel is free to follow the body / target
const AT_TARGET = 0.02; // dead band (yd) around the target
const NEAR_CAPTURE_DIST = 0.6; // slow movers this close to the target settle onto it instead of orbiting
const NEAR_CAPTURE_SPEED = 2.5;
const MIN_TURN_SPEED = 0.05; // turn planning never asks for less than this (yd/s), so a pivot never stalls
const PIVOT_RADIUS_MARGIN = 0.7; // use at most this share of the tightest possible turning circle
const ARC_ONLY_ANGLE = (50 * PI) / 180; // below this the player just arcs
const PLANT_ANGLE = (110 * PI) / 180; // above this he fully commits to a plant
const PLANT_LO_FRAC = 0.3; // full plant grip below this fraction of maxSpeed
const PLANT_HI_FRAC = 0.7; // no plant grip above this fraction of maxSpeed
const DOWN_BRAKE_MUL = 2;
const STUN_BRAKE_MUL = 0.6;
const MAX_SPEED_OVERSHOOT = 1.3; // applyImpulse cannot push a player beyond this multiple of his top speed

function num(v, fallback) {
  return typeof v === 'number' && v === v && v !== Infinity && v !== -Infinity ? v : fallback;
}

function wrap(a) {
  if (a > PI) {
    a -= 2 * PI;
    if (a > PI) a -= 2 * PI * Math.floor((a + PI) / (2 * PI));
  } else if (a <= -PI) {
    a += 2 * PI;
    if (a <= -PI) a -= 2 * PI * Math.floor((a + PI) / (2 * PI));
  }
  return a;
}

function turnTo(cur, target, maxStep) {
  const e = wrap(target - cur);
  if (e > maxStep) return wrap(cur + maxStep);
  if (e < -maxStep) return wrap(cur - maxStep);
  return wrap(target);
}

// ---------------------------------------------------------------------------------------------------------------------
// Capability functions (pure functions of player.d)
// ---------------------------------------------------------------------------------------------------------------------

// driveOf is a pure function of d.accel and is asked for several times per player per tick: a small direct-mapped
// memo (keyed on the exact accel value) saves the Math.pow. Same value, bit for bit.
const DRIVE_KEY = new Float64Array(256).fill(-1);
const DRIVE_VAL = new Float64Array(256);

function driveOf(d) {
  const a = d.accel;
  if (!(a > 0)) return 0;
  const k = ((a * 4099) | 0) & 255;
  if (DRIVE_KEY[k] === a) return DRIVE_VAL[k];
  const v = DRIVE_REF * Math.pow(a / DRIVE_REF, DRIVE_EXP);
  DRIVE_KEY[k] = a;
  DRIVE_VAL[k] = v;
  return v;
}

function gripOf(d, v) {
  const lat = d.lateralAccel;
  if (!(lat > 0)) return 0;
  const vm = d.maxSpeed;
  if (!(vm > 0)) return lat;
  const lo = PLANT_LO_FRAC * vm;
  const hi = PLANT_HI_FRAC * vm;
  const s = v < 0 ? -v : v;
  if (s >= hi) return lat;
  if (s <= lo) return lat * (1 + PLANT_BOOST);
  return lat * (1 + (PLANT_BOOST * (hi - s)) / (hi - lo));
}

function turnRateOf(d, v) {
  const s = v < 0 ? -v : v;
  const g = gripOf(d, s);
  const mt = d.maxTurnRate > 0 ? d.maxTurnRate : 0;
  if (s * mt <= g) return mt;
  return g / s;
}

function forwardAccelOf(d, v) {
  const vm = d.maxSpeed;
  if (!(vm > 0)) return 0;
  const f = v <= 0 ? 0 : v / vm;
  if (f >= 1) return 0;
  const n = d.accelCurveExp > 0 ? d.accelCurveExp : 2;
  return driveOf(d) * (1 - (n === 2 ? f * f : Math.pow(f, n)));
}

// Largest speed at which a turn of `angle` fits inside an arc of plantDist * max(1, (PI/2)/angle) yards.
function cornerSpeedOf(d, angle, plantDist, iters) {
  const vm = d.maxSpeed;
  if (!(vm > 0)) return 0;
  if (!(angle > 0.02)) return vm;
  const a = angle > PI ? PI : angle;
  const pd = plantDist * (a < HALF_PI ? HALF_PI / a : 1);
  if (a * vm * vm <= gripOf(d, vm) * pd) return vm;
  let lo = 0;
  let hi = vm;
  for (let i = 0; i < iters; i++) {
    const mid = 0.5 * (lo + hi);
    if (a * mid * mid <= gripOf(d, mid) * pd) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** Ground acceleration (yd/s^2) at a standing start: the calibrated drive-phase value of player.d.accel. */
export function driveAccel(player) {
  return driveOf(player.d);
}

/** Forward acceleration (yd/s^2) the integrator gives this player at speed v. */
export function accelAtSpeed(player, v) {
  return forwardAccelOf(player.d, num(v, 0));
}

/** Lateral (turning) acceleration available at speed v, including the low-speed plant boost. */
export function lateralGripAt(player, v) {
  return gripOf(player.d, num(v, 0));
}

/** Turn rate (rad/s) of the direction of travel that the integrator allows at speed v. */
export function turnRateAt(player, v) {
  return turnRateOf(player.d, num(v, 0));
}

/** Speed cap (yd/s) for a movement mode: 'run' = maxSpeed, 'backpedal' / 'shuffle' = their fraction, 'stand' = 0. */
export function modeSpeedCap(player, mode) {
  const d = player.d;
  const vm = d.maxSpeed > 0 ? d.maxSpeed : 0;
  if (mode === 'backpedal') return vm * num(d.backpedalSpeedFrac, 0.58);
  if (mode === 'shuffle') return vm * num(d.shuffleSpeedFrac, 0.5);
  if (mode === 'stand') return 0;
  return vm;
}

/**
 * Speed (yd/s) at which the player can execute a cut of `turnAngleRad` inside roughly the plant distance, given his
 * lateral grip and cut technique. `routeDepthClass` ('short' | 'medium' | 'deep') selects the route-running skill;
 * omitted = the generic change-of-direction skill. Monotonic: sharper angle -> slower, better cod/agi -> faster.
 */
export function maxCornerSpeed(player, turnAngleRad, routeDepthClass) {
  const d = player.d;
  let a = num(turnAngleRad, 0);
  if (a < 0) a = -a;
  let q = routeDepthClass === 'short' ? d.cutSkillShort
    : routeDepthClass === 'medium' ? d.cutSkillMedium
    : routeDepthClass === 'deep' ? d.cutSkillDeep
    : d.cutSkillBase;
  q = num(q, 0.5);
  if (q < 0) q = 0;
  else if (q > 1) q = 1;
  const pen = num(d.routeBreakPenalty, 1);
  // technique stretches or shrinks the distance in which the plant has to happen (0.7x .. 1.3x)
  let pd = PLANT_DISTANCE * (0.7 + 0.6 * q);
  if (pen > 0) pd /= 0.5 + 0.5 * pen;
  else pd *= 4;
  return cornerSpeedOf(d, a, pd, 16);
}

/** Distance (yd) needed to brake from `fromSpeed` to `toSpeed` at full deceleration. 0 if already slow enough. */
export function brakingDistance(player, fromSpeed, toSpeed) {
  const dec = player.d.decel;
  const a = num(fromSpeed, 0);
  const b = num(toSpeed, 0);
  const from = a < 0 ? -a : a;
  const to = b < 0 ? -b : b;
  if (from <= to) return 0;
  if (!(dec > 0)) return Infinity;
  return (from * from - to * to) / (2 * dec);
}

/**
 * Estimated time (s) to cover `distance` yards in a straight line starting at `fromSpeed`, accelerating flat out.
 * `capSpeed` (optional) limits the cruising speed. Returns 0 for a zero distance, Infinity if the player cannot move.
 */
export function timeToReach(player, fromSpeed, distance, capSpeed) {
  const d = player.d;
  const dist = num(distance, 0);
  if (!(dist > 0)) return 0;
  let vm = d.maxSpeed > 0 ? d.maxSpeed : 0;
  if (capSpeed > 0 && capSpeed < vm) vm = capSpeed;
  if (!(vm > 0)) return Infinity;
  let v = +num(fromSpeed, 0);
  if (v < 0) v = 0;
  if (v > vm) v = vm;
  const h = 1 / 30;
  let x = 0;
  let t = 0;
  // forwardAccelOf(d, v) is written out in the loop (its per-player constants hoisted) so the loop state stays in
  // registers: same expressions, same order, bit for bit (pinned by tests/regression/phase5-perf.test.js)
  const dvm = d.maxSpeed;
  const drive = driveOf(d);
  const n = d.accelCurveExp > 0 ? d.accelCurveExp : 2;
  for (let i = 0; i < 240; i++) {
    let a = 0;
    if (dvm > 0) {
      const f = v <= 0 ? 0 : v / dvm;
      if (!(f >= 1)) a = drive * (1 - (n === 2 ? f * f : Math.pow(f, n)));
    }
    let v2 = v + a * h;
    if (v2 > vm) v2 = vm;
    const stepLen = 0.5 * (v + v2) * h;
    if (stepLen > 0 && x + stepLen >= dist) return t + (h * (dist - x)) / stepLen;
    x += stepLen;
    t += h;
    v = v2;
    if (vm - v < 1e-3 * vm) break;
  }
  if (!(v > 0)) return Infinity;
  return t + (dist - x) / v;
}

/**
 * The speed to hold NOW so that, braking at a comfortable fraction of full deceleration, the player reaches a point
 * `distRemaining` yards ahead travelling at `targetSpeedAtPoint` (0 = stop on the spot). Capped at maxSpeed.
 */
export function arriveSpeed(player, distRemaining, targetSpeedAtPoint) {
  const d = player.d;
  const vm = d.maxSpeed > 0 ? d.maxSpeed : 0;
  let vt = num(targetSpeedAtPoint, 0);
  if (vt < 0) vt = 0;
  let dist = num(distRemaining, 0);
  if (dist < 0) dist = 0;
  const dec = d.decel > 0 ? d.decel : 0;
  const v = Math.sqrt(vt * vt + 2 * ARRIVE_DECEL_FRAC * dec * dist);
  return v > vm ? vm : v;
}

// ---------------------------------------------------------------------------------------------------------------------
// Intents
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Write a movement intent. `speed` is the desired speed in yd/s (kinematics clamps it to what the mode allows).
 * mode: 'run' (default) | 'backpedal' | 'shuffle' | 'stand'. faceX / faceY: point to face (backpedal, shuffle, stand,
 * or once stopped). `arrive` true = slow down so as to stop ON the target; otherwise the player runs through it
 * (use arriveSpeed() for the speed argument to hit a point at a chosen speed).
 */
export function setIntent(player, tx, ty, speed, mode, faceX, faceY, arrive) {
  let it = player.intent;
  if (!it) {
    it = { tx: 0, ty: 0, speed: 0, mode: 'run', faceX: undefined, faceY: undefined, arrive: false };
    player.intent = it;
  }
  it.tx = tx;
  it.ty = ty;
  it.speed = speed;
  it.mode = mode === 'backpedal' || mode === 'shuffle' || mode === 'stand' ? mode : 'run';
  it.faceX = faceX;
  it.faceY = faceY;
  it.arrive = arrive === true;
  return it;
}

/** Intent that brings the player to a controlled stop exactly on (tx, ty). */
export function arriveIntent(player, tx, ty, speed, mode, faceX, faceY) {
  return setIntent(player, tx, ty, speed, mode, faceX, faceY, true);
}

/** Brake to a stop where he is; optionally turn to face (faceX, faceY). */
export function stopIntent(player, faceX, faceY) {
  return setIntent(player, player.x, player.y, 0, 'stand', faceX, faceY, false);
}

// ---------------------------------------------------------------------------------------------------------------------
// External displacement / impulses (line play, tackles)
// ---------------------------------------------------------------------------------------------------------------------

/** Share of the contact drag two team-mates brushing past each other feel. */
export const MATE_DRAG_SHARE = 0.25;

/** Share of his speed a player keeps when he slides past a team-mate's shoulder. */
export const MATE_SLIDE_KEEP = 0.92;

function slideBy(p, before) {
  const s = Math.sqrt(p.vx * p.vx + p.vy * p.vy);
  if (s < 0.25 * before || s < 1e-6) return; // (nearly) head-on: no way round
  const k = (before * MATE_SLIDE_KEEP) / s;
  if (k > 1) {
    p.vx *= k;
    p.vy *= k;
  }
}

function capAfterContact(p, before) {
  const top = p.d && p.d.maxSpeed > 0 ? p.d.maxSpeed : 8.5;
  const cap = before > top ? before : top;
  if (p.speed > cap && p.speed > 1e-9) {
    const k = cap / p.speed;
    p.vx *= k;
    p.vy *= k;
    p.speed = cap;
  }
}

function clampToMargin(p) {
  const m = OUT_OF_BOUNDS_MARGIN;
  if (p.x < -m) {
    p.x = -m;
    if (p.vx < 0) p.vx = 0;
  } else if (p.x > FIELD.LENGTH + m) {
    p.x = FIELD.LENGTH + m;
    if (p.vx > 0) p.vx = 0;
  }
  if (p.y < -m) {
    p.y = -m;
    if (p.vy < 0) p.vy = 0;
  } else if (p.y > FIELD.WIDTH + m) {
    p.y = FIELD.WIDTH + m;
    if (p.vy > 0) p.vy = 0;
  }
}

/**
 * Displace a player by (dx, dy) yards - the hook line play uses to move engaged bodies. The displacement is capped
 * at MAX_PUSH_PER_CALL so nothing teleports. Velocity is untouched. Returns the distance actually applied.
 */
export function pushPlayer(world, idx, dx, dy) {
  const p = world.players[idx];
  if (!p) return 0;
  let px = num(dx, 0);
  let py = num(dy, 0);
  let l = Math.sqrt(px * px + py * py);
  if (l === 0) return 0;
  if (l > MAX_PUSH_PER_CALL) {
    const k = MAX_PUSH_PER_CALL / l;
    px *= k;
    py *= k;
    l = MAX_PUSH_PER_CALL;
  }
  p.x += px;
  p.y += py;
  clampToMargin(p);
  return l;
}

/**
 * Add (dvx, dvy) yd/s to a player's velocity (a hit, a shove). The result is capped at 1.3x his top speed; the
 * integrator then carries and bleeds that momentum with his normal turn and braking limits.
 */
export function applyImpulse(world, idx, dvx, dvy) {
  const p = world.players[idx];
  if (!p) return 0;
  let vx = num(p.vx, 0) + num(dvx, 0);
  let vy = num(p.vy, 0) + num(dvy, 0);
  let s = Math.sqrt(vx * vx + vy * vy);
  const cap = MAX_SPEED_OVERSHOOT * (p.d && p.d.maxSpeed > 0 ? p.d.maxSpeed : 8.6);
  if (s > cap) {
    const k = cap / s;
    vx *= k;
    vy *= k;
    s = cap;
  }
  p.vx = vx;
  p.vy = vy;
  p.speed = s;
  return s;
}

// ---------------------------------------------------------------------------------------------------------------------
// Integration
// ---------------------------------------------------------------------------------------------------------------------

function coast(p, vx, vy, s, brake) {
  if (s > 0) {
    let s2 = s - brake * DT;
    if (s2 < 0) s2 = 0;
    const k = s2 / s;
    vx *= k;
    vy *= k;
    s = s2;
  }
  p.vx = vx;
  p.vy = vy;
  p.speed = s;
  p.x += vx * DT;
  p.y += vy * DT;
}

function stepPlayer(p, slow) {
  const d = p.d;
  let vx = +num(p.vx, 0);
  let vy = +num(p.vy, 0);
  let s = Math.sqrt(vx * vx + vy * vy);
  let heading = +num(p.heading, 0);
  if (!(p.x === p.x)) p.x = 0;
  if (!(p.y === p.y)) p.y = 0;
  const vmax = d.maxSpeed > 0 ? d.maxSpeed : 0;
  const dec = d.decel > 0 ? d.decel : 0;
  const maxTurn = d.maxTurnRate > 0 ? d.maxTurnRate : 0;

  if (p.state === 'down') {
    coast(p, vx, vy, s, dec * DOWN_BRAKE_MUL);
    p.heading = heading;
    return;
  }
  if (p.stun > 0) {
    const st = p.stun - DT;
    p.stun = st > 1e-9 ? st : 0;
    coast(p, vx, vy, s, dec * STUN_BRAKE_MUL);
    p.heading = heading;
    return;
  }

  const it = p.intent;
  const mode = it ? it.mode : 'stand';
  const engaged = p.engagedWith >= 0;
  const ef = engaged ? 0.6 - 0.4 * slow : 1;

  let dx = 0;
  let dy = 0;
  let want = 0;
  if (it && mode !== 'stand') {
    dx = num(it.tx, p.x) - p.x;
    dy = num(it.ty, p.y) - p.y;
    want = num(it.speed, 0);
    if (want < 0) want = 0;
  }
  const D = Math.sqrt(dx * dx + dy * dy);
  const hasTarget = D > AT_TARGET;
  const dirT = hasTarget ? Math.atan2(dy, dx) : 0;
  const decoupled = mode === 'backpedal' || mode === 'shuffle';

  // direction of travel
  let theta;
  if (s > S_FREE) theta = Math.atan2(vy, vx);
  else if (decoupled && hasTarget) theta = dirT;
  else theta = heading;

  // speed cap from the movement mode / hip orientation
  let cap = vmax;
  if (mode === 'backpedal') cap = vmax * num(d.backpedalSpeedFrac, 0.58);
  else if (mode === 'shuffle') cap = vmax * num(d.shuffleSpeedFrac, 0.5);
  else if (s > S_FREE) {
    let phi = wrap(theta - heading);
    if (phi < 0) phi = -phi;
    if (phi > PI / 4) {
      const bp = num(d.backpedalSpeedFrac, 0.58);
      cap = vmax * (1 + ((bp - 1) * (phi - PI / 4)) / (0.75 * PI));
    }
  }
  cap *= ef;
  if (want > cap) want = cap;

  // arrival: dead band, explicit arrive, and capture of slow movers right at the target
  if (!hasTarget) {
    if (s < NEAR_CAPTURE_SPEED || (it && it.arrive === true)) want = 0;
  } else if ((it && it.arrive === true) || (D < NEAR_CAPTURE_DIST && s < NEAR_CAPTURE_SPEED)) {
    const va = Math.sqrt(2 * ARRIVE_DECEL_FRAC * dec * D);
    if (want > va) want = va;
  }

  // turning
  let u = 0;
  if (hasTarget && want > 0) {
    const e = wrap(dirT - theta);
    const ae = e < 0 ? -e : e;
    if (ae > 1e-9) {
      // gripOf(d, s), written out (s >= 0)
      let grip = 0;
      const lat = d.lateralAccel;
      if (lat > 0) {
        const gvm = d.maxSpeed;
        if (!(gvm > 0)) grip = lat;
        else {
          const glo = PLANT_LO_FRAC * gvm;
          const ghi = PLANT_HI_FRAC * gvm;
          if (s >= ghi) grip = lat;
          else if (s <= glo) grip = lat * (1 + PLANT_BOOST);
          else grip = lat * (1 + (PLANT_BOOST * (ghi - s)) / (ghi - glo));
        }
      }
      if (ae > 0.05) {
        // speed at which the arc through the target is still possible
        const R = D / (2 * Math.sin(ae < HALF_PI ? ae : HALF_PI));
        let turnCap = Math.sqrt(grip * R);
        const pivotCap = PIVOT_RADIUS_MARGIN * maxTurn * R; // at low speed the turn rate, not grip, sets the radius
        if (pivotCap < turnCap) turnCap = pivotCap;
        if (ae > ARC_ONLY_ANGLE) {
          let w = (ae - ARC_ONLY_ANGLE) / (PLANT_ANGLE - ARC_ONLY_ANGLE);
          if (w > 1) w = 1;
          w = w * w * (3 - 2 * w);
          const vPlant = cornerSpeedOf(d, ae, PLANT_DISTANCE, 9) / w;
          if (vPlant < turnCap) turnCap = vPlant;
        }
        if (turnCap < MIN_TURN_SPEED) turnCap = MIN_TURN_SPEED;
        if (want > turnCap) want = turnCap;
      }
      let rate = maxTurn;
      if (s * maxTurn > grip) rate = grip / s;
      const maxStep = rate * DT;
      const dth = e > maxStep ? maxStep : e < -maxStep ? -maxStep : e;
      theta = wrap(theta + dth);
      if (grip > 0) {
        u = (s * (dth < 0 ? -dth : dth)) / (DT * grip);
        if (u > 1) u = 1;
      }
    }
  }

  // longitudinal
  if (s < want) {
    // forwardAccelOf(d, s), written out
    let fa = 0;
    const fvm = d.maxSpeed;
    if (fvm > 0) {
      const fr = s <= 0 ? 0 : s / fvm;
      if (!(fr >= 1)) {
        const fn = d.accelCurveExp > 0 ? d.accelCurveExp : 2;
        let drive = 0;
        const da = d.accel;
        if (da > 0) {
          const dk = ((da * 4099) | 0) & 255;
          if (DRIVE_KEY[dk] === da) drive = DRIVE_VAL[dk];
          else {
            drive = DRIVE_REF * Math.pow(da / DRIVE_REF, DRIVE_EXP);
            DRIVE_KEY[dk] = da;
            DRIVE_VAL[dk] = drive;
          }
        }
        fa = drive * (1 - (fn === 2 ? fr * fr : Math.pow(fr, fn)));
      }
    }
    let a = fa * ef;
    if (u > 0) a *= Math.sqrt(1 - 0.8 * u * u);
    if (it) {
      const am = it.accelMul;
      if (am > 1) a *= am > 1.5 ? 1.5 : am;
    }
    s += a * DT;
    if (s > want) s = want;
  } else if (s > want) {
    s -= dec * DT;
    if (s < want) s = want;
  }

  if (s === 0 && 1 / s > 0 && theta >= -PI && theta <= PI) {
    // A man standing still (a third of all steps): +0 * cos(theta) and +0 * sin(theta) are zeros that only carry the
    // SIGN of the cosine / sine, and for theta in [-PI, PI] those signs follow from comparisons (cos(theta) < 0
    // exactly when |theta| > PI / 2 as doubles; sin has theta's sign, sin(+-0) = +-0). Same bits, no trig call.
    vx = theta > HALF_PI || theta < -HALF_PI ? -0 : 0;
    vy = theta > 0 ? 0 : theta < 0 ? -0 : theta;
  } else {
    vx = s * Math.cos(theta);
    vy = s * Math.sin(theta);
  }
  p.vx = vx;
  p.vy = vy;
  p.speed = s;
  p.x += vx * DT;
  p.y += vy * DT;

  // facing
  const hasFace = it && typeof it.faceX === 'number' && typeof it.faceY === 'number' && it.faceX === it.faceX && it.faceY === it.faceY;
  let faceAng = heading;
  let turnBody = false;
  if (decoupled || mode === 'stand' || (s <= S_FREE && !hasTarget)) {
    if (hasFace) {
      const fx = it.faceX - p.x;
      const fy = it.faceY - p.y;
      if (fx * fx + fy * fy > 1e-6) {
        faceAng = Math.atan2(fy, fx);
        turnBody = true;
      }
    } else if (mode === 'backpedal' && s > S_FREE) {
      faceAng = wrap(theta + PI);
      turnBody = true;
    }
  } else {
    faceAng = theta;
    turnBody = true;
  }
  if (turnBody) {
    // turnTo(heading, faceAng, maxTurn * DT), written out
    const tStep = maxTurn * DT;
    let te = faceAng - heading;
    if (te > PI) {
      te -= 2 * PI;
      if (te > PI) te -= 2 * PI * Math.floor((te + PI) / (2 * PI));
    } else if (te <= -PI) {
      te += 2 * PI;
      if (te <= -PI) te -= 2 * PI * Math.floor((te + PI) / (2 * PI));
    }
    let th = te > tStep ? heading + tStep : te < -tStep ? heading - tStep : faceAng;
    if (th > PI) {
      th -= 2 * PI;
      if (th > PI) th -= 2 * PI * Math.floor((th + PI) / (2 * PI));
    } else if (th <= -PI) {
      th += 2 * PI;
      if (th <= -PI) th -= 2 * PI * Math.floor((th + PI) / (2 * PI));
    }
    heading = th;
  }
  p.heading = heading;

  // fatigue: accumulates with effort (speed squared); d.fatigueRate already carries stamina and the fatigue param
  if (vmax > 0 && d.fatigueRate > 0) {
    const r = s / vmax;
    let f = num(p.fatigue, 0) + d.fatigueRate * r * r * DT;
    if (f > 1) f = 1;
    p.fatigue = f;
  }
}

// Scratch for separate(): positions / radii / flags of the bodies, so the all-pairs rejection test runs on flat
// arrays (the objects are only touched for the few pairs actually in contact).
const SEP_MAX = 64;
const SEP_X = new Float64Array(SEP_MAX);
const SEP_Y = new Float64Array(SEP_MAX);
const SEP_R = new Float64Array(SEP_MAX);
const SEP_OK = new Uint8Array(SEP_MAX);
const SEP_BUSY = new Uint8Array(SEP_MAX);

function separate(world, slow) {
  const players = world.players;
  const n = players.length < SEP_MAX ? players.length : SEP_MAX;
  const drag = 1 - slow * DT;
  for (let i = 0; i < n; i++) {
    const a = players[i];
    if (!a || !a.d || a.state === 'down') {
      SEP_OK[i] = 0;
      continue;
    }
    SEP_OK[i] = 1;
    SEP_X[i] = a.x;
    SEP_Y[i] = a.y;
    SEP_R[i] = num(a.d.bodyRadius, BODY_RADIUS_DEFAULT);
    SEP_BUSY[i] = a.engagedWith >= 0 ? 1 : 0;
  }
  for (let i = 0; i < n - 1; i++) {
    if (SEP_OK[i] === 0) continue;
    const ra = SEP_R[i];
    const aBusy = SEP_BUSY[i] === 1;
    for (let j = i + 1; j < n; j++) {
      if (SEP_OK[j] === 0) continue;
      const bBusy = SEP_BUSY[j] === 1;
      if (aBusy && bBusy) continue; // engaged bodies are positioned by line play
      const rr = ra + SEP_R[j];
      let nx = SEP_X[j] - SEP_X[i];
      if (nx >= rr || nx <= -rr) continue;
      let ny = SEP_Y[j] - SEP_Y[i];
      if (ny >= rr || ny <= -rr) continue;
      const dd = nx * nx + ny * ny;
      if (dd >= rr * rr) continue;
      const a = players[i];
      const b = players[j];
      let dist = Math.sqrt(dd);
      if (dist < 1e-6) {
        // coincident centres: fixed, index-independent-of-history direction
        nx = 0;
        ny = 1;
        dist = 0;
      } else {
        nx /= dist;
        ny /= dist;
      }
      // share by mass (the lighter body gives more ground); an engaged body does not give ground here
      const ma = a.d.mass > 0 ? a.d.mass : 215;
      const mb = b.d.mass > 0 ? b.d.mass : 215;
      let wa = mb / (ma + mb);
      let wb = 1 - wa;
      if (aBusy) {
        wa = 0;
        wb = 1;
      } else if (bBusy) {
        wa = 1;
        wb = 0;
      }
      let corr = 0.5 * (rr - dist);
      if (corr > MAX_SEPARATION_PER_TICK) corr = MAX_SEPARATION_PER_TICK;
      a.x -= nx * corr * wa;
      a.y -= ny * corr * wa;
      b.x += nx * corr * wb;
      b.y += ny * corr * wb;
      // bodies do not pass through each other: the closing velocity along the contact normal is absorbed
      // (shared by mass), plus the contactSlowdown drag on overall speed while in contact
      const closing = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
      const sa0 = a.speed;
      const sb0 = b.speed;
      // team-mates give each other a shoulder and slip by (two crossers at a mesh point rub, they do not tackle
      // each other)
      const mates = a.team !== undefined && a.team === b.team && !aBusy && !bBusy;
      if (closing > 0) {
        const dv = closing;
        a.vx -= nx * dv * wa;
        a.vy -= ny * dv * wa;
        b.vx += nx * dv * wb;
        b.vy += ny * dv * wb;
        if (mates) {
          // ... but they turn a shoulder and slide by: what is left of each man's velocity (the part along the
          // contact, not into it) is brought back to MATE_SLIDE_KEEP of the speed he had. Dead head-on there is
          // nothing left to slide on and they stop like anybody else.
          slideBy(a, sa0);
          slideBy(b, sb0);
        }
      }
      const dragAB = mates ? 1 - (1 - drag) * MATE_DRAG_SHARE : drag;
      if (!aBusy) {
        a.vx *= dragAB;
        a.vy *= dragAB;
      }
      if (!bBusy) {
        b.vx *= dragAB;
        b.vy *= dragAB;
      }
      a.speed = Math.sqrt(a.vx * a.vx + a.vy * a.vy);
      b.speed = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
      // a shove can redirect a body but never makes it faster than it can run (or than it already was)
      capAfterContact(a, sa0);
      capAfterContact(b, sb0);
      SEP_X[i] = a.x;
      SEP_Y[i] = a.y;
      SEP_X[j] = b.x;
      SEP_Y[j] = b.y;
    }
  }
}

/**
 * Advance every player one tick from his intent. Call exactly once per engine step (tick order step 5).
 * Also: counts player.stun down by DT, accumulates player.fatigue, separates overlapping bodies (not during
 * 'presnap', so alignments stay exact) and clamps positions to the field plus OUT_OF_BOUNDS_MARGIN.
 */
export function integrate(world) {
  const players = world.players;
  const P = world.P;
  let slow = P ? num(P.contactSlowdown, 0.5) : 0.5;
  if (slow < 0) slow = 0;
  else if (slow > 1) slow = 1;
  const n = players.length;
  const b = world.ball;
  const carrier = b && b.state === 'held' ? b.carrier : -1;
  for (let i = 0; i < n; i++) {
    const p = players[i];
    if (!p || !p.d) continue;
    if (i !== carrier && world.phase !== 'presnap' && p.intent) {
      // the boundary is a wall for every brain at once (zone drops, breaks on a ball sailing out, pursuit angles,
      // routes): only the man with the ball decides for himself whether to step out
      const it = p.intent;
      if (it.tx < INTENT_FIELD_INSET) it.tx = INTENT_FIELD_INSET;
      else if (it.tx > FIELD.LENGTH - INTENT_FIELD_INSET) it.tx = FIELD.LENGTH - INTENT_FIELD_INSET;
      if (it.ty < INTENT_FIELD_INSET) it.ty = INTENT_FIELD_INSET;
      else if (it.ty > FIELD.WIDTH - INTENT_FIELD_INSET) it.ty = FIELD.WIDTH - INTENT_FIELD_INSET;
    }
    stepPlayer(p, slow);
  }
  if (world.phase !== 'presnap') separate(world, slow);
  for (let i = 0; i < n; i++) {
    const p = players[i];
    if (p) clampToMargin(p);
  }
}
