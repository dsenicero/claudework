// BASELINE STUB - to be replaced.
// =====================================================================================================================
// WORK ORDER: routeRunner.js - every offensive player who is not the QB, a pass blocker or the ball carrier:
// pre-snap motion, releases, stems, breaks, option routes, settling, scramble drill, playing the ball in the air.
// =====================================================================================================================
// Engine contract:
//   init(world)     once after createWorld: builds each route runner's field-frame waypoint list in player.brain.rr.
//   update(world)   engine step 3 (first offense brain), every tick, every phase. Writes ONLY player.intent,
//                   player.state, player.brain and events for the players it owns.
//
// Who it owns: offense players with role 'route'; role 'check_release' AFTER their release (before it linePlay owns
// them: see isReleased); the motion man pre-snap. Never the QB, never the ball carrier (carrier.js), never anybody
// in phase 'return' (pursuit.js chases the interceptor with all eleven).
//
// Reads:  player.route (Route: points relative to player.homeX / homeY; `speed` applies to the leg ARRIVING at a
//         point, `cut` is the direction change AT the point, `pause` a hold at it; releaseDelay; afterEnd; option),
//         player.motion (ball-frame waypoints), world.tick / snapTick / phase, own d, kinematics planners,
//         perception.ballObservation (the ball in the air is public) and perception.observe for defenders.
// Writes: intent / state / brain of its players. States used: 'motion', 'stance', 'route', 'break', 'settle',
//         'track_ball', 'block' (after a teammate's catch).
// Events: 'route_break' at every waypoint that changes direction (data: leg, angleDeg, speedIn, cut, depth).
//
// Integrity rules this module carries (tests/integrity will check them):
//   1. deeper routes take longer to develop (no teleporting to the break);
//   3. poor route runners lose more speed through sharp breaks: approach the break at
//      kinematics.maxCornerSpeed(player, angle, depthClass) - never pass a depth class for non-receivers;
//   7. a check_release back cannot release before route.releaseDelay AND until linePlay says he has no rusher to
//      pick up (linePlay.hasBlockingDuty); the stub only waits for the delay.
// No omniscience: receivers know their own routes but see defenders only through perception.observe().
//
// What the full version must add: release vs press (d.releaseVsPress against the defender's d.pressSkill, a
// physical re-route, not a dice roll), stems (route.stem), 'round' / 'speed' cuts as arcs instead of plants, option
// routes (route.option.alternatives chosen from the perceived leverage of the nearest defender at the decision
// point; alternative 0 is the default), sit-vs-zone settling in the open window, scramble drill when
// world.qb.scramble, blocking after a teammate's catch, false steps on double moves.
// Helpers other modules rely on: isReleased, routeWaypoints, routeProgress, expectedPosition (the QB knows his own
// play: qbEval uses expectedPosition for anticipation throws).

import { DT, FIELD, OFFENSE_COUNT } from '../core/constants.js';
import { routeDepthClass } from '../core/attributes.js';
import { setIntent, arriveIntent, stopIntent, arriveSpeed, maxCornerSpeed } from './kinematics.js';
import { ballObservation, releasePerceived } from './perception.js';
import { emit } from './events.js';
import { predictLanding } from './ball.js';
import { MOTION_SPEED, PRESNAP_SET_TICKS } from './world.js';

/** A waypoint counts as reached inside this radius (yd). */
export const WAYPOINT_RADIUS = 0.6;
/** Receivers within this distance (yd) of where the ball is coming down go and get it. */
export const TRACK_BALL_RANGE = 14;

const OBS = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, released: false, state: '', holder: -1, lookX: 0, lookY: 0, age: 0, ticks: 0 };
const LAND = { x: 0, y: 0, t: 0 };

function angleBetween(ax, ay, bx, by) {
  const la = Math.sqrt(ax * ax + ay * ay);
  const lb = Math.sqrt(bx * bx + by * by);
  if (la < 1e-6 || lb < 1e-6) return 0;
  let c = (ax * bx + ay * by) / (la * lb);
  c = c < -1 ? -1 : c > 1 ? 1 : c;
  return Math.acos(c);
}

function buildWaypoints(world, p) {
  const pts = p.route.points;
  const wps = [];
  let px = p.homeX;
  let py = p.homeY;
  for (let i = 0; i < pts.length; i++) {
    const x = p.homeX + pts[i].dx;
    const y = Math.min(FIELD.WIDTH - 0.5, Math.max(0.5, p.homeY + pts[i].dy));
    let turn = 0;
    if (i + 1 < pts.length) {
      const nx = p.homeX + pts[i + 1].dx;
      const ny = p.homeY + pts[i + 1].dy;
      turn = angleBetween(x - px, y - py, nx - x, ny - y);
    }
    wps.push({
      x, y,
      cut: pts[i].cut || 'sharp',
      speed: typeof pts[i].speed === 'number' ? pts[i].speed : 1,
      pause: typeof pts[i].pause === 'number' ? pts[i].pause : 0,
      turn, // direction change at this point (rad); 0 on the last point
      depthClass: routeDepthClass(x - world.losX),
    });
    px = x;
    py = y;
  }
  return wps;
}

function ownsRoute(p) {
  return (p.role === 'route' || p.role === 'check_release') && p.route && Array.isArray(p.route.points) && p.route.points.length > 0;
}

/** Engine hook: build player.brain.rr = { wps, i, released, hold, done, tracking } for every route runner. */
export function init(world) {
  for (let i = 0; i < OFFENSE_COUNT; i++) {
    const p = world.players[i];
    if (ownsRoute(p)) {
      p.brain.rr = { wps: buildWaypoints(world, p), i: 0, released: false, hold: 0, done: false, tracking: false };
    }
    if (p.motion) p.brain.mo = { i: 0, done: false };
  }
}

/** Has this player left on his route? (False for players without a route, and for a check_release back still protecting.) */
export function isReleased(player) {
  const rr = player.brain ? player.brain.rr : null;
  return !!rr && rr.released;
}

/** Field-frame waypoints [{x, y, cut, speed, pause, turn, depthClass}] of a route runner, or null. Read-only. */
export function routeWaypoints(world, idx) {
  const p = world.players[idx];
  return p && p.brain && p.brain.rr ? p.brain.rr.wps : null;
}

/** out = { leg (index of the waypoint he is running to), legs, released, done } or null for a non-runner. */
export function routeProgress(world, idx, out) {
  const p = world.players[idx];
  const rr = p && p.brain ? p.brain.rr : null;
  if (!rr) return null;
  const o = out || {};
  o.leg = rr.i;
  o.legs = rr.wps.length;
  o.released = rr.released;
  o.done = rr.done;
  return o;
}

/**
 * Where the play design puts this receiver `seconds` from now: his current position advanced along his remaining
 * waypoints at the leg speeds (fraction x d.maxSpeed, no break slowdown - an optimistic first-order estimate).
 * This is OFFENSE-PRIVATE knowledge (the QB knows his own play); defenders must never call it.
 * out = { x, y, done } ; returns null for a non-runner.
 */
export function expectedPosition(world, idx, seconds, out) {
  const p = world.players[idx];
  const rr = p && p.brain ? p.brain.rr : null;
  if (!rr) return null;
  const o = out || {};
  let x = p.x;
  let y = p.y;
  let left = seconds > 0 ? seconds : 0;
  let i = rr.i;
  if (!rr.released) left = Math.max(0, left - Math.max(0, (p.route.releaseDelay || 0) - (world.tick - world.snapTick) * DT));
  while (left > 0 && i < rr.wps.length) {
    const w = rr.wps[i];
    const dx = w.x - x;
    const dy = w.y - y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    const v = Math.max(0.5, w.speed * p.d.maxSpeed);
    const need = dist / v;
    if (need > left) {
      x += (dx / dist) * v * left;
      y += (dy / dist) * v * left;
      left = 0;
    } else {
      x = w.x;
      y = w.y;
      left -= need + w.pause;
      i++;
    }
  }
  o.x = x;
  o.y = y;
  o.done = i >= rr.wps.length;
  return o;
}

function runMotion(world, p) {
  const mo = p.brain.mo;
  if (!mo || mo.done) return;
  if (world.tick < PRESNAP_SET_TICKS) return;
  const pts = p.motion.points;
  let tx = world.losX + pts[mo.i].dx;
  let ty = world.ballY + pts[mo.i].dy;
  let dx = tx - p.x;
  let dy = ty - p.y;
  if (mo.i < pts.length - 1 && dx * dx + dy * dy < 1) {
    mo.i++;
    tx = world.losX + pts[mo.i].dx;
    ty = world.ballY + pts[mo.i].dy;
    dx = tx - p.x;
    dy = ty - p.y;
  }
  p.state = 'motion';
  if (mo.i === pts.length - 1) {
    if (p.motion.snapOnMotion) setIntent(p, tx, ty, MOTION_SPEED, 'run');
    else arriveIntent(p, tx, ty, MOTION_SPEED, 'run', p.x + 10, p.y);
    if (!p.motion.snapOnMotion && dx * dx + dy * dy < 0.04) mo.done = true;
  } else {
    setIntent(p, tx, ty, MOTION_SPEED, 'run');
  }
}

function trackBall(world, p, rr) {
  if (!releasePerceived(world, p.idx)) return false;
  ballObservation(world, p.idx, OBS);
  if (!OBS.released) return false;
  predictLanding(OBS, world.P, 1.4, LAND);
  const dx = LAND.x - p.x;
  const dy = LAND.y - p.y;
  const dist = Math.sqrt(dx * dx + dy * dy);
  if (dist > TRACK_BALL_RANGE) return false;
  rr.tracking = true;
  p.state = 'track_ball';
  // Get to the spot in time, then stop on it rather than run through the catch point.
  if (dist < 0.4) stopIntent(p, OBS.x, OBS.y);
  else arriveIntent(p, LAND.x, LAND.y, p.d.maxSpeed, 'run', OBS.x, OBS.y);
  return true;
}

function runRoute(world, p, rr) {
  const tSnap = (world.tick - world.snapTick) * DT;
  if (!rr.released) {
    if (tSnap + 1e-9 < (p.route.releaseDelay || 0)) {
      // role 'route' with a delay waits in his stance; a check_release back is linePlay's until he releases.
      if (p.role === 'route') stopIntent(p, p.x + 10, p.y);
      return;
    }
    rr.released = true;
    p.state = 'route';
  }
  if (world.ball.state === 'air' && trackBall(world, p, rr)) return;
  rr.tracking = false;
  const q = world.players[world.qb.idx];
  if (rr.done) {
    finish(world, p, rr, q);
    return;
  }
  if (rr.hold > 0) {
    rr.hold -= DT;
    stopIntent(p, q.x, q.y);
    return;
  }
  let w = rr.wps[rr.i];
  let dx = w.x - p.x;
  let dy = w.y - p.y;
  let dist = Math.sqrt(dx * dx + dy * dy);
  // Reached, or run past it (the waypoint is now behind him along the leg direction).
  const fromX = rr.i === 0 ? p.homeX : rr.wps[rr.i - 1].x;
  const fromY = rr.i === 0 ? p.homeY : rr.wps[rr.i - 1].y;
  const passed = dx * (w.x - fromX) + dy * (w.y - fromY) < 0;
  if (dist < WAYPOINT_RADIUS || passed) {
    if (w.turn > 0.2) {
      emit(world, 'route_break', {
        actor: p,
        text: `${p.id} breaks ${Math.round((w.turn * 180) / Math.PI)} degrees at ${(w.x - world.losX).toFixed(1)} yd (${p.route.name || 'route'}), carrying ${p.speed.toFixed(1)} yd/s.`,
        data: { leg: rr.i, angleDeg: Math.round((w.turn * 180) / Math.PI), speedIn: Math.round(p.speed * 100) / 100, cut: w.cut, depth: Math.round((w.x - world.losX) * 100) / 100 },
      });
      p.state = 'break';
    }
    if (w.pause > 0) rr.hold = w.pause;
    rr.i++;
    if (rr.i >= rr.wps.length) {
      rr.done = true;
      finish(world, p, rr, q);
      return;
    }
    w = rr.wps[rr.i];
    dx = w.x - p.x;
    dy = w.y - p.y;
    dist = Math.sqrt(dx * dx + dy * dy);
  } else if (p.state !== 'route' && dist > 2) {
    p.state = 'route';
  }
  const legSpeed = w.speed * p.d.maxSpeed;
  let v = legSpeed;
  if (w.turn > 0.2) {
    // Brake into the break: only as fast as his cutting skill lets him carry through this angle.
    const corner = maxCornerSpeed(p, w.turn, w.depthClass);
    const a = arriveSpeed(p, dist, corner);
    if (a < v) v = a;
  } else if (rr.i === rr.wps.length - 1 && (p.route.afterEnd === 'settle' || p.route.afterEnd === 'stop')) {
    const a = arriveSpeed(p, dist, 0);
    if (a < v) v = a;
  }
  setIntent(p, w.x, w.y, v, 'run');
}

function finish(world, p, rr, q) {
  const after = p.route.afterEnd;
  const last = rr.wps[rr.wps.length - 1];
  if (after === 'continue') {
    // Keep running along the last leg until the field runs out.
    const fromX = rr.wps.length > 1 ? rr.wps[rr.wps.length - 2].x : p.homeX;
    const fromY = rr.wps.length > 1 ? rr.wps[rr.wps.length - 2].y : p.homeY;
    let ux = last.x - fromX;
    let uy = last.y - fromY;
    const l = Math.sqrt(ux * ux + uy * uy);
    if (l > 1e-6) {
      ux /= l;
      uy /= l;
    } else {
      ux = 1;
      uy = 0;
    }
    let tx = p.x + ux * 10;
    let ty = p.y + uy * 10;
    const xMax = FIELD.LENGTH - 1.5;
    const yMax = FIELD.WIDTH - 1.5;
    tx = tx < 1.5 ? 1.5 : tx > xMax ? xMax : tx;
    ty = ty < 1.5 ? 1.5 : ty > yMax ? yMax : ty;
    const room = Math.sqrt((tx - p.x) * (tx - p.x) + (ty - p.y) * (ty - p.y));
    p.state = 'route';
    if (room < 1.5) stopIntent(p, q.x, q.y);
    else setIntent(p, tx, ty, arriveSpeed(p, room, 0), 'run');
    return;
  }
  p.state = 'settle';
  const dx = last.x - p.x;
  const dy = last.y - p.y;
  if (dx * dx + dy * dy < 0.09) stopIntent(p, q.x, q.y);
  else arriveIntent(p, last.x, last.y, p.d.maxSpeed * 0.6, 'run', q.x, q.y);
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
  for (let i = 0; i < OFFENSE_COUNT; i++) {
    const p = players[i];
    const rr = p.brain.rr;
    if (!rr || i === carrier || p.state === 'down') continue;
    if (phase === 'after_catch') {
      // Baseline: the other receivers pull up. (Full version: block downfield for the runner.)
      if (rr.released) {
        p.state = 'block';
        stopIntent(p);
      }
      continue;
    }
    if (p.engagedWith >= 0 && !rr.released) continue;
    runRoute(world, p, rr);
  }
}
