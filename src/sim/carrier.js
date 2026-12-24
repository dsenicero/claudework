// Ball-carrier intelligence (SPEC section 9): the receiver after the catch, the interceptor on a return (running
// toward x = 0) and - through runWithBall(), which qbBrain may call - a quarterback who has taken off.
//
// Engine contract (docs/SUBSYSTEMS.md 7.9):
//   init(world)     once after createWorld.
//   update(world)   engine step 3, ONLY in 'after_catch' and 'return'. Owns the intent / state / brain.car of
//                   world.players[world.ball.carrier]. Tackles are pursuit.resolveTackles', sidelines and goal lines
//                   the engine's: this module only writes intents (kinematics does the moving, so a receiver who
//                   caught a comeback facing the quarterback really has to plant and turn, and a crosser caught in
//                   stride keeps his speed).
//
// Decision (every 2..4 ticks, quicker for a high-awareness runner):
//   1. PERCEIVE. Opponents come from perception.observe (reaction-delayed). One inside his field of view (wider for
//      high awareness) is seen at once; one behind him is only sensed inside a "feel" radius and later still. Right
//      after a catch his eyes are still on the ball: for EYES_TURN_SEC (shorter with awareness) he looks back toward
//      the passer and sees only that side - the defender closing from downfield gets a free run at him.
//   2. LANES. A fan of headings around "toward the goal line" is scored. For each heading he estimates the speed he
//      keeps through the cut (kinematics.maxCornerSpeed, no depth class) and the time the turn costs, then projects
//      every perceived opponent onto an intercept course (a GENERIC pursuit speed: he does not know their ratings)
//      and takes the earliest contact (a man about to run into him on their present courses is contact whatever
//      the lane; a man who gets there while he is still turning is contact at that moment); a team-mate standing in
//      a pursuer's way delays that pursuer. Score =
//      yards gained before first contact (to the awareness-dependent horizon) + clean-lane, first-down and goal-line
//      bonuses - turn cost - a little hysteresis. Lanes that run into the sideline end there (and are never taken
//      backward); with grass available he stays in bounds unless the clock says get out (late in a half, not ahead).
//   3. MOVES when contact is imminent, chosen by attributes and geometry, expressed only as intents:
//        dive   within reach of the sticks / goal line: straight ahead, flat out;
//        juke   elusiveness beats power: a lateral cut against the tackler's momentum (within kinematic limits);
//        power  break-tackle strength beats elusiveness: lower the shoulder and keep the speed up;
//      (speed to the edge is simply the outside lane winning step 2). Whether a move works is decided by
//      pursuit.resolveTackles from the resulting velocities - there is no separate "move succeeded" roll.
//   4. QUARTERBACK: prefers the sideline, and slides (state 'slide'; pursuit.resolveTackles rules him down at that
//      spot) before contact - contact within SLIDE_TIME and the man within SLIDE_DIST, or anybody within SLIDE_NEAR -
//      unless the sticks or the goal line are within reach.
//   5. BODY. Until the catch is secured (CATCH_SECURE_SEC, shorter with better hands) he asks for only
//      SECURE_SPEED_FRAC of his speed; off balance after a broken tackle (player.balance) he asks for less as well.
//
// No omniscience: opponents only through perception; nothing about defensive assignments. Team-mates' positions are
// read directly (his own team). No randomness at all in this module.

import { DT, FIELD, OFFENSE_COUNT } from '../core/constants.js';
import { intercept } from '../core/vec.js';
import { setIntent, stopIntent, maxCornerSpeed, turnRateAt, accelAtSpeed } from './kinematics.js';
import { observe, inVisionCone, gazeAngle, DEFAULT_FOV_HALF_ANGLE } from './perception.js';

/** Opponents farther than this (yd) do not enter the carrier's lane planning. */
export const AVOID_RANGE = 30;
/** The carrier's intent target lies this far ahead (yd) along the chosen heading. */
export const LOOK_AHEAD = 10;
/** Pursuit speed (yd/s) the carrier assumes for every opponent (he does not know their ratings). */
export const GENERIC_PURSUIT_SPEED = 8.8;
/** Candidate headings, degrees off "straight at the goal line" (both sides). */
export const LANE_FAN_DEG = Object.freeze([0, 10, 22, 36, 52, 70, 90, 110]);
/** Contact sooner than this (s) on the chosen lane triggers a move. */
export const MOVE_TIME = 0.42;
/** Within this many yards of the sticks / goal line with contact coming he dives for it. */
export const DIVE_DIST = 2.2;
/** Yards he keeps between himself and the sideline when he means to stay in bounds. */
export const SIDELINE_MARGIN = 0.8;

/** A perceived opponent whose present course brings him inside this distance (yd) is "contact" whatever the lane. */
export const CONTACT_RADIUS = 1.0;
/** ... within this many seconds (no cut takes effect sooner). */
export const BRACE_SEC = 0.25;

/** Seconds a receiver with average hands (0.5) needs to tuck the ball away after the catch: (1.5 - hands) x this. */
export const CATCH_SECURE_SEC = 0.35;
/** Share of his top speed he can ask for until the ball is secure. */
export const SECURE_SPEED_FRAC = 0.82;

/** Contact this many seconds away (+0.3 x awareness) makes a quarterback past the line think of sliding ... */
export const SLIDE_TIME = 0.8;
/** ... or whenever a man he knows of is within this many yards, whatever the lane promises. */
export const SLIDE_NEAR = 2.6;
/** A quarterback past the line slides once contact is imminent and the man is perceived within this many yards. */
export const SLIDE_DIST = 4.5;

/** Share of the generic pursuit speed an opponent is taken to close at while the carrier is still turning. */
export const TURN_CHASE_FRAC = 0.5;

/** Share of his top speed a carrier with no balance left can ask for (rises linearly to 1 with player.balance). */
export const STUMBLE_SPEED_FRAC = 0.5;

/** Seconds (for average awareness) a receiver needs after the catch to get his eyes from the ball to the field. */
export const EYES_TURN_SEC = 0.35;

const DEG = Math.PI / 180;
const MAXT = 12;
const TX = new Float64Array(MAXT);
const TY = new Float64Array(MAXT);
const TVX = new Float64Array(MAXT);
const TVY = new Float64Array(MAXT);
const TI = new Int8Array(MAXT);
const BX = new Float64Array(MAXT);
const BY = new Float64Array(MAXT);
const OBS = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };
const HIT = { ok: false, t: 0, x: 0, y: 0 };
const LANE = { score: 0, tc: 0, j: -1, gain: 0, ob: false };
const PLAN = { ang: 0, score: 0, tc: 0, threatIdx: -1, gain: 0, ob: false, move: '', slide: false, threats: 0 };

function angDiff(a, b) {
  let e = b - a;
  while (e > Math.PI) e -= 2 * Math.PI;
  while (e < -Math.PI) e += 2 * Math.PI;
  return e;
}

/** +1 when the carrier runs toward x = 120 (offense), -1 toward x = 0 (a defender returning the ball). */
export function carrierGoalDir(player) {
  return player.idx < OFFENSE_COUNT ? 1 : -1;
}

/** Engine hook: nothing to prepare (the carrier's scratch is created lazily in player.brain.car). */
export function init() {}

function awareness(c) {
  const a = c.attrs && typeof c.attrs.awr === 'number' ? c.attrs.awr / 99 : 0.5;
  return a < 0 ? 0 : a > 1 ? 1 : a;
}

// +1 get out of bounds (stop the clock), -1 stay in bounds (keep it running), 0 no preference.
function clockPreference(world, c) {
  const sit = world.play ? world.play.situation : null;
  if (!sit) return 0;
  const q = sit.quarter;
  const clock = typeof sit.clockSec === 'number' ? sit.clockSec : 900;
  const diff = (typeof sit.scoreDiff === 'number' ? sit.scoreDiff : 0) * carrierGoalDir(c);
  if ((q === 2 || q === 4) && clock <= 120 && (q === 2 || diff <= 0)) return 1;
  if (q === 4 && clock <= 240 && diff > 0) return -1;
  return 0;
}

// Step 1: the opponents he is aware of, as he believes they are now. Returns their number.
function gatherThreats(world, c, awr) {
  const players = world.players;
  const ci = c.idx;
  const from = ci < OFFENSE_COUNT ? OFFENSE_COUNT : 0;
  const to = ci < OFFENSE_COUNT ? players.length : OFFENSE_COUNT;
  let half = DEFAULT_FOV_HALF_ANGLE + 20 * DEG * awr;
  let gaze = gazeAngle(world, ci);
  // He caught the ball looking back at the passer: until his head comes round he only sees that side of the field.
  const st = world.stats;
  if (st && st.catcherIdx === ci && st.catchTick >= 0 && st.throwTick >= 0) {
    const since = (world.tick - st.catchTick) * DT;
    const turnTime = EYES_TURN_SEC * (1.4 - 0.8 * awr);
    if (since < turnTime) {
      const bx = st.throwX - c.x;
      const by = st.throwY - c.y;
      if (bx * bx + by * by > 1) {
        gaze = Math.atan2(by, bx);
        half = 60 * DEG;
      }
    }
  }
  const feel = 3.5 + 4 * awr;
  const late = Math.round(18 - 12 * awr);
  let n = 0;
  for (let i = from; i < to && n < MAXT; i++) {
    const p = players[i];
    if (p.state === 'down' || p.stun > 0.3) continue; // on the ground: plain to see
    observe(world, ci, i, OBS);
    const dx = OBS.x - c.x;
    const dy = OBS.y - c.y;
    if (dx * dx + dy * dy > AVOID_RANGE * AVOID_RANGE) continue;
    if (!inVisionCone(c, gaze, half, OBS.x, OBS.y)) {
      if (dx * dx + dy * dy > feel * feel) continue; // behind him and not close enough to hear
      observe(world, ci, i, OBS, late);
    }
    TX[n] = OBS.x + OBS.vx * OBS.age;
    TY[n] = OBS.y + OBS.vy * OBS.age;
    TVX[n] = OBS.vx;
    TVY[n] = OBS.vy;
    TI[n] = i;
    n++;
  }
  return n;
}

// Team-mates near enough to get in a pursuer's way. Returns their number.
function gatherBlockers(world, c) {
  const players = world.players;
  const ci = c.idx;
  const from = ci < OFFENSE_COUNT ? 0 : OFFENSE_COUNT;
  const to = ci < OFFENSE_COUNT ? OFFENSE_COUNT : players.length;
  let n = 0;
  for (let i = from; i < to && n < MAXT; i++) {
    if (i === ci) continue;
    const p = players[i];
    if (p.state === 'down') continue;
    const dx = p.x - c.x;
    const dy = p.y - c.y;
    if (dx * dx + dy * dy > 196) continue;
    BX[n] = p.x;
    BY[n] = p.y;
    n++;
  }
  return n;
}

function screened(nB, ax, ay, bx, by) {
  const sx = bx - ax;
  const sy = by - ay;
  const l2 = sx * sx + sy * sy;
  if (l2 < 4) return false;
  for (let k = 0; k < nB; k++) {
    const t = ((BX[k] - ax) * sx + (BY[k] - ay) * sy) / l2;
    if (t < 0.1 || t > 0.9) continue;
    const px = ax + sx * t - BX[k];
    const py = ay + sy * t - BY[k];
    if (px * px + py * py < 1.7) return true;
  }
  return false;
}

// Step 2: score one heading. Fills LANE.
function evalLane(world, c, ang, nT, nB, dir, curDir, horizon, prevAng, hasPrev, isQB, clockPref) {
  const hx = Math.cos(ang);
  const hy = Math.sin(ang);
  let turn = angDiff(curDir, ang);
  if (turn < 0) turn = -turn;
  const v0 = c.speed;
  const vmax = c.d.maxSpeed;
  const vCorner = maxCornerSpeed(c, turn);
  const vCut = v0 < vCorner ? v0 : vCorner;
  const rate = turnRateAt(c, vCut > 1 ? vCut : 1);
  let tTurn = rate > 0 ? turn / rate : 0.7;
  if (v0 > vCut && c.d.decel > 0) tTurn += (v0 - vCut) / c.d.decel;
  if (tTurn > 1) tTurn = 1;
  let v1 = vCut + accelAtSpeed(c, vCut) * 0.5;
  if (v1 > vmax) v1 = vmax;
  let vEff = 0.5 * (vCut + v1);
  if (vEff < 2) vEff = 2;
  const drift = 0.3 * (v0 + vCut) * tTurn;
  const sx = c.x + Math.cos(curDir) * drift;
  const sy = c.y + Math.sin(curDir) * drift;

  // earliest projected contact
  let tc = Infinity;
  let tj = -1;
  for (let j = 0; j < nT; j++) {
    // a man already on top of him gets there before any cut can take effect: both keep their present course
    const rx = TX[j] - c.x;
    const ry = TY[j] - c.y;
    const wx = TVX[j] - c.vx;
    const wy = TVY[j] - c.vy;
    const w2 = wx * wx + wy * wy;
    let ts = w2 > 1e-6 ? -(rx * wx + ry * wy) / w2 : 0;
    ts = ts < 0 ? 0 : ts > BRACE_SEC ? BRACE_SEC : ts;
    const ex = rx + wx * ts;
    const ey = ry + wy * ts;
    const e2 = ex * ex + ey * ey;
    if (e2 < CONTACT_RADIUS * CONTACT_RADIUS) {
      let th = w2 > 1e-6 ? ts - Math.sqrt((CONTACT_RADIUS * CONTACT_RADIUS - e2) / w2) : 0;
      if (th < 0) th = 0;
      if (th < tc) {
        tc = th;
        tj = j;
      }
      continue;
    }
    // otherwise he is taken to chase at the generic speed: he may get there while the carrier is still coming
    // round (the stretch from where he is to where the lane really starts); if not, he has closed on the place
    // the lane starts meanwhile (TURN_CHASE_FRAC of the generic speed: he has to read the cut first)
    let px = TX[j];
    let py = TY[j];
    let t;
    if (tTurn > 0.02) {
      intercept(px, py, GENERIC_PURSUIT_SPEED, c.x, c.y, (sx - c.x) / tTurn, (sy - c.y) / tTurn, HIT);
      if (HIT.ok && HIT.t <= tTurn) {
        t = HIT.t - 0.08;
      } else {
        const gx = sx - px;
        const gy = sy - py;
        const gl = Math.sqrt(gx * gx + gy * gy);
        let run = GENERIC_PURSUIT_SPEED * TURN_CHASE_FRAC * tTurn;
        if (run > gl - 0.5) run = gl > 0.5 ? gl - 0.5 : 0;
        if (gl > 1e-6) {
          px += (gx / gl) * run;
          py += (gy / gl) * run;
        }
        intercept(px, py, GENERIC_PURSUIT_SPEED, sx, sy, hx * vEff, hy * vEff, HIT);
        if (!HIT.ok) continue;
        t = tTurn + HIT.t - 0.08;
      }
    } else {
      intercept(px, py, GENERIC_PURSUIT_SPEED, sx, sy, hx * vEff, hy * vEff, HIT);
      if (!HIT.ok) continue;
      t = HIT.t - 0.08;
    }
    if (t >= tc) continue;
    if (nB > 0 && screened(nB, TX[j], TY[j], HIT.x, HIT.y)) t += 0.6;
    if (t < tc) {
      tc = t < 0 ? 0 : t;
      tj = j;
    }
  }

  const tEnd = tc < horizon ? tc : horizon;
  const room = hy > 0 ? FIELD.WIDTH - SIDELINE_MARGIN - sy : sy - SIDELINE_MARGIN;
  const ahy = hy < 0 ? -hy : hy;
  const tSide = ahy > 1e-3 ? tTurn + (room > 0 ? room : 0) / (ahy * vEff) : Infinity;
  const fwd = hx * dir;
  let gain;
  let ob = false;
  if (tSide < tEnd) {
    ob = true;
    gain = dir * (sx - c.x) + fwd * vEff * (tSide - tTurn);
    if (fwd > 0) gain += 0.55 * vEff * (tEnd - tSide); // turns up the sideline, squeezed
  } else if (tEnd <= tTurn) {
    gain = tTurn > 0 ? (dir * (sx - c.x) * tEnd) / tTurn : 0;
  } else {
    gain = dir * (sx - c.x) + fwd * vEff * (tEnd - tTurn);
  }

  let score = gain + (tc < horizon ? tc : horizon + 2.5);
  const goalDist = dir > 0 ? FIELD.GOAL_FAR - c.x : c.x - FIELD.GOAL_NEAR;
  if (goalDist > 0 && gain >= goalDist) score += 30;
  if (dir > 0 && c.idx < OFFENSE_COUNT) {
    const need = world.firstDownX - c.x;
    if (need > 0 && gain >= need) score += 3;
  }
  score -= 0.5 * turn;
  if (hasPrev) {
    let h = angDiff(prevAng, ang);
    if (h < 0) h = -h;
    score -= 0.3 * h;
  }
  if (ob) {
    if (fwd < 0.15) score -= 25; // never out of bounds going backward
    else if (clockPref > 0) score += 3;
    else if (clockPref < 0) score -= 4;
    else if (isQB) score += 1.5;
    else score -= 0.5;
  }
  LANE.score = score;
  LANE.tc = tc;
  LANE.j = tj;
  LANE.gain = gain;
  LANE.ob = ob;
}

/**
 * The carrier's plan for player `idx` as he sees the field right now (steps 1-3 of the header). Side-effect free:
 * reads perception, writes only `out` = { ang (heading, rad), score, tc (s to the first projected contact on that
 * lane, Infinity when clean), threatIdx (that opponent, -1), gain (yd expected before contact), ob (the lane ends at
 * the sideline), move ('' | 'dive' | 'juke' | 'power'), slide, threats (opponents he is aware of) }.
 */
export function chooseLane(world, idx, out) {
  const o = out || {};
  const c = world.players[idx];
  const car = c.brain ? c.brain.car : null;
  const awr = awareness(c);
  const dir = carrierGoalDir(c);
  const goalAng = dir > 0 ? 0 : Math.PI;
  const curDir = c.speed > 1 ? Math.atan2(c.vy, c.vx) : c.heading;
  const horizon = 1.6 + 1.6 * awr;
  const isQB = c.pos === 'QB' && c.idx < OFFENSE_COUNT;
  const clockPref = car ? car.clock : clockPreference(world, c);
  const hasPrev = !!car && car.has === true;
  const prevAng = hasPrev ? car.ang : 0;
  const nT = gatherThreats(world, c, awr);
  const nB = gatherBlockers(world, c);

  let bestAng = goalAng;
  let bestScore = -Infinity;
  let bestTc = Infinity;
  let bestJ = -1;
  let bestGain = 0;
  let bestOb = false;
  for (let k = 0; k < LANE_FAN_DEG.length; k++) {
    for (let s = k === 0 ? 1 : -1; s <= 1; s += 2) {
      const ang = goalAng + s * LANE_FAN_DEG[k] * DEG;
      evalLane(world, c, ang, nT, nB, dir, curDir, horizon, prevAng, hasPrev, isQB, clockPref);
      if (LANE.score > bestScore) {
        bestScore = LANE.score;
        bestAng = ang;
        bestTc = LANE.tc;
        bestJ = LANE.j;
        bestGain = LANE.gain;
        bestOb = LANE.ob;
      }
    }
  }

  let move = '';
  let slide = false;
  let ang = bestAng;
  if (bestJ >= 0 && bestTc < (isQB ? SLIDE_TIME + 0.3 * awr : MOVE_TIME)) {
    const hx = Math.cos(bestAng);
    const hy = Math.sin(bestAng);
    const rx = TX[bestJ] - c.x;
    const ry = TY[bestJ] - c.y;
    const ahead = rx * hx + ry * hy > 0;
    const goalDist = dir > 0 ? FIELD.GOAL_FAR - c.x : c.x - FIELD.GOAL_NEAR;
    const need = dir > 0 && c.idx < OFFENSE_COUNT ? world.firstDownX - c.x : -1;
    const reachable = (goalDist > 0 && goalDist <= DIVE_DIST) || (need > 0 && need <= DIVE_DIST);
    if (reachable) {
      move = 'dive';
      ang = goalAng;
    } else if (isQB && c.x >= world.losX + 0.5) {
      // give himself up, but not while the nearest man he knows of is still well away
      if (rx * rx + ry * ry <= SLIDE_DIST * SLIDE_DIST) slide = true;
    } else if (ahead && bestTc < MOVE_TIME) {
      const vmax = c.d.maxSpeed > 0 ? c.d.maxSpeed : 8.6;
      const sf = c.speed / vmax;
      const elu = c.d.elusiveness;
      const evade = elu * (0.6 + 0.4 * sf);
      const power = c.d.breakTackle * (0.5 + 0.5 * sf);
      const fresh = !car || car.jk !== TI[bestJ];
      if (evade > power && fresh) {
        // cut against the tackler's momentum across the lane; with none, away from the side he is on
        const vlat = hx * TVY[bestJ] - hy * TVX[bestJ];
        const lat = hx * ry - hy * rx;
        let side = vlat > 1.5 ? -1 : vlat < -1.5 ? 1 : lat > 0.05 ? -1 : lat < -0.05 ? 1 : c.y > FIELD.CENTER_Y ? -1 : 1;
        const cut = (30 + 35 * elu) * DEG;
        let ny = c.y + Math.sin(bestAng + side * cut) * 2.5;
        if (ny < 1 || ny > FIELD.WIDTH - 1) {
          side = -side;
          ny = c.y + Math.sin(bestAng + side * cut) * 2.5;
        }
        if (ny >= 1 && ny <= FIELD.WIDTH - 1) {
          move = 'juke';
          ang = bestAng + side * cut;
        } else {
          move = 'power';
        }
      } else {
        move = 'power';
      }
    }
  }
  // a quarterback does not trust a lane with a man right on top of him: he gets down
  if (isQB && !slide && move !== 'dive' && c.x >= world.losX + 0.5) {
    for (let j = 0; j < nT; j++) {
      const rx = TX[j] - c.x;
      const ry = TY[j] - c.y;
      if (rx * rx + ry * ry <= SLIDE_NEAR * SLIDE_NEAR) {
        slide = true;
        break;
      }
    }
  }
  o.ang = ang;
  o.score = bestScore;
  o.tc = bestTc;
  o.threatIdx = bestJ >= 0 ? TI[bestJ] : -1;
  o.gain = bestGain;
  o.ob = bestOb;
  o.move = move;
  o.slide = slide;
  o.threats = nT;
  return o;
}

// Ticks left before a player who has just caught the ball has it tucked away (0 for anybody else).
function secureTicksLeft(world, c) {
  const st = world.stats;
  if (!st || st.catcherIdx !== c.idx || !(st.catchTick >= 0)) return 0;
  const hands = c.d.hands >= 0 ? (c.d.hands > 1 ? 1 : c.d.hands) : 0.5;
  const need = Math.round((CATCH_SECURE_SEC * (1.5 - hands)) / DT);
  const left = need - (world.tick - st.catchTick);
  return left > 0 ? left : 0;
}

/**
 * Run with the ball: decide (on the carrier's cadence) and write his intent. Used by update() for the receiver /
 * returner; qbBrain may call it for a quarterback who has crossed the line on a scramble (he then slides before
 * contact). Writes only players[idx].intent / state / brain.car.
 */
export function runWithBall(world, idx) {
  const c = world.players[idx];
  if (!c || c.state === 'down' || c.state === 'slide') return;
  if (c.brain.tk) return; // wrapped up, going down (pursuit.resolveTackles)
  let car = c.brain.car;
  if (!car) {
    car = { t0: world.tick, next: 0, lock: 0, ang: 0, has: false, tc: -1, move: '', jk: -1, out: false, clock: clockPreference(world, c) };
    c.brain.car = car;
  }
  c.state = 'carrier';
  if (c.stun > 0) return; // stumbling out of a broken tackle: kinematics ignores intents until he has his feet
  const tick = world.tick;
  if (tick >= car.next && tick >= car.lock) {
    const awr = awareness(c);
    chooseLane(world, idx, PLAN);
    if (PLAN.slide) {
      c.state = 'slide';
      car.move = 'slide';
      stopIntent(c);
      return;
    }
    car.ang = PLAN.ang;
    car.has = true;
    car.tc = PLAN.tc === Infinity ? -1 : PLAN.tc;
    car.move = PLAN.move;
    car.out = PLAN.ob && (car.clock > 0 || (c.pos === 'QB' && c.idx < OFFENSE_COUNT));
    car.next = tick + 2 + Math.round(2 * (1 - awr));
    if (PLAN.move === 'juke') {
      car.jk = PLAN.threatIdx;
      car.lock = tick + 8 + Math.round(6 * (1 - c.d.elusiveness));
    }
  }
  let tx = c.x + Math.cos(car.ang) * LOOK_AHEAD;
  let ty = c.y + Math.sin(car.ang) * LOOK_AHEAD;
  if (!car.out) {
    const hi = FIELD.WIDTH - SIDELINE_MARGIN;
    ty = ty < SIDELINE_MARGIN ? SIDELINE_MARGIN : ty > hi ? hi : ty;
  }
  if (tx < 0.5) tx = 0.5;
  else if (tx > FIELD.LENGTH - 0.5) tx = FIELD.LENGTH - 0.5;
  // off balance after breaking a tackle he cannot open up yet (pursuit.resolveTackles restores player.balance)
  const bal = typeof c.balance === 'number' ? (c.balance < 0 ? 0 : c.balance > 1 ? 1 : c.balance) : 1;
  let want = c.d.maxSpeed * (STUMBLE_SPEED_FRAC + (1 - STUMBLE_SPEED_FRAC) * bal);
  // securing the catch: until the ball is tucked away he does not open up (surer hands tuck it sooner)
  const secure = secureTicksLeft(world, c);
  if (secure > 0 && want > c.d.maxSpeed * SECURE_SPEED_FRAC) want = c.d.maxSpeed * SECURE_SPEED_FRAC;
  setIntent(c, tx, ty, want, 'run');
}

/** Engine step 3 (after_catch / return): the ball carrier picks his lane and runs. */
export function update(world) {
  const b = world.ball;
  if (b.state !== 'held' || b.carrier < 0) return;
  if (world.phase !== 'after_catch' && world.phase !== 'return') return;
  runWithBall(world, b.carrier);
}
