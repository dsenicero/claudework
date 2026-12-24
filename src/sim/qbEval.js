// BASELINE STUB - to be replaced.
// =====================================================================================================================
// WORK ORDER: qbEval.js - the quarterback's eyes and arithmetic: for one receiver, where would the ball meet him,
// who can get there, is the throwing lane clean, how open is the window, what are the odds.
// =====================================================================================================================
// Not called by the engine directly. Callers: qbBrain.update (decisions), analysis (window / lane telemetry).
//   init(world)                                   once after createWorld.
//   evaluateTarget(world, receiverIdx, out?)      full evaluation of one receiver as the QB sees him NOW (see the
//                                                 field list on the function). Pure: no events, no draws, no writes
//                                                 except `out`.
//   evaluateAll(world)                            evaluates every eligible receiver and writes
//                                                 world.metrics.laneBlocked[idx] (0/1) and .windowScore[idx] (0..1).
//                                                 qbBrain calls it every EVAL_EVERY_TICKS while he holds the ball.
//   laneObstruction(world, fx, fy, tx, ty, out?)  is a perceived defender in the throwing lane between two points.
//   leadPoint(world, receiverIdx, speed, extraDelay, out?)  where a ball thrown now at `speed` meets the receiver.
//
// Reads:  everything about other players ONLY through perception.observe(world, qbIdx, ...): reaction-delayed
//         positions / velocities. The QB's own state directly. world.P.{airDrag, qbRiskScale}. The QB may use his
//         own play (routeRunner.expectedPosition) for anticipation; he may NOT read defenders' assignments, the
//         coverage id, or d.* of opponents (use generic speeds: DEFENDER_CLOSE_SPEED).
// Writes: world.metrics.laneBlocked / windowScore (evaluateAll only). Nothing else.
// Events: none (qbBrain narrates decisions with the numbers this module returns).
//
// Integrity rule 4: a defender sitting in the throwing lane must lower the evaluation (laneBlocked, lower
// completionProb, higher interceptionProb) even when the receiver has several yards of separation.
//
// What the full version must add: the vision cone (world.qb.visionHalfAngle: receivers / defenders outside the cone
// are evaluated from stale information), trajectory-aware lane test (ball height over each underneath defender for
// the chosen throw type against his reach x P.tipReachScale), defender closing velocity toward the catch point,
// leverage (inside / outside / over / under), sticks awareness (world.firstDownX), anticipation throws from
// routeRunner.expectedPosition x d.anticipationLead, a completion model built on catch.catchProbability and the
// passer's d.accuracySigmaAt(dist), throw-type selection (bullet / touch / lob / back shoulder).

import { FIELD, OFFENSE_COUNT } from '../core/constants.js';
import { observe } from './perception.js';
import { estimateFlightTime, throwSpeed } from './ball.js';

/** qbBrain refreshes the per-receiver metrics this often (ticks). */
export const EVAL_EVERY_TICKS = 6;
/** A defender within this lateral distance (yd) of the ball's path obstructs the lane. */
export const LANE_HALF_WIDTH = 1.3;
/** Generic closing speed (yd/s) the QB assumes for any defender, and the reaction he grants them (s). */
export const DEFENDER_CLOSE_SPEED = 8.5;
export const DEFENDER_REACT_SEC = 0.3;
/** Caps on the lead computation (yd, s) so an out-of-range receiver cannot run the estimate away. */
export const MAX_LEAD_DIST = 65;
export const MAX_LEAD_SEC = 3.5;
/** Lead points are kept this far (yd) inside the sidelines and the end line. */
export const FIELD_MARGIN = 2;
/** Defender-free radius (yd) at the catch point that counts as a fully open window. */
export const OPEN_WINDOW_YD = 3;

const REC = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };
const DEF = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };
const LEAD = { x: 0, y: 0, t: 0, dist: 0 };
const LANE = { blocked: false, defenderIdx: -1, clearance: 0, t: 0 };
const EVAL = {};

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Engine hook: nothing to prepare in the stub. */
export function init(world) {
  world.qb.lastEval = null;
}

/**
 * Where a ball released `extraDelay` seconds from now at `speed` yd/s meets the receiver, assuming he keeps his
 * perceived velocity. out = { x, y, t (flight time, s), dist (yd) }.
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
    // He knows where the field ends: never lead a receiver out of bounds.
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

/**
 * Throwing-lane test between (fx, fy) and (tx, ty): the perceived defender nearest the path over the middle of the
 * flight (10%..85% of the way; a defender at the catch point is a window problem, not a lane problem).
 * out = { blocked, defenderIdx, clearance (yd from the path, Infinity when nobody is near), t (0..1 along the path) }.
 */
export function laneObstruction(world, fx, fy, tx, ty, out) {
  const o = out || {};
  const qIdx = world.qb.idx;
  const ax = tx - fx;
  const ay = ty - fy;
  const l2 = ax * ax + ay * ay;
  let best = -1;
  let bestD = Infinity;
  let bestT = 0;
  if (l2 > 1e-6) {
    for (let i = OFFENSE_COUNT; i < world.players.length; i++) {
      if (world.players[i].state === 'down') continue;
      observe(world, qIdx, i, DEF);
      const t = ((DEF.x - fx) * ax + (DEF.y - fy) * ay) / l2;
      if (t < 0.1 || t > 0.85) continue;
      const px = fx + ax * t - DEF.x;
      const py = fy + ay * t - DEF.y;
      const d = Math.sqrt(px * px + py * py);
      if (d < bestD) {
        bestD = d;
        best = i;
        bestT = t;
      }
    }
  }
  o.blocked = bestD < LANE_HALF_WIDTH;
  o.defenderIdx = best;
  o.clearance = bestD;
  o.t = bestT;
  return o;
}

/**
 * Evaluate one receiver as the quarterback perceives the field right now.
 * out = {
 *   receiverIdx,
 *   aimX, aimY          lead point for a bullet released after his remaining windup (field frame)
 *   dist, flightTime    yards and seconds of that throw
 *   separation          yards from the receiver (perceived) to the nearest perceived defender
 *   nearestDefenderIdx
 *   arrivalMargin       yards the closest defender would still be from the catch point when the ball arrives,
 *                       granting him DEFENDER_REACT_SEC and DEFENDER_CLOSE_SPEED
 *   laneBlocked, laneDefenderIdx, laneClearance
 *   windowScore         0..1 = arrivalMargin / OPEN_WINDOW_YD, halved when the lane is blocked
 *   completionProb, interceptionProb   heuristic estimates (see body)
 *   throwType           'bullet' | 'lob' suggested by distance
 * }
 */
export function evaluateTarget(world, receiverIdx, out) {
  const o = out || {};
  const q = world.players[world.qb.idx];
  const windup = world.qb.windup > 0 ? world.qb.windup : q.d.releaseTime;
  const type0 = 'bullet';
  leadPoint(world, receiverIdx, throwSpeed(q.d, type0), windup, LEAD);
  const type = LEAD.dist > 30 ? 'lob' : 'bullet';
  if (type !== type0) leadPoint(world, receiverIdx, throwSpeed(q.d, type), windup, LEAD);
  observe(world, q.idx, receiverIdx, REC);
  let sep = Infinity;
  let nearest = -1;
  let margin = Infinity;
  const total = windup + LEAD.t;
  for (let i = OFFENSE_COUNT; i < world.players.length; i++) {
    if (world.players[i].state === 'down') continue;
    observe(world, q.idx, i, DEF);
    const dx = DEF.x - REC.x;
    const dy = DEF.y - REC.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d < sep) {
      sep = d;
      nearest = i;
    }
    const cx = DEF.x - LEAD.x;
    const cy = DEF.y - LEAD.y;
    const run = DEFENDER_CLOSE_SPEED * Math.max(0, total - DEFENDER_REACT_SEC);
    const m = Math.max(0, Math.sqrt(cx * cx + cy * cy) - run);
    if (m < margin) margin = m;
  }
  laneObstruction(world, q.x, q.y, LEAD.x, LEAD.y, LANE);
  let window = clamp01(margin / OPEN_WINDOW_YD);
  // Even a covered receiver has SOME window when the nearest defender is not on his hip right now.
  const now = clamp01(sep / (2 * OPEN_WINDOW_YD));
  if (now * 0.5 > window) window = now * 0.5;
  if (LANE.blocked) window *= 0.5;
  const risk = world.P && world.P.qbRiskScale > 0 ? world.P.qbRiskScale : 1;
  o.receiverIdx = receiverIdx;
  o.aimX = LEAD.x;
  o.aimY = LEAD.y;
  o.dist = LEAD.dist;
  o.flightTime = LEAD.t;
  o.separation = sep;
  o.nearestDefenderIdx = nearest;
  o.arrivalMargin = margin;
  o.laneBlocked = LANE.blocked;
  o.laneDefenderIdx = LANE.blocked ? LANE.defenderIdx : -1;
  o.laneClearance = LANE.clearance;
  o.windowScore = window;
  // Heuristics for the Result's estCompletionProb / estInterceptionProb; the full model replaces them.
  let comp = 0.3 + 0.6 * window - 0.004 * LEAD.dist - (LANE.blocked ? 0.2 : 0);
  comp = comp < 0.02 ? 0.02 : comp > 0.95 ? 0.95 : comp;
  let pick = (0.02 + 0.12 * (1 - window) + (LANE.blocked ? 0.18 : 0)) * risk;
  pick = pick < 0 ? 0 : pick > 0.6 ? 0.6 : pick;
  o.completionProb = comp;
  o.interceptionProb = pick;
  o.throwType = type;
  return o;
}

/** Evaluate every eligible receiver and publish the lane / window metrics. */
export function evaluateAll(world) {
  const m = world.metrics;
  for (let k = 0; k < world.eligible.length; k++) {
    const idx = world.eligible[k];
    evaluateTarget(world, idx, EVAL);
    m.laneBlocked[idx] = EVAL.laneBlocked ? 1 : 0;
    m.windowScore[idx] = EVAL.windowScore;
  }
  m.tick = world.tick;
}
