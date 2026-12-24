// BASELINE STUB - to be replaced.
// =====================================================================================================================
// WORK ORDER: catch.js - the catch point: who can reach the ball, contested catches, interceptions, PBUs, drops.
// =====================================================================================================================
// Engine contract:
//   init(world)       once after createWorld (nothing to do in the stub).
//   resolve(world)    called by ball.update() every tick the ball is in the air, AFTER the ball has moved.
//                     Returns true when it took the ball out of the air (catch, interception, drop, PBU).
//
// Reads:  world.ball (position / velocity / throw), players' x, y, vx, vy, state, eligible, d.{catchRadius,
//         jumpReach, standingReach, reactionTime (via perception.reactionTicks), hands, trafficCatch, contestedCatch, ballSkill}, world.P.catchDifficulty.
// Writes: world.ball.{state, carrier, throw.tried}, the catcher's player.state ('carrier'),
//         world.stats.{catchTick, catchX, catchY, catcherIdx, interceptedByIdx}, world.rng (1 draw per attempt).
// Events (each carries the geometry in data: offset, height, relSpeed, contest, nearestOpponent, prob, roll):
//   'catch' (offense secures it), 'drop' (offense fails) + endPlay('incomplete'),
//   'interception' (defense secures it), 'pbu' (defender gets a hand on it but cannot hold it) + endPlay('incomplete'),
//   'incomplete' when the catch is made out of bounds.
//
// Integrity rule: the catch is NOT a dice roll divorced from geometry. The probability comes from the ball-to-hands
// offset, ball height against the player's reach, closing speed, the nearest opponent, and the relevant attributes;
// one seeded draw decides it and the draw is logged.
//
// What the full version must add:
//   * simultaneous contests (receiver and defender both in reach on the same tick: compare, do not just take the
//     nearest), tipped balls that stay alive, hand position (facing the ball vs over the shoulder), body control at
//     the sideline (two feet), rain, hits at the catch point (pursuit) knocking the ball loose;
//   * defender undercut: a PBU / tip when the ball passes within reach even if he is not the nearest player.
// Helpers other modules rely on: catchProbability (qbEval uses it for estCompletionProb), canReach.

import { inBounds } from '../core/constants.js';
import { rngNext } from '../core/rng.js';
import { emit, endPlay } from './events.js';
import { reactionTicks } from './perception.js';
import { DEF_START } from './world.js';

/** A player may not attempt a catch in the first ticks of the flight (the ball is still leaving the passer). */
export const MIN_FLIGHT_TICKS = 4;
/** Ticks between registering the release and being able to reach above standing height (gather and jump). */
export const JUMP_PREP_TICKS = 12;
/** Opponents closer than this (yd) to the catcher contest the catch. */
export const CONTEST_RADIUS = 2;

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Can `player` get his hands to a ball at (bx, by, bz)? Horizontal reach d.catchRadius, vertical 0.1 .. d.jumpReach. */
export function canReach(player, bx, by, bz) {
  const d = player.d;
  if (bz < 0.1 || bz > d.jumpReach) return false;
  const dx = bx - player.x;
  const dy = by - player.y;
  return dx * dx + dy * dy <= d.catchRadius * d.catchRadius;
}

function nearestOpponentDist(world, player) {
  const players = world.players;
  const from = player.idx < DEF_START ? DEF_START : 0;
  const to = player.idx < DEF_START ? players.length : DEF_START;
  let best = Infinity;
  for (let i = from; i < to; i++) {
    const q = players[i];
    if (q.state === 'down') continue;
    const dx = q.x - player.x;
    const dy = q.y - player.y;
    const d2 = dx * dx + dy * dy;
    if (d2 < best) best = d2;
  }
  return Math.sqrt(best);
}

const GEOM = { offset: 0, height: 0, relSpeed: 0, contest: 0, nearestOpponent: 0, prob: 0 };

/**
 * Probability (0.01 .. 0.995) that `playerIdx` secures a ball at (bx, by, bz) moving (bvx, bvy, bvz).
 *   ease  = (1 - 0.45 offset^2) (1 - 0.5 high) (1 - 0.5 low) (1 - 0.35 fast) (1 - 0.4 contest)
 *           offset  = horizontal ball-to-body distance / catchRadius
 *           high    = how far above standing reach toward jump reach; low = below 0.5 yd
 *           fast    = (relative ball speed - 12) / 25, clamped 0..1
 *           contest = 1 - nearestOpponent / CONTEST_RADIUS, clamped 0..1
 *   skill = offense: 0.55 + 0.45 lerp(hands, contestedCatch, contest); defense: 0.15 + 0.6 ballSkill
 *   p     = (skill x ease) ^ P.catchDifficulty
 * Pure (no draw). Fills `out` (optional) with { offset, height, relSpeed, contest, nearestOpponent, prob }.
 */
export function catchProbability(world, playerIdx, bx, by, bz, bvx, bvy, bvz, out) {
  const p = world.players[playerIdx];
  const d = p.d;
  const dx = bx - p.x;
  const dy = by - p.y;
  const off = Math.sqrt(dx * dx + dy * dy);
  const offset = clamp01(off / d.catchRadius);
  const span = d.jumpReach - d.standingReach;
  const high = span > 1e-6 ? clamp01((bz - d.standingReach) / span) : 0;
  const low = clamp01((0.5 - bz) / 0.5);
  const rvx = bvx - p.vx;
  const rvy = bvy - p.vy;
  const rel = Math.sqrt(rvx * rvx + rvy * rvy + bvz * bvz);
  const fast = clamp01((rel - 12) / 25);
  const opp = nearestOpponentDist(world, p);
  const contest = clamp01(1 - opp / CONTEST_RADIUS);
  const ease = (1 - 0.45 * offset * offset) * (1 - 0.5 * high) * (1 - 0.5 * low) * (1 - 0.35 * fast) * (1 - 0.4 * contest);
  const skill = p.idx < DEF_START
    ? 0.55 + 0.45 * (d.hands + (d.contestedCatch - d.hands) * contest)
    : 0.15 + 0.6 * d.ballSkill;
  const diff = world.P && world.P.catchDifficulty > 0 ? world.P.catchDifficulty : 1;
  let prob = Math.pow(clamp01(skill * ease), diff);
  prob = prob < 0.01 ? 0.01 : prob > 0.995 ? 0.995 : prob;
  if (out) {
    out.offset = off;
    out.height = bz;
    out.relSpeed = rel;
    out.contest = contest;
    out.nearestOpponent = opp;
    out.prob = prob;
  }
  return prob;
}

/** Engine hook: nothing to prepare in the stub. */
export function init() {}

function r2(v) {
  return Math.round(v * 100) / 100;
}

/**
 * Baseline: the nearest player whose hands can reach the ball attempts the catch on the tick the ball is closest
 * to him (or about to hit the ground). Each player gets one attempt per throw. Ineligible offensive players, the
 * passer and anybody locked in a block never attempt; a ball above standing height needs reaction time plus JUMP_PREP_TICKS. A failed attempt kills the play as an incompletion (no live tipped ball yet).
 */
export function resolve(world) {
  const b = world.ball;
  const th = b.throw;
  if (b.state !== 'air' || !th) return false;
  if (world.tick - th.tick < MIN_FLIGHT_TICKS) return false;
  const players = world.players;
  let best = -1;
  let bestD2 = Infinity;
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (i === th.passerIdx || p.state === 'down') continue;
    if (i < DEF_START && !p.eligible) continue;
    if (p.engagedWith >= 0) continue; // hands are tied up in a block
    if (!canReach(p, b.x, b.y, b.z)) continue;
    // Going up for a ball takes a reaction and a jump: until JUMP_PREP_TICKS after he registered the release only
    // a ball at standing height (below ~90% of his standing reach) can hit his hands.
    if (b.z > p.d.standingReach * 0.9 && world.tick - th.tick < reactionTicks(p) + JUMP_PREP_TICKS) continue;
    if (th.tried.indexOf(i) >= 0) continue;
    const dx = b.x - p.x;
    const dy = b.y - p.y;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2) {
      bestD2 = d2;
      best = i;
    }
  }
  if (best < 0) return false;
  const p = players[best];
  // Wait for the closest approach: still closing and still catchable next tick -> not yet.
  const rx = b.x - p.x;
  const ry = b.y - p.y;
  const rvx = b.vx - p.vx;
  const rvy = b.vy - p.vy;
  const closing = rx * rvx + ry * rvy < 0;
  if (closing) {
    const dt = 1 / 60;
    const nz = b.z + b.vz * dt;
    const nx = rx + rvx * dt;
    const ny = ry + rvy * dt;
    if (nz > 0.1 && nz <= p.d.jumpReach && nx * nx + ny * ny <= p.d.catchRadius * p.d.catchRadius) return false;
  }
  th.tried.push(best);
  const prob = catchProbability(world, best, b.x, b.y, b.z, b.vx, b.vy, b.vz, GEOM);
  const roll = rngNext(world.rng);
  const data = {
    offset: r2(GEOM.offset), height: r2(GEOM.height), relSpeed: r2(GEOM.relSpeed), contest: r2(GEOM.contest),
    nearestOpponent: r2(GEOM.nearestOpponent), prob: r2(prob), roll: r2(roll), x: r2(b.x), y: r2(b.y),
  };
  const offensive = best < DEF_START;
  const st = world.stats;
  if (roll < prob) {
    if (!inBounds(p.x, p.y)) {
      b.state = 'loose';
      emit(world, 'incomplete', { actor: p, text: `${p.id} catches it out of bounds: incomplete.`, data });
      endPlay(world, 'incomplete', { x: b.x, y: b.y });
      return true;
    }
    b.state = 'held';
    b.carrier = best;
    b.x = p.x;
    b.y = p.y;
    b.vx = p.vx;
    b.vy = p.vy;
    b.vz = 0;
    p.state = 'carrier';
    st.catchTick = world.tick;
    st.catchX = p.x;
    st.catchY = p.y;
    st.catcherIdx = best;
    if (offensive) {
      emit(world, 'catch', {
        actor: p,
        text: `${p.id} makes the catch ${(p.x - world.losX).toFixed(1)} yd downfield (ball ${data.offset} yd from his frame, nearest defender ${data.nearestOpponent} yd).`,
        data,
      });
    } else {
      st.interceptedByIdx = best;
      emit(world, 'interception', {
        actor: p,
        target: th.targetIdx >= 0 ? th.targetIdx : undefined,
        text: `${p.id} intercepts the pass (ball ${data.offset} yd from his frame).`,
        data,
      });
    }
    return true;
  }
  b.state = 'loose';
  b.vx = 0;
  b.vy = 0;
  b.vz = 0;
  if (offensive) {
    emit(world, 'drop', { actor: p, text: `${p.id} cannot hold on (catch chance ${(prob * 100).toFixed(0)}%, defender ${data.nearestOpponent} yd away).`, data });
  } else {
    emit(world, 'pbu', { actor: p, target: th.targetIdx >= 0 ? th.targetIdx : undefined, text: `${p.id} gets a hand on the ball and breaks up the pass.`, data });
  }
  endPlay(world, 'incomplete', { x: b.x, y: b.y });
  return true;
}
