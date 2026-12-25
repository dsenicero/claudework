// GRIDIRON LAB - Defensive Conflict Analyzer (pure, deterministic; no DOM, no clock, no randomness of its own).
//
// Finds the defenders a route combination puts in conflict, says who comes open for each choice the defender can make,
// and builds the PlayConfig variants that MEASURE those choices with the real engine.
//
//   analyzeConflicts(play, opts)                  the geometric analysis (design mode, or over a recording)
//   counterfactualVariants(play, conflict)        PlayConfigs with the defender's assignment overridden toward each option
//   summarizeCounterfactual(conflict, runs)       measured outcome of each choice, from Monte Carlo batch rows
//   measureCounterfactual(play, conflict, opts)   the two above, run synchronously through montecarlo.runBatchSync
//
// WHAT IS MEASURED AND WHAT IS ESTIMATED (also DECISIONS.md, "Defensive conflict analyzer")
//   * Receiver positions are the engine's own route projection (routeRunner.projectRoutePosition on a world built
//     from the play with the per-play variance switched off), or the recorded tracks when a recording is given.
//   * Zones are the engine's own (defense/zones.js through the defender's assignment; the rectangle a match rule or a
//     curl-flat defender really plays is rebuilt the way coverageBrain does it).
//   * Flight times are ball.flightTime for the play's quarterback; a defender's break is his own acceleration curve
//     (kinematics.accelAtSpeed) after his own reaction time.
//   * Where the OTHER defenders stand is, in design mode, a MODEL (drop to the landmark; deep players over the top of
//     the deepest route like coverageBrain.deepTarget; man defenders chasing with their reaction lag). Over a
//     recording the real recorded positions are used instead. The "open by N yd" figures are therefore estimates in
//     design mode: the counterfactual (the real engine, N seeds per choice) is the measurement.
//
// Frame: field yards (x downfield, y toward the offense's left); `dx` / `dy` are ball-frame (x - losX, y - ballY).
// Times are seconds after the snap.

import { FIELD, OFFENSE_COUNT } from '../core/constants.js';
import { clonePlay } from '../offense/playbuilder.js';
import { customRectZone, zoneBounds, zoneFamily, zoneGeometry, zoneLabel } from '../defense/zones.js';
import { getCoverage } from '../defense/coverages.js';
import { createWorld, step } from '../sim/engine.js';
import { projectRoutePosition } from '../sim/routeRunner.js';
import { flightTime } from '../sim/ball.js';
import { accelAtSpeed, lateralGripAt, modeSpeedCap } from '../sim/kinematics.js';
import { DROP_DEPTH } from '../sim/qbBrain.js';
import { runBatchSync } from './montecarlo.js';

/** Kinds of conflict reported in `conflicts` (leverage mismatches are one-on-one problems and live in `mismatches`). */
export const CONFLICT_KINDS = Object.freeze(['high_low', 'horizontal', 'seam', 'rub']);

/**
 * Every threshold of the analysis (yards / seconds). Override any of them with analyzeConflicts(play, { tune: {...} }).
 *   step, horizon        sampling step and the latest ball-arrival time examined
 *   minThrow             earliest release time considered (the quarterback has to get the snap and set)
 *   coverRadius          a defender within this of the catch point contests the ball
 *   underMargin          an underneath defender relates to routes this far outside his rectangle (the engine's own margin)
 *   deepMargin           a deep defender owns verticals this far outside his division (the seam belongs to both)
 *   deepFloorSlack       a route this far under a deep zone's floor already threatens it (the engine's own slack)
 *   sinkReach            a route up to this far behind an underneath zone's ceiling still plays off that defender
 *   lowSlack             the low half of a high-low is at most this far past the defender's landmark depth
 *   hiLoDepth, hiLoSkew  high-low: at least hiLoDepth apart in depth, and depth gap >= hiLoSkew x lateral gap
 *   horizGap, levelBand  horizontal stretch: at least horizGap apart laterally, less than hiLoDepth apart in depth,
 *                        and (underneath) both within levelBand of the zone's depth range
 *   seamWidth, seamGap   seam stress: the route runs within seamWidth of the line between two zones whose edges are
 *                        at most seamGap apart
 *   openMin              a choice has to leave at least this much (yd) for the bind to be reported
 *   rubDist, rubAngle, rubMaxDepth, rubBody, rubDetour    man picks: the two routes pass within rubDist of each other
 *                        at an angle of at least rubAngle (deg), no deeper than rubMaxDepth; a body within rubBody of
 *                        the chasing defender's path picks him and costs him about rubDetour of extra path
 *   levMinRun, levMinOpen leverage mismatch: the break runs at least levMinRun yd away from the leverage side and the
 *                        modelled trail is at least levMinOpen
 *   maxPerDefender       binds kept per defender (the strongest ones)
 */
export const CONFLICT_DEFAULTS = Object.freeze({
  step: 0.1, horizon: 4.0, minThrow: 0.9, coverRadius: 1.5,
  underMargin: 2.5, deepMargin: 3, deepFloorSlack: 3, sinkReach: 15, lowSlack: 2.5,
  hiLoDepth: 4, hiLoSkew: 0.5, horizGap: 5, levelBand: 3,
  seamWidth: 3, seamGap: 3, openMin: 1.5,
  rubDist: 2.5, rubAngle: 50, rubMaxDepth: 12, rubBody: 1.3, rubDetour: 1.5,
  levMinRun: 4, levMinOpen: 2,
  maxPerDefender: 2,
});

const TAIL_SEC = 2.5; // route tracks are sampled this far past the horizon (the ball is in the air that long at most)
const INT_H = 1 / 30; // integration step of the break / pursuit models (s)

// ---------------------------------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------------------------------

function fin(v, d) {
  return typeof v === 'number' && Number.isFinite(v) ? v : d;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function r1(v) {
  const r = Math.round(v * 10) / 10;
  return r === 0 || !Number.isFinite(r) ? 0 : r;
}

function r2(v) {
  const r = Math.round(v * 100) / 100;
  return r === 0 || !Number.isFinite(r) ? 0 : r;
}

function hyp(ax, ay, bx, by) {
  const dx = ax - bx;
  const dy = ay - by;
  return Math.sqrt(dx * dx + dy * dy);
}

function tuneOf(over) {
  const t = {};
  for (const k of Object.keys(CONFLICT_DEFAULTS)) {
    t[k] = over && typeof over[k] === 'number' && Number.isFinite(over[k]) ? over[k] : CONFLICT_DEFAULTS[k];
  }
  t.step = clamp(t.step, 0.05, 0.25);
  t.horizon = clamp(t.horizon, 1.5, 8);
  return t;
}

/** 'shallow_cross' -> 'shallow cross'. */
function routeWord(name) {
  return typeof name === 'string' && name ? name.replace(/_/g, ' ') : 'route';
}

/** Yards a player covers in `sec` seconds on his own acceleration curve, starting at speed `v0` (default: standing). */
function reachIn(player, sec, v0) {
  if (!(sec > 0)) return 0;
  const vm = player.d.maxSpeed > 0 ? player.d.maxSpeed : 0;
  let v = v0 > 0 ? (v0 > vm ? vm : v0) : 0;
  let x = 0;
  let left = sec;
  while (left > 1e-9) {
    const h = left > INT_H ? INT_H : left;
    let v2 = v + accelAtSpeed(player, v) * h;
    if (v2 > vm) v2 = vm;
    x += 0.5 * (v + v2) * h;
    v = v2;
    left -= h;
  }
  return x;
}

// ---------------------------------------------------------------------------------------------------------------------
// Scene: the world, the receiver tracks, the defenders and where they stand
// ---------------------------------------------------------------------------------------------------------------------

// Geometry a zone / match defender really plays: the same construction as coverageBrain's (private) zinfoOf.
function zoneInfo(a, world) {
  let src = a;
  if (a.type !== 'zone') {
    const fam0 = zoneFamily(a.zone);
    const g = fam0 !== 'custom' ? zoneGeometry(a.zone, { ballY: world.ballY, losX: world.losX }) : null;
    const lm0 = a.landmark || (g ? g.landmark : { dx: 10, dy: 0 });
    src = { zone: g ? a.zone : 'custom', landmark: lm0, width: 10, depth: 8 };
    if (g) {
      const sh = lm0.dy - g.landmark.dy;
      src.bounds = { dx0: g.bounds.dx0, dx1: g.bounds.dx1, dy0: g.bounds.dy0 + sh, dy1: g.bounds.dy1 + sh };
    }
  }
  const b = zoneBounds(src) || { dx0: 5, dx1: 15, dy0: -5, dy1: 5 };
  const fam = zoneFamily(src.zone);
  const lm = src.landmark || { dx: (b.dx0 + b.dx1) / 2, dy: (b.dy0 + b.dy1) / 2 };
  let deep = fam === 'deepThird' || fam === 'deepHalf' || fam === 'deepQuarter' || fam === 'tampaMiddle';
  if (fam === 'custom') deep = lm.dx >= 14;
  let y0 = b.dy0;
  let y1 = b.dy1;
  if (fam === 'curlFlat') {
    // curl-to-flat: the flat outside the curl window is his as well
    if (lm.dy >= 0) y1 = Math.max(y1, FIELD.WIDTH - world.ballY);
    else y0 = Math.min(y0, -world.ballY);
  }
  const id = typeof src.zone === 'string' ? src.zone : 'custom';
  return {
    id, fam, deep, lmDx: fin(lm.dx, 10), lmDy: fin(lm.dy, 0),
    x0: b.dx0, x1: b.dx1, y0, y1, ry0: b.dy0, ry1: b.dy1,
    label: id === 'custom' ? 'Custom zone' : zoneLabel(id),
  };
}

const ROLE_WORDS = {
  hardFlat: 'cloud corner', softFlat: 'flat defender', flat: 'flat defender', curlFlat: 'curl-flat defender',
  hook: 'hook defender', hookCurl: 'hook-curl defender', middleRead: 'middle hook defender', tampaMiddle: 'Tampa middle runner',
  robber: 'robber', deepHalf: 'deep-half safety', deepThird: 'deep-third defender', deepQuarter: 'deep-quarter defender',
  custom: 'zone defender',
};

function roleWord(z) {
  if (z.id === 'deep_third_M') return 'deep-middle safety';
  return ROLE_WORDS[z.fam] || 'zone defender';
}

function effectiveAssignment(a) {
  if (a && a.type === 'blitz' && a.sim && a.dropTo) return a.dropTo;
  return a;
}

/**
 * Build the scene the analysis runs on. Returns null when the play cannot be simulated.
 * scene = { world, T (tune), n (samples), losX, ballY, recs: [{ idx, id, pos, routeName, x[], y[] }],
 *           defs: [{ idx, id, pos, p (world player), kind: 'zone' | 'man', z?, targetId?, x[], y[] }],
 *           qbX, qbY, qb (world player), tEnd (last usable arrival time), recorded (bool) }
 */
function buildScene(play, opts) {
  const T = tuneOf(opts && opts.tune);
  const rec = opts && opts.recording && Array.isArray(opts.recording.frames) && opts.recording.frames.length > 1 ? opts.recording : null;
  const copy = clonePlay(play);
  // nominal players: the per-play variance (and the seed) must not change what the design says
  copy.variance = { performance: 0, reaction: 0, alignment: 0, qbAccuracy: 0, recognition: 0, rush: 0, execution: 0 };
  let world;
  try {
    world = createWorld(copy, { seed: 1, record: false });
    let guard = 0;
    while (world.phase === 'presnap' && world.tick < world.snapTick && guard++ < 2000) step(world); // pre-snap motion
  } catch (err) {
    return null;
  }
  const n = Math.round((T.horizon + TAIL_SEC) / T.step) + 1;
  const scene = {
    world, T, n, losX: world.losX, ballY: world.ballY, recs: [], defs: [], qb: world.players[world.qb.idx],
    qbX: 0, qbY: 0, tEnd: T.horizon, recorded: !!rec, memo: new Map(),
  };
  const plan = play.offense && play.offense.qb ? play.offense.qb : null;
  const depth = DROP_DEPTH[plan && plan.dropType] || DROP_DEPTH.gun_3;
  scene.qbX = Math.min(scene.qb.x, world.losX - depth);
  scene.qbY = scene.qb.y;

  // recorded tracks: frame index of sample k, clamped to the live part of the play
  let frameOf = null;
  if (rec) {
    const meta = rec.meta;
    const last = rec.frames.length - 1;
    let endTick = last;
    const evs = Array.isArray(rec.events) ? rec.events : [];
    for (let i = 0; i < evs.length; i++) {
      const ty = evs[i].type;
      if (ty === 'catch' || ty === 'incomplete' || ty === 'interception' || ty === 'sack' || ty === 'drop' || ty === 'pbu' || ty === 'scramble' || ty === 'throwaway') {
        if (typeof evs[i].tick === 'number' && evs[i].tick < endTick) endTick = evs[i].tick;
      }
    }
    const snap = fin(meta.snapTick, 0);
    scene.tEnd = Math.min(T.horizon, Math.max(0, (endTick - snap) * meta.dt));
    const stride = meta.stride;
    frameOf = (k, idx, out) => {
      let f = Math.round(snap + (k * T.step) / meta.dt);
      if (f > endTick) f = endTick;
      if (f < 0) f = 0;
      const p = rec.frames[f].p;
      out.x = p[idx * stride];
      out.y = p[idx * stride + 1];
    };
  }

  const tmp = { x: 0, y: 0 };
  for (let e = 0; e < world.eligible.length; e++) {
    const idx = world.eligible[e];
    const p = world.players[idx];
    const xs = new Array(n);
    const ys = new Array(n);
    for (let k = 0; k < n; k++) {
      if (frameOf) frameOf(k, idx, tmp);
      else if (!projectRoutePosition(world, idx, k * T.step, tmp)) { tmp.x = p.x; tmp.y = p.y; }
      xs[k] = tmp.x;
      ys[k] = tmp.y;
    }
    scene.recs.push({ idx, id: p.id, pos: p.pos, p, routeName: routeWord(p.route && p.route.name), x: xs, y: ys });
  }

  for (let idx = OFFENSE_COUNT; idx < world.players.length; idx++) {
    const p = world.players[idx];
    const a = effectiveAssignment(p.assignment);
    if (!a) continue;
    let d = null;
    if (a.type === 'zone' || a.type === 'match') d = { idx, id: p.id, pos: p.pos, p, kind: 'zone', match: a.type === 'match', z: zoneInfo(a, world) };
    else if ((a.type === 'man' || a.type === 'double') && typeof a.targetId === 'string') {
      d = { idx, id: p.id, pos: p.pos, p, kind: 'man', targetId: a.targetId, leverage: a.leverage || 'head', cushion: fin(a.cushion, 5), technique: a.technique || 'off' };
    }
    if (!d) continue;
    d.x = new Array(n);
    d.y = new Array(n);
    scene.defs.push(d);
  }
  for (let i = 0; i < scene.defs.length; i++) {
    const d = scene.defs[i];
    if (frameOf) {
      for (let k = 0; k < n; k++) {
        frameOf(k, d.idx, tmp);
        d.x[k] = tmp.x;
        d.y[k] = tmp.y;
      }
    } else if (d.kind === 'zone') modelZone(scene, d);
    else modelMan(scene, d);
  }
  return scene;
}

// Advance a modelled defender one sample toward (tx, ty) with speed cap `cap`; state = { x, y, v }.
function advance(p, st, tx, ty, cap, dt) {
  let left = dt;
  while (left > 1e-9) {
    const h = left > INT_H ? INT_H : left;
    const dx = tx - st.x;
    const dy = ty - st.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist < 0.05) { st.v = 0; return; }
    let v = st.v + accelAtSpeed(p, st.v) * h;
    if (v > cap) v = cap;
    // ease in: never faster than what stops on the spot
    const stop = Math.sqrt(2 * (p.d.decel > 0 ? p.d.decel : 8) * dist);
    if (v > stop) v = stop;
    const move = Math.min(dist, v * h);
    st.x += (dx / dist) * move;
    st.y += (dy / dist) * move;
    st.v = v;
    left -= h;
  }
}

// Design-mode model of a zone defender: read step, drop to the landmark; a deep player then stays over the top of the
// deepest route in his zone and splits two verticals (the rule of coverageBrain.deepTarget, on reaction-delayed tracks).
function modelZone(scene, d) {
  const { world, T, n } = scene;
  const p = d.p;
  const z = d.z;
  const lmX = world.losX + z.lmDx;
  const lmY = world.ballY + z.lmDy;
  const recog = fin(p.d.recognitionTime, 0.55);
  const lb = p.pos === 'ILB' || p.pos === 'OLB' || p.pos === 'DE' || p.pos === 'DT';
  const wait = z.deep && z.fam !== 'tampaMiddle' ? 0 : (lb ? 0.4 : 0.2) * recog;
  const lag = Math.round(fin(p.d.reactionTime, 0.3) / T.step);
  const st = { x: p.x, y: p.y, v: 0 };
  const run = modeSpeedCap(p, 'run');
  const pedal = modeSpeedCap(p, 'backpedal');
  const zs = clamp(fin(p.attrs && p.attrs.zcv, 50) / 99, 0, 1);
  for (let k = 0; k < n; k++) {
    d.x[k] = st.x;
    d.y[k] = st.y;
    const t = k * T.step;
    if (t < wait) continue;
    let tx = lmX;
    let ty = lmY;
    let cap = hyp(st.x, st.y, tx, ty) > 7 ? run : pedal;
    if (z.deep) {
      const ks = k - lag < 0 ? 0 : k - lag;
      let best = -1;
      let bestX = -Infinity;
      let bestV = 0;
      let second = -1;
      let secondX = -Infinity;
      for (let r = 0; r < scene.recs.length; r++) {
        const R = scene.recs[r];
        const depth = R.x[ks] - world.losX;
        const dyR = R.y[ks] - world.ballY;
        const vx = ks > 0 ? (R.x[ks] - R.x[ks - 1]) / T.step : 0;
        if (dyR < z.y0 - 2 || dyR > z.y1 + 2 || depth < 3 || !(vx > 1.5 || depth >= z.x0 - 3)) continue;
        const proj = R.x[ks] + vx * 0.4; // coverageBrain DEEP_LOOK
        if (proj > bestX) { second = best; secondX = bestX; best = r; bestX = proj; bestV = vx; } else if (proj > secondX) { second = r; secondX = proj; }
      }
      if (best >= 0) {
        const B = scene.recs[best];
        ty = lmY + (B.y[ks] - lmY) * 0.75;
        if (second >= 0 && bestX - secondX < 5) ty = lmY + (0.6 * B.y[ks] + 0.4 * scene.recs[second].y[ks] - lmY) * 0.85;
        ty = clamp(ty, world.ballY + z.y0 - 1, world.ballY + z.y1 + 1);
        const want = bestX + 3 + 2.5 * (1 - zs);
        if (want > lmX) tx = want;
        // the cushion is breaking (he closes faster than a backpedal holds): turn and run
        if (bestV > pedal - 0.3 && st.x - B.x[ks] < 5 + 2 * (1 - zs)) cap = run;
      }
    }
    advance(p, st, tx, ty, cap, T.step);
  }
}

// Design-mode model of a man defender: he plays the receiver he saw one reaction (plus route recognition) ago, keeps
// his leverage and a cushion that the stem eats up, and chases once the cushion is gone or the receiver has broken.
function modelMan(scene, d) {
  const { world, T, n } = scene;
  const p = d.p;
  const R = recOf(scene, d.targetId);
  const st = { x: p.x, y: p.y, v: 0 };
  if (!R) {
    for (let k = 0; k < n; k++) { d.x[k] = st.x; d.y[k] = st.y; }
    return;
  }
  const delay = fin(p.d.reactionTime, 0.3) + 0.4 * fin(p.d.routeRecogTime, 0.3);
  const lag = Math.max(1, Math.round(delay / T.step));
  const run = modeSpeedCap(p, 'run');
  const pedal = modeSpeedCap(p, 'backpedal');
  let chasing = d.technique === 'press' || d.technique === 'trail';
  for (let k = 0; k < n; k++) {
    d.x[k] = st.x;
    d.y[k] = st.y;
    const ks = k - lag < 0 ? 0 : k - lag;
    const rx = R.x[ks];
    const ry = R.y[ks];
    const vx = ks > 0 ? (R.x[ks] - R.x[ks - 1]) / T.step : 0;
    const vy = ks > 0 ? (R.y[ks] - R.y[ks - 1]) / T.step : 0;
    const sp = Math.sqrt(vx * vx + vy * vy);
    const gap = st.x - rx;
    if (!chasing && (gap < 3 || (sp > 2 && vx < 0.6 * sp))) chasing = true;
    const inside = ry > world.ballY ? -1 : 1; // toward the ball
    const lev = d.leverage === 'inside' ? inside : d.leverage === 'outside' ? -inside : 0;
    let tx;
    let ty;
    let cap;
    if (chasing) {
      // believed position: what he saw, carried forward at the speed he saw
      tx = rx + vx * delay;
      ty = ry + vy * delay;
      cap = run;
    } else {
      tx = Math.max(st.x, rx + 3);
      ty = ry + lev;
      cap = pedal;
    }
    advance(p, st, tx, ty, cap, T.step);
  }
}

function recOf(scene, id) {
  for (let i = 0; i < scene.recs.length; i++) if (scene.recs[i].id === id) return scene.recs[i];
  return null;
}

function defOf(scene, id) {
  for (let i = 0; i < scene.defs.length; i++) if (scene.defs[i].id === id) return scene.defs[i];
  return null;
}

// Flight time (s) of a lead throw from the quarterback's set spot to receiver R where he is at sample k.
function flightTo(scene, R, k) {
  const dist = hyp(scene.qbX, scene.qbY, R.x[k], R.y[k]);
  return Math.max(0.25, flightTime(dist, 'lead', scene.qb.d, scene.world.P));
}

function sampleAt(scene, t) {
  return clamp(Math.round(t / scene.T.step), 0, scene.n - 1);
}

// The break on a thrown ball, with momentum: a defender at (x, y) moving at (vx, vy) when the ball is released keeps
// moving as he was for his reaction time, then drives at the catch point (tx, ty) inside the limits the engine's own
// integrator gives him: forward acceleration at his speed, his deceleration against it, his lateral grip across it,
// his top speed. Returns how close he gets (yd) before the ball arrives `tau` seconds after the release.
function closestApproach(p, x, y, vx, vy, tx, ty, tau) {
  const d = p.d;
  const vm = d.maxSpeed > 0 ? d.maxSpeed : 0;
  const dec = d.decel > 0 ? d.decel : 8;
  const react = Math.min(fin(d.reactionTime, 0.3), tau);
  x += vx * react;
  y += vy * react;
  let best = hyp(x, y, tx, ty);
  let left = tau - react;
  while (left > 1e-9 && best > 0.05) {
    const h = left > INT_H ? INT_H : left;
    const dx = tx - x;
    const dy = ty - y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist < 0.05) return 0;
    // wanted velocity: flat out at the ball, easing in so he can still contest it there
    const want = Math.min(vm, Math.sqrt(2 * dec * dist) + 2);
    const wx = (dx / dist) * want - vx;
    const wy = (dy / dist) * want - vy;
    const sp = Math.sqrt(vx * vx + vy * vy);
    if (sp < 0.5) {
      const a = accelAtSpeed(p, sp) * h;
      const wl = Math.sqrt(wx * wx + wy * wy);
      const k = wl > a ? a / wl : 1;
      vx += wx * k;
      vy += wy * k;
    } else {
      const ux = vx / sp;
      const uy = vy / sp;
      let al = wx * ux + wy * uy; // change wanted along his motion ...
      let pe = -wx * uy + wy * ux; // ... and across it
      const fwd = accelAtSpeed(p, sp) * h;
      const brake = dec * h;
      const grip = lateralGripAt(p, sp) * h;
      if (al > fwd) al = fwd;
      else if (al < -brake) al = -brake;
      if (pe > grip) pe = grip;
      else if (pe < -grip) pe = -grip;
      vx += al * ux - pe * uy;
      vy += al * uy + pe * ux;
    }
    const s2 = Math.sqrt(vx * vx + vy * vy);
    if (s2 > vm && s2 > 0) { vx *= vm / s2; vy *= vm / s2; }
    x += vx * h;
    y += vy * h;
    const dn = hyp(x, y, tx, ty);
    if (dn < best) best = dn;
    left -= h;
  }
  return best;
}

// How far defender E is short of contesting a ball that arrives at receiver R at sample k (0 = he gets there).
// A man defender on R is simply where the chase has him; anybody else breaks on the throw from where he is, and how
// he is moving, at the release (closestApproach). Memoised per (defender, receiver, sample).
function shortOf(scene, E, R, k, tau) {
  const T = scene.T;
  const Rc = T.coverRadius;
  if (E.kind === 'man' && E.targetId === R.id) return Math.max(0, hyp(E.x[k], E.y[k], R.x[k], R.y[k]) - Rc);
  const key = (E.idx * 32 + R.idx) * 4096 + k;
  const hit = scene.memo.get(key);
  if (hit !== undefined) return hit;
  const ks = sampleAt(scene, k * T.step - tau);
  const k0 = ks > 0 ? ks - 1 : 0;
  const vx = ks > 0 ? (E.x[ks] - E.x[k0]) / T.step : 0;
  const vy = ks > 0 ? (E.y[ks] - E.y[k0]) / T.step : 0;
  const out = Math.max(0, closestApproach(E.p, E.x[ks], E.y[ks], vx, vy, R.x[k], R.y[k], tau) - Rc);
  scene.memo.set(key, out);
  return out;
}

// Defender D has TAKEN receiver `own` (he is on him, moving with him) when the ball is released to `other`, to
// arrive at sample k: how far short of that ball is he?
function shortFrom(scene, D, own, other, k, tau) {
  const T = scene.T;
  const ks = sampleAt(scene, k * T.step - tau);
  const k0 = ks > 0 ? ks - 1 : 0;
  const vx = ks > 0 ? (own.x[ks] - own.x[k0]) / T.step : 0;
  const vy = ks > 0 ? (own.y[ks] - own.y[k0]) / T.step : 0;
  return Math.max(0, closestApproach(D.p, own.x[ks], own.y[ks], vx, vy, other.x[k], other.y[k], tau) - T.coverRadius);
}

// Best help on R at sample k from everybody but the defenders in `skip`: { short, id }.
function helpOn(scene, R, k, tau, skipA, skipB, out) {
  let best = Infinity;
  let id = null;
  for (let i = 0; i < scene.defs.length; i++) {
    const E = scene.defs[i];
    if (E === skipA || E === skipB) continue;
    const s = shortOf(scene, E, R, k, tau);
    if (s < best) { best = s; id = E.id; }
  }
  out.short = best;
  out.id = id;
  return out;
}

// Is receiver R, at sample k, a route that plays off zone defender D? (ball frame)
function inRegion(scene, D, R, k) {
  const T = scene.T;
  const z = D.z;
  const dx = R.x[k] - scene.losX;
  const dy = R.y[k] - scene.ballY;
  if (dx < 0) return false;
  if (z.deep) return dy >= z.y0 - T.deepMargin && dy <= z.y1 + T.deepMargin && dx >= z.x0 - T.deepFloorSlack;
  return dy >= z.y0 - T.underMargin && dy <= z.y1 + T.underMargin && dx <= z.x1 + T.sinkReach;
}

// ---------------------------------------------------------------------------------------------------------------------
// Zone binds: high-low and horizontal
// ---------------------------------------------------------------------------------------------------------------------

const HELP = { short: 0, id: null };

// Evaluate the bind of zone defender D by receivers A and B for a ball arriving at sample k. Returns null when the
// two do not bind him there; otherwise the numbers of that instant.
function bindAt(scene, D, A, B, k) {
  const T = scene.T;
  const z = D.z;
  if (!inRegion(scene, D, A, k) || !inRegion(scene, D, B, k)) return null;
  const tc = k * T.step;
  const tauA = flightTo(scene, A, k);
  const tauB = flightTo(scene, B, k);
  if (tc - Math.max(tauA, tauB) < T.minThrow) return null;
  const ax = A.x[k] - scene.losX;
  const bx = B.x[k] - scene.losX;
  const gapX = Math.abs(ax - bx);
  const gapY = Math.abs(A.y[k] - B.y[k]);
  let kind = null;
  if (gapX >= T.hiLoDepth && gapX >= T.hiLoSkew * gapY) {
    const low = Math.min(ax, bx);
    if (low <= z.lmDx + T.lowSlack || z.deep) kind = 'high_low';
  } else if (gapY >= T.horizGap && gapX < T.hiLoDepth) {
    // he has to be between them (with a yard of grace), and underneath both have to be at his level
    const ks = sampleAt(scene, tc - Math.max(tauA, tauB));
    const dy = D.y[ks];
    const lo = Math.min(A.y[k], B.y[k]) - 1;
    const hi = Math.max(A.y[k], B.y[k]) + 1;
    const level = z.deep || (Math.min(ax, bx) >= z.x0 - T.levelBand && Math.max(ax, bx) <= z.x1 + T.levelBand);
    if (dy >= lo && dy <= hi && level) kind = 'horizontal';
  }
  if (!kind) return null;
  const react = fin(D.p.d.reactionTime, 0.3);
  const brkA = reachIn(D.p, tauA - react);
  const brkB = reachIn(D.p, tauB - react);
  const sep = hyp(A.x[k], A.y[k], B.x[k], B.y[k]);
  const margin = sep - 2 * T.coverRadius - brkA - brkB;
  if (margin <= 0) return null;
  // he takes A: B is open by what he is short of it, unless somebody else gets there
  helpOn(scene, B, k, tauB, D, null, HELP);
  const ownB = shortFrom(scene, D, A, B, k, tauB);
  const openB = Math.min(ownB, HELP.short);
  const helpB = HELP.short < ownB ? HELP.id : D.id;
  helpOn(scene, A, k, tauA, D, null, HELP);
  const ownA = shortFrom(scene, D, B, A, k, tauA);
  const openA = Math.min(ownA, HELP.short);
  const helpA = HELP.short < ownA ? HELP.id : D.id;
  return { k, kind, tc, tauA, tauB, sep, gapX, gapY, brkA, brkB, margin, openA, openB, helpA, helpB, q: Math.min(openA, openB) };
}

function severityOf(q, dur) {
  return Math.round(100 * clamp(0.75 * Math.min(q, 8) / 8 + 0.25 * clamp(dur / 1.0, 0, 1), 0, 1));
}

/** 'severe' (>= 70) | 'strong' (>= 45) | 'moderate' (>= 25) | 'mild'. */
export function severityLabel(score) {
  return score >= 70 ? 'severe' : score >= 45 ? 'strong' : score >= 25 ? 'moderate' : 'mild';
}

function pt(scene, P, k) {
  return { id: P.id, x: r2(P.x[k]), y: r2(P.y[k]), depth: r1(P.x[k] - scene.losX) };
}

function zoneBinds(scene, out) {
  const T = scene.T;
  const k0 = Math.ceil(T.minThrow / T.step);
  const k1 = Math.min(Math.floor(scene.tEnd / T.step), scene.n - 1);
  for (let di = 0; di < scene.defs.length; di++) {
    const D = scene.defs[di];
    if (D.kind !== 'zone') continue;
    const found = [];
    for (let i = 0; i < scene.recs.length; i++) {
      for (let j = i + 1; j < scene.recs.length; j++) {
        const A = scene.recs[i];
        const B = scene.recs[j];
        let best = null;
        const at = new Array(k1 + 1).fill(null);
        for (let k = k0; k <= k1; k++) {
          const b = bindAt(scene, D, A, B, k);
          at[k] = b;
          if (b && (!best || b.q > best.q + 1e-9)) best = b;
        }
        if (!best || best.q < T.openMin) continue;
        // window: the contiguous stretch around the peak where both choices still leave something
        const floor = Math.max(1, 0.5 * best.q);
        let a = best.k;
        let b = best.k;
        while (a - 1 >= k0 && at[a - 1] && at[a - 1].kind === best.kind && at[a - 1].q >= floor) a--;
        while (b + 1 <= k1 && at[b + 1] && at[b + 1].kind === best.kind && at[b + 1].q >= floor) b++;
        found.push(makeZoneConflict(scene, D, A, B, best, a * T.step, b * T.step));
      }
    }
    found.sort(bySeverity);
    for (let i = 0; i < found.length && i < T.maxPerDefender; i++) out.push(found[i]);
  }
}

function bySeverity(a, b) {
  if (b.severity !== a.severity) return b.severity - a.severity;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function makeZoneConflict(scene, D, A, B, pk, t0, t1) {
  const k = pk.k;
  const z = D.z;
  // order the two: high first for a high-low, the offense's left first for a horizontal stretch
  let first = A;
  let second = B;
  let swap = false;
  if (pk.kind === 'high_low') swap = B.x[k] > A.x[k];
  else swap = B.y[k] > A.y[k];
  if (swap) { first = B; second = A; }
  const openFirst = swap ? pk.openB : pk.openA; // open if he takes the OTHER one
  const openSecond = swap ? pk.openA : pk.openB;
  const tauFirst = swap ? pk.tauB : pk.tauA;
  const tauSecond = swap ? pk.tauA : pk.tauB;
  const helpFirst = swap ? pk.helpB : pk.helpA;
  const helpSecond = swap ? pk.helpA : pk.helpB;
  const tThrow = pk.tc - Math.max(pk.tauA, pk.tauB);
  const ks = sampleAt(scene, tThrow);
  const verbs = pk.kind === 'high_low'
    ? (z.deep ? ['stays over', 'drives on'] : ['sinks with', 'jumps'])
    : (z.deep ? ['stays over', 'stays over'] : ['widens to', 'squeezes']);
  // for a horizontal stretch "widen" is the receiver farther from the ball
  let v1 = verbs[0];
  let v2 = verbs[1];
  if (pk.kind === 'horizontal' && !z.deep && Math.abs(first.y[k] - scene.ballY) < Math.abs(second.y[k] - scene.ballY)) { v1 = verbs[1]; v2 = verbs[0]; }
  const option = (take, open, verb, openYd, tau, help) => ({
    id: 'take:' + take.id, takes: take.id, opens: open.id, verb,
    label: `${D.id} ${verb} the ${take.routeName} (${take.id})`,
    openYards: r1(openYd), openAt: r1(pk.tc), flight: r2(tau), nextDefenderId: help,
    spot: { dx: r2(take.x[k] - scene.losX), dy: r2(take.y[k] - scene.ballY) },
  });
  const dur = t1 - t0;
  const c = {
    id: `${pk.kind}:${D.id}:${first.id}+${second.id}`,
    kind: pk.kind,
    defenderId: D.id,
    defenderIds: [D.id],
    receiverIds: [first.id, second.id],
    zoneId: z.id, zoneLabel: z.label, role: roleWord(z), deep: z.deep,
    window: { t0: r1(t0), t1: r1(t1) },
    peak: { t: r1(pk.tc), tThrow: r2(tThrow) },
    geometry: {
      defender: { id: D.id, x: r2(D.x[ks]), y: r2(D.y[ks]) },
      threats: [pt(scene, first, k), pt(scene, second, k)],
      separation: r1(pk.sep), depthGap: r1(pk.gapX), lateralGap: r1(pk.gapY),
      coverRadius: scene.T.coverRadius, reaction: r2(fin(D.p.d.reactionTime, 0.3)), maxSpeed: r2(D.p.d.maxSpeed),
      breakYards: [r1(swap ? pk.brkB : pk.brkA), r1(swap ? pk.brkA : pk.brkB)],
      margin: r1(pk.margin),
    },
    options: [
      option(first, second, v1, openSecond, tauSecond, helpSecond),
      option(second, first, v2, openFirst, tauFirst, helpFirst),
    ],
    severity: severityOf(pk.q, dur),
    others: [],
  };
  for (let i = 0; i < scene.recs.length; i++) {
    const R = scene.recs[i];
    if (R !== first && R !== second && inRegion(scene, D, R, k)) c.others.push(R.id);
  }
  finishConflict(c, scene);
  return c;
}

// ---------------------------------------------------------------------------------------------------------------------
// Seam stress between two adjacent zones
// ---------------------------------------------------------------------------------------------------------------------

function seamStress(scene, out) {
  const T = scene.T;
  const k0 = Math.ceil(T.minThrow / T.step);
  const k1 = Math.min(Math.floor(scene.tEnd / T.step), scene.n - 1);
  const zs = scene.defs.filter((d) => d.kind === 'zone');
  for (let i = 0; i < zs.length; i++) {
    for (let j = i + 1; j < zs.length; j++) {
      let L = zs[i];
      let Rt = zs[j];
      if (L.z.deep !== Rt.z.deep) continue;
      if (L.z.ry0 < Rt.z.ry0) { const t = L; L = Rt; Rt = t; } // L = the one toward the offense's left (+y)
      if (Math.abs(L.z.ry0 - Rt.z.ry1) > T.seamGap) continue;
      const border = (L.z.ry0 + Rt.z.ry1) / 2;
      const deep = L.z.deep;
      const xLo = deep ? Math.max(L.z.x0, Rt.z.x0) - T.deepFloorSlack : Math.max(L.z.x0, Rt.z.x0) - 2;
      const xHi = deep ? Infinity : Math.min(L.z.x1, Rt.z.x1) + 2;
      if (xHi < xLo) continue;
      for (let r = 0; r < scene.recs.length; r++) {
        const S = scene.recs[r];
        let best = null;
        const q = new Array(k1 + 1).fill(0);
        for (let k = k0; k <= k1; k++) {
          const dx = S.x[k] - scene.losX;
          const dy = S.y[k] - scene.ballY;
          if (Math.abs(dy - border) > T.seamWidth || dx < xLo || dx > xHi) continue;
          const tc = k * T.step;
          const tauS = flightTo(scene, S, k);
          if (tc - tauS < T.minThrow) continue;
          // each side needs another route that holds its defender, away from the seam
          const oL = holder(scene, L, S, k, border, 1);
          const oR = holder(scene, Rt, S, k, border, -1);
          if (!oL || !oR) continue;
          const eL = leaveOpen(scene, L, S, oL, k);
          const eR = leaveOpen(scene, Rt, S, oR, k);
          helpOn(scene, S, k, tauS, null, null, HELP);
          const v = Math.min(eL.open, eR.open);
          q[k] = v;
          if (!best || v > best.q + 1e-9) best = { k, q: v, tc, tauS, oL, oR, eL, eR, seamOpen: HELP.short, seamHelp: HELP.id };
        }
        if (!best || best.q < T.openMin) continue;
        const floor = Math.max(1, 0.5 * best.q);
        let a = best.k;
        let b = best.k;
        while (a - 1 >= k0 && q[a - 1] >= floor) a--;
        while (b + 1 <= k1 && q[b + 1] >= floor) b++;
        out.push(makeSeamConflict(scene, L, Rt, S, best, a * T.step, b * T.step));
      }
    }
  }
}

// The route (other than S) that holds zone defender D on his own side of the seam at sample k, or null.
function holder(scene, D, S, k, border, side) {
  let best = null;
  let bestD = Infinity;
  for (let i = 0; i < scene.recs.length; i++) {
    const R = scene.recs[i];
    if (R === S || !inRegion(scene, D, R, k)) continue;
    const off = (R.y[k] - scene.ballY - border) * side;
    if (off < scene.T.seamWidth + 1) continue;
    if (D.z.deep ? false : R.x[k] - scene.losX > D.z.x1 + scene.T.levelBand) continue;
    const dist = hyp(D.x[k], D.y[k], R.x[k], R.y[k]);
    if (dist < bestD) { bestD = dist; best = R; }
  }
  return best;
}

// D leaves `held` to take the seam route S: how open is `held` for a ball arriving at sample k?
function leaveOpen(scene, D, S, held, k) {
  const tau = flightTo(scene, held, k);
  const own = shortFrom(scene, D, S, held, k, tau);
  helpOn(scene, held, k, tau, D, null, HELP);
  return { open: Math.min(own, HELP.short), help: HELP.short < own ? HELP.id : D.id, tau };
}

function makeSeamConflict(scene, L, Rt, S, pk, t0, t1) {
  const k = pk.k;
  const near = hyp(L.x[k], L.y[k], S.x[k], S.y[k]) <= hyp(Rt.x[k], Rt.y[k], S.x[k], S.y[k]) ? L : Rt;
  const far = near === L ? Rt : L;
  const heldNear = near === L ? pk.oL : pk.oR;
  const heldFar = near === L ? pk.oR : pk.oL;
  const eNear = near === L ? pk.eL : pk.eR;
  const eFar = near === L ? pk.eR : pk.eL;
  const tThrow = pk.tc - pk.tauS;
  const ks = sampleAt(scene, tThrow);
  const option = (D, held, e) => ({
    id: 'take:' + D.id, takes: S.id, opens: held.id, by: D.id, verb: 'takes',
    label: `${D.id} takes the ${S.routeName} (${S.id})`,
    openYards: r1(e.open), openAt: r1(pk.tc), flight: r2(e.tau), nextDefenderId: e.help,
    spot: { dx: r2(S.x[k] - scene.losX), dy: r2(S.y[k] - scene.ballY) },
  });
  const c = {
    id: `seam:${near.id}+${far.id}:${S.id}`,
    kind: 'seam',
    defenderId: near.id,
    defenderIds: [near.id, far.id],
    receiverIds: [S.id, heldNear.id, heldFar.id],
    zoneId: near.z.id, zoneLabel: near.z.label, role: roleWord(near.z), deep: near.z.deep,
    partner: { id: far.id, zoneId: far.z.id, zoneLabel: far.z.label, role: roleWord(far.z) },
    window: { t0: r1(t0), t1: r1(t1) },
    peak: { t: r1(pk.tc), tThrow: r2(tThrow) },
    geometry: {
      defender: { id: near.id, x: r2(near.x[ks]), y: r2(near.y[ks]) },
      partner: { id: far.id, x: r2(far.x[ks]), y: r2(far.y[ks]) },
      threats: [pt(scene, S, k), pt(scene, heldNear, k), pt(scene, heldFar, k)],
      separation: r1(hyp(S.x[k], S.y[k], heldNear.x[k], heldNear.y[k])),
      depthGap: r1(Math.abs(S.x[k] - heldNear.x[k])), lateralGap: r1(Math.abs(S.y[k] - heldNear.y[k])),
      coverRadius: scene.T.coverRadius, reaction: r2(fin(near.p.d.reactionTime, 0.3)), maxSpeed: r2(near.p.d.maxSpeed),
      seamOpen: r1(pk.seamOpen), seamHelpId: pk.seamHelp,
      margin: r1(Math.min(eNear.open, eFar.open)),
    },
    options: [option(near, heldNear, eNear), option(far, heldFar, eFar)],
    severity: severityOf(pk.q, t1 - t0),
    others: [],
  };
  finishConflict(c, scene);
  return c;
}

// ---------------------------------------------------------------------------------------------------------------------
// Man coverage: picks / rubs, and leverage mismatches
// ---------------------------------------------------------------------------------------------------------------------

function manOn(scene, recId) {
  for (let i = 0; i < scene.defs.length; i++) if (scene.defs[i].kind === 'man' && scene.defs[i].targetId === recId) return scene.defs[i];
  return null;
}

// Distance from point (px, py) to the segment a-b.
function segDist(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const len2 = vx * vx + vy * vy;
  let u = len2 > 1e-9 ? ((px - ax) * vx + (py - ay) * vy) / len2 : 0;
  u = clamp(u, 0, 1);
  return hyp(px, py, ax + u * vx, ay + u * vy);
}

function rubs(scene, out) {
  const T = scene.T;
  const k0 = Math.max(1, Math.round(0.4 / T.step));
  const k1 = Math.min(Math.floor(Math.min(scene.tEnd, 3.2) / T.step), scene.n - 2);
  const cosMax = Math.cos((T.rubAngle * Math.PI) / 180);
  for (let i = 0; i < scene.recs.length; i++) {
    for (let j = i + 1; j < scene.recs.length; j++) {
      const A = scene.recs[i];
      const B = scene.recs[j];
      const DA = manOn(scene, A.id);
      const DB = manOn(scene, B.id);
      if (!DA && !DB) continue;
      let km = -1;
      let dm = Infinity;
      for (let k = k0; k <= k1; k++) {
        const d = hyp(A.x[k], A.y[k], B.x[k], B.y[k]);
        if (d < dm) { dm = d; km = k; }
      }
      if (km < 0 || dm > T.rubDist) continue;
      if (Math.max(A.x[km], B.x[km]) - scene.losX > T.rubMaxDepth) continue;
      const avx = A.x[km + 1] - A.x[km - 1];
      const avy = A.y[km + 1] - A.y[km - 1];
      const bvx = B.x[km + 1] - B.x[km - 1];
      const bvy = B.y[km + 1] - B.y[km - 1];
      const al = Math.sqrt(avx * avx + avy * avy);
      const bl = Math.sqrt(bvx * bvx + bvy * bvy);
      if (al < 0.3 * T.step * 2 && bl < 0.3 * T.step * 2) continue; // both standing: a stack, not a rub
      const cos = al > 1e-6 && bl > 1e-6 ? (avx * bvx + avy * bvy) / (al * bl) : -1;
      if (cos > cosMax) continue; // running together
      const angle = Math.round((Math.acos(clamp(cos, -1, 1)) * 180) / Math.PI);
      // who is picked: the defender whose path to his man runs through the other receiver (or that receiver's defender)
      const picked = [];
      if (DA) { const e = pickOf(scene, DA, A, B, DB, km); if (e) picked.push(e); }
      if (DB) { const e = pickOf(scene, DB, B, A, DA, km); if (e) picked.push(e); }
      if (picked.length === 0) continue;
      picked.sort((a, b) => b.trailOpen - a.trailOpen || (a.D.id < b.D.id ? -1 : 1));
      out.push(makeRubConflict(scene, picked[0], picked[1] || null, km, dm, angle));
    }
  }
}

// Is man defender D (on `own`) picked at the mesh (sample km) by receiver `other` / other's defender?
function pickOf(scene, D, own, other, otherDef, km) {
  const T = scene.T;
  const w = Math.max(1, Math.round(0.3 / T.step));
  let body = Infinity;
  let kb = km;
  for (let k = Math.max(1, km - w); k <= Math.min(scene.n - 1, km + w); k++) {
    let d = segDist(other.x[k], other.y[k], D.x[k], D.y[k], own.x[k], own.y[k]);
    if (otherDef) d = Math.min(d, segDist(otherDef.x[k], otherDef.y[k], D.x[k], D.y[k], own.x[k], own.y[k]));
    if (d < body) { body = d; kb = k; }
  }
  if (body > T.rubBody) return null;
  const ke = Math.min(scene.n - 1, km + Math.round(0.5 / T.step));
  const lag = hyp(D.x[ke], D.y[ke], own.x[ke], own.y[ke]);
  const vOwn = hyp(own.x[ke], own.y[ke], own.x[ke - 1], own.y[ke - 1]) / T.step;
  const vD = D.p.d.maxSpeed > 0 ? D.p.d.maxSpeed : 8;
  const trailOpen = Math.max(0, lag + T.rubDetour * (vOwn / vD) - T.coverRadius);
  return { D, own, other, otherDef, body, kb, ke, lag, trailOpen };
}

function makeRubConflict(scene, e, e2, km, dm, angle) {
  const T = scene.T;
  const { D, own, other, otherDef, ke } = e;
  const tm = km * T.step;
  const te = ke * T.step;
  // switch: he takes the route coming to him, the other defender takes his man
  const switchOther = Math.max(0, hyp(D.x[km], D.y[km], other.x[ke], other.y[ke]) - T.coverRadius - reachIn(D.p, (ke - km) * T.step - fin(D.p.d.reactionTime, 0.3)));
  const switchOwn = otherDef
    ? Math.max(0, hyp(otherDef.x[km], otherDef.y[km], own.x[ke], own.y[ke]) - T.coverRadius - reachIn(otherDef.p, (ke - km) * T.step - fin(otherDef.p.d.reactionTime, 0.3)))
    : null;
  const switchOpen = switchOwn === null ? switchOther : Math.max(switchOther, switchOwn);
  const switchWho = switchOwn !== null && switchOwn >= switchOther ? own : other;
  const options = [{
    id: 'trail', takes: own.id, opens: own.id, verb: 'fights through',
    label: `${D.id} fights through the traffic and trails the ${own.routeName} (${own.id})`,
    openYards: r1(e.trailOpen), openAt: r1(te), flight: r2(flightTo(scene, own, ke)), nextDefenderId: D.id,
    spot: { dx: r2(own.x[ke] - scene.losX), dy: r2(own.y[ke] - scene.ballY) },
  }];
  if (otherDef) {
    options.push({
      id: 'switch', takes: other.id, opens: switchWho.id, verb: 'switches', with: otherDef.id,
      label: `${D.id} and ${otherDef.id} switch: ${D.id} takes the ${other.routeName} (${other.id}), ${otherDef.id} the ${own.routeName} (${own.id})`,
      openYards: r1(switchOpen), openAt: r1(te), flight: r2(flightTo(scene, switchWho, ke)), nextDefenderId: switchWho === own ? otherDef.id : D.id,
      spot: { dx: r2(other.x[ke] - scene.losX), dy: r2(other.y[ke] - scene.ballY) },
    });
  }
  let q = e.trailOpen;
  for (let i = 1; i < options.length; i++) q = Math.min(q, options[i].openYards);
  const c = {
    id: `rub:${D.id}:${own.id}+${other.id}`,
    kind: 'rub',
    defenderId: D.id,
    defenderIds: otherDef ? [D.id, otherDef.id] : [D.id],
    receiverIds: [own.id, other.id],
    zoneId: null, zoneLabel: 'Man on ' + own.id, role: 'man defender', deep: false,
    partner: otherDef ? { id: otherDef.id, zoneLabel: 'Man on ' + other.id, role: 'man defender' } : null,
    window: { t0: r1(Math.max(0, tm - 0.3)), t1: r1(te) },
    peak: { t: r1(te), tThrow: r2(Math.max(0, tm - 0.1)), tMesh: r1(tm) },
    geometry: {
      defender: { id: D.id, x: r2(D.x[km]), y: r2(D.y[km]) },
      partner: otherDef ? { id: otherDef.id, x: r2(otherDef.x[km]), y: r2(otherDef.y[km]) } : null,
      threats: [pt(scene, own, km), pt(scene, other, km)],
      mesh: { x: r2((own.x[km] + other.x[km]) / 2), y: r2((own.y[km] + other.y[km]) / 2), depth: r1((own.x[km] + other.x[km]) / 2 - scene.losX) },
      separation: r1(dm), depthGap: r1(Math.abs(own.x[km] - other.x[km])), lateralGap: r1(Math.abs(own.y[km] - other.y[km])),
      crossingAngle: angle, bodyOnPath: r1(e.body), trail: r1(e.lag), detour: T.rubDetour,
      coverRadius: T.coverRadius, reaction: r2(fin(D.p.d.reactionTime, 0.3)), maxSpeed: r2(D.p.d.maxSpeed),
      margin: r1(e.trailOpen),
    },
    options,
    // a rub is graded on what the called technique gives up (the switch is the answer, when the defense has it)
    severity: severityOf(0.6 * e.trailOpen + 0.4 * q, 0.6),
    others: e2 ? [e2.D.id] : [],
  };
  finishConflict(c, scene);
  return c;
}

// Leverage mismatches: a man defender whose leverage is on the wrong side of his receiver's break.
function leverageMismatches(scene, out) {
  const T = scene.T;
  const kEnd = Math.min(Math.floor(scene.tEnd / T.step), scene.n - 1);
  for (let i = 0; i < scene.defs.length; i++) {
    const D = scene.defs[i];
    if (D.kind !== 'man') continue;
    const R = recOf(scene, D.targetId);
    if (!R) continue;
    // the break: the sample where his lateral run starts (first sustained lateral speed of 3+ yd/s past the line)
    let kb = -1;
    for (let k = 2; k < kEnd; k++) {
      const vy = (R.y[k + 1] - R.y[k]) / T.step;
      if (R.x[k] - scene.losX >= 2 && Math.abs(vy) >= 3) { kb = k; break; }
    }
    if (kb < 0) continue;
    const ke = Math.min(kEnd, kb + Math.round(0.8 / T.step));
    const run = R.y[ke] - R.y[kb];
    if (Math.abs(run) < T.levMinRun) continue;
    const side = R.y[kb] >= scene.ballY ? 1 : -1; // which side of the ball he is on
    const dir = run * side < 0 ? 'in' : 'out';
    const speedEdge = R.p.d.maxSpeed - D.p.d.maxSpeed;
    const wrong = (dir === 'in' && D.leverage === 'outside') || (dir === 'out' && D.leverage === 'inside');
    const trail = Math.max(0, hyp(D.x[ke], D.y[ke], R.x[ke], R.y[ke]) - T.coverRadius);
    if (!wrong || trail < T.levMinOpen) continue;
    const m = {
      id: `leverage:${D.id}:${R.id}`,
      kind: 'leverage',
      defenderId: D.id, receiverId: R.id, receiverIds: [R.id], defenderIds: [D.id],
      leverage: D.leverage, breakDir: dir, technique: D.technique,
      breakAt: r1(kb * T.step), openAt: r1(ke * T.step), openYards: r1(trail),
      breakDepth: r1(R.x[kb] - scene.losX), speedEdge: r2(speedEdge),
      window: { t0: r1(kb * T.step), t1: r1(ke * T.step) },
      peak: { t: r1(ke * T.step), tThrow: r2(kb * T.step) },
      geometry: { defender: { id: D.id, x: r2(D.x[kb]), y: r2(D.y[kb]) }, threats: [pt(scene, R, ke)], margin: r1(trail) },
      severity: severityOf(trail, 0.8),
    };
    m.severityLabel = severityLabel(m.severity);
    m.title = `Leverage mismatch: ${D.id} on ${R.id}`;
    m.text = `${D.id} plays ${D.leverage} leverage on ${R.id}, whose ${R.routeName} breaks ${dir === 'in' ? 'inside' : 'outside'} at ${m.breakDepth} yd (${m.breakAt.toFixed(1)} s): `
      + `the break runs away from his leverage and he trails by about ${m.openYards.toFixed(1)} yd at ${m.openAt.toFixed(1)} s`
      + (speedEdge >= 0.3 ? `; ${R.id} is also ${speedEdge.toFixed(1)} yd/s faster.` : '.');
    out.push(m);
  }
  out.sort(bySeverity);
}

// ---------------------------------------------------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------------------------------------------------

const KIND_TITLES = { high_low: 'High-low bind', horizontal: 'Horizontal stretch', seam: 'Seam stress', rub: 'Pick / rub', leverage: 'Leverage mismatch' };

/** Plain-English name of a conflict kind. */
export function conflictKindLabel(kind) {
  return KIND_TITLES[kind] || 'Conflict';
}

function nameOf(scene, id) {
  const R = recOf(scene, id);
  return R ? `the ${R.routeName} (${R.id})` : id;
}

function finishConflict(c, scene) {
  c.severityLabel = severityLabel(c.severity);
  const o = c.options;
  const at = (x) => `${x.toFixed(1)} s`;
  const yd = (x) => `${x.toFixed(1)} yd`;
  const g = c.geometry;
  if (c.kind === 'high_low' || c.kind === 'horizontal') {
    const what = c.kind === 'high_low' ? 'high-lowed' : 'stretched';
    c.title = `${KIND_TITLES[c.kind]}: ${c.defenderId} (${c.role})`;
    c.headline = c.kind === 'high_low'
      ? `${c.defenderId}, the ${c.role}, is ${what} by ${nameOf(scene, c.receiverIds[0])} over ${nameOf(scene, c.receiverIds[1])}`
      : `${c.defenderId}, the ${c.role}, is ${what} between ${nameOf(scene, c.receiverIds[0])} and ${nameOf(scene, c.receiverIds[1])}`;
    c.text = `${c.headline}, ${yd(g.separation)} apart when the ball would arrive at ${at(c.peak.t)}. `
      + `He reacts in ${g.reaction.toFixed(2)} s and can break about ${yd(g.breakYards[0])} / ${yd(g.breakYards[1])} while the ball is in the air: `
      + `he is ${yd(g.margin)} short of covering both. `
      + `If ${o[0].label}, ${nameOf(scene, o[0].opens)} is open by ${yd(o[0].openYards)} at ${at(o[0].openAt)}; `
      + `if ${o[1].label.replace(c.defenderId + ' ', 'he ')}, ${nameOf(scene, o[1].opens)} window is ${yd(o[1].openYards)}.`;
  } else if (c.kind === 'seam') {
    c.title = `${KIND_TITLES.seam}: ${c.defenderIds[0]} / ${c.defenderIds[1]}`;
    c.headline = `${nameOf(scene, c.receiverIds[0])} runs the seam between ${c.defenderIds[0]} (${c.zoneLabel}) and ${c.defenderIds[1]} (${c.partner.zoneLabel}) while each is held by another route`;
    c.text = `${c.headline[0].toUpperCase()}${c.headline.slice(1)}. `
      + `If ${o[0].label}, ${nameOf(scene, o[0].opens)} is open by ${yd(o[0].openYards)} at ${at(o[0].openAt)}; `
      + `if ${o[1].label}, ${nameOf(scene, o[1].opens)} window is ${yd(o[1].openYards)}. `
      + (g.seamOpen > 0 ? `If neither comes off his route, the seam itself is open by ${yd(g.seamOpen)}.` : 'If neither comes off his route, somebody still closes the seam in time.');
  } else {
    c.title = `${KIND_TITLES.rub}: ${c.defenderId} on ${c.receiverIds[0]}`;
    c.headline = `${c.defenderId}, in man on ${nameOf(scene, c.receiverIds[0])}, is rubbed by ${nameOf(scene, c.receiverIds[1])}`;
    c.text = `${c.headline}: the two routes cross ${yd(g.separation)} apart at ${at(c.peak.tMesh)}, ${g.mesh.depth.toFixed(1)} yd deep, at ${g.crossingAngle} degrees, `
      + `with a body ${yd(g.bodyOnPath)} from his path to his man. `
      + `If ${o[0].label.replace(c.defenderId + ' ', 'he ')}, ${nameOf(scene, o[0].opens)} is open by ${yd(o[0].openYards)} at ${at(o[0].openAt)}`
      + (o[1] ? `; if ${o[1].label}, ${nameOf(scene, o[1].opens)} window is ${yd(o[1].openYards)}.` : '.');
  }
}

function buildSummary(play, scene, conflicts, mismatches) {
  const cov = getCoverage(play.defense && play.defense.coverageId);
  const covName = cov && cov.label ? cov.label : String(play.defense && play.defense.coverageId);
  const conceptId = play.offense && typeof play.offense.conceptId === 'string' ? play.offense.conceptId : null;
  const conceptName = conceptId ? routeWord(conceptId).replace(/\b\w/g, (m) => m.toUpperCase()) : 'This route combination';
  const lines = [];
  let headline;
  if (conflicts.length === 0) {
    headline = `${conceptName} vs ${covName}: no defender is put in a bind.`;
    if (scene.recs.length < 2) lines.push('A conflict needs two routes working on one defender; this play sends out fewer than two.');
    else lines.push('Every pair of routes that shares a defender is close enough for him to play both while the ball is in the air, or another defender closes the open one.');
  } else {
    const c = conflicts[0];
    const worst = Math.min.apply(null, c.options.map((o) => o.openYards));
    headline = `${conceptName} vs ${covName}: ${c.headline}.`;
    if (c.kind === 'rub') {
      lines.push(`Trailing through the traffic leaves ${c.options[0].openYards.toFixed(1)} yd around ${c.peak.t.toFixed(1)} s`
        + (c.options[1] ? `; a clean switch would cut that to ${c.options[1].openYards.toFixed(1)} yd` : '') + ` (${c.severityLabel}, ${c.severity}/100).`);
    } else {
      lines.push(`Whatever ${c.defenderIds.join(' and ')} ${c.defenderIds.length > 1 ? 'do' : 'does'}, somebody is open by at least ${worst.toFixed(1)} yd around ${c.peak.t.toFixed(1)} s (${c.severityLabel}, ${c.severity}/100).`);
    }
    for (let i = 1; i < conflicts.length && i < 3; i++) lines.push(`Also: ${conflicts[i].headline} (${conflicts[i].severityLabel}, ${conflicts[i].severity}/100).`);
  }
  if (mismatches.length > 0) lines.push(`Man matchups: ${mismatches[0].text}`);
  return { headline, lines, concept: conceptName, coverage: covName };
}

// ---------------------------------------------------------------------------------------------------------------------
// What actually happened (recording)
// ---------------------------------------------------------------------------------------------------------------------

function actualChoice(scene, c, rec) {
  const T = scene.T;
  const evs = Array.isArray(rec.events) ? rec.events : [];
  let throwT = null;
  let target = null;
  for (let i = 0; i < evs.length; i++) {
    if (evs[i].type === 'throw_release') { throwT = fin(evs[i].t, null); target = typeof evs[i].target === 'string' ? evs[i].target : null; break; }
  }
  if (target === null && rec.result && typeof rec.result.targetId === 'string' && throwT !== null) target = rec.result.targetId;
  const D = defOf(scene, c.defenderId);
  if (!D) return null;
  const tail = (a) => {
    if (!a.threw) return '. The quarterback never threw.';
    if (a.threwOpenSide) return `. The quarterback threw it there at ${a.throwAt.toFixed(2)} s - the open side (${a.outcome}).`;
    if (a.threwToConflict) return `. The quarterback threw ${nameOf(scene, target)} at ${a.throwAt.toFixed(2)} s${a.chose === target ? ' - the side the defender had taken' : ''} (${a.outcome}).`;
    return `. The quarterback threw elsewhere (${target || 'nobody'} at ${a.throwAt.toFixed(2)} s, ${a.outcome}).`;
  };
  if (c.kind === 'rub') {
    // a rub is judged after the mesh: how far behind his man did he come out of it?
    const own = recOf(scene, c.receiverIds[0]);
    const kr = sampleAt(scene, Math.min(c.peak.t, scene.tEnd));
    const trail = own ? hyp(D.x[kr], D.y[kr], own.x[kr], own.y[kr]) : 0;
    const open = trail - T.coverRadius >= 1.5;
    const a = {
      at: r2(kr * T.step), decidedAtThrow: false, chose: 'trail', openSide: open ? c.receiverIds[0] : null,
      distances: [{ id: c.receiverIds[0], separation: r1(trail), nearestId: D.id, defenderDistance: r1(trail) }],
      threw: throwT !== null, throwAt: throwT === null ? null : r2(throwT), targetId: target,
      threwToConflict: throwT !== null && target !== null && c.receiverIds.indexOf(target) >= 0,
      threwOpenSide: throwT !== null && open && target === c.receiverIds[0],
      outcome: rec.result ? rec.result.outcome : null,
    };
    a.text = `On this snap ${D.id} came out of the mesh ${trail.toFixed(1)} yd behind ${nameOf(scene, c.receiverIds[0])} at ${a.at.toFixed(2)} s` + tail(a);
    return a;
  }
  // judged at the release when the ball came out around the window, otherwise at the window's own decision time
  const inWindow = throwT !== null && throwT >= c.window.t0 - 1.5 && throwT <= c.window.t1 + 0.3;
  const td = inWindow ? throwT : c.peak.tThrow;
  const k = sampleAt(scene, Math.min(td, scene.tEnd));
  const ids = c.kind === 'seam' ? [c.receiverIds[0], c.options[0].opens] : c.receiverIds.slice(0, 2);
  const dist = [];
  for (let i = 0; i < ids.length; i++) {
    const R = recOf(scene, ids[i]);
    dist.push(R ? hyp(D.x[k], D.y[k], R.x[k], R.y[k]) : Infinity);
  }
  let chose = null;
  if (dist.length === 2) {
    if (Math.abs(dist[0] - dist[1]) >= 1.5) chose = dist[0] < dist[1] ? ids[0] : ids[1];
  }
  const openSide = chose === null ? null : chose === ids[0] ? ids[1] : ids[0];
  // real separation of each threat from the nearest defender at that moment
  const seps = [];
  for (let i = 0; i < ids.length; i++) {
    const R = recOf(scene, ids[i]);
    let best = Infinity;
    let who = null;
    if (R) {
      for (let j = 0; j < scene.defs.length; j++) {
        const E = scene.defs[j];
        const d = hyp(E.x[k], E.y[k], R.x[k], R.y[k]);
        if (d < best) { best = d; who = E.id; }
      }
    }
    seps.push({ id: ids[i], separation: r1(best), nearestId: who, defenderDistance: r1(dist[i]) });
  }
  const threw = throwT !== null;
  const a = {
    at: r2(k * T.step), decidedAtThrow: inWindow, chose, openSide, distances: seps,
    threw, throwAt: throwT === null ? null : r2(throwT), targetId: target,
    threwToConflict: threw && target !== null && c.receiverIds.indexOf(target) >= 0,
    threwOpenSide: threw && openSide !== null && target === openSide,
    outcome: rec.result ? rec.result.outcome : null,
  };
  const name = (id) => nameOf(scene, id);
  let s;
  if (chose === null) s = `On this snap ${c.defenderId} stayed between them (${seps.map((e) => `${e.defenderDistance.toFixed(1)} yd from ${e.id}`).join(', ')} at ${a.at.toFixed(2)} s)`;
  else {
    const own = seps[ids.indexOf(chose)];
    const oth = seps[ids.indexOf(openSide)];
    s = `On this snap ${c.defenderId} took ${name(chose)} (${own.defenderDistance.toFixed(1)} yd away at ${a.at.toFixed(2)} s), leaving ${name(openSide)} ${oth.separation.toFixed(1)} yd from the nearest defender (${oth.nearestId})`;
  }
  s += tail(a);
  a.text = s;
  return a;
}

// ---------------------------------------------------------------------------------------------------------------------
// Public: analysis
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Analyse a play for defenders in conflict.
 * @param play  PlayConfig (pre-snap design). Never mutated.
 * @param opts  { recording?  analyse the recorded tracks of a run of this play (and report what really happened),
 *                tune?       overrides of CONFLICT_DEFAULTS,
 *                tracks?     true = include the sampled receiver tracks in the result (for drawing) }
 * @returns { ok, mode: 'design' | 'recording', coverageId, horizon, step, receivers: [{ id, pos, routeName, track? }],
 *            defenders: [{ id, kind, zoneId?, zoneLabel?, role?, targetId? }], conflicts: [Conflict], mismatches: [Mismatch],
 *            summary: { headline, lines, concept, coverage }, error? }
 *
 * Conflict = { id, kind ('high_low' | 'horizontal' | 'seam' | 'rub'), defenderId, defenderIds, receiverIds, zoneId,
 *   zoneLabel, role, deep, partner?, window: { t0, t1 } (ball-arrival times), peak: { t (arrival), tThrow (release) },
 *   geometry: { defender: { id, x, y }, threats: [{ id, x, y, depth }], separation, depthGap, lateralGap, coverRadius,
 *               reaction, maxSpeed, breakYards: [a, b], margin (yd he is short of covering both), ... },
 *   options: [{ id, takes, opens, verb, label, openYards, openAt, flight, nextDefenderId, spot: { dx, dy } }],
 *   severity (0..100), severityLabel, title, headline, text, others, actual? (recording only) }
 */
export function analyzeConflicts(play, opts) {
  const empty = { ok: false, mode: 'design', coverageId: null, horizon: 0, step: 0, receivers: [], defenders: [], conflicts: [], mismatches: [], summary: { headline: '', lines: [], concept: '', coverage: '' } };
  if (!play || typeof play !== 'object' || !play.offense || !play.defense) { empty.error = 'no play'; return empty; }
  const scene = buildScene(play, opts);
  if (!scene) { empty.error = 'the play cannot be simulated'; return empty; }
  const conflicts = [];
  const mismatches = [];
  if (scene.recs.length >= 2) {
    zoneBinds(scene, conflicts);
    seamStress(scene, conflicts);
    rubs(scene, conflicts);
  }
  leverageMismatches(scene, mismatches);
  conflicts.sort(bySeverity);
  const rec = scene.recorded ? opts.recording : null;
  if (rec) for (let i = 0; i < conflicts.length; i++) conflicts[i].actual = actualChoice(scene, conflicts[i], rec);
  const withTracks = !!(opts && opts.tracks);
  return {
    ok: true,
    mode: scene.recorded ? 'recording' : 'design',
    coverageId: play.defense.coverageId || null,
    horizon: r2(scene.tEnd), step: scene.T.step, losX: scene.losX, ballY: scene.ballY,
    receivers: scene.recs.map((R) => {
      const o = { id: R.id, pos: R.pos, routeName: R.routeName };
      if (withTracks) o.track = R.x.map((x, k) => ({ t: r2(k * scene.T.step), x: r2(x), y: r2(R.y[k]) }));
      return o;
    }),
    defenders: scene.defs.map((D) => (D.kind === 'zone'
      ? { id: D.id, kind: D.match ? 'match' : 'zone', zoneId: D.z.id, zoneLabel: D.z.label, role: roleWord(D.z), deep: D.z.deep }
      : { id: D.id, kind: 'man', targetId: D.targetId, leverage: D.leverage })),
    conflicts,
    mismatches,
    summary: buildSummary(play, scene, conflicts, mismatches),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Public: counterfactual with the real engine
// ---------------------------------------------------------------------------------------------------------------------

function defPlayer(play, id) {
  const list = play.defense.players;
  for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
  return null;
}

function setAssignment(play, id, a) {
  const p = defPlayer(play, id);
  if (!p) return false;
  p.assignment = a;
  if (!play.defense.overrides || typeof play.defense.overrides !== 'object') play.defense.overrides = {};
  play.defense.overrides[id] = JSON.parse(JSON.stringify(a));
  return true;
}

/** Size (yd) of the zone a defender is given around the route he is told to take in a counterfactual. */
export const COUNTERFACTUAL_ZONE = Object.freeze({ width: 8, depth: 6 });

/**
 * The plays that test each choice of a conflict (or leverage mismatch) with the real engine. The first variant is the
 * play as called; every other one is a copy in which ONLY the conflicted defender's assignment differs (alignments
 * are kept, so the pre-snap picture is identical):
 *   zone binds / seam stress   his zone becomes a small custom zone whose landmark is the spot of the route he takes
 *   rub                        'switch': the two man defenders trade receivers
 *   leverage mismatch          the opposite leverage
 * @returns [{ id, label, takes?, opens?, defenderId?, play }]
 */
export function counterfactualVariants(play, conflict) {
  const out = [{ id: 'base', label: 'As called', play: clonePlay(play) }];
  if (!conflict || typeof conflict !== 'object') return out;
  if (conflict.kind === 'leverage') {
    const copy = clonePlay(play);
    const p = defPlayer(copy, conflict.defenderId);
    if (p && p.assignment && p.assignment.type === 'man') {
      const lev = conflict.leverage === 'outside' ? 'inside' : 'outside';
      setAssignment(copy, p.id, Object.assign({}, p.assignment, { leverage: lev }));
      out.push({ id: 'leverage:' + lev, label: `${p.id} plays ${lev} leverage`, defenderId: p.id, takes: conflict.receiverId, opens: conflict.receiverId, play: copy });
    }
    return out;
  }
  const options = Array.isArray(conflict.options) ? conflict.options : [];
  for (let i = 0; i < options.length; i++) {
    const o = options[i];
    const copy = clonePlay(play);
    if (conflict.kind === 'rub') {
      if (o.id !== 'switch') continue;
      const a = defPlayer(copy, conflict.defenderId);
      const b = defPlayer(copy, o.with);
      if (!a || !b || !a.assignment || !b.assignment || a.assignment.type !== 'man' || b.assignment.type !== 'man') continue;
      const ta = a.assignment.targetId;
      setAssignment(copy, a.id, Object.assign({}, a.assignment, { targetId: b.assignment.targetId }));
      setAssignment(copy, b.id, Object.assign({}, b.assignment, { targetId: ta }));
      out.push({ id: o.id, label: o.label, defenderId: a.id, takes: o.takes, opens: o.opens, play: copy });
      continue;
    }
    const who = o.by || conflict.defenderId;
    if (!o.spot || !defPlayer(copy, who)) continue;
    const zone = customRectZone({ dx: Math.max(1, o.spot.dx), dy: o.spot.dy, width: COUNTERFACTUAL_ZONE.width, depth: COUNTERFACTUAL_ZONE.depth });
    setAssignment(copy, who, zone);
    out.push({ id: o.id, label: o.label, defenderId: who, takes: o.takes, opens: o.opens, play: copy });
  }
  return out;
}

function pct(a, b) {
  return b > 0 ? (100 * a) / b : 0;
}

/**
 * Measured outcome of each choice, from completed batch rows only.
 * @param conflict the conflict (or mismatch) the variants were built from
 * @param runs     [{ id, label, takes?, opens?, rows: [montecarlo row] }] in counterfactualVariants order
 * @returns { n, variants: [{ id, label, takes, opens, n, attempts, completionPct, yardsPerPlay, intPct, sackPct,
 *            receivers: { [id]: { targets, targetPct, completions, catchPct, yards, yardsPerTarget } } }],
 *            lines: [plain English], verdict }
 */
export function summarizeCounterfactual(conflict, runs) {
  const ids = conflict && Array.isArray(conflict.receiverIds) ? conflict.receiverIds : [];
  const variants = [];
  const list = Array.isArray(runs) ? runs : [];
  for (let v = 0; v < list.length; v++) {
    const run = list[v];
    const rows = Array.isArray(run.rows) ? run.rows : [];
    const n = rows.length;
    let attempts = 0;
    let comps = 0;
    let yards = 0;
    let ints = 0;
    let sacks = 0;
    const per = {};
    for (let i = 0; i < ids.length; i++) per[ids[i]] = { targets: 0, targetPct: 0, completions: 0, catchPct: 0, yards: 0, yardsPerTarget: 0 };
    for (let i = 0; i < n; i++) {
      const r = rows[i];
      yards += r.yards;
      if (r.outcome === 'complete' || r.outcome === 'incomplete' || r.outcome === 'interception' || r.outcome === 'throwaway') attempts++;
      if (r.outcome === 'complete') comps++;
      if (r.outcome === 'interception') ints++;
      if (r.outcome === 'sack') sacks++;
      const e = r.targetId !== null && r.targetId !== undefined ? per[r.targetId] : null;
      if (e && r.outcome !== 'throwaway') {
        e.targets++;
        if (r.outcome === 'complete') { e.completions++; e.yards += r.yards; }
      }
    }
    for (let i = 0; i < ids.length; i++) {
      const e = per[ids[i]];
      e.targetPct = r1(pct(e.targets, n));
      e.catchPct = r1(pct(e.completions, e.targets));
      e.yardsPerTarget = r1(e.targets > 0 ? e.yards / e.targets : 0);
      e.yards = r1(e.yards);
    }
    variants.push({
      id: run.id, label: run.label, takes: run.takes || null, opens: run.opens || null, n, attempts,
      completionPct: r1(pct(comps, attempts)), yardsPerPlay: r2(n > 0 ? yards / n : 0), intPct: r1(pct(ints, n)), sackPct: r1(pct(sacks, n)),
      receivers: per,
    });
  }
  const lines = [];
  const base = variants.length > 0 && variants[0].id === 'base' ? variants[0] : null;
  const rec = (v, id) => {
    const e = v.receivers[id];
    return e ? `${id} targeted ${e.targets}/${v.n}, caught ${e.completions}` + (e.targets > 0 ? ` (${e.yardsPerTarget.toFixed(1)} yd/target)` : '') : '';
  };
  for (let v = 0; v < variants.length; v++) {
    const x = variants[v];
    if (x.n === 0) { lines.push(`${x.label}: no plays completed.`); continue; }
    const parts = ids.map((id) => rec(x, id)).filter((s) => s);
    lines.push(`${x.label}: ${parts.join('; ')}. Offense ${x.yardsPerPlay.toFixed(1)} yd/play, ${x.completionPct.toFixed(0)}% complete, ${x.intPct.toFixed(0)}% intercepted.`);
  }
  let verdict = '';
  const alts = variants.filter((x) => x.id !== 'base' && x.n > 0);
  if (base && base.n > 0 && alts.length > 0) {
    let lo = alts[0];
    for (let i = 1; i < alts.length; i++) if (alts[i].yardsPerPlay < lo.yardsPerPlay) lo = alts[i];
    const open = alts.map((x) => {
      const e = x.opens ? x.receivers[x.opens] : null;
      const b = x.opens ? base.receivers[x.opens] : null;
      return e && b ? `when ${x.label}, ${x.opens} is targeted on ${e.targetPct.toFixed(0)}% of plays (as called ${b.targetPct.toFixed(0)}%) and completed to him on ${pct(e.completions, x.n).toFixed(0)}% (as called ${pct(b.completions, base.n).toFixed(0)}%)` : '';
    }).filter((s) => s);
    if (open.length) verdict = 'Measured: ' + open.join('; ') + '. ';
    if (lo.yardsPerPlay >= base.yardsPerPlay - 0.25) verdict += `No choice helps the defense: the offense gains ${base.yardsPerPlay.toFixed(1)} yd/play as called and at least ${lo.yardsPerPlay.toFixed(1)} whichever way he commits.`;
    else verdict += `The defense's best answer is "${lo.label}": ${lo.yardsPerPlay.toFixed(1)} yd/play against ${base.yardsPerPlay.toFixed(1)} as called.`;
    if (base.n < 30) verdict += ` (${base.n} plays per choice: a small sample.)`;
  }
  return { n: base ? base.n : 0, variants, lines, verdict };
}

/**
 * Run the counterfactual now, synchronously (tests, scripts; the UI runs the same variants through the batch worker).
 * Every variant is simulated on the SAME seeds (montecarlo.playSeed(seedBase, i)), so the choices are compared on
 * identical snaps. opts = { n (default 20), seedBase (default play.seed) }.
 */
export function measureCounterfactual(play, conflict, opts) {
  const o = opts || {};
  const n = Math.max(1, Math.floor(fin(o.n, 20)));
  const seedBase = fin(o.seedBase, fin(play && play.seed, 1));
  const variants = counterfactualVariants(play, conflict);
  const runs = variants.map((v) => ({ id: v.id, label: v.label, takes: v.takes, opens: v.opens, rows: runBatchSync(v.play, { n, seedBase }).plays }));
  const out = summarizeCounterfactual(conflict, runs);
  out.seedBase = seedBase;
  return out;
}
