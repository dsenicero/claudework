// Coverage brain: every defender who is not rushing - zone drops and zone discipline, man coverage technique, match
// coverage (through matchRules.js), spies, doubles / brackets, simulated pressures, and breaking on the thrown ball.
//
// Engine contract (docs/SUBSYSTEMS.md 7.5):
//   init(world)     once after createWorld.
//   update(world)   engine step 4 (after linePlay.updateRushers, before pursuit.update), every tick, every phase.
//                   Returns at once in 'after_catch' / 'return' / 'dead' (pursuit.js owns everybody then).
//
// NO OMNISCIENCE. Everything a defender knows about an opponent comes from perception.observe() (his position and
// velocity one reaction time ago) and perception.ballObservation() (the ball / the quarterback's public look point,
// equally delayed). A defender BELIEVES a receiver is at  seen position + seen velocity x age.  This file never reads
// an offensive player's play definition, his brain, the quarterback's chosen target or the throw's aim point.
// Eyes: zone defenders look at the quarterback and only notice receivers inside their field of view or within a
// short "feel" radius that grows with awareness (awr); man defenders look at their man and only notice a throw when
// the ball is in view - otherwise late, from the receiver's hands (see HANDS_CUE_SEC).
//
// What each assignment plays:
//   zone    read step (underneath players diagnose pass first: recognitionTime), drop to the landmark (backpedal /
//           shuffle / turn-and-run by distance), then zone discipline:
//             deep zones     stay over the top of the deepest perceived threat in the zone, split two verticals,
//                            cushion toward the nearest vertical when the zone is empty; turn and run when the
//                            cushion breaks. Tampa middle is a deep zone the MIKE has to RUN to (20 yd).
//             underneath     sink under an intermediate route behind him (into the QB -> receiver lane), wall / carry
//                            a crosser through the zone, hang over and rally to a shallow route (flat players widen
//                            with it and leave the route behind them - the curl window), lean to the nearest threat
//                            when the zone is empty; pass a receiver who leaves to the next zone (handoff_pass_off,
//                            one seeded communication draw -> blown_assignment). Zone skill (zcv) is anticipation:
//                            how early a route on its way INTO the zone is picked up, how far ahead of a crosser he
//                            plays, how tight he sinks / squeezes.
//             QB read        lean toward where the quarterback is looking: up to
//                            zoneBreakAggression x (1.5 + 5 x zoneSkill) yd (x 1.8 once his windup is perceived),
//                            ramping in from EYE_READ_FROM after the snap; in a high-low he comes off the route
//                            behind him when the eyes go to the shallow one. Never against the motion of the route
//                            he is walling (robber excepted). The same lean is what a look-off exploits.
//   man     press (jam window at the line), off (controlled backpedal that gives up cushion as the stem comes, hip
//           flip - a time cost from plantTime and manSkill - then turn and run), trail; leverage offset; cuts are
//           acted on only after the reaction delay (perception) PLUS route recognition (routeRecogTime x
//           variance.recognition x MAN_RECOG_FRAC): until then he keeps running the old stem, and a defender who
//           is already running with his man then pays a speed turn (the same hip cost) before he drives. A cut is a
//           change of the SEEN direction of more than CUT_ANGLE_DEG against the stem (rounded cuts included), or a
//           runner who sits down. On a recognised break one seeded draw
//           (falseStepProb scaled by route recognition) can make him bite: he overcommits to that break for a while
//           (false_step) - fatal against a double move. Beaten over the top -> trail with the recovery burst.
//   match   matchRules.resolve() says zone / sink / man / carry / wall / rob; the technique is played here.
//   double  over / under / inside / outside bracket on the perceived receiver.     spy  mirror the QB, attack a scramble.
//   blitz with sim: true   shows rush for SIM_SHOW_SEC, then plays dropTo.
//   ball in the air: after his own reaction delay (and only once he has SEEN it) estimate the landing point from the
//           observed trajectory; undercut for the interception when he can get there first (ball skills widen the
//           margin), otherwise play through the catch point; a defender under the flight path steps into the lane.
//
// Randomness (world.rng only, each draw tied to a physical event and logged with prob / roll):
//   one leverage draw per man defender at the snap (wrong leverage, awr), one bite draw per recognised break (max 2 per
//   receiver), one communication draw per zone exchange. Simplifications: DECISIONS.md (coverage section).

import { DT, FIELD, OFFENSE_COUNT } from '../core/constants.js';
import { rngNext } from '../core/rng.js';
import { isRusher } from '../defense/coverages.js';
import { zoneBounds, zoneContains, zoneFamily, zoneGeometry, zoneLabel } from '../defense/zones.js';
import { setIntent, arriveIntent, stopIntent, timeToReach, arriveSpeed } from './kinematics.js';
import { observe, ballObservation, releasePerceived, inVisionCone, gazeAngle, reactionTicks, observeFlags, FLAG_WINDUP, FLAG_TRACKING, DEFAULT_FOV_HALF_ANGLE } from './perception.js';
import { emit } from './events.js';
import { predictLanding } from './ball.js';
import { resolve as resolveMatch, isBlindTo, setBlind, markPassed, hasPassed, describeMatch } from './matchRules.js';

/** Defenders within this distance (yd) of where the ball is coming down break on it. */
export const BREAK_RANGE = 18;
/** Off-man coverage plays this far over the top of the receiver's believed position (yd). */
export const MAN_TRAIL_DEPTH = 1.0;
/** Trail technique plays this far underneath (behind) the receiver (yd). */
export const TRAIL_UNDER = 1.0;
const TRAIL_WAIT_WIDTH = 3; // yd: a trail defender waits for his man only while he is within this far laterally
/** Lateral leverage offset (yd). */
export const LEVERAGE_YD = 1.0;
/** Share of routeRecogTime a man defender needs on top of his reaction time before he acts on a break. */
export const MAN_RECOG_FRAC = 0.4;
/** Observed change of direction (deg) that counts as a break. */
export const CUT_ANGLE_DEG = 35;
/** Share of recognitionTime an underneath zone defender spends reading pass before he drops. */
export const ZONE_READ_FRAC = 0.4;
/** A simulated pressure shows rush this long (s) before dropping. */
export const SIM_SHOW_SEC = 0.4;
/** A defender who cannot see the ball notices the throw this long before it arrives near his man (s, plus ball skill). */
export const HANDS_CUE_SEC = 0.45;
/** A defender who has not seen the throw picks the cue up from a receiver turning for the ball within this range (yd). */
export const HANDS_CUE_RANGE = 6;
const CUE = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };
/** Zone "feel" radius for receivers outside the field of view: FEEL_BASE + FEEL_PER_AWR x awr (yd). */
export const FEEL_BASE = 2;
export const FEEL_PER_AWR = 0.06;
/** Seconds a blown zone exchange leaves the receiving defender unaware of the receiver. */
export const ZONE_BLOWN_SEC = 1.0;

const COS_CUT = Math.cos((CUT_ANGLE_DEG * Math.PI) / 180);
const REF_ALPHA = 0.07; // low-pass on the reference direction of the receiver's stem
const SETTLE_TICKS = 20; // after a recognised break the reference direction follows the receiver for this long
const COS_STEM = Math.cos((12 * Math.PI) / 180); // within this of the reference he is "still on his stem"
const MAN_LEAD = 0.2; // s of lead on the believed velocity
const MAN_LEAD_MAX = 0.9; // a defender closing from distance leads by his own travel time, up to this (s)
const BITE_LEAD = 0.45; // s of lead while overcommitted
const BITE_SPEED_FRAC = 0.8; // a biting defender expects the receiver out of the break at this share of his stem speed
const FLIP_GAP_BASE = 2.0; // off-man opens the hips when the cushion is down to this (yd) ...
const FLIP_GAP_SEC = 0.55; // ... plus the closing speed x (hip-flip time + this), the time it takes to get up to speed
const PEDAL_GIVE = 0.5; // yd of cushion an off-man defender gives up per yd of the receiver's stem ...
const PEDAL_MIN_GAP = 3.0; // ... down to this much (yd)
const JAM_BASE = 0.3;
const JAM_SKILL = 0.55;
const OVER_TOP = 3.0; // deep zone cushion over the deepest threat (plus up to 2.5 yd for a poor zone defender)
const DEEP_LOOK = 0.9; // s of projection of a vertical threat (about what a backpedalling deep defender needs to turn and run with him)
/** Yards past the edge of his deep zone a defender stays on top of the vertical route he was carrying when nobody else threatens the zone. */
export const DEEP_CARRY_YD = 9;
/** ... once that route is at least this deep (yd). */
export const DEEP_CARRY_MIN_DEPTH = 8;
/** Lateral speed (yd/s) toward his zone at which a deep route just outside it counts as coming into it. */
export const DEEP_INCOMING_VY = 2.5;
const UNDER_MARGIN = 2.5; // an underneath defender relates to threats this far outside his rectangle
const MAX_SINK = 2.5; // yd past his landmark an underneath defender will sink under a route behind him
const PASS_MIN_TICKS = 15; // he must have related to a receiver this long before "passing" him is an exchange
const SCRAMBLE_AFTER_SEC = 1.0;
const PLANT_MIN_SPEED = 2.5; // above this speed (yd/s) a reversal of more than ~105 degrees is a plant, not an arc
const PLANT_COS = -0.26;
const ANTICIPATE_BASE = 0.2; // s ahead an underneath zone defender projects a route toward his zone ...
const ANTICIPATE_SKILL = 0.7; // ... plus this x zoneSkill (0.55 s for an average defender)
/**
 * How early (s) a flat / curl-flat defender recognises a shallow route coming outward at him and leaves the route he
 * is sinking under: FLAT_TRIGGER_MAX_SEC x clamp((zoneSkill - FLAT_TRIGGER_SKILL0) / (1 - FLAT_TRIGGER_SKILL0), 0, 1).
 * A defender at or below FLAT_TRIGGER_SKILL0 sees it only when it is 3 yd from his landmark (the old fixed rule).
 */
export const FLAT_TRIGGER_MAX_SEC = 1.3;
export const FLAT_TRIGGER_SKILL0 = 0.5;
export function flatTriggerSec(zoneSkill) {
  return FLAT_TRIGGER_MAX_SEC * clamp((zoneSkill - FLAT_TRIGGER_SKILL0) / (1 - FLAT_TRIGGER_SKILL0), 0, 1);
}
const EYES_ON_YD = 3; // a receiver this close to the quarterback's line of sight is the one he is looking at
const EYE_READ_FROM = 0.6; // s after the snap before zone defenders start reading the quarterback's eyes ...
const EYE_READ_RAMP = 0.6; // ... fully by EYE_READ_FROM + this

const OBS = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };
const BALL = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, released: false, state: '', holder: -1, lookX: 0, lookY: 0, age: 0, ticks: 0 };
const LAND = { x: 0, y: 0, t: 0 };
const MATCH = { mode: 'zone', x: 0, y: 0, targetIdx: -1, trigger: null, converted: false, role: null };
const SEP = { dist: 0, idx: -1 };
// perceived threats of the defender being updated (scratch, refilled per call)
const TH = {
  n: 0, idx: new Int8Array(OFFENSE_COUNT), x: new Float64Array(OFFENSE_COUNT), y: new Float64Array(OFFENSE_COUNT),
  vx: new Float64Array(OFFENSE_COUNT), vy: new Float64Array(OFFENSE_COUNT),
};
// target of the technique being computed (scratch)
const TG = { tx: 0, ty: 0, tvx: 0, tvy: 0, prim: -1, run: false };
// per-defender flags for the tick (scratch)
const NOW = { scramble: false, windup: false, tSnap: 0 };

// Geometry of a zone / match assignment, memoised per assignment object (assignments are immutable: replaced, never edited).
const ZINFO = new WeakMap();

function num(v, d) {
  return typeof v === 'number' && v === v && v !== Infinity && v !== -Infinity ? v : d;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function r2(v) {
  return Math.round(v * 100) / 100;
}

function r4(v) {
  return Math.round(v * 10000) / 10000;
}

/** Is this defender in coverage (anything but an active rush / non-sim blitz assignment)? */
export function isCoverageDefender(player) {
  return player.team === 'D' && !isRusher(player.assignment);
}

/** The assignment a defender is actually playing: a simulated pressure plays its dropTo. */
function effective(a) {
  if (a && a.type === 'blitz' && a.sim && a.dropTo) return a.dropTo;
  return a;
}

/** Index of the receiver a defender is covering man-to-man (man, double, or a match rule that converted), or -1. */
export function coverageTargetIdx(world, player) {
  const a = effective(player.assignment);
  if (!a) return -1;
  if (a.type === 'match') {
    const m = player.brain ? player.brain.match : null;
    return m && m.targetIdx >= 0 && (m.mode === 'man' || m.mode === 'carry' || m.mode === 'wall') ? m.targetIdx : -1;
  }
  if (a.type !== 'man' && a.type !== 'double') return -1;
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

function newCov() {
  return {
    // responsibility bookkeeping (currentResponsibility)
    rk: '', rkey: -1, rzone: '', rs: 0,
    // man technique
    tgt: -1, mp: '', flipUntil: -1, jamUntil: -1,
    rvx: 0, rvy: 0, refOk: false, lbx: 0, lby: 0,
    recogUntil: -1, turnUntil: -1, settleUntil: -1, sx: 0, sy: 0, sTick: 0, recogPending: false, peak: 0, pk0: 0, fx: 0, fy: 0, fvx: 0, fvy: 0, cutN: 0, cutTick: -1,
    biteUntil: -1, bx: 0, by: 0, bvx: 0, bvy: 0,
    levDrawn: false, levFlip: false, preOff: 0, preX: 0, preSet: false,
    // zone discipline
    prim: -1, primSince: -1, plx: 0, ply: 0, pvx: 0, pvy: 0,
    // quarterback read / scramble
    wuTick: -1, scrTick: -1,
    // ball in the air
    broke: false, sawThrow: false, seenTick: -1, burst: false, cueTick: -1, cueIdx: -1,
  };
}

function covOf(p) {
  let cov = p.brain.cov;
  if (!cov) {
    cov = p.brain.cov = newCov();
    if (p.brain.lookAt === undefined) p.brain.lookAt = 'ball';
  }
  return cov;
}

/** Engine hook: scratch for every defender (a rusher may become a coverage player: delayed blitz, sim pressure). */
export function init(world) {
  for (let i = OFFENSE_COUNT; i < world.players.length; i++) {
    const p = world.players[i];
    if (!p) continue;
    p.brain.cov = newCov();
    if (isCoverageDefender(p)) p.brain.lookAt = 'ball';
  }
}

function writeSeparation(world) {
  const m = world.metrics;
  if (!m || !world.eligible) return;
  for (let k = 0; k < world.eligible.length; k++) {
    const idx = world.eligible[k];
    trueSeparation(world, idx, SEP);
    m.separation[idx] = SEP.dist;
    m.nearestDefenderIdx[idx] = SEP.idx;
  }
}

function setResp(cov, kind, key, zone, tick) {
  if (cov.rk !== kind || cov.rkey !== key || cov.rzone !== zone) {
    cov.rk = kind;
    cov.rkey = key;
    cov.rzone = zone;
    cov.rs = tick;
  }
}

function burst(p, cov) {
  p.intent.accelMul = num(p.d.recoveryBurst, 1);
  cov.burst = true;
}

// ---------------------------------------------------------------------------------------------------------------------
// Movement helpers (intents only: kinematics moves the player)
// ---------------------------------------------------------------------------------------------------------------------

// Go to a point that may itself be moving at (tvx, tvy): park on a still point, run through a moving one with a lead.
function moveTo(p, tx, ty, tvx, tvy, mode, fx, fy) {
  if (ty < 0.5) ty = 0.5;
  else if (ty > FIELD.WIDTH - 0.5) ty = FIELD.WIDTH - 0.5;
  if (tx > FIELD.LENGTH - 0.5) tx = FIELD.LENGTH - 0.5;
  const ts = Math.sqrt(tvx * tvx + tvy * tvy);
  const dx = tx - p.x;
  const dy = ty - p.y;
  const dist = Math.sqrt(dx * dx + dy * dy);
  const vm = p.d.maxSpeed;
  // Reversing field: plant and drive instead of carrying speed around a wide arc (the brake is his own decel).
  if (p.speed > PLANT_MIN_SPEED && dist > 1 && p.vx * dx + p.vy * dy < PLANT_COS * p.speed * dist) {
    stopIntent(p, fx, fy);
    return;
  }
  if (ts < 1.2) {
    if (dist < 0.2) stopIntent(p, fx, fy);
    else arriveIntent(p, tx, ty, vm, mode, fx, fy);
    return;
  }
  let lead = vm > 0 ? dist / vm : 0;
  if (lead > 0.35) lead = 0.35;
  else if (lead < 0.1) lead = 0.1;
  // close on him flat out, but arrive at HIS speed (plus a little to keep closing) instead of running through him
  // (only the part of his motion that goes my way counts: a receiver coming AT me is met under control)
  let along = dist > 1e-6 ? (tvx * dx + tvy * dy) / dist : ts;
  if (along < 0) along = 0;
  let sp = arriveSpeed(p, dist, along) + 0.6;
  if (sp > vm) sp = vm;
  setIntent(p, tx + tvx * lead, ty + tvy * lead, sp, mode, fx, fy);
}

// Footwork toward a zone spot while keeping the eyes on the quarterback.
function zoneMode(p, tx, ty, urgent) {
  const dx = tx - p.x;
  const dy = ty - p.y;
  const dist = Math.sqrt(dx * dx + dy * dy);
  if (urgent || dist > 7) return 'run';
  if (dx > 0.3 && dx >= Math.abs(dy) * 0.6) return 'backpedal';
  if (dist < 4 && dx > -1.5) return 'shuffle';
  return 'run';
}

// ---------------------------------------------------------------------------------------------------------------------
// Zone geometry
// ---------------------------------------------------------------------------------------------------------------------

function zinfoOf(world, a) {
  let z = ZINFO.get(a);
  if (z) return z;
  let src = a;
  if (a.type !== 'zone') {
    // a match rule's base zone: its landmark plus the standard rectangle of the zone id
    const fam0 = zoneFamily(a.zone);
    const g = fam0 !== 'custom' ? zoneGeometry(a.zone, { ballY: world.ballY, losX: world.losX }) : null;
    const lm0 = a.landmark || (g ? g.landmark : { dx: 10, dy: 0 });
    src = { zone: g ? a.zone : 'custom', landmark: lm0, width: 10, depth: 8 };
    if (g) {
      // keep the standard size but centre it on the rule's own landmark laterally
      const sh = lm0.dy - g.landmark.dy;
      src.bounds = { dx0: g.bounds.dx0, dx1: g.bounds.dx1, dy0: g.bounds.dy0 + sh, dy1: g.bounds.dy1 + sh };
    }
  }
  const b = zoneBounds(src) || { dx0: 5, dx1: 15, dy0: -5, dy1: 5 };
  const fam = zoneFamily(src.zone);
  const lm = src.landmark || { dx: (b.dx0 + b.dx1) / 2, dy: (b.dy0 + b.dy1) / 2 };
  let deep = fam === 'deepThird' || fam === 'deepHalf' || fam === 'deepQuarter' || fam === 'tampaMiddle';
  if (fam === 'custom') deep = lm.dx >= 14; // a custom region whose landmark is 14+ yd deep is played as a deep zone
  let x0 = b.dx0;
  let y0 = b.dy0;
  let y1 = b.dy1;
  if (fam === 'curlFlat') {
    // curl-to-flat: the flat outside the curl window is his as well
    if (lm.dy >= 0) y1 = Math.max(y1, FIELD.WIDTH - world.ballY);
    else y0 = Math.min(y0, -world.ballY);
    x0 = Math.min(x0, 0);
  }
  z = {
    id: typeof src.zone === 'string' ? src.zone : 'custom', fam, deep,
    tampa: fam === 'tampaMiddle',
    flat: fam === 'flat' || fam === 'hardFlat' || fam === 'softFlat' || fam === 'curlFlat',
    hardFlat: fam === 'hardFlat',
    robber: fam === 'robber',
    lmDx: num(lm.dx, 10), lmDy: num(lm.dy, 0),
    x0, x1: b.dx1, y0, y1,
    poly: Array.isArray(src.poly) && src.poly.length >= 3 ? src : null,
  };
  ZINFO.set(a, z);
  return z;
}

// Ball-frame point inside the zone rectangle grown by `m` yards (a polygon zone uses its own outline when m = 0).
function inBox(z, dx, dy, m) {
  if (z.poly && m === 0) return zoneContains(z.poly, dx, dy);
  return dx >= z.x0 - m && dx <= z.x1 + m && dy >= z.y0 - m && dy <= z.y1 + m;
}

// ---------------------------------------------------------------------------------------------------------------------
// Perceived threats
// ---------------------------------------------------------------------------------------------------------------------

// Receivers this defender is aware of right now (eyes on (gx, gy)): inside his field of view, or close enough to feel.
function gatherThreats(world, p, i, gx, gy) {
  const players = world.players;
  const tick = world.tick;
  const gaze = Math.atan2(gy - p.y, gx - p.x);
  const fov = p.brain.fovHalfAngle > 0 ? p.brain.fovHalfAngle : DEFAULT_FOV_HALF_ANGLE;
  const feel = FEEL_BASE + FEEL_PER_AWR * num(p.attrs ? p.attrs.awr : 50, 50);
  const feel2 = feel * feel;
  let n = 0;
  for (let k = 0; k < OFFENSE_COUNT && k < players.length; k++) {
    const t = players[k];
    if (!t || t.pos === 'QB' || t.pos === 'OL' || t.state === 'down') continue;
    if (isBlindTo(p, k, tick)) continue;
    observe(world, i, k, OBS);
    const depth = OBS.x - world.losX;
    const sp2 = OBS.vx * OBS.vx + OBS.vy * OBS.vy;
    if (depth < 0.5 && sp2 < 4) continue; // has not released (in a stance, or in to block)
    if (depth < -2 && Math.abs(OBS.vy) < 2.5) continue; // moving around in the backfield, not a route yet
    const dx = OBS.x - p.x;
    const dy = OBS.y - p.y;
    if (dx * dx + dy * dy > feel2 && !inVisionCone(p, gaze, fov, OBS.x, OBS.y)) continue;
    TH.idx[n] = k;
    TH.x[n] = OBS.x + OBS.vx * OBS.age;
    TH.y[n] = OBS.y + OBS.vy * OBS.age;
    TH.vx[n] = OBS.vx;
    TH.vy[n] = OBS.vy;
    n++;
  }
  TH.n = n;
  return n;
}

// ---------------------------------------------------------------------------------------------------------------------
// Zone technique
// ---------------------------------------------------------------------------------------------------------------------

function zoneReadSec(p, z) {
  if (z.deep && !z.tampa) return 0; // deep players bail at the snap
  const lb = p.pos === 'ILB' || p.pos === 'OLB' || p.pos === 'DE' || p.pos === 'DT';
  const frac = z.tampa ? 0.5 * ZONE_READ_FRAC : lb ? ZONE_READ_FRAC : 0.5 * ZONE_READ_FRAC;
  return frac * num(p.d.recognitionTime, 0.55);
}

// Deep zone: stay over the top of the deepest threat; split two verticals; cushion to the nearest when empty.
function deepTarget(world, p, z, lmX, lmY, zs, carryIdx) {
  const losX = world.losX;
  const y0 = world.ballY + z.y0;
  const y1 = world.ballY + z.y1;
  let best = -1;
  let bestX = -Infinity;
  let second = -1;
  let secondX = -Infinity;
  let near = -1;
  let nearD = Infinity;
  let carry = -1;
  for (let k = 0; k < TH.n; k++) {
    const bx = TH.x[k];
    const by = TH.y[k];
    const vx = TH.vx[k];
    const depth = bx - losX;
    const proj = bx + vx * DEEP_LOOK;
    const inLat = by >= y0 - 2 && by <= y1 + 2;
    // the man he has been staying on top of, breaking out of his zone while still going deep (a post from his third)
    if (!inLat && TH.idx[k] === carryIdx && depth >= DEEP_CARRY_MIN_DEPTH && vx > 1.5 && by >= y0 - DEEP_CARRY_YD && by <= y1 + DEEP_CARRY_YD) carry = k;
    // a deep route bending TOWARD his zone from just outside it (a post coming into the middle of the field): he can
    // see where it is going, so it already counts as a threat to the zone and he starts to midpoint it
    const incoming = !inLat && depth >= DEEP_CARRY_MIN_DEPTH && vx > 2 && ((by < y0 && TH.vy[k] > DEEP_INCOMING_VY && y0 - by < DEEP_CARRY_YD) || (by > y1 && TH.vy[k] < -DEEP_INCOMING_VY && by - y1 < DEEP_CARRY_YD));
    if ((inLat || incoming) && depth >= 3 && (vx > 1.5 || depth >= z.x0 - 3)) {
      if (proj > bestX) {
        second = best;
        secondX = bestX;
        best = k;
        bestX = proj;
      } else if (proj > secondX) {
        second = k;
        secondX = proj;
      }
    } else if (depth >= 5 && vx > 2) {
      const d = by < y0 ? y0 - by : by > y1 ? by - y1 : 0;
      if (d < nearD) {
        nearD = d;
        near = k;
      }
    }
  }
  const over = OVER_TOP + 2.5 * (1 - zs);
  TG.tvx = 0;
  TG.tvy = 0;
  TG.prim = -1;
  TG.run = false;
  // Nobody else threatens his zone: he stays on top of the deep route he was carrying as it bends out of the zone
  // (a Cover 3 corner squeezing #1's post) until it is DEEP_CARRY_YD past his boundary or stops going deep.
  let lat = 1;
  if (best < 0 && carry >= 0) {
    best = carry;
    bestX = TH.x[carry] + TH.vx[carry] * DEEP_LOOK;
    lat = DEEP_CARRY_YD;
  }
  if (best >= 0) {
    let ty = lmY + (TH.y[best] - lmY) * 0.75;
    if (second >= 0 && bestX - secondX < 5) ty = lmY + (0.6 * TH.y[best] + 0.4 * TH.y[second] - lmY) * 0.85; // split two verticals, shade the deeper
    const want = bestX + over;
    TG.tx = want > lmX ? want : lmX;
    TG.ty = clamp(ty, y0 - lat, y1 + lat);
    TG.prim = TH.idx[best];
    if (want > lmX) {
      TG.tvx = TH.vx[best] > 0 ? TH.vx[best] : 0;
      TG.tvy = TH.vy[best] * 0.6;
    }
    // the cushion is breaking: he is closing faster than a backpedal can hold
    const bp = p.d.maxSpeed * num(p.d.backpedalSpeedFrac, 0.58);
    const gap = p.x - TH.x[best];
    if (TH.vx[best] > bp - 0.3 && gap < 5 + 2 * (1 - zs)) TG.run = true;
    return;
  }
  TG.tx = lmX;
  TG.ty = lmY;
  if (near >= 0 && nearD < 10) {
    // nobody in the zone: overlap toward the nearest vertical, and never let him get behind
    TG.ty = clamp(lmY + clamp(TH.y[near] - lmY, -6, 6) * 0.6, y0, y1);
    const want = TH.x[near] + TH.vx[near] * DEEP_LOOK + over - 1.5;
    if (want > lmX) TG.tx = want;
  }
}

// Underneath zone: sink under the intermediate route behind, wall / carry a crosser, hang over a shallow one.
function underTarget(world, p, z, lmX, lmY, qx, qy, zs, aggr) {
  const losX = world.losX;
  const ballY = world.ballY;
  const mLat = z.robber ? 6 : UNDER_MARGIN;
  // zone coverage skill is anticipation: how early he picks up a route that is on its way INTO his zone
  const soon = ANTICIPATE_BASE + ANTICIPATE_SKILL * zs;
  let deepK = -1;
  let deepX = -Infinity;
  let shK = -1;
  let shD = Infinity;
  let near = -1;
  let nearD = Infinity;
  let carry = -1;
  for (let k = 0; k < TH.n; k++) {
    const bx = TH.x[k];
    const by = TH.y[k];
    const vx = TH.vx[k];
    const vy = TH.vy[k];
    const ddx = bx - losX;
    const ddy = by - ballY;
    const inNow = inBox(z, ddx, ddy, mLat);
    const inSoon = inBox(z, ddx + vx * soon, ddy + vy * soon, mLat);
    if (!inNow && !inSoon) {
      const ex = bx - lmX;
      const ey = by - lmY;
      const d2 = ex * ex + ey * ey;
      if (d2 < nearD) {
        nearD = d2;
        near = k;
      }
      continue;
    }
    if (ddx > z.x1 + 3 && vx > 2) continue; // running out of the top of the zone: the deep defender's
    if (z.robber && !(ddx >= 5 && Math.abs(vy) > 2)) {
      // the robber only jumps in-breakers / crossers at intermediate depth
      continue;
    }
    if (bx > p.x + 0.5 || ddx >= z.lmDx - 1) {
      if (bx > deepX) {
        deepX = bx;
        deepK = k;
      }
    } else {
      const ex = bx - p.x;
      const ey = by - p.y;
      const d2 = ex * ex + ey * ey;
      if (d2 < shD) {
        shD = d2;
        shK = k;
      }
    }
  }
  TG.tx = lmX;
  TG.ty = lmY;
  TG.tvx = 0;
  TG.tvy = 0;
  TG.prim = -1;
  TG.run = false;
  // a flat / curl-flat defender leaves the route behind him for a route that shows in the flat outside him: the
  // flat is his first responsibility once somebody is in it (this is what opens the curl window)
  if (z.flat && deepK >= 0 && shK >= 0) {
    const out = lmY >= ballY ? 1 : -1;
    // ... or one he recognises as on its way there: moving outward and inside his landmark by no more than 3 yd plus
    // the ground it covers, at the speed he observes, in his recognition time (flatTriggerSec: zone skill). A
    // crosser at 9 yd/s covers the fixed 3 yd in a third of a second, which left the flat defender sunk 6-7 yd deep
    // and inside the route when the ball arrived.
    const vOut = TH.vy[shK] * out;
    const off = (TH.y[shK] - lmY) * out;
    if (off > 1.5 || (vOut > 2.5 && off > -3 - flatTriggerSec(zs) * vOut)) deepK = -1;
  }
  if (deepK >= 0) {
    // sink into the throwing lane underneath him
    const bx = TH.x[deepK];
    const by = TH.y[deepK];
    let ux = qx - bx;
    let uy = qy - by;
    const ul = Math.sqrt(ux * ux + uy * uy);
    if (ul > 1e-6 && !z.hardFlat) {
      ux /= ul;
      uy /= ul;
    } else {
      // a squat corner keeps his width: straight underneath, never inside the receiver he funnels
      ux = -1;
      uy = 0;
    }
    const under = (z.robber ? 1.5 : 2) + 2 * (1 - zs);
    TG.tx = bx + ux * under + TH.vx[deepK] * 0.2;
    // sinking means going back: he never comes up out of his drop for a route that is still on its way to him
    if (TG.tx < lmX - 1) TG.tx = lmX - 1;
    TG.ty = by + uy * under + TH.vy[deepK] * 0.3;
    TG.tvx = TH.vx[deepK] * 0.6;
    TG.tvy = TH.vy[deepK];
    TG.prim = TH.idx[deepK];
    if (shK >= 0) {
      // high-low: cheat down toward the shallow route with aggression. A zone defender who reads the quarterback
      // (zcv) comes off the route behind him when the eyes go to the shallow one - and can be looked off that way.
      let cheat = 0.25 * aggr;
      const lx = BALL.lookX - qx;
      const ly = BALL.lookY - qy;
      const ll = Math.sqrt(lx * lx + ly * ly);
      if (aggr > 0 && ll > 1 && world.tick - world.snapTick > EYE_READ_FROM / DT) {
        const ps = Math.abs((TH.x[shK] - qx) * ly - (TH.y[shK] - qy) * lx) / ll; // off the line of sight (yd)
        const pd = Math.abs((bx - qx) * ly - (by - qy) * lx) / ll;
        if (ps < EYES_ON_YD && ps < pd) cheat = Math.min(0.9, cheat + zs * (0.3 + 0.6 * aggr));
      }
      TG.tx -= (TG.tx - (TH.x[shK] + 3)) * cheat;
      TG.ty += (TH.y[shK] - TG.ty) * cheat;
    }
    TG.run = Math.abs(TH.vy[deepK]) > 3 || TH.vx[deepK] > 3;
  } else if (shK >= 0) {
    // a route in front of him: flat players widen with it, hook players wall / squeeze it and stay over it
    const bx = TH.x[shK];
    const by = TH.y[shK];
    const k = z.flat ? 0.9 : 0.45 + 0.4 * aggr;
    const cush = z.flat ? 2 : 3;
    // (zone skill: he plays where the route is going - an average defender leads it by about 0.3 s)
    TG.ty = lmY + (by + TH.vy[shK] * (0.05 + 0.5 * zs) - lmY) * k;
    TG.tx = lmX + (bx + cush - lmX) * (z.flat ? 0.8 : 0.15 + 0.5 * aggr + 0.3 * zs); // ... and squeezes down on it
    TG.tvy = TH.vy[shK] * k;
    TG.prim = TH.idx[shK];
    TG.run = Math.abs(TH.vy[shK]) > 4;
  } else if (near >= 0 && nearD < 144) {
    // empty zone: cushion toward the nearest threat (overlap the neighbouring zone)
    TG.tx = lmX + clamp(TH.x[near] - lmX, -3, 3) * 0.6;
    TG.ty = lmY + clamp(TH.y[near] - lmY, -3, 3) * 0.8;
  }
  // he sinks under a route behind him, but an underneath defender does not turn into a deep one
  TG.tx = clamp(TG.tx, losX + Math.max(0.5, z.x0 - 2), losX + Math.min(z.x1 + 2, z.lmDx + MAX_SINK));
  TG.ty = clamp(TG.ty, ballY + z.y0 - 2.5, ballY + z.y1 + 2.5);
}

// Lean toward where the quarterback is looking (public shoulders / eyes, reaction-delayed). Returns the new y.
function eyeShift(p, cov, z, tx, ty, zs, aggr, tick, scale) {
  if (BALL.released || !(aggr > 0)) return ty;
  const qx = BALL.x;
  const qy = BALL.y;
  const ex = BALL.lookX - qx;
  const ey = BALL.lookY - qy;
  const el = Math.sqrt(ex * ex + ey * ey);
  if (el < 1) return ty;
  let gy = BALL.lookY;
  if (ex > 0.2 * el) gy = qy + (ey * (tx - qx)) / ex; // where his line of sight crosses this defender's depth
  // nothing to read while the quarterback is still getting the snap and setting up: the lean ramps in
  const ramp = clamp((NOW.tSnap - EYE_READ_FROM) / EYE_READ_RAMP, 0, 1);
  if (ramp <= 0) return ty;
  let maxE = aggr * (1.5 + 5 * zs) * scale * ramp;
  if (cov.wuTick >= 0) maxE *= 1.8; // he has seen the throwing motion start (wuTick is set from his delayed view)
  const off = gy - ty;
  if (off > 14 || off < -14) maxE *= 0.4; // he is looking somewhere else entirely: only a lean
  return ty + clamp(off, -maxE, maxE);
}

// A receiver this defender was relating to has left his zone: pass him to the defender whose zone he is entering.
function zoneHandOff(world, p, cov, i, recvIdx) {
  const tick = world.tick;
  observe(world, i, recvIdx, OBS);
  const bx = OBS.x + OBS.vx * (OBS.age + 0.4) - world.losX;
  const by = OBS.y + OBS.vy * (OBS.age + 0.4) - world.ballY;
  let to = -1;
  let toD = Infinity;
  for (let j = OFFENSE_COUNT; j < world.players.length; j++) {
    if (j === i) continue;
    const q = world.players[j];
    if (q.state === 'down') continue;
    const qa = effective(q.assignment);
    if (!qa || isRusher(qa)) continue;
    if (qa.type !== 'zone' && !(qa.type === 'match' && q.brain.match && (q.brain.match.mode === 'zone' || q.brain.match.mode === 'sink'))) continue;
    const qz = zinfoOf(world, qa);
    if (!inBox(qz, bx, by, 1.5)) continue;
    const ex = qz.lmDx - bx;
    const ey = qz.lmDy - by;
    const d2 = ex * ex + ey * ey;
    if (d2 < toD) {
      toD = d2;
      to = j;
    }
  }
  markPassed(p, recvIdx);
  if (to < 0) return;
  if (isBlindTo(world.players[to], recvIdx, tick)) return; // he has already missed this call once
  const q = world.players[to];
  const r = world.players[recvIdx];
  const prob = clamp(0.5 * (num(p.d.commErrorProb, 0.09) + num(q.d.commErrorProb, 0.09)), 0, 0.95);
  const roll = rngNext(world.rng);
  const blown = roll < prob;
  emit(world, 'handoff_pass_off', {
    actor: p, target: q,
    text: `${p.id} passes ${r.id} out of his zone to ${q.id} (${zoneLabel(zinfoOf(world, effective(q.assignment)).id).toLowerCase()}).`,
    data: { receiver: r.id, kind: 'zone', prob: r4(prob), roll: r4(roll), blown },
  });
  if (blown) {
    setBlind(q, recvIdx, tick + Math.round(ZONE_BLOWN_SEC / DT));
    emit(world, 'blown_assignment', {
      actor: q, target: r,
      text: `${q.id} does not pick up ${r.id} coming into his zone from ${p.id}: blown zone exchange.`,
      data: { receiver: r.id, from: p.id, kind: 'zone', prob: r4(prob), roll: r4(roll), blindSec: ZONE_BLOWN_SEC },
    });
  }
}

function playZone(world, p, cov, i, z, kind) {
  const tick = world.tick;
  const lmX = world.losX + z.lmDx;
  const lmY = world.ballY + z.lmDy;
  const qx = BALL.x;
  const qy = BALL.y;
  p.state = 'zone';
  p.brain.lookAt = 'ball';
  setResp(cov, kind, -1, z.id, tick);
  // underneath players diagnose pass before they drop (late recognition = a late drop)
  if (NOW.tSnap < zoneReadSec(p, z)) {
    stopIntent(p, qx, qy);
    return;
  }
  const zs = num(p.d.zoneSkill, 0.5);
  const aggr = num(world.P.zoneBreakAggression, 0.5);
  // a scrambling quarterback: underneath defenders come up under control, inside-out; deep defenders stay deep
  if (NOW.scramble && !z.deep) {
    const tx = Math.max(world.losX + 1, qx + 4);
    const ty = qy + clamp(lmY - qy, -3, 3) * 0.5;
    arriveIntent(p, tx, clamp(ty, 0.5, FIELD.WIDTH - 0.5), p.d.maxSpeed * 0.7, 'run', qx, qy);
    return;
  }
  gatherThreats(world, p, i, qx, qy);
  if (z.deep) deepTarget(world, p, z, lmX, lmY, zs, cov.prim >= 0 && tick - cov.primSince >= PASS_MIN_TICKS ? cov.prim : -1);
  else underTarget(world, p, z, lmX, lmY, qx, qy, zs, aggr);
  // zone exchange bookkeeping
  const prim = TG.prim;
  if (cov.prim >= 0 && cov.prim !== prim && tick - cov.primSince >= PASS_MIN_TICKS && !hasPassed(p, cov.prim)) {
    // an exchange needs the receiver to have LEFT: seen outside the zone going away, or - when he has run out of
    // sight behind the defender - last seen heading away from the landmark. A man merely lost from view while he
    // is still coming is not passed to anybody.
    let left = false;
    let seen = false;
    for (let k = 0; k < TH.n; k++) {
      if (TH.idx[k] !== cov.prim) continue;
      seen = true;
      const ex = TH.x[k] - lmX;
      const ey = TH.y[k] - lmY;
      left = !inBox(z, TH.x[k] - world.losX, TH.y[k] - world.ballY, z.deep ? 2 : UNDER_MARGIN) && ex * TH.vx[k] + ey * TH.vy[k] > 0;
    }
    if (!seen) left = (cov.plx - lmX) * cov.pvx + (cov.ply - lmY) * cov.pvy > 0 && cov.pvx * cov.pvx + cov.pvy * cov.pvy > 4;
    if (left) {
      const tx = TG.tx;
      const ty = TG.ty;
      const tvx = TG.tvx;
      const tvy = TG.tvy;
      const run = TG.run;
      zoneHandOff(world, p, cov, i, cov.prim); // uses OBS only
      TG.tx = tx;
      TG.ty = ty;
      TG.tvx = tvx;
      TG.tvy = tvy;
      TG.run = run;
    }
  }
  if (prim !== cov.prim) {
    cov.prim = prim;
    cov.primSince = tick;
  }
  if (prim >= 0) {
    for (let k = 0; k < TH.n; k++) {
      if (TH.idx[k] !== prim) continue;
      cov.plx = TH.x[k];
      cov.ply = TH.y[k];
      cov.pvx = TH.vx[k];
      cov.pvy = TH.vy[k];
    }
  }
  let ty = eyeShift(p, cov, z, TG.tx, TG.ty, zs, aggr, tick, z.deep ? 0.5 : z.robber ? 1.4 : 1);
  // he can see the route he is relating to: the quarterback's eyes never pull an underneath defender AGAINST the way
  // it is running - he walls / widens to where it is going (the robber is the exception: he jumps it)
  if (prim >= 0 && !z.deep && !z.robber && (TG.tvy > 2 || TG.tvy < -2) && (ty - TG.ty) * TG.tvy < 0) ty = TG.ty;
  const mode = zoneMode(p, TG.tx, ty, TG.run);
  if (TG.run) burst(p, cov);
  moveTo(p, TG.tx, ty, TG.tvx, TG.tvy, mode, qx, qy);
}

// ---------------------------------------------------------------------------------------------------------------------
// Man technique
// ---------------------------------------------------------------------------------------------------------------------

function resetMan(cov, tIdx) {
  cov.tgt = tIdx;
  cov.mp = '';
  cov.flipUntil = -1;
  cov.jamUntil = -1;
  cov.refOk = false;
  cov.recogUntil = -1;
  cov.recogPending = false;
  cov.biteUntil = -1;
  cov.turnUntil = -1;
  cov.settleUntil = -1;
  cov.sTick = 0;
  cov.cutN = 0;
  cov.cutTick = -1;
  cov.peak = 0;
  cov.pk0 = 0;
}

function manRecogTicks(p) {
  const v = p.variance && p.variance.recognition > 0 ? p.variance.recognition : 1;
  const k = Math.round((MAN_RECOG_FRAC * num(p.d.routeRecogTime, 0.42) * v) / DT);
  return k < 1 ? 1 : k;
}

function hipFlipTicks(p) {
  const sec = 0.5 * num(p.d.plantTime, 0.22) + 0.22 * (1 - num(p.d.manSkill, 0.5));
  const k = Math.round(sec / DT);
  return k < 1 ? 1 : k;
}

// The receiver's break has just been recognised: log it and roll the bite.
function onRecognised(world, p, cov, tIdx, ovx, ovy, bx, by) {
  const tick = world.tick;
  const r = world.players[tIdx];
  const delay = (tick - cov.cutTick) * DT;
  emit(world, 'recognition', {
    actor: p, target: r,
    text: `${p.id} recognises the break by ${r.id} ${(delay + num(p.d.reactionTime, 0.33)).toFixed(2)} s after it happened.`,
    data: { receiver: r.id, kind: 'man', delay: r2(delay), reaction: r2(num(p.d.reactionTime, 0.33)), cut: cov.cutN },
  });
  if (cov.cutN > 2) return; // only the first two breaks of a stem can be bitten on
  let prob = num(p.d.falseStepProb, 0.2) * (0.5 + 0.5 * clamp(num(p.d.routeRecogTime, 0.42) / 0.42, 0, 1.6));
  prob = clamp(prob, 0, 0.9);
  const roll = rngNext(world.rng);
  if (roll >= prob) return;
  const sec = 0.22 + 0.4 * (1 - num(p.d.manSkill, 0.5));
  cov.biteUntil = tick + Math.round(sec / DT);
  cov.bx = bx;
  cov.by = by;
  // he jumps it: he plays the break as if the receiver were coming out of it at the speed of his stem
  const osp = Math.sqrt(ovx * ovx + ovy * ovy);
  const jump = Math.max(osp, BITE_SPEED_FRAC * cov.pk0);
  cov.bvx = osp > 0.3 ? (ovx / osp) * jump : ovx;
  cov.bvy = osp > 0.3 ? (ovy / osp) * jump : ovy;
  emit(world, 'false_step', {
    actor: p, target: r,
    text: `${p.id} bites on the break by ${r.id} and overcommits to it for ${sec.toFixed(2)} s.`,
    data: { receiver: r.id, kind: 'bite', prob: r4(prob), roll: r4(roll), sec: r2(sec) },
  });
}

/**
 * Man coverage on receiver tIdx. technique 'press' | 'off' | 'trail'; leverage 'inside' | 'outside' | 'head'.
 * `overTop` extra yards of depth (a carry / match conversion plays a little further over the top).
 */
function playMan(world, p, cov, i, tIdx, technique, leverage, cushion, overTop) {
  const tick = world.tick;
  if (cov.tgt !== tIdx) resetMan(cov, tIdx);
  p.brain.lookAt = tIdx;
  observe(world, i, tIdx, OBS);
  let ovx = OBS.vx;
  let ovy = OBS.vy;
  const sp = Math.sqrt(ovx * ovx + ovy * ovy);
  let bx = OBS.x + ovx * OBS.age;
  let by = OBS.y + ovy * OBS.age;
  let biting = false;

  // ---- what he believes the receiver is doing: reaction delay (perception) + route recognition + bites
  if (tick < cov.biteUntil) {
    cov.bx += cov.bvx * DT;
    cov.by += cov.bvy * DT;
    bx = cov.bx + cov.bvx * BITE_LEAD;
    by = cov.by + cov.bvy * BITE_LEAD;
    ovx = cov.bvx;
    ovy = cov.bvy;
    biting = true;
    cov.refOk = false;
  } else if (tick < cov.recogUntil) {
    // break seen but not yet recognised: he keeps playing the old stem
    cov.fx += cov.fvx * DT;
    cov.fy += cov.fvy * DT;
    bx = cov.fx;
    by = cov.fy;
    ovx = cov.fvx;
    ovy = cov.fvy;
  } else {
    if (cov.recogPending) {
      cov.recogPending = false;
      cov.refOk = false;
      cov.settleUntil = tick + SETTLE_TICKS;
      onRecognised(world, p, cov, tIdx, ovx, ovy, bx, by);
      // already turned and running with him: the break costs him a speed turn (hips: agi / mcv) before he can drive
      if (cov.mp === 'run' && tick >= cov.biteUntil) cov.turnUntil = tick + hipFlipTicks(p);
      if (tick < cov.biteUntil) {
        bx = cov.bx + cov.bvx * BITE_LEAD;
        by = cov.by + cov.bvy * BITE_LEAD;
        biting = true;
      }
    }
    if (!cov.refOk || tick < cov.settleUntil) {
      // (for a moment after a recognised break the new direction is still coming round: the reference follows it)
      cov.rvx = ovx;
      cov.rvy = ovy;
      cov.sx = bx;
      cov.sy = by;
      cov.sTick = tick;
      cov.refOk = true;
    } else {
      const rs = Math.sqrt(cov.rvx * cov.rvx + cov.rvy * cov.rvy);
      let cut = false;
      if (sp > cov.peak) cov.peak = sp;
      if (rs > 1.5 && sp > 1.5 && (cov.rvx * ovx + cov.rvy * ovy) < COS_CUT * rs * sp) cut = true; // change of direction
      if (cov.peak > 5 && sp < 1.5) cut = true; // he was running and has sat down: hitch / curl / stop
      if (cut && cov.cutN < 6) {
        cov.pk0 = cov.peak;
        cov.peak = 0;
        cov.cutN++;
        cov.cutTick = tick;
        cov.recogUntil = tick + manRecogTicks(p);
        cov.recogPending = true;
        // until he recognises it he goes on playing the stem, from where the receiver left it
        cov.fvx = cov.rvx;
        cov.fvy = cov.rvy;
        const since = (tick - cov.sTick) * DT;
        cov.fx = cov.sx + cov.rvx * since;
        cov.fy = cov.sy + cov.rvy * since;
        bx = cov.fx;
        by = cov.fy;
        ovx = cov.fvx;
        ovy = cov.fvy;
      } else if (rs <= 1.5 || sp <= 1.5 || (cov.rvx * ovx + cov.rvy * ovy) >= COS_STEM * rs * sp) {
        // still on the stem: follow it. While he is bending away (between STEM and CUT angle) the reference HOLDS,
        // so that a rounded cut is measured against the stem and not against its own beginning.
        cov.rvx += (ovx - cov.rvx) * REF_ALPHA;
        cov.rvy += (ovy - cov.rvy) * REF_ALPHA;
        cov.sx = bx;
        cov.sy = by;
        cov.sTick = tick;
      }
    }
  }
  cov.lbx = bx;
  cov.lby = by;

  // ---- leverage
  const inS = by > world.ballY ? -1 : 1; // toward the ball
  let lev = leverage === 'inside' ? inS : leverage === 'outside' ? -inS : 0;
  if (cov.levFlip) lev = lev === 0 ? -inS : -lev;
  const levY = lev * LEVERAGE_YD;
  // once he is running with the receiver he is on a hip, never in the receiver's path (head-up = the inside hip)
  const hipY = (lev === 0 ? inS : lev) * LEVERAGE_YD;
  const vm = p.d.maxSpeed;
  const gap = p.x - bx; // > 0: he is over the top of the receiver
  const bsp = Math.sqrt(ovx * ovx + ovy * ovy);

  if (cov.mp === '') cov.mp = technique === 'press' ? 'press' : technique === 'trail' ? 'trail_wait' : gap > 2.5 ? 'pedal' : 'run';

  if (cov.mp === 'press') {
    if (cov.jamUntil < 0) cov.jamUntil = world.snapTick + Math.round((JAM_BASE + JAM_SKILL * num(p.d.pressSkill, 0.5)) / DT);
    if (tick >= cov.jamUntil || gap < -0.2 || (Math.abs(by - p.y) > 2.5 && bsp > 3)) {
      cov.mp = 'flip';
      cov.flipUntil = tick + hipFlipTicks(p);
    } else {
      // jam window: stay square in front of him at the line and mirror his release (the bodies do the rest)
      p.state = 'man';
      const tx = clamp(bx + 0.9, world.losX + 0.6, Math.max(world.losX + 0.6, p.x + 0.5));
      arriveIntent(p, tx, by + levY * 0.4, vm, 'shuffle', OBS.x, OBS.y);
      return;
    }
  }
  if (cov.mp === 'trail_wait') {
    // trail technique: let him come, then fall in on his hip - unless he is not coming: a man running ACROSS the
    // field underneath (a back to the flat, a shallow crosser) or already wide of him has to be chased now
    const across = (bsp > 3 && Math.abs(ovy) > Math.abs(ovx) * 1.2) || Math.abs(by - p.y) > TRAIL_WAIT_WIDTH;
    if (gap > -0.5 && !biting && !across) {
      p.state = 'trail';
      const closing = ovx - (p.vx > 0 ? p.vx : 0);
      if (ovx > 2 && gap < 1.5 + (closing > 0 ? closing : 0) * 0.5) {
        // he is on top of him: turn and run WITH him at a shade under his speed so that he goes by onto the hip
        setIntent(p, p.x + 6, by + hipY, Math.min(vm, ovx * 0.92), 'run', OBS.x, OBS.y);
      } else arriveIntent(p, p.x, by + hipY, vm, 'shuffle', OBS.x, OBS.y);
      return;
    }
    cov.mp = 'run';
  }
  if (cov.mp === 'pedal') {
    const closing = ovx - (p.vx > 0 ? p.vx : 0);
    const flipSec = hipFlipTicks(p) * DT;
    const flipGap = FLIP_GAP_BASE + (closing > 0 ? closing : 0) * (flipSec + FLIP_GAP_SEC);
    const lateral = bsp > 3 && Math.abs(ovy) > Math.abs(ovx) * 1.2;
    if (biting || (ovx > 2 && gap < flipGap)) {
      cov.mp = biting ? 'run' : 'flip';
      cov.flipUntil = tick + hipFlipTicks(p);
    } else if (lateral || (cov.cutN > 0 && ovx < 2 && tick >= cov.recogUntil)) {
      // he broke off in front: plant and drive (half a hip turn: the defender is still facing him)
      cov.mp = 'flip';
      cov.flipUntil = tick + (hipFlipTicks(p) >> 1);
    } else {
      // controlled backpedal: the receiver is allowed to eat the cushion as he comes (about half a yard per yard of
      // stem, never below PEDAL_MIN_GAP) - the corner does not run away from a receiver who throttles down in front
      p.state = 'man';
      const stem = bx - world.losX;
      const want = clamp(cushion - PEDAL_GIVE * (stem > 0 ? stem : 0), Math.min(cushion, PEDAL_MIN_GAP), cushion);
      const tx = bx + ovx * 0.3 + want;
      if (tx <= p.x + 0.15) {
        // he already has the depth: sit on it, slide to keep the leverage
        if (Math.abs(by + levY - p.y) < 0.25) stopIntent(p, OBS.x, OBS.y);
        else arriveIntent(p, p.x, by + levY, vm, 'shuffle', OBS.x, OBS.y);
      } else arriveIntent(p, tx, by + levY, vm, 'backpedal', OBS.x, OBS.y);
      return;
    }
  }
  if (cov.mp === 'flip') {
    if (tick < cov.flipUntil) {
      // hips opening: still on the backpedal's speed, no drive yet
      p.state = 'man';
      setIntent(p, bx + 2 + ovx * 0.3, by + hipY, vm, 'backpedal', OBS.x, OBS.y);
      return;
    }
    cov.mp = 'run';
  }

  // ---- run phase: mirror with leverage, over the top (off) or on the hip (trail); recover when beaten
  if (tick < cov.turnUntil && !biting) {
    p.state = technique === 'trail' ? 'trail' : 'man';
    stopIntent(p, OBS.x, OBS.y);
    return;
  }
  const over = technique === 'trail' ? -TRAIL_UNDER : MAN_TRAIL_DEPTH + overTop;
  const beaten = technique !== 'trail' && bx - p.x > 0.75 && ovx > 3;
  const dx = bx - p.x;
  const dy = by - p.y;
  const dist = Math.sqrt(dx * dx + dy * dy);
  let tx;
  let ty;
  if (beaten) {
    p.state = 'trail';
    burst(p, cov);
    tx = bx;
    ty = by + hipY * 0.6;
  } else {
    p.state = technique === 'trail' ? 'trail' : 'man';
    // from distance he takes an angle to where the receiver is going, not to where he is
    const lead = dist > 3 ? Math.min(MAN_LEAD_MAX, dist / vm) : MAN_LEAD;
    tx = bx + ovx * lead + over;
    ty = by + ovy * lead + hipY;
    if (dist > 3 || biting) burst(p, cov);
  }
  // break seen but not yet recognised: his feet stay on the stem he was running, no leverage adjustment
  if (tick < cov.recogUntil && !biting && Math.abs(ty - p.y) < 1.5) ty = p.y;
  moveTo(p, tx, ty, ovx, ovy, 'run', OBS.x, OBS.y);
}

// Seeded leverage mistake at the snap (awareness): he plays the wrong side of his man all play.
function leverageDraw(world, p, cov, tIdx) {
  cov.levDrawn = true;
  const awr = num(p.attrs ? p.attrs.awr : 50, 50);
  const prob = clamp(0.5 * num(p.d.commErrorProb, 0.09) + 0.0012 * (60 - awr), 0, 0.5);
  const roll = rngNext(world.rng);
  if (roll >= prob) return;
  cov.levFlip = true;
  const r = world.players[tIdx];
  emit(world, 'false_step', {
    actor: p, target: r,
    text: `${p.id} plays the wrong leverage on ${r.id}.`,
    data: { receiver: r.id, kind: 'leverage', prob: r4(prob), roll: r4(roll) },
  });
}

function playDouble(world, p, cov, i, tIdx, role) {
  p.brain.lookAt = tIdx;
  p.state = 'man';
  observe(world, i, tIdx, OBS);
  const bx = OBS.x + OBS.vx * OBS.age;
  const by = OBS.y + OBS.vy * OBS.age;
  const inS = by > world.ballY ? -1 : 1;
  let tx = bx + 1.5;
  let ty = by;
  let mode = 'run';
  if (role === 'under') {
    // underneath: in the lane between the quarterback and the receiver
    let ux = BALL.x - bx;
    let uy = BALL.y - by;
    const ul = Math.sqrt(ux * ux + uy * uy) || 1;
    ux /= ul;
    uy /= ul;
    tx = bx + ux * 2.5;
    ty = by + uy * 2.5;
  } else if (role === 'inside' || role === 'outside') {
    // a side bracket waits for the receiver at his own depth (up to 6 yd off) instead of running down to meet him
    ty = by + (role === 'inside' ? inS : -inS) * 2;
    if (p.x > tx && OBS.vx > -1) {
      tx = Math.min(p.x, bx + 6);
      const hold = p.x <= bx + 6;
      moveTo(p, tx, ty, hold ? 0 : OBS.vx, OBS.vy, hold && Math.abs(ty - p.y) < 3 ? 'shuffle' : 'run', OBS.x, OBS.y);
      return;
    }
  } else {
    tx = bx + OBS.vx * 0.3 + 4.5;
    ty = by + inS;
    const bp = p.d.maxSpeed * num(p.d.backpedalSpeedFrac, 0.58);
    mode = OBS.vx > bp - 0.3 && p.x - bx < 6 ? 'run' : tx > p.x + 0.3 ? 'backpedal' : 'run';
  }
  moveTo(p, tx, ty, OBS.vx, OBS.vy, mode, OBS.x, OBS.y);
}

function playSpy(world, p, cov, depth) {
  const tick = world.tick;
  p.brain.lookAt = 'ball';
  p.state = 'spy';
  const qx = BALL.x;
  const qy = BALL.y;
  if (NOW.scramble) {
    if (cov.scrTick < 0) cov.scrTick = tick;
  } else cov.scrTick = -1;
  const react = Math.round((0.3 * num(p.d.recognitionTime, 0.55)) / DT);
  if (cov.scrTick >= 0 && tick - cov.scrTick >= react) {
    // the quarterback is running: go and get him
    burst(p, cov);
    setIntent(p, qx + BALL.vx * 0.3, qy + BALL.vy * 0.3, p.d.maxSpeed, 'run', qx, qy);
    return;
  }
  arriveIntent(p, world.losX + depth, clamp(qy + BALL.vy * 0.25, 1, FIELD.WIDTH - 1), p.d.maxSpeed * 0.8, 'shuffle', qx, qy);
}

// ---------------------------------------------------------------------------------------------------------------------
// Ball in the air
// ---------------------------------------------------------------------------------------------------------------------

// Returns true when the defender is playing the ball this tick (his assignment is then skipped).
/** A rallying zone defender aims this far on the goal side of the landing point: min(max, frac x his distance) yd. */
export const RALLY_CUSHION_MAX = 4;
export const RALLY_CUSHION_FRAC = 0.2;
/** He rallies only to a ball coming down at least this far (yd) in front of him. */
export const RALLY_MIN_UNDER = 2;

/**
 * A defender who gets to the catch point this much (s) or more after the ball plays the man, not the spot: he aims at
 * landing point + (receiver's observed velocity) x min(his own lateness, RALLY_MAN_MAX_SEC). `RALLY_TO_MAN` false
 * restores the drive at the static catch point for everybody.
 */
export const RALLY_TO_MAN = true;
export const RALLY_MAN_LATE_SEC = 0.3;
export const RALLY_MAN_MAX_SEC = 1.0;
/** The receiver he plays is the one he sees arriving within this far (yd) of the landing point with the ball ... */
export const RALLY_MAN_NEAR_YD = 4;
/** ... and only when that receiver is running faster than this (yd/s); a settled receiver is tackled on the spot. */
export const RALLY_MAN_MIN_SPEED = 3;

function breakOnBall(world, p, cov, i) {
  const tick = world.tick;
  if (!BALL.released || !releasePerceived(world, i)) return false;
  const bs = num(p.d.ballSkill, 0.5);
  predictLanding(BALL, world.P, 1.4, LAND);
  const rem = LAND.t - BALL.age > 0 ? LAND.t - BALL.age : 0;
  const lx = LAND.x - p.x;
  const ly = LAND.y - p.y;
  const dist = Math.sqrt(lx * lx + ly * ly);
  if (!cov.sawThrow) {
    // has he seen it leave the hand? eyes on the QB, or the ball inside his field of view; otherwise only late,
    // from the receiver's eyes and hands as the ball arrives
    const fov = p.brain.fovHalfAngle > 0 ? p.brain.fovHalfAngle : DEFAULT_FOV_HALF_ANGLE;
    let saw = p.brain.lookAt === 'ball' || inVisionCone(p, gazeAngle(world, i), fov, BALL.x, BALL.y);
    if (!saw) {
      // He has not seen the ball: the only cue is the receiver in front of him turning for it (head round, hands
      // coming up - perception's reaction-delayed body language). He plays that receiver's hands for a moment
      // (longer with poor ball skills), and only then has his head round and the ball in sight.
      if (cov.cueTick < 0) {
        let cue = -1;
        let cd2 = HANDS_CUE_RANGE * HANDS_CUE_RANGE;
        for (let r = 0; r < OFFENSE_COUNT; r++) {
          if (!(observeFlags(world, i, r) & FLAG_TRACKING)) continue;
          observe(world, i, r, CUE);
          const qx = CUE.x - p.x;
          const qy = CUE.y - p.y;
          if (qx * qx + qy * qy < cd2) {
            cd2 = qx * qx + qy * qy;
            cue = r;
          }
        }
        if (cue < 0) return false;
        cov.cueTick = tick;
        cov.cueIdx = cue;
      }
      if (tick - cov.cueTick < Math.round((HANDS_CUE_SEC * (1 - 0.6 * bs)) / DT)) {
        observe(world, i, cov.cueIdx, CUE);
        p.brain.lookAt = 'ball';
        setIntent(p, CUE.x + CUE.vx * CUE.age, CUE.y + CUE.vy * CUE.age, p.d.maxSpeed, 'run', CUE.x, CUE.y);
        return true;
      }
      saw = true;
    }
    if (!saw) return false;
    cov.sawThrow = true;
    cov.seenTick = tick;
  }
  // judging the flight takes a moment; ball skills shorten it
  if (tick - cov.seenTick < Math.round(((1 - bs) * 0.18) / DT)) return false;

  const bsp = Math.sqrt(BALL.vx * BALL.vx + BALL.vy * BALL.vy);
  const ux = bsp > 1e-6 ? BALL.vx / bsp : 1;
  const uy = bsp > 1e-6 ? BALL.vy / bsp : 0;
  // under the flight path: step into the lane for the tip if the ball comes by low enough
  const ax = p.x - BALL.x;
  const ay = p.y - BALL.y;
  const along = ax * ux + ay * uy;
  const pathLen = (LAND.x - BALL.x) * ux + (LAND.y - BALL.y) * uy;
  let lane = false;
  let laneX = 0;
  let laneY = 0;
  if (bsp > 3 && along > 1 && along < pathLen - 2) {
    const lat = Math.abs(ax * uy - ay * ux);
    const tAt = along / bsp;
    const zAt = BALL.z + BALL.vz * tAt - 0.5 * num(world.P.gravity, 10.725) * tAt * tAt;
    const reach = num(p.d.jumpReach, 3) * num(world.P.tipReachScale, 1);
    if (lat < 3 && zAt < reach + 0.3 && lat / (p.d.maxSpeed * 0.6) < tAt - BALL.age + 0.1) {
      lane = true;
      laneX = BALL.x + ux * along;
      laneY = BALL.y + uy * along;
    }
  }
  if (dist > BREAK_RANGE && !lane && !cov.broke) {
    // Too far to make a play on the ball itself. A man defender stays on his man. A zone defender whose zone the
    // ball is not coming to stops gaining depth and rallies: he drives at a spot a few yards on the goal side of
    // where the ball comes down (inside-out, over the top of the catch), so the catch is tackled, not escorted.
    const a = p.assignment;
    const manOn = p.state === 'man' || p.state === 'trail' || (a && (a.type === 'man' || a.type === 'double'));
    if (manOn) return false;
    // only a ball thrown IN FRONT of him (he is deeper than where it comes down): a ball over his head is not his
    if (LAND.x > p.x - RALLY_MIN_UNDER) return false;
    if (!cov.rally) {
      cov.rally = true;
      cov.said = true; // one event per defender per throw: a rally that turns into a play on the ball is not re-announced
      const th0 = world.ball.throw;
      const reaction0 = th0 && typeof th0.tick === 'number' ? (tick - th0.tick) * DT : BALL.age;
      emit(world, 'break_on_ball', {
        actor: p,
        text: `${p.id} rallies to the throw from ${dist.toFixed(1)} yd, ${reaction0.toFixed(2)} s after the release.`,
        data: { dist: r2(dist), reaction: r2(reaction0), eta: r2(timeToReach(p, p.speed, dist)), ballTime: r2(rem), angle: 'rally' },
      });
    }
    p.state = 'break_on_ball';
    p.brain.lookAt = 'ball';
    setResp(cov, 'ball', -1, '', tick);
    const over = Math.min(RALLY_CUSHION_MAX, RALLY_CUSHION_FRAC * dist);
    setIntent(p, LAND.x + over, LAND.y, p.d.maxSpeed, 'run', BALL.x, BALL.y);
    return true;
  }

  const eta = timeToReach(p, p.speed, dist);
  const canArrive = eta <= rem + 0.05 + 0.15 * bs;
  if (!cov.broke) cov.broke = true;
  if (!cov.said) {
    cov.said = true;
    const th = world.ball.throw;
    const reaction = th && typeof th.tick === 'number' ? (tick - th.tick) * DT : BALL.age;
    const how = lane && !canArrive ? 'steps into the throwing lane' : canArrive ? 'undercuts the throw' : 'drives through the catch point';
    emit(world, 'break_on_ball', {
      actor: p,
      text: `${p.id} breaks on the ball from ${dist.toFixed(1)} yd, ${reaction.toFixed(2)} s after the release, and ${how}.`,
      data: { dist: r2(dist), reaction: r2(reaction), eta: r2(eta), ballTime: r2(rem), angle: lane && !canArrive ? 'lane' : canArrive ? 'intercept' : 'catch_point' },
    });
  }
  p.state = 'break_on_ball';
  p.brain.lookAt = 'ball';
  burst(p, cov);
  setResp(cov, 'ball', -1, '', tick);
  if (lane && !canArrive) {
    arriveIntent(p, laneX, laneY, p.d.maxSpeed, 'run', BALL.x, BALL.y);
  } else if (canArrive) {
    // interception angle: meet the ball a step in front of where it comes down
    const tx = LAND.x - ux * 0.6;
    const ty = LAND.y - uy * 0.6;
    if (dist < 0.4) stopIntent(p, BALL.x, BALL.y);
    else arriveIntent(p, tx, ty, p.d.maxSpeed, 'run', BALL.x, BALL.y);
  } else {
    // cannot beat the ball there: run through the catch point (the receiver's hands)
    let tx = LAND.x + (dist > 1e-6 ? (lx / dist) * 0.5 : 0);
    let ty = LAND.y + (dist > 1e-6 ? (ly / dist) * 0.5 : 0);
    if (RALLY_TO_MAN && eta - rem > RALLY_MAN_LATE_SEC) {
      // He cannot contest the catch at all (he gets there RALLY_MAN_LATE_SEC or more after the ball). The spot the
      // ball comes down on will be empty when he arrives if the receiver is running: he plays the man through the
      // catch - the receiver HE SEES running to that spot (his own delayed observation, no route knowledge) - and
      // aims where that receiver will be when he himself gets there, so he keeps his leverage on the runner.
      const k = rallyReceiver(world, i, rem);
      if (k >= 0) {
        observe(world, i, k, CUE);
        if (CUE.vx * CUE.vx + CUE.vy * CUE.vy > RALLY_MAN_MIN_SPEED * RALLY_MAN_MIN_SPEED) {
          let late = clamp(eta - rem, 0, RALLY_MAN_MAX_SEC);
          for (let n = 0; n < 2; n++) {
            const qx = LAND.x + CUE.vx * late - p.x;
            const qy = LAND.y + CUE.vy * late - p.y;
            late = clamp(timeToReach(p, p.speed, Math.sqrt(qx * qx + qy * qy)) - rem, 0, RALLY_MAN_MAX_SEC);
          }
          tx = LAND.x + CUE.vx * late;
          ty = LAND.y + CUE.vy * late;
        }
      }
    }
    setIntent(p, tx, ty, p.d.maxSpeed, 'run', BALL.x, BALL.y);
  }
  return true;
}

// The eligible receiver this defender sees arriving at the landing point with the ball (his own perception buffer):
// the one whose observed position, run on at his observed velocity for the rest of the flight, is nearest to it and
// within RALLY_MAN_NEAR_YD. -1 when he sees nobody running to the ball.
function rallyReceiver(world, i, rem) {
  let best = -1;
  let bd2 = RALLY_MAN_NEAR_YD * RALLY_MAN_NEAR_YD;
  for (let r = 0; r < OFFENSE_COUNT; r++) {
    const t = world.players[r];
    if (!t || t.pos === 'QB' || t.pos === 'OL') continue;
    observe(world, i, r, CUE);
    const px = CUE.x + CUE.vx * (CUE.age + rem) - LAND.x;
    const py = CUE.y + CUE.vy * (CUE.age + rem) - LAND.y;
    const d2 = px * px + py * py;
    if (d2 < bd2) {
      bd2 = d2;
      best = r;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------------------------------------------------
// Engine hooks
// ---------------------------------------------------------------------------------------------------------------------

// Pre-snap: a man defender travels with his man when he goes in motion (he sees him move like everybody else).
function presnap(world) {
  for (let i = OFFENSE_COUNT; i < world.players.length; i++) {
    const p = world.players[i];
    if (!p || p.state === 'down') continue;
    const a = effective(p.assignment);
    if (!a || (a.type !== 'man' && a.type !== 'double')) continue;
    const t = world.byId[a.targetId];
    if (t === undefined) continue;
    const cov = covOf(p);
    observe(world, i, t, OBS);
    if (!cov.preSet) {
      cov.preSet = true;
      cov.preOff = p.y - OBS.y;
      cov.preX = p.x;
    }
    const sp2 = OBS.vx * OBS.vx + OBS.vy * OBS.vy;
    const wantY = clamp(OBS.y + OBS.vy * OBS.age + cov.preOff, 1, FIELD.WIDTH - 1);
    const off = wantY - p.y;
    if (sp2 < 0.25 && off < 0.4 && off > -0.4) continue; // nobody is moving: alignments stay exact
    arriveIntent(p, cov.preX, wantY, p.d.maxSpeed * 0.8, off > 3 || off < -3 ? 'run' : 'shuffle', OBS.x, OBS.y);
  }
}

function playMatch(world, p, cov, i, a) {
  const tick = world.tick;
  resolveMatch(world, i, MATCH);
  const mode = MATCH.mode;
  if ((mode === 'man' || mode === 'carry') && MATCH.targetIdx >= 0) {
    setResp(cov, mode, MATCH.targetIdx, '', tick);
    // a converted zone defender starts from wherever he is: over the top, inside leverage
    playMan(world, p, cov, i, MATCH.targetIdx, 'off', a.leverage || 'inside', Math.max(1, p.x - MATCH.x), mode === 'carry' ? 0.5 : 0);
    return;
  }
  if (mode === 'wall' && MATCH.targetIdx >= 0) {
    // collision and squeeze: stay on his upfield shoulder, between him and where he wants to go
    setResp(cov, 'wall', MATCH.targetIdx, '', tick);
    p.state = 'man';
    p.brain.lookAt = MATCH.targetIdx;
    observe(world, i, MATCH.targetIdx, OBS);
    moveTo(p, MATCH.x + 0.8, MATCH.y, OBS.vx, OBS.vy, 'run', OBS.x, OBS.y);
    return;
  }
  if (mode === 'rob' && MATCH.targetIdx >= 0) {
    setResp(cov, 'rob', MATCH.targetIdx, '', tick);
    p.state = 'zone';
    p.brain.lookAt = 'ball';
    const zs = num(p.d.zoneSkill, 0.5);
    const z = zinfoOf(world, a);
    const ty = eyeShift(p, cov, z, MATCH.x, MATCH.y, zs, num(world.P.zoneBreakAggression, 0.5), tick, 0.8);
    observe(world, i, MATCH.targetIdx, OBS);
    const moving = MATCH.x > world.losX + z.lmDx - 2.5 ? OBS.vx * 0.8 : 0;
    moveTo(p, MATCH.x, ty, moving, OBS.vy * 0.6, zoneMode(p, MATCH.x, ty, moving > 5), BALL.x, BALL.y);
    return;
  }
  playZone(world, p, cov, i, zinfoOf(world, a), mode === 'sink' ? 'sink' : 'zone');
}

/** Engine step 4. */
export function update(world) {
  const phase = world.phase;
  if (phase === 'dead') return;
  const players = world.players;
  if (phase === 'presnap') {
    presnap(world);
    return;
  }
  writeSeparation(world);
  const tick = world.tick;
  // After a catch OR an interception nobody reacts on the tick it happens: each defender keeps playing what he was
  // playing until HE has registered it (after a catch pursuit.js pu.start; after a pick his retTick, also set by
  // pursuit.js), exactly as if the ball were still on its way.
  const picked = phase === 'return';
  const caught = phase === 'after_catch' || picked;
  const tSnap = (tick - world.snapTick) * DT;
  const bstate = world.ball.state;
  const inAir = bstate === 'air' || bstate === 'loose';
  const qbIdx = world.qb && world.qb.idx >= 0 ? world.qb.idx : num(world.byId.QB, -1);
  const qbp = qbIdx >= 0 ? players[qbIdx] : null;
  NOW.tSnap = tSnap;
  NOW.windup = false;
  for (let i = OFFENSE_COUNT; i < players.length; i++) {
    const p = players[i];
    if (!p || p.state === 'down' || p.engagedWith >= 0) continue;
    const a = p.assignment;
    const cov = covOf(p);
    if (caught) {
      // After the catch pursuit takes each defender over once HE has registered it (pursuit.js pu.start). Until
      // then he keeps playing what he was playing: nobody reacts to the catch on the tick it happens.
      const pu = p.brain.pu;
      if (p.state === 'pursue' || (picked ? (i === world.ball.carrier || (p.brain.retTick >= 0 && tick >= p.brain.retTick)) : (pu && tick >= pu.start))) {
        if (cov.burst) {
          cov.burst = false;
          p.intent.accelMul = 1;
        }
        continue;
      }
      // (he has not registered the catch yet: in his delayed picture the ball is still in the air and he keeps
      // playing it exactly as he would have)
    }
    ballObservation(world, i, BALL);
    if (isRusher(a)) {
      // a delayed rusher is ours until his delay has run: he hovers at his spot showing coverage
      if (a.delay > 0 && tSnap < a.delay) {
        p.state = 'zone';
        setResp(cov, 'hold', -1, '', tick);
        stopIntent(p, BALL.x, BALL.y);
      }
      continue;
    }
    if (cov.burst) {
      cov.burst = false;
      p.intent.accelMul = 1;
    }
    // the throwing motion is public, but each defender sees it start AND stop one reaction time late
    if (qbIdx >= 0 && (observeFlags(world, i, qbIdx) & FLAG_WINDUP) !== 0) {
      if (cov.wuTick < 0) cov.wuTick = tick;
    } else cov.wuTick = -1;
    // a quarterback who has left the pocket with the ball (seen, like everything else, one reaction time late)
    NOW.scramble = !BALL.released && BALL.holder === qbIdx && tSnap > SCRAMBLE_AFTER_SEC
      && (BALL.x > world.losX - 1 || (Math.abs(BALL.y - world.ballY) > 7 && BALL.vx * BALL.vx + BALL.vy * BALL.vy > 16));

    if ((inAir || caught) && breakOnBall(world, p, cov, i)) continue;
    if (caught && p.state === 'break_on_ball') continue; // he has seen it caught: he finishes his drive until pursuit takes him

    let eff = a;
    if (a && a.type === 'blitz' && a.sim) {
      if (tSnap < SIM_SHOW_SEC) {
        // simulated pressure: show the rush first
        p.state = 'rush';
        p.brain.lookAt = 'ball';
        setResp(cov, 'blitz_show', -1, '', tick);
        setIntent(p, Math.max(world.losX + 0.8, p.x - 2), p.y, p.d.maxSpeed * 0.7, 'run', BALL.x, BALL.y);
        continue;
      }
      eff = a.dropTo || null;
    }
    if (!eff) {
      setResp(cov, 'none', -1, '', tick);
      stopIntent(p, BALL.x, BALL.y);
      continue;
    }
    if (eff.type === 'zone') {
      playZone(world, p, cov, i, zinfoOf(world, eff), 'zone');
    } else if (eff.type === 'match') {
      playMatch(world, p, cov, i, eff);
    } else if (eff.type === 'man' || eff.type === 'double') {
      const t = world.byId[eff.targetId];
      if (t === undefined) {
        setResp(cov, 'none', -1, '', tick);
        stopIntent(p, BALL.x, BALL.y);
        continue;
      }
      if (eff.type === 'double') {
        setResp(cov, 'double', t, '', tick);
        playDouble(world, p, cov, i, t, eff.role);
      } else {
        if (!cov.levDrawn) leverageDraw(world, p, cov, t);
        setResp(cov, 'man', t, '', tick);
        playMan(world, p, cov, i, t, eff.technique || 'off', eff.leverage || 'head', num(eff.cushion, 6), 0);
      }
    } else if (eff.type === 'spy') {
      setResp(cov, 'spy', qbIdx, '', tick);
      playSpy(world, p, cov, num(eff.depth, 5));
    } else {
      setResp(cov, 'none', -1, '', tick);
      stopIntent(p, BALL.x, BALL.y);
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Analysis helpers (read-only; they may allocate)
// ---------------------------------------------------------------------------------------------------------------------

/**
 * What defender `defIdx` is responsible for right now:
 *   { kind: 'zone' | 'sink' | 'man' | 'carry' | 'wall' | 'rob' | 'double' | 'spy' | 'ball' | 'rush' | 'hold' | 'blitz_show' | 'none',
 *     receiverIdx (-1 unless he has a man), zone (zone id or null), since (seconds after the snap it started) }
 */
export function currentResponsibility(world, defIdx) {
  const p = world.players[defIdx];
  if (!p || p.team !== 'D') return { kind: 'none', receiverIdx: -1, zone: null, since: 0 };
  const cov = p.brain.cov;
  if (isRusher(p.assignment)) {
    const delay = num(p.assignment.delay, 0);
    const tSnap = (world.tick - world.snapTick) * DT;
    if (!(delay > 0 && tSnap < delay && world.tick > world.snapTick)) return { kind: 'rush', receiverIdx: -1, zone: null, since: r2(delay) };
    return { kind: 'hold', receiverIdx: -1, zone: null, since: 0 };
  }
  if (!cov || cov.rk === '') {
    // nothing played yet (pre-snap): report the assignment itself
    const a = effective(p.assignment);
    if (!a) return { kind: 'none', receiverIdx: -1, zone: null, since: 0 };
    if (a.type === 'zone' || a.type === 'match') return { kind: 'zone', receiverIdx: -1, zone: a.zone || 'custom', since: 0 };
    const t = world.byId[a.targetId];
    return { kind: a.type, receiverIdx: t === undefined ? -1 : t, zone: null, since: 0 };
  }
  const manKind = cov.rk === 'man' || cov.rk === 'carry' || cov.rk === 'wall' || cov.rk === 'rob' || cov.rk === 'double';
  return {
    kind: cov.rk,
    receiverIdx: manKind ? cov.rkey : -1,
    zone: cov.rzone || null,
    since: r2((cov.rs - world.snapTick) * DT),
  };
}

/**
 * Receivers defender `defIdx` currently PERCEIVES in or near his zone (zone and match-zone defenders; [] otherwise):
 * [{ idx, id, x, y, vx, vy (what he believes), depth (yd past the LOS), inZone }], deepest first.
 */
export function threatsInZone(world, defIdx) {
  const p = world.players[defIdx];
  const out = [];
  if (!p || p.team !== 'D') return out;
  const a = effective(p.assignment);
  if (!a || (a.type !== 'zone' && a.type !== 'match')) return out;
  const z = zinfoOf(world, a);
  ballObservation(world, defIdx, BALL);
  gatherThreats(world, p, defIdx, BALL.x, BALL.y);
  for (let k = 0; k < TH.n; k++) {
    const ddx = TH.x[k] - world.losX;
    const ddy = TH.y[k] - world.ballY;
    const inside = inBox(z, ddx, ddy, 0);
    if (!inside && !inBox(z, ddx, ddy, z.deep ? 2 : UNDER_MARGIN)) continue;
    out.push({
      idx: TH.idx[k], id: world.players[TH.idx[k]].id, x: r2(TH.x[k]), y: r2(TH.y[k]), vx: r2(TH.vx[k]), vy: r2(TH.vy[k]),
      depth: r2(ddx), inZone: inside,
    });
  }
  out.sort((u, v) => v.depth - u.depth || u.idx - v.idx);
  return out;
}

/** One plain-English sentence about what defender `defIdx` is doing right now. */
export function describeDefender(world, defIdx) {
  const p = world.players[defIdx];
  if (!p || p.team !== 'D') return '';
  const r = currentResponsibility(world, defIdx);
  const name = r.receiverIdx >= 0 && world.players[r.receiverIdx] ? world.players[r.receiverIdx].id : 'nobody';
  const cov = p.brain.cov;
  const a = effective(p.assignment);
  if (a && a.type === 'match' && r.kind !== 'ball' && p.brain.match) return describeMatch(world, defIdx);
  switch (r.kind) {
    case 'rush': return `${p.id} is rushing the quarterback.`;
    case 'hold': return `${p.id} is hovering at his spot before a delayed rush.`;
    case 'blitz_show': return `${p.id} is showing a rush before dropping (simulated pressure).`;
    case 'ball': return `${p.id} is breaking on the ball.`;
    case 'spy': return `${p.id} is spying the quarterback${cov && cov.scrTick >= 0 ? ' and attacking the scramble' : ''}.`;
    case 'double': return `${p.id} is bracketing ${name} (${a && a.role ? a.role : 'over'}).`;
    case 'man': {
      const tech = a && a.technique ? a.technique : 'off';
      let s = `${p.id} is in ${tech} man on ${name}`;
      if (cov && world.tick < cov.biteUntil) s += ', biting on his break';
      else if (cov && world.tick < cov.recogUntil) s += ', late to recognise his break';
      else if (p.state === 'trail' && tech !== 'trail') s += ', beaten and trailing';
      else if (cov && cov.mp === 'press') s += ', jamming him at the line';
      else if (cov && cov.mp === 'pedal') s += ', backpedalling with the cushion';
      else if (cov && cov.mp === 'flip') s += ', opening his hips';
      if (cov && cov.levFlip) s += ' (wrong leverage)';
      return `${s}.`;
    }
    case 'zone':
    case 'sink': {
      const label = zoneLabel(r.zone || 'custom').toLowerCase();
      const th = threatsInZone(world, defIdx);
      if (cov && cov.prim >= 0 && world.players[cov.prim]) return `${p.id} is playing the ${label}, relating to ${world.players[cov.prim].id}${th.length > 1 ? ` (${th.length} threats in the zone)` : ''}.`;
      return `${p.id} is playing the ${label}, eyes on the quarterback${th.length > 0 ? `, ${th.length} threat${th.length > 1 ? 's' : ''} nearby` : ''}.`;
    }
    default: return `${p.id} has no coverage responsibility.`;
  }
}
