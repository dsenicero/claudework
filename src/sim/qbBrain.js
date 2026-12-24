// BASELINE STUB - to be replaced.
// =====================================================================================================================
// WORK ORDER: qbBrain.js - the autonomous quarterback: pre-snap read, dropback, progression, pocket movement,
// the throw / scramble / throwaway decision, and the plain-English decision log.
// =====================================================================================================================
// Engine contract:
//   init(world)     once after createWorld: drop point and timing in world.qb.
//   update(world)   engine step 3 (last offense brain), every tick, every phase. Owns the QB's intent / state /
//                   brain and ALL of world.qb except `pressure` (linePlay writes it).
//
// world.qb fields (created by world.js; this module maintains them):
//   idx              QB player index
//   readIdx          index into play.offense.qb.progression of the receiver he is reading
//   lookX, lookY     PUBLIC: where his eyes and shoulders point. perception records it every tick and defenders read
//                    it (delayed) through perception.ballObservation - this is how they "read the QB's eyes".
//   visionHalfAngle  rad, from P.qbVisionHalfAngleDeg
//   dropDone         he has reached the top of his drop
//   windup           seconds of throwing motion left; > 0 means committed (the motion start is public: defenders
//                    may react to state 'qb_windup')
//   pressure         0..1, written by linePlay.resolveEngagements
//   pocketTime       seconds since he received the snap
//   targetIdx        PRIVATE intended receiver (-1 until commit). Nobody on defense may read it.
//   scramble         true once he has decided to run (the engine then also runs pursuit.update)
//   lastEval         the qbEval result behind his latest decision (JSON; for the dev diagnostics panel)
//   setX, setY       (stub) top-of-drop spot
//
// Reads:  play.offense.qb (dropType, progressionMode, progression, aggressiveness, riskTolerance, minSeparation,
//         anticipation), play.situation (down / distance: world.firstDownX), own d.{readTime, releaseTime,
//         pocketSense, anticipationLead, ...}, qbEval.evaluateTarget / evaluateAll, linePlay.pressureOn,
//         world.ball (does he have it yet).
// Writes: QB intent / state / brain, world.qb, world.stats.{readSequence, estCompletionProb, estInterceptionProb,
//         scrambled}; calls ball.throwBall(world, spec) on release (which writes the throw stats and the
//         'throw_release' / 'throwaway' event).
// Events (every one must carry the numbers it was decided on in `data`): 'presnap_read', 'postsnap_confirm',
//   'dropback_set', 'read_start', 'read_reject', 'read_progress', 'lane_blocked', 'window_open', 'window_closed',
//   'anticipation', 'throw_commit', 'scramble', 'step_up'. Example text:
//   "1.68s: Underneath LB occupies throwing lane; QB progresses to intermediate dig".
//
// What the full version must add: the pre-snap shell / leverage / blitz read from defender POSITIONS (fooled by
// disguises), progression modes (pure, half-field, high-low, defender-key, coverage), d.readTime per read and a
// minimum time per read (progression[i].minTime), hot throws against pressure, anticipation, checkdowns, pocket
// movement (step up / slide away from the nearest free rusher using d.pocketSense), scramble and throwaway rules,
// throw-type choice. The stub: drop, stare at the first non-alert read; at STUB_THROW_SEC take one qbEval look at the whole progression
// and throw to the first open receiver (or the most open one).

import { DT, FIELD } from '../core/constants.js';
import { arriveIntent, stopIntent } from './kinematics.js';
import { observe } from './perception.js';
import { emit } from './events.js';
import { throwBall } from './ball.js';
import { evaluateTarget, evaluateAll, EVAL_EVERY_TICKS } from './qbEval.js';

/** Seconds after the snap at which the baseline QB starts his throwing motion. */
export const STUB_THROW_SEC = 2.5;
/** With nobody to throw to, the baseline QB throws it away at this time. */
export const STUB_THROWAWAY_SEC = 4.0;
/** Window score (qbEval) the baseline QB accepts for a normal read, and for an 'alert' shot. */
export const STUB_OPEN_WINDOW = 0.45;
export const STUB_ALERT_WINDOW = 0.8;
/** Depth of the set point behind the line of scrimmage by drop type (yd). */
export const DROP_DEPTH = Object.freeze({ gun_quick: 6, gun_3: 7, gun_5: 8.5, uc_3: 4.5, uc_5: 7, uc_7: 9, pistol: 7 });

const OBS = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };
const EVAL = {};

function r2(v) {
  return Math.round(v * 100) / 100;
}

function planOf(world) {
  return world.play.offense && world.play.offense.qb ? world.play.offense.qb : null;
}

// Index of the receiver for progression entry k, or -1.
function readTarget(world, k) {
  const plan = planOf(world);
  const prog = plan && Array.isArray(plan.progression) ? plan.progression : null;
  if (prog && prog[k]) {
    const idx = world.byId[prog[k].targetId];
    if (idx !== undefined && world.players[idx].eligible) return idx;
  }
  return -1;
}

// The baseline's one read: the first progression entry that is a real read (an 'alert' is a pre-snap "only if
// the look is there" shot, which the stub cannot judge), else the first entry of any kind, else any eligible.
function firstTarget(world) {
  const plan = planOf(world);
  const prog = plan && Array.isArray(plan.progression) ? plan.progression : [];
  for (let pass = 0; pass < 2; pass++) {
    for (let k = 0; k < prog.length; k++) {
      if (pass === 0 && prog[k] && prog[k].kind === 'alert') continue;
      const idx = readTarget(world, k);
      if (idx >= 0) {
        world.qb.readIdx = k;
        return idx;
      }
    }
  }
  return world.eligible.length > 0 ? world.eligible[0] : -1;
}

// Progression order; first receiver with a clean lane and window >= STUB_OPEN_WINDOW, else the best window.
function chooseTarget(world, fallback) {
  const plan = planOf(world);
  const prog = plan && Array.isArray(plan.progression) ? plan.progression : [];
  let best = fallback;
  let bestScore = -1;
  let bestK = world.qb.readIdx;
  for (let k = 0; k < prog.length; k++) {
    const idx = readTarget(world, k);
    if (idx < 0) continue;
    evaluateTarget(world, idx, EVAL);
    const need = prog[k].kind === 'alert' ? STUB_ALERT_WINDOW : STUB_OPEN_WINDOW;
    if (!EVAL.laneBlocked && EVAL.windowScore >= need) {
      world.qb.readIdx = k;
      return idx;
    }
    const score = EVAL.laneBlocked ? EVAL.windowScore * 0.5 : EVAL.windowScore;
    if (score > bestScore) {
      bestScore = score;
      best = idx;
      bestK = k;
    }
  }
  world.qb.readIdx = bestK;
  return best;
}

/** Engine hook: where the drop ends. */
export function init(world) {
  const q = world.qb;
  const p = world.players[q.idx];
  const plan = planOf(world);
  const depth = DROP_DEPTH[plan && plan.dropType] || DROP_DEPTH.gun_3;
  q.setX = Math.min(p.x, world.losX - depth);
  q.setY = p.y;
  q.readTarget = -1; // idx of the receiver being read (stub scratch)
  q.committed = false;
  q.thrown = false;
  p.brain.lookAt = { x: q.lookX, y: q.lookY };
}

function commitData(e) {
  return {
    dist: r2(e.dist), flightTime: r2(e.flightTime), separation: r2(e.separation), arrivalMargin: r2(e.arrivalMargin),
    laneBlocked: !!e.laneBlocked, laneClearance: e.laneClearance === Infinity ? null : r2(e.laneClearance),
    windowScore: r2(e.windowScore), completionProb: r2(e.completionProb), interceptionProb: r2(e.interceptionProb),
    throwType: e.throwType,
  };
}

/** Engine step 3. */
export function update(world) {
  const q = world.qb;
  const p = world.players[q.idx];
  const phase = world.phase;
  if (phase === 'presnap' || p.state === 'down') return;
  const b = world.ball;
  const hasBall = b.state === 'held' && b.carrier === q.idx;
  if (!hasBall) {
    if (phase === 'return') return; // pursuit.js owns him after an interception
    if (b.state === 'snap') {
      p.state = 'stance';
      stopIntent(p, p.x + 10, p.y);
    } else {
      // Ball is gone: watch it.
      q.windup = 0;
      p.state = 'qb_set';
      stopIntent(p, b.x, b.y);
      q.lookX = b.x;
      q.lookY = b.y;
    }
    return;
  }
  if (phase !== 'live') return;
  q.pocketTime += DT;
  const t = (world.tick - world.snapTick) * DT;

  // Eyes: the receiver he is reading.
  if (q.readTarget < 0) {
    q.readTarget = firstTarget(world);
    if (q.readTarget >= 0) {
      const r = world.players[q.readTarget];
      world.stats.readSequence.push(r.id);
      emit(world, 'read_start', { actor: p, target: r, text: `${p.id} takes the snap and looks to ${r.id}.`, data: { readIdx: q.readIdx } });
    }
  }
  if (q.readTarget >= 0) {
    observe(world, q.idx, q.readTarget, OBS);
    q.lookX = OBS.x;
    q.lookY = OBS.y;
  } else {
    q.lookX = p.x + 15;
    q.lookY = p.y;
  }
  p.brain.lookAt.x = q.lookX;
  p.brain.lookAt.y = q.lookY;
  if ((world.tick - world.snapTick) % EVAL_EVERY_TICKS === 0) evaluateAll(world);

  // Feet: drop to the set point, then stand in.
  if (!q.dropDone) {
    const dx = q.setX - p.x;
    const dy = q.setY - p.y;
    if (dx * dx + dy * dy < 0.16 || q.pocketTime > 2.2) {
      q.dropDone = true;
      emit(world, 'dropback_set', {
        actor: p,
        text: `${p.id} sets up ${(world.losX - p.x).toFixed(1)} yd deep.`,
        data: { depth: r2(world.losX - p.x), pocketTime: r2(q.pocketTime) },
      });
    } else {
      p.state = 'qb_drop';
      arriveIntent(p, q.setX, q.setY, p.d.maxSpeed, 'backpedal', q.lookX, q.lookY);
    }
  }
  if (q.dropDone) {
    stopIntent(p, q.lookX, q.lookY);
    if (!q.committed) p.state = 'qb_set';
  }

  // Arm: commit at the scripted time, release when the windup is done.
  if (q.committed) {
    q.windup -= DT;
    if (q.windup <= 1e-9) {
      q.windup = 0;
      if (q.targetIdx >= 0) {
        evaluateTarget(world, q.targetIdx, EVAL);
        throwBall(world, { targetIdx: q.targetIdx, aimX: EVAL.aimX, aimY: EVAL.aimY, type: EVAL.throwType });
      } else {
        // Nobody to throw to: out of bounds beyond the line, toward the nearer sideline.
        const right = p.y < world.ballY;
        throwBall(world, { targetIdx: -1, aimX: world.losX + 12, aimY: right ? -4 : FIELD.WIDTH + 4, type: 'touch', throwaway: true });
      }
      q.thrown = true;
      q.committed = false;
      p.state = 'qb_set';
    }
    return;
  }
  if (q.thrown || !q.dropDone) return;
  if (q.readTarget >= 0 && t >= STUB_THROW_SEC) {
    // One look at the whole progression, in order: take the first receiver with a clean lane and an open window;
    // if nobody qualifies, the most open one. (The full brain reads them one at a time, d.readTime apiece.)
    const pick = chooseTarget(world, q.readTarget);
    if (pick !== q.readTarget) {
      const from = world.players[q.readTarget];
      const to = world.players[pick];
      evaluateTarget(world, q.readTarget, EVAL);
      emit(world, 'read_progress', {
        actor: p,
        target: to,
        text: `${from.id} is covered (window ${(EVAL.windowScore * 100).toFixed(0)}%${EVAL.laneBlocked ? ', defender in the lane' : ''}); ${p.id} comes off him to ${to.id}.`,
        data: { from: from.id, to: to.id, windowScore: r2(EVAL.windowScore), laneBlocked: !!EVAL.laneBlocked, separation: r2(EVAL.separation) },
      });
      q.readTarget = pick;
      world.stats.readSequence.push(to.id);
      observe(world, q.idx, pick, OBS);
      q.lookX = OBS.x;
      q.lookY = OBS.y;
    }
    const r = world.players[q.readTarget];
    evaluateTarget(world, q.readTarget, EVAL);
    const data = commitData(EVAL);
    q.lastEval = data;
    q.targetIdx = q.readTarget;
    q.committed = true;
    q.windup = p.d.releaseTime;
    p.state = 'qb_windup';
    world.stats.estCompletionProb = data.completionProb;
    world.stats.estInterceptionProb = data.interceptionProb;
    emit(world, 'throw_commit', {
      actor: p,
      target: r,
      text: `${p.id} commits to ${r.id}: ${data.separation} yd of separation, window ${(EVAL.windowScore * 100).toFixed(0)}%${EVAL.laneBlocked ? ', defender in the lane' : ''}, ${data.dist} yd throw.`,
      data,
    });
  } else if (q.readTarget < 0 && t >= STUB_THROWAWAY_SEC) {
    q.targetIdx = -1;
    q.committed = true;
    q.windup = p.d.releaseTime;
    p.state = 'qb_windup';
  }
}
