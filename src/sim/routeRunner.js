// Route execution: every offensive player who is not the QB, a pass blocker or the ball carrier.
// Pre-snap motion, get-off, press releases, stems, breaks (sharp / round / speed), pauses, option routes, settling in
// open grass, the scramble drill, playing the ball in the air and blocking after a teammate's catch.
// =====================================================================================================================
// Engine contract:
//   init(world)     once after createWorld: builds each route runner's field-frame waypoint list and cut plan in
//                   player.brain.rr (and brain.mo for a motion man).
//   update(world)   engine step 3 (first offense brain), every tick, every phase. Writes ONLY player.intent,
//                   player.state, player.brain and events for the players it owns. Movement itself is kinematics'.
//
// Who it owns: offense players with role 'route'; role 'check_release' AFTER their release (before it linePlay owns
// them: see isReleased); the motion man pre-snap; every route runner after a teammate's catch (downfield blocks).
// Never the QB, never the ball carrier, never a player with role 'block' (he has no brain.rr at all: integrity
// rule 7), never anybody in phase 'return'.
//
// The route state machine (brain.rr.phase):
//   stance  -> waits for the snap plus his get-off (GETOFF_FRAC x d.reactionTime) plus route.releaseDelay
//   protect -> check_release only: linePlay owns him. He leaves when (a) the check time route.releaseDelay (at least
//              CHECK_RELEASE_MIN_SEC) is over, (b) he is not locked up, (c) linePlay has not flagged a duty
//              (brain.lp.duty) and (d) his own scan (protectionThreat: perception only) shows no free rusher
//   release -> first yards; a defender in his face within PRESS_RANGE jams him (pressContest): a physical contest of
//              d.releaseVsPress against the defender's d.pressSkill that caps his speed and pushes his stem wide for
//              as long as the two bodies stay in contact
//   stem    -> runs the leg at leg speed (point.speed x d.maxSpeed), braking for the next break with arriveSpeed
//   plant   -> sharp cut: he arrived at cutSpeed = min(legTop x d.cutSpeedRetention(angle, depthClass),
//              kinematics.maxCornerSpeed). For plantTimeForCut(d.plantTime, angle) x technique (1.7 .. 0.3 from the
//              srr / mrr / drr cut skill of that depth) he gathers on the old line, bleeding down to plantKeep x
//              cutSpeed; then he redirects at no more than cutSpeed until kinematics has swung his momentum round
//   arc     -> round / speed cut: he starts the turn `lead` yards early and follows a carrot along the new leg, so the
//              path is an arc that drifts inside the drawn corner at a higher speed (speed > round > sharp)
//   drive   -> accelerating out of the break on the new leg
//   hold    -> point.pause (hitch settle)
//   after   -> route.afterEnd: continue (run on along the last leg) | settle (drift to open grass away from PERCEIVED
//              defenders) | stop | block
// plus the overlays 'track' (ball in the air and he is the receiver it is coming down to), 'scramble' (scramble
// drill) and 'block' (after a teammate's catch / a scrambling QB past the line).
//
// Events: 'route_break' at every waypoint that changes direction, data { leg, angle (rad), angleDeg, speedIn (the
//         speed carried into the break zone), speedOut (the speed he has left when he redirects), cut, depth,
//         depthClass, retention, plant, startTick }. A sharp cut logs it when the plant is over and he pushes off
//         (startTick is when he reached the break point); an arc logs it when the turn starts. The same record plus
//         the minimum speed, the exit tick and the exit speed is kept in brain.rr.breaks for telemetry. An option-route decision is logged as a 'recognition' event with
//         data.kind = 'option_route' (the contract has no dedicated type; see notes/routes.md).
//
// Randomness: exactly one world.rng draw per option route per play (the seeded wrong-read check, probability from
// d.optionReadSkill and how ambiguous the picture is; prob / roll are logged). Nothing else draws.
//
// No omniscience: receivers know their own routes. They see defenders only through perception.observe() (option
// reads, settling, scramble drill, the check-release scan, picking a man to block) and the ball only through
// perception.ballObservation() + ball.predictLanding(). The one exception is the press contest, which is contact:
// like the other contact resolvers it uses the true position and d.pressSkill of the defender he is touching.
//
// Planning helpers (pure; OFFENSE-PRIVATE - the quarterback knows his own play, defenders must never call them):
//   projectRoutePosition, expectedPosition, routeProgress, timeToBreak, nextBreakInfo, expectedRouteDuration,
//   expectedOption (what the QB expects an option runner to do from the QB's OWN read), readOption.

import { DT, FIELD, OFFENSE_COUNT, secondsToTicks } from '../core/constants.js';
import { routeDepthClass, plantTimeForCut } from '../core/attributes.js';
import { rngNext } from '../core/rng.js';
import {
  setIntent, arriveIntent, stopIntent, arriveSpeed, maxCornerSpeed, lateralGripAt, accelAtSpeed, turnRateAt,
  brakingDistance, ARRIVE_DECEL_FRAC,
  driveAccel,
} from './kinematics.js';
import { observe, ballObservation, releasePerceived, reactionTicks } from './perception.js';
import { emit } from './events.js';
import { predictLanding } from './ball.js';
import { MOTION_SPEED, PRESNAP_SET_TICKS } from './world.js';

// ---------------------------------------------------------------------------------------------------------------------
// Tunables (all exported so tests and docs can quote them)
// ---------------------------------------------------------------------------------------------------------------------

/** A plain waypoint counts as reached inside this radius (yd). */
export const WAYPOINT_RADIUS = 0.6;
/** A sharp cut / a stop is made this close to the drawn point (yd). */
export const SHARP_CUT_RADIUS = 0.3;
/** Receivers within this distance (yd) of where the ball is coming down may go and get it. */
export const TRACK_BALL_RANGE = 14;
/** Direction changes below this angle (rad) are not breaks: no slowdown, no event. */
export const BREAK_MIN_ANGLE = 0.2;
/** Share of the gap between the sharp-cut speed and full leg speed that a 'round' cut keeps. */
export const ROUND_CUT_CARRY = 0.5;
/** ... and a 'speed' cut (barely slows). */
export const SPEED_CUT_CARRY = 0.85;
/** A 'round' cut starts its turn at most this far (yd) before the drawn corner (so it only drifts a little inside it) ... */
export const ROUND_MAX_LEAD = 2.5;
/** ... a 'speed' cut at most this far: a wider, faster arc. */
export const SPEED_MAX_LEAD = 4;
/** Plant time multiplier from route-running technique at that depth: PLANT_TECH_MAX (skill 0) .. PLANT_TECH_MIN (skill 1). */
export const PLANT_TECH_MAX = 1.7;
export const PLANT_TECH_MIN = 0.3;
/** Share of the cut speed kept through the plant at cut skill 0 (skill 1 keeps all of it). */
export const PLANT_KEEP_MIN = 0.5;
/** Out of the plant he holds the cut speed until the cosine between his velocity and the new leg reaches this. */
export const REDIRECT_COS = 0.5;
/** Get-off after the snap as a fraction of d.reactionTime (the offense knows the count). */
export const GETOFF_FRAC = 0.4;
/** A defender this close (yd) in front of a releasing receiver jams him. */
export const PRESS_RANGE = 1.5;
/** The jam lasts only while the two stay within this distance (yd). */
export const JAM_CONTACT_RANGE = 1.6;
/** A press can only start this long after the release (ticks) ... */
export const PRESS_WINDOW_TICKS = 72;
/** ... and only while he is still within this distance (yd) of his snap spot: a jam happens at the line. */
export const PRESS_ZONE = 3.5;
/** A defender moving upfield into the backfield faster than this (yd/s) is rushing, not jamming. */
export const PRESS_RUSH_SPEED = 2.5;
/** Jam duration (s) = clamp(PRESS_BASE_SEC + PRESS_SWING_SEC x (pressSkill - releaseVsPress), 0, PRESS_MAX_SEC). */
export const PRESS_BASE_SEC = 0.3;
export const PRESS_SWING_SEC = 0.9;
export const PRESS_MAX_SEC = 0.9;
/** Speed cap while jammed = maxSpeed x (JAM_SPEED_MIN + JAM_SPEED_SWING x win), win = clamp01(0.5 + rel - press). */
export const JAM_SPEED_MIN = 0.03;
export const JAM_SPEED_SWING = 0.2;
/** Extra width (yd) he is forced round the defender while jammed = PRESS_WIDEN_MIN + PRESS_WIDEN_SWING x (1 - win). */
export const PRESS_WIDEN_MIN = 0.1;
export const PRESS_WIDEN_SWING = 1.0;
/** Stem lean (yd) of an 'outside' / 'inside' stem on a vertical first leg of at least STEM_MIN_LEN yd. */
export const STEM_LEAN = 0.5;
export const STEM_MIN_LEN = 6;
/** A check_release player protects at least this long even if his route carries no releaseDelay (s). */
export const CHECK_RELEASE_MIN_SEC = 0.6;
/** Check-release scan: a free defender no deeper than this past the line (yd) ... */
export const CHECK_THREAT_DEPTH = 1.5;
/** ... within this distance of the back (yd) ... */
export const CHECK_THREAT_RANGE = 10;
/** ... within this distance of the quarterback (yd) ... */
export const CHECK_THREAT_QB_RANGE = 10;
/** ... and closing on the quarterback at least this fast (yd/s), or already within 3 yd of him, is a threat. */
export const CHECK_THREAT_CLOSING = 1.5;
/** A defender still off the line (up to CHECK_BLITZ_DEPTH yd deep) is a threat when he closes on the QB this fast (yd/s). */
export const CHECK_BLITZ_DEPTH = 6;
export const CHECK_BLITZ_CLOSING = 3;
/** Option routes: defenders farther than this (yd) from the receiver are not part of the read. */
export const OPTION_READ_RANGE = 10;
/** Leverage smaller than this (yd) is head-up: an ambiguous picture. */
export const OPTION_LEVER_DEAD = 0.5;
/** Wrong-read probability = OPTION_ERR_MAX x (1 - d.optionReadSkill)^1.5 (x OPTION_AMBIGUITY_MUL when ambiguous). */
export const OPTION_ERR_MAX = 0.3;
export const OPTION_AMBIGUITY_MUL = 1.6;
/** The picture an option runner acts on is this fraction of d.recognitionTime older than his reaction time. */
export const OPTION_DELAY_FRAC = 0.5;
/** Settling: perceived defenders inside this radius (yd) push him toward open grass ... */
export const SETTLE_RADIUS = 6;
/** ... at most this far (yd) from where the route ended. */
export const SETTLE_MAX_DRIFT = 3.5;
/** ... and never more than this (yd) back toward the line of scrimmage from the depth the route ended at. */
export const SETTLE_BACK_MAX = 0.5;
/** Scramble drill: receivers deeper than this (yd past the line) come back to the quarterback ... */
export const SCRAMBLE_DEEP = 14;
/** ... those shallower than this run with him; the ones in between slide with him at their depth. */
export const SCRAMBLE_SHALLOW = 6;
/** A blocker after the catch looks for a defender within this distance (yd) of the runner. */
export const BLOCK_RANGE = 22;

const PI = Math.PI;
const SIM_H = 1 / 30; // step of the planning simulation (s)
const SIM_MAX_STEPS = 900;
const SIM_TURN_SHARE = 0.5; // share of the turn time during which the planner allows no acceleration

// module scratch (never carries state between calls)
const OBS = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };
const BOBS = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, released: false, state: '', holder: -1, lookX: 0, lookY: 0, age: 0, ticks: 0 };
const LAND = { x: 0, y: 0, t: 0 };
const READ = { defIdx: -1, lever: 0, cushion: 0, dist: 0, man: false, latVel: 0, ambiguous: false, alt: 0 };
const SIMOUT = { x: 0, y: 0, t: 0, leg: 0, done: false, v: 0, tBreak: -1, breakLeg: -1, tEnd: -1 };
const GRASS = { x: 0, y: 0, push: 0 };

function fnum(v, fallback) {
  return typeof v === 'number' && v === v && v !== Infinity && v !== -Infinity ? v : fallback;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function r2(v) {
  return Math.round(v * 100) / 100;
}

// ---------------------------------------------------------------------------------------------------------------------
// Waypoints and the cut plan
// ---------------------------------------------------------------------------------------------------------------------

// Field-frame waypoints of a point list relative to (homeX, homeY). Each waypoint knows its incoming leg (dirX, dirY,
// len), its outgoing direction (outX, outY) and the turn between them.
/** Route waypoints stay this far inside the sidelines / short of the end line (yd). */
export const ROUTE_SIDELINE_ROOM = 1.5;
export const ROUTE_END_LINE_ROOM = 2;

function buildWaypoints(pts, homeX, homeY, losX) {
  const wps = [];
  let px = homeX;
  let py = homeY;
  let ux = 1;
  let uy = 0;
  // Red zone: a route drawn deeper than the field is compressed to fit (every depth past his alignment scales by the
  // same factor, so the shape and the order of the breaks survive) - nobody runs a 15 yd dig from the 5.
  let deep = 0;
  for (let i = 0; i < pts.length; i++) {
    const dx = fnum(pts[i].dx, 0);
    if (dx > deep) deep = dx;
  }
  const roomX = FIELD.LENGTH - ROUTE_END_LINE_ROOM - homeX;
  const squeeze = deep > roomX && deep > 1e-6 ? Math.max(0, roomX) / deep : 1;
  for (let i = 0; i < pts.length; i++) {
    const rdx = fnum(pts[i].dx, 0);
    const x = Math.max(ROUTE_SIDELINE_ROOM, homeX + (rdx > 0 ? rdx * squeeze : rdx));
    // the sideline is a wall: a break drawn through it is bent up the boundary
    const y = clamp(homeY + fnum(pts[i].dy, 0), ROUTE_SIDELINE_ROOM, FIELD.WIDTH - ROUTE_SIDELINE_ROOM);
    const lx = x - px;
    const ly = y - py;
    const len = Math.sqrt(lx * lx + ly * ly);
    if (len > 1e-6) {
      ux = lx / len;
      uy = ly / len;
    }
    const cut = pts[i].cut === 'round' || pts[i].cut === 'speed' ? pts[i].cut : 'sharp';
    wps.push({
      x, y, cut,
      speed: clamp(fnum(pts[i].speed, 1), 0.1, 1), // fraction of top speed on the leg ARRIVING here
      pause: Math.max(0, fnum(pts[i].pause, 0)), // hold at this point (s)
      turn: 0, // direction change at this point (rad); 0 on the last point
      depthClass: routeDepthClass(x - losX),
      dirX: ux, dirY: uy, len, // incoming leg
      outX: ux, outY: uy, // outgoing direction (= incoming on the last point)
      vCut: 0, lead: 0, plantSec: 0, // filled by planCuts
    });
    px = x;
    py = y;
  }
  for (let i = 0; i + 1 < wps.length; i++) {
    const w = wps[i];
    const nx = wps[i + 1];
    if (nx.len <= 1e-6) continue;
    w.outX = nx.dirX;
    w.outY = nx.dirY;
    const c = clamp(w.dirX * nx.dirX + w.dirY * nx.dirY, -1, 1);
    w.turn = Math.acos(c);
  }
  return wps;
}

// Technique factor on the plant time: the route-running skill for this depth (srr / mrr / drr blended with cod and
// agi in d.cutSkillShort / Medium / Deep) stretches or shrinks the plant: PLANT_TECH_MAX at skill 0, 1.0 at 0.5,
// PLANT_TECH_MIN at 1.
function plantTechnique(p, depthClass) {
  const d = p.d;
  const q = clamp(fnum(depthClass === 'short' ? d.cutSkillShort : depthClass === 'medium' ? d.cutSkillMedium : d.cutSkillDeep, 0.5), 0, 1);
  return PLANT_TECH_MAX + (PLANT_TECH_MIN - PLANT_TECH_MAX) * q;
}

// Share of the cut speed he still has when the plant is done: PLANT_KEEP_MIN at skill 0, all of it at skill 1.
function plantKeep(p, depthClass) {
  const d = p.d;
  const q = clamp(fnum(depthClass === 'short' ? d.cutSkillShort : depthClass === 'medium' ? d.cutSkillMedium : d.cutSkillDeep, 0.5), 0, 1);
  const pen = fnum(d.routeBreakPenalty, 1);
  return clamp(1 - (1 - PLANT_KEEP_MIN) * (1 - q) * pen, 0.2, 1);
}

// The cut plan: for every waypoint the speed he may carry through it (vCut), how early an arc starts (lead) and how
// long a sharp plant lasts (plantSec). All from his own derived numbers, so it is computed once.
function planCuts(p, wps, after) {
  const vm = p.d.maxSpeed;
  const n = wps.length;
  for (let i = 0; i < n; i++) {
    const w = wps[i];
    const top = w.speed * vm;
    w.vCut = top;
    w.lead = 0;
    w.plantSec = 0;
    if (w.pause > 0) {
      w.vCut = 0; // a hold is a full stop on the spot
      continue;
    }
    if (i === n - 1) {
      if (after !== 'continue') w.vCut = 0;
      continue;
    }
    if (w.turn < BREAK_MIN_ANGLE) continue;
    const nextTop = wps[i + 1].speed * vm;
    const ret = p.d.cutSpeedRetention(w.turn, w.depthClass);
    let v;
    if (w.cut === 'sharp') {
      v = top * ret;
      const corner = maxCornerSpeed(p, w.turn, w.depthClass);
      if (corner < v) v = corner;
      w.plantSec = plantTimeForCut(p.d.plantTime, w.turn) * plantTechnique(p, w.depthClass);
    } else {
      const carry = w.cut === 'speed' ? SPEED_CUT_CARRY : ROUND_CUT_CARRY;
      v = top * (ret + (1 - ret) * carry);
      const th = Math.tan(Math.min(w.turn / 2, 1.2));
      let grip = lateralGripAt(p, v);
      let lead = grip > 0 ? ((v * v) / grip) * th : 0;
      let maxLead = 0.45 * Math.min(w.len, wps[i + 1].len);
      const capLead = w.cut === 'speed' ? SPEED_MAX_LEAD : ROUND_MAX_LEAD;
      if (maxLead > capLead) maxLead = capLead;
      if (lead > maxLead) {
        // the legs are too short for that arc: a tighter radius, hence a slower arc
        lead = maxLead;
        const radius = lead / th;
        for (let k = 0; k < 3; k++) {
          grip = lateralGripAt(p, v);
          const cap = Math.sqrt(grip * radius);
          if (cap < v) v = cap;
        }
      }
      w.lead = lead;
    }
    if (v > nextTop) v = nextTop;
    w.vCut = v;
  }
}

function ownsRoute(p) {
  return (p.role === 'route' || p.role === 'check_release') && !!p.route && Array.isArray(p.route.points) && p.route.points.length > 0;
}

function afterEndOf(p) {
  const a = p.route ? p.route.afterEnd : null;
  return a === 'settle' || a === 'stop' || a === 'block' ? a : 'continue';
}

function qbOf(world) {
  return world.qb && world.qb.idx >= 0 ? world.players[world.qb.idx] || null : null;
}

function makeRouteState(world, p) {
  const route = p.route;
  const after = afterEndOf(p);
  const wps = buildWaypoints(route.points, p.homeX, p.homeY, world.losX);
  planCuts(p, wps, after);
  let alts = null;
  const opt = route.option;
  if (opt && Array.isArray(opt.alternatives) && opt.alternatives.length > 1) {
    alts = [];
    for (let k = 0; k < opt.alternatives.length; k++) {
      const pts = opt.alternatives[k];
      if (!Array.isArray(pts) || pts.length === 0) {
        alts = null;
        break;
      }
      const a = k === 0 ? wps : buildWaypoints(pts, p.homeX, p.homeY, world.losX);
      if (k > 0) planCuts(p, a, after);
      alts.push(a);
    }
  }
  // stem lean: a vertical first leg bows slightly outside / inside (unit vector across the leg, signed)
  let leanX = 0;
  let leanY = 0;
  const w0 = wps[0];
  if (p.role === 'route' && (route.stem === 'outside' || route.stem === 'inside') && w0.len >= STEM_MIN_LEN && w0.dirX > 0.9) {
    let out = p.homeY >= world.ballY ? 1 : -1; // outside = away from the ball
    if (route.stem === 'inside') out = -out;
    leanX = -w0.dirY * out * STEM_LEAN;
    leanY = w0.dirX * out * STEM_LEAN;
  }
  const getOff = p.motion && p.motion.snapOnMotion ? 0 : Math.max(1, Math.round((GETOFF_FRAC * p.d.reactionTime) / DT));
  return {
    wps, // the waypoints he is running (the chosen alternative of an option route)
    alts, // option route: waypoints of every alternative (alts[0] === the default), else null
    alt: 0, // index of the alternative in wps
    opt: null, // option decision record { kind, choice, read, wrong, prob, roll, tick, defIdx, lever, cushion, man, delay }
    i: 0, // index of the waypoint he is running to
    released: false,
    releaseTick: -1,
    getOff, // ticks between the snap and his first step
    delayTicks: secondsToTicks(Math.max(0, fnum(route.releaseDelay, 0))),
    phase: p.role === 'check_release' ? 'protect' : 'stance',
    hold: 0, // seconds left of a pause
    plant: 0, // ticks left of a sharp plant
    vHold: 0, // speed cap during the plant / arc
    vTurn: 0, // speed cap while redirecting out of a plant
    redirect: false, // out of the plant, momentum not yet on the new leg
    arc: false, // turning through a round / speed cut
    carrot: 0, // > 0: steer at a point this far ahead on the current leg (arc following)
    peak: 0, // highest speed on the current leg (the speed carried into the next break)
    brk: -1, // index into breaks of the break still being driven out of
    breaks: [], // telemetry: { leg, tick, x, y, angle, cut, speedIn, speedOut, minSpeed, pushTick, outTick, exitSpeed }
    press: null, // { defIdx, margin, win, total, left, side, widen, startTick, endTick }
    leanX, leanY,
    done: false,
    endTick: -1,
    tracking: false,
    scr: 0, // scramble drill: 0 off, 1 noticed (reacting), 2 running it
    scrTick: -1,
    scrDir: 0,
    sx: 0, sy: 0, // anchor of the settle / scramble spot
    anchored: false,
    gx: 0, gy: 0, gp: 0, // cached open-grass target
    blk: -1, // defender he is blocking after the catch
  };
}

/** Engine hook: build player.brain.rr for every route runner and brain.mo for a motion man. */
export function init(world) {
  for (let i = 0; i < OFFENSE_COUNT; i++) {
    const p = world.players[i];
    if (!p) continue;
    if (ownsRoute(p)) p.brain.rr = makeRouteState(world, p);
    if (p.motion) p.brain.mo = { i: 0, done: false };
  }
}

function rrOf(world, idx) {
  const p = world.players[idx];
  return p && p.brain && p.brain.rr ? p.brain.rr : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------------------------------------------------

/** Has this player left on his route? (False for players without a route, and for a check_release back still protecting.) */
export function isReleased(player) {
  const rr = player && player.brain ? player.brain.rr : null;
  return !!rr && rr.released;
}

/**
 * Field-frame waypoints [{x, y, cut, speed, pause, turn, depthClass, dirX, dirY, len, outX, outY, vCut, lead, plantSec}]
 * of a route runner (the alternative he is running, for an option route), or null. Read-only.
 */
export function routeWaypoints(world, idx, altIdx) {
  const rr = rrOf(world, idx);
  if (!rr) return null;
  if (rr.alts && altIdx >= 0 && altIdx < rr.alts.length) return rr.alts[altIdx];
  return rr.wps;
}

const QB_ALT = {};
const QB_LATCH = {};

/**
 * The alternative the QUARTERBACK believes an option runner is on (expectedOption: his own read of the picture until
 * he has seen the break, the receiver's actual choice afterwards), or -1 for a receiver without an option route.
 * Every quarterback-side projection of an option route (qbEval, qbBrain) must go through this: the receiver's
 * decision (rr.wps / rr.opt) is private to the receiver until his body shows it.
 */
export function qbRouteAlt(world, idx) {
  const rr = rrOf(world, idx);
  if (!rr || !rr.alts) return -1;
  if (rr.qbAltTick === world.tick) return rr.qbAlt;
  const e = expectedOption(world, idx, QB_ALT);
  rr.qbAltTick = world.tick;
  rr.qbAlt = e && e.alt >= 0 && e.alt < rr.alts.length ? e.alt : 0;
  return rr.qbAlt;
}

/**
 * out = { leg (index of the waypoint he is running to), legs, released, done, phase, alt (option alternative he is on),
 *         decided (option chosen, or not an option route), distToNext (yd), frac (0..1 of the route's length covered) }
 * or null for a non-runner.
 */
export function routeProgress(world, idx, out) {
  const p = world.players[idx];
  const rr = p && p.brain ? p.brain.rr : null;
  if (!rr) return null;
  const o = out || {};
  const wps = rr.wps;
  o.leg = rr.i;
  o.legs = wps.length;
  o.released = rr.released;
  o.done = rr.done;
  o.phase = rr.phase;
  o.alt = rr.alt;
  o.decided = !rr.alts || !!rr.opt;
  let total = 0;
  let left = 0;
  for (let k = 0; k < wps.length; k++) {
    total += wps[k].len;
    if (k > rr.i) left += wps[k].len;
  }
  let dn = 0;
  if (rr.i < wps.length) {
    const w = wps[rr.i];
    dn = Math.sqrt((w.x - p.x) * (w.x - p.x) + (w.y - p.y) * (w.y - p.y));
    left += dn < w.len ? dn : w.len;
  }
  o.distToNext = dn;
  o.frac = total > 1e-6 ? clamp(1 - left / total, 0, 1) : 1;
  return o;
}

/** Telemetry: the breaks this receiver has made so far (brain.rr.breaks; read-only), or null. */
export function routeBreaks(world, idx) {
  const rr = rrOf(world, idx);
  return rr ? rr.breaks : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Planning simulation: the route run along its drawn path with his own physical limits
// ---------------------------------------------------------------------------------------------------------------------

// Advance a runner along `wps` from (x, y) at speed v for `horizon` seconds: accelerate with the integrator's own
// forward acceleration, brake for every break at ARRIVE_DECEL_FRAC x decel (exactly what the route brain asks for),
// hold the cut speed for the plant plus the time the turn itself takes, wait out pauses.
// Writes SIMOUT { x, y, t, leg, done, v, tBreak (time of the first break reached, -1 if none), breakLeg, tEnd }.
let SIM_UNTIL_BREAK = false; // set by timeToBreak around its call: stop at the first break, skip the run-out

// Trajectory cache of the planning simulation. The quarterback's evaluation projects the same receiver from the
// same instant a dozen times per tick with different horizons; every one of those runs repeats the same full
// SIM_H steps and differs only in its last, partial step. The states after each FULL step are kept per runner
// (keyed on the world, the tick and every input of the run), so a later query resumes from the last state it
// shares with the recorded run. Bit-identical to running from scratch: the resumed steps are the same arithmetic.
const SIM_CACHE_CAP = 192;
function makeSimCache() {
  return {
    world: null, tick: -1, wps: null, d: null, vm: 0, dec: 0, x0: 0, y0: 0, v0: 0, leg: 0, wait: 0, plant: 0, vHold: 0, n: 0,
    st: new Float64Array(SIM_CACHE_CAP), sx: new Float64Array(SIM_CACHE_CAP), sy: new Float64Array(SIM_CACHE_CAP),
    sv: new Float64Array(SIM_CACHE_CAP), sp: new Float64Array(SIM_CACHE_CAP), sh: new Float64Array(SIM_CACHE_CAP),
    sb: new Float64Array(SIM_CACHE_CAP), se: new Float64Array(SIM_CACHE_CAP),
    si: new Int32Array(SIM_CACHE_CAP), sl: new Int32Array(SIM_CACHE_CAP),
  };
}
const SIM_CACHES = [];
let SIM_CACHE = null; // the cache of the run in progress (null = uncached)
let SIM_CACHE_WORLD = null;
let SIM_CACHE_TICK = -1;

function simulate(p, wps, after, x, y, v, leg, wait, plantLeft, vHold, horizon) {
  const o = SIMOUT;
  // numeric arguments as numbers from the first line on, so the loop below keeps them as raw doubles
  x = +x;
  y = +y;
  v = +v;
  wait = +wait;
  plantLeft = +plantLeft;
  vHold = +vHold;
  horizon = +horizon;
  const d = p.d;
  const vm = +d.maxSpeed;
  const dec = d.decel > 0 ? d.decel : 8;
  const n = wps.length;
  const drive = driveAccel(p);
  const nExp = d.accelCurveExp > 0 ? d.accelCurveExp : 2;
  let t = 0;
  let i = leg;
  o.tBreak = -1;
  o.breakLeg = -1;
  o.tEnd = -1;
  if (wait > 0) t = wait;
  let steps = 0;
  const untilBreak = SIM_UNTIL_BREAK;
  const c = SIM_CACHE;
  if (c !== null) {
    if (c.world === SIM_CACHE_WORLD && c.tick === SIM_CACHE_TICK && c.wps === wps && c.d === d && c.vm === vm && c.dec === dec && c.x0 === x && c.y0 === y && c.v0 === v && c.leg === leg && c.wait === wait && c.plant === plantLeft && c.vHold === vHold && c.n > 0) {
      // resume from the last recorded state this horizon shares with the recorded run
      let k = 0;
      const lim = c.n - 1;
      while (k < lim && horizon - c.st[k] >= SIM_H) k++;
      t = c.st[k];
      x = c.sx[k];
      y = c.sy[k];
      v = c.sv[k];
      plantLeft = c.sp[k];
      vHold = c.sh[k];
      o.tBreak = c.sb[k];
      o.tEnd = c.se[k];
      i = c.si[k];
      o.breakLeg = c.sl[k];
      steps = k;
    } else {
      c.world = SIM_CACHE_WORLD;
      c.tick = SIM_CACHE_TICK;
      c.wps = wps;
      c.d = d;
      c.vm = vm;
      c.dec = dec;
      c.x0 = x;
      c.y0 = y;
      c.v0 = v;
      c.leg = leg;
      c.wait = wait;
      c.plant = plantLeft;
      c.vHold = vHold;
      c.n = 1;
      c.st[0] = t;
      c.sx[0] = x;
      c.sy[0] = y;
      c.sv[0] = v;
      c.sp[0] = plantLeft;
      c.sh[0] = vHold;
      c.sb[0] = -1;
      c.se[0] = -1;
      c.si[0] = i;
      c.sl[0] = -1;
    }
  }
  while (t < horizon && i < n && steps < SIM_MAX_STEPS) {
    if (untilBreak && o.tBreak >= 0) break; // the caller only wants the time of the next break
    const s0 = steps++;
    const full = horizon - t >= SIM_H;
    const w = wps[i];
    const dx = w.x - x;
    const dy = w.y - y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    const legTop = w.speed * vm;
    const early = w.lead > 0 ? w.lead : w.plantSec > 0 ? SHARP_CUT_RADIUS : 0;
    const brakeDist = dist - early > 0 ? dist - early : 0;
    let allow = legTop;
    if (w.vCut < legTop) {
      const a = Math.sqrt(w.vCut * w.vCut + 2 * ARRIVE_DECEL_FRAC * dec * brakeDist);
      if (a < allow) allow = a;
    }
    let h = horizon - t;
    if (h > SIM_H) h = SIM_H;
    if (plantLeft > 0) {
      if (vHold < allow) allow = vHold;
      plantLeft -= h;
    }
    if (v < allow) {
      // accelAtSpeed(p, v), written out (same arithmetic as kinematics.forwardAccelOf)
      let acc = 0;
      if (vm > 0) {
        const vv = v === v && v !== Infinity && v !== -Infinity ? v : 0;
        const fr = vv <= 0 ? 0 : vv / vm;
        if (!(fr >= 1)) acc = drive * (1 - (nExp === 2 ? fr * fr : Math.pow(fr, nExp)));
      }
      v += acc * h;
      if (v > allow) v = allow;
    } else if (v > allow) {
      v -= dec * h;
      if (v < allow) v = allow;
    }
    if (v < 0.3) v = 0.3; // the planner never stalls short of a point
    const stepLen = v * h;
    if (stepLen >= dist) {
      t += dist / v;
      x = w.x;
      y = w.y;
      if (w.turn >= BREAK_MIN_ANGLE && o.tBreak < 0) {
        o.tBreak = t;
        o.breakLeg = i;
      }
      if (w.pause > 0) {
        t += w.pause;
        v = 0;
      } else if (w.vCut <= 0) {
        v = 0;
      } else if (w.turn >= BREAK_MIN_ANGLE && w.cut === 'sharp') {
        // the plant (on the old line: no progress along the new leg), then the redirect at the cut speed
        if (v > w.vCut) v = w.vCut;
        vHold = w.vCut;
        const rate = turnRateAt(p, w.vCut > 1 ? w.vCut : 1);
        t += w.plantSec;
        v *= plantKeep(p, w.depthClass);
        plantLeft = rate > 0 ? (SIM_TURN_SHARE * w.turn) / rate : 0;
      } else if (w.lead > 0 && w.vCut > 1) {
        // an arc cuts the corner: it is shorter than the drawn path by lead x (2 - turn / tan(turn / 2))
        t -= (w.lead * (2 - w.turn / Math.tan(Math.min(w.turn / 2, 1.2)))) / w.vCut;
      }
      i++;
      if (i >= n) o.tEnd = t;
    } else {
      x += (dx / dist) * stepLen;
      y += (dy / dist) * stepLen;
      t += h;
    }
    if (c !== null && full && s0 === c.n - 1 && c.n < SIM_CACHE_CAP) {
      const k = c.n++;
      c.st[k] = t;
      c.sx[k] = x;
      c.sy[k] = y;
      c.sv[k] = v;
      c.sp[k] = plantLeft;
      c.sh[k] = vHold;
      c.sb[k] = o.tBreak;
      c.se[k] = o.tEnd;
      c.si[k] = i;
      c.sl[k] = o.breakLeg;
    }
  }
  if (i >= n && t < horizon && after === 'continue' && n > 0 && !untilBreak) {
    // past the last point: he keeps running along the last leg until the field runs out
    const w = wps[n - 1];
    let left = horizon - t;
    const top = w.speed * vm;
    while (left > 1e-9) {
      const h = left > SIM_H ? SIM_H : left;
      if (v < top) {
        v += accelAtSpeed(p, v) * h;
        if (v > top) v = top;
      }
      x += w.dirX * v * h;
      y += w.dirY * v * h;
      left -= h;
    }
    x = clamp(x, 1.5, FIELD.LENGTH - 1.5);
    y = clamp(y, 1.5, FIELD.WIDTH - 1.5);
  }
  o.x = x;
  o.y = y;
  o.t = t;
  o.leg = i;
  o.done = i >= n;
  o.v = v;
  return o;
}

// Seconds until an unreleased runner takes his first step (0 once released).
function releaseWait(world, p, rr) {
  if (rr.released) return 0;
  const since = world.tick - world.snapTick;
  let ticks = rr.getOff + rr.delayTicks;
  if (p.role === 'check_release') {
    const minTicks = secondsToTicks(CHECK_RELEASE_MIN_SEC);
    ticks = rr.delayTicks > minTicks ? rr.delayTicks : minTicks;
  }
  const left = ticks - (since > 0 ? since : 0);
  return left > 0 ? left * DT : 0;
}

function simulateLive(world, p, rr, horizon, altIdx) {
  let wps = rr.wps;
  if (rr.alts && altIdx >= 0 && altIdx < rr.alts.length) wps = rr.alts[altIdx];
  const leg = rr.i < wps.length ? rr.i : wps.length;
  // speed along the leg he is on (what he carries toward the next point)
  let v = 0;
  if (leg < wps.length) {
    const w = wps[leg];
    const dx = w.x - p.x;
    const dy = w.y - p.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist > 1e-6) v = (p.vx * dx + p.vy * dy) / dist;
    if (v < 0) v = 0;
  } else {
    v = p.speed;
  }
  const wait = releaseWait(world, p, rr) + (rr.hold > 0 ? rr.hold : 0);
  let c = SIM_CACHES[p.idx];
  if (!c) c = SIM_CACHES[p.idx] = makeSimCache();
  SIM_CACHE = c;
  SIM_CACHE_WORLD = world;
  SIM_CACHE_TICK = world.tick;
  const out = simulate(p, wps, afterEndOf(p), p.x, p.y, v, leg, wait, rr.plant * DT, rr.vHold, horizon);
  SIM_CACHE = null;
  SIM_CACHE_WORLD = null;
  return out;
}

/**
 * Where the play design puts this receiver `secondsAhead` from now: his current position advanced along his remaining
 * waypoints with his own acceleration, the braking into each break, plant times, pauses and his release delay.
 * While he is playing the ball or in the scramble drill it is a short linear extrapolation of what he is doing.
 * `altIdx` (optional): before an option runner has decided, project this alternative instead of the default.
 * OFFENSE-PRIVATE (the quarterback knows his own play); defenders must never call it.
 * out = { x, y, done (past the last waypoint), leg, speed } ; returns null for a non-runner.
 */
export function projectRoutePosition(world, receiverIdx, secondsAhead, out, altIdx) {
  const p = world.players[receiverIdx];
  const rr = p && p.brain ? p.brain.rr : null;
  if (!rr) return null;
  const o = out || {};
  const secs = secondsAhead > 0 ? secondsAhead : 0;
  if (rr.tracking || rr.scr === 2 || rr.phase === 'block' || (rr.done && afterEndOf(p) !== 'continue')) {
    const tt = secs < 0.6 ? secs : 0.6;
    const k = rr.done && !rr.tracking && rr.scr !== 2 ? 0.3 : 1; // a settled receiver barely moves
    o.x = p.x + p.vx * tt * k;
    o.y = p.y + p.vy * tt * k;
    o.done = rr.done;
    o.leg = rr.i;
    o.speed = p.speed;
    return o;
  }
  const s = simulateLive(world, p, rr, secs, altIdx === undefined ? -1 : altIdx);
  o.x = s.x;
  o.y = s.y;
  o.done = s.done;
  o.leg = s.leg;
  o.speed = s.v;
  return o;
}

/**
 * True when this receiver's designed route is finished and ends by sitting down (settle / stop): the quarterback knows
 * his own play, so he throws to where the man IS instead of leading him along whatever small movement he still has.
 * (Not while the receiver is tracking a thrown ball or working the scramble drill.)
 */
export function settledAtEnd(world, receiverIdx) {
  const p = world.players[receiverIdx];
  const rr = p && p.brain ? p.brain.rr : null;
  if (!rr || !rr.done || rr.tracking || rr.scr === 2) return false;
  const a = afterEndOf(p);
  return a === 'settle' || a === 'stop';
}

/** Contract name of projectRoutePosition: out = { x, y, done, leg, speed } or null for a non-runner. */
export function expectedPosition(world, idx, seconds, out) {
  return projectRoutePosition(world, idx, seconds, out);
}

/**
 * Seconds until this receiver reaches his next break (a waypoint that turns at least BREAK_MIN_ANGLE), from his
 * current position and speed. Infinity when no break is left (or for a non-runner). OFFENSE-PRIVATE.
 */
export function timeToBreak(world, idx, altIdx) {
  const p = world.players[idx];
  const rr = p && p.brain ? p.brain.rr : null;
  if (!rr || rr.done || rr.tracking || rr.scr === 2) return Infinity;
  SIM_UNTIL_BREAK = true;
  const s = simulateLive(world, p, rr, 20, altIdx === undefined ? -1 : altIdx);
  SIM_UNTIL_BREAK = false;
  return s.tBreak >= 0 ? s.tBreak : Infinity;
}

/**
 * The next break on his route: out = { leg, x, y, angle (rad), cut, depth (yd past the line), depthClass, dist (yd of
 * path left to it), eta (s), speedAtBreak (planned yd/s through the cut), outX, outY (unit direction after it) },
 * or null when no break is left. OFFENSE-PRIVATE.
 */
export function nextBreakInfo(world, idx, out, altIdx) {
  const p = world.players[idx];
  const rr = p && p.brain ? p.brain.rr : null;
  if (!rr || rr.done) return null;
  const wps = rr.alts && altIdx >= 0 && altIdx < rr.alts.length ? rr.alts[altIdx] : rr.wps;
  let k = -1;
  let dist = 0;
  for (let i = rr.i; i < wps.length; i++) {
    const w = wps[i];
    if (i === rr.i) dist += Math.sqrt((w.x - p.x) * (w.x - p.x) + (w.y - p.y) * (w.y - p.y));
    else dist += w.len;
    if (w.turn >= BREAK_MIN_ANGLE) {
      k = i;
      break;
    }
  }
  if (k < 0) return null;
  const w = wps[k];
  const o = out || {};
  o.leg = k;
  o.x = w.x;
  o.y = w.y;
  o.angle = w.turn;
  o.cut = w.cut;
  o.depth = w.x - world.losX;
  o.depthClass = w.depthClass;
  o.dist = dist;
  o.eta = timeToBreak(world, idx, altIdx);
  o.speedAtBreak = w.vCut;
  o.outX = w.outX;
  o.outY = w.outY;
  return o;
}

/**
 * Seconds from the snap until `player` reaches the last point of `route` (his get-off, the release delay, every
 * break with its braking, plant and re-acceleration, every pause). A pure function of his own derived numbers and
 * the route geometry: deeper routes take longer (integrity rule 1), faster and better route runners take less.
 * `losX` (optional) places the route on the field for the depth class of each break; without it the route is taken to
 * start on the line of scrimmage. `detail` (optional) receives { total, toFirstBreak (-1 when the route has none) }.
 */
export function expectedRouteDuration(player, route, losX, detail) {
  if (!player || !player.d || !route || !Array.isArray(route.points) || route.points.length === 0) return 0;
  const hx = fnum(player.homeX, 0);
  const hy = fnum(player.homeY, FIELD.CENTER_Y);
  const after = route.afterEnd === 'settle' || route.afterEnd === 'stop' || route.afterEnd === 'block' ? route.afterEnd : 'continue';
  const wps = buildWaypoints(route.points, hx, hy, fnum(losX, hx));
  planCuts(player, wps, after);
  const getOff = Math.max(1, Math.round((GETOFF_FRAC * player.d.reactionTime) / DT)) * DT;
  const wait = getOff + Math.max(0, fnum(route.releaseDelay, 0));
  const s = simulate(player, wps, after, hx, hy, 0, 0, wait, 0, 0, 60);
  const total = s.tEnd >= 0 ? s.tEnd : s.t;
  if (detail) {
    detail.total = total;
    detail.toFirstBreak = s.tBreak;
  }
  return total;
}

// ---------------------------------------------------------------------------------------------------------------------
// Option routes
// ---------------------------------------------------------------------------------------------------------------------

/**
 * What `observerIdx` (the receiver himself, or the quarterback) can read about the coverage on option runner
 * `receiverIdx`, from perception.observe samples `extraDelayTicks` older than the observer's reaction time, and the
 * alternative that picture calls for. Pure: no draw, no event, writes only `out`.
 *   in_or_out    break away from the nearest defender's leverage (head-up: away from the way he is moving)
 *   choice       [out, curl, skinny post]: soft cushion -> out (inside leverage) or curl; tight -> out (inside
 *                leverage) or the post past him
 *   sit_vs_zone  [sit, keep running]: a defender running with him is man -> keep running; otherwise sit in the hole
 *   other kinds  the alternative whose end point is farthest from where the defender is heading
 * out = { alt, defIdx (-1 nobody in range), lever (yd; + = defender inside), cushion (yd downfield of the receiver),
 *         dist, man, latVel, ambiguous } ; returns null when the receiver does not run an option route.
 */
export function readOption(world, observerIdx, receiverIdx, out, extraDelayTicks) {
  const p = world.players[receiverIdx];
  const rr = p && p.brain ? p.brain.rr : null;
  if (!rr || !rr.alts) return null;
  const o = out || {};
  const players = world.players;
  const alts = rr.alts;
  const bp = alts[0][0]; // the option break point
  const inSign = world.ballY >= p.homeY ? 1 : -1; // field dy of "inside" (toward the ball)
  let best = -1;
  let bestScore = Infinity;
  let bx = 0;
  let by = 0;
  let bvx = 0;
  let bvy = 0;
  let bd = 0;
  for (let j = OFFENSE_COUNT; j < players.length; j++) {
    const dfn = players[j];
    if (!dfn || dfn.state === 'down') continue;
    observe(world, observerIdx, j, OBS, extraDelayTicks);
    const dx = OBS.x - p.x;
    const dy = OBS.y - p.y;
    const dd = Math.sqrt(dx * dx + dy * dy);
    if (dd > OPTION_READ_RANGE) continue;
    if (OBS.x < world.losX + 0.5 && dd > 2) continue; // a rusher at the line is not covering him
    const ex = OBS.x - bp.x;
    const ey = OBS.y - bp.y;
    const score = dd + 0.5 * Math.sqrt(ex * ex + ey * ey);
    if (score < bestScore) {
      bestScore = score;
      best = j;
      bx = OBS.x;
      by = OBS.y;
      bvx = OBS.vx;
      bvy = OBS.vy;
      bd = dd;
    }
  }
  o.defIdx = best;
  o.lever = 0;
  o.cushion = 0;
  o.dist = best >= 0 ? bd : -1;
  o.man = false;
  o.latVel = 0;
  o.ambiguous = false;
  o.alt = 0;
  const kind = p.route.option.kind;
  const n = alts.length;
  if (best < 0) {
    // nobody near: sit in the open grass / run the default
    o.ambiguous = false;
    return o;
  }
  const w0 = alts[0][0];
  const lever = (by - p.y) * inSign;
  const cushion = (bx - p.x) * w0.dirX + (by - p.y) * w0.dirY;
  const latVel = bvy * inSign;
  const rvx = bvx - p.vx;
  const rvy = bvy - p.vy;
  const rel = Math.sqrt(rvx * rvx + rvy * rvy);
  const dSpeed = Math.sqrt(bvx * bvx + bvy * bvy);
  const man = bd < 5 && dSpeed > 2 && rel < 0.45 * p.speed + 1;
  o.lever = lever;
  o.cushion = cushion;
  o.latVel = latVel;
  o.man = man;
  let alt = 0;
  if (kind === 'in_or_out') {
    // which side is the defender on? (head-up: which way is he moving)
    let side = 0;
    if (lever > OPTION_LEVER_DEAD) side = 1;
    else if (lever < -OPTION_LEVER_DEAD) side = -1;
    else {
      o.ambiguous = true;
      side = latVel > 0.5 ? 1 : latVel < -0.5 ? -1 : lever > 0 ? 1 : -1;
    }
    // take the alternative that ends farthest to the other side
    let bestLat = -Infinity;
    for (let k = 0; k < n; k++) {
      const a = alts[k];
      const lat = (a[a.length - 1].y - bp.y) * inSign * -side;
      if (lat > bestLat + 1e-9) {
        bestLat = lat;
        alt = k;
      }
    }
  } else if (kind === 'choice') {
    const inside = lever > 0;
    if (Math.abs(lever) < OPTION_LEVER_DEAD || Math.abs(cushion - 5) < 1) o.ambiguous = true;
    if (cushion < 1) alt = 2; // even or beaten: run by him
    else if (cushion >= 5) alt = inside ? 0 : 1; // soft: out away from inside leverage, else sit down in front of him
    else alt = inside ? 0 : 2; // tight: out away from inside leverage, else the skinny post inside him
    if (alt >= n) alt = n - 1;
  } else if (kind === 'sit_vs_zone') {
    alt = man && n > 1 ? 1 : 0;
    if (bd < 5 && dSpeed > 2 && Math.abs(rel - (0.45 * p.speed + 1)) < 1) o.ambiguous = true;
  } else {
    const fx = bx + bvx * 0.6;
    const fy = by + bvy * 0.6;
    let far = -1;
    for (let k = 0; k < n; k++) {
      const a = alts[k];
      const e = a[a.length - 1];
      const dd = (e.x - fx) * (e.x - fx) + (e.y - fy) * (e.y - fy);
      if (dd > far) {
        far = dd;
        alt = k;
      }
    }
  }
  o.alt = alt;
  return o;
}

/**
 * What the QUARTERBACK expects an option runner to do. Before the receiver has visibly declared (his break plus the
 * quarterback's reaction time) this is the quarterback's OWN read of the same picture through his own perception - it
 * can differ from what the receiver decides (different delay, a wrong read): that is a miscommunication. Afterwards it
 * is what the receiver is seen doing.
 * out = { alt, seen (true once the break has been seen), kind, defIdx, lever, cushion, man, ambiguous } or null when
 * `receiverIdx` does not run an option route. Pure.
 */
export function expectedOption(world, receiverIdx, out) {
  const p = world.players[receiverIdx];
  const rr = p && p.brain ? p.brain.rr : null;
  if (!rr || !rr.alts) return null;
  const o = out || {};
  const qi = world.qb && world.qb.idx >= 0 ? world.qb.idx : receiverIdx;
  readOption(world, qi, receiverIdx, o, 0);
  o.kind = p.route.option.kind;
  o.seen = false;
  if (rr.opt && typeof rr.opt.qbAlt === 'number') o.alt = rr.opt.qbAlt; // his read at the moment the receiver declared
  if (rr.opt && rr.i >= 1 && rr.breaks.length > 0) {
    const seenAt = rr.breaks[0].tick + reactionTicks(world.players[qi]);
    if (world.tick >= seenAt) {
      o.alt = rr.opt.choice;
      o.seen = true;
    }
  }
  return o;
}

/** The alternative an option runner has chosen (-1 before his decision, or when he runs no option route). OFFENSE-PRIVATE to him. */
export function optionChoice(world, idx) {
  const rr = rrOf(world, idx);
  return rr && rr.opt ? rr.opt.choice : -1;
}

const OPTION_WORDS = {
  in_or_out: ['breaks in', 'breaks out'],
  choice: ['takes the out', 'sits down on the curl', 'takes the skinny post'],
  sit_vs_zone: ['sits down in the zone', 'keeps running away from man coverage'],
};

function decideOption(world, p, rr) {
  const delay = OPTION_DELAY_FRAC * p.d.recognitionTime;
  readOption(world, p.idx, p.idx, READ, secondsToTicks(delay));
  const n = rr.alts.length;
  const read = READ.alt;
  const skill = clamp(fnum(p.d.optionReadSkill, 0.5), 0, 1);
  let prob = OPTION_ERR_MAX * Math.pow(1 - skill, 1.5) * (READ.ambiguous ? OPTION_AMBIGUITY_MUL : 1);
  prob = clamp(prob, 0, 0.6);
  const roll = rngNext(world.rng); // the one seeded mental-error draw of an option route
  let choice = read;
  const wrong = roll < prob;
  if (wrong) choice = (read + 1 + Math.floor((roll / prob) * (n - 1))) % n;
  if (choice === read && wrong) choice = (read + 1) % n;
  const kind = p.route.option.kind;
  rr.opt = {
    kind, choice, read, wrong, prob: Math.round(prob * 1000) / 1000, roll: Math.round(roll * 1000) / 1000, tick: world.tick,
    defIdx: READ.defIdx, lever: r2(READ.lever), cushion: r2(READ.cushion), man: READ.man, delay: r2(delay),
  };
  rr.alt = choice;
  rr.wps = rr.alts[choice];
  // The quarterback reads the same key at the same moment (he knows where on the stem the receiver declares): what
  // HE makes of it, through his own perception, is latched here. Until he has seen the break this is what he
  // expects - it used to be re-read every tick, so a defender who moved after the receiver had declared flipped
  // the quarterback's expectation between his commit and his release and the ball went to the other break.
  const qi = world.qb && world.qb.idx >= 0 ? world.qb.idx : -1;
  if (qi >= 0) {
    readOption(world, qi, p.idx, QB_LATCH, secondsToTicks(delay)); // (as old a picture as the receiver acts on)
    rr.opt.qbAlt = QB_LATCH.alt >= 0 && QB_LATCH.alt < n ? QB_LATCH.alt : 0;
    readOption(world, p.idx, p.idx, READ, secondsToTicks(delay)); // (restore the receiver's own read for the text below)
  }
  const words = OPTION_WORDS[kind];
  const what = words && words[choice] ? words[choice] : `takes alternative ${choice + 1}`;
  const dfn = READ.defIdx >= 0 ? world.players[READ.defIdx] : null;
  let why = 'nobody near him';
  if (dfn) {
    if (kind === 'sit_vs_zone') why = READ.man ? `${dfn.id} is running with him (man)` : `${dfn.id} is sitting in a zone`;
    else why = `${dfn.id} ${Math.abs(READ.lever) < OPTION_LEVER_DEAD ? 'head-up' : READ.lever > 0 ? 'inside' : 'outside'}, cushion ${READ.cushion.toFixed(1)} yd`;
  }
  emit(world, 'recognition', {
    actor: p,
    target: dfn || undefined,
    text: `${p.id} reads the coverage on his option route (${why}) and ${what}${wrong ? ' - a wrong read' : ''}.`,
    data: {
      kind: 'option_route', option: kind, choice, read, wrong, prob: rr.opt.prob, roll: rr.opt.roll,
      lever: rr.opt.lever, cushion: rr.opt.cushion, man: READ.man, delay: rr.opt.delay,
    },
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Pre-snap motion
// ---------------------------------------------------------------------------------------------------------------------

// The motion man runs his ball-frame path at world.MOTION_SPEED once everybody has been set for PRESNAP_SET_TICKS.
//   shift-type motion (snapOnMotion false): he stops ON the last point and is set (state 'stance') before the snap.
//   snap-on-motion: he knows the count (world.snapTick is his own team's snap), so he paces the last stretch to be AT the
//     last point (his snap spot, player.homeX / homeY) on the snap, still moving, and keeps running along the motion
//     if the snap is late - he never stops or doubles back.
function runMotion(world, p) {
  const mo = p.brain.mo;
  if (!mo) return;
  if (mo.done) {
    p.state = 'stance';
    return;
  }
  if (world.tick < PRESNAP_SET_TICKS) return;
  const pts = p.motion.points;
  if (!Array.isArray(pts) || pts.length === 0) {
    mo.done = true;
    return;
  }
  const last = pts.length - 1;
  let tx = world.losX + pts[mo.i].dx;
  let ty = world.ballY + pts[mo.i].dy;
  let dx = tx - p.x;
  let dy = ty - p.y;
  if (mo.i < last && dx * dx + dy * dy < 1) {
    mo.i++;
    tx = world.losX + pts[mo.i].dx;
    ty = world.ballY + pts[mo.i].dy;
    dx = tx - p.x;
    dy = ty - p.y;
  }
  p.state = 'motion';
  if (!p.motion.snapOnMotion) {
    if (mo.i === last) {
      arriveIntent(p, tx, ty, MOTION_SPEED, 'run', p.x + 10, p.y);
      if (dx * dx + dy * dy < 0.04 && p.speed < 0.5) mo.done = true;
    } else {
      setIntent(p, tx, ty, MOTION_SPEED, 'run');
    }
    return;
  }
  // snap on the motion: path left to the snap spot against the time left on the count
  let left = Math.sqrt(dx * dx + dy * dy);
  for (let k = mo.i; k < last; k++) {
    const ex = pts[k + 1].dx - pts[k].dx;
    const ey = pts[k + 1].dy - pts[k].dy;
    left += Math.sqrt(ex * ex + ey * ey);
  }
  const secs = (world.snapTick - world.tick) * DT;
  let pace = MOTION_SPEED;
  if (secs > 0.05 && left / secs < pace) pace = left / secs;
  if (pace < 0.5 * MOTION_SPEED) {
    // far too early to go: wait in his stance so that he is at motion pace on the snap
    const lead = left / (0.8 * MOTION_SPEED) + 0.45; // run time at a comfortable pace + the time to get going
    if (p.speed < 0.5 && secs > lead) {
      p.state = 'stance';
      stopIntent(p, p.x + 10, p.y);
      return;
    }
    pace = 0.5 * MOTION_SPEED;
  }
  if (mo.i === last) {
    // run THROUGH the snap spot along the direction of the motion
    let ux;
    let uy;
    if (last > 0) {
      ux = pts[last].dx - pts[last - 1].dx;
      uy = pts[last].dy - pts[last - 1].dy;
    } else {
      ux = tx - p.homeX;
      uy = ty - p.homeY;
    }
    let ul = Math.sqrt(ux * ux + uy * uy);
    if (ul < 1e-6) {
      ux = dx;
      uy = dy;
      ul = Math.sqrt(ux * ux + uy * uy);
    }
    if (ul > 1e-6) {
      const along = (dx * ux + dy * uy) / ul;
      if (along < 0.5) {
        // at / past the spot and the ball is not snapped yet: keep going the same way
        tx = clamp(p.x + (ux / ul) * 4, 1.5, FIELD.LENGTH - 1.5);
        ty = clamp(p.y + (uy / ul) * 4, 1.5, FIELD.WIDTH - 1.5);
      } else {
        tx += (ux / ul) * 3;
        ty += (uy / ul) * 3;
      }
    }
  }
  setIntent(p, tx, ty, pace, 'run');
}

// ---------------------------------------------------------------------------------------------------------------------
// Check-release
// ---------------------------------------------------------------------------------------------------------------------

/**
 * The check-release scan, from the back's own eyes (perception.observe): the free defender (not locked up with a
 * blocker) who has come to the line - or is still off it but coming downhill fast - is within CHECK_THREAT_RANGE of
 * the back and CHECK_THREAT_QB_RANGE of the quarterback and is closing on him. Returns that defender's idx (the one
 * nearest the quarterback) or -1.
 */
export function protectionThreat(world, idx) {
  const p = world.players[idx];
  const q = qbOf(world);
  if (!p || !q) return -1;
  const players = world.players;
  let best = -1;
  let bestD = Infinity;
  for (let j = OFFENSE_COUNT; j < players.length; j++) {
    const dfn = players[j];
    if (!dfn || dfn.state === 'down' || dfn.engagedWith >= 0) continue;
    observe(world, idx, j, OBS);
    const qx = q.x - OBS.x;
    const qy = q.y - OBS.y;
    const dq = Math.sqrt(qx * qx + qy * qy);
    if (dq > CHECK_THREAT_QB_RANGE) continue;
    const closing = dq > 1e-6 ? (OBS.vx * qx + OBS.vy * qy) / dq : 0;
    if (OBS.x > world.losX + CHECK_THREAT_DEPTH) {
      // still off the line: only a second-level defender coming downhill at the quarterback counts
      if (OBS.x > world.losX + CHECK_BLITZ_DEPTH || closing < CHECK_BLITZ_CLOSING) continue;
    } else if (closing < CHECK_THREAT_CLOSING && dq > 3) continue;
    const bx = OBS.x - p.x;
    const by = OBS.y - p.y;
    if (bx * bx + by * by > CHECK_THREAT_RANGE * CHECK_THREAT_RANGE) continue;
    if (dq < bestD) {
      bestD = dq;
      best = j;
    }
  }
  return best;
}

// May this unreleased player leave now? Returns true on the tick he releases.
function tryRelease(world, p, rr) {
  const since = world.tick - world.snapTick;
  if (p.role === 'check_release') {
    // linePlay owns him (state 'protect' / 'block' / 'engaged'); we only decide when he may leave.
    rr.phase = 'protect';
    const minTicks = secondsToTicks(CHECK_RELEASE_MIN_SEC);
    if (since < (rr.delayTicks > minTicks ? rr.delayTicks : minTicks)) return false;
    if (p.engagedWith >= 0) return false;
    if (world.ball.state !== 'held') return false; // the ball is out: too late to leak out
    const lp = p.brain.lp;
    if (lp && lp.duty === true) return false; // linePlay's veto (optional protocol, see notes/routes.md)
    if (protectionThreat(world, p.idx) >= 0) return false;
  } else {
    if (since < rr.getOff + rr.delayTicks) {
      rr.phase = 'stance';
      if (!(p.motion && p.motion.snapOnMotion && since < rr.getOff + 1)) {
        p.state = 'stance';
        stopIntent(p, p.x + 10, p.y);
      }
      return false;
    }
  }
  rr.released = true;
  rr.releaseTick = world.tick;
  rr.phase = 'release';
  rr.peak = p.speed;
  p.state = 'route';
  return true;
}

// ---------------------------------------------------------------------------------------------------------------------
// Press release
// ---------------------------------------------------------------------------------------------------------------------

// The jam at the line. Contact is physical, so (like the other contact resolvers) this works on the defender's true
// position and d.pressSkill. Returns true when it wrote the intent (he is being held up this tick).
function pressContest(world, p, rr, w) {
  const players = world.players;
  let pr = rr.press;
  if (!pr) {
    const hx = p.x - p.homeX;
    const hy = p.y - p.homeY;
    if (hx * hx + hy * hy > PRESS_ZONE * PRESS_ZONE) return false; // off the line: bodies are kinematics' business
    let best = -1;
    let bestD = PRESS_RANGE;
    let bestCross = 0;
    for (let j = OFFENSE_COUNT; j < players.length; j++) {
      const dfn = players[j];
      if (!dfn || dfn.state === 'down') continue;
      if (dfn.engagedWith >= 0) continue; // locked up with a blocker: his hands are busy
      if (dfn.vx < -PRESS_RUSH_SPEED) continue; // charging into the backfield: a rusher going past, not a jam
      const ox = dfn.x - p.x;
      const oy = dfn.y - p.y;
      if (ox * w.dirX + oy * w.dirY < -0.2) continue; // not in his way
      const dd = Math.sqrt(ox * ox + oy * oy);
      if (dd < bestD) {
        bestD = dd;
        best = j;
        bestCross = -ox * w.dirY + oy * w.dirX; // defender's offset across the stem (left-normal)
      }
    }
    if (best < 0) return false;
    const dfn = players[best];
    const rel = clamp(fnum(p.d.releaseVsPress, 0.5), 0, 1);
    const prs = clamp(fnum(dfn.d ? dfn.d.pressSkill : 0.5, 0.5), 0, 1);
    const win = clamp(0.5 + rel - prs, 0, 1);
    const total = clamp(PRESS_BASE_SEC + PRESS_SWING_SEC * (prs - rel), 0, PRESS_MAX_SEC);
    // release away from the defender's leverage; head-up: to the side the stem prefers (outside unless 'inside')
    let side;
    if (bestCross > 0.25) side = -1;
    else if (bestCross < -0.25) side = 1;
    else {
      let outY = p.homeY >= world.ballY ? 1 : -1;
      if (p.route.stem === 'inside') outY = -outY;
      side = (w.dirX >= 0 ? 1 : -1) * outY;
    }
    pr = {
      defIdx: best, margin: r2(rel - prs), win: r2(win), total: r2(total), left: Math.round(total / DT),
      side, widen: PRESS_WIDEN_MIN + PRESS_WIDEN_SWING * (1 - win), startTick: world.tick, endTick: -1,
    };
    rr.press = pr;
  }
  if (pr.endTick >= 0) return false; // he is past the jam
  const dfn = players[pr.defIdx];
  const ox = dfn.x - p.x;
  const oy = dfn.y - p.y;
  const ahead = ox * w.dirX + oy * w.dirY;
  const contact = dfn.state !== 'down' && ox * ox + oy * oy <= JAM_CONTACT_RANGE * JAM_CONTACT_RANGE && ahead >= -0.1;
  if (!contact) {
    pr.left = 0;
    pr.endTick = world.tick;
    return false;
  }
  // Work round him on the release side: aim past a point beside his body. While the jam clock runs the receiver is
  // held to a fraction of his speed and pushed wider; once it has run out he is free to accelerate past.
  const jammed = pr.left > 0;
  if (jammed) pr.left--;
  const clear = fnum(p.d.bodyRadius, 0.4) + fnum(dfn.d ? dfn.d.bodyRadius : 0.4, 0.4) + 0.3 + (jammed ? pr.widen : 0.25 * pr.widen);
  const nx = -w.dirY * pr.side;
  const ny = w.dirX * pr.side;
  const tx = dfn.x + nx * clear + w.dirX * 1.2;
  const ty = dfn.y + ny * clear + w.dirY * 1.2;
  const top = w.speed * p.d.maxSpeed;
  const cap = jammed ? p.d.maxSpeed * (JAM_SPEED_MIN + JAM_SPEED_SWING * pr.win) : top;
  setIntent(p, tx, ty, cap < top ? cap : top, 'run');
  return true;
}

// ---------------------------------------------------------------------------------------------------------------------
// Running the route
// ---------------------------------------------------------------------------------------------------------------------

function stopAt(w) {
  return w.vCut <= 0;
}

function closeBreak(world, p, rr) {
  if (rr.brk < 0) return;
  const b = rr.breaks[rr.brk];
  if (b) {
    b.outTick = world.tick;
    b.exitSpeed = r2(p.speed);
  }
  rr.brk = -1;
}

// A break begins: open its telemetry record. The route_break event is emitted by announceBreak at the moment he
// actually redirects (end of the plant for a sharp cut, start of the arc otherwise), with the speeds measured then.
function recordBreak(world, p, rr, w, leg) {
  closeBreak(world, p, rr);
  const speedIn = rr.peak > p.speed ? rr.peak : p.speed;
  rr.breaks.push({
    leg, tick: world.tick, x: r2(p.x), y: r2(p.y), angle: r2(w.turn), cut: w.cut,
    speedIn: r2(speedIn), speedOut: r2(p.speed), minSpeed: r2(p.speed), pushTick: -1, outTick: -1, exitSpeed: -1,
  });
  rr.brk = rr.breaks.length - 1;
}

function announceBreak(world, p, rr, w) {
  const b = rr.breaks[rr.brk];
  if (!b || b.pushTick >= 0) return;
  b.pushTick = world.tick;
  b.speedOut = r2(p.speed);
  if (p.speed < b.minSpeed) b.minSpeed = b.speedOut;
  const ret = p.d.cutSpeedRetention(w.turn, w.depthClass);
  const deg = Math.round((w.turn * 180) / PI);
  const depth = r2(w.x - world.losX);
  emit(world, 'route_break', {
    actor: p,
    text: `${p.id} ${w.cut === 'sharp' ? 'plants and breaks' : w.cut === 'round' ? 'rounds his break' : 'speed-cuts'} ${deg} degrees at ${depth.toFixed(1)} yd (${p.route.name || 'route'}): ${b.speedIn.toFixed(1)} yd/s in, ${p.speed.toFixed(1)} yd/s out of the cut.`,
    data: {
      leg: b.leg, angle: r2(w.turn), angleDeg: deg, speedIn: b.speedIn, speedOut: b.speedOut, cut: w.cut, depth,
      depthClass: w.depthClass, retention: r2(ret), plant: r2(w.plantSec), startTick: b.tick,
    },
  });
}

function followRoute(world, p, rr, q) {
  const faceX = q ? q.x : p.x - 10;
  const faceY = q ? q.y : p.y;
  if (rr.hold > 0) {
    rr.hold -= DT;
    rr.phase = 'hold';
    p.state = 'settle';
    stopIntent(p, faceX, faceY);
    if (rr.hold <= 0) rr.hold = 0;
    return;
  }
  // option route: decide while there is still room to set up the chosen break
  if (rr.alts && !rr.opt && rr.i === 0) {
    const bp = rr.alts[0][0];
    const ddx = bp.x - p.x;
    const ddy = bp.y - p.y;
    const need = clamp(brakingDistance(p, p.speed, 0) + 1.5, 2.5, 6);
    if (ddx * ddx + ddy * ddy <= need * need) decideOption(world, p, rr);
  }
  const wps = rr.wps;
  let w = wps[rr.i];
  let dx = w.x - p.x;
  let dy = w.y - p.y;
  let dist = Math.sqrt(dx * dx + dy * dy);
  if (p.speed > rr.peak) rr.peak = p.speed;

  // --- arrival at the waypoint ---
  const along = dx * w.dirX + dy * w.dirY; // yards still to go along the leg (negative = run past it)
  const stopHere = w.vCut <= 0;
  let reached;
  if (stopHere) reached = dist < SHARP_CUT_RADIUS || (dist < 0.9 && p.speed < 0.7) || (along < 0 && p.speed < 2);
  else if (w.lead > 0) reached = along <= w.lead || dist <= w.lead;
  else if (w.turn >= BREAK_MIN_ANGLE) reached = dist < SHARP_CUT_RADIUS || along < 0;
  else reached = dist < WAYPOINT_RADIUS || along < 0;
  if (reached) {
    const leg = rr.i;
    rr.plant = 0;
    rr.arc = false;
    rr.redirect = false;
    rr.carrot = 0;
    if (w.turn >= BREAK_MIN_ANGLE) {
      recordBreak(world, p, rr, w, leg);
      p.state = 'break';
      if (w.lead > 0 || stopHere) announceBreak(world, p, rr, w);
      if (w.lead > 0) {
        rr.arc = true;
        rr.carrot = w.lead + 1;
        rr.vHold = w.vCut;
        rr.phase = 'arc';
      } else if (!stopHere) {
        // the plant: he gathers on the old line (bleeding a little more speed the worse his technique), THEN redirects
        rr.plant = Math.max(1, Math.round(w.plantSec / DT));
        rr.vHold = w.vCut * plantKeep(p, w.depthClass);
        rr.vTurn = w.vCut;
        rr.redirect = true;
        rr.phase = 'plant';
      } else {
        rr.vHold = p.d.maxSpeed;
        rr.phase = 'drive';
      }
    } else {
      closeBreak(world, p, rr);
    }
    rr.i++;
    rr.peak = p.speed;
    if (rr.i >= wps.length) {
      rr.done = true;
      rr.endTick = world.tick;
      rr.phase = 'after';
      if (w.pause > 0) {
        rr.hold = w.pause;
        stopIntent(p, faceX, faceY);
        return;
      }
      afterEnd(world, p, rr, q);
      return;
    }
    if (w.pause > 0) {
      rr.hold = w.pause;
      rr.phase = 'hold';
      p.state = 'settle';
      stopIntent(p, faceX, faceY);
      return;
    }
    w = wps[rr.i];
    dx = w.x - p.x;
    dy = w.y - p.y;
    dist = Math.sqrt(dx * dx + dy * dy);
  }

  if (rr.phase === 'release' && (rr.i > 0 || world.tick - rr.releaseTick >= PRESS_WINDOW_TICKS)) rr.phase = 'stem';

  // --- speed: the leg's pace, braking for what comes at the end of it ---
  const legTop = w.speed * p.d.maxSpeed;
  let v = legTop;
  if (w.vCut < legTop) {
    const early = w.lead > 0 ? w.lead : w.plantSec > 0 ? SHARP_CUT_RADIUS : 0;
    const a = arriveSpeed(p, dist - early > 0 ? dist - early : 0, w.vCut);
    if (a < v) v = a;
  }
  let tx = w.x;
  let ty = w.y;
  if (!stopAt(w) && w.lead <= 0) {
    // aim THROUGH a point he does not stop on, so a small lateral error never forces a last-yard swerve
    tx += w.dirX;
    ty += w.dirY;
  }

  // --- the break in progress ---
  if (rr.plant > 0 && rr.i > 0) {
    // the plant: still on the old line, feet under him, no re-acceleration
    rr.plant--;
    const from = wps[rr.i - 1];
    p.state = 'break';
    rr.phase = 'plant';
    setIntent(p, p.x + from.dirX * 2, p.y + from.dirY * 2, v < rr.vHold ? v : rr.vHold, 'run');
    if (rr.brk >= 0 && p.speed < rr.breaks[rr.brk].minSpeed) rr.breaks[rr.brk].minSpeed = r2(p.speed);
    if (rr.plant === 0 && rr.brk >= 0) announceBreak(world, p, rr, from); // he pushes off on the next tick
    return;
  }
  if (rr.brk >= 0) {
    const cosA = p.speed > 0.5 ? (p.vx * w.dirX + p.vy * w.dirY) / p.speed : 1;
    if (rr.arc && cosA < 0.94 && v > rr.vHold) v = rr.vHold;
    if (rr.redirect) {
      // pushing off: no faster than the cut speed until his momentum has mostly come round (a tight corner)
      if (cosA >= REDIRECT_COS) rr.redirect = false;
      else if (v > rr.vTurn) v = rr.vTurn;
    }
    if (cosA > 0.966) {
      // squared up on the new leg: the break is over
      rr.arc = false;
      closeBreak(world, p, rr);
      p.state = 'route';
      rr.phase = 'stem';
    } else {
      p.state = 'break';
      rr.phase = rr.arc ? 'arc' : 'drive';
    }
  } else if (rr.phase !== 'release') {
    p.state = 'route';
    rr.phase = 'stem';
  }
  if (rr.brk >= 0) {
    const b = rr.breaks[rr.brk];
    if (p.speed < b.minSpeed) b.minSpeed = r2(p.speed);
  }

  // --- where to steer ---
  if (rr.carrot > 0 && rr.i > 0) {
    // arc following: a point `carrot` yards ahead of him on the new leg
    const from = wps[rr.i - 1];
    const u = (p.x - from.x) * w.dirX + (p.y - from.y) * w.dirY;
    const c = (u > 0 ? u : 0) + rr.carrot;
    if (c >= w.len - 0.05) {
      rr.carrot = 0;
    } else {
      tx = from.x + w.dirX * c;
      ty = from.y + w.dirY * c;
    }
  } else if (rr.i === 0) {
    if (rr.phase === 'release') {
      if (p.role === 'route' && pressContest(world, p, rr, w)) {
        p.state = 'route';
        return;
      }
    }
    if ((rr.leanX !== 0 || rr.leanY !== 0) && dist > 3.5) {
      // stem lean: bow the vertical stem toward the declared side, back on the line by the break
      const u = (p.x - p.homeX) * w.dirX + (p.y - p.homeY) * w.dirY;
      const c = clamp(u + 3, 0, w.len);
      const bow = Math.sin((PI * c) / w.len);
      tx = p.homeX + w.dirX * c + rr.leanX * bow;
      ty = p.homeY + w.dirY * c + rr.leanY * bow;
    }
  }

  if (stopAt(w) && rr.carrot <= 0) arriveIntent(p, tx, ty, v, 'run', faceX, faceY);
  else setIntent(p, tx, ty, v, 'run');
}

// ---------------------------------------------------------------------------------------------------------------------
// After the route: continue / settle / stop / block
// ---------------------------------------------------------------------------------------------------------------------

// Open grass: where perceived defenders inside SETTLE_RADIUS push him, held within maxDrift of the anchor (ax, ay).
// Writes GRASS { x, y, push (0 = nobody near) }.
function findGrass(world, p, ax, ay, maxDrift) {
  const players = world.players;
  let fx = 0;
  let fy = 0;
  for (let j = OFFENSE_COUNT; j < players.length; j++) {
    const dfn = players[j];
    if (!dfn || dfn.state === 'down') continue;
    observe(world, p.idx, j, OBS);
    const dx = p.x - OBS.x;
    const dy = p.y - OBS.y;
    const dd = Math.sqrt(dx * dx + dy * dy);
    if (dd >= SETTLE_RADIUS || dd < 1e-6) continue;
    const wgt = (SETTLE_RADIUS - dd) / SETTLE_RADIUS;
    fx += (dx / dd) * wgt * 0.5; // slide sideways into the window rather than drift up or down the field
    fy += (dy / dd) * wgt;
  }
  const push = Math.sqrt(fx * fx + fy * fy);
  let gx = p.x;
  let gy = p.y;
  if (push > 0.12) {
    gx = p.x + (fx / push) * 2;
    gy = p.y + (fy / push) * 2;
  }
  // stay near where the quarterback expects him
  const ex = gx - ax;
  const ey = gy - ay;
  const el = Math.sqrt(ex * ex + ey * ey);
  if (el > maxDrift) {
    gx = ax + (ex / el) * maxDrift;
    gy = ay + (ey / el) * maxDrift;
  }
  // ... and never back toward the line: a receiver who has sat down slides along his depth into the window (or a step
  // deeper); he does not give the yards of his route back by retreating from a defender who is dropping over him
  if (gx < ax - SETTLE_BACK_MAX) gx = ax - SETTLE_BACK_MAX;
  GRASS.x = clamp(gx, 1.5, FIELD.LENGTH - 1.5);
  GRASS.y = clamp(gy, 1.5, FIELD.WIDTH - 1.5);
  GRASS.push = push > 0.12 ? push : 0;
  return GRASS;
}

function settle(world, p, rr, q, maxDrift) {
  const faceX = q ? q.x : p.x - 10;
  const faceY = q ? q.y : p.y;
  if ((world.tick + p.idx) % 4 === 0 || rr.gp < 0) {
    findGrass(world, p, rr.sx, rr.sy, maxDrift);
    rr.gx = GRASS.x;
    rr.gy = GRASS.y;
    rr.gp = GRASS.push;
  }
  p.state = 'settle';
  // The quarterback has started his throwing motion at him (he is facing the passer and sees the arm come up): a
  // receiver who has sat down stops sliding and gives him a still target instead of drifting out from under the ball.
  const qs = world.qb;
  if (qs && qs.committed && qs.targetIdx === p.idx && !qs.throwaway) {
    stopIntent(p, faceX, faceY);
    return;
  }
  const dx = rr.gx - p.x;
  const dy = rr.gy - p.y;
  if (rr.gp <= 0 || dx * dx + dy * dy < 0.04) {
    stopIntent(p, faceX, faceY);
    return;
  }
  const pace = p.d.maxSpeed * clamp(0.25 + rr.gp, 0.25, 0.6);
  arriveIntent(p, rr.gx, rr.gy, pace, 'shuffle', faceX, faceY);
}

// Stalk block: get between the nearest perceived defender and the runner (carrier may be null: the man nearest me).
function blockFor(world, p, rr, runner) {
  const players = world.players;
  p.state = 'block';
  rr.phase = 'block';
  if (rr.blk < 0 || (world.tick + p.idx) % 6 === 0) {
    let best = -1;
    let bestScore = Infinity;
    for (let j = OFFENSE_COUNT; j < players.length; j++) {
      const dfn = players[j];
      if (!dfn || dfn.state === 'down') continue;
      observe(world, p.idx, j, OBS);
      const mx = OBS.x - p.x;
      const my = OBS.y - p.y;
      const dm = Math.sqrt(mx * mx + my * my);
      let score = dm;
      if (runner) {
        const cx = OBS.x - runner.x;
        const cy = OBS.y - runner.y;
        const dc = Math.sqrt(cx * cx + cy * cy);
        if (dc > BLOCK_RANGE) continue;
        score = dc + 0.6 * dm;
      } else if (dm > 10) continue;
      if (score < bestScore) {
        bestScore = score;
        best = j;
      }
    }
    rr.blk = best;
  }
  if (rr.blk < 0) {
    if (runner) {
      // nobody to block: trail the play
      const tx = runner.x - 3;
      const ty = runner.y + (p.y >= runner.y ? 3 : -3);
      const dx = tx - p.x;
      const dy = ty - p.y;
      if (dx * dx + dy * dy < 4) stopIntent(p, runner.x, runner.y);
      else setIntent(p, tx, ty, p.d.maxSpeed * 0.85, 'run');
    } else {
      stopIntent(p);
    }
    return;
  }
  observe(world, p.idx, rr.blk, OBS);
  const ex = OBS.x + OBS.vx * OBS.age;
  const ey = OBS.y + OBS.vy * OBS.age;
  let ux = runner ? runner.x - ex : p.x - ex;
  let uy = runner ? runner.y - ey : p.y - ey;
  const ul = Math.sqrt(ux * ux + uy * uy);
  if (ul > 1e-6) {
    ux /= ul;
    uy /= ul;
  }
  const off = ul < 1.2 ? ul * 0.5 : 1.0;
  const tx = ex + ux * off;
  const ty = ey + uy * off;
  const dx = tx - p.x;
  const dy = ty - p.y;
  const dd = Math.sqrt(dx * dx + dy * dy);
  if (dd < 1.2) arriveIntent(p, tx, ty, p.d.maxSpeed * 0.7, 'shuffle', ex, ey);
  else setIntent(p, tx, ty, arriveSpeed(p, dd, p.d.maxSpeed * 0.45), 'run');
}

function afterEnd(world, p, rr, q) {
  const after = afterEndOf(p);
  const wps = rr.wps;
  const last = wps[wps.length - 1];
  rr.phase = 'after';
  if (rr.hold > 0) {
    rr.hold -= DT;
    if (rr.hold < 0) rr.hold = 0;
    p.state = 'settle';
    stopIntent(p, q ? q.x : p.x - 10, q ? q.y : p.y);
    return;
  }
  if (after === 'continue') {
    // keep running along the last leg until the field runs out
    let tx = p.x + last.dirX * 10;
    let ty = p.y + last.dirY * 10;
    tx = clamp(tx, 1.5, FIELD.LENGTH - 1.5);
    ty = clamp(ty, 1.5, FIELD.WIDTH - 1.5);
    const room = Math.sqrt((tx - p.x) * (tx - p.x) + (ty - p.y) * (ty - p.y));
    if (rr.brk >= 0) closeBreak(world, p, rr);
    p.state = 'route';
    if (room < 1.5) stopIntent(p, q ? q.x : p.x - 10, q ? q.y : p.y);
    else setIntent(p, tx, ty, Math.min(last.speed * p.d.maxSpeed, arriveSpeed(p, room, 0)), 'run');
    return;
  }
  if (!rr.anchored) {
    rr.anchored = true;
    rr.sx = last.x;
    rr.sy = last.y;
    rr.gp = -1;
  }
  const dx = last.x - p.x;
  const dy = last.y - p.y;
  const dd = dx * dx + dy * dy;
  if (after === 'block') {
    if (dd > 4 && rr.blk < 0 && world.tick - rr.endTick < 30) {
      arriveIntent(p, last.x, last.y, p.d.maxSpeed * 0.7, 'run');
      p.state = 'block';
      return;
    }
    blockFor(world, p, rr, null);
    rr.phase = 'after';
    return;
  }
  if (after === 'stop') {
    p.state = 'settle';
    if (dd < 0.09) stopIntent(p, q ? q.x : p.x - 10, q ? q.y : p.y);
    else arriveIntent(p, last.x, last.y, p.d.maxSpeed * 0.6, 'run', q ? q.x : p.x - 10, q ? q.y : p.y);
    return;
  }
  // settle: first get to the spot, then find grass around it
  if (dd > 1.5 && world.tick - rr.endTick < 45) {
    p.state = 'settle';
    arriveIntent(p, last.x, last.y, p.d.maxSpeed * 0.6, 'run', q ? q.x : p.x - 10, q ? q.y : p.y);
    return;
  }
  settle(world, p, rr, q, SETTLE_MAX_DRIFT);
}

// ---------------------------------------------------------------------------------------------------------------------
// Scramble drill
// ---------------------------------------------------------------------------------------------------------------------

// Returns true when it took the player over this tick.
function scrambleDrill(world, p, rr, q) {
  if (rr.scr === 0) {
    // he has to see the quarterback break the pocket first
    rr.scr = 1;
    rr.scrTick = world.tick + reactionTicks(p) + secondsToTicks(0.3 * p.d.recognitionTime);
  }
  if (rr.scr === 1) {
    if (world.tick < rr.scrTick) return false;
    rr.scr = 2;
    rr.plant = 0;
    rr.arc = false;
    rr.redirect = false;
    rr.carrot = 0;
    closeBreak(world, p, rr);
    rr.scrDir = q.vy > 0.5 ? 1 : q.vy < -0.5 ? -1 : q.y >= world.ballY ? 1 : -1;
    const depth = p.x - world.losX;
    if (depth > SCRAMBLE_DEEP) {
      // deep: come back toward the quarterback's side
      rr.sx = Math.max(world.losX + 9, p.x - 7);
      rr.sy = p.y + clamp(q.y + rr.scrDir * 4 - p.y, -4, 4);
    } else {
      // intermediate: slide with him at this depth
      rr.sx = Math.max(p.x, world.losX + 3);
      rr.sy = p.y + rr.scrDir * 6;
    }
    rr.sx = clamp(rr.sx, 1.5, FIELD.LENGTH - 1.5);
    rr.sy = clamp(rr.sy, 2, FIELD.WIDTH - 2);
    rr.anchored = true;
    rr.gp = -1;
  }
  rr.phase = 'scramble';
  if (q.x > world.losX + 0.5) {
    // the quarterback is a runner now: block for him
    blockFor(world, p, rr, q);
    rr.phase = 'scramble';
    return true;
  }
  p.state = 'scramble_drill';
  const depth = p.x - world.losX;
  if (depth < SCRAMBLE_SHALLOW && rr.sx - world.losX < SCRAMBLE_SHALLOW + 0.5) {
    // shallow: run with the quarterback, a few yards ahead of him to the side he is rolling to
    const dir = q.vy > 0.5 ? 1 : q.vy < -0.5 ? -1 : rr.scrDir;
    rr.sx = Math.max(world.losX + 3, p.x);
    rr.sy = clamp(q.y + dir * 6, 2, FIELD.WIDTH - 2);
  }
  const dx = rr.sx - p.x;
  const dy = rr.sy - p.y;
  const dd = Math.sqrt(dx * dx + dy * dy);
  if (dd > 2) {
    setIntent(p, rr.sx, rr.sy, Math.min(p.d.maxSpeed * 0.92, arriveSpeed(p, dd, p.d.maxSpeed * 0.3)), 'run');
    rr.gp = -1;
    return true;
  }
  settle(world, p, rr, q, 3);
  p.state = 'scramble_drill';
  return true;
}

// ---------------------------------------------------------------------------------------------------------------------
// The ball in the air
// ---------------------------------------------------------------------------------------------------------------------

// The receiver the ball is coming down to goes and gets it: from HIS delayed view of the flight (ballObservation +
// predictLanding - never the passer's private aim point). Returns true when he is playing the ball this tick.
function trackBall(world, p, rr) {
  if (!releasePerceived(world, p.idx)) return false;
  ballObservation(world, p.idx, BOBS);
  if (!BOBS.released) return false;
  predictLanding(BOBS, world.P, 1.4, LAND);
  // a throwaway / a ball sailing out of play is nobody's
  if (LAND.x < -1 || LAND.x > FIELD.LENGTH + 1 || LAND.y < -1 || LAND.y > FIELD.WIDTH + 1) return false;
  const dx = LAND.x - p.x;
  const dy = LAND.y - p.y;
  const dist = Math.sqrt(dx * dx + dy * dy);
  if (dist > TRACK_BALL_RANGE) return false;
  // is it his ball? The nearest route runner to the landing point goes; anybody else only if it lands in his lap.
  if (dist > 2.5) {
    const players = world.players;
    for (let k = 0; k < OFFENSE_COUNT; k++) {
      if (k === p.idx) continue;
      const m = players[k];
      const mr = m.brain.rr;
      if (!mr || !mr.released || m.state === 'down') continue;
      const mx = LAND.x - m.x;
      const my = LAND.y - m.y;
      const md = Math.sqrt(mx * mx + my * my);
      if (md < dist - 1e-9 || (md <= dist + 1e-9 && k < p.idx)) return false;
    }
  }
  if (!rr.tracking) {
    rr.tracking = true;
    rr.plant = 0;
    rr.arc = false;
    rr.redirect = false;
    rr.carrot = 0;
    closeBreak(world, p, rr);
  }
  rr.phase = 'track';
  p.state = 'track_ball';
  const tx = clamp(LAND.x, 0.4, FIELD.LENGTH - 0.4);
  const ty = clamp(LAND.y, 0.4, FIELD.WIDTH - 0.4);
  const tRem = LAND.t - BOBS.age; // seconds until it comes down, as far as he can tell
  if (dist < 0.4) {
    stopIntent(p, BOBS.x, BOBS.y);
    return true;
  }
  const vm = p.d.maxSpeed;
  const need = dist / (tRem > 0.05 ? tRem : 0.05);
  if (need >= vm * 0.95) {
    // late: flat out through the catch point (this is also the work back to an underthrown ball)
    setIntent(p, tx + (dx / dist) * 1.5, ty + (dy / dist) * 1.5, vm, 'run');
  } else if (need > 2.5) {
    // on time: keep the stride that meets the ball at the catch point and run through the catch (aiming a stride
    // beyond it, so the last yard is not a swerve onto the exact spot)
    setIntent(p, tx + (dx / dist) * 1.5, ty + (dy / dist) * 1.5, Math.min(vm, need * 1.05), 'run');
  } else {
    // early: get to the spot under control and square up to the ball
    arriveIntent(p, tx, ty, Math.max(need * 1.3, 0.35 * vm), 'run', BOBS.x, BOBS.y);
  }
  return true;
}

// ---------------------------------------------------------------------------------------------------------------------
// update
// ---------------------------------------------------------------------------------------------------------------------

function runRoute(world, p, rr, q) {
  if (!rr.released && !tryRelease(world, p, rr)) return;
  if (world.ball.state === 'air') {
    if (trackBall(world, p, rr)) return;
  }
  if (rr.tracking) {
    rr.tracking = false;
    rr.gp = -1;
  }
  if (q && world.qb.scramble && world.ball.state === 'held' && world.ball.carrier === q.idx) {
    if (scrambleDrill(world, p, rr, q)) return;
  }
  if (rr.done) {
    afterEnd(world, p, rr, q);
    return;
  }
  followRoute(world, p, rr, q);
}

/** Engine step 3. */
export function update(world) {
  const phase = world.phase;
  const players = world.players;
  if (phase === 'presnap') {
    for (let i = 0; i < OFFENSE_COUNT; i++) if (players[i].motion) runMotion(world, players[i]);
    return;
  }
  if (phase === 'return' || phase === 'dead') return;
  const carrier = world.ball.state === 'held' ? world.ball.carrier : -1;
  const q = qbOf(world);
  for (let i = 0; i < OFFENSE_COUNT; i++) {
    const p = players[i];
    const rr = p.brain.rr;
    if (!rr || i === carrier || p.state === 'down') continue;
    if (phase === 'after_catch') {
      // a teammate has the ball: every route runner turns into a blocker (or trails the play)
      const runner = carrier >= 0 && carrier < OFFENSE_COUNT ? players[carrier] : null;
      if (rr.released || p.engagedWith < 0) blockFor(world, p, rr, runner);
      continue;
    }
    if (p.engagedWith >= 0 && !rr.released) continue;
    runRoute(world, p, rr, q);
  }
}
