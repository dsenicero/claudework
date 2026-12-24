// BASELINE STUB - to be replaced.
// =====================================================================================================================
// WORK ORDER: coverageBrain.js - every defender who is not rushing: zone drops, man coverage, match coverage (via
// matchRules.js), spies, doubles, simulated pressures, and breaking on the thrown ball.
// =====================================================================================================================
// Engine contract:
//   init(world)     once after createWorld.
//   update(world)   engine step 4 (after linePlay.updateRushers, before pursuit.update), every tick, every phase.
//                   Owns intent / state / brain of defenders whose assignment is NOT coverages.isRusher() - including
//                   a down lineman with a zone assignment (zone-blitz dropper). In 'after_catch' / 'return' it must
//                   return immediately (pursuit.js owns everyone then).
//
// Assignment types to play (player.assignment, contract section 5):
//   zone    drop to landmark (ball frame: field x = losX + landmark.dx, y = ballY + landmark.dy). The landmark is
//           NOT the centre of the zone: use zones.zoneContains(a, dx, dy) / zoneBounds(a) for "is he in my zone".
//   man     { targetId, technique: 'press' | 'off' | 'trail', leverage, cushion }
//   match   ask matchRules.resolve(world, idx, out) what to play this tick
//   spy     mirror the QB at `depth`
//   double  { targetId, role: 'over' | 'under' | 'inside' | 'outside' }
//   blitz with sim: true   show rush, then play `dropTo`
//
// Reads:  own assignment and d.{zoneSkill, manSkill, pressSkill, ballSkill, recoveryBurst, routeRecogTime,
//         falseStepProb, backpedalSpeedFrac}, player.variance.recognition, world.P.zoneBreakAggression;
//         opponents ONLY through perception.observe / perceive / canSee; the QB's eyes and the ball ONLY through
//         perception.ballObservation (lookX / lookY before the throw, flight state after releasePerceived).
//         NEVER: play.offense.players[*].route, player.route / player.brain of an offensive player,
//         world.qb.targetIdx, world.ball.throw.targetIdx / aimX / aimY.
// Writes: intent / state / brain of its defenders; intent.accelMul (1..d.recoveryBurst) when breaking;
//         player.brain.lookAt (drives perception.canSee); world.metrics.separation[idx] and
//         .nearestDefenderIdx[idx] for every eligible receiver (GROUND-TRUTH telemetry measured from true
//         positions: it is for the recording and analysis only - no brain may read it back).
// Events: 'recognition' (route recognised; data: delay), 'false_step' (seeded, probability d.falseStepProb, with
//         the physical consequence of a wrong first step), 'break_on_ball' (data: distance to the landing point,
//         reaction delay), 'handoff_pass_off' / 'blown_assignment' for zone exchanges.
//
// What the full version must add: backpedal -> hip turn -> break mechanics per technique, zone defenders who
// relate to the nearest threat inside their zone and read the QB's eyes (zoneBreakAggression), press jams
// (physical, vs d.releaseVsPress), trail / off man with leverage, recognition delay before reacting to a break,
// false steps on double moves, doubles, spies, sim pressures, deep defenders staying on top.
// Helpers other modules rely on: isCoverageDefender, coverageTargetIdx, trueSeparation.

import { OFFENSE_COUNT } from '../core/constants.js';
import { isRusher } from '../defense/coverages.js';
import { setIntent, arriveIntent, stopIntent } from './kinematics.js';
import { observe, ballObservation, releasePerceived } from './perception.js';
import { emit } from './events.js';
import { predictLanding } from './ball.js';
import { resolve as resolveMatch } from './matchRules.js';

/** Defenders within this distance (yd) of where the ball is coming down break on it. */
export const BREAK_RANGE = 18;
/** Baseline man coverage plays this far downfield of the receiver's perceived position (yd). */
export const MAN_TRAIL_DEPTH = 1.0;

const OBS = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };
const BALL = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, released: false, state: '', holder: -1, lookX: 0, lookY: 0, age: 0, ticks: 0 };
const LAND = { x: 0, y: 0, t: 0 };
const MATCH = { mode: 'zone', x: 0, y: 0, targetIdx: -1, trigger: null, converted: false };

/** Is this defender in coverage (anything but an active rush / non-sim blitz assignment)? */
export function isCoverageDefender(player) {
  return player.team === 'D' && !isRusher(player.assignment);
}

/** The assignment a defender is actually playing: a simulated pressure plays its dropTo. */
function effective(a) {
  if (a && a.type === 'blitz' && a.sim && a.dropTo) return a.dropTo;
  return a;
}

/** Index of the receiver a man / double defender is assigned to, or -1. */
export function coverageTargetIdx(world, player) {
  const a = effective(player.assignment);
  if (!a || (a.type !== 'man' && a.type !== 'double')) return -1;
  const i = world.byId[a.targetId];
  return i === undefined ? -1 : i;
}

/**
 * GROUND-TRUTH distance from a receiver to the nearest defender who is on his feet. out = { dist, idx }.
 * Telemetry only (metrics, analysis): brains must use perception instead.
 */
export function trueSeparation(world, receiverIdx, out) {
  const o = out || {};
  const r = world.players[receiverIdx];
  let best = -1;
  let bestD = Infinity;
  for (let i = OFFENSE_COUNT; i < world.players.length; i++) {
    const p = world.players[i];
    if (p.state === 'down') continue;
    const dx = p.x - r.x;
    const dy = p.y - r.y;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD) {
      bestD = d2;
      best = i;
    }
  }
  o.dist = best < 0 ? -1 : Math.sqrt(bestD);
  o.idx = best;
  return o;
}

/** Engine hook: scratch for every coverage defender. */
export function init(world) {
  for (let i = OFFENSE_COUNT; i < world.players.length; i++) {
    const p = world.players[i];
    if (isCoverageDefender(p)) {
      p.brain.cov = { broke: false };
      p.brain.lookAt = 'ball';
    }
  }
}

const SEP = { dist: 0, idx: -1 };

function writeSeparation(world) {
  const m = world.metrics;
  for (let k = 0; k < world.eligible.length; k++) {
    const idx = world.eligible[k];
    trueSeparation(world, idx, SEP);
    m.separation[idx] = SEP.dist;
    m.nearestDefenderIdx[idx] = SEP.idx;
  }
}

function playZone(world, p, tx, ty) {
  p.state = 'zone';
  const dx = tx - p.x;
  const dy = ty - p.y;
  if (dx * dx + dy * dy < 0.09) {
    stopIntent(p, BALL.x, BALL.y);
    return;
  }
  // Drop with eyes on the quarterback when the landmark is behind him; turn and run when it is far.
  const far = dx * dx + dy * dy > 64;
  const mode = dx > 0.5 && !far ? 'backpedal' : far ? 'run' : 'shuffle';
  arriveIntent(p, tx, ty, p.d.maxSpeed, mode, BALL.x, BALL.y);
}

/** Engine step 4. */
export function update(world) {
  const phase = world.phase;
  if (phase === 'presnap' || phase === 'dead') return;
  writeSeparation(world);
  if (phase === 'after_catch' || phase === 'return') return;
  const inAir = world.ball.state === 'air';
  for (let i = OFFENSE_COUNT; i < world.players.length; i++) {
    const p = world.players[i];
    if (p.state === 'down' || p.engagedWith >= 0 || !isCoverageDefender(p)) continue;
    let cov = p.brain.cov;
    if (!cov) cov = p.brain.cov = { broke: false };
    ballObservation(world, i, BALL);

    // Ball in the air and he has seen it leave the hand: go to where it is coming down.
    if (inAir && BALL.released && releasePerceived(world, i)) {
      predictLanding(BALL, world.P, 1.4, LAND);
      const dx = LAND.x - p.x;
      const dy = LAND.y - p.y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist <= BREAK_RANGE) {
        if (!cov.broke) {
          cov.broke = true;
          emit(world, 'break_on_ball', {
            actor: p,
            text: `${p.id} breaks on the ball from ${dist.toFixed(1)} yd.`,
            data: { dist: Math.round(dist * 100) / 100, reaction: Math.round(BALL.age * 100) / 100 },
          });
        }
        p.state = 'break_on_ball';
        if (dist < 0.4) stopIntent(p, BALL.x, BALL.y);
        else arriveIntent(p, LAND.x, LAND.y, p.d.maxSpeed, 'run', BALL.x, BALL.y);
        continue;
      }
    }

    const a = effective(p.assignment);
    if (!a) {
      stopIntent(p, BALL.x, BALL.y);
      continue;
    }
    if (a.type === 'zone') {
      const lm = a.landmark || { dx: p.x - world.losX, dy: p.y - world.ballY };
      playZone(world, p, world.losX + lm.dx, world.ballY + lm.dy);
    } else if (a.type === 'match') {
      resolveMatch(world, i, MATCH);
      if (MATCH.mode === 'man' && MATCH.targetIdx >= 0) {
        observe(world, i, MATCH.targetIdx, OBS);
        p.state = 'man';
        setIntent(p, OBS.x + OBS.vx * OBS.age + MAN_TRAIL_DEPTH, OBS.y + OBS.vy * OBS.age, p.d.maxSpeed, 'run');
      } else {
        playZone(world, p, MATCH.x, MATCH.y);
      }
    } else if (a.type === 'man' || a.type === 'double') {
      const t = world.byId[a.targetId];
      if (t === undefined) {
        stopIntent(p, BALL.x, BALL.y);
        continue;
      }
      observe(world, i, t, OBS);
      // Shadow: where he was seen plus where that velocity has taken him since, a yard over the top.
      const lev = a.leverage === 'inside' ? (OBS.y > world.ballY ? -0.5 : 0.5) : a.leverage === 'outside' ? (OBS.y > world.ballY ? 0.5 : -0.5) : 0;
      p.state = a.technique === 'trail' ? 'trail' : 'man';
      setIntent(p, OBS.x + OBS.vx * OBS.age + MAN_TRAIL_DEPTH, OBS.y + OBS.vy * OBS.age + lev, p.d.maxSpeed, 'run');
    } else if (a.type === 'spy') {
      const depth = typeof a.depth === 'number' ? a.depth : 4;
      p.state = 'spy';
      arriveIntent(p, world.losX + depth, BALL.y, p.d.maxSpeed * 0.7, 'shuffle', BALL.x, BALL.y);
    } else {
      stopIntent(p, BALL.x, BALL.y);
    }
  }
}
