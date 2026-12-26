// =====================================================================================================================
// qbEval.js - the quarterback's eyes and arithmetic.
// For one receiver: where would the ball meet him, on which trajectory, who can get there by then, is the throwing
// lane clean in space AND time, what are the odds, what is it worth on this down. Everything is computed from what
// the quarterback can PERCEIVE now; nothing here decides an outcome (the ball, the catch and the defenders do).
// =====================================================================================================================
// Callers: qbBrain.update (decisions), analysis / UI (window and lane telemetry). Not called by the engine directly.
//
//   init(world)                                        once after createWorld.
//   updateVision(world)                                qbBrain calls it every tick he holds the ball: refreshes his
//                                                      memory (world.qb.mem) of every defender inside / near his
//                                                      vision cone. Defenders outside the cone stay where he last
//                                                      saw them, with an uncertainty that grows with time.
//   evaluateTarget(world, receiverIdx, out?, opts?)    full evaluation of one receiver "with his eyes on him" (field
//                                                      list on the function). Pure: no events, no draws, writes
//                                                      only `out`.
//   evaluateAllTargets(world, outArray?, opts?)        every eligible receiver, side-effect free (telemetry series).
//                                                      opts.omniscient = true uses TRUE defender positions: for the
//                                                      post-play report only, never for a decision.
//   evaluateAll(world)                                 the brain's periodic refresh: writes world.metrics.laneBlocked
//                                                      / windowScore and the window hysteresis memory world.qb.open.
//   laneObstruction(world, fx, fy, tx, ty, flight?, out?)  space-time throwing-lane test for any segment.
//   leadPoint(world, receiverIdx, speed, extraDelay, out?) linear lead (kept for overlays).
//   routeOutlook(world, receiverIdx, out?)             what the QB knows about his own receiver's route timing.
//
// What he perceives:
//   * defenders: perception.observe(world, qbIdx, ...) (his own reaction delay, perceived-velocity noise), and only
//     for defenders inside the vision cone centred on the receiver he is evaluating (world.qb.visionHalfAngle, from
//     P.qbVisionHalfAngleDeg) or seen in his actual cone this tick; everyone else comes from memory. Their PHYSIQUE
//     (height, arm length: player.body) is visible; their derived ratings, their coverage call and their
//     responsibilities are not - generic closing speed, reaction and vertical are assumed for every defender.
//     Whether a defender is locked up with a blocker (engagedWith) is a visible physical fact.
//   * his own receivers: their delayed position / velocity, plus his KNOWLEDGE of the play (routeRunner:
//     waypoints, expected position) - this is what makes anticipation throws possible.
//
// Integrity rule 4: a defender whose reach intersects the ball's path closes the window (laneBlocked) however much
// separation the receiver has. A touch pass may clear him, at the cost of flight time (and therefore of the window).

import { DT, FIELD, OFFENSE_COUNT } from '../core/constants.js';
import { observe, observeMemo, observeFlags, FLAG_ENGAGED, FLAG_DOWN } from './perception.js';
import { estimateFlightTime, flightTime, throwSpeed, releaseHeight, THROW_TYPES } from './ball.js';
import { ENGAGED_REACH_FRAC } from './catch.js';
import { accuracySigmaAt, baseValue } from '../core/attributes.js';
import { rngHash, rngHashNormal } from '../core/rng.js';

/** The passer's own estimate of his aim spread is capped at this multiple of a rating-50 passer's. */
export const SIGMA_BELIEF_CAP = 1.5;
const REF_PASSER = Object.freeze({ accSigmaShort: baseValue('accSigmaShort', {}), accSigmaMedium: baseValue('accSigmaMedium', {}), accSigmaDeep: baseValue('accSigmaDeep', {}) });
import { projectRoutePosition, nextBreakInfo, routeWaypoints, routeProgress, isReleased, qbRouteAlt, settledAtEnd } from './routeRunner.js';

/** qbBrain refreshes the per-receiver metrics this often (ticks). */
export const EVAL_EVERY_TICKS = 6;
/** Lateral reach (yd) of a defender's arms across the ball's path before he has moved. */
export const LANE_HALF_WIDTH = 1.1;
/** Generic closing speed (yd/s, long-run average of a break; top speed is 1.2 x) the QB grants any defender, and his reaction (s). */
export const DEFENDER_CLOSE_SPEED = 7.2;
export const DEFENDER_REACT_SEC = 0.3;
/** Time constant (s) of a defender's acceleration into his break. */
export const DEFENDER_ACCEL_TAU = 0.35;
/** Each second of look-ahead beyond 0.7 s widens the "defender is in the play" radius at the catch point by this (yd). */
export const HORIZON_RISK_YD_PER_SEC = 2.2;
/** High / low placement throws are only tried inside this range (yd): further out they just hang in the air. */
export const PLACEMENT_MAX_DIST = 18;
/** Length (yd) of the end of the ball's path an underneath defender may step into (undercut). */
export const UNDERCUT_PATH_YD = 5;
/** A lane defender reacts to the release after this long (s) and then slides toward the ball at this speed (yd/s). */
export const LANE_REACT_SEC = 0.22;
export const LANE_MOVE_SPEED = 5.5;
/** Acceleration (yd/s^2) a defender is credited with when he breaks toward the ball's path. */
export const LANE_ACCEL = 14;
const LANE_SETTLED_SPEED2 = 2.5 * 2.5; // perceived speed (yd/s, squared) below which a lane defender is 'settled'
/** A defender moving away from the lane slower than this (yd/s) is treated as standing. */
export const LANE_DRIFT_FREE = 3;
/** Most ground (yd) one defender is credited with sliding into a throwing lane on one throw. */
export const LANE_MAX_SLIDE = 2.5;
/** Margin (yd) outside a defender's reach a lane needs before the quarterback first calls it clean. */
export const LANE_CLEAR_MARGIN_YD = 0;
/** Vertical leap (yd) assumed for every defender on top of his standing reach (the QB cannot know his rating). */
export const GENERIC_VERTICAL_YD = 0.75;
/** Caps on the lead computation (yd, s) so an out-of-range receiver cannot run the estimate away. */
export const MAX_LEAD_DIST = 65;
export const MAX_LEAD_SEC = 3.5;
/** Lead points are kept this far (yd) inside the sidelines and the end line. */
export const FIELD_MARGIN = 2;
/** Defender-free radius (yd) at the catch point, at the ball's arrival, that counts as a fully open window. */
export const OPEN_WINDOW_YD = 3;
/** Share of the quarterback's windup a defender is assumed to use for his break (he reads eyes and shoulders). */
export const WINDUP_READ_FRAC = 0.5;
/** A defender who is behind this depth past the line (yd) and coming at the passer is a rusher: hands up, no slide. */
export const RUSHER_DEPTH_YD = 1;
/** Share of the usual lane interception risk the passer gives a rusher at the line (he bats it, he does not catch it). */
export const RUSHER_INT_SHARE = 0.2;
export const RUSHER_LANE_HALF_WIDTH = 0.9;
/** A defender within this many yards of the receiver right now is in tight coverage (he mirrors the route). */
export const TIGHT_COVERAGE_YD = 3;
/** Separation (yd) a break still ahead of the receiver is expected to win against a defender in tight coverage. */
export const BREAK_WIN_YD = 1.4;
/** A touch pass may hang at most this much longer than the bullet (x flight time). */
export const TOUCH_MAX_TIME_MUL = 1.35;
/** Height (yd) a touch pass is planned to clear a lane defender's reach by. */
export const TOUCH_CLEARANCE_YD = 0.3;
/** Beyond this distance (yd) the default trajectory is a lob. */
export const LOB_DIST = 30;
/** A route "break" is a direction change of at least this much (rad). */
export const BREAK_MIN_TURN = 0.45;
/** Remembered (out of cone) defenders: uncertainty grows this fast (yd/s) up to the cap (yd). */
export const MEMORY_UNCERTAINTY_RATE = 1.2;
export const MEMORY_UNCERTAINTY_MAX = 3;
/** Extra angle (rad) around the cone inside which he still picks defenders up. */
export const CONE_NEAR_MARGIN = 0.14;
/** Anticipation shorter than this (s) is no anticipation: he waits to see the break. */
export const MIN_ANTICIPATION_SEC = 0.1;
/** Deep shots: between these air yards the completion chance he insists on falls to DEEP_SHOT_COMP_MUL x the usual. */
export const DEEP_SHOT_FROM_YD = 12;
export const DEEP_SHOT_FULL_YD = 30;
export const DEEP_SHOT_COMP_MUL = 0.6;
/** A trailing defender on a vertical route: nobody else within this far (yd) of the catch point = no help over the top. */
export const OVER_TOP_HELP_YD = 3.5;
/** ... and the step the receiver has on him counts as this much extra separation (yd) for a ball led down the field. */
export const OVER_TOP_STEP_YD = 1.0;

/**
 * Once he has watched a route break, the quarterback's look at that receiver also covers the cone around the catch
 * point (the window), not only the man. Applying it to EVERY evaluation was measured and not shipped: the shallow
 * cross of the demo play is then open on 200 of 200 snaps at 1.88 s against Cover 3 (a stale memory of a rusher was
 * the only thing closing its lane on half of them), nobody is ever sacked on that play and the dig is never read.
 * The remaining stale-memory lane judgements on routes he has not watched break are a known limitation.
 */
export const WINDOW_LOOK = true;

/** The tight-coverage cap applies only to a defender whose velocity is within this (yd/s) of the receiver's. */
export const TIGHT_NEEDS_MIRROR = true;
export const TIGHT_REL_SPEED = 3.5;

/** Interception share by the arrival defender's leverage is piecewise linear in relU (0.07 at -1, 0.16 at 0, 0.34 at +1). */
export const SMOOTH_LEVERAGE_RISK = true;
/** "Vertical" placements (back shoulder, over the top) need the ROUTE to keep going vertical, not only his last seen velocity. */
export const VERTICAL_BY_ROUTE = true;

/** Placement away from a defender's leverage never moves the ball further along a moving receiver's path (speed over PLACE_MOVING_SPEED yd/s). */
export const PLACE_WITHIN_REACH = true;
export const PLACE_MOVING_SPEED = 4;

/** The sticks multiplier keeps falling with yards short instead of stopping at a floor. */
export const STICKS_TAIL = true;

const ND = 32; // scratch capacity (players)
const REC = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };
const DEF = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };
const EXPECT = { x: 0, y: 0, done: false, leg: 0, speed: 0 };
const NEXTB = {};
const PROG = { leg: 0, legs: 0, released: false, done: false };
const EVAL = {};
// Perceived defenders for the evaluation in progress (refilled by loadDefenders at the start of every public call).
const DX = new Float64Array(ND);
const DY = new Float64Array(ND);
const DVX = new Float64Array(ND);
const DVY = new Float64Array(ND);
const DUNC = new Float64Array(ND); // positional uncertainty (yd): 0 = seen now
const DSTAT = new Int8Array(ND); // 0 = ignore (down), 1 = free, 2 = locked up with a blocker
const DSEEN = new Int8Array(ND); // 1 = seen now, 0 = from memory
const ROUTE = { known: false, onRoute: false, released: true, preBreak: false, breakIn: -1, breakIdx: -1, turn: 0, leg: 0, done: false };
const SOL = { x: 0, y: 0, t: 0, dist: 0, anticipated: false };
const SCAN = { projSep: 0, idx: -1, sep: 0, sepIdx: -1, relU: 0, relV: 0, px: 0, py: 0, closing: 0, second: 0 };
const LANE = { worstIdx: -1, blocked: false, defenderIdx: -1, clearance: Infinity, t: 0, margin: Infinity, blockerIdx: -1, height: 0, reachZ: 0, blockF: 0, jumpZ: 0 };

let OMNI = false; // true only inside an omniscient analysis call

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function num(v, d) {
  return typeof v === 'number' && v === v ? v : d;
}

// (hash2 / hashNormal: the counter-based noise of core/rng.js - no world.rng draw; see rngHash there)
const hash2 = rngHash;
const hashNormal = rngHashNormal;

// What identifies "this look" at a receiver for the misjudgements that last as long as the look does: the tick his
// eyes went to him (qbBrain's readStartTick while that receiver is the read or the committed target), else 0.
function lookKey(qs, receiverIdx) {
  return qs && (qs.readTarget === receiverIdx || qs.targetIdx === receiverIdx) && qs.readStartTick > 0 ? qs.readStartTick : 0;
}

// How badly he reads coverage, 0..1: (1 - d.optionReadSkill)^1.5 - a good reader is nearly exact, the misjudgements
// grow quickly below an average one (0.87 -> 0.05, 0.74 -> 0.13, 0.55 -> 0.30).
function misreadOf(q) {
  const m = 1 - clamp01(num(q.d.optionReadSkill, 0.5));
  return m * Math.sqrt(m);
}

function planOf(world) {
  return world.play && world.play.offense && world.play.offense.qb ? world.play.offense.qb : null;
}

function situationOf(world) {
  return world.play && world.play.situation ? world.play.situation : null;
}

/** Engine hook. */
export function init(world) {
  const q = world.qb;
  q.lastEval = null;
  q.mem = null;
  q.open = null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Vision: cone + memory
// ---------------------------------------------------------------------------------------------------------------------

function angDiff(a, b) {
  let d = a - b;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return d < 0 ? -d : d;
}

function makeMemory(n) {
  const m = { x: new Array(n), y: new Array(n), vx: new Array(n), vy: new Array(n), t: new Array(n) };
  for (let i = 0; i < n; i++) {
    m.x[i] = 0;
    m.y[i] = 0;
    m.vx[i] = 0;
    m.vy[i] = 0;
    m.t[i] = -1;
  }
  return m;
}

/**
 * Refresh the quarterback's memory of the defense: every defender inside his ACTUAL vision cone (around
 * world.qb.lookX / lookY, half-angle world.qb.visionHalfAngle plus a small margin) or within 4.5 yd in front of him
 * is stored as observed (reaction-delayed). The others keep their last seen position / velocity and tick.
 * The first call stores everybody (the pre-snap picture is public). Called by qbBrain; plain JSON in world.qb.mem.
 */
export function updateVision(world) {
  const qs = world.qb;
  const q = world.players[qs.idx];
  const n = world.players.length;
  let first = false;
  if (!qs.mem) {
    qs.mem = makeMemory(n);
    first = true;
  }
  const m = qs.mem;
  const look = Math.atan2(qs.lookY - q.y, qs.lookX - q.x);
  const half = num(qs.visionHalfAngle, 0.56) + CONE_NEAR_MARGIN;
  // (the window he is judging for the receiver he is reading: qbBrain.workRead stores the catch point of his last
  // evaluation in qs.winX / winY, null when he is not on a read - see evaluateTarget's second look angle)
  const hasWin = WINDOW_LOOK && (qs.readTarget >= 0 || !!qs.committed) && typeof qs.winX === 'number' && typeof qs.winY === 'number';
  const look2 = hasWin ? Math.atan2(qs.winY - q.y, qs.winX - q.x) : 0;
  for (let i = OFFENSE_COUNT; i < n; i++) {
    observeMemo(world, qs.idx, i, DEF);
    const dx = DEF.x - q.x;
    const dy = DEF.y - q.y;
    const ang = Math.atan2(dy, dx);
    const off = angDiff(ang, look);
    if (first || off <= half || (hasWin && angDiff(ang, look2) <= half) || (dx * dx + dy * dy < 20.25 && off < 1.75)) {
      m.x[i] = DEF.x + DEF.vx * DEF.age;
      m.y[i] = DEF.y + DEF.vy * DEF.age;
      m.vx[i] = DEF.vx;
      m.vy[i] = DEF.vy;
      m.t[i] = world.tick;
    }
  }
}

// Fill the D* scratch arrays: every defender as the QB would perceive him with his eyes on direction `lookAng`.
// Positions are extrapolated to NOW (observation age x perceived velocity).
// lookAng2 (optional, NaN = none): a second direction his eyes cover in the same look - the WINDOW he would throw
// into. Reading a receiver is reading the grass the ball has to cross and land in, not only the man: on a crossing
// route the catch point is 10+ yd from where the receiver is now, outside a cone centred on him, and the defenders
// who decide the throw used to come from seconds-old memory (a "ghost" in a lane the real player had left).
function loadDefenders(world, q, lookAng, extraDelayTicks, lookAng2) {
  const players = world.players;
  const n = players.length;
  const qs = world.qb;
  const mem = OMNI ? null : qs.mem;
  const half = num(qs.visionHalfAngle, 0.56) + CONE_NEAR_MARGIN;
  for (let i = OFFENSE_COUNT; i < n && i < ND; i++) {
    const pl = players[i];
    // body language as he saw it one reaction time ago (OMNI debug mode reads the truth)
    const flags = OMNI ? (pl.state === 'down' ? FLAG_DOWN : 0) | (pl.engagedWith >= 0 ? FLAG_ENGAGED : 0) : observeFlags(world, q.idx, i);
    if (flags & FLAG_DOWN) {
      DSTAT[i] = 0;
      continue;
    }
    DSTAT[i] = flags & FLAG_ENGAGED ? 2 : 1;
    if (OMNI) {
      DX[i] = pl.x;
      DY[i] = pl.y;
      DVX[i] = pl.vx;
      DVY[i] = pl.vy;
      DUNC[i] = 0;
      DSEEN[i] = 1;
      continue;
    }
    if (extraDelayTicks > 0) observe(world, qs.idx, i, DEF, extraDelayTicks);
    else observeMemo(world, qs.idx, i, DEF);
    let seen = true;
    if (mem && mem.t[i] >= 0 && world.tick - mem.t[i] > 1) {
      const dx = DEF.x - q.x;
      const dy = DEF.y - q.y;
      const ang = Math.atan2(dy, dx);
      seen = dx * dx + dy * dy < 20.25 || angDiff(ang, lookAng) <= half || (lookAng2 === lookAng2 && angDiff(ang, lookAng2) <= half);
    }
    if (seen) {
      DX[i] = DEF.x + DEF.vx * DEF.age;
      DY[i] = DEF.y + DEF.vy * DEF.age;
      DVX[i] = DEF.vx;
      DVY[i] = DEF.vy;
      DUNC[i] = 0;
      DSEEN[i] = 1;
    } else {
      // Out of the cone: where he last saw him, drifting on for a moment, less and less certain.
      const age = (world.tick - mem.t[i]) * DT;
      const hold = age < 0.6 ? age : 0.6;
      const keep = age < 0.6 ? 1 : 0.5;
      DX[i] = mem.x[i] + mem.vx[i] * hold;
      DY[i] = mem.y[i] + mem.vy[i] * hold;
      DVX[i] = mem.vx[i] * keep;
      DVY[i] = mem.vy[i] * keep;
      const u = age * MEMORY_UNCERTAINTY_RATE;
      DUNC[i] = u > MEMORY_UNCERTAINTY_MAX ? MEMORY_UNCERTAINTY_MAX : u;
      DSEEN[i] = 0;
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The receiver: perceived state + knowledge of the play
// ---------------------------------------------------------------------------------------------------------------------

function segDist(px, py, ax, ay, bx, by) {
  const ux = bx - ax;
  const uy = by - ay;
  const l2 = ux * ux + uy * uy;
  let t = l2 > 1e-9 ? ((px - ax) * ux + (py - ay) * uy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const dx = ax + ux * t - px;
  const dy = ay + uy * t - py;
  return Math.sqrt(dx * dx + dy * dy);
}

/**
 * What the quarterback knows about his receiver's route right now (his own play: allowed knowledge).
 * out = { known (he runs a designed route), onRoute (he is where the design says, within 3 yd), released,
 *         preBreak (a break of >= BREAK_MIN_TURN is still ahead), breakIn (s until that break, -1 when none),
 *         breakIdx, turn (rad), leg, done }.
 */
let ROUTE_ALT = -1; // set by routeOutlook for the receiver being evaluated

export function routeOutlook(world, receiverIdx, out) {
  const o = out || {};
  const p = world.players[receiverIdx];
  o.known = false;
  o.onRoute = false;
  o.released = true;
  o.preBreak = false;
  o.breakIn = -1;
  o.breakIdx = -1;
  o.turn = 0;
  o.leg = 0;
  o.done = false;
  // an option route: the alternative HE expects (his own read until he has seen the break), never the receiver's
  // private decision
  ROUTE_ALT = qbRouteAlt(world, receiverIdx);
  const wps = routeWaypoints(world, receiverIdx, ROUTE_ALT);
  if (!wps || wps.length === 0 || !routeProgress(world, receiverIdx, PROG)) return o;
  o.known = true;
  o.released = !!PROG.released && (p.role !== 'check_release' || isReleased(p));
  o.leg = PROG.leg;
  o.done = !!PROG.done;
  if (o.done || PROG.leg >= wps.length) {
    o.done = true;
    return o;
  }
  const qIdx = world.qb.idx;
  observe(world, qIdx, receiverIdx, REC);
  const nx = REC.x + REC.vx * REC.age;
  const ny = REC.y + REC.vy * REC.age;
  const leg = PROG.leg;
  const ax = leg > 0 ? wps[leg - 1].x : num(p.homeX, nx);
  const ay = leg > 0 ? wps[leg - 1].y : num(p.homeY, ny);
  o.onRoute = segDist(nx, ny, ax, ay, wps[leg].x, wps[leg].y) <= 3;
  if (!o.onRoute) return o;
  // Next real break ahead of him and the time to reach it (routeRunner simulates his own braking and plant).
  if (nextBreakInfo(world, receiverIdx, NEXTB, ROUTE_ALT) && NEXTB.angle >= BREAK_MIN_TURN) {
    o.preBreak = true;
    o.breakIdx = NEXTB.leg;
    o.turn = NEXTB.angle;
    o.breakIn = NEXTB.eta === NEXTB.eta && NEXTB.eta < 20 ? NEXTB.eta : NEXTB.dist / Math.max(1, 0.8 * (p.d && p.d.maxSpeed > 0 ? p.d.maxSpeed : 8.5));
  }
  return o;
}

// Where the receiver will be `ahead` seconds from now, as the quarterback projects it. Uses the route when the
// receiver is on it (so the projection turns the corner with him: anticipation); otherwise his perceived velocity.
// Requires ROUTE (routeOutlook) and REC (observation) to be current. Writes SOL.x / SOL.y / SOL.anticipated.
/** Believed-vs-true receiver position gap (yd) above which the quarterback's projection follows his own (stale) picture. */
export const OFF_ROUTE_SEEN_YD = 1.5;
/** A defender this far (yd) behind the rush line is a rusher for the lane model whatever his momentary velocity. */
export const RUSH_DEEP_YD = 1.0;

/** Time constant (s) of the drift he credits a defender with while he WAITS for a route to break (a dropper settles). */
export const WAIT_CARRY_TAU = 0.6;
/** 1-sigma misjudgement (yd) of the window at the catch point by a quarterback with no feel for reading coverage (x (1 - d.optionReadSkill)^1.5). */
export const MISREAD_WINDOW_YD = 3.0;
/** 1-sigma misjudgement (yd) of an underneath defender's reach into the throwing lane (x (1 - d.optionReadSkill)^1.5). */
export const MISREAD_LANE_YD = 2.4;
// Seconds the quarterback would still wait before starting this throw (a route whose break is further away than he
// can anticipate): set by evaluateTarget around the catch-point / defender scans, 0 otherwise.
let WAIT = 0;

/** A settled receiver is led by at most SETTLED_LEAD_FRAC x SETTLED_LEAD_SEC of his perceived drift (routeRunner uses the same pair). */
export const SETTLED_LEAD_SEC = 0.6;
export const SETTLED_LEAD_FRAC = 0.3;

function projectReceiver(world, receiverIdx, ahead) {
  let x;
  let y;
  let anticipated = false;
  let useRoute = ROUTE.known && ROUTE.onRoute && !ROUTE.done;
  if (useRoute) {
    // The route simulation turns the corner with him (braking, plant, re-acceleration): this is what lets the
    // quarterback throw to a spot the receiver has not turned toward yet.
    if (projectRoutePosition(world, receiverIdx, ahead, EXPECT, ROUTE_ALT)) {
      x = EXPECT.x;
      y = EXPECT.y;
      // The projection starts from where the receiver really is; the quarterback only knows where he SAW him one
      // reaction time ago. Through a normal cut the two agree to within a yard (he knows the route). When they are
      // far apart the receiver has just been knocked off his path (a jam, a collision): the quarterback does not
      // know that yet, so the projection is carried back to the receiver he believes in.
      if (!OMNI) {
        const rp = world.players[receiverIdx];
        const ex = REC.x + REC.vx * REC.age - rp.x;
        const ey = REC.y + REC.vy * REC.age - rp.y;
        const el = Math.sqrt(ex * ex + ey * ey);
        if (el > OFF_ROUTE_SEEN_YD) {
          const k = el >= OFF_ROUTE_SEEN_YD + 1 ? 1 : el - OFF_ROUTE_SEEN_YD;
          x += ex * k;
          y += ey * k;
        }
      }
      anticipated = ROUTE.preBreak && ROUTE.breakIn < ahead;
    } else {
      useRoute = false;
    }
  }
  if (!useRoute) {
    let lead = REC.age + ahead;
    if (lead > MAX_LEAD_SEC) lead = MAX_LEAD_SEC;
    // A route that ends by sitting down: he knows the receiver is settling, so the ball goes to the man and not to
    // where his last drifting step would carry him over the whole windup and flight.
    if (ROUTE.known && ROUTE.done && settledAtEnd(world, receiverIdx)) lead = REC.age + SETTLED_LEAD_FRAC * (ahead < SETTLED_LEAD_SEC ? ahead : SETTLED_LEAD_SEC);
    x = REC.x + REC.vx * lead;
    y = REC.y + REC.vy * lead;
    anticipated = false;
  }
  if (y < FIELD_MARGIN) y = FIELD_MARGIN;
  else if (y > FIELD.WIDTH - FIELD_MARGIN) y = FIELD.WIDTH - FIELD_MARGIN;
  if (x > FIELD.LENGTH - FIELD_MARGIN) x = FIELD.LENGTH - FIELD_MARGIN;
  if (x < FIELD_MARGIN) x = FIELD_MARGIN;
  SOL.x = x;
  SOL.y = y;
  SOL.anticipated = anticipated;
}

// Catch point for a throw type: iterate the receiver's projection against the ball's flight time (ball.flightTime;
// fixedTime > 0 = a hang time already solved, e.g. a touch pass over a defender). Writes SOL { x, y, t, dist, anticipated }.
function solveCatchPoint(world, q, receiverIdx, type, fixedTime, windup) {
  let t = 0;
  let dist = 0;
  SOL.x = REC.x;
  SOL.y = REC.y;
  for (let i = 0; i < 3; i++) {
    const dx = SOL.x - q.x;
    const dy = SOL.y - q.y;
    dist = Math.sqrt(dx * dx + dy * dy);
    if (dist > MAX_LEAD_DIST) dist = MAX_LEAD_DIST;
    t = fixedTime > 0 ? fixedTime : flightTime(dist, type, q.d, world.P);
    if (!(t < MAX_LEAD_SEC)) t = MAX_LEAD_SEC;
    projectReceiver(world, receiverIdx, windup + WAIT + t);
  }
  const dx = SOL.x - q.x;
  const dy = SOL.y - q.y;
  SOL.dist = Math.sqrt(dx * dx + dy * dy);
  SOL.t = t;
}

/**
 * Where a ball released `extraDelay` seconds from now at `speed` yd/s meets the receiver, assuming he keeps his
 * perceived velocity (no route knowledge). out = { x, y, t (flight time, s), dist (yd) }.
 */
export function leadPoint(world, receiverIdx, speed, extraDelay, out) {
  const o = out || {};
  const q = world.players[world.qb.idx];
  observe(world, q.idx, receiverIdx, REC);
  const delay = extraDelay > 0 ? extraDelay : 0;
  let x = REC.x;
  let y = REC.y;
  let t = 0;
  let dist = 0;
  for (let i = 0; i < 4; i++) {
    const dx = x - q.x;
    const dy = y - q.y;
    dist = Math.sqrt(dx * dx + dy * dy);
    if (dist > MAX_LEAD_DIST) dist = MAX_LEAD_DIST;
    t = estimateFlightTime(world.P, dist, speed);
    if (t > MAX_LEAD_SEC) t = MAX_LEAD_SEC;
    const lead = REC.age + delay + t;
    x = REC.x + REC.vx * lead;
    y = REC.y + REC.vy * lead;
    if (y < FIELD_MARGIN) y = FIELD_MARGIN;
    else if (y > FIELD.WIDTH - FIELD_MARGIN) y = FIELD.WIDTH - FIELD_MARGIN;
    if (x > FIELD.LENGTH - FIELD_MARGIN) x = FIELD.LENGTH - FIELD_MARGIN;
  }
  o.x = x;
  o.y = y;
  o.t = t;
  o.dist = dist;
  return o;
}

// ---------------------------------------------------------------------------------------------------------------------
// Defenders against the catch point and against the ball's path
// ---------------------------------------------------------------------------------------------------------------------

// Every free perceived defender's reachable set at the ball's arrival against the catch point (cx, cy):
//   he carries on with his perceived velocity through the first part of the windup plus his reaction, loses time
//   turning if he is moving the wrong way (leverage), then closes at DEFENDER_CLOSE_SPEED for the rest of the
//   windup (he leans on the quarterback's eyes and shoulders: WINDUP_READ_FRAC of it) and the whole flight
//   (a defender already driving on the spot faster than that keeps his speed). margin = distance left at arrival; SCAN.projSep = the smallest.
// Also the CURRENT separation to the receiver's present position (rx, ry) among defenders he can see.
function scanDefenders(world, q, cx, cy, rx, ry, pre, flight, breakAhead) {
  const n = world.players.length;
  // The last UNDERCUT_PATH_YD of the ball's path: a defender underneath does not have to reach the catch point, only
  // the ball on its way in.
  let wx = q.x - cx;
  let wy = q.y - cy;
  const wl = Math.sqrt(wx * wx + wy * wy);
  if (wl > 1e-6) {
    wx /= wl;
    wy /= wl;
  }
  const underLen = wl - 2 < UNDERCUT_PATH_YD ? (wl > 2 ? wl - 2 : 0) : UNDERCUT_PATH_YD;
  // Reaction still to come: the part of the throwing motion already shown has used some of it up.
  const qs = world.qb;
  const shown = !OMNI && qs.committed && qs.windupTotal > pre ? qs.windupTotal - pre : 0;
  let reactLeft = DEFENDER_REACT_SEC - WINDUP_READ_FRAC * shown;
  if (reactLeft < 0) reactLeft = 0;
  const waitCarry = WAIT > 0 ? WAIT_CARRY_TAU * (1 - Math.exp(-WAIT / WAIT_CARRY_TAU)) : 0;
  let best = Infinity;
  let bestIdx = -1;
  let second = Infinity;
  let sep = Infinity;
  let sepIdx = -1;
  let bpx = 0;
  let bpy = 0;
  let bclose = 0;
  for (let i = OFFENSE_COUNT; i < n && i < ND; i++) {
    if (DSTAT[i] === 0) continue;
    const sx = DX[i] - rx;
    const sy = DY[i] - ry;
    const s = Math.sqrt(sx * sx + sy * sy);
    if (DSEEN[i] === 1 && s < sep) {
      sep = s;
      sepIdx = i;
    }
    if (DSTAT[i] === 2) continue; // locked up with a blocker: he is not breaking on anything
    const vx = DVX[i];
    const vy = DVY[i];
    const sp = Math.sqrt(vx * vx + vy * vy);
    // He reads the passer: the throwing motion and the eyes are public, so part of the windup
    // (WINDUP_READ_FRAC) already counts as his break; until then he carries his perceived velocity.
    // (while he waits for a break the defender has nothing to break on: he keeps doing what he is doing, and a
    // drop or a drift runs out - WAIT_CARRY_TAU)
    const carry = (1 - WINDUP_READ_FRAC) * pre + reactLeft + waitCarry;
    let px = DX[i] + vx * carry;
    let py = DY[i] + vy * carry;
    // A defender drifting AWAY from the spot gets no credit for the yards he is about to give up (he may already
    // be planting: what the quarterback sees is a reaction time old); he still pays for the turn below.
    // (phase 5: letting a defender seen running away keep part of that speed was tried and taken out - it broke
    // integrity rule 4, a flat ball through a linebacker on 8 of 30 seeds, and made the commit-time estimate of a
    // dig optimistic: the defenders plant on the wind-up, exactly as the comment above says.)
    if ((cx - DX[i]) * vx + (cy - DY[i]) * vy < 0) {
      px = DX[i];
      py = DY[i];
    }
    let along = (px - cx) * wx + (py - cy) * wy;
    along = along < 0 ? 0 : along > underLen ? underLen : along;
    const dx = cx + wx * along - px;
    const dy = cy + wy * along - py;
    const dist = Math.sqrt(dx * dx + dy * dy);
    let cosA = 1;
    if (sp > 0.5 && dist > 0.3) cosA = (vx * dx + vy * dy) / (sp * dist);
    const turnPen = sp > 0.5 ? 0.3 * (sp / 8) * (1 - cosA) : 0;
    let run = WINDUP_READ_FRAC * pre + flight - reactLeft - turnPen;
    if (run < 0) run = 0;
    // Burst toward the spot from the speed he already carries toward it (a standing defender needs his first
    // steps; a man defender in phase with a vertical route is not outrun).
    const closing = sp > 0.5 ? sp * cosA : 0;
    const reach = burstReach(run, closing);
    let m = dist - reach - 0.5 * DUNC[i];
    // (phase 5: "mirrors him" is only true of a defender moving WITH the receiver. A hook linebacker a seam is
    // running past is within 3 yd for a moment and is not in coverage on him: relative speed over
    // TIGHT_REL_SPEED means the gap is opening or closing on its own and the projection above already has it.)
    if (s < TIGHT_COVERAGE_YD && DSEEN[i] === 1 && !(TIGHT_NEEDS_MIRROR && relSpeed2(vx, vy) > TIGHT_REL_SPEED * TIGHT_REL_SPEED)) {
      // Tight coverage: a defender on the receiver's hip mirrors him. Whatever the route does, he is granted no
      // more than the present gap plus what a break wins (more when the break is still ahead of the receiver:
      // the defender has to react to it), less whatever leverage he already holds toward the catch point.
      const tx = cx - rx;
      const ty = cy - ry;
      const tl = Math.sqrt(tx * tx + ty * ty);
      const lev = tl > 0.5 ? (sx * tx + sy * ty) / tl : 0; // > 0: he is on the catch-point side of the receiver
      let cap = s + (breakAhead ? BREAK_WIN_YD : 0.5 * BREAK_WIN_YD) - (lev > 0 ? lev : 0);
      if (cap < 0) cap = 0;
      if (m > cap) m = cap;
    }
    if (m < 0) m = 0;
    if (m < best) {
      second = best;
      best = m;
      bestIdx = i;
      bpx = px;
      bpy = py;
      bclose = closing;
    } else if (m < second) {
      second = m;
    }
  }
  SCAN.projSep = best;
  SCAN.idx = bestIdx;
  SCAN.second = second;
  SCAN.sep = sep;
  SCAN.sepIdx = sepIdx;
  SCAN.px = bpx;
  SCAN.py = bpy;
  SCAN.closing = bclose;
  // Leverage of the closest defender relative to the catch point: relU > 0 = on the quarterback's side of it
  // (underneath / undercutting), < 0 = behind it (over the top); relV = lateral offset.
  if (bestIdx >= 0) {
    let ux = q.x - cx;
    let uy = q.y - cy;
    const l = Math.sqrt(ux * ux + uy * uy);
    if (l > 1e-6) {
      ux /= l;
      uy /= l;
    } else {
      ux = -1;
      uy = 0;
    }
    SCAN.relU = (bpx - cx) * ux + (bpy - cy) * uy;
    SCAN.relV = -(bpx - cx) * uy + (bpy - cy) * ux;
  } else {
    SCAN.relU = 0;
    SCAN.relV = 0;
  }
}

// Squared speed (yd/s) of a defender relative to the receiver being evaluated (REC is his current observation).
function relSpeed2(vx, vy) {
  const ax = vx - REC.vx;
  const ay = vy - REC.vy;
  return ax * ax + ay * ay;
}

// Yards a defender covers in `run` seconds of breaking on the ball, starting with speed v0 (yd/s) toward the spot:
// exponential approach to a generic top speed (1.2 x DEFENDER_CLOSE_SPEED) with time constant DEFENDER_ACCEL_TAU.
// From a standstill: 0.5 s -> 2.0 yd, 1 s -> 5.8 yd, 1.5 s -> 10 yd (the long-run average is DEFENDER_CLOSE_SPEED).
function burstReach(run, v0) {
  if (!(run > 0)) return 0;
  const top = 1.2 * DEFENDER_CLOSE_SPEED;
  let v = v0 > 0 ? v0 : 0;
  if (v > 10) v = 10;
  if (v >= top) return v * run;
  return top * run - (top - v) * DEFENDER_ACCEL_TAU * (1 - Math.exp(-run / DEFENDER_ACCEL_TAU));
}

function standingReachOf(pl) {
  const b = pl.body;
  const h = b && b.heightIn > 0 ? b.heightIn : 73;
  const a = b && b.armIn > 0 ? b.armIn : 32;
  return (0.86 * h + a) / 36;
}

// Space-time lane scan over the D* arrays for a throw from (fx, fy) to (tx, ty):
//   flight time T (s), released `pre` seconds from now at height z0, arriving at height z1.
//   The ball is at fraction f of the path at time ~ f x T, at height z0 + (z1 - z0) f + g T^2 f (1 - f) / 2.
//   A defender carries his velocity until the release, reacts after LANE_REACT_SEC, then slides toward the path at
//   LANE_MOVE_SPEED; he may also drift along the path to where the ball comes down into his reach. He obstructs
//   when the ball is inside his lateral reach while at or below his vertical reach (standing; jumping once he has
//   had time to gather) x P.tipReachScale. A defender locked up with a blocker only bats a ball thrown through him.
// Writes LANE { blocked, blockerIdx, margin (yd outside the most dangerous defender's reach, < 0 = blocked),
//               defenderIdx / clearance / t (defender nearest the path: lateral yd and path fraction), height, reachZ }.
/** Phase 5: a defender who cannot see the passer does not play the throwing lane. He is seen running faster than
 * LANE_AWAY_SPEED (yd/s) with the passer more than ~100 degrees off his direction of travel (LANE_AWAY_COS). */
export const LANE_NEEDS_EYES = true;
export const LANE_AWAY_SPEED = 4;
export const LANE_AWAY_COS = -0.17;

function laneScan(world, fx, fy, tx, ty, T, z0, z1, pre) {
  const players = world.players;
  const n = players.length;
  const ax = tx - fx;
  const ay = ty - fy;
  const l2 = ax * ax + ay * ay;
  const len = Math.sqrt(l2);
  const g = num(world.P && world.P.gravity, 10.725);
  const tipScale = num(world.P && world.P.tipReachScale, 1);
  const arc = 0.5 * g * T * T;
  const rushLine = num(world.losX, 35) + RUSHER_DEPTH_YD;
  const head = pre > 0 ? WINDUP_READ_FRAC * pre : 0;
  let nearIdx = -1;
  let nearD = Infinity;
  let nearF = 0;
  let worst = Infinity;
  let worstIdx = -1;
  let worstZ = 0;
  let worstReach = 0;
  let worstF = 0;
  if (l2 > 1e-6) {
    for (let i = OFFENSE_COUNT; i < n && i < ND; i++) {
      if (DSTAT[i] === 0) continue;
      const locked = DSTAT[i] === 2;
      const vx = locked ? 0 : DVX[i];
      const vy = locked ? 0 : DVY[i];
      // Where he will be at the release: carried along his perceived velocity when that takes him TOWARD the
      // ball's path; a defender drifting out of the lane gets no credit for it (he can plant and come back
      // while the quarterback winds up).
      let px = DX[i];
      let py = DY[i];
      let f0 = ((px - fx) * ax + (py - fy) * ay) / l2;
      let d0 = Math.abs((px - fx) * ay - (py - fy) * ax) / len;
      if (pre > 0 && (vx !== 0 || vy !== 0)) {
        const qx = px + vx * pre;
        const qy = py + vy * pre;
        const f1 = ((qx - fx) * ax + (qy - fy) * ay) / l2;
        const d1 = Math.abs((qx - fx) * ay - (qy - fy) * ax) / len;
        if ((d1 < d0 && f1 >= 0.06 && f1 <= 0.88) || f0 < 0.06 || f0 > 0.88) {
          px = qx;
          py = qy;
          f0 = f1;
          d0 = d1;
        }
      }
      if (f0 < 0.06 || f0 > 0.88) continue; // behind the passer, or at the catch point (a window problem)
      if (d0 < nearD) {
        nearD = d0;
        nearIdx = i;
        nearF = f0;
      }
      if (d0 > 7) continue;
      // A rusher (in the backfield, coming at him) gets his hands up in the lane he is running through but
      // does not slide along it or time a full jump: arm span and a half leap.
      // (a man well into the backfield is in the rush whichever way a blocker has him moving this instant; right
      // at the line it takes coming at the passer to be one - a defender hovering there is reading the throw)
      const rusher = !locked && DX[i] < rushLine && (DX[i] < rushLine - RUSH_DEEP_YD || (vx * (fx - DX[i]) + vy * (fy - DY[i])) > 0);
      const stand = standingReachOf(players[i]) * tipScale;
      const jump = (standingReachOf(players[i]) + (rusher ? 0.4 : 1) * GENERIC_VERTICAL_YD) * tipScale;
      const lateral = locked ? 0.35 : rusher ? RUSHER_LANE_HALF_WIDTH : LANE_HALF_WIDTH;
      // (LANE_NEEDS_EYES: a defender seen running with the passer behind him - a linebacker chasing a back, a man
      // defender in trail - is not reading the throw: catch.js gives a defender who cannot see the ball no tracking
      // at all, so in the passer's eyes he is a body and a pair of arms where he runs, no slide and no timed jump)
      let away = false;
      if (LANE_NEEDS_EYES && !locked && !rusher) {
        const sp2 = vx * vx + vy * vy;
        if (sp2 > LANE_AWAY_SPEED * LANE_AWAY_SPEED) {
          const qx = fx - DX[i];
          const qy = fy - DY[i];
          away = vx * qx + vy * qy < LANE_AWAY_COS * Math.sqrt(sp2 * (qx * qx + qy * qy));
        }
      }
      for (let k = 0; k < 4; k++) {
        let f = f0 + k * (2.2 / (len > 6 ? len : 6)); // drift with the ball in ~2 yd steps
        if (f > 0.88) f = 0.88;
        const tf = T * f;
        const z = z0 + (z1 - z0) * f + arc * f * (1 - f);
        let move = 0;
        let reachZ = stand;
        if (away) {
          reachZ = stand;
        } else if (!locked) {
          // (an underneath defender reads the throwing motion: the share of the windup still to come that
          // scanDefenders also grants him counts as a head start on the ball)
          // (a rusher is fighting a blocker, not reading the windup; a defender SETTLED in the lane is sitting on
          // the quarterback's eyes and breaks on the whole motion, one on the move only catches the end of it)
          const settled = vx * vx + vy * vy < LANE_SETTLED_SPEED2;
          const te = rusher ? tf : tf + (settled && pre > 0 ? pre : head);
          if (te > LANE_REACT_SEC && !rusher) move = te - LANE_REACT_SEC; // seconds he has to move (turned into yards below)
          if (te > LANE_REACT_SEC + 0.12) reachZ = jump;
        } else {
          // (hands on a blocker: the same reduced reach catch.js gives him, a little short of it in the passer's eyes)
          reachZ = stand * (ENGAGED_REACH_FRAC - 0.03);
        }
        if (z > reachZ + 0.05) {
          if (locked) break;
          continue;
        }
        const drift = tf < LANE_REACT_SEC ? tf : LANE_REACT_SEC;
        const cx = px + vx * drift;
        const cy = py + vy * drift;
        const ex = fx + ax * f - cx;
        const ey = fy + ay * f - cy;
        const el = Math.sqrt(ex * ex + ey * ey);
        if (move > 0) {
          // How far he can get toward the ball's path in that time, from what he is doing NOW: his perceived
          // velocity toward the lane, then acceleration-limited closing up to a shuffle / break speed. A man
          // carrying a receiver away from the lane first has to stop (he gets nothing, or loses ground); nobody
          // slides more than LANE_MAX_SLIDE on one throw.
          const vt = el > 1e-6 ? (vx * ex + vy * ey) / el : 0;
          // (a defender drifting off the lane at a shuffle can plant and come back: only one really running away,
          // faster than LANE_DRIFT_FREE, is treated as leaving)
          const v0 = vt > LANE_MOVE_SPEED ? LANE_MOVE_SPEED : vt >= 0 ? vt : vt > -LANE_DRIFT_FREE ? 0 : vt + LANE_DRIFT_FREE;
          const t1 = (LANE_MOVE_SPEED - v0) / LANE_ACCEL;
          let sl = move <= t1 ? v0 * move + 0.5 * LANE_ACCEL * move * move : v0 * t1 + 0.5 * LANE_ACCEL * t1 * t1 + LANE_MOVE_SPEED * (move - t1);
          if (sl > LANE_MAX_SLIDE) sl = LANE_MAX_SLIDE;
          else if (sl < -LANE_MAX_SLIDE) sl = -LANE_MAX_SLIDE;
          move = sl;
        }
        const m = el - lateral - move - 0.4 * DUNC[i];
        if (m < worst) {
          worst = m;
          worstIdx = i;
          worstZ = z;
          worstReach = reachZ;
          worstF = f;
        }
        if (locked) break;
      }
    }
  }
  LANE.blocked = worst < 0;
  LANE.blockerIdx = worst < 0 ? worstIdx : -1;
  LANE.margin = worst;
  LANE.defenderIdx = worst < 0 ? worstIdx : nearIdx;
  LANE.clearance = nearD;
  LANE.t = nearF;
  LANE.height = worstZ;
  LANE.reachZ = worstReach;
  LANE.blockF = worstF;
  LANE.worstIdx = worstIdx;
  LANE.jumpZ = worstIdx >= 0 ? (standingReachOf(players[worstIdx]) + GENERIC_VERTICAL_YD) * tipScale : 0;
}

/**
 * Throwing-lane test between (fx, fy) and (tx, ty) as the quarterback perceives the defense (eyes down the lane).
 *   flight (optional): { time (s; default a bullet from this QB), z0 (release height; default his), z1 (arrival
 *                        height, default 1.4), windup (s until the release, default 0) }
 * out = { blocked, defenderIdx (the blocker, else the defender nearest the path, -1 when nobody is near),
 *         clearance (lateral yd from the path of that nearest defender, Infinity when none), t (0..1 along the path),
 *         margin (yd outside the most dangerous reach; negative = blocked), blockerIdx, height, reachZ }.
 * Legacy call shape laneObstruction(world, fx, fy, tx, ty, out) is accepted.
 */
export function laneObstruction(world, fx, fy, tx, ty, flight, out) {
  let fl = flight;
  let o = out;
  if (o === undefined && fl && typeof fl === 'object' && fl.time === undefined && fl.z0 === undefined && fl.windup === undefined) {
    o = fl;
    fl = null;
  }
  if (!o) o = {};
  const q = world.players[world.qb.idx];
  const dx = tx - fx;
  const dy = ty - fy;
  const dist = Math.sqrt(dx * dx + dy * dy);
  loadDefenders(world, q, Math.atan2(dy, dx), 0);
  const time = fl && fl.time > 0 ? fl.time : estimateFlightTime(world.P, dist, throwSpeed(q.d, 'bullet'));
  const z0 = fl && fl.z0 > 0 ? fl.z0 : releaseHeight(q);
  const z1 = fl && fl.z1 > 0 ? fl.z1 : THROW_TYPES.bullet.aimZ;
  laneScan(world, fx, fy, tx, ty, time, z0, z1, fl && fl.windup > 0 ? fl.windup : 0);
  o.blocked = LANE.blocked;
  o.defenderIdx = LANE.defenderIdx;
  o.clearance = LANE.clearance;
  o.t = LANE.t;
  o.margin = LANE.margin;
  o.blockerIdx = LANE.blockerIdx;
  o.height = LANE.height;
  o.reachZ = LANE.reachZ;
  return o;
}

// ---------------------------------------------------------------------------------------------------------------------
// The evaluation
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Thresholds a window must clear for this quarterback on this play (plan sliders, situation, Coaching Lab params).
 * out = { needSep (yd of projected separation at arrival), needNow (yd of separation now), needComp, maxInt, aggr }.
 */
export function windowThresholds(world, out) {
  const o = out || {};
  const plan = planOf(world);
  const sit = situationOf(world);
  let aggr = plan ? num(plan.aggressiveness, 0.5) : 0.5;
  let riskTol = plan ? num(plan.riskTolerance, 0.5) : 0.5;
  const minSep = plan ? num(plan.minSeparation, 1.5) : 1.5;
  if (sit) {
    aggr = 0.7 * aggr + 0.3 * num(sit.offAggression, 0.5);
    // Clock and score: trailing late he must push it; protecting a lead late he will not gamble.
    if (num(sit.quarter, 1) >= 4 && num(sit.clockSec, 900) < 300) {
      const diff = num(sit.scoreDiff, 0);
      if (diff < 0) {
        aggr += 0.2;
        riskTol += 0.15;
      } else if (diff > 0) {
        aggr -= 0.15;
        riskTol -= 0.2;
      }
    }
    if (num(sit.down, 1) >= 4) riskTol += 0.15; // nothing to save the ball for
  }
  aggr = clamp01(aggr);
  riskTol = clamp01(riskTol);
  o.aggr = aggr;
  o.riskTol = riskTol;
  o.needSep = minSep * (0.7 - 0.5 * aggr);
  o.needNow = minSep * (0.7 - 0.4 * aggr);
  o.needComp = 0.42 - 0.28 * (aggr - 0.5);
  o.maxInt = (0.05 + 0.12 * riskTol) * num(world.P && world.P.qbRiskScale, 1);
  return o;
}

const TH = { needSep: 0, needNow: 0, needComp: 0, maxInt: 0, aggr: 0.5, riskTol: 0.5 };

function pushReason(o, code) {
  if (o.reasons.length < 8) o.reasons.push(code);
}

/**
 * Evaluate one receiver as the quarterback perceives the field right now, with his eyes on him.
 * opts (optional): { windup: seconds until the ball would leave (default: the rest of his windup, else his release time),
 *                    hurry: 0..1 (a rushed look: staler picture and a seeded misjudgement of the window),
 *                    omniscient: true (analysis only: true defender positions) }
 * out = {
 *   receiverIdx,
 *   throwType            'bullet' | 'lead' | 'touch' | 'lob' | 'back_shoulder' | 'high' | 'low'
 *   clearDist, clearHeight  for a touch pass over a lane defender: the obstacle ball.throwBall must clear (yd)
 *   aimX, aimY, aimZ     where he would put the ball (catch point + placement), arrival height
 *   catchX, catchY       projected catch point (receiver and ball meet)
 *   dist, flightTime     yards and seconds of that throw; windup = seconds until he could release it
 *   sep / separation     yards from the receiver to the nearest defender he can see NOW; nearestDefenderIdx
 *   projSep / arrivalMargin   yards the closest defender would still be from the catch point at arrival;
 *                        arrivalDefenderIdx, leverage ('under' | 'over' | 'inside' | 'outside' | 'none'),
 *                        closingSpeed (yd/s of that defender toward the catch point)
 *   laneBlocked, laneBlockerId / laneDefenderIdx, laneClearance, laneMargin, bulletLaneBlocked,
 *                        laneBlockerSpeed (perceived yd/s of the blocker: standing in the lane or running through it)
 *   intRisk / interceptionProb, deflectRisk
 *   sigma                aim-error sigma (yd) he expects: distance x pressure x platform x throw type
 *   compProb / completionProb
 *   airYards, yac, expYards (air + YAC potential), toSticks (yd short of the marker at the catch; < 0 = past it)
 *   sticks               situational multiplier (down and distance, red zone)
 *   score                the single number the brain compares reads with
 *   windowScore          0..1 openness (telemetry: frames' m.win)
 *   windowOpen           would he pull the trigger (thresholds with hysteresis; pre-break needs anticipation)
 *   geomOpen             the window itself is there (ignoring whether he may anticipate it yet)
 *   preBreak, breakIn, anticipation (the throw must leave before the break), anticipationAllowed, onRoute, released
 *   reasons              [codes]: 'not_released' 'out_of_range' 'lane_blocked' 'tight_coverage' 'closing_defender'
 *                        'covered_now' 'int_risk' 'low_completion' 'pre_break' 'short_of_sticks' 'touch_over_lane'
 *                        'back_shoulder' 'out_of_cone'
 * }
 */
export function evaluateTarget(world, receiverIdx, out, opts) {
  const o = out || {};
  const prevOmni = OMNI;
  OMNI = !!(opts && opts.omniscient);
  const hurry = opts && opts.hurry > 0 ? (opts.hurry > 1 ? 1 : opts.hurry) : 0;
  const qs = world.qb;
  const q = world.players[qs.idx];
  const recv = world.players[receiverIdx];
  const P = world.P;
  if (!o.reasons) o.reasons = [];
  o.reasons.length = 0;
  const windup = opts && opts.windup >= 0 ? opts.windup : qs.windup > 0 ? qs.windup : q.d.releaseTime;

  // --- the receiver ---------------------------------------------------------------------------------------------
  routeOutlook(world, receiverIdx, ROUTE); // leaves REC = his observation when the route is known
  observe(world, qs.idx, receiverIdx, REC);
  const rx = REC.x + REC.vx * REC.age;
  const ry = REC.y + REC.vy * REC.age;
  const rsp = Math.sqrt(REC.vx * REC.vx + REC.vy * REC.vy);
  const lookAng = Math.atan2(ry - q.y, rx - q.x);
  loadDefenders(world, q, lookAng, hurry > 0 ? Math.round(hurry * 5) : 0);
  // A route whose break is further off than he can anticipate is not thrown now: what he judges is the throw he
  // WOULD make on time (the ball leaving `lead` before the break). The receiver is projected through the break and
  // the defenders are given only their present drift for the wait - they cannot break on a ball that is not coming.
  const plan = planOf(world);
  const lead = num(q.d.anticipationLead, 0.15) * (0.4 + 1.2 * (plan ? num(plan.anticipation, 0.5) : 0.5));
  const prevWait = WAIT;
  WAIT = ROUTE.preBreak && ROUTE.onRoute && ROUTE.breakIn > lead ? ROUTE.breakIn - (lead >= MIN_ANTICIPATION_SEC ? lead : 0) : 0;
  const waited = WAIT;

  // --- trajectory ---------------------------------------------------------------------------------------------------
  // Default: the flattest ball he can throw there. Alternatives are tried only when the geometry asks for them:
  // a touch pass over an underneath defender in the lane, a lob over the top on a deep ball.
  let type = 'bullet';
  solveCatchPoint(world, q, receiverIdx, type, 0, windup);
  // His eyes take in the receiver AND the window: the catch point does not depend on the defenders, so they are
  // loaded once more with the second look direction before anything is judged.
  // Only for the receiver he is reading (or throwing to) once he has WATCHED that route break (qbBrain's sawStem):
  // that is when his eyes leave the man for the grass in front of him. See WINDOW_LOOK for why it is not general.
  if (WINDOW_LOOK && !OMNI && qs.sawStem && !ROUTE.preBreak && (qs.readTarget === receiverIdx || (qs.committed && qs.targetIdx === receiverIdx))) {
    loadDefenders(world, q, lookAng, hurry > 0 ? Math.round(hurry * 5) : 0, Math.atan2(SOL.y - q.y, SOL.x - q.x));
  }
  const z0 = releaseHeight(q);
  let z1 = THROW_TYPES[type].aimZ;
  scanDefenders(world, q, SOL.x, SOL.y, rx, ry, windup, SOL.t, SOL.anticipated);
  laneScan(world, q.x, q.y, SOL.x, SOL.y, SOL.t, z0, z1, windup);
  const bulletBlocked = LANE.blocked;
  const bulletBlocker = LANE.blockerIdx;
  let touchOver = false;
  let clearDist = 0;
  let clearHeight = 0;
  if (bulletBlocked && SOL.dist > 8) {
    // Take something off it and drop it over him - if the ball can clear his reach without hanging so long that
    // he drifts under it (or the window closes: the longer flight is charged to every defender below).
    const tBullet = SOL.t;
    clearDist = LANE.blockF * SOL.dist;
    clearHeight = LANE.jumpZ;
    // Hang time whose arc passes CLEARANCE over his jumping reach where he stands (closed form of the arc used by
    // laneScan; ball.throwBall solves the real launch against the same obstacle at the release).
    const bf = LANE.blockF;
    const chord = z0 + (THROW_TYPES.touch.aimZ - z0) * bf;
    const rise = clearHeight + TOUCH_CLEARANCE_YD - chord;
    let tTouch = flightTime(SOL.dist, 'touch', q.d, P);
    if (rise > 0) {
      const need = 1.03 * Math.sqrt((2 * rise) / (num(P && P.gravity, 10.725) * bf * (1 - bf)));
      if (need > tTouch) tTouch = need;
    }
    if (tTouch <= tBullet * TOUCH_MAX_TIME_MUL) {
      solveCatchPoint(world, q, receiverIdx, 'touch', tTouch, windup);
      laneScan(world, q.x, q.y, SOL.x, SOL.y, SOL.t, z0, THROW_TYPES.touch.aimZ, windup);
      if (!LANE.blocked) {
        type = 'touch';
        z1 = THROW_TYPES.touch.aimZ;
        touchOver = true;
        scanDefenders(world, q, SOL.x, SOL.y, rx, ry, windup, SOL.t, SOL.anticipated);
      }
    }
    if (!touchOver && SOL.dist > LOB_DIST) {
      // Deep: put air under it.
      solveCatchPoint(world, q, receiverIdx, 'lob', 0, windup);
      laneScan(world, q.x, q.y, SOL.x, SOL.y, SOL.t, z0, THROW_TYPES.lob.aimZ, windup);
      if (!LANE.blocked) {
        type = 'lob';
        z1 = THROW_TYPES.lob.aimZ;
        scanDefenders(world, q, SOL.x, SOL.y, rx, ry, windup, SOL.t, SOL.anticipated);
      }
    }
    if (type === 'bullet') {
      solveCatchPoint(world, q, receiverIdx, 'bullet', 0, windup);
      scanDefenders(world, q, SOL.x, SOL.y, rx, ry, windup, SOL.t, SOL.anticipated);
      laneScan(world, q.x, q.y, SOL.x, SOL.y, SOL.t, z0, z1, windup);
    }
  }
  let catchX = SOL.x;
  let catchY = SOL.y;
  let flight = SOL.t;
  let dist = SOL.dist;
  const anticipated = SOL.anticipated;

  // --- placement by leverage ------------------------------------------------------------------------------------
  let aimX = catchX;
  let aimY = catchY;
  let projSep = SCAN.projSep;
  // (a receiver seen running vertically whose route BREAKS before the ball gets there is not a vertical target: the
  // back-shoulder and over-the-top placements belong to a route that keeps going)
  // (phase 5: ... and neither is one who has just planted. What the passer sees is a reaction time old, so for the
  // first steps out of a dig's break the receiver still LOOKS vertical; the passer knows the route, and the catch
  // point he has just solved lies across the field. The line from the receiver to the catch point must be
  // vertical too. Before this, 82 of 161 dig commits against Cover 2 were back-shoulder throws.)
  let vertical = REC.vx > 4.5 && Math.abs(REC.vy) < 0.6 * REC.vx && !anticipated;
  if (vertical && VERTICAL_BY_ROUTE && ROUTE.known && ROUTE.onRoute) {
    const gx = catchX - rx;
    const gy = catchY - ry;
    if (gx * gx + gy * gy > 4 && Math.abs(gy) > 0.6 * gx) vertical = false;
  }
  // unit vectors: passer -> catch point (ux, uy)
  let ux = catchX - q.x;
  let uy = catchY - q.y;
  const ul = Math.sqrt(ux * ux + uy * uy);
  if (ul > 1e-6) {
    ux /= ul;
    uy /= ul;
  } else {
    ux = 1;
    uy = 0;
  }
  let catchEase = 1;
  let intScale = 1;
  let placed = false;
  let overTop = false;
  if (!touchOver && SCAN.idx >= 0 && projSep < 2.5) {
    if (vertical && dist > 14 && SCAN.relU < -0.2 && SCAN.px > catchX) {
      // Defender over the top of a vertical route: stop the ball short and outside, where only the receiver turns.
      const side = SCAN.py > catchY ? -1 : 1;
      aimX = catchX - 2.2;
      aimY = catchY + side * 0.9;
      type = 'back_shoulder';
      placed = true;
      catchEase = 0.9;
    } else if (vertical && dist > 16 && REC.vx > 6.5 && SCAN.relU > 0.2 && SCAN.second > OVER_TOP_HELP_YD && SCAN.sepIdx === SCAN.idx) {
      // A vertical route with the only defender in the picture TRAILING (on the passer's side of the catch point,
      // his back to the ball) and nobody over the top: lead the receiver down the field. The yard he has on his man
      // is worth more than a yard beside him - the defender has to play the ball through the receiver.
      overTop = true;
      if (type === 'bullet') type = 'lead';
      catchEase = 0.92;
      intScale = 0.45;
      placed = true;
    } else if (SCAN.relU > 0.4 && projSep < 1.5 && rsp < 6 && type === 'bullet' && dist <= PLACEMENT_MAX_DIST) {
      // Defender sitting underneath the catch point: over his hands.
      type = 'high';
      z1 = THROW_TYPES.high.aimZ;
      catchEase = 0.88;
      intScale = 0.7;
    } else if (rsp < 2.5 && SCAN.relU < 0 && type === 'bullet' && dist <= PLACEMENT_MAX_DIST) {
      // Receiver settled with a defender driving from behind: low and away, where only he can get it.
      type = 'low';
      z1 = THROW_TYPES.low.aimZ;
      catchEase = 0.88;
      intScale = 0.6;
    }
    if (!placed && type !== 'lob') {
      // Away from the closest defender's leverage.
      let wx = catchX - SCAN.px;
      let wy = catchY - SCAN.py;
      const wl = Math.sqrt(wx * wx + wy * wy);
      if (wl > 0.2) {
        wx /= wl;
        wy /= wl;
        const shift = 0.8 * (1 - projSep / 2.5);
        let sx = wx * shift;
        let sy = wy * shift;
        // (phase 5: never further down his path than he can run. A receiver at speed cannot make up a ball put
        // AHEAD of the spot he is already sprinting to - he can only slow for one put behind it - so the part of
        // the shift that points along his travel into the catch point is dropped. Measured on digs thrown against
        // Tampa 2: the aim was 1.3 yd in front of where the receiver really was at arrival, 73 of 160 throws
        // missed him by 2+ yd and 11 of those 73 were caught.)
        // (not against a defender in tight coverage on him now: leading a receiver away from the man on his hip is
        // the placement, and it is what gives a corner's ball skills something to play - integrity rule 11 "bsk")
        if (PLACE_WITHIN_REACH && rsp > PLACE_MOVING_SPEED && SCAN.sep >= TIGHT_COVERAGE_YD) {
          const gx = catchX - rx;
          const gy = catchY - ry;
          const gl = Math.sqrt(gx * gx + gy * gy);
          if (gl > 1) {
            const f = (sx * gx + sy * gy) / gl;
            if (f > 0) {
              sx -= (f * gx) / gl;
              sy -= (f * gy) / gl;
            }
          }
        }
        aimX = catchX + sx;
        aimY = catchY + sy;
        placed = true;
      }
    }
  }
  if (type === 'bullet' && !placed) {
    // Crossing the passer's face with room in front: lead him so he catches it in stride.
    const lat = Math.abs(-REC.vx * uy + REC.vy * ux);
    if (lat > 4.5 && projSep >= 1.5) {
      type = 'lead';
      const k = rsp > 1e-6 ? 0.7 / rsp : 0;
      aimX = catchX + REC.vx * k;
      aimY = catchY + REC.vy * k;
      placed = true;
    }
  }
  if (aimY < FIELD_MARGIN * 0.5) aimY = FIELD_MARGIN * 0.5;
  else if (aimY > FIELD.WIDTH - FIELD_MARGIN * 0.5) aimY = FIELD.WIDTH - FIELD_MARGIN * 0.5;
  if (placed) {
    // The window is measured where the ball is actually going.
    scanDefenders(world, q, aimX, aimY, rx, ry, windup, flight, anticipated);
    if (type === 'back_shoulder' || SCAN.projSep > projSep) projSep = SCAN.projSep;
    const ddx = aimX - q.x;
    const ddy = aimY - q.y;
    dist = Math.sqrt(ddx * ddx + ddy * ddy);
    if (type === 'back_shoulder') {
      flight = flightTime(dist, type, q.d, P);
      laneScan(world, q.x, q.y, aimX, aimY, flight, z0, THROW_TYPES.back_shoulder.aimZ, windup);
      z1 = THROW_TYPES.back_shoulder.aimZ;
    }
  }
  // A lane he has not judged clean yet must be clean with room to spare (a defender a step outside it is still
  // in it for a quarterback who has not seen it open); once judged open it stays open down to the reach itself.
  const laneWasOpen = !OMNI && qs.open && qs.open[receiverIdx] === 1;
  const laneMargin = LANE.margin;
  let laneBlocked = LANE.blocked || (!laneWasOpen && !OMNI && laneMargin < LANE_CLEAR_MARGIN_YD);
  // The underneath defender a poor reader does not see: a lane that is only just closed (the defender's reach barely
  // covers the ball's path) is judged open when his misjudgement of that defender's reach (MISREAD_LANE_YD x how
  // poorly he reads, same hash scheme as the window) exceeds the overlap. He never invents a defender who is not there.
  // The misjudgement is SIGNED (final pass): one look he under-rates the defender's reach and throws into a lane
  // that is closed, another look he over-rates it and will not throw into a lane that is open by less than the
  // same amount (laneFeared: the defender is really there, a step outside the ball's path). It used to go only one
  // way, which made a poor reader throw sooner and take fewer sacks than a good one.
  let laneMissed = false;
  let laneFeared = false;
  if (!OMNI && LANE.worstIdx >= 0 && laneMargin > -MISREAD_LANE_YD && laneMargin < MISREAD_LANE_YD) {
    const rq = misreadOf(q);
    const miss = MISREAD_LANE_YD * rq * hashNormal(hash2((num(world.seed, 0) ^ 0x5bd1e995) >>> 0, receiverIdx, lookKey(qs, receiverIdx)));
    if (laneBlocked && miss > -laneMargin + 0.05) {
      laneBlocked = false;
      laneMissed = true;
    } else if (!laneBlocked && -miss > laneMargin + 0.05) {
      laneBlocked = true;
      laneFeared = true;
    }
  }
  const finalBlocker = !laneBlocked ? -1 : LANE.blocked ? LANE.blockerIdx : LANE.worstIdx;

  // He misjudges the window: a hurried look does, and so does a quarterback who reads the field poorly (awareness
  // and play recognition, d.optionReadSkill) - the worse he is, the further the window he believes in is from the
  // one that is there. Deterministic hash of seed, tick bucket and receiver: no rng draw, and the same misjudgement
  // for as long as the look lasts.
  let noise = 0;
  const misread = OMNI ? 0 : misreadOf(q);
  if ((hurry > 0 || misread > 0) && !OMNI) {
    const bucket = Math.floor(world.tick / 9);
    // (the hurried part is redrawn as the look goes on; the misreading belongs to the look itself - it starts when
    // his eyes get to this receiver and stays with him through the throwing motion: he believes what he saw)
    noise = hurry * 1.1 * hashNormal(hash2(num(world.seed, 0) >>> 0, receiverIdx, bucket))
      + MISREAD_WINDOW_YD * misread * hashNormal(hash2((num(world.seed, 0) ^ 0x2545f491) >>> 0, receiverIdx, lookKey(qs, receiverIdx)));
    projSep += noise;
    if (projSep < 0) projSep = 0;
  }

  // --- risk -------------------------------------------------------------------------------------------------------
  // Lane: inside a defender's reach = likely his ball or a tip; just outside = fingertips.
  let deflectRisk = 0;
  let intLane = 0;
  if (laneMissed) {
    // he does not see the man in the lane: no lane risk in HIS estimate (the ball still has to get past him)
  } else if (laneBlocked) {
    const deep = clamp01(-laneMargin / 1.5);
    deflectRisk = 0.55 + 0.25 * deep;
    intLane = 0.22 + 0.28 * deep;
    // A pass rusher at the line with a hand up knocks the ball down; he very rarely catches it. In the passer's
    // estimate the lane a rusher is in costs completions (deflectRisk) but little interception risk, so it no
    // longer makes him pull a thrown ball back down (measured: 89 such pull-downs per 900 throws against 4
    // balls a lineman would really have touched).
    if (finalBlocker >= 0 && DX[finalBlocker] < num(world.losX, 35) + RUSHER_DEPTH_YD) intLane *= RUSHER_INT_SHARE;
  } else if (laneMargin < 1.2) {
    const near = 1 - laneMargin / 1.2;
    deflectRisk = 0.3 * near;
    intLane = 0.08 * near;
  }
  // Catch point: a defender who arrives underneath the ball intercepts; one arriving from behind breaks it up.
  let intCatch = 0;
  if (SCAN.idx >= 0) {
    // The longer the look-ahead (rest of the windup + flight), the less a projected margin is worth: a defender
    // "2 yd away at arrival" on a 1.5 s projection is in the play, on a 0.6 s projection he is not.
    const horizon = WINDUP_READ_FRAC * windup + flight + waited;
    const there = clamp01(1 - projSep / (2.5 + HORIZON_RISK_YD_PER_SEC * (horizon > 0.7 ? horizon - 0.7 : 0)));
    // (phase 5: continuous in his leverage. It used to step 0.07 | 0.16 | 0.34 at relU -0.5 and +0.5, so a defender
    // drifting a foot across the line between "beside" and "underneath" tripled the risk between two looks and
    // made him pull down a throw he had started three ticks earlier - 72 of 124 dig commits against Cover 3.)
    const ru = SCAN.relU;
    const pos = !SMOOTH_LEVERAGE_RISK ? (ru > 0.5 ? 0.34 : ru > -0.5 ? 0.16 : 0.07)
      : ru >= 1 ? 0.34 : ru >= 0 ? 0.16 + 0.18 * ru : ru > -1 ? 0.16 + 0.09 * ru : 0.07;
    // (squared: a defender projected a step and a half off the ball at arrival is a breakup threat at most -
    // the pick needs him AT the catch point)
    intCatch = there * there * pos * intScale;
    if (SCAN.second < 2) intCatch += 0.06 * (1 - SCAN.second / 2); // a second defender in the picture
  }
  // Accuracy: the sigma ball.js will use (distance x pressure) times platform and trajectory difficulty.
  // what he feels of the rush (qbBrain.feelPressure, perception only) - not linePlay's ground-truth number
  const pressure = qs.felt ? num(qs.felt.level, 0) : 0;
  const ownSpeed = Math.sqrt(q.vx * q.vx + q.vy * q.vy);
  // the same platform factor ball.throwBall applies: feet not set / on the run
  let platform = 1 + 0.07 * ownSpeed;
  if (platform > 1.7) platform = 1.7;
  if (qs.scramble) platform += 0.15;
  const typeMul = type === 'touch' ? 1.1 : type === 'back_shoulder' ? 1.1 : type === 'high' || type === 'low' ? 1.05 : 1;
  let sigma = q.d.accuracySigmaAt(dist) * (1 + num(q.d.pressurePenalty, 0) * pressure) * platform * typeMul;
  // He is not perfectly aware of how wild he is: the spread he BELIEVES in is never more than SIGMA_BELIEF_CAP x a
  // rating-50 passer's at this distance (the ball still flies with his real spread, ball.js). Without this a very
  // inaccurate quarterback judged every throw too dangerous and held the ball instead of throwing and missing.
  if (!OMNI) {
    const cap = SIGMA_BELIEF_CAP * accuracySigmaAt(REF_PASSER, dist) * (1 + num(q.d.pressurePenalty, 0) * pressure) * platform * typeMul;
    if (sigma > cap) sigma = cap;
  }
  // A miss toward a nearby defender is a turnover chance.
  const intMiss = SCAN.idx >= 0 ? 0.05 * clamp01(sigma / (projSep + 1.5)) : 0;
  let intRisk = 1 - (1 - intLane) * (1 - intCatch) * (1 - intMiss);
  intRisk = intRisk < 0 ? 0 : intRisk > 0.9 ? 0.9 : intRisk;

  // --- completion -------------------------------------------------------------------------------------------------
  const rd = recv.d;
  const adjust = flight * 2.2 < 1.8 ? flight * 2.2 : 1.8; // he adjusts to the ball while it is in the air
  const rc = num(rd && rd.catchRadius, 1) + adjust;
  const pAcc = 1 - Math.exp(-(rc * rc) / (2 * sigma * sigma + 1e-9));
  const contest = clamp01(1 - projSep / 2);
  const hands = rd ? num(rd.hands, 0.7) + (num(rd.contestedCatch, 0.6) - num(rd.hands, 0.7)) * contest : 0.7;
  const pCatch = (0.55 + 0.45 * hands) * catchEase;
  const sepS = clamp01((overTop ? projSep + OVER_TOP_STEP_YD : projSep) / OPEN_WINDOW_YD);
  const pOpen = 0.22 + 0.78 * sepS * sepS * (3 - 2 * sepS);
  let comp = pAcc * pOpen * pCatch * (1 - deflectRisk) * (1 - 0.5 * intRisk);
  comp = comp < 0.02 ? 0.02 : comp > 0.97 ? 0.97 : comp;

  // --- value: yards, sticks, situation --------------------------------------------------------------------------
  const losX = num(world.losX, 35);
  const goal = FIELD.GOAL_FAR;
  const cxCap = catchX > goal ? goal : catchX;
  const air = cxCap - losX;
  // YAC potential: room at the catch (the window), carried momentum upfield, and grass before the goal line.
  let yac = 0.9 * projSep + (REC.vx > 0 ? 0.25 * REC.vx : 0) + (type === 'lead' ? 1 : 0);
  if (type === 'back_shoulder' || type === 'low') yac *= 0.4;
  if (yac > 12) yac = 12;
  if (cxCap + yac > goal) yac = goal - cxCap;
  if (yac < 0) yac = 0;
  const expYards = air + yac;
  const sit = situationOf(world);
  const down = sit ? num(sit.down, 1) : 1;
  const firstX = num(world.firstDownX, losX + 10);
  const toSticks = firstX - cxCap;
  let sticks = 1;
  const short = toSticks - 0.5 * yac; // yards short even after the YAC he can expect
  if (down >= 3) {
    if (short <= 0) sticks = toSticks <= 0 ? 1.25 : 1.1;
    else if (!STICKS_TAIL) sticks = Math.max(down >= 4 ? 0.15 : 0.3, 1 - (down >= 4 ? 0.2 : 0.14) * short);
    else {
      // (phase 5: no hard floor. Past the point where the linear fall used to stop - 5 yd short on 3rd down,
      // 4.25 on 4th - the multiplier keeps falling as floor x knee / short, so of two throws short of the marker
      // the one nearer to it is still worth more: a 5-yd crosser and a 1-yd check-release used to score alike.)
      const floor = down >= 4 ? 0.15 : 0.3;
      const slope = down >= 4 ? 0.2 : 0.14;
      const knee = (1 - floor) / slope;
      sticks = short <= knee ? 1 - slope * short : (floor * knee) / short;
    }
  } else if (toSticks <= 0) {
    sticks = 1.08;
  }
  if (catchX >= goal) sticks *= 1.3; // a touchdown throw
  else if (losX >= goal - 20 && down >= 3 && air < goal - losX && short > 0) sticks *= 0.9;
  windowThresholds(world, TH);
  let value = 0.45 + 0.55 * clamp01(expYards / 18);
  if (expYards < 0) value = 0.3;
  value *= 1 + 0.25 * (TH.aggr - 0.5) * clamp01(air / 25); // aggression values the ball going downfield
  const intCost = 2.4 - 1.4 * TH.riskTol;
  const score = comp * value * sticks - intRisk * intCost;

  // --- the window -------------------------------------------------------------------------------------------------
  const prevOpen = !OMNI && qs.open && qs.open[receiverIdx] === 1;
  const hy = prevOpen ? 0.8 : 1;
  const reach = 0.82 * q.d.throwVelMax * q.d.throwVelMax / num(P && P.gravity, 10.725); // ~ ball.maxRange, closed form
  // a receiver who has stepped out of bounds may not touch the ball first, and a catch point off the field is no
  // catch: both are things he can see
  const available = ROUTE.released && !recv.oob
    && SOL.x > 0.5 && SOL.x < FIELD.LENGTH - 0.5 && SOL.y > 0.5 && SOL.y < FIELD.WIDTH - 0.5;
  const inRange = dist <= reach;
  const sepNow = SCAN.sep;
  let geomOpen = available && inRange && !laneBlocked;
  if (!available) pushReason(o, 'not_released');
  if (!inRange) pushReason(o, 'out_of_range');
  if (laneBlocked) pushReason(o, 'lane_blocked');
  if (touchOver) pushReason(o, 'touch_over_lane');
  if (type === 'back_shoulder') pushReason(o, 'back_shoulder');
  if (projSep < TH.needSep * hy * (overTop ? 0.5 : 1)) {
    geomOpen = false;
    pushReason(o, SCAN.closing > 3 ? 'closing_defender' : 'tight_coverage');
  }
  if (!anticipated && type !== 'back_shoulder' && !overTop && sepNow < TH.needNow * hy && projSep < 2 * TH.needSep) {
    geomOpen = false;
    pushReason(o, 'covered_now');
  }
  if (intRisk > TH.maxInt / hy) {
    geomOpen = false;
    pushReason(o, 'int_risk');
  }
  // (a ball down the field is worth more when it is caught: he takes a deep shot at a lower completion chance
  // than he would accept on a short throw - down to DEEP_SHOT_COMP_MUL x at DEEP_SHOT_FULL_YD in the air)
  const deepShot = clamp01((air - DEEP_SHOT_FROM_YD) / (DEEP_SHOT_FULL_YD - DEEP_SHOT_FROM_YD));
  if (comp < TH.needComp * (1 - (1 - DEEP_SHOT_COMP_MUL) * deepShot) - (prevOpen ? 0.05 : 0)) {
    geomOpen = false;
    pushReason(o, 'low_completion');
  }
  // Anticipation: the ball must be on its way before the break. Only as early as his rating and the plan allow.
  const preBreak = ROUTE.preBreak && ROUTE.onRoute;
  const anticipationAllowed = preBreak && lead >= MIN_ANTICIPATION_SEC && ROUTE.breakIn <= lead;
  let open = geomOpen;
  if (preBreak && !anticipationAllowed) {
    // On his stem with the break still ahead: the route is thrown on its break (anticipated) or after it, never
    // to the stem - whether the ball would arrive after the break (too early for this quarterback to trust) or
    // before it (the receiver is not looking for it yet).
    open = false;
    pushReason(o, 'pre_break');
  }
  if (down >= 3 && short > 0) pushReason(o, 'short_of_sticks');
  if (!OMNI && qs.mem && SCAN.idx >= 0 && DSEEN[SCAN.idx] === 0) pushReason(o, 'out_of_cone');

  // Telemetry openness 0..1 (what the frames' m.win plots).
  let windowScore = clamp01(projSep / OPEN_WINDOW_YD);
  const nowScore = 0.5 * clamp01(sepNow / (2 * OPEN_WINDOW_YD));
  if (nowScore > windowScore) windowScore = nowScore;
  if (laneBlocked) windowScore *= 0.5;
  else if (touchOver) windowScore *= 0.85;

  const lev = SCAN.idx < 0 || projSep > 6 ? 'none'
    : SCAN.relU > 0.5 ? 'under' : SCAN.relU < -0.5 ? 'over'
      : (SCAN.py - catchY) * (catchY - num(world.ballY, 26.67)) < 0 ? 'inside' : 'outside';

  o.receiverIdx = receiverIdx;
  o.throwType = type;
  o.clearDist = touchOver ? clearDist : 0;
  o.clearHeight = touchOver ? clearHeight : 0;
  o.aimX = aimX;
  o.aimY = aimY;
  o.aimZ = z1;
  o.catchX = catchX;
  o.catchY = catchY;
  o.dist = dist;
  o.flightTime = flight;
  o.windup = windup;
  o.sep = sepNow === Infinity ? 99 : sepNow;
  o.separation = o.sep;
  o.nearestDefenderIdx = SCAN.sepIdx;
  o.projSep = projSep === Infinity ? 99 : projSep;
  o.arrivalMargin = o.projSep;
  o.arrivalDefenderIdx = SCAN.idx;
  o.leverage = lev;
  o.closingSpeed = SCAN.closing;
  o.laneBlocked = laneBlocked;
  o.bulletLaneBlocked = bulletBlocked;
  const blocker = laneBlocked ? finalBlocker : bulletBlocked ? bulletBlocker : -1;
  o.laneDefenderIdx = blocker;
  o.laneBlockerId = blocker >= 0 ? world.players[blocker].id : null;
  o.laneBlockerSpeed = blocker >= 0 && blocker < ND ? Math.sqrt(DVX[blocker] * DVX[blocker] + DVY[blocker] * DVY[blocker]) : 0;
  o.laneClearance = LANE.clearance;
  o.laneMargin = laneMargin === Infinity ? 99 : laneMargin;
  o.intRisk = intRisk;
  o.interceptionProb = intRisk;
  o.deflectRisk = deflectRisk;
  o.sigma = sigma;
  o.pressure = pressure;
  o.platform = platform;
  o.compProb = comp;
  o.completionProb = comp;
  o.airYards = air;
  o.yac = yac;
  o.expYards = expYards;
  o.toSticks = toSticks;
  o.sticks = sticks;
  o.score = score;
  o.windowScore = windowScore;
  o.windowOpen = open;
  o.geomOpen = geomOpen;
  o.preBreak = preBreak;
  o.breakIn = ROUTE.breakIn;
  o.anticipation = anticipated;
  o.anticipationAllowed = anticipationAllowed;
  o.anticipationLead = lead;
  o.onRoute = ROUTE.onRoute;
  o.released = available;
  o.noise = noise;
  o.needSep = TH.needSep;
  o.needComp = TH.needComp;
  o.maxInt = TH.maxInt;
  o.wait = waited;
  o.laneMissed = laneMissed;
  o.laneFeared = laneFeared;
  WAIT = prevWait;
  OMNI = prevOmni;
  return o;
}

/**
 * Evaluate every eligible receiver into outArray[k] (k indexes world.eligible; objects are created once and
 * reused). Side-effect free: writes nothing to the world. opts = { omniscient?, hurry? } as evaluateTarget;
 * `omniscient: true` is for the post-play report only (true defender positions, no cone, no memory).
 */
export function evaluateAllTargets(world, outArray, opts) {
  const arr = outArray || [];
  const el = world.eligible || [];
  for (let k = 0; k < el.length; k++) {
    if (!arr[k]) arr[k] = { reasons: [] };
    evaluateTarget(world, el[k], arr[k], opts);
  }
  arr.length = el.length;
  return arr;
}

/** The brain's periodic refresh: publish lane / window metrics and remember which windows were open (hysteresis). */
export function evaluateAll(world) {
  const m = world.metrics;
  const qs = world.qb;
  if (!qs.open) {
    qs.open = new Array(world.players.length);
    for (let i = 0; i < qs.open.length; i++) qs.open[i] = 0;
  }
  const el = world.eligible || [];
  for (let k = 0; k < el.length; k++) {
    const idx = el[k];
    evaluateTarget(world, idx, EVAL);
    if (m) {
      m.laneBlocked[idx] = EVAL.laneBlocked ? 1 : 0;
      m.windowScore[idx] = EVAL.windowScore;
    }
    qs.open[idx] = EVAL.geomOpen ? 1 : 0;
  }
  if (m) m.tick = world.tick;
}
