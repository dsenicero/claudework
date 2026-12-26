// World creation (docs/ARCHITECTURE.md section 6): turns a PlayConfig into the runtime state every subsystem works on.
//
// createWorld() here builds STATE ONLY. Subsystem init() hooks are run by the engine (engine.createWorld, or lazily
// by the first engine.step), so this module never imports a subsystem and every subsystem may import it.
//
// Randomness: world.rng = makeRng(seed). Per-play variance is sampled exactly once, here, from streams forked off
// world.rng: the parent advances by ONE draw (forkRng), and each player's stream is keyed by his id, so editing one
// player's ratings or changing a variance amount never shifts anybody else's samples or any later in-play draw.

import {
  DT, FIELD, MAX_TICKS, OFFENSE_COUNT, PLAYER_COUNT, TEAM_OFFENSE, TEAM_DEFENSE, secondsToTicks,
} from '../core/constants.js';
import { makeRng, forkRng, hashSeed, rngGauss } from '../core/rng.js';
import { resolveParams } from '../core/params.js';
import { derive, sampleVarianceMul, consistencySigma } from '../core/attributes.js';
import { eligibleReceivers as legalEligibleIds } from '../offense/legality.js';
import { init as initPerception } from './perception.js';
import { createRecorder } from './recording.js';

/** Index of the first defender in world.players (offense is 0..10, defense 11..21). */
export const DEF_START = OFFENSE_COUNT;

/** Pace (yd/s) of pre-snap motion; world.snapTick is computed from it. */
export const MOTION_SPEED = 6;
/** Everybody is set for this long before a motion starts (ticks). */
export const PRESNAP_SET_TICKS = 30;
/** Allowance (s) for the motion man to accelerate and to settle before the snap. */
export const MOTION_SLACK_SEC = 0.6;

/** Yards of alignment jitter (1 sigma) at play.variance.alignment = 1. */
export const ALIGN_JITTER_YD = 0.6;

/**
 * Player.state vocabulary used by the engine, the recorder and the baseline subsystems. Free-form strings are
 * allowed (the recorder interns whatever it sees), but 'down' is special: kinematics stops self-propulsion.
 */
export const PLAYER_STATES = Object.freeze([
  'stance', 'motion', 'route', 'break', 'settle', 'scramble_drill', 'protect', 'block', 'engaged',
  'qb_drop', 'qb_set', 'qb_windup', 'qb_scramble', 'track_ball', 'carrier',
  'rush', 'drop', 'zone', 'man', 'trail', 'spy', 'break_on_ball', 'pursue', 'down',
]);

/** Longest pre-snap motion the engine simulates (s). */
export const MAX_MOTION_SEC = 8;

function fin(v, d) {
  return typeof v === 'number' && Number.isFinite(v) ? v : d;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function pathLength(fromDx, fromDy, points) {
  let x = fromDx;
  let y = fromDy;
  let t = 0;
  for (let i = 0; i < points.length; i++) {
    const dx = points[i].dx - x;
    const dy = points[i].dy - y;
    t += Math.sqrt(dx * dx + dy * dy);
    x = points[i].dx;
    y = points[i].dy;
  }
  return t;
}

function hasMotion(src) {
  const m = src.motion;
  return !!m && Array.isArray(m.points) && m.points.length > 0;
}

// Extra per-play variance channels that core's sampleVarianceMul does not cover. Each is a multiplier around 1.
// Always 6 draws (3 Gaussians).
function sampleExtraVariance(rng, attrs, P, amounts) {
  const sigma = consistencySigma(attrs || {}, P);
  const a = amounts || {};
  const aRec = fin(a.recognition, 0.5) / 0.5;
  const aRush = fin(a.rush, 0.5) / 0.5;
  const aQb = fin(a.qbAccuracy, 0.5) / 0.5;
  const g1 = rngGauss(rng);
  const g2 = rngGauss(rng);
  const g3 = rngGauss(rng);
  return {
    recognition: clamp(1 + 2.5 * sigma * aRec * g1, 0.7, 1.6),
    rush: clamp(1 + 1.5 * sigma * aRush * g2, 0.8, 1.2),
    qbAccuracy: clamp(1 + 2 * sigma * aQb * g3, 0.7, 1.5),
  };
}

// Deep copy of plain JSON data (assignments: small objects with a few nested arrays).
function clonePlain(v) {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) {
    const out = new Array(v.length);
    for (let i = 0; i < v.length; i++) out[i] = clonePlain(v[i]);
    return out;
  }
  const out = {};
  for (const k in v) if (Object.prototype.hasOwnProperty.call(v, k)) out[k] = clonePlain(v[k]);
  return out;
}

function makePlayer(idx, team, src, world, varRoot) {
  const play = world.play;
  const situation = play.situation || {};
  const fatigue = clamp(fin(situation.fatigue, 0), 0, 1);
  const prng = makeRng(hashSeed(varRoot.s, 'player', String(src.id)));
  const mul = sampleVarianceMul(prng, src.attrs, world.P, play.variance); // 6 draws
  const extra = sampleExtraVariance(prng, src.attrs, world.P, play.variance); // 6 draws
  const jx = rngGauss(prng); // 2 draws
  const jy = rngGauss(prng); // 2 draws

  const align = src.align || { dx: 0, dy: 0 };
  let dx = fin(align.dx, 0);
  let dy = fin(align.dy, 0);
  let homeDx = dx;
  let homeDy = dy;
  const moving = team === TEAM_OFFENSE && hasMotion(src);
  if (moving) {
    const e = src.motion.points[src.motion.points.length - 1];
    homeDx = fin(e.dx, dx);
    homeDy = fin(e.dy, dy);
  }

  // Alignment variance (play.variance.alignment, default 0): defenders off the ball and detached receivers line up
  // a little off their spot. Linemen, the QB, backs and motion men are exact, so legality never changes.
  const amount = clamp(fin(play.variance && play.variance.alignment, 0), 0, 1);
  if (amount > 0 && !moving) {
    const sd = ALIGN_JITTER_YD * amount;
    if (team === TEAM_DEFENSE && dx > 2) {
      dx = Math.max(1.5, dx + clamp(jx, -2.5, 2.5) * sd);
      dy += clamp(jy, -2.5, 2.5) * sd;
    } else if (team === TEAM_OFFENSE && src.pos !== 'QB' && src.pos !== 'OL' && Math.abs(dy) > 6) {
      dy += clamp(jy, -2.5, 2.5) * sd;
    }
    homeDx = dx;
    homeDy = dy;
  }

  const x = world.losX + dx;
  const y = clamp(world.ballY + dy, 0.5, FIELD.WIDTH - 0.5);
  const p = {
    idx,
    id: String(src.id),
    team,
    pos: src.pos,
    label: src.label === undefined ? String(src.id) : src.label,
    num: src.num,
    name: src.name,
    archetype: src.archetype,
    attrs: src.attrs,
    body: src.body,
    d: null,
    x,
    y,
    vx: 0,
    vy: 0,
    heading: team === TEAM_OFFENSE ? 0 : Math.PI,
    speed: 0,
    state: 'stance',
    role: team === TEAM_OFFENSE ? src.role || (src.pos === 'QB' ? 'qb' : 'block') : null,
    // a private deep copy: geometry / match-spec memos are keyed on the assignment object, so a world must never
    // share one with the (editable) PlayConfig or with another world
    assignment: team === TEAM_DEFENSE ? clonePlain(src.assignment || null) : null,
    intent: { tx: x, ty: y, speed: 0, mode: 'stand', faceX: undefined, faceY: undefined, arrive: false },
    brain: {},
    engagedWith: -1,
    balance: 1,
    fatigue,
    stun: 0,
    oob: false, // has been out of bounds without the ball (may not be first to touch a pass)
    // --- additions to the contract shape (all plain JSON) ---
    homeX: world.losX + homeDx, // where he is at the snap (alignment spot; the END of his motion if he has one)
    homeY: clamp(world.ballY + homeDy, 0.5, FIELD.WIDTH - 0.5),
    onLine: team === TEAM_OFFENSE ? !!src.onLine : false,
    route: team === TEAM_OFFENSE ? src.route || null : null, // read-only reference into the PlayConfig
    block: team === TEAM_OFFENSE ? src.block || null : null,
    motion: moving ? src.motion : null,
    eligible: false,
    variance: {
      physical: mul.physical, reaction: mul.reaction, skill: mul.skill,
      recognition: extra.recognition, rush: extra.rush, qbAccuracy: extra.qbAccuracy,
    },
  };
  p.d = derive(p, world.P, { fatigue, varianceMul: mul });
  return p;
}

/** Zeroed per-tick metrics block (see docs/SUBSYSTEMS.md "world.metrics"). Arrays are indexed by player idx. */
export function createMetrics() {
  const m = {
    tick: -1,
    separation: new Array(PLAYER_COUNT),
    nearestDefenderIdx: new Array(PLAYER_COUNT),
    laneBlocked: new Array(PLAYER_COUNT),
    windowScore: new Array(PLAYER_COUNT),
    rusherDist: new Array(PLAYER_COUNT),
    qbPressure: 0,
    pocketTime: 0,
  };
  for (let i = 0; i < PLAYER_COUNT; i++) {
    m.separation[i] = -1;
    m.nearestDefenderIdx[i] = -1;
    m.laneBlocked[i] = 0;
    m.windowScore[i] = 0;
    m.rusherDist[i] = -1;
  }
  return m;
}

/** Zeroed end-of-play bookkeeping (see docs/SUBSYSTEMS.md "world.stats"). The engine's finalizeResult reads it. */
export function createStats() {
  return {
    throwTick: -1, // tick of ball release (ball.throwBall)
    throwX: 0,
    throwY: 0,
    targetIdx: -1, // intended receiver (QB-private until the result)
    throwType: null,
    throwaway: false,
    catchTick: -1, // tick of a completed catch OR an interception (catch.resolve)
    catchX: 0,
    catchY: 0,
    catcherIdx: -1,
    interceptedByIdx: -1,
    pressureTick: -1, // first tick the QB was under pressure (linePlay)
    pocketEndTick: -1, // tick the pocket broke down (linePlay); -1 = it held until the throw
    pressured: false,
    sacked: false,
    qbHit: false,
    scrambled: false,
    tacklerIdx: -1,
    readSequence: [], // receiver ids in the order the QB looked at them (qbBrain)
    estCompletionProb: null, // qbEval's estimate at throw commit
    estInterceptionProb: null,
  };
}

/**
 * createWorld(play, opts = { seed?, record?: true | false | 'light' }) -> world
 *   seed    overrides play.seed (batches derive one per play with hashSeed)
 *   record  true (default): full per-tick recording; 'light': events + result only, no frames; false: no recorder
 * The play is treated as read-only: nothing in the sim mutates it (tests run deep-frozen plays). Player.attrs, .body,
 * .route, .block, .motion and the initial .assignment are references INTO the play, so a brain that changes an
 * assignment or a route must replace the object, never edit it in place.
 * Throws when the play does not carry 11 offensive and 11 defensive players (use playbuilder.normalizePlay first).
 */
export function createWorld(play, opts) {
  const o = opts || {};
  if (!play || !play.offense || !play.defense || !Array.isArray(play.offense.players) || !Array.isArray(play.defense.players)) {
    throw new Error('createWorld: play.offense.players and play.defense.players are required');
  }
  const offSrc = play.offense.players;
  const defSrc = play.defense.players;
  if (offSrc.length !== OFFENSE_COUNT || defSrc.length !== PLAYER_COUNT - OFFENSE_COUNT) {
    throw new Error(`createWorld: need 11 v 11 players (got ${offSrc.length} v ${defSrc.length})`);
  }
  const situation = play.situation || {};
  const seedRaw = o.seed !== undefined && o.seed !== null ? o.seed : play.seed;
  const rng = makeRng(seedRaw === undefined || seedRaw === null ? 1 : seedRaw);
  const seed = rng.s;
  const losX = clamp(fin(situation.losX, 35), FIELD.GOAL_NEAR, FIELD.GOAL_FAR);
  const ballY = clamp(fin(situation.ballY, FIELD.CENTER_Y), 1, FIELD.WIDTH - 1);
  const distance = Math.max(0, fin(situation.distance, 10));

  const world = {
    tick: 0,
    time: 0,
    snapTick: 0,
    maxTick: MAX_TICKS, // last tick index + 1 the engine will run (snapTick + MAX_TICKS)
    phase: 'presnap',
    seed,
    rng,
    play,
    P: resolveParams(play.params),
    losX,
    ballY,
    firstDownX: Math.min(losX + distance, FIELD.GOAL_FAR),
    players: [],
    byId: {},
    eligible: [], // idx of the offensive players who run a route and may legally catch a pass
    ball: { x: losX, y: ballY, z: 0.15, vx: 0, vy: 0, vz: 0, state: 'dead_presnap', carrier: -1, throw: null },
    qb: null,
    hist: null,
    events: [],
    result: null,
    recorder: null,
    metrics: createMetrics(),
    stats: createStats(),
    dead: null, // set by events.endPlay(); consumed by the engine at step 8
    ready: false, // subsystem init() hooks have run (engine)
  };

  const varRoot = forkRng(rng, 'variance'); // the only draw world creation takes from world.rng
  for (let i = 0; i < offSrc.length; i++) world.players.push(makePlayer(i, TEAM_OFFENSE, offSrc[i], world, varRoot));
  for (let i = 0; i < defSrc.length; i++) world.players.push(makePlayer(DEF_START + i, TEAM_DEFENSE, defSrc[i], world, varRoot));
  for (let i = 0; i < world.players.length; i++) {
    const id = world.players[i].id;
    if (world.byId[id] !== undefined) throw new Error(`createWorld: duplicate player id ${id}`);
    world.byId[id] = i;
  }

  // Eligible receivers: route runners who are legally eligible (sandbox plays skip the legality filter).
  const sandbox = !!play.offense.sandbox;
  const legal = sandbox ? null : legalEligibleIds(offSrc);
  for (let i = 0; i < OFFENSE_COUNT; i++) {
    const p = world.players[i];
    if (!p.route || !Array.isArray(p.route.points) || p.route.points.length === 0) continue;
    if (p.role !== 'route' && p.role !== 'check_release') continue;
    if (legal && legal.indexOf(p.id) < 0) continue;
    p.eligible = true;
    world.eligible.push(i);
  }

  // Snap timing: tick 0 unless somebody is in motion.
  let motionSec = 0;
  for (let i = 0; i < OFFENSE_COUNT; i++) {
    const p = world.players[i];
    if (!p.motion) continue;
    const a = offSrc[i].align;
    const sec = pathLength(a.dx, a.dy, p.motion.points) / MOTION_SPEED + MOTION_SLACK_SEC + (p.motion.snapOnMotion ? 0 : 0.5);
    if (sec > motionSec) motionSec = sec;
  }
  // nobody stays in motion for minutes: a path longer than MAX_MOTION_SEC is cut off by the snap (validatePlay
  // rejects such a path; this is the engine's own guard for unvalidated input)
  if (motionSec > MAX_MOTION_SEC) motionSec = MAX_MOTION_SEC;
  if (motionSec > 0) world.snapTick = PRESNAP_SET_TICKS + secondsToTicks(motionSec);
  world.maxTick = world.snapTick + MAX_TICKS;

  // Quarterback state (qbBrain owns it from here; lookX / lookY are PUBLIC: perception records them).
  let qbIdx = world.byId.QB !== undefined && world.byId.QB < OFFENSE_COUNT ? world.byId.QB : -1;
  if (qbIdx < 0) for (let i = 0; i < OFFENSE_COUNT; i++) if (world.players[i].pos === 'QB') { qbIdx = i; break; }
  if (qbIdx < 0) throw new Error('createWorld: the offense has no quarterback');
  const qb = world.players[qbIdx];
  world.qb = {
    idx: qbIdx,
    readIdx: 0, // index into play.offense.qb.progression
    lookX: qb.x + 10, // where his eyes / shoulders point (public)
    lookY: qb.y,
    visionHalfAngle: (fin(world.P.qbVisionHalfAngleDeg, 32) * Math.PI) / 180,
    dropDone: false,
    windup: 0, // seconds of throwing motion left (> 0 = committed)
    pressure: 0, // 0..1, written by linePlay
    pocketTime: 0, // seconds since he received the snap
    targetIdx: -1, // QB-PRIVATE intended receiver; defenders must never read it
    scramble: false,
    lastEval: null,
  };

  initPerception(world);
  if (o.record !== false) world.recorder = createRecorder(world, o.record === 'light' ? 'light' : 'full');
  return world;
}

// ---------------------------------------------------------------------------------------------------------------------
// Accessors
// ---------------------------------------------------------------------------------------------------------------------

/** The 11 offensive players (new array; do not call per tick in a hot loop - index world.players 0..10 instead). */
export function offense(world) {
  return world.players.slice(0, DEF_START);
}

/** The 11 defenders (new array; hot loops should index world.players 11..21). */
export function defense(world) {
  return world.players.slice(DEF_START);
}

/** Player by id, or null. */
export function getPlayer(world, id) {
  const i = world.byId[id];
  return i === undefined ? null : world.players[i];
}

/** Players who run a route and may legally catch a pass (new array, in roster order). */
export function eligibleReceivers(world) {
  const out = [];
  for (let i = 0; i < world.eligible.length; i++) out.push(world.players[world.eligible[i]]);
  return out;
}

/** The quarterback. */
export function qbOf(world) {
  return world.players[world.qb.idx];
}

/** The player holding the ball, or null (ball in the air, loose, or not yet snapped). */
export function ballCarrier(world) {
  const b = world.ball;
  return b.carrier >= 0 && (b.state === 'held' || b.state === 'dead') ? world.players[b.carrier] || null : null;
}

/** True for an offensive player index. */
export function isOffenseIdx(idx) {
  return idx >= 0 && idx < DEF_START;
}

/** Seconds since the snap (negative before it). */
export function timeSinceSnap(world) {
  return (world.tick - world.snapTick) * DT;
}

/** Field-frame x of a ball-frame dx. */
export function fieldX(world, dx) {
  return world.losX + dx;
}

/** Field-frame y of a ball-frame dy. */
export function fieldY(world, dy) {
  return world.ballY + dy;
}
