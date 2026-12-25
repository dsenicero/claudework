// The simulation loop (docs/ARCHITECTURE.md section 7). A thin orchestrator: it calls the subsystems in the contract
// order, runs the phase machine, and does the end-of-play bookkeeping. It contains no football logic of its own
// beyond: the snap, phase transitions derived from the ball's state, the carrier-out-of-bounds / goal-line /
// time-limit checks, and turning a dead ball into world.result.
//
//   createWorld(play, opts)   world.createWorld + every subsystem's init()
//   step(world)               advance exactly one tick; a no-op once world.phase === 'dead'
//   runPlay(play, opts)       -> { world, result, events, recording }
//   runPlayLight(play, seed)  -> { world, result, events, recording: null }   (no recorder at all: batches)
//
// Tick N (world.tick === N for the whole step; events emitted in it carry tick N; Frame N is captured at its end):
//   1. perception.record
//   2. phase transitions (snap at snapTick; ball state -> phase)
//   3. offense brains: routeRunner.update, linePlay.updateBlockers, qbBrain.update, carrier.update (after_catch / return)
//   4. defense brains: linePlay.updateRushers, coverageBrain.update, pursuit.update (after_catch / return / scramble)
//   5. kinematics.integrate
//   6. linePlay.resolveEngagements
//   7. ball.update (flight; arrival -> catch.resolve inside ball.js)
//   8. pursuit.resolveTackles, then the engine's boundary / goal-line / time checks, phase sync, world.result
//   9. recorder capture
// then world.tick += 1.
//
// Phase machine:
//   presnap --(tick >= snapTick)--> live --(ball 'air' / 'loose')--> ball_in_air
//   ball_in_air --(offense holds it)--> after_catch        ball_in_air | live --(defense holds it)--> return
//   any --(events.endPlay request, or the time limit)--> dead

import { DT, FIELD, OFFENSE_COUNT, TICK_HZ, yardLineLabel } from '../core/constants.js';
import { record as recordPerception } from './perception.js';
import { integrate } from './kinematics.js';
import { emit, endPlay } from './events.js';
import { createWorld as createWorldState } from './world.js';
import { capture, finalize } from './recording.js';
import { init as initRouteRunner, update as updateRouteRunner } from './routeRunner.js';
import { init as initLinePlay, updateBlockers, updateRushers, resolveEngagements } from './linePlay.js';
import { init as initQbEval } from './qbEval.js';
import { init as initQbBrain, update as updateQbBrain } from './qbBrain.js';
import { init as initMatchRules } from './matchRules.js';
import { init as initCoverageBrain, update as updateCoverageBrain } from './coverageBrain.js';
import { init as initBall, update as updateBall, snapBall } from './ball.js';
import { init as initCatch } from './catch.js';
import { init as initCarrier, update as updateCarrier } from './carrier.js';
import { init as initPursuit, update as updatePursuit, resolveTackles } from './pursuit.js';

export const PHASES = Object.freeze(['presnap', 'live', 'ball_in_air', 'after_catch', 'return', 'dead']);

/** Result.outcome values the engine produces. Touchdown is a flag on the Result, not an outcome. */
export const OUTCOMES = Object.freeze(['complete', 'incomplete', 'interception', 'sack', 'scramble', 'throwaway', 'timeout']);

/** Run every subsystem's init(world) once (idempotent). Order: ball, routes, line, QB, coverage, catch, runners. */
export function initSubsystems(world) {
  if (world.ready) return world;
  initBall(world);
  initCatch(world);
  initRouteRunner(world);
  initLinePlay(world);
  initQbEval(world);
  initQbBrain(world);
  initMatchRules(world);
  initCoverageBrain(world);
  initCarrier(world);
  initPursuit(world);
  world.ready = true;
  return world;
}

/** createWorld(play, opts = { seed?, record?: true | false | 'light' }) -> a world ready for step(). */
export function createWorld(play, opts) {
  return initSubsystems(createWorldState(play, opts));
}

/** A live run (catch-and-run, return, scramble past the line) is played out up to this long after the snap (s). */
export const HARD_MAX_SECONDS = 30;

// Phase from the ball's state. Never leaves 'dead'; never goes back to 'presnap'.
function syncPhase(world) {
  const phase = world.phase;
  if (phase === 'dead' || phase === 'presnap') return;
  const b = world.ball;
  if (b.state === 'air' || b.state === 'loose') {
    world.phase = 'ball_in_air';
  } else if (b.state === 'held' && b.carrier >= 0) {
    if (b.carrier >= OFFENSE_COUNT) world.phase = 'return';
    else if (world.stats.catchTick >= 0) world.phase = 'after_catch';
  }
}

function r2(v) {
  const r = Math.round(v * 100) / 100;
  return r === 0 || !Number.isFinite(r) ? 0 : r;
}

function secondsOrNull(world, tick) {
  return tick >= 0 ? r2((tick - world.snapTick) * DT) : null;
}

// one decimal, never "-0.0"
function fix1(v) {
  const r = Math.round(v * 10) / 10;
  return (r === 0 ? 0 : r).toFixed(1);
}

/**
 * Turn the dead-ball request (world.dead) and the bookkeeping in world.stats into the contract Result.
 * Yards are measured from the line of scrimmage along +x and capped at the goal line; rounded to 0.01.
 * Pure with respect to the world (reads only). Exported for tests and for analysis that wants to re-derive it.
 */
export function finalizeResult(world) {
  const dead = world.dead || { reason: 'timeout', x: world.ball.x, y: world.ball.y, byIdx: -1, tick: world.tick };
  const st = world.stats;
  const b = world.ball;
  const players = world.players;
  const losX = world.losX;
  const carrier = b.carrier >= 0 ? players[b.carrier] : null;
  const thrown = st.throwTick >= 0;
  const caught = st.catchTick >= 0 && st.interceptedByIdx < 0;
  const intercepted = st.interceptedByIdx >= 0;

  let outcome;
  let endX = dead.x;
  let endY = dead.y;
  if (dead.reason === 'sack') outcome = 'sack';
  else if (intercepted) outcome = 'interception';
  else if (dead.reason === 'incomplete') outcome = st.throwaway ? 'throwaway' : 'incomplete';
  else if (caught) outcome = 'complete';
  else if (thrown) outcome = st.throwaway ? 'throwaway' : 'incomplete'; // time ran out with the ball in the air
  else if (carrier && carrier.idx === world.qb.idx) {
    // a quarterback still holding the ball when the whistle blows (tackle, out of bounds or the time limit) is
    // scored where he is: a run past the line is a scramble, behind it he is down for a loss
    outcome = carrier.x < losX ? (dead.reason === 'timeout' ? 'timeout' : 'sack') : 'scramble';
  } else outcome = 'timeout';

  const liveBall = outcome === 'complete' || outcome === 'scramble' || outcome === 'sack';
  if (liveBall || outcome === 'interception') {
    if (carrier) {
      endX = carrier.x;
      endY = carrier.y;
    }
  } else {
    // Incomplete / throwaway / timeout with no runner: the ball comes back to the line of scrimmage.
    endX = losX;
    endY = world.ballY;
  }

  const offenseTd = liveBall && outcome !== 'sack' && endX >= FIELD.GOAL_FAR;
  const defenseTd = outcome === 'interception' && endX <= FIELD.GOAL_NEAR;
  const safety = liveBall && endX <= FIELD.GOAL_NEAR;
  let spotX = endX;
  if (spotX > FIELD.GOAL_FAR) spotX = FIELD.GOAL_FAR;
  if (spotX < FIELD.GOAL_NEAR) spotX = FIELD.GOAL_NEAR;

  let yards = 0;
  let airYards = 0;
  let yac = 0;
  if (liveBall) yards = spotX - losX;
  if (thrown && (caught || intercepted)) airYards = st.catchX - losX;
  if (outcome === 'complete') {
    const cx = st.catchX > FIELD.GOAL_FAR ? FIELD.GOAL_FAR : st.catchX;
    yac = spotX - cx;
  }
  const turnover = outcome === 'interception';
  const firstDown = !turnover && liveBall && outcome !== 'sack' && (spotX >= world.firstDownX - 1e-9 || offenseTd);
  // A ball spotted a hair short of the sticks is not reported as the full distance: the rounded gain never says
  // "10.00" beside "no first down" (9.996 yd reads 9.99).
  if (!firstDown && !turnover && liveBall && outcome !== 'sack' && r2(yards) >= r2(world.firstDownX - losX)) {
    const short = r2(world.firstDownX - losX) - 0.01;
    if (outcome === 'complete') yac -= yards - short;
    yards = short;
  }
  // A throwaway aimed at the ground near a receiver that a defender got to first: the interception is charged to
  // the receiver it was thrown near, so tables that group interceptions by target never show a blank row.
  const nearIdx = outcome === 'interception' && st.targetIdx < 0 && typeof st.throwawayNearIdx === 'number' ? st.throwawayNearIdx : -1;
  const target = st.targetIdx >= 0 ? players[st.targetIdx] : nearIdx >= 0 ? players[nearIdx] : null;
  const tackler = st.tacklerIdx >= 0 ? players[st.tacklerIdx] : null;
  const catcher = caught && st.catcherIdx >= 0 ? players[st.catcherIdx] : null;
  const endTick = thrown ? st.throwTick : dead.tick;
  const pocketEnd = st.pocketEndTick >= 0 && st.pocketEndTick < endTick ? st.pocketEndTick : endTick;

  return {
    outcome,
    reason: dead.reason,
    yards: r2(yards),
    airYards: r2(airYards),
    yac: r2(yac),
    targetId: target ? target.id : null,
    receiverId: catcher ? catcher.id : null,
    timeToThrow: secondsOrNull(world, st.throwTick),
    timeToPressure: secondsOrNull(world, st.pressureTick),
    pocketDuration: r2(Math.max(0, pocketEnd - world.snapTick) * DT),
    endX: r2(spotX), // the spot: a ball carried through an end zone is dead at the goal line
    endY: r2(endY),
    touchdown: offenseTd,
    defensiveTouchdown: defenseTd,
    safety,
    firstDown,
    turnover,
    readSequence: st.readSequence.slice(),
    estCompletionProb: st.estCompletionProb,
    estInterceptionProb: st.estInterceptionProb,
    pressured: !!st.pressured,
    sacked: outcome === 'sack',
    qbHit: !!st.qbHit || outcome === 'sack',
    scrambled: outcome === 'scramble' || !!st.scrambled,
    tacklerId: tackler ? tackler.id : null,
    catchX: st.catchTick >= 0 ? r2(st.catchX) : null,
    catchY: st.catchTick >= 0 ? r2(st.catchY) : null,
    interceptedById: intercepted ? players[st.interceptedByIdx].id : null,
    duration: r2((dead.tick - world.snapTick) * DT),
    ticks: dead.tick + 1,
  };
}

function describeResult(world, r) {
  const y = Math.abs(r.yards).toFixed(1);
  let s;
  if (r.outcome === 'complete') s = `Complete to ${r.receiverId || 'the receiver'} for ${r.yards < 0 ? `a loss of ${y}` : y} yd (${fix1(r.airYards)} in the air, ${fix1(r.yac)} after the catch)`;
  else if (r.outcome === 'incomplete') s = `Incomplete${r.targetId ? `, intended for ${r.targetId}` : ''}`;
  else if (r.outcome === 'throwaway') s = 'Thrown away';
  else if (r.outcome === 'interception') s = `Intercepted by ${r.interceptedById}`;
  else if (r.outcome === 'sack') s = `Sack for a loss of ${y} yd`;
  else if (r.outcome === 'scramble') s = `Quarterback scramble for ${y} yd`;
  else s = 'Play whistled dead at the time limit';
  if (r.touchdown) s += ' - TOUCHDOWN';
  else if (r.defensiveTouchdown) s += ' - returned for a touchdown';
  else if (r.safety) s += ' - safety';
  else if (r.firstDown) s += ' - first down';
  return `${s}.`;
}

// Step 8, engine part: carrier out of bounds, goal lines, the time limit.
function boundaryChecks(world) {
  if (world.dead) return;
  const b = world.ball;
  if (b.state === 'held' && b.carrier >= 0 && world.phase !== 'presnap') {
    const c = world.players[b.carrier];
    const off = c.idx < OFFENSE_COUNT;
    const live = off ? world.stats.catchTick >= 0 || c.x >= world.losX : true; // a QB in his own backfield cannot "score"
    if (c.y <= 0 || c.y >= FIELD.WIDTH || c.x <= 0 || c.x >= FIELD.LENGTH) {
      emit(world, 'out_of_bounds', {
        actor: c,
        text: `${c.id} is out of bounds at the ${yardLineLabel(c.x)}.`,
        data: { x: r2(c.x), y: r2(c.y) },
      });
      endPlay(world, 'out_of_bounds', { x: c.x, y: c.y });
      return;
    }
    if (live && ((off && c.x >= FIELD.GOAL_FAR) || (!off && c.x <= FIELD.GOAL_NEAR))) {
      emit(world, 'touchdown', {
        actor: c,
        text: off ? `${c.id} crosses the goal line: touchdown.` : `${c.id} returns it for a touchdown.`,
        data: { x: r2(c.x), y: r2(c.y), defense: !off },
      });
      endPlay(world, 'touchdown', { x: c.x, y: c.y });
      return;
    }
  }
  // Anybody who steps out of bounds without the ball may not be the first to touch a pass (illegal touching): the
  // flag is a public physical fact (catch.js and the quarterback's evaluation read it).
  if (world.phase !== 'presnap') {
    const players = world.players;
    const carrierNow = b.state === 'held' ? b.carrier : -1;
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      if (!p.oob && i !== carrierNow && (p.y < 0 || p.y > FIELD.WIDTH || p.x < 0 || p.x > FIELD.LENGTH)) p.oob = true;
    }
  }
  if (world.tick + 1 >= world.maxTick) {
    // The time limit ends a play nobody is advancing. A live run (after a catch, a return, a quarterback past the
    // line) is played to its whistle, up to HARD_MAX_SECONDS.
    const running = b.state === 'held' && b.carrier >= 0
      && (world.phase === 'after_catch' || world.phase === 'return' || (b.carrier === world.qb.idx && world.players[b.carrier].x >= world.losX));
    if (running && world.maxTick < world.snapTick + HARD_MAX_SECONDS * TICK_HZ) world.maxTick += TICK_HZ;
    else endPlay(world, 'timeout', { x: b.x, y: b.y });
  }
}

function finishPlay(world) {
  const result = finalizeResult(world);
  world.result = result;
  world.phase = 'dead';
  world.ball.state = 'dead';
  world.ball.vx = 0;
  world.ball.vy = 0;
  world.ball.vz = 0;
  emit(world, 'play_end', {
    text: describeResult(world, result),
    data: { outcome: result.outcome, reason: result.reason, yards: result.yards, touchdown: result.touchdown, firstDown: result.firstDown, turnover: result.turnover },
  });
}

/** Advance the world exactly one tick. No-op (returns immediately, tick unchanged) once the play is dead. */
export function step(world) {
  if (world.phase === 'dead') return world;
  if (!world.ready) initSubsystems(world);

  // 1. perception
  recordPerception(world);

  // 2. phase transitions
  if (world.phase === 'presnap') {
    if (world.tick >= world.snapTick) {
      world.phase = 'live';
      snapBall(world);
      emit(world, 'snap', { actor: world.players[world.qb.idx], text: 'Ball is snapped.', data: { losX: world.losX, ballY: r2(world.ballY) } });
    }
  } else {
    syncPhase(world);
  }
  const phase = world.phase;
  const running = phase === 'after_catch' || phase === 'return';

  // 3. offense brains
  updateRouteRunner(world);
  updateBlockers(world);
  updateQbBrain(world);
  if (running) updateCarrier(world);

  // 4. defense brains
  updateRushers(world);
  updateCoverageBrain(world);
  // A live quarterback holding the ball: pursuit decides per defender from what that defender perceives (never from
  // the quarterback's private scramble flag).
  if (running || (phase === 'live' && world.ball.state === 'held' && world.ball.carrier === world.qb.idx && world.tick > world.snapTick + 60)) updatePursuit(world);

  // 5. motion
  integrate(world);

  // 6. line contact
  resolveEngagements(world);

  // 7. ball
  updateBall(world);

  // 8. tackles, boundaries, dead ball
  syncPhase(world);
  resolveTackles(world);
  boundaryChecks(world);
  if (world.dead) finishPlay(world);

  // 9. recording
  if (world.recorder) capture(world);

  world.tick += 1;
  world.time = world.tick * DT;
  return world;
}

/**
 * Run a play to the whistle.
 * opts = { seed?, record?: true | false | 'light' (default true), onTick?: (world) => void (called after every
 *          step; test / diagnostics hook - must not mutate the world) }
 * Returns { world, result, events, recording } - recording is null when record is false.
 */
export function runPlay(play, opts) {
  const o = opts || {};
  const world = createWorld(play, { seed: o.seed, record: o.record === undefined ? true : o.record });
  const onTick = typeof o.onTick === 'function' ? o.onTick : null;
  // (maxTick can move while a live run is being played out: read it every tick)
  while (world.phase !== 'dead' && world.tick < world.maxTick + 2) {
    step(world);
    if (onTick) onTick(world);
  }
  return { world, result: world.result, events: world.events, recording: world.recorder ? finalize(world) : null };
}

/** Batch entry point: no recorder, no frames. Returns { world, result, events, recording: null }. */
export function runPlayLight(play, seed) {
  const world = createWorld(play, { seed, record: false });
  while (world.phase !== 'dead' && world.tick < world.maxTick + 2) step(world);
  return { world, result: world.result, events: world.events, recording: null };
}
