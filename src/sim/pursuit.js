// Pursuit and tackling (SPEC section 9): everybody chasing the ball carrier, and the contact that ends the play.
//
// Engine contract (docs/SUBSYSTEMS.md 7.10):
//   init(world)             once after createWorld.
//   update(world)           engine step 4 (last defense brain) in 'after_catch' / 'return', and in 'live' while
//                           world.qb.scramble. Owns the intent / state / brain.pu of every free player on the team
//                           WITHOUT the ball (all eleven offensive players after an interception). On a return it
//                           also gives the returner's otherwise unowned team-mates a simple stalk block.
//   resolveTackles(world)   engine step 8, every tick. Contact between the carrier and the opponents in reach.
//                           NOT the sack: a quarterback holding the ball BEHIND the line in 'live' is linePlay's.
//
// Pursuit model (update / pursuitAngle) - perception only (perception.observe: reaction-delayed carrier state):
//   * conversion delay   a player starts to pursue one reaction time after the carrier got the ball (longer when the
//                        carrier was outside his field of view; only KEYED_DELAY_FRAC of it for a man who was already
//                        playing him - breaking on the ball, or his own man); until then he keeps doing what he was.
//   * anticipation       he expects a carrier who is still getting going to be at speed by the time he arrives (a
//                        better pursuer expects more of it), bends a sideways-running carrier's course toward the goal
//                        line, and allows for his own start (an accel-aware intercept: a standing start costs time).
//   * cut-off            with no intercept left but still on the goal side he mirrors the carrier laterally and holds
//                        his depth instead of running at a spot the carrier has already passed.
//   * tracking           inside TRACK_RANGE a converted pursuer follows the carrier with half his reaction delay
//                        (still a delayed perception sample: continuous tracking is quicker than a fresh reaction).
//   * angle quality      aim = believed position + lead x (intercept point - believed position), lead from
//                        d.pursuitAngleSkill (pur / awr). A poor pursuer aims too directly at the man and trails him.
//   * leverage           'force'  the widest near pursuer on the side the carrier is working to: stays on his outside
//                                 shoulder and squeezes him back inside;
//                        'inside_out'  everybody else: stays on his own side of the carrier (no crossing his face, so
//                                 no cutback lane behind the pursuit);
//                        'last'   the deepest defender between the carrier and the goal line, while a team-mate
//                                 is nearer the ball: keeps a cushion on the goal side and closes under control
//                                 (prevent the touchdown, not the big hit);
//                        'chase'  the carrier is already past him: flat out at the intercept point.
//   * break down         with the carrier coming straight at him he gathers himself inside a break-down distance
//                        (earlier for a good pursuer) so that he arrives under control; a carrier angling away is
//                        an angle tackle at full speed. Arriving too fast is punished
//                        by the tackle model below.
//
// Tackle model (resolveTackles / tackleProbability) - true positions: contact is physical.
//   An attempt happens when a free opponent has the carrier inside his tackle range AND either the bodies are about
//   to meet or he is as close as he is going to get (no longer closing); a pursuer who is losing ground may dive up
//   to DIVE_FRAC x range once the carrier is getting away from him, or once he has been stuck a step behind without
//   gaining for DIVE_STALL_SEC. The probability is a logistic (squashed between TACKLE_PROB_MIN and _MAX) of
//     skill (tackleSkill / openFieldTackle - both carry the tackleDifficulty exponent from derive) against the
//     carrier's better answer (elusiveness x lateral motion x speed, or breakTackle x speed), approach angle (head-on /
//     side arm tackle / from behind), relative momentum (mass x speed, hitPower) on frontal hits, tackler control
//     (speed above his control speed shrinks his adjusted reach against a carrier moving across him), how deep into
//     his reach the carrier is, fatigue of both, the carrier's balance, how long ago he caught the ball (hit as he
//     catches it he is easier to get down: CATCH_HIT_SEC), and help (every other defender at the ball raises it
//     sharply).
//   ONE world.rng draw per attempt, logged with the probability. Outcomes:
//     tackle         wrap-up as an inelastic collision: both bodies take the momentum-weighted velocity and the
//                    carrier goes to the ground over FALL_SEC, so a heavy runner falls forward and a big hit stops
//                    him cold or drives him back. The whistle (endPlay 'tackle') comes at the spot where he is down;
//                    sliding over the sideline or the goal line on the way is ruled by the engine.
//     broken_tackle  the carrier loses speed and balance (player.balance - carrier.js runs slower until it is back -
//                    and a very short stun) and the tackler is thrown off to the side and on the ground (stun) for a
//                    second or more.
//     missed_tackle  the tackler overruns the play (stun while he recovers), the carrier barely slows.
//   A carrier in state 'slide' (a quarterback giving himself up, carrier.js) is down at once at that spot.
//
// Simplifications (see DECISIONS.md): no fumbles; the dead-ball spot is where the carrier physically goes down (no
// separate forward-progress ruling); stalk blocks exist only for a returner's team-mates (the offense after a catch
// belongs to routeRunner).

import { DT, FIELD, OFFENSE_COUNT, yardLineLabel } from '../core/constants.js';
import { intercept } from '../core/vec.js';
import { rngNext } from '../core/rng.js';
import { setIntent, arriveIntent, applyImpulse, pushPlayer, driveAccel } from './kinematics.js';
import { observe, observeAt, canSee, reactionTicks } from './perception.js';
import { emit, endPlay } from './events.js';

/** Fraction of top speed a pursuer plans his intercept with. */
export const PURSUIT_SPEED_FRAC = 0.9;
/** Extra conversion delay (s) for a player who was not looking at the carrier when he got the ball. */
export const UNSEEN_DELAY_SEC = 0.2;
/** Share of his reaction time a defender needs when he was already playing the man who got the ball. */
export const KEYED_DELAY_FRAC = 0.35;
/** ... and never fewer than this many ticks (0.117 s: below it nobody reacts to anything). */
export const KEYED_MIN_TICKS = 7;
/** Lead fraction = LEAD_BASE + LEAD_GAIN x pursuitAngleSkill (capped at 1). */
export const LEAD_BASE = 0;
export const LEAD_GAIN = 1.1;
/** Cap on the lead fraction (over-leading invites the cutback). */
export const LEAD_MAX = 1;
/** The 'last' defender must be at least this far (yd) on the goal side of the carrier. */
export const LAST_MIN_DEPTH = 3;
/** Largest cushion (yd) the last defender keeps on the goal side of the meeting point. */
export const LAST_MAX_CUSHION = 6;
/** The last defender keeps his cushion only while he would still be this many yards on the goal side of the runner after crossing to his lane. */
export const LAST_OUTFLANK_MARGIN = 2;
/** An attempt is forced once the carrier is inside this fraction of the tackle range (or the bodies meet). */
export const WRAP_FRAC = 0.72;
/** A pursuer who is not gaining may dive at a carrier within this multiple of his tackle range. */
export const DIVE_FRAC = 1.8;
/** Other defenders within this distance (yd) of the carrier make it a gang tackle. */
export const GANG_RADIUS = 1.7;
/** With no other defender within this distance (yd) of the carrier it is an open-field tackle. */
export const OPEN_FIELD_RADIUS = 3;
/** Seconds from the wrap-up to the whistle. */
export const FALL_SEC = 0.3;
/** Seconds for a carrier's balance to recover fully after a broken tackle. */
export const BALANCE_RECOVER_SEC = 1.5;
/** Bounds of the tackle probability (never certain, never hopeless). */
export const TACKLE_PROB_MIN = 0.22;
export const TACKLE_PROB_MAX = 0.975;
export const TACKLE_PROB_MAX_GANG = 0.996;

const DIVE_OPENING_SPEED = 1; // yd/s the gap must be growing at before a pursuer out of reach leaves his feet
const DIVE_CARRIER_SPEED_FRAC = 0.85; // ... with the carrier at this share of the pursuer's top speed (he is gone)
const CATCH_HIT_SEC = 0.6; // s after the catch during which the receiver is easier to get down (fades linearly)
const CATCH_HIT_BONUS = 0.5; // logit bonus at the instant of the catch
const DIVE_STALL_CLOSING = 0.6; // yd/s: gaining less than this on a carrier just out of reach is "stuck behind him"
const DIVE_STALL_SEC = 0.3; // ... and after this long of it he dives
const DIVE_CROSSING_SPEED = 4.5; // ... or moving across the pursuer at this relative speed (yd/s)
const TRACK_RANGE = 10; // yd: inside this a converted pursuer is locked onto the carrier ...
const TRACK_DELAY_FRAC = 0.5; // ... and follows him with this share of his reaction delay (continuous tracking)
const COMMON_DELAY_TICKS = 15; // the "team picture" of the carrier used to hand out leverage roles (0.25 s old)
const MAX_INTERCEPT_SEC = 6;
const BEND_FWD = 0.85; // a carrier with less than this share of his speed going upfield is expected to turn up
const CUTOFF_DEPTH = 1; // yd on the goal side of the carrier's expected spot a cut-off pursuer aims for
const ANTICIPATE_SPEED = 8.2; // yd/s a pursuer expects any ball carrier to reach (generic)
const ANTICIPATE_ACCEL = 4.5; // yd/s^2 he expects a carrier to gain (generic)
const ANTICIPATE_GOAL_SHARE = 0.7; // share of the missing speed he expects to appear straight toward the goal line
const START_LAG_K = 0.75; // share of (top speed - useful speed) / drive acceleration lost getting up to speed
const LOGIT_BASE = 0.9;
const K_SKILL = 7.3;
const K_ANSWER = 6; // logit per unit of the carrier's (scaled) elusiveness / power answer
const K_MOMENTUM = 0.7;
const ANSWER_SCALE = 0.8; // equal ratings on both sides come out about even before geometry
const K_GANG = 1.6;
const K_ANGLE = 3.0; // logit lost by a pursuer with no feel for angles against a carrier crossing his face at 5 yd/s
const FALL_SPEED_CAP = 7;
const SHED_SPEED = 2.5; // yd/s sideways a tackler is thrown off the carrier's path when the tackle is broken
const SHED_PUSH = 0.1; // yd the tackler is moved off the runner's hip on the tick of the broken tackle (the rest is velocity)

const OBS = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };
const REF = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };
const HIT = { ok: false, t: 0, x: 0, y: 0 };
const PT = { x: 0, y: 0, t: 0, ok: false, speed: 0, role: '', lead: 0, breakdown: false, cx: 0, cy: 0, dist: 0 };
const TP = {
  prob: 0, dist: 0, reachFrac: 0, closingSpeed: 0, angleDeg: 0, cosA: 0, lateral: 0, control: 0, helpers: 0,
  openField: false, momentumRatio: 0, evade: 0, power: 0, skill: 0, missShare: 0, kind: 'wrap',
};
const ROLE = new Int8Array(32); // 0 inside_out, 1 force, 2 last
const ROLES = { last: -1, force: -1, side: 0, nearest: -1 };
const CLAIM = new Int8Array(32);

function r2(v) {
  const r = Math.round(v * 100) / 100;
  return r === 0 || r !== r ? 0 : r;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Most depth (yd) a cut-off pursuer keeps over the runner's projected spot. */
export const CUTOFF_MAX_HOLD = 8;
/** A quarterback seen this far outside the ball's lateral spot (yd) and moving has left the pocket ... */
export const LEFT_POCKET_WIDE = 7;
/** ... but nobody reads a dropback as a scramble before this (s after the snap). */
export const LEFT_POCKET_AFTER_SEC = 1.0;

/** Index of the player who holds the ball, or -1. */
export function carrierIdx(world) {
  const b = world.ball;
  return b.state === 'held' && b.carrier >= 0 ? b.carrier : -1;
}

function goalDir(idx) {
  return idx < OFFENSE_COUNT ? 1 : -1;
}

function isFree(p) {
  return p.state !== 'down' && !(p.stun > 0) && !(p.engagedWith >= 0);
}

/**
 * Where `pursuerIdx` would meet `targetIdx` on a perfect intercept course, from his reaction-delayed view of the
 * target. out = { x, y, t, ok } (falls back to the target's believed position when he cannot be caught).
 */
export function pursuitPoint(world, pursuerIdx, targetIdx, out) {
  const o = out || {};
  const p = world.players[pursuerIdx];
  observe(world, pursuerIdx, targetIdx, OBS);
  const tx = OBS.x + OBS.vx * OBS.age;
  const ty = OBS.y + OBS.vy * OBS.age;
  intercept(p.x, p.y, p.d.maxSpeed * PURSUIT_SPEED_FRAC, tx, ty, OBS.vx, OBS.vy, HIT);
  if (HIT.ok && HIT.t < MAX_INTERCEPT_SEC) {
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

// Leverage roles for the team chasing carrier `ci`, from the picture everybody shares (the carrier as he was
// COMMON_DELAY_TICKS ago) and the pursuers' own positions (team-mates are known). Fills ROLE[] and ROLES.
function assignRoles(world, ci) {
  const players = world.players;
  const dir = goalDir(ci);
  const from = ci < OFFENSE_COUNT ? OFFENSE_COUNT : 0;
  const to = ci < OFFENSE_COUNT ? players.length : OFFENSE_COUNT;
  observeAt(world, ci, COMMON_DELAY_TICKS, REF);
  const rx = REF.x + REF.vx * REF.age;
  const ry = REF.y + REF.vy * REF.age;
  // the side the carrier is working to: his lateral movement, else the nearer sideline
  let side;
  if (REF.vy > 1.5) side = 1;
  else if (REF.vy < -1.5) side = -1;
  else side = ry > FIELD.CENTER_Y ? 1 : -1;
  let last = -1;
  let lastDepth = LAST_MIN_DEPTH;
  let force = -1;
  let forceD = Infinity;
  let nearest = -1;
  let nearestD = Infinity;
  for (let i = from; i < to; i++) {
    ROLE[i] = 0;
    const p = players[i];
    if (!isFree(p)) continue;
    const depth = (p.x - rx) * dir;
    if (depth > lastDepth) {
      lastDepth = depth;
      last = i;
    }
    const nd = (p.x - rx) * (p.x - rx) + (p.y - ry) * (p.y - ry);
    if (nd < nearestD) {
      nearestD = nd;
      nearest = i;
    }
  }
  ROLES.nearest = nearest;
  const toSideline = side > 0 ? FIELD.WIDTH - ry : ry;
  if (toSideline > 3) {
    for (let i = from; i < to; i++) {
      if (i === last) continue;
      const p = players[i];
      if (!isFree(p)) continue;
      const wide = (p.y - ry) * side;
      const depth = (p.x - rx) * dir;
      if (wide < 0.5 || depth < -4) continue;
      const dx = p.x - rx;
      const dy = p.y - ry;
      const d = dx * dx + dy * dy;
      if (d < forceD) {
        forceD = d;
        force = i;
      }
    }
  }
  if (last >= 0) ROLE[last] = 2;
  if (force >= 0) ROLE[force] = 1;
  ROLES.last = last;
  ROLES.force = force;
  ROLES.side = side;
}

// Intercept of a target at (cx, cy) moving at (cvx, cvy) by pursuer p, allowing for the time he needs to get up to
// speed in that direction: a man standing still (or running the other way) cannot take the angle his top speed
// alone would allow, so the solution is found for the target as it will be `lag` seconds from now, where lag is the
// time he loses accelerating (two passes: the direction of the run decides how much of his momentum is useful).
// Fills HIT (t includes the lag). Returns HIT.ok && t < MAX_INTERCEPT_SEC.
function interceptFromHere(p, cx, cy, cvx, cvy) {
  const v = p.d.maxSpeed * PURSUIT_SPEED_FRAC;
  const a0 = driveAccel(p);
  intercept(p.x, p.y, v, cx, cy, cvx, cvy, HIT);
  let lag = 0;
  for (let k = 0; k < 2; k++) {
    const dx = HIT.x - p.x;
    const dy = HIT.y - p.y;
    const l = Math.sqrt(dx * dx + dy * dy);
    const along = l > 1e-6 ? (p.vx * dx + p.vy * dy) / l : p.speed;
    lag = a0 > 0 ? (START_LAG_K * (v - along)) / a0 : 0;
    if (lag < 0) lag = 0;
    else if (lag > 1.2) lag = 1.2;
    intercept(p.x, p.y, v, cx + cvx * lag, cy + cvy * lag, cvx, cvy, HIT);
    if (!HIT.ok) return false;
  }
  HIT.t += lag;
  return HIT.t < MAX_INTERCEPT_SEC;
}

// The pursuit solution of player i against carrier ci, given ROLE[] (assignRoles). Fills `o`.
function solve(world, i, ci, o) {
  const p = world.players[i];
  const d = p.d;
  const dir = goalDir(ci);
  observe(world, i, ci, OBS);
  // locked onto a man at close quarters he tracks him continuously: the lag is a fraction of a fresh reaction
  const ndx = OBS.x - p.x;
  const ndy = OBS.y - p.y;
  if (ndx * ndx + ndy * ndy < TRACK_RANGE * TRACK_RANGE && OBS.ticks > 2) {
    let k = Math.round(OBS.ticks * TRACK_DELAY_FRAC);
    if (k < 2) k = 2;
    observeAt(world, ci, k, OBS);
  }
  let cvx = OBS.vx;
  let cvy = OBS.vy;
  const cx = OBS.x + cvx * OBS.age;
  const cy = OBS.y + cvy * OBS.age;
  const vmax = d.maxSpeed;
  const q = clamp(d.pursuitAngleSkill, 0, 1);
  // anticipation: a man with the ball who is not yet up to speed is about to be, and he is going to the goal line.
  // A good pursuer plans for the runner he will be chasing (generic speed, not the carrier's ratings); a poor one
  // takes his angle on what he sees now and ends up behind the play.
  // (Only as far as the carrier can get going in the time this pursuer needs to reach him: a man standing with the
  // ball six yards away is attacked, not escorted.)
  const seen = Math.sqrt(cvx * cvx + cvy * cvy);
  const rdx = cx - p.x;
  const rdy = cy - p.y;
  const reachT = Math.sqrt(rdx * rdx + rdy * rdy) / (vmax > 1 ? vmax : 1);
  let expect = ANTICIPATE_SPEED * (0.55 + 0.45 * q);
  if (expect > seen + ANTICIPATE_ACCEL * reachT) expect = seen + ANTICIPATE_ACCEL * reachT;
  if (seen < expect) {
    const add = (expect - seen) * ANTICIPATE_GOAL_SHARE;
    cvx += dir * add;
    if (seen > 0.5) {
      const k = ((expect - seen) * (1 - ANTICIPATE_GOAL_SHARE)) / seen;
      cvx += OBS.vx * k;
      cvy += OBS.vy * k;
    }
  }
  const lead = clamp(LEAD_BASE + LEAD_GAIN * q, 0, LEAD_MAX);
  const ddx = cx - p.x;
  const ddy = cy - p.y;
  const dist = Math.sqrt(ddx * ddx + ddy * ddy);
  // ... and a man running across the field with the ball is going to turn it up: bend his course toward the goal
  const est = Math.sqrt(cvx * cvx + cvy * cvy);
  if (est > 1) {
    const fwd = (dir * cvx) / est;
    if (fwd < BEND_FWD) {
      // the share of his speed expected upfield moves from what is seen toward BEND_FWD (further for a better
      // pursuer); the rest stays on the side he is running to
      const f2 = fwd + (BEND_FWD - fwd) * (0.5 + 0.5 * q);
      const lat = Math.sqrt(1 - f2 * f2);
      cvx = dir * est * f2;
      cvy = cvy >= 0 ? est * lat : -est * lat;
    }
  }
  const ok = interceptFromHere(p, cx, cy, cvx, cvy);
  let ax;
  let ay;
  if (ok) {
    ax = cx + (HIT.x - cx) * lead;
    ay = cy + (HIT.y - cy) * lead;
  } else if ((p.x - cx) * dir > -0.5) {
    // cannot run him down on this course but still has him in front: cut him off - mirror him across the field and
    // hold the depth instead of running downhill behind the play (he has to come upfield through this man)
    const tm = clamp(Math.abs(p.y - cy) / vmax, 0.3, 1.5);
    ax = cx + cvx * tm + dir * CUTOFF_DEPTH;
    const deeper = (p.x - ax) * dir; // how far he already is on the goal side of that spot
    if (deeper > 0.5) {
      // hold the depth he has - but only a bounded cushion of it: a safety 30 yd behind a short catch comes
      // downhill to min(8, 0.3 x distance) over the runner instead of guarding grass
      const hold = Math.min(CUTOFF_MAX_HOLD, 0.3 * dist);
      ax = deeper > hold ? ax + dir * hold : p.x - dir * 0.5;
    }
    ay = cy + cvy * tm;
  } else {
    // cannot catch him on this course: a short lead on the tail chase (he may cut back or be slowed by someone else)
    const tl = 0.4 + 0.8 * q;
    ax = cx + cvx * tl;
    ay = cy + cvy * tl;
  }
  let speed = vmax;
  let role = 'inside_out';
  let breakdown = false;
  const ux = dist > 1e-6 ? ddx / dist : 1;
  const uy = dist > 1e-6 ? ddy / dist : 0;
  const approach = -(cvx * ux + cvy * uy); // > 0: the carrier is coming toward this pursuer
  const depth = (p.x - cx) * dir; // > 0: this pursuer is on the goal side of the carrier
  const cs = Math.sqrt(cvx * cvx + cvy * cvy);
  if (depth < -0.5 && approach < 0 && cs > 2) {
    role = 'chase';
  } else if (ROLE[i] === 2 && dist > 4.5 && ROLES.nearest !== i && depth - (dir * cvx > 0 ? dir * cvx : 0) * (Math.abs(p.y - cy) / (vmax > 1 ? vmax : 1)) >= LAST_OUTFLANK_MARGIN) {
    // (the cushion is only his to keep while the runner is in front of him: once the time he needs to get across
    // the field to the runner's lane would let the runner draw level - LAST_OUTFLANK_MARGIN - he is being
    // outflanked and has to take the angle at full speed like everybody else, or the runner goes by untouched)
    // last line: mirror him and keep a cushion on the goal side; give ground rather than a lane
    role = 'last';
    const cushion = clamp(0.45 * (dist - 4.5), 0, LAST_MAX_CUSHION);
    ax += dir * cushion;
    // he gives ground only while the runner is inside his cushion; with the cushion in hand the aim point is never
    // behind his own back (that sent a deep safety sprinting away from a short catch)
    const gx = (ax - p.x) * dir;
    if (gx > 0 && depth >= cushion) ax = p.x;
    else if (gx > LAST_MAX_CUSHION) ax = p.x + dir * LAST_MAX_CUSHION;
    speed = vmax * 0.9;
  } else {
    // leverage: stay on a shoulder instead of running through the carrier's path
    let s;
    let lev;
    if (ROLE[i] === 1) {
      role = 'force';
      s = ROLES.side;
      lev = clamp(0.4 * (dist - 3), 0, 1.2);
    } else {
      const off = p.y - cy;
      s = off > 0.3 ? 1 : off < -0.3 ? -1 : cy > FIELD.CENTER_Y ? -1 : 1;
      lev = clamp(0.17 * (dist - 3), 0, 0.5);
    }
    ay += s * lev;
  }
  // break down only when the carrier is coming AT him; a man angling away is an angle tackle at full speed
  if (role !== 'chase' && approach > 0.85 * cs && approach > 1.5) {
    const closing = approach + p.speed;
    const bd = 1.3 + 1.8 * q + 0.14 * (closing > 6 ? closing - 6 : 0);
    if (dist < bd) {
      breakdown = true;
      // gather himself going forward, but never slower than he needs to stay in front of a man running across him
      let clat = cvx * uy - cvy * ux;
      if (clat < 0) clat = -clat;
      let ctrl = vmax * (0.6 + 0.15 * q);
      const mirror = clat * 1.1 + 1;
      if (mirror > ctrl) ctrl = mirror;
      const f = clamp((dist - 1.1) / (bd - 1.1), 0, 1);
      const want = ctrl + (speed - ctrl) * f;
      if (want < speed) speed = want;
      // inside the break-down he plays the man (a short, skill-scaled lead), not a far-away meeting point
      const tl = ok ? (HIT.t < 0.6 ? HIT.t : 0.6) * lead : 0.15;
      ax = cx + cvx * tl;
      ay = cy + cvy * tl;
    }
  }
  if (ay < 0.3) ay = 0.3;
  else if (ay > FIELD.WIDTH - 0.3) ay = FIELD.WIDTH - 0.3;
  if (ax < 0.3) ax = 0.3;
  else if (ax > FIELD.LENGTH - 0.3) ax = FIELD.LENGTH - 0.3;
  o.x = ax;
  o.y = ay;
  o.t = ok ? HIT.t : Infinity;
  o.ok = ok;
  o.speed = speed;
  o.role = role;
  o.lead = lead;
  o.breakdown = breakdown;
  o.cx = cx;
  o.cy = cy;
  o.dist = dist;
  return o;
}

/**
 * The pursuit solution of player `defIdx` against the current ball carrier, as the pursuit brain computes it
 * (reaction-delayed perception, angle quality, leverage role, break-down). Side-effect free: for the UI overlay.
 * out = { x, y (the point he runs at), t (ideal intercept time, Infinity if none), ok, speed (yd/s he wants),
 *         role ('force' | 'inside_out' | 'last' | 'chase'), lead (0..1), breakdown, cx, cy (where he believes the
 *         carrier is), dist }. Returns null when nobody holds the ball or `defIdx` is on the carrier's team.
 */
export function pursuitAngle(world, defIdx, out) {
  const ci = carrierIdx(world);
  if (ci < 0 || defIdx < 0 || defIdx >= world.players.length) return null;
  if (defIdx < OFFENSE_COUNT === ci < OFFENSE_COUNT) return null;
  assignRoles(world, ci);
  return solve(world, defIdx, ci, out || {});
}

/**
 * Ground-truth projection for overlays / telemetry: which free opponent reaches the carrier first if the carrier
 * holds his present velocity, and where. out = { idx, t, x, y, ok }. idx -1 / ok false when nobody can.
 */
export function projectedContact(world, out) {
  const o = out || {};
  o.idx = -1;
  o.t = Infinity;
  o.x = 0;
  o.y = 0;
  o.ok = false;
  const ci = carrierIdx(world);
  if (ci < 0) return o;
  const players = world.players;
  const c = players[ci];
  o.x = c.x;
  o.y = c.y;
  const from = ci < OFFENSE_COUNT ? OFFENSE_COUNT : 0;
  const to = ci < OFFENSE_COUNT ? players.length : OFFENSE_COUNT;
  for (let i = from; i < to; i++) {
    const p = players[i];
    if (!isFree(p)) continue;
    intercept(p.x, p.y, p.d.maxSpeed * PURSUIT_SPEED_FRAC, c.x, c.y, c.vx, c.vy, HIT);
    if (!HIT.ok) continue;
    const dx = HIT.x - p.x;
    const dy = HIT.y - p.y;
    const run = Math.sqrt(dx * dx + dy * dy);
    const t = run > p.d.tackleRange ? (HIT.t * (run - p.d.tackleRange)) / run : 0;
    if (t < o.t) {
      o.t = t;
      o.idx = i;
      o.x = c.x + c.vx * t;
      o.y = c.y + c.vy * t;
      o.ok = true;
    }
  }
  return o;
}

/** Engine hook: nothing to prepare (per-player scratch is created lazily in player.brain.pu). */
export function init() {}

// A returner's team-mates (nobody else owns them in 'return'): get between the ball and the nearest chaser.
function blockForReturner(world, ci) {
  const players = world.players;
  const c = players[ci];
  const from = ci < OFFENSE_COUNT ? 0 : OFFENSE_COUNT;
  const to = ci < OFFENSE_COUNT ? OFFENSE_COUNT : players.length;
  const of = ci < OFFENSE_COUNT ? OFFENSE_COUNT : 0;
  const ot = ci < OFFENSE_COUNT ? players.length : OFFENSE_COUNT;
  for (let j = of; j < ot; j++) CLAIM[j] = 0;
  for (let i = from; i < to; i++) {
    if (i === ci) continue;
    const p = players[i];
    // nobody turns into a blocker on the tick of the interception: each team-mate first has to see it (his own
    // reaction time; until then he keeps doing what he was doing - coverageBrain / linePlay go by the same tick)
    if (!(p.brain.retTick >= 0)) p.brain.retTick = world.tick + reactionTicks(p);
    if (world.tick < p.brain.retTick) continue;
    if (!isFree(p)) continue;
    const dx = p.x - c.x;
    const dy = p.y - c.y;
    if (dx * dx + dy * dy > 400) continue;
    let best = -1;
    let bestD = Infinity;
    let bx = 0;
    let by = 0;
    for (let j = of; j < ot; j++) {
      if (CLAIM[j] || !isFree(players[j])) continue;
      observe(world, i, j, OBS);
      const ox = OBS.x + OBS.vx * OBS.age;
      const oy = OBS.y + OBS.vy * OBS.age;
      const tc = (ox - c.x) * (ox - c.x) + (oy - c.y) * (oy - c.y);
      if (tc > 196) continue; // not a threat to the ball yet
      const dd = (ox - p.x) * (ox - p.x) + (oy - p.y) * (oy - p.y);
      if (dd < bestD) {
        bestD = dd;
        best = j;
        bx = ox;
        by = oy;
      }
    }
    if (best < 0) continue;
    CLAIM[best] = 1;
    p.state = 'block';
    // stand in the chaser's way, a third of the way from him to the ball
    arriveIntent(p, bx + (c.x - bx) * 0.3, by + (c.y - by) * 0.3, p.d.maxSpeed, 'run', bx, by);
  }
}

// Was this player already playing the man who now has the ball? A defender driving on the throw ('break_on_ball':
// the catch happens right where he is looking) or in man coverage on the catcher (his OWN assignment) does not need
// a fresh read to become a tackler.
function alreadyOnHim(p, carrier) {
  if (p.state === 'break_on_ball') return true;
  const a = p.assignment;
  return !!a && (a.type === 'man' || a.type === 'double' || a.type === 'spy') && a.targetId === carrier.id;
}

/** Engine step 4 (after_catch / return / scramble): convert to pursuit - angle, leverage, break-down. */
export function update(world) {
  const ci = carrierIdx(world);
  if (ci < 0) return;
  const players = world.players;
  const carrier = players[ci];
  const from = ci < OFFENSE_COUNT ? OFFENSE_COUNT : 0;
  const to = ci < OFFENSE_COUNT ? players.length : OFFENSE_COUNT;
  // a quarterback still behind the line can throw: man coverage stays with its receivers until he crosses it
  const passThreat = world.phase === 'live' && ci === world.qb.idx;
  const tick = world.tick;
  const tSnap = (tick - world.snapTick) * DT;
  assignRoles(world, ci);
  for (let i = from; i < to; i++) {
    const p = players[i];
    if (p.state === 'down' || p.engagedWith >= 0) continue;
    let pu = p.brain.pu;
    if (passThreat) {
      // A quarterback who still holds the ball: nobody keys on his private decision to run (world.qb.scramble).
      // Each defender goes by what he SEES, one reaction time late: coverage players stay on their coverage until
      // the quarterback is at the line; a rusher chases once he has visibly left the pocket (wide and on the move).
      observe(world, i, ci, OBS);
      const crossed = OBS.x >= world.losX - 0.5;
      const rusher = p.state === 'rush' || (pu && pu.ci === ci && pu.rusher);
      const out = tSnap > LEFT_POCKET_AFTER_SEC
        && (OBS.x > world.losX - 1 || (Math.abs(OBS.y - world.ballY) > LEFT_POCKET_WIDE && OBS.vx * OBS.vx + OBS.vy * OBS.vy > 16));
      if (!(crossed || (rusher && out))) {
        if (pu && pu.ci === ci && p.state === 'pursue' && !pu.rusher) p.brain.pu = null;
        continue;
      }
      if (!pu || pu.ci !== ci) {
        // the observation already carries his reaction time; a man he is not looking at costs the usual extra
        const delay = canSee(world, i, ci) ? 0 : Math.round(UNSEEN_DELAY_SEC / DT);
        pu = { ci, start: tick + delay, role: '', rusher };
        p.brain.pu = pu;
      }
    } else if (!pu || pu.ci !== ci) {
      let delay = reactionTicks(p);
      // (keyed on him already: quicker, but never inside the 0.1 s nobody reacts in)
      if (alreadyOnHim(p, carrier)) delay = Math.max(KEYED_MIN_TICKS, Math.round(delay * KEYED_DELAY_FRAC));
      if (!canSee(world, i, ci)) delay += Math.round(UNSEEN_DELAY_SEC / DT);
      pu = { ci, start: tick + delay, role: '', rusher: false };
      p.brain.pu = pu;
    }
    if (tick < pu.start) continue;
    solve(world, i, ci, PT);
    pu.role = PT.role;
    p.state = 'pursue';
    setIntent(p, PT.x, PT.y, PT.speed, 'run');
  }
  if (world.phase === 'return' && carrier.state !== 'down') blockForReturner(world, ci);
}

/**
 * Probability that `tacklerIdx` brings `carrierIdx` down if he attempts the tackle right now, from the true
 * positions, velocities and attributes (see the header). Side-effect free: no draws, writes only `out`.
 * out = { prob, dist, reachFrac, closingSpeed, angleDeg (0 = head-on, 180 = from behind), cosA, lateral (yd/s of
 *         the carrier's motion across the tackler), control (0 = under control .. 1 = flying by), helpers, openField,
 *         momentumRatio (tackler / carrier), evade, power, skill, missShare (share of failures that are clean
 *         misses rather than broken tackles), kind ('wrap' | 'arm' | 'dive') }.
 */
export function tackleProbability(world, tacklerIdx, carrierIndex, out) {
  const o = out || {};
  const players = world.players;
  const t = players[tacklerIdx];
  const c = players[carrierIndex];
  const td = t.d;
  const cd = c.d;
  let dx = c.x - t.x;
  let dy = c.y - t.y;
  const dist = Math.sqrt(dx * dx + dy * dy);
  if (dist > 1e-6) {
    dx /= dist;
    dy /= dist;
  } else {
    dx = Math.cos(t.heading || 0);
    dy = Math.sin(t.heading || 0);
  }
  const sT = Math.sqrt(t.vx * t.vx + t.vy * t.vy);
  const sC = Math.sqrt(c.vx * c.vx + c.vy * c.vy);
  const cAway = c.vx * dx + c.vy * dy;
  const closing = t.vx * dx + t.vy * dy - cAway;
  let lateral = (c.vx - t.vx) * dy - (c.vy - t.vy) * dx;
  if (lateral < 0) lateral = -lateral;
  const cosA = sC > 1 ? -cAway / sC : 0.3; // 1 = the carrier runs straight at him, -1 = he is hit from behind
  const latFrac = clamp(lateral / 5, 0, 1);
  const cmax = cd.maxSpeed > 0 ? cd.maxSpeed : 8.6;
  const tmax = td.maxSpeed > 0 ? td.maxSpeed : 8.6;
  const sf = clamp(sC / cmax, 0, 1);

  // help at the ball
  const from = tacklerIdx < OFFENSE_COUNT ? 0 : OFFENSE_COUNT;
  const to = tacklerIdx < OFFENSE_COUNT ? OFFENSE_COUNT : players.length;
  let helpers = 0;
  let open = true;
  for (let i = from; i < to; i++) {
    if (i === tacklerIdx) continue;
    const p = players[i];
    if (!isFree(p)) continue;
    const hx = p.x - c.x;
    const hy = p.y - c.y;
    const hd = hx * hx + hy * hy;
    if (hd <= OPEN_FIELD_RADIUS * OPEN_FIELD_RADIUS) open = false;
    if (hd <= GANG_RADIUS * GANG_RADIUS) helpers++;
  }
  if (helpers > 3) helpers = 3;

  // tackler control: speed beyond what he can gather shrinks his reach against a man moving across him
  const oft = clamp(td.openFieldTackle, 0, 1);
  const tak = clamp(td.tackleSkill, 0, 1);
  const ctrlSpeed = tmax * (0.6 + 0.22 * oft);
  const over = sT > ctrlSpeed ? (sT - ctrlSpeed) / tmax : 0;
  const frontal = cosA > -0.3;
  const control = frontal ? clamp(over * 3, 0, 1) * latFrac : 0;
  const range = td.tackleRange > 0 ? td.tackleRange : 0.9;
  const reach = range * (1 - 0.35 * control);
  // how squarely he gets there: the miss distance of his line of approach (the present gap once he stops closing)
  const rvx = c.vx - t.vx;
  const rvy = c.vy - t.vy;
  const vrel = Math.sqrt(rvx * rvx + rvy * rvy);
  const miss = closing > 0.5 && vrel > 1 ? (dist * lateral) / vrel : dist;
  const rf = miss / reach;
  const kind = dist > range ? 'dive' : rf > 0.8 ? 'arm' : 'wrap';

  // skill against the carrier's better answer
  // a tackle is a chain: getting a body on him in space (oft) and finishing through him (tak). Half of the skill is
  // the situation's blend, half the weaker link - a sure wrap-up tackler who cannot break down in space still misses
  const blend = open ? 0.4 * tak + 0.6 * oft : 0.65 * tak + 0.35 * oft;
  const skill = 0.5 * blend + 0.5 * (tak < oft ? tak : oft);
  const balance = clamp(typeof c.balance === 'number' ? c.balance : 1, 0.2, 1);
  const evade = clamp(cd.elusiveness, 0, 1) * (0.35 + 0.65 * latFrac) * (0.4 + 0.6 * sf) * (open ? 1 : 0.6) * balance;
  const power = clamp(cd.breakTackle, 0, 1.5) * (0.4 + 0.6 * sf) * balance;
  const answer = ANSWER_SCALE * (evade > power ? evade + 0.3 * power : power + 0.3 * evade);

  let z = LOGIT_BASE + K_SKILL * skill - K_ANSWER * answer;
  // approach angle: a square hit is solid, a side-on arm tackle is the weakest, from behind he must be gaining
  z += 0.25 * (cosA > 0 ? cosA : 0) - 0.5 * (1 - cosA * cosA);
  if (cosA < 0) z -= 0.7 * clamp((0.5 - closing) / 2, 0, 1) * -cosA;
  // relative momentum on frontal hits: mass x speed, the tackler's scaled by his hit power
  const hit = clamp(td.hitPower, 0, 1.5);
  const momT = td.mass * (0.6 + 0.8 * hit) * (closing > 2 ? closing : 2);
  const momC = cd.mass * (sC > 2 ? sC : 2);
  const mr = momT / momC;
  if (cosA > 0) z += K_MOMENTUM * cosA * clamp(Math.log(mr), -1, 1);
  // control and reach
  z -= 2.2 * control * (0.5 + clamp(cd.elusiveness, 0, 1));
  // the angle he took to get here: against a carrier moving ACROSS him a poor pursuer arrives on the back hip,
  // reaching, instead of square on the near shoulder (pursuit-angle skill; nothing to do with a head-on fill)
  z -= K_ANGLE * (1 - clamp(td.pursuitAngleSkill, 0, 1)) * latFrac;
  z -= 0.9 * clamp((rf - 0.75) / 0.3, 0, 1);
  if (rf > 1) z -= 1.4 * (rf - 1);
  // fatigue, a stumbling carrier, help
  z -= 0.8 * clamp(t.fatigue || 0, 0, 1);
  z += 0.6 * clamp(c.fatigue || 0, 0, 1);
  if (c.stun > 0) z += 1;
  // hit as he catches it: for a moment after the catch (a public event) he is a receiver, not yet a runner
  const st = world.stats;
  if (st && st.catcherIdx === carrierIndex && st.catchTick >= 0) {
    const age = (world.tick - st.catchTick) * DT;
    if (age < CATCH_HIT_SEC) z += CATCH_HIT_BONUS * (1 - age / CATCH_HIT_SEC);
  }
  z += K_GANG * helpers;

  // squashed between the bounds (never certain, never hopeless) so that every factor keeps mattering at the extremes
  const hi = helpers > 0 ? TACKLE_PROB_MAX_GANG : TACKLE_PROB_MAX;
  const prob = TACKLE_PROB_MIN + (hi - TACKLE_PROB_MIN) / (1 + Math.exp(-z));

  o.prob = prob;
  o.dist = dist;
  o.reachFrac = rf;
  o.closingSpeed = closing;
  o.cosA = cosA;
  o.angleDeg = (Math.acos(clamp(cosA, -1, 1)) * 180) / Math.PI;
  o.lateral = lateral;
  o.control = control;
  o.helpers = helpers;
  o.openField = open;
  o.momentumRatio = mr;
  o.evade = evade;
  o.power = power;
  o.skill = skill;
  o.missShare = clamp(evade / (evade + power + 1e-6) + 0.3 * control + 0.6 * (rf > 0.85 ? rf - 0.85 : 0), 0.05, 0.95);
  o.kind = kind;
  return prob;
}

function gainText(world, c) {
  return c.idx < OFFENSE_COUNT ? `after a gain of ${(c.x - world.losX).toFixed(1)} yd` : `at the ${yardLineLabel(c.x)}`;
}

function eventData(c, roll) {
  return {
    dist: r2(TP.dist), closingSpeed: r2(TP.closingSpeed), angleDeg: Math.round(TP.angleDeg), prob: Math.round(TP.prob * 1000) / 1000,
    roll: Math.round(roll * 1000) / 1000, kind: TP.kind, helpers: TP.helpers, openField: TP.openField,
    momentumRatio: r2(TP.momentumRatio), control: r2(TP.control), reachFrac: r2(TP.reachFrac), x: r2(c.x), y: r2(c.y),
  };
}

/** Engine step 8: tackle attempts on the ball carrier (see the header for the model). */
export function resolveTackles(world) {
  const ci = carrierIdx(world);
  if (ci < 0 || world.dead) return;
  const players = world.players;
  const c = players[ci];
  const phase = world.phase;
  const runner = phase === 'after_catch' || phase === 'return' || (ci === world.qb.idx && phase === 'live' && c.x >= world.losX);
  if (!runner || c.state === 'down') return;

  // a wrapped-up carrier is on his way to the ground: whistle when he is down
  const tk = c.brain.tk;
  if (tk && tk.ci === ci) {
    if (world.tick >= tk.until || c.speed < 0.5) {
      c.state = 'down';
      endPlay(world, 'tackle', { x: c.x, y: c.y, byIdx: tk.by });
    } else {
      // still falling: the two bodies keep the momentum they shared at the wrap-up until he is on the ground
      applyImpulse(world, ci, tk.vx - c.vx, tk.vy - c.vy);
    }
    return;
  }
  // a quarterback who slides has given himself up
  if (c.state === 'slide') {
    c.state = 'down';
    emit(world, 'tackle', {
      actor: c,
      text: `${c.id} slides and gives himself up ${gainText(world, c)}.`,
      data: { slide: true, dist: 0, closingSpeed: 0, prob: 1, roll: 0, x: r2(c.x), y: r2(c.y) },
    });
    endPlay(world, 'tackle', { x: c.x, y: c.y });
    return;
  }
  if (c.balance < 1) {
    const nb = c.balance + DT / BALANCE_RECOVER_SEC;
    c.balance = nb > 1 ? 1 : nb;
  }

  // the nearest free opponent who is in position to attempt a tackle this tick
  const from = ci < OFFENSE_COUNT ? OFFENSE_COUNT : 0;
  const to = ci < OFFENSE_COUNT ? players.length : OFFENSE_COUNT;
  let best = -1;
  let bestD = Infinity;
  const bodyR = c.d.bodyRadius;
  for (let i = from; i < to; i++) {
    const p = players[i];
    if (!isFree(p)) continue;
    const range = p.d.tackleRange;
    let dx = c.x - p.x;
    let dy = c.y - p.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d > range * DIVE_FRAC || d >= bestD) continue;
    if (d > 1e-6) {
      dx /= d;
      dy /= d;
    }
    const closing = (p.vx - c.vx) * dx + (p.vy - c.vy) * dy;
    if (d > range) {
      // out of reach: he leaves his feet only as a last resort - the gap is growing and he will not run this man
      // down (the carrier is up to speed, or is crossing his face) - or he has been stuck a step behind for a
      // while without gaining (DIVE_STALL_SEC): the dive at the heels
      const pu = p.brain.pu;
      if (closing > -DIVE_OPENING_SPEED) {
        if (!pu || pu.ci !== ci) continue;
        if (closing > DIVE_STALL_CLOSING) {
          pu.stall = 0;
          continue;
        }
        pu.stall = (pu.stall || 0) + 1;
        if (pu.stall * DT < DIVE_STALL_SEC) continue;
      } else {
        const cs = c.speed;
        if (cs < DIVE_CARRIER_SPEED_FRAC * p.d.maxSpeed) {
          let lat = (c.vx - p.vx) * dy - (c.vy - p.vy) * dx;
          if (lat < 0) lat = -lat;
          if (lat < DIVE_CROSSING_SPEED) continue;
        }
      }
    } else {
      // in reach but still closing: wait for the bodies to meet
      let wrap = bodyR + p.d.bodyRadius + closing * DT;
      if (wrap < range * WRAP_FRAC) wrap = range * WRAP_FRAC;
      if (d > wrap && closing > 0.5) continue;
    }
    bestD = d;
    best = i;
  }
  if (best < 0) return;

  const t = players[best];
  const prob = tackleProbability(world, best, ci, TP);
  const roll = rngNext(world.rng);
  const td = t.d;
  const cd = c.d;
  const mT = td.mass * (0.25 + 1.5 * clamp(td.hitPower, 0, 1.5)); // a heavy hitter stops the pile where he meets it
  const mC = cd.mass;

  if (roll < prob) {
    // wrap-up: both bodies take the momentum-weighted velocity and go to the ground together
    let vx = (mC * c.vx + mT * t.vx) / (mC + mT);
    let vy = (mC * c.vy + mT * t.vy) / (mC + mT);
    const s = Math.sqrt(vx * vx + vy * vy);
    if (s > FALL_SPEED_CAP) {
      vx *= FALL_SPEED_CAP / s;
      vy *= FALL_SPEED_CAP / s;
    }
    world.stats.tacklerIdx = best;
    emit(world, 'tackle', {
      actor: t,
      target: c,
      text: `${t.id} tackles ${c.id} ${gainText(world, c)}${TP.helpers > 0 ? ' with help' : TP.kind === 'dive' ? ' with a diving stop' : ''}.`,
      data: eventData(c, roll),
    });
    applyImpulse(world, ci, vx - c.vx, vy - c.vy);
    applyImpulse(world, best, vx - t.vx, vy - t.vy);
    c.stun = FALL_SEC + DT;
    t.stun = FALL_SEC + DT;
    c.balance = 0;
    // a heavy hitter puts him on the ground where he meets him; a drag-down tackle rides for another step
    const fall = FALL_SEC * (1.9 - 1.5 * clamp(td.hitPower, 0, 1));
    c.brain.tk = { ci, by: best, until: world.tick + Math.round(fall / DT), vx, vy };
    return;
  }

  const frac = (roll - prob) / (1 - prob);
  if (frac < TP.missShare) {
    // clean miss: the tackler overruns the play and has to recover
    emit(world, 'missed_tackle', {
      actor: t,
      target: c,
      text: `${t.id} misses the tackle on ${c.id}${TP.control > 0.3 ? ' - he came in too fast' : TP.kind === 'dive' ? ' - the dive comes up short' : ''}.`,
      data: eventData(c, roll),
    });
    applyImpulse(world, ci, -0.06 * c.vx, -0.06 * c.vy);
    t.stun = 0.45 + 0.5 * TP.control + 0.35 * (1 - clamp(td.openFieldTackle, 0, 1)) + (TP.kind === 'dive' ? 0.5 : 0);
    return;
  }
  // broken tackle: the carrier pays in speed and balance, the tackler slides off him and ends up on the ground
  const front = TP.cosA > 0 ? TP.cosA : 0;
  // (a big hitter who fails to wrap up still takes most of the runner's momentum out of him)
  const loss = clamp(0.1 + 0.2 * front * clamp(TP.momentumRatio, 0, 1.5) + 0.3 * clamp(td.hitPower, 0, 1), 0.1, 0.65);
  emit(world, 'broken_tackle', {
    actor: c,
    target: t,
    text: `${c.id} breaks the tackle of ${t.id}.`,
    data: eventData(c, roll),
  });
  // the side of the carrier's path the tackler is on (dead centre: the side his own momentum was taking him)
  const cs = c.speed > 0.5 ? c.speed : 1;
  const ux = c.speed > 0.5 ? c.vx / cs : goalDir(ci);
  const uy = c.speed > 0.5 ? c.vy / cs : 0;
  let off = (t.x - c.x) * -uy + (t.y - c.y) * ux;
  if (off > -0.05 && off < 0.05) off = t.vx * -uy + t.vy * ux;
  const sgn = off < 0 ? -1 : 1;
  applyImpulse(world, ci, -loss * c.vx, -loss * c.vy);
  applyImpulse(world, best, -t.vx + sgn * -uy * SHED_SPEED, -t.vy + sgn * ux * SHED_SPEED);
  pushPlayer(world, best, sgn * -uy * SHED_PUSH, sgn * ux * SHED_PUSH);
  c.balance = clamp(c.balance - (0.25 + 0.3 * clamp(td.hitPower, 0, 1)), 0.35, 1);
  c.stun = 0.04 + 0.12 * loss;
  t.stun = 1.1 + 0.6 * (1 - clamp(td.openFieldTackle, 0, 1));
}
