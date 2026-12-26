// Perception: the "no omniscience" layer. Brains never read an opponent's live state; they ask this module what an
// observer could know, which is the target's public position / velocity as it was one reaction time ago.
//
//   init(world)    builds world.hist, a ring buffer of the last N ticks (x, y, vx, vy, body-language flags for all players, the ball, and the
//                  QB's public look point), warmed up with the current state.
//   record(world)  pushes the current tick (engine tick order step 1, before any brain runs).
//   observe / observeAt / ballObservation read delayed samples: never newer than (current tick - 1), never older than
//                  the oldest sample held.
//
// world.hist holds typed arrays and serializes to nothing (toJSON returns undefined), so it never leaks into a
// recording. A world restored without it is re-warmed lazily from the current state.
// The only "randomness" here is a hash-based, temporally smooth error on perceived opponent VELOCITY (param
// perceptionNoise). It is a pure function of (seed captured at init, observer, target, sample tick): it consumes no
// draws from world.rng and is identical on every replay.

import { DT, TICK_HZ } from '../core/constants.js';
import { rngHash, rngHashNormal } from '../core/rng.js';

const PI = Math.PI;

/** Smallest history length in ticks. */
export const MIN_HISTORY_TICKS = 90;
/** Default field of view half-angle (rad) around the gaze direction used by canSee: 95 degrees. */
export const DEFAULT_FOV_HALF_ANGLE = (95 * PI) / 180;
/** Ball state codes stored in the history (index = code). */
export const BALL_STATES = Object.freeze(['dead_presnap', 'snap', 'held', 'air', 'loose', 'dead']);

/** Public body-language bits stored per player per tick: locked up with a blocker / on the ground / in his throwing motion. */
export const FLAG_ENGAGED = 1;
export const FLAG_DOWN = 2;
export const FLAG_WINDUP = 4;
/** Body language: a receiver with his head turned and his hands coming up for a ball in the air. */
export const FLAG_TRACKING = 8;

/** History capacity in seconds. Internal: sized for the longest reaction + recognition delay any brain asks for. */
export const HISTORY_SEC = 2.5;

const NOISE_BUCKET_TICKS = 15; // perceived-velocity error drifts on a 0.25 s time scale
const NOISE_BASE = 0.1; // yd/s of velocity error at zero range (perceptionNoise = 1)
const NOISE_PER_YARD = 0.02; // extra yd/s of error per yard of range
const NOISE_MAX = 1.2; // cap (yd/s) before the perceptionNoise multiplier

function fin(v, fallback) {
  return typeof v === 'number' && v === v && v !== Infinity && v !== -Infinity ? v : fallback;
}

function ballCode(state) {
  for (let i = 0; i < BALL_STATES.length; i++) if (BALL_STATES[i] === state) return i;
  return 0;
}

class PerceptionHistory {
  constructor(n, np) {
    this.n = n; // capacity in ticks
    this.np = np; // players per tick
    this.count = 0; // valid samples (<= n)
    this.head = -1; // slot of the newest sample
    this.headTick = 0; // world.tick of the newest sample
    this.qbIdx = -1;
    this.seed = 0;
    this.noise = 1;
    this.ver = 0; // bumped by every write(): lets observeMemo() know its remembered observations are still current
    this.px = new Float64Array(n * np);
    this.py = new Float64Array(n * np);
    this.pvx = new Float64Array(n * np);
    this.pvy = new Float64Array(n * np);
    this.pflag = new Uint8Array(n * np); // public body-language bits (FLAG_*)
    this.bx = new Float64Array(n);
    this.by = new Float64Array(n);
    this.bz = new Float64Array(n);
    this.bvx = new Float64Array(n);
    this.bvy = new Float64Array(n);
    this.bvz = new Float64Array(n);
    this.bstate = new Uint8Array(n);
    this.bcarrier = new Int8Array(n);
    this.lookX = new Float64Array(n);
    this.lookY = new Float64Array(n);
  }

  /** Never serialized: recordings and JSON snapshots of the world omit the history. */
  toJSON() {
    return undefined;
  }
}

function write(world, h, slot) {
  h.ver++;
  const players = world.players;
  const np = h.np;
  const base = slot * np;
  for (let i = 0; i < np; i++) {
    const p = players[i];
    if (p) {
      h.px[base + i] = fin(p.x, 0);
      h.py[base + i] = fin(p.y, 0);
      h.pvx[base + i] = fin(p.vx, 0);
      h.pvy[base + i] = fin(p.vy, 0);
      h.pflag[base + i] =
        (p.engagedWith >= 0 ? FLAG_ENGAGED : 0) | (p.state === 'down' ? FLAG_DOWN : 0) | (p.state === 'qb_windup' ? FLAG_WINDUP : 0)
        | (p.state === 'track_ball' ? FLAG_TRACKING : 0);
    } else {
      h.pflag[base + i] = 0;
      h.px[base + i] = 0;
      h.py[base + i] = 0;
      h.pvx[base + i] = 0;
      h.pvy[base + i] = 0;
    }
  }
  const b = world.ball;
  if (b) {
    h.bx[slot] = fin(b.x, 0);
    h.by[slot] = fin(b.y, 0);
    h.bz[slot] = fin(b.z, 0);
    h.bvx[slot] = fin(b.vx, 0);
    h.bvy[slot] = fin(b.vy, 0);
    h.bvz[slot] = fin(b.vz, 0);
    h.bstate[slot] = ballCode(b.state);
    h.bcarrier[slot] = b.carrier >= 0 && b.carrier < np ? b.carrier : -1;
  } else {
    h.bx[slot] = 0;
    h.by[slot] = 0;
    h.bz[slot] = 0;
    h.bvx[slot] = 0;
    h.bvy[slot] = 0;
    h.bvz[slot] = 0;
    h.bstate[slot] = 0;
    h.bcarrier[slot] = -1;
  }
  // QB's public look point (shoulders / eyes); falls back to his own position = "no information"
  const q = world.qb;
  const qbp = h.qbIdx >= 0 ? players[h.qbIdx] : null;
  h.lookX[slot] = fin(q ? q.lookX : NaN, qbp ? fin(qbp.x, 0) : 0);
  h.lookY[slot] = fin(q ? q.lookY : NaN, qbp ? fin(qbp.y, 0) : 0);
}

function findQb(world) {
  const byId = world.byId;
  if (byId && byId.QB >= 0) return byId.QB;
  const players = world.players;
  for (let i = 0; i < players.length; i++) if (players[i] && players[i].pos === 'QB') return i;
  return -1;
}

/**
 * Create world.hist and warm it up: every slot holds the current state, so an observation made before enough real
 * history exists returns the pre-snap picture (alignments are public). Capacity = HISTORY_SEC * 60 + 2 ticks.
 */
export function init(world) {
  const P = world.P;
  let n = Math.ceil(HISTORY_SEC * TICK_HZ);
  if (n < MIN_HISTORY_TICKS) n = MIN_HISTORY_TICKS;
  n += 2;
  const h = new PerceptionHistory(n, world.players.length);
  h.qbIdx = findQb(world);
  h.seed = (world.rng && typeof world.rng.s === 'number' ? world.rng.s : 0) >>> 0; // read only: no draw consumed
  h.noise = P ? fin(P.perceptionNoise, 1) : 1;
  if (h.noise < 0) h.noise = 0;
  const tick = fin(world.tick, 0);
  // every slot holds the same (current) sample: write it once, then copy it into the other slots
  write(world, h, 0);
  replicateSlot0(h);
  h.count = n;
  h.head = n - 1;
  h.headTick = tick;
  world.hist = h;
  return h;
}

// Repeat the first `width` elements of a typed array through its first `total` elements (doubling block copies).
function spreadFirst(arr, width, total) {
  let filled = width;
  while (filled > 0 && filled < total) {
    const c = filled < total - filled ? filled : total - filled;
    arr.copyWithin(filled, 0, c);
    filled += c;
  }
}

// Copy slot 0 into every other slot (same values write() would store, slot by slot, for an unchanged world).
function replicateSlot0(h) {
  const n = h.n;
  const np = h.np;
  const total = n * np;
  spreadFirst(h.px, np, total);
  spreadFirst(h.py, np, total);
  spreadFirst(h.pvx, np, total);
  spreadFirst(h.pvy, np, total);
  spreadFirst(h.pflag, np, total);
  h.bx.fill(h.bx[0]);
  h.by.fill(h.by[0]);
  h.bz.fill(h.bz[0]);
  h.bvx.fill(h.bvx[0]);
  h.bvy.fill(h.bvy[0]);
  h.bvz.fill(h.bvz[0]);
  h.bstate.fill(h.bstate[0]);
  h.bcarrier.fill(h.bcarrier[0]);
  h.lookX.fill(h.lookX[0]);
  h.lookY.fill(h.lookY[0]);
}

function histOf(world) {
  const h = world.hist;
  if (h && h.px && h.n > 0) return h;
  return init(world);
}

/** Push the current tick into the history. Calling it twice in one tick overwrites that tick's sample. */
export function record(world) {
  const h = histOf(world);
  const tick = fin(world.tick, 0);
  if (h.count > 0 && tick === h.headTick) {
    write(world, h, h.head);
    return;
  }
  if (tick < h.headTick || tick - h.headTick >= h.n) {
    // time went backwards or jumped past the whole buffer: the old samples say nothing useful, start over
    for (let s = 0; s < h.n; s++) write(world, h, s);
    h.count = h.n;
    h.head = h.n - 1;
    h.headTick = tick;
    return;
  }
  // fill skipped ticks (if any) with the newest state so slot offsets stay equal to tick offsets
  let t = h.headTick;
  while (t < tick) {
    h.head = h.head + 1 === h.n ? 0 : h.head + 1;
    write(world, h, h.head);
    if (h.count < h.n) h.count++;
    t++;
  }
  h.headTick = tick;
}

// Slot of the sample `delayTicks` before world.tick, with the delay clamped to [1 tick, oldest sample].
// Writes the delay actually applied into DELAY[0].
const DELAY = new Int32Array(1);

function slotFor(world, h, delayTicks) {
  let k = fin(delayTicks, 1);
  k = Math.round(k);
  if (k < 1) k = 1;
  // offset back from the newest sample (which may itself already be older than world.tick)
  let off = k - (fin(world.tick, 0) - h.headTick);
  if (off < 0) off = 0;
  const maxOff = h.count - 1;
  if (off > maxOff) off = maxOff;
  let lag = fin(world.tick, 0) - h.headTick + off;
  if (lag < 0) lag = 0;
  DELAY[0] = lag;
  let slot = h.head - off;
  if (slot < 0) slot += h.n;
  return slot;
}

/** The observer's reaction delay in whole ticks: max(1, round(reactionTime / DT)). */
export function reactionTicks(player) {
  const rt = player && player.d ? fin(player.d.reactionTime, 0.33) : 0.33;
  const k = Math.round(rt / DT);
  return k < 1 ? 1 : k;
}

/**
 * State of player `targetIdx` as it was `delayTicks` ago (clamped to 1 tick .. oldest sample). Exact, no noise.
 * Fills out {x, y, vx, vy, age (s), ticks (delay applied)} and returns it.
 */
export function observeAt(world, targetIdx, delayTicks, out) {
  const h = histOf(world);
  const slot = slotFor(world, h, delayTicks);
  const k = slot * h.np + targetIdx;
  out.x = h.px[k];
  out.y = h.py[k];
  out.vx = h.pvx[k];
  out.vy = h.pvy[k];
  out.ticks = DELAY[0];
  out.age = DELAY[0] * DT;
  return out;
}

/**
 * Public body-language bits (FLAG_ENGAGED | FLAG_DOWN | FLAG_WINDUP) of `targetIdx` as `observerIdx` saw them one
 * reaction time (+ extraDelayTicks) ago. A team-mate's or an opponent's: both are things you see, late.
 */
export function observeFlags(world, observerIdx, targetIdx, extraDelayTicks) {
  if (observerIdx === targetIdx) {
    const p = world.players[targetIdx];
    return (p.engagedWith >= 0 ? FLAG_ENGAGED : 0) | (p.state === 'down' ? FLAG_DOWN : 0) | (p.state === 'qb_windup' ? FLAG_WINDUP : 0)
        | (p.state === 'track_ball' ? FLAG_TRACKING : 0);
  }
  const h = histOf(world);
  const extra = fin(extraDelayTicks, 0);
  const slot = slotFor(world, h, reactionTicks(world.players[observerIdx]) + (extra > 0 ? Math.round(extra) : 0));
  return h.pflag[slot * h.np + targetIdx];
}

// (hash3 / hashNormal: the counter-based noise of core/rng.js - no world.rng draw; see rngHash there)
const hash3 = rngHash;
const hashNormal = rngHashNormal;

// The two hash values a (observer, target, axis) triple interpolates between change only once per bucket: they are
// memoised per triple (keyed on the seed and the bucket), so the hot path is one smoothstep. Same values, bit for bit.
const VN_SLOTS = 64 * 64 * 2;
const VN_SEED = new Float64Array(VN_SLOTS).fill(-1);
const VN_BUCKET = new Int32Array(VN_SLOTS).fill(-1);
const VN_A = new Float64Array(VN_SLOTS);
const VN_B = new Float64Array(VN_SLOTS);

function velocityNoise(h, observerIdx, targetIdx, sampleTick, axis) {
  const bucket = Math.floor(sampleTick / NOISE_BUCKET_TICKS);
  let f = sampleTick / NOISE_BUCKET_TICKS - bucket;
  f = f * f * (3 - 2 * f);
  const pair = observerIdx * 64 + targetIdx + axis * 4096;
  if (pair >= 0 && pair < VN_SLOTS) {
    if (VN_BUCKET[pair] !== bucket || VN_SEED[pair] !== h.seed) {
      VN_BUCKET[pair] = bucket;
      VN_SEED[pair] = h.seed;
      VN_A[pair] = hashNormal(hash3(h.seed, pair, bucket));
      VN_B[pair] = hashNormal(hash3(h.seed, pair, bucket + 1));
    }
    const a0 = VN_A[pair];
    return a0 + (VN_B[pair] - a0) * f;
  }
  const a = hashNormal(hash3(h.seed, pair, bucket));
  const b = hashNormal(hash3(h.seed, pair, bucket + 1));
  return a + (b - a) * f;
}

/**
 * What `observerIdx` knows about `targetIdx`: the target's state one observer reaction time ago
 * (reactionTicks(observer) + extraDelayTicks, clamped to 1 tick .. oldest sample).
 * Position is exact for that past tick. An OPPONENT's velocity carries a small range-dependent, smoothly drifting
 * error scaled by the perceptionNoise param (0 = exact). Observing yourself returns your current state (age 0).
 * Fills out {x, y, vx, vy, age (s), ticks} and returns it.
 */
export function observe(world, observerIdx, targetIdx, out, extraDelayTicks) {
  const players = world.players;
  const obs = players[observerIdx];
  if (observerIdx === targetIdx && obs) {
    out.x = obs.x;
    out.y = obs.y;
    out.vx = obs.vx;
    out.vy = obs.vy;
    out.ticks = 0;
    out.age = 0;
    return out;
  }
  const h = histOf(world);
  const extra = fin(extraDelayTicks, 0);
  observeAt(world, targetIdx, reactionTicks(obs) + (extra > 0 ? Math.round(extra) : 0), out);
  const tgt = players[targetIdx];
  if (h.noise > 0 && obs && tgt && obs.team !== tgt.team) {
    const dx = out.x - obs.x;
    const dy = out.y - obs.y;
    let sigma = NOISE_BASE + NOISE_PER_YARD * Math.sqrt(dx * dx + dy * dy);
    if (sigma > NOISE_MAX) sigma = NOISE_MAX;
    sigma *= h.noise;
    const sampleTick = fin(world.tick, 0) - out.ticks;
    const pair = observerIdx * 64 + targetIdx;
    if (pair >= 0 && pair < 4096) {
      // velocityNoise() for both axes with the shared bucket / smoothstep computed once (same arithmetic per axis)
      const bucket = Math.floor(sampleTick / NOISE_BUCKET_TICKS);
      let f = sampleTick / NOISE_BUCKET_TICKS - bucket;
      f = f * f * (3 - 2 * f);
      const seed = h.seed;
      // (time moving on to the next bucket: the old upper value IS the new lower one - hash of the same triple)
      if (VN_BUCKET[pair] !== bucket || VN_SEED[pair] !== seed) {
        VN_A[pair] = VN_SEED[pair] === seed && VN_BUCKET[pair] === bucket - 1 ? VN_B[pair] : hashNormal(hash3(seed, pair, bucket));
        VN_B[pair] = hashNormal(hash3(seed, pair, bucket + 1));
        VN_BUCKET[pair] = bucket;
        VN_SEED[pair] = seed;
      }
      const pairY = pair + 4096;
      if (VN_BUCKET[pairY] !== bucket || VN_SEED[pairY] !== seed) {
        VN_A[pairY] = VN_SEED[pairY] === seed && VN_BUCKET[pairY] === bucket - 1 ? VN_B[pairY] : hashNormal(hash3(seed, pairY, bucket));
        VN_B[pairY] = hashNormal(hash3(seed, pairY, bucket + 1));
        VN_BUCKET[pairY] = bucket;
        VN_SEED[pairY] = seed;
      }
      const ax = VN_A[pair];
      const ay = VN_A[pairY];
      out.vx += sigma * (ax + (VN_B[pair] - ax) * f);
      out.vy += sigma * (ay + (VN_B[pairY] - ay) * f);
    } else {
      out.vx += sigma * velocityNoise(h, observerIdx, targetIdx, sampleTick, 0);
      out.vy += sigma * velocityNoise(h, observerIdx, targetIdx, sampleTick, 1);
    }
  }
  return out;
}

// One observer's observations of the current tick, kept so that the same question asked again in the same tick is not
// recomputed (the quarterback looks at all eleven defenders in updateVision, and his evaluation then asks for the
// same defenders again several times). A remembered answer is used only while everything observe() reads is unchanged:
// same history object and no sample written since (h.ver), same world.tick, same observer at the same spot with the
// same reaction time, same noise settings. Anything else recomputes. Not information: it is observe()'s own output.
const OM_N = 64;
const OM_OK = new Uint8Array(OM_N);
const OM_X = new Float64Array(OM_N);
const OM_Y = new Float64Array(OM_N);
const OM_VX = new Float64Array(OM_N);
const OM_VY = new Float64Array(OM_N);
const OM_AGE = new Float64Array(OM_N);
const OM_TICKS = new Int32Array(OM_N); // whole ticks (kept an integer, like observeAt writes it)
const OM = { h: null, ver: -1, tick: -1, obs: -1, ox: 0, oy: 0, rt: 0, noise: 0, seed: 0 };

/**
 * observe(world, observerIdx, targetIdx, out) with no extra delay, bit for bit - remembered for the rest of the tick
 * (see above). For a brain that asks about the same targets several times per tick.
 */
export function observeMemo(world, observerIdx, targetIdx, out) {
  const obs = world.players[observerIdx];
  const h = world.hist;
  if (!h || !obs || !obs.d || observerIdx === targetIdx || !(targetIdx >= 0 && targetIdx < OM_N)) {
    return observe(world, observerIdx, targetIdx, out);
  }
  const rt = obs.d.reactionTime;
  const m = OM;
  if (m.h !== h || m.ver !== h.ver || m.tick !== world.tick || m.obs !== observerIdx || m.ox !== obs.x || m.oy !== obs.y
    || m.rt !== rt || m.noise !== h.noise || m.seed !== h.seed) {
    m.h = h;
    m.ver = h.ver;
    m.tick = world.tick;
    m.obs = observerIdx;
    m.ox = obs.x;
    m.oy = obs.y;
    m.rt = rt;
    m.noise = h.noise;
    m.seed = h.seed;
    OM_OK.fill(0);
  }
  if (OM_OK[targetIdx] === 1) {
    out.x = OM_X[targetIdx];
    out.y = OM_Y[targetIdx];
    out.vx = OM_VX[targetIdx];
    out.vy = OM_VY[targetIdx];
    out.ticks = OM_TICKS[targetIdx];
    out.age = OM_AGE[targetIdx];
    return out;
  }
  observe(world, observerIdx, targetIdx, out);
  // (a key holding NaN never matches itself, so a broken observer is simply recomputed every time)
  OM_X[targetIdx] = out.x;
  OM_Y[targetIdx] = out.y;
  OM_VX[targetIdx] = out.vx;
  OM_VY[targetIdx] = out.vy;
  OM_TICKS[targetIdx] = out.ticks;
  OM_AGE[targetIdx] = out.age;
  OM_OK[targetIdx] = 1;
  return out;
}

/**
 * Linear projection of an observation `seconds` ahead: where the observer BELIEVES the target is (or will be),
 * given stale data. Pass obs.age to estimate "now". `out` may be the same object as `obs`.
 */
export function extrapolate(obs, seconds, out) {
  const t = fin(seconds, 0);
  const x = obs.x + obs.vx * t;
  const y = obs.y + obs.vy * t;
  const vx = obs.vx;
  const vy = obs.vy;
  out.x = x;
  out.y = y;
  out.vx = vx;
  out.vy = vy;
  out.age = obs.age;
  if (obs.ticks !== undefined) out.ticks = obs.ticks;
  return out;
}

/** True when point (x, y) lies within `halfAngle` of `facingAngle` as seen from observer {x, y}. */
export function inVisionCone(observer, facingAngle, halfAngle, x, y) {
  const dx = x - observer.x;
  const dy = y - observer.y;
  if (dx * dx + dy * dy < 1e-12) return true;
  if (halfAngle >= PI) return true;
  let d = Math.atan2(dy, dx) - facingAngle;
  d = d % (2 * PI);
  if (d > PI) d -= 2 * PI;
  else if (d < -PI) d += 2 * PI;
  if (d < 0) d = -d;
  return d <= halfAngle;
}

/**
 * Direction (rad) the observer's eyes point. Set by brains through player.brain.lookAt:
 *   'ball'            eyes on the ball (the QB while he holds it) - zone eyes
 *   a player id / idx eyes on that player - man eyes (e.g. the receiver), 'QB' for the quarterback
 *   { x, y }          a field point
 *   absent            straight ahead (player.heading)
 */
const GAZE = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };

export function gazeAngle(world, observerIdx) {
  const p = world.players[observerIdx];
  if (!p) return 0;
  const look = p.brain ? p.brain.lookAt : undefined;
  let lx = NaN;
  let ly = NaN;
  if (look === 'ball') {
    // eyes follow the ball as he saw it one reaction time ago (he cannot track what he has not perceived yet)
    const h = histOf(world);
    const slot = slotFor(world, h, reactionTicks(p));
    const code = h.bstate[slot];
    let holder = h.bcarrier[slot];
    if (code === 3 || code === 4 || holder < 0) {
      lx = h.bx[slot];
      ly = h.by[slot];
    } else {
      lx = h.px[slot * h.np + holder];
      ly = h.py[slot * h.np + holder];
    }
  } else if (typeof look === 'number' || typeof look === 'string') {
    let idx = -1;
    if (typeof look === 'number') idx = look;
    else if (world.byId && world.byId[look] !== undefined) idx = world.byId[look];
    const t = idx >= 0 ? world.players[idx] : null;
    if (t && idx !== observerIdx) {
      if (t.team === p.team) {
        lx = t.x;
        ly = t.y;
      } else {
        observeAt(world, idx, reactionTicks(p), GAZE);
        lx = GAZE.x;
        ly = GAZE.y;
      }
    }
  } else if (look && typeof look === 'object') {
    lx = look.x;
    ly = look.y;
  }
  if (lx === lx && ly === ly) {
    const dx = lx - p.x;
    const dy = ly - p.y;
    if (dx * dx + dy * dy > 1e-9) return Math.atan2(dy, dx);
  }
  return fin(p.heading, 0);
}

const SEE = { x: 0, y: 0, vx: 0, vy: 0, age: 0, ticks: 0 };

/**
 * Can `observerIdx` currently see `targetIdx`? True when the target's reaction-delayed position lies inside the
 * observer's field of view around gazeAngle(). halfAngle: optional override, else player.brain.fovHalfAngle, else
 * DEFAULT_FOV_HALF_ANGLE. A zone defender with eyes on the QB does not see a receiver running behind him.
 */
export function canSee(world, observerIdx, targetIdx, halfAngle) {
  if (observerIdx === targetIdx) return true;
  const p = world.players[observerIdx];
  if (!p) return false;
  let half = halfAngle;
  if (!(half > 0)) half = p.brain && p.brain.fovHalfAngle > 0 ? p.brain.fovHalfAngle : DEFAULT_FOV_HALF_ANGLE;
  observeAt(world, targetIdx, reactionTicks(p), SEE);
  return inVisionCone(p, gazeAngle(world, observerIdx), half, SEE.x, SEE.y);
}

/**
 * observe() plus the visibility test in one call. Fills `out` either way and returns true when the target is in view.
 */
export function perceive(world, observerIdx, targetIdx, out, extraDelayTicks, halfAngle) {
  observe(world, observerIdx, targetIdx, out, extraDelayTicks);
  if (observerIdx === targetIdx) return true;
  const p = world.players[observerIdx];
  if (!p) return false;
  let half = halfAngle;
  if (!(half > 0)) half = p.brain && p.brain.fovHalfAngle > 0 ? p.brain.fovHalfAngle : DEFAULT_FOV_HALF_ANGLE;
  return inVisionCone(p, gazeAngle(world, observerIdx), half, out.x, out.y);
}

// ---------------------------------------------------------------------------------------------------------------------
// Public events
// ---------------------------------------------------------------------------------------------------------------------

/** Ticks since the snap (negative before it). The snap is a public event everyone sees. */
export function ticksSinceSnap(world) {
  return fin(world.tick, 0) - fin(world.snapTick, 0);
}

/** True once the ball has left the passer's hand (ground truth; see releasePerceived for a reaction-delayed view). */
export function ballReleased(world) {
  const b = world.ball;
  if (!b) return false;
  return b.state === 'air' || (b.throw !== null && b.throw !== undefined);
}

/** True once `observerIdx` has had his reaction time to register the release. */
export function releasePerceived(world, observerIdx) {
  const b = world.ball;
  if (!b) return false;
  const p = world.players[observerIdx];
  const th = b.throw;
  if (th && typeof th.tick === 'number') return fin(world.tick, 0) - th.tick >= reactionTicks(p);
  const h = histOf(world);
  const slot = slotFor(world, h, reactionTicks(p));
  return h.bstate[slot] === 3;
}

/**
 * What `observerIdx` knows about the ball, one reaction time (+ extraDelayTicks) ago.
 *   In the air / loose at that moment: out.released = true and x, y, z, vx, vy, vz are the ball's (delayed) flight state.
 *   Otherwise: out.released = false; x, y are the holder's position (the QB before the throw), z the ball height,
 *   vx, vy the holder's velocity, and lookX / lookY the QB's public shoulder / eye point (world.qb.lookX / lookY)
 *   at that moment. Nothing about the intended target is exposed.
 * Fills out {x, y, z, vx, vy, vz, released, state, holder, lookX, lookY, age, ticks} and returns it.
 */
export function ballObservation(world, observerIdx, out, extraDelayTicks) {
  const h = histOf(world);
  const p = world.players[observerIdx];
  const extra = fin(extraDelayTicks, 0);
  const slot = slotFor(world, h, reactionTicks(p) + (extra > 0 ? Math.round(extra) : 0));
  const code = h.bstate[slot];
  const flying = code === 3 || code === 4;
  out.state = BALL_STATES[code];
  out.released = flying;
  out.lookX = h.lookX[slot];
  out.lookY = h.lookY[slot];
  out.ticks = DELAY[0];
  out.age = DELAY[0] * DT;
  out.z = h.bz[slot];
  if (flying) {
    out.holder = -1;
    out.x = h.bx[slot];
    out.y = h.by[slot];
    out.vx = h.bvx[slot];
    out.vy = h.bvy[slot];
    out.vz = h.bvz[slot];
    return out;
  }
  let holder = h.bcarrier[slot];
  if (holder < 0 && code !== 5) holder = h.qbIdx;
  out.holder = holder;
  out.vz = 0;
  if (holder >= 0) {
    const k = slot * h.np + holder;
    out.x = h.px[k];
    out.y = h.py[k];
    out.vx = h.pvx[k];
    out.vy = h.pvy[k];
  } else {
    out.x = h.bx[slot];
    out.y = h.by[slot];
    out.vx = 0;
    out.vy = 0;
  }
  return out;
}
