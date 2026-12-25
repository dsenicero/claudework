// catch.js - the catch point: who can get his hands to the ball, in what order, and what happens when he does.
// =====================================================================================================================
// Engine contract:
//   init(world)       once after createWorld (nothing to prepare).
//   resolve(world)    called by ball.update() every tick the ball is in the air, AFTER the ball has moved from
//                     (ball.px, ball.py, ball.pz) to (ball.x, ball.y, ball.z). Returns true when it took the ball out
//                     of the air (catch, interception, catch out of bounds). A tip / drop / breakup leaves the ball
//                     LIVE in the air with a deflected velocity (ball.throw.tipped = true) and returns false.
//
// Model (everything is computed from true positions: contact is physical; SPEC section 8):
//   1. REACH VOLUME. Every player has a volume his hands can be in, which GROWS with the time he has been tracking
//      the ball (catchRadius(player, t), reachTop(player, t)): body only (ball arrives before he reacts) -> arms up
//      (a defender who saw the throwing motion: batted balls at the line) -> full extension and jump after ~0.25 s.
//      A receiver tracks from the moment he perceives the release (reaction time; a receiver looking back at the
//      passer reads the throwing motion and is ready as the ball comes out). A DEFENDER additionally has to SEE
//      the ball (perception gaze cone): a defender in trail with his back to the quarterback never tracks it, so he
//      cannot intercept - he can only play the receiver's hands late.
//   2. ORDER. The ball flies through the volumes; each player attempts at his own closest approach, so the player
//      nearer the passer along the ball path (an undercutting defender) gets his hands on it first.
//   3. THE ATTEMPT. One seeded draw at the physical moment of contact (ARCHITECTURE 0.2a), against a probability
//      computed from: ball offset from the body frame (breadbasket / outstretched / behind a moving receiver / high /
//      low), ball speed relative to the hands, tracking time, the nearest defender (traffic: d.trafficCatch <- cit),
//      his closing speed and d.hitPower (the hit at the catch), a defender whose hands are ALSO on the ball
//      (d.contestedCatch <- ctc, against his d.ballSkill <- bsk), rain, and d.hands (<- cth; P.catchDifficulty is
//      already inside the three receiving numbers). Defenders intercept with d.ballSkill (linebackers and linemen
//      catch worse than defensive backs), otherwise they deflect: 'pbu' near a receiver, 'tip' underneath.
//   4. AFTER. Catch: feet must come down in bounds (toe-tap window from agility), carrier set, stats written; the
//      engine turns it into after_catch / return / touchdown. Tipped ball: anybody nearby may still catch it.
//
// Reads:  world.ball, players' x, y, vx, vy, state, eligible, engagedWith, brain.lookAt (through perception.gazeAngle),
//         d.{catchRadius, jumpReach, standingReach, bodyRadius, heightIn, reactionTime, hands, trafficCatch,
//         contestedCatch, ballSkill, hitPower}, attrs.agi, world.P.{catchDifficulty, tipReachScale},
//         play.situation.weather.rain.
// Writes: world.ball.{state, carrier, x, y, z, vx, vy, vz, throw.tried / tipped / tipTick / seen}, the catcher's
//         player.state ('carrier'), world.stats.{catchTick, catchX, catchY, catcherIdx, interceptedByIdx},
//         world.rng (exactly ONE draw per attempt that needs one).
// Events: 'catch', 'drop', 'interception', 'pbu', 'tip', 'incomplete' (caught out of bounds). Every event carries the
//         geometry and the draw in data: offset, height, relSpeed, contest, nearestOpponent, prob, roll, x, y, ...
// Pure helpers for other modules: catchProbability (qbEval), catchRadius, reachTop, canReach, canPlayBall,
// classifyThrowMiss.

import { DT, FIELD, inBounds } from '../core/constants.js';
import { rngNext } from '../core/rng.js';
import { emit, endPlay } from './events.js';
import { reactionTicks, gazeAngle, inVisionCone, DEFAULT_FOV_HALF_ANGLE } from './perception.js';
import { DEF_START } from './world.js';

/** Nobody can touch the ball in its first ticks out of the passer's hand. */
export const MIN_FLIGHT_TICKS = 3;
/** A defender locked up with a blocker reaches this share of his standing reach (one hand, late, leaning into the block). */
export const ENGAGED_REACH_FRAC = 0.8;
/** Ticks from "tracking the ball" to full extension / the top of the jump (0.2 s). */
export const JUMP_PREP_TICKS = 12;
/** Opponents closer than this (yd) show up in the `contest` number of the catch geometry. */
export const CONTEST_RADIUS = 2;
/** A defender inside this distance (yd) of the catcher is "traffic" (d.trafficCatch applies). */
export const TRAFFIC_RADIUS = 2.4;
/** Seconds of tracking needed to get the arms fully extended (horizontal reach). */
export const EXTEND_SEC = 0.22;
/** Seconds of tracking before the feet leave the ground. */
export const GATHER_SEC = 0.08;
/** A deflection within this distance (yd) of an eligible receiver is logged as a pass breakup, otherwise as a tip. */
/** Share of a both-hands-on ball the receiver still comes down with after the defender got there first: BASE + SKILL x contestedCatch. */
export const WREST_BASE = 0.25;
export const WREST_SKILL = 0.7;
export const PBU_RANGE = 3;
/** A defender tracking the ball who gets both hands to an easy one holds on to INT_HANDS_BASE + INT_HANDS_SKILL x ballSkill
 * of them, at least 3% (defensive backs drop far more of these than receivers do: most hands-on balls are breakups -
 * calibrated so that passes defensed outnumber interceptions about 4 to 1, as they do in the league). */
export const INT_HANDS_BASE = -0.1;
export const INT_HANDS_SKILL = 0.66;
/** Tracking time (s) a defender needs on the ball before an interception is as likely as his hands allow. */
export const INT_TRACK_SEC = 0.3;
/** A closing defender who reaches the catcher within this many seconds of the ball delivers a hit at the catch. */
export const HIT_WINDOW_SEC = 0.25;
/** Tracking time (s) under which a catch is a pure reaction catch (full penalty at 0). */
export const REACTION_CATCH_SEC = 0.3;
/** A running player catches up to this far (yd) in front of his body without stretching: per yd/s of speed, capped. */
export const STRIDE_LEAD_PER_SPEED = 0.09;
export const STRIDE_LEAD_YD = 0.7;
/** Relative ball speed (yd/s) above which the pace of the ball itself makes the catch harder (a firm 25 yd/s pass is routine). */
export const FAST_BALL_SPEED = 24;
/** A receiver who watched the passer's throwing motion has his hands ready: at most this much tracking time (s) is
 * credited before the release (a hot throw from 6 yd arrives in 0.25 s - he is expecting it). */
export const READY_HANDS_SEC = 0.15;
const READY_HANDS_TICKS = Math.round(READY_HANDS_SEC * 60);

/** A receiver can have his eyes on the passer when the passer is within this angle (rad, ~155 deg) of where he
 * runs: a swing or flat route looks back over the shoulder; only a man running straight away down the field cannot. */
export const LOOK_BACK_HALF_ANGLE = 2.7;
/** A receiver no further downfield than this (yd past the line: a back on a swing, flare or screen) runs with his
 * head and shoulders turned to the passer whatever his direction - the ball is thrown to him out of the backfield. */
export const BACKFIELD_LOOK_DX = 1.5;

const TIER_BODY = 0;
const TIER_HANDS_UP = 1;
const TIER_TRACKING = 2;

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function num(v, d) {
  return typeof v === 'number' && v === v ? v : d;
}

function r2(v) {
  const r = Math.round(v * 100) / 100;
  return r === 0 || !Number.isFinite(r) ? 0 : r;
}

function smooth01(v) {
  const t = clamp01(v);
  return t * t * (3 - 2 * t);
}

function heightYd(d) {
  return num(d.heightIn, 73) / 36;
}

function rainOf(world) {
  const play = world.play;
  const w = play && play.situation ? play.situation.weather : null;
  return w ? clamp01(num(w.rain, 0)) : 0;
}

function tipScale(world, player) {
  if (player.idx < DEF_START) return 1;
  const s = world.P ? num(world.P.tipReachScale, 1) : 1;
  return s > 0 ? s : 1;
}

// ---------------------------------------------------------------------------------------------------------------------
// Reach volume
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Horizontal reach (yd from the body centre) of a player's hands after `timeAvailable` seconds of tracking the ball:
 * the body itself (d.bodyRadius + 0.1) at 0, d.catchRadius (arm reach x hands) once the arms are extended
 * (EXTEND_SEC). Omitted / non-finite time = fully extended.
 */
export function catchRadius(player, timeAvailable) {
  const d = player.d;
  const full = d.catchRadius;
  if (typeof timeAvailable !== 'number' || timeAvailable !== timeAvailable) return full;
  const body = num(d.bodyRadius, 0.4) + 0.1;
  if (timeAvailable <= 0) return body < full ? body : full;
  return body + (full - body) * smooth01(timeAvailable / EXTEND_SEC);
}

/**
 * Highest point (yd) the hands reach after `timeAvailable` seconds of tracking: shoulder height (0.82 x height) with
 * no time, standing reach once the arms are up, d.jumpReach at the top of the jump (GATHER_SEC + JUMP_PREP_TICKS).
 */
export function reachTop(player, timeAvailable) {
  const d = player.d;
  if (typeof timeAvailable !== 'number' || timeAvailable !== timeAvailable) return d.jumpReach;
  const shoulder = 0.82 * heightYd(d);
  if (timeAvailable <= 0) return shoulder;
  const armsUp = shoulder + (d.standingReach - shoulder) * smooth01(timeAvailable / (EXTEND_SEC * 0.6));
  const jump = clamp01((timeAvailable - GATHER_SEC) / (JUMP_PREP_TICKS * DT));
  return armsUp + (d.jumpReach - d.standingReach) * jump;
}

/** Can `player` get his hands to a ball at (bx, by, bz) given all the time he needs? Horizontal d.catchRadius, vertical 0.1 .. d.jumpReach. */
export function canReach(player, bx, by, bz) {
  const d = player.d;
  if (bz < 0.1 || bz > d.jumpReach) return false;
  const dx = bx - player.x;
  const dy = by - player.y;
  return dx * dx + dy * dy <= d.catchRadius * d.catchRadius;
}

/**
 * Can player `idx` play a ball at (bx, by, bz) after `timeAvailable` seconds of tracking it (omit = all the time he
 * needs)? Defenders' reach is scaled by P.tipReachScale. Pure. out (optional) = { dist, radius, top, bottom, frac
 * (dist / radius), high (0..1 how far into the jump), ok }.
 */
export function canPlayBall(world, idx, bx, by, bz, timeAvailable, out) {
  const p = world.players[idx];
  const scale = tipScale(world, p);
  const radius = catchRadius(p, timeAvailable) * scale;
  const top = reachTop(p, timeAvailable) * (scale > 1 ? 1 + (scale - 1) * 0.5 : scale);
  const bottom = typeof timeAvailable === 'number' && timeAvailable < EXTEND_SEC ? 0.35 : 0.1;
  const dx = bx - p.x;
  const dy = by - p.y;
  const dist = Math.sqrt(dx * dx + dy * dy);
  const ok = dist <= radius && bz >= bottom && bz <= top;
  if (out) {
    out.dist = dist;
    out.radius = radius;
    out.top = top;
    out.bottom = bottom;
    out.frac = radius > 1e-9 ? dist / radius : 1;
    const span = p.d.jumpReach - p.d.standingReach;
    out.high = span > 1e-6 ? clamp01((bz - p.d.standingReach) / span) : 0;
    out.ok = ok;
  }
  return ok;
}

// ---------------------------------------------------------------------------------------------------------------------
// Catch probability (pure)
// ---------------------------------------------------------------------------------------------------------------------

const GEOM = {
  offset: 0, height: 0, relSpeed: 0, contest: 0, nearestOpponent: 0, nearestOpponentIdx: -1, prob: 0, traffic: 0, hit: 0,
  handsOn: 0, behind: 0, high: 0, low: 0, ease: 0, timeFactor: 1, placement: '',
};
const GEOM2 = {
  offset: 0, height: 0, relSpeed: 0, contest: 0, nearestOpponent: 0, nearestOpponentIdx: -1, prob: 0, traffic: 0, hit: 0,
  handsOn: 0, behind: 0, high: 0, low: 0, ease: 0, timeFactor: 1, placement: '',
};

/** Position multiplier on a defender's interception chance: defensive backs 1, linebackers 0.8, linemen 0.5. */
export function interceptionPosFactor(player) {
  const pos = player.pos;
  if (pos === 'DE' || pos === 'DT' || pos === 'NT' || pos === 'DL') return 0.5;
  if (pos === 'OLB' || pos === 'ILB' || pos === 'LB' || pos === 'MLB') return 0.8;
  return 1;
}

// Nearest opponent on his feet: distance, idx and his closing speed toward the player (yd/s, >= 0). Writes NEAR.
const NEAR = { dist: Infinity, idx: -1, closing: 0 };
function nearestOpponent(world, player) {
  const players = world.players;
  const off = player.idx < DEF_START;
  const from = off ? DEF_START : 0;
  const to = off ? players.length : (DEF_START < players.length ? DEF_START : players.length);
  let best = Infinity;
  let bi = -1;
  for (let i = from; i < to; i++) {
    const q = players[i];
    if (!q || q.state === 'down') continue;
    if (off && q.engagedWith >= 0) continue; // a rusher locked up with a blocker is no traffic at the catch
    const dx = q.x - player.x;
    const dy = q.y - player.y;
    const d2 = dx * dx + dy * dy;
    if (d2 < best) {
      best = d2;
      bi = i;
    }
  }
  NEAR.dist = Math.sqrt(best);
  NEAR.idx = bi;
  NEAR.closing = 0;
  if (bi >= 0 && NEAR.dist > 1e-6) {
    const q = players[bi];
    const ux = (player.x - q.x) / NEAR.dist;
    const uy = (player.y - q.y) / NEAR.dist;
    const c = (q.vx - player.vx) * ux + (q.vy - player.vy) * uy;
    NEAR.closing = c > 0 ? c : 0;
  }
  return NEAR;
}

// Geometry shared by receivers and defenders: fills g.offset / height / relSpeed / behind / high / low / ease /
// timeFactor / placement and returns the 0..1 "ease" of the ball (1 = in the breadbasket at a comfortable pace).
function ballEase(p, bx, by, bz, bvx, bvy, bvz, timeAvailable, skill, g) {
  const d = p.d;
  const dx = bx - p.x;
  const dy = by - p.y;
  const off = Math.sqrt(dx * dx + dy * dy);
  const R = d.catchRadius > 1e-6 ? d.catchRadius : 1;
  const sp = Math.sqrt(p.vx * p.vx + p.vy * p.vy);
  // A running player's hands meet the ball IN FRONT of him: the comfortable spot moves up to STRIDE_LEAD_YD ahead
  // along his velocity (a pass led half a step in front of a crosser is in stride, not a stretch).
  let ex = dx;
  let ey = dy;
  if (sp > 1.5) {
    const lead = STRIDE_LEAD_PER_SPEED * sp < STRIDE_LEAD_YD ? STRIDE_LEAD_PER_SPEED * sp : STRIDE_LEAD_YD;
    const along = (dx * p.vx + dy * p.vy) / sp;
    const take = along < 0 ? 0 : along < lead ? along : lead;
    ex = dx - (p.vx / sp) * take;
    ey = dy - (p.vy / sp) * take;
  }
  const o = clamp01(Math.sqrt(ex * ex + ey * ey) / R);
  // outstretched: free inside 35% of the reach (the frame), then quadratic to the fingertips
  const stretch = o > 0.35 ? (o - 0.35) / 0.65 : 0;
  // behind a moving receiver: he has to reach back against his momentum
  let behind = 0;
  if (sp > 1.5 && off > 1e-6) {
    const along = (dx * p.vx + dy * p.vy) / (sp * R);
    if (along < 0) behind = clamp01(-along) * clamp01(sp / 7);
  }
  const hiFrom = 0.85 * d.standingReach;
  const high = d.jumpReach - hiFrom > 1e-6 ? clamp01((bz - hiFrom) / (d.jumpReach - hiFrom)) : 0;
  const low = clamp01((0.75 - bz) / 0.65);
  const rvx = bvx - p.vx;
  const rvy = bvy - p.vy;
  const rel = Math.sqrt(rvx * rvx + rvy * rvy + bvz * bvz);
  const fast = clamp01((rel - FAST_BALL_SPEED) / 16);
  let tf = 1;
  if (typeof timeAvailable === 'number' && timeAvailable === timeAvailable) {
    tf = timeAvailable <= 0 ? 0.15 : 0.15 + 0.85 * clamp01(timeAvailable / REACTION_CATCH_SEC);
  }
  const ease = (1 - 0.5 * stretch * stretch) * (1 - 0.45 * behind) * (1 - 0.5 * Math.pow(high, 1.5)) * (1 - 0.5 * low)
    * (1 - 0.35 * fast * (1.3 - skill)) * tf;
  g.offset = off;
  g.height = bz;
  g.relSpeed = rel;
  g.behind = behind;
  g.high = high;
  g.low = low;
  g.ease = ease;
  g.timeFactor = tf;
  g.placement = high > 0.45 ? 'high' : low > 0.45 ? 'low' : behind > 0.35 ? 'behind him' : stretch > 0.45 ? 'outstretched' : 'in his frame';
  return ease;
}

// Receiver model. handsOn: 0..1 level of a defender's hands on the same ball (-1 = work it out from geometry),
// defSkill: that defender's d.ballSkill, tipped: the ball has been deflected.
function receiverProb(world, p, bx, by, bz, bvx, bvy, bvz, timeAvailable, handsOn, defSkill, tipped, g) {
  const d = p.d;
  const h = clamp01(d.hands);
  const tc = clamp01(d.trafficCatch);
  const cc = clamp01(d.contestedCatch);
  const ease = ballEase(p, bx, by, bz, bvx, bvy, bvz, timeAvailable, h, g);
  const near = nearestOpponent(world, p);
  const traffic = clamp01((TRAFFIC_RADIUS - near.dist) / (TRAFFIC_RADIUS - 0.5));
  let hit = 0;
  let c = handsOn;
  let ds = defSkill;
  if (near.idx >= 0) {
    const q = world.players[near.idx];
    if (near.closing > 0.5 && near.dist < 3) {
      // the hit at the catch: how hard he is closing and whether he gets there within HIT_WINDOW_SEC of the ball
      const ttc = near.dist > 0.6 ? (near.dist - 0.6) / near.closing : 0;
      hit = clamp01(near.closing / 7) * (0.5 + 0.5 * clamp01(num(q.d.hitPower, 0.5))) * clamp01(1 - ttc / HIT_WINDOW_SEC);
    }
    if (c < 0) {
      // estimate (qbEval): the nearest defender's hands are on the ball when the point is inside his full reach
      c = 0;
      ds = clamp01(num(q.d.ballSkill, 0.5));
      if (canReach(q, bx, by, bz)) {
        const qx = bx - q.x;
        const qy = by - q.y;
        c = clamp01(1.6 * (1 - Math.sqrt(qx * qx + qy * qy) / q.d.catchRadius));
      }
    }
  } else if (c < 0) c = 0;
  const pClean = 0.995 - 0.42 * Math.pow(1 - h, 1.8);
  let prob = pClean * Math.pow(ease, 1.5 - 0.9 * h);
  prob *= 1 - traffic * (0.5 - 0.46 * tc) - hit * (0.46 - 0.4 * tc);
  let contestLoss = 0.8 - 0.6 * cc + 0.5 * (ds - 0.5);
  contestLoss = contestLoss < 0.05 ? 0.05 : contestLoss > 0.95 ? 0.95 : contestLoss;
  prob *= 1 - c * contestLoss;
  prob *= 1 - rainOf(world) * 0.12 * (1.4 - h);
  if (tipped) prob *= 0.3 + 0.35 * cc;
  prob = prob < 0.01 ? 0.01 : prob > 0.995 ? 0.995 : prob;
  g.contest = clamp01(1 - near.dist / CONTEST_RADIUS);
  g.nearestOpponent = near.dist;
  g.nearestOpponentIdx = near.idx;
  g.traffic = traffic;
  g.hit = hit;
  g.handsOn = c;
  g.prob = prob;
  return prob;
}

// Defender model (interception). recvContest: 0..1 level of a receiver's hands on the same ball, recvSkill: his
// d.contestedCatch.
function defenderProb(world, p, bx, by, bz, bvx, bvy, bvz, timeAvailable, recvContest, recvSkill, tipped, g) {
  const d = p.d;
  const bs = clamp01(d.ballSkill);
  const ease = ballEase(p, bx, by, bz, bvx, bvy, bvz, timeAvailable, bs * 0.8, g);
  const near = nearestOpponent(world, p);
  let hands = INT_HANDS_BASE + INT_HANDS_SKILL * bs;
  if (hands < 0.03) hands = 0.03;
  let prob = hands * interceptionPosFactor(p) * Math.pow(ease, 1.7 - 0.8 * bs);
  // Securing a ball takes tracking it: with less than INT_TRACK_SEC on it (a bullet through his lane, a ball he
  // turned to late) most of what a defender gets his hands to is a deflection; so is a ball at the top of his jump.
  if (typeof timeAvailable === 'number' && timeAvailable === timeAvailable && timeAvailable < INT_TRACK_SEC) {
    const tr = timeAvailable > 0 ? timeAvailable / INT_TRACK_SEC : 0;
    prob *= 0.3 + 0.7 * tr * Math.sqrt(tr);
  }
  prob *= 1 - 0.45 * g.high * g.high;
  const diff = world.P && world.P.catchDifficulty > 0 ? world.P.catchDifficulty : 1;
  if (diff !== 1) prob = Math.pow(clamp01(prob), diff);
  if (recvContest > 0) prob *= 1 - recvContest * (0.25 + 0.5 * clamp01(recvSkill));
  prob *= 1 - rainOf(world) * 0.15 * (1.4 - bs);
  if (tipped) prob *= 0.75;
  prob = prob < 0.005 ? 0.005 : prob > 0.97 ? 0.97 : prob;
  g.contest = clamp01(1 - near.dist / CONTEST_RADIUS);
  g.nearestOpponent = near.dist;
  g.nearestOpponentIdx = near.idx;
  g.traffic = clamp01((TRAFFIC_RADIUS - near.dist) / (TRAFFIC_RADIUS - 0.5));
  g.hit = 0;
  g.handsOn = recvContest > 0 ? recvContest : 0;
  g.prob = prob;
  return prob;
}

function copyGeom(g, out) {
  out.offset = g.offset;
  out.height = g.height;
  out.relSpeed = g.relSpeed;
  out.contest = g.contest;
  out.nearestOpponent = g.nearestOpponent;
  out.nearestOpponentIdx = g.nearestOpponentIdx;
  out.prob = g.prob;
  out.traffic = g.traffic;
  out.hit = g.hit;
  out.handsOn = g.handsOn;
  out.behind = g.behind;
  out.high = g.high;
  out.low = g.low;
  out.ease = g.ease;
  out.timeFactor = g.timeFactor;
  out.placement = g.placement;
}

/**
 * Probability that `playerIdx` secures the ball. Pure: no draw, no event, writes only `out`.
 *
 * Two call forms:
 *   catchProbability(world, idx, bx, by, bz, bvx, bvy, bvz, out?)            positional (docs/SUBSYSTEMS.md 7.8)
 *   catchProbability(world, idx, { x, y, z, vx, vy, vz }, context?)           ball state + context
 * context / out (all optional inputs): timeAvailable (s he has tracked the ball; omit = ample), contestLevel (0..1
 *   level of an opponent's hands on the same ball; omit = estimated from the nearest opponent's reach),
 *   opponentSkill (that opponent's ballSkill / contestedCatch), tipped.
 * The same object receives the geometry: { offset (yd ball to body), height, relSpeed, contest (0..1 proximity of the
 *   nearest opponent within CONTEST_RADIUS), nearestOpponent (yd), nearestOpponentIdx, traffic, hit, handsOn, behind,
 *   high, low, ease, timeFactor, placement, prob }.
 *
 * Receiver:  p = pClean(hands) x ease^(1.5 - 0.9 hands) x traffic x contest x rain   (x 0.3..0.65 on a tipped ball)
 *   pClean   = 0.995 - 0.42 (1 - hands)^1.8
 *   ease     = (1 - 0.5 stretch^2)(1 - 0.45 behind)(1 - 0.5 high^1.5)(1 - 0.5 low)(1 - 0.35 fast (1.3 - hands)) x time     fast = clamp((relSpeed - 24) / 16)
 *   traffic  = 1 - traffic (0.5 - 0.46 trafficCatch) - hit (0.46 - 0.4 trafficCatch)
 *   contest  = 1 - handsOn x clamp(0.8 - 0.6 contestedCatch + 0.5 (defender ballSkill - 0.5), 0.05, 0.95)
 * Defender:  p = (0.08 + 0.62 ballSkill) x pos (DB 1, LB 0.8, DL 0.5) x ease^(1.7 - 0.8 ballSkill), ^ P.catchDifficulty,
 *            x (1 - receiverHandsOn (0.25 + 0.5 contestedCatch)).
 */
export function catchProbability(world, playerIdx, a, b, c, bvx, bvy, bvz, out) {
  const p = world.players[playerIdx];
  let bx;
  let by;
  let bz;
  let vx;
  let vy;
  let vz;
  let ctx;
  if (a !== null && typeof a === 'object') {
    bx = a.x;
    by = a.y;
    bz = a.z;
    vx = num(a.vx, 0);
    vy = num(a.vy, 0);
    vz = num(a.vz, 0);
    ctx = b;
  } else {
    bx = a;
    by = b;
    bz = c;
    vx = num(bvx, 0);
    vy = num(bvy, 0);
    vz = num(bvz, 0);
    ctx = out;
  }
  let t;
  let handsOn = -1;
  let skill = 0.5;
  let tipped = false;
  if (ctx) {
    if (typeof ctx.timeAvailable === 'number') t = ctx.timeAvailable;
    if (typeof ctx.contestLevel === 'number' && ctx.contestLevel === ctx.contestLevel) handsOn = clamp01(ctx.contestLevel);
    if (typeof ctx.opponentSkill === 'number') skill = clamp01(ctx.opponentSkill);
    tipped = ctx.tipped === true;
  }
  let prob;
  if (playerIdx < DEF_START) prob = receiverProb(world, p, bx, by, bz, vx, vy, vz, t, handsOn, skill, tipped, GEOM2);
  else prob = defenderProb(world, p, bx, by, bz, vx, vy, vz, t, handsOn > 0 ? handsOn : 0, skill, tipped, GEOM2);
  if (ctx) copyGeom(GEOM2, ctx);
  return prob;
}

// ---------------------------------------------------------------------------------------------------------------------
// Miss classification (pure geometry)
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Why did the ball not reach the intended receiver? Pure geometry.
 * geo = { fromX, fromY (release point), targetX, targetY, targetVx, targetVy (the receiver when the ball passed
 *         closest to him), ballX, ballY, ballZ (the ball at that moment), landX, landY (where it came down),
 *         reach (his catch radius, default 1.1), jumpReach (default 3.3), tipped?, throwaway? }
 * -> out = { kind, missBy (yd, horizontal distance from his frame at the closest pass), text }
 * kind: 'thrown_away' | 'deflected' | 'high' (over his head by less than 2 yd; more is 'overthrown') | 'low' |
 *       'catchable' (it was in reach and nobody took it) |
 *       'behind' | 'overled' (too far in front of a moving receiver) | 'overthrown' | 'underthrown' | 'wide'.
 */
export function classifyThrowMiss(geo, out) {
  const o = out || {};
  const reach = num(geo.reach, 1.1);
  const jump = num(geo.jumpReach, 3.3);
  const ox = geo.ballX - geo.targetX;
  const oy = geo.ballY - geo.targetY;
  const miss = Math.sqrt(ox * ox + oy * oy);
  const bz = num(geo.ballZ, 1.4);
  o.missBy = miss;
  if (geo.throwaway) {
    o.kind = 'thrown_away';
    o.text = 'thrown away';
    return o;
  }
  if (geo.tipped) {
    o.kind = 'deflected';
    o.text = 'deflected';
    return o;
  }
  if (miss <= reach) {
    if (bz > jump + 2) {
      o.kind = 'overthrown';
      o.text = `overthrown, ${(bz - jump).toFixed(1)} yd over his reach as it passed`;
    } else if (bz > jump) {
      o.kind = 'high';
      o.text = `too high, ${(bz - jump).toFixed(1)} yd over his reach`;
    } else if (bz < 0.25) {
      o.kind = 'low';
      o.text = 'low, in the dirt at his feet';
    } else {
      o.kind = 'catchable';
      o.text = 'catchable, but he never got his hands to it';
    }
    return o;
  }
  // direction of the throw and where the ball came down relative to the receiver
  let ux = geo.targetX - geo.fromX;
  let uy = geo.targetY - geo.fromY;
  const ul = Math.sqrt(ux * ux + uy * uy);
  if (ul > 1e-6) {
    ux /= ul;
    uy /= ul;
  } else {
    ux = 1;
    uy = 0;
  }
  const lx = num(geo.landX, geo.ballX) - geo.targetX;
  const ly = num(geo.landY, geo.ballY) - geo.targetY;
  const along = lx * ux + ly * uy;
  const lat = -lx * uy + ly * ux;
  const tvx = num(geo.targetVx, 0);
  const tvy = num(geo.targetVy, 0);
  const tsp = Math.sqrt(tvx * tvx + tvy * tvy);
  if (tsp > 2.5) {
    const mAlong = (ox * tvx + oy * tvy) / tsp;
    const crossing = Math.abs(tvx * ux + tvy * uy) / tsp < 0.75; // he is not running straight down the throw line
    if (crossing && Math.abs(mAlong) >= 0.7 * miss) {
      if (mAlong < 0) {
        o.kind = 'behind';
        o.text = `behind him by ${miss.toFixed(1)} yd`;
      } else {
        o.kind = 'overled';
        o.text = `led too far, ${miss.toFixed(1)} yd in front of him`;
      }
      return o;
    }
  }
  if (bz > jump && miss <= 2.5 * reach && along > 0) {
    o.kind = 'overthrown';
    o.text = `overthrown, ${(bz - jump).toFixed(1)} yd over his reach`;
  } else if (Math.abs(along) >= Math.abs(lat)) {
    if (along > 0) {
      o.kind = 'overthrown';
      o.text = `overthrown by ${Math.abs(along).toFixed(1)} yd`;
    } else {
      o.kind = 'underthrown';
      o.text = `underthrown by ${Math.abs(along).toFixed(1)} yd`;
    }
  } else {
    o.kind = 'wide';
    o.text = `wide by ${Math.abs(lat).toFixed(1)} yd`;
  }
  return o;
}

// ---------------------------------------------------------------------------------------------------------------------
// Runtime: who is tracking the ball, whose volume it is in
// ---------------------------------------------------------------------------------------------------------------------

/** Engine hook: nothing to prepare. */
export function init() {}

function fovOf(p) {
  return p.brain && p.brain.fovHalfAngle > 0 ? p.brain.fovHalfAngle : DEFAULT_FOV_HALF_ANGLE;
}

// Tick the current flight phase started (release, or the last deflection) and the share of his reaction time a
// player needs to pick the ball up again after a deflection.
function refTick(th) {
  return typeof th.tipTick === 'number' && th.tipTick >= 0 ? th.tipTick : th.tick;
}

function reactTicksFor(p, th) {
  const k = reactionTicks(p);
  if (typeof th.tipTick === 'number' && th.tipTick >= 0) {
    const h = Math.ceil(k * 0.6);
    return h < 1 ? 1 : h;
  }
  return k;
}

// Seconds a receiver has been tracking the ball. He picks it up his reaction time after the release - or, when his
// head can be on the passer (the passer within LOOK_BACK_HALF_ANGLE of where he faces: a hitch, a hot route, a back in
// the flat - not a man running away down the field), his reaction time after the START of the throwing motion, but
// never before the ball is out. After a deflection everybody starts again from the tip.
function receiverTrackTime(world, p, th) {
  let start = refTick(th) + reactTicksFor(p, th);
  if (!(typeof th.tipTick === 'number' && th.tipTick >= 0) && typeof th.windupTick === 'number' && th.windupTick >= 0
    && (p.x < world.losX + BACKFIELD_LOOK_DX || inVisionCone(p, gazeAngle(world, p.idx), LOOK_BACK_HALF_ANGLE, th.fromX, th.fromY))) {
    // (he has watched the throwing motion: his hands are coming up before the ball is out - worth up to
    // READY_HANDS_SEC of tracking on a short, fast throw)
    let s2 = th.windupTick + reactionTicks(p);
    const ready = th.tick - READY_HANDS_TICKS;
    if (s2 < ready) s2 = ready;
    if (s2 < start) start = s2;
  }
  return (world.tick - start) * DT;
}

// Reach volume of player p right now. Writes VOL = { tier, radius, top, bottom, t }.
const VOL = { tier: 0, radius: 0, top: 0, bottom: 0, t: 0 };
function volumeOf(world, p, th, vol) {
  const d = p.d;
  const tick = world.tick;
  const off = p.idx < DEF_START;
  let t = -1;
  if (off) {
    t = receiverTrackTime(world, p, th);
  } else if (th.seen && th.seen[p.idx] >= 0) {
    t = (tick - th.seen[p.idx]) * DT;
  }
  const scale = tipScale(world, p);
  const topScale = scale > 1 ? 1 + (scale - 1) * 0.5 : scale;
  const engaged = p.engagedWith >= 0;
  const bodyR = num(d.bodyRadius, 0.4) + 0.1;
  const shoulder = 0.82 * heightYd(d);
  if (t >= 0 && !engaged) {
    vol.tier = TIER_TRACKING;
    vol.t = t;
    vol.radius = catchRadius(p, t) * scale;
    vol.top = reachTop(p, t) * topScale;
    vol.bottom = t < EXTEND_SEC ? 0.35 : 0.1;
    if (!off && sawWindup(world, p, th)) {
      // his arms were already up when the ball came out
      const upR = (0.3 + 0.3 * clamp01(d.ballSkill)) * scale;
      if (vol.radius < upR) vol.radius = upR;
      if (vol.top < d.standingReach * topScale) vol.top = d.standingReach * topScale;
    }
    return vol;
  }
  if (!off && sawWindup(world, p, th)) {
    // hands up without tracking the ball (a rusher or an underneath defender who saw the throwing motion)
    vol.tier = TIER_HANDS_UP;
    vol.t = t < 0 ? 0 : t;
    // (a rusher locked up with a blocker has his hands on that blocker: one arm comes up late and nowhere near
    // full extension - ENGAGED_REACH_FRAC of his standing reach, roughly the top of his helmet)
    vol.radius = (0.3 + 0.3 * clamp01(d.ballSkill)) * (engaged ? 0.6 : 1) * scale;
    vol.top = d.standingReach * (engaged ? ENGAGED_REACH_FRAC : 1) * topScale;
    vol.bottom = 0.4;
    return vol;
  }
  vol.tier = TIER_BODY;
  vol.t = 0;
  vol.radius = (off ? bodyR : num(d.bodyRadius, 0.4)) * (off ? 1 : scale);
  vol.top = shoulder;
  vol.bottom = 0.2;
  return vol;
}

// True when the defender had his reaction time on the passer's throwing motion AND the passer is in his view.
function sawWindup(world, p, th) {
  const wt = th.windupTick;
  if (typeof wt !== 'number' || wt < 0) return false;
  if (world.tick - wt < reactionTicks(p)) return false;
  return inVisionCone(p, gazeAngle(world, p.idx), fovOf(p), th.fromX, th.fromY);
}

// Defenders pick the ball up once their reaction time has passed AND it is inside their field of view.
function updateSeen(world, th) {
  const players = world.players;
  const b = world.ball;
  const ref = refTick(th);
  const n = players.length;
  if (!th.seen || th.seen.length !== n) {
    th.seen = new Array(n);
    for (let i = 0; i < n; i++) th.seen[i] = -1;
  }
  for (let i = DEF_START; i < n; i++) {
    if (th.seen[i] >= 0) continue;
    const p = players[i];
    if (p.state === 'down') continue;
    if (world.tick - ref < reactTicksFor(p, th)) continue;
    if (inVisionCone(p, gazeAngle(world, i), fovOf(p), b.x, b.y)) th.seen[i] = world.tick;
  }
}

// Closest approach of this tick's ball segment to player p in his frame. Writes APP = { s, sStar, dist, x, y, z,
// endDist, nextIn }.
const APP = { s: 1, sStar: 1, dist: 0, x: 0, y: 0, z: 0, endDist: 0, nextDist: 0, nextZ: 0 };
function approach(b, p, app) {
  const hasPrev = typeof b.px === 'number' && typeof b.py === 'number' && typeof b.pz === 'number';
  const bx0 = hasPrev ? b.px : b.x;
  const by0 = hasPrev ? b.py : b.y;
  const bz0 = hasPrev ? b.pz : b.z;
  const r0x = bx0 - (p.x - p.vx * DT);
  const r0y = by0 - (p.y - p.vy * DT);
  const r1x = b.x - p.x;
  const r1y = b.y - p.y;
  const dx = r1x - r0x;
  const dy = r1y - r0y;
  const dd = dx * dx + dy * dy;
  let sStar = 1;
  if (dd > 1e-12) sStar = -(r0x * dx + r0y * dy) / dd;
  else sStar = 0;
  const s = sStar < 0 ? 0 : sStar > 1 ? 1 : sStar;
  const cx = r0x + dx * s;
  const cy = r0y + dy * s;
  app.s = s;
  app.sStar = sStar;
  app.dist = Math.sqrt(cx * cx + cy * cy);
  app.x = bx0 + (b.x - bx0) * s;
  app.y = by0 + (b.y - by0) * s;
  app.z = bz0 + (b.z - bz0) * s;
  app.endDist = Math.sqrt(r1x * r1x + r1y * r1y);
  const nx = r1x + dx;
  const ny = r1y + dy;
  app.nextDist = Math.sqrt(nx * nx + ny * ny);
  app.nextZ = b.z + (b.z - bz0);
  return app;
}

// "12.3 yd downfield" / "2.0 yd behind the line" (never "-0.0 yd downfield").
function downfieldText(dx) {
  const v = Math.round(dx * 10) / 10;
  if (v < 0) return `${(-v).toFixed(1)} yd behind the line`;
  return `${(v === 0 ? 0 : v).toFixed(1)} yd downfield`;
}

function eligibleToPlay(p, th, tick) {
  if (!p || p.idx === th.passerIdx || p.state === 'down') return false;
  if (p.idx < DEF_START) {
    if (!p.eligible) return false;
    if (p.oob) return false; // went out of bounds: may not be the first to touch it
    if (th.throwaway) return false; // nobody is running under a ball thrown away on purpose
    if (p.engagedWith >= 0) return false; // hands tied up in a block
    if (p.idx !== th.targetIdx && !th.tipped) {
      // A team-mate the ball was not thrown to plays it only if he is actually on it: not while he is pass
      // protecting, and only once he has had his reaction time on a ball he has seen (a back with his eyes on his
      // rusher does not pluck a bullet out of the air 0.08 s after the release).
      if (p.state === 'protect' || p.state === 'block') return false;
      if (p.state !== 'track_ball') {
        const seen = th.seen ? th.seen[p.idx] : -1;
        if (!(seen >= 0) || tick - seen < reactionTicks(p)) return false;
      }
    }
  }
  if (p.stun > 0) return false;
  return true;
}

function nearestReceiverDist(world, x, y, exceptIdx) {
  const players = world.players;
  const n = DEF_START < players.length ? DEF_START : players.length;
  let best = Infinity;
  for (let i = 0; i < n; i++) {
    const q = players[i];
    if (!q.eligible || i === exceptIdx || q.state === 'down') continue;
    const dx = q.x - x;
    const dy = q.y - y;
    const d2 = dx * dx + dy * dy;
    if (d2 < best) best = d2;
  }
  return Math.sqrt(best);
}

/** Ball speed (yd/s) at or above which a batted pass gets the full 2 yd/s pop-up. */
export const BAT_POP_FULL_SPEED = 14;

// Deflect the ball off player p at the touch point. frac = how far out on the fingertips (0 flush, 1 fingertips).
function deflect(world, p, mode, px, py, pz, frac) {
  const b = world.ball;
  let nx = px - p.x;
  let ny = py - p.y;
  const nl = Math.sqrt(nx * nx + ny * ny);
  if (nl > 1e-6) {
    nx /= nl;
    ny /= nl;
  } else {
    nx = 0;
    ny = 0;
  }
  b.x = px;
  b.y = py;
  b.z = pz < 0.05 ? 0.05 : pz;
  if (mode === 'bat') {
    // a raised hand on a passing ball: it loses most of its pace and pops up
    // (the pop comes from the ball's own pace: a pass at BAT_POP_FULL_SPEED or faster pops up 2 yd/s, a ball that
    // has already been deflected and is only dropping barely rises again - it is not batted around for seconds)
    const keep = 0.12 + 0.25 * frac;
    const pace = Math.sqrt(b.vx * b.vx + b.vy * b.vy + b.vz * b.vz) / BAT_POP_FULL_SPEED;
    b.vx = b.vx * keep + nx * 2.5 * frac + p.vx * 0.2;
    b.vy = b.vy * keep + ny * 2.5 * frac + p.vy * 0.2;
    b.vz = Math.abs(b.vz) * 0.3 + 2 * (pace > 1 ? 1 : pace);
  } else if (mode === 'swat') {
    // a defender playing the ball at the catch point knocks it down
    const keep = 0.2 + 0.25 * frac;
    b.vx = b.vx * keep + p.vx * 0.4 + nx * frac;
    b.vy = b.vy * keep + p.vy * 0.4 + ny * frac;
    b.vz = -2 - 2 * (1 - frac);
  } else if (mode === 'drop') {
    // off the receiver's hands: it bobbles up and travels with him for a moment
    b.vx = b.vx * 0.2 + p.vx * 0.6 + nx * frac;
    b.vy = b.vy * 0.2 + p.vy * 0.6 + ny * frac;
    b.vz = 1.2 + 1.2 * frac;
  } else {
    // off a body
    b.vx = b.vx * 0.2 + p.vx * 0.3 + nx;
    b.vy = b.vy * 0.2 + p.vy * 0.3 + ny;
    b.vz = -1;
  }
  b.px = b.x;
  b.py = b.y;
  b.pz = b.z;
  const th = b.throw;
  th.tipped = true;
  th.tipTick = world.tick;
  th.tippedByIdx = p.idx;
  if (th.seen) for (let i = 0; i < th.seen.length; i++) th.seen[i] = -1;
}

function markTried(th, idx) {
  if (th.tried.indexOf(idx) < 0) th.tried.push(idx);
}

/**
 * Will a player who secures the ball at his current spot get his feet down in bounds? He has to be inside the
 * lines now and still inside after the time his feet need (0.15 s at agility 0, 0.05 s at 99: the toe-tap).
 */
export function feetInBounds(player) {
  if (!inBounds(player.x, player.y)) return false;
  const agi = player.attrs ? num(player.attrs.agi, 50) : 50;
  const ts = 0.15 - 0.1 * clamp01(agi / 99);
  return inBounds(player.x + player.vx * ts, player.y + player.vy * ts);
}

function secure(world, p) {
  const b = world.ball;
  const st = world.stats;
  b.state = 'held';
  b.carrier = p.idx;
  b.x = p.x;
  b.y = p.y;
  b.z = pzClamp(b.z);
  b.vx = p.vx;
  b.vy = p.vy;
  b.vz = 0;
  p.state = 'carrier';
  if (st) {
    st.catchTick = world.tick;
    st.catchX = p.x;
    st.catchY = p.y;
    st.catcherIdx = p.idx;
  }
}

function pzClamp(z) {
  return z < 0.3 ? 0.3 : z;
}

function eventData(g, prob, roll, px, py, vol, extra) {
  const data = {
    offset: r2(g.offset), height: r2(g.height), relSpeed: r2(g.relSpeed), contest: r2(g.contest),
    nearestOpponent: Number.isFinite(g.nearestOpponent) ? r2(g.nearestOpponent) : -1, prob: r2(prob), roll: r2(roll),
    x: r2(px), y: r2(py), traffic: r2(g.traffic), hit: r2(g.hit), handsOn: r2(g.handsOn), placement: g.placement,
    timeAvailable: r2(vol.t), ease: r2(g.ease),
  };
  if (extra) for (const k in extra) data[k] = extra[k];
  return data;
}

function outOfBoundsCatch(world, p, data, intercepting) {
  const b = world.ball;
  b.state = 'loose';
  b.vx = 0;
  b.vy = 0;
  b.vz = 0;
  const yLand = p.y + p.vy * 0.15;
  const side = p.y <= 0 || p.y >= FIELD.WIDTH || yLand <= 0 || yLand >= FIELD.WIDTH ? 'sideline' : 'end line';
  emit(world, 'incomplete', {
    actor: p,
    text: `${p.id} ${intercepting ? 'gets his hands on it' : 'makes the catch'} but cannot get his feet down inside the ${side}: incomplete.`,
    data,
  });
  endPlay(world, 'incomplete', { x: b.x, y: b.y });
}

// Best opposing hands on the ball at the touch point: for a receiver's attempt the defenders, for a defender's
// attempt the eligible receivers. Writes RIVAL = { idx, level (0..1), late (not tracking: cannot catch it) }.
const RIVAL = { idx: -1, level: 0, late: false };
const VOL2 = { tier: 0, radius: 0, top: 0, bottom: 0, t: 0 };
function findRival(world, p, th, px, py, pz) {
  const players = world.players;
  const off = p.idx < DEF_START;
  const from = off ? DEF_START : 0;
  const to = off ? players.length : (DEF_START < players.length ? DEF_START : players.length);
  RIVAL.idx = -1;
  RIVAL.level = 0;
  RIVAL.late = false;
  for (let i = from; i < to; i++) {
    const q = players[i];
    if (!q || q.state === 'down' || q.stun > 0 || q.engagedWith >= 0) continue;
    if (!off && !eligibleToPlay(q, th, world.tick)) continue; // same rule as playing it first (throwaway, out of bounds, not on it)
    const dx = px - q.x;
    const dy = py - q.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    volumeOf(world, q, th, VOL2);
    let level = 0;
    let late = false;
    if (VOL2.tier === TIER_TRACKING) {
      if (dist <= VOL2.radius && pz >= VOL2.bottom && pz <= VOL2.top) level = clamp01(1.6 * (1 - dist / VOL2.radius));
    } else if (off) {
      // a defender who never found the ball plays the receiver's hands late: a weaker contest, and he cannot catch it
      const reach = q.d.catchRadius * tipScale(world, q);
      if (dist <= reach && pz <= q.d.standingReach) {
        level = 0.45 * clamp01(1.6 * (1 - dist / reach));
        late = true;
      }
    }
    if (level > RIVAL.level) {
      RIVAL.level = level;
      RIVAL.idx = i;
      RIVAL.late = late;
    }
  }
  return RIVAL;
}

// ---------------------------------------------------------------------------------------------------------------------
// resolve
// ---------------------------------------------------------------------------------------------------------------------

const APP2 = { s: 1, sStar: 1, dist: 0, x: 0, y: 0, z: 0, endDist: 0, nextDist: 0, nextZ: 0 };

/**
 * One tick of ball-versus-hands. See the header. Returns true when the ball left the air.
 */
export function resolve(world) {
  const b = world.ball;
  const th = b.throw;
  if (b.state !== 'air' || !th) return false;
  if (world.tick - th.tick < MIN_FLIGHT_TICKS) return false;
  if (!th.tried) th.tried = [];
  updateSeen(world, th);
  const players = world.players;

  for (let pass = 0; pass < 3; pass++) {
    // the first player whose hands the ball reaches on this tick's segment
    let best = -1;
    let bestS = Infinity;
    let bestFrac = Infinity;
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      if (!eligibleToPlay(p, th, world.tick)) continue;
      if (th.tried.indexOf(i) >= 0) continue;
      approach(b, p, APP);
      // cheap reject: nowhere near
      if (APP.dist > 2.2 && APP.endDist > 2.2) continue;
      volumeOf(world, p, th, VOL);
      let s = APP.s;
      let dist = APP.dist;
      let z = APP.z;
      let inVol = dist <= VOL.radius && z >= VOL.bottom && z <= VOL.top;
      const endIn = APP.endDist <= VOL.radius && b.z >= VOL.bottom && b.z <= VOL.top;
      if (!inVol && endIn) {
        inVol = true;
        s = 1;
        dist = APP.endDist;
        z = b.z;
      }
      if (!inVol) continue;
      // still closing and still catchable next tick -> wait for the better ball
      if (APP.sStar > 1 && APP.nextDist <= VOL.radius && APP.nextZ >= VOL.bottom && APP.nextZ <= VOL.top) continue;
      const frac = VOL.radius > 1e-9 ? dist / VOL.radius : 1;
      if (s < bestS - 1e-9 || (Math.abs(s - bestS) <= 1e-9 && frac < bestFrac)) {
        best = i;
        bestS = s;
        bestFrac = frac;
      }
    }
    if (best < 0) return false;
    const outcome = attempt(world, players[best], th);
    if (outcome === 1) return true; // out of the air
    if (outcome === 2) return false; // touched: the ball is live with a new velocity
    // outcome 0: he could not get a hand on it; somebody else may still play it this tick
  }
  return false;
}

// One player's attempt. Returns 1 = ball secured / play dead, 2 = ball touched and still live, 0 = untouched.
function attempt(world, p, th) {
  const b = world.ball;
  const st = world.stats;
  approach(b, p, APP2);
  volumeOf(world, p, th, VOL);
  let px = APP2.x;
  let py = APP2.y;
  let pz = APP2.z;
  let dist = APP2.dist;
  if (!(dist <= VOL.radius && pz >= VOL.bottom && pz <= VOL.top)) {
    px = b.x;
    py = b.y;
    pz = b.z;
    dist = APP2.endDist;
  }
  const frac = VOL.radius > 1e-9 ? clamp01(dist / VOL.radius) : 1;
  const off = p.idx < DEF_START;
  const tipped = th.tipped === true;
  const target = th.targetIdx >= 0 ? world.players[th.targetIdx] : null;
  markTried(th, p.idx);

  if (off) {
    const rival = findRival(world, p, th, px, py, pz);
    const rIdx = rival.idx;
    const rLevel = rival.level;
    const rLate = rival.late;
    const def = rIdx >= 0 ? world.players[rIdx] : null;
    const prob = receiverProb(world, p, px, py, pz, b.vx, b.vy, b.vz, VOL.t, rLevel, def ? clamp01(def.d.ballSkill) : 0.5, tipped, GEOM);
    const roll = rngNext(world.rng);
    const sep = GEOM.nearestOpponent;
    const data = eventData(GEOM, prob, roll, px, py, VOL, {
      separation: Number.isFinite(sep) ? r2(sep) : -1, depth: r2(p.x - world.losX), tipped,
      contestedBy: def ? def.id : null,
    });
    if (roll < prob) {
      if (!feetInBounds(p)) {
        outOfBoundsCatch(world, p, data, false);
        return 1;
      }
      secure(world, p);
      const sepText = Number.isFinite(sep) ? `${sep.toFixed(1)} yd of separation` : 'nobody near him';
      emit(world, 'catch', {
        actor: p,
        text: `${p.id} ${tipped ? 'grabs the deflection' : rLevel > 0.25 ? 'wins the contested catch' : 'makes the catch'} ${downfieldText(p.x - world.losX)} (ball ${GEOM.placement}, ${GEOM.offset.toFixed(1)} yd from his body at ${pz.toFixed(1)} yd high, ${sepText}, catch chance ${(prob * 100).toFixed(0)}%).`,
        data,
      });
      return 1;
    }
    // not caught: a defender with his hands on the ball may take it away
    if (def && !rLate && rLevel > 0) {
      const pInt = defenderProb(world, def, px, py, pz, b.vx, b.vy, b.vz, th.seen ? (world.tick - th.seen[rIdx]) * DT : 0, 0, 0, tipped, GEOM2);
      const q = pInt * rLevel * 0.6;
      if (roll < prob + (1 - prob) * q) {
        markTried(th, rIdx);
        data.intProb = r2(q);
        if (!feetInBounds(def)) {
          outOfBoundsCatch(world, def, data, true);
          return 1;
        }
        secure(world, def);
        if (st) st.interceptedByIdx = rIdx;
        emit(world, 'interception', {
          actor: def,
          target: p,
          text: `${def.id} takes the contested ball away from ${p.id}: intercepted ${downfieldText(def.x - world.losX)}.`,
          data,
        });
        return 1;
      }
    }
    const defCaused = def && rLevel > 0.2;
    const hitCaused = !defCaused && GEOM.nearestOpponentIdx >= 0 && (GEOM.hit > 0.25 || GEOM.traffic > 0.6);
    if (defCaused) {
      markTried(th, rIdx);
      emit(world, 'pbu', {
        actor: def,
        target: p,
        text: rLate
          ? `${def.id} never saw the ball but rakes ${p.id}'s hands at the catch: pass broken up (catch chance was ${(prob * 100).toFixed(0)}%).`
          : `${def.id} gets a hand in with ${p.id} at the catch point: pass broken up (catch chance was ${(prob * 100).toFixed(0)}%).`,
        data,
      });
      deflect(world, def, 'swat', px, py, pz, frac);
    } else if (hitCaused) {
      const hitter = world.players[GEOM.nearestOpponentIdx];
      emit(world, 'pbu', {
        actor: hitter,
        target: p,
        text: `${hitter.id} arrives with the ball (${GEOM.nearestOpponent.toFixed(1)} yd away, closing) and ${p.id} cannot hold on: pass broken up.`,
        data,
      });
      deflect(world, p, 'drop', px, py, pz, frac);
    } else {
      // (a deflected ball he could not pull in is not a drop: the incompletion is logged when it lands)
      if (!tipped) {
        emit(world, 'drop', {
          actor: p,
          text: `${p.id} drops it (ball ${GEOM.placement}, ${GEOM.offset.toFixed(1)} yd from his body, catch chance ${(prob * 100).toFixed(0)}%).`,
          data,
        });
      }
      deflect(world, p, 'drop', px, py, pz, frac);
    }
    return 2;
  }

  // ---- a defender
  const recvDist = nearestReceiverDist(world, px, py, -1);
  const kind = recvDist <= PBU_RANGE ? 'pbu' : 'tip';
  if (VOL.tier === TIER_BODY) {
    // he never saw it: the ball hits him
    GEOM.offset = dist;
    GEOM.height = pz;
    GEOM.relSpeed = Math.sqrt(b.vx * b.vx + b.vy * b.vy + b.vz * b.vz);
    GEOM.contest = 0;
    GEOM.nearestOpponent = recvDist;
    GEOM.traffic = 0;
    GEOM.hit = 0;
    GEOM.handsOn = 0;
    GEOM.placement = 'off his body';
    GEOM.ease = 0;
    const data = eventData(GEOM, 0, 0, px, py, VOL, { sawBall: false });
    emit(world, kind, {
      actor: p,
      target: target || undefined,
      text: `The ball hits ${p.id}, who never saw it coming, and bounces away.`,
      data,
    });
    deflect(world, p, 'body', px, py, pz, frac);
    return 2;
  }
  if (VOL.tier === TIER_HANDS_UP) {
    // arms up on the throwing motion, no time to track the ball: does a hand find it?
    const bs = clamp01(p.d.ballSkill);
    const sp = Math.sqrt(b.vx * b.vx + b.vy * b.vy + b.vz * b.vz);
    let prob = (0.15 + 0.55 * bs) * (1 - 0.5 * frac) * (1 - 0.3 * clamp01((sp - 17) / 18));
    prob = prob < 0.02 ? 0.02 : prob > 0.9 ? 0.9 : prob;
    const roll = rngNext(world.rng);
    if (roll >= prob) return 0;
    GEOM.offset = dist;
    GEOM.height = pz;
    GEOM.relSpeed = sp;
    GEOM.contest = 0;
    GEOM.nearestOpponent = recvDist;
    GEOM.traffic = 0;
    GEOM.hit = 0;
    GEOM.handsOn = 0;
    GEOM.placement = 'raised hands';
    GEOM.ease = 0;
    const data = eventData(GEOM, prob, roll, px, py, VOL, { sawBall: false, engaged: p.engagedWith >= 0 });
    emit(world, kind, {
      actor: p,
      target: target || undefined,
      text: `${p.id} gets his hands up and bats the pass ${(px - world.losX).toFixed(1)} yd from the line (ball ${pz.toFixed(1)} yd high, his reach ${VOL.top.toFixed(1)} yd).`,
      data,
    });
    deflect(world, p, 'bat', px, py, pz, frac);
    return 2;
  }
  // tracking the ball: interception or deflection
  const rival = findRival(world, p, th, px, py, pz);
  const rIdx = rival.idx;
  const rLevel = rival.level;
  const recv = rIdx >= 0 ? world.players[rIdx] : null;
  const prob = defenderProb(world, p, px, py, pz, b.vx, b.vy, b.vz, VOL.t, rLevel, recv ? recv.d.contestedCatch : 0, tipped, GEOM);
  const roll = rngNext(world.rng);
  const data = eventData(GEOM, prob, roll, px, py, VOL, {
    sawBall: true, depth: r2(p.x - world.losX), tipped, contestedBy: recv ? recv.id : null, receiverDist: Number.isFinite(recvDist) ? r2(recvDist) : -1,
  });
  if (roll < prob) {
    if (!feetInBounds(p)) {
      outOfBoundsCatch(world, p, data, true);
      return 1;
    }
    secure(world, p);
    if (st) st.interceptedByIdx = p.idx;
    emit(world, 'interception', {
      actor: p,
      target: target || undefined,
      text: `${p.id} ${tipped ? 'picks off the deflection' : recvDist <= PBU_RANGE ? 'undercuts the throw and intercepts it' : 'steps into the lane and intercepts it'} ${downfieldText(p.x - world.losX)} (ball ${GEOM.placement}, ${GEOM.offset.toFixed(1)} yd from his body, interception chance ${(prob * 100).toFixed(0)}%).`,
      data,
    });
    return 1;
  }
  if (recv && rLevel > 0) {
    // the receiver also has his hands on it: he may come down with it
    const pRecv = receiverProb(world, recv, px, py, pz, b.vx, b.vy, b.vz, receiverTrackTime(world, recv, th), clamp01(1.6 * (1 - frac)), clamp01(p.d.ballSkill), tipped, GEOM2);
    // (0.6 at an average contested-catch rating: strong hands take a 50/50 ball back, weak ones lose it)
    const q = pRecv * rLevel * (WREST_BASE + WREST_SKILL * clamp01(recv.d.contestedCatch));
    if (roll < prob + (1 - prob) * q) {
      markTried(th, rIdx);
      data.catchProb = r2(q);
      if (!feetInBounds(recv)) {
        outOfBoundsCatch(world, recv, data, false);
        return 1;
      }
      secure(world, recv);
      emit(world, 'catch', {
        actor: recv,
        text: `${recv.id} wins the ball away from ${p.id} at the catch point ${downfieldText(recv.x - world.losX)}.`,
        data,
      });
      return 1;
    }
    markTried(th, rIdx);
  }
  emit(world, kind, {
    actor: p,
    target: recv || target || undefined,
    text: kind === 'pbu'
      ? `${p.id} gets to the catch point first and knocks the pass away (interception chance was ${(prob * 100).toFixed(0)}%).`
      : `${p.id} is in the throwing lane and tips the pass ${(px - world.losX).toFixed(1)} yd downfield (interception chance was ${(prob * 100).toFixed(0)}%).`,
    data,
  });
  deflect(world, p, kind === 'pbu' ? 'swat' : 'bat', px, py, pz, frac);
  return 2;
}
