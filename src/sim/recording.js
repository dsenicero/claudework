// Recording: compact per-tick snapshots for frame-accurate replay (docs/ARCHITECTURE.md section 8).
//
//   createRecorder(world, mode)   mode 'full' (a Frame per tick) | 'light' (no frames: events + result only)
//   capture(world)                engine step 9: append this tick's Frame
//   finalize(world)               -> Recording (plain JSON: JSON.parse(JSON.stringify(rec)) deep-equals rec)
//   frameAt / interpolateFrame    replay helpers; they only READ the recording (it may be deep-frozen)
//   serialize / deserialize       string round trip
//
// Frame layout (all numbers rounded to 1e-3):
//   { t        seconds since the snap of this tick (negative pre-snap),
//     tick     world.tick this frame was captured at; frames[i].tick === i,
//     phase    world.phase after this tick,
//     p        flat array, meta.stride (7) numbers per player in world order:
//              x, y, vx, vy, heading, stateCode (index into meta.states), engagedWith (player idx or -1),
//     ball     [x, y, z, stateCode (index into meta.ballStates), carrierIdx],
//     qb       { readId, lookX, lookY, cone (vision half-angle, rad), pressure (0..1), pocketTime (s) },
//     asg?     { [playerId]: Assignment } only for players whose assignment object changed this tick,
//     m        metrics copied from world.metrics (see METRIC_FIELDS):
//              { sep, nd, lane, win: one entry per meta.receiverIdx; rush: one entry per defender (idx 11..21); qp } }
//
// This module imports only core/constants.js.

import { DT, OFFENSE_COUNT } from '../core/constants.js';

export const RECORDING_VERSION = 1;

/** Numbers stored per player in Frame.p, in order. */
export const FRAME_FIELDS = Object.freeze(['x', 'y', 'vx', 'vy', 'heading', 'state', 'engagedWith']);
export const FRAME_STRIDE = FRAME_FIELDS.length;

/** Ball state table (Frame.ball[3] is an index into it); also stored as meta.ballStates. */
export const BALL_STATE_TABLE = Object.freeze(['dead_presnap', 'snap', 'held', 'air', 'loose', 'dead']);

/**
 * Frame.m fields and the world.metrics array each is copied from.
 *   sep   metrics.separation[idx]          yards from the receiver to the nearest defender (-1 = not measured)
 *   nd    metrics.nearestDefenderIdx[idx]  that defender's player idx (-1 = none)
 *   lane  metrics.laneBlocked[idx]         1 when the QB judges the throwing lane to this receiver obstructed
 *   win   metrics.windowScore[idx]         0..1 openness of the window as the QB judges it
 *   rush  metrics.rusherDist[idx]          yards from each defender (idx 11..21) to the QB while he rushes (-1 otherwise)
 *   qp    metrics.qbPressure               0..1
 */
export const METRIC_FIELDS = Object.freeze({
  sep: 'separation', nd: 'nearestDefenderIdx', lane: 'laneBlocked', win: 'windowScore', rush: 'rusherDist', qp: 'qbPressure',
});

function r3(v) {
  return Math.round(v * 1000) / 1000 || 0; // also folds NaN and -0 to 0
}

function cloneJson(v) {
  if (v === null || v === undefined) return null;
  const t = typeof v;
  if (t === 'number') return Number.isFinite(v) ? v : null;
  if (t === 'string' || t === 'boolean') return v;
  if (t !== 'object') return null;
  if (Array.isArray(v)) {
    const out = new Array(v.length);
    for (let i = 0; i < v.length; i++) out[i] = cloneJson(v[i]);
    return out;
  }
  const out = {};
  const keys = Object.keys(v);
  for (let i = 0; i < keys.length; i++) {
    const c = v[keys[i]];
    if (c !== undefined && typeof c !== 'function') out[keys[i]] = cloneJson(c);
  }
  return out;
}

function ballCode(state) {
  const i = BALL_STATE_TABLE.indexOf(state);
  return i < 0 ? 0 : i;
}

function buildStatics(world) {
  const players = [];
  const routes = {};
  const assignments = {};
  const motions = {};
  for (let i = 0; i < world.players.length; i++) {
    const p = world.players[i];
    players.push({ id: p.id, team: p.team, pos: p.pos, label: p.label === undefined ? p.id : p.label, num: p.num === undefined ? null : p.num, name: p.name === undefined ? null : p.name });
    if (p.route && Array.isArray(p.route.points)) {
      const pts = [{ x: r3(p.homeX), y: r3(p.homeY) }];
      for (let k = 0; k < p.route.points.length; k++) {
        pts.push({ x: r3(p.homeX + p.route.points[k].dx), y: r3(p.homeY + p.route.points[k].dy) });
      }
      routes[p.id] = { name: p.route.name === undefined ? null : p.route.name, role: p.role, points: pts };
    }
    if (p.motion && Array.isArray(p.motion.points)) {
      const pts = [{ x: r3(p.x), y: r3(p.y) }];
      for (let k = 0; k < p.motion.points.length; k++) {
        pts.push({ x: r3(world.losX + p.motion.points[k].dx), y: r3(world.ballY + p.motion.points[k].dy) });
      }
      motions[p.id] = { type: p.motion.type === undefined ? null : p.motion.type, points: pts };
    }
    if (p.team === 'D') assignments[p.id] = cloneJson(p.assignment);
  }
  return { players, routes, assignments, motions };
}

/**
 * Create the recorder stored on world.recorder. mode: 'full' | 'light'. Statics (player cards, route paths in the
 * field frame, the defense's initial assignments) are snapshotted now, before anything moves.
 */
export function createRecorder(world, mode) {
  const m = mode === 'light' ? 'light' : 'full';
  const rec = {
    mode: m,
    frames: [],
    states: [],
    stateIdx: Object.create(null),
    lastAsg: [],
    receiverIdx: world.eligible ? world.eligible.slice() : [],
    statics: buildStatics(world),
  };
  for (let i = 0; i < world.players.length; i++) rec.lastAsg.push(world.players[i].assignment);
  return rec;
}

function stateCode(rec, state) {
  const key = typeof state === 'string' ? state : String(state);
  let c = rec.stateIdx[key];
  if (c === undefined) {
    c = rec.states.length;
    rec.states.push(key);
    rec.stateIdx[key] = c;
  }
  return c;
}

function readIdOf(world) {
  const q = world.qb;
  if (!q) return null;
  if (typeof q.readId === 'string') return q.readId;
  const prog = world.play && world.play.offense && world.play.offense.qb ? world.play.offense.qb.progression : null;
  const e = Array.isArray(prog) ? prog[q.readIdx] : null;
  return e && typeof e.targetId === 'string' ? e.targetId : null;
}

/**
 * Append the Frame for the current tick (engine step 9). No-op without a recorder or in 'light' mode.
 * Assignment changes are detected by object identity: a brain that changes a defender's assignment must assign a
 * NEW object to player.assignment.
 */
export function capture(world) {
  const rec = world.recorder;
  if (!rec || rec.mode !== 'full') return;
  const players = world.players;
  const n = players.length;
  const p = new Array(n * FRAME_STRIDE);
  let asg = null;
  for (let i = 0, k = 0; i < n; i++, k += FRAME_STRIDE) {
    const pl = players[i];
    p[k] = r3(pl.x);
    p[k + 1] = r3(pl.y);
    p[k + 2] = r3(pl.vx);
    p[k + 3] = r3(pl.vy);
    p[k + 4] = r3(pl.heading);
    p[k + 5] = stateCode(rec, pl.state);
    p[k + 6] = pl.engagedWith >= 0 ? pl.engagedWith : -1;
    if (pl.assignment !== rec.lastAsg[i]) {
      rec.lastAsg[i] = pl.assignment;
      if (asg === null) asg = {};
      asg[pl.id] = cloneJson(pl.assignment);
    }
  }
  const b = world.ball;
  const q = world.qb;
  const frame = {
    t: r3((world.tick - world.snapTick) * DT),
    tick: world.tick,
    phase: world.phase,
    p,
    ball: [r3(b.x), r3(b.y), r3(b.z), ballCode(b.state), b.carrier >= 0 ? b.carrier : -1],
    qb: {
      readId: readIdOf(world),
      lookX: r3(q.lookX),
      lookY: r3(q.lookY),
      cone: r3(q.visionHalfAngle),
      pressure: r3(q.pressure),
      pocketTime: r3(q.pocketTime),
    },
  };
  if (asg !== null) frame.asg = asg;
  const mt = world.metrics;
  if (mt) {
    const ri = rec.receiverIdx;
    const sep = new Array(ri.length);
    const nd = new Array(ri.length);
    const lane = new Array(ri.length);
    const win = new Array(ri.length);
    for (let j = 0; j < ri.length; j++) {
      const idx = ri[j];
      sep[j] = r3(mt.separation[idx]);
      nd[j] = mt.nearestDefenderIdx[idx] >= 0 ? mt.nearestDefenderIdx[idx] : -1;
      lane[j] = mt.laneBlocked[idx] ? 1 : 0;
      win[j] = r3(mt.windowScore[idx]);
    }
    const rush = new Array(n - OFFENSE_COUNT);
    for (let i = OFFENSE_COUNT; i < n; i++) rush[i - OFFENSE_COUNT] = r3(mt.rusherDist[i]);
    frame.m = { sep, nd, lane, win, rush, qp: r3(mt.qbPressure) };
  }
  rec.frames.push(frame);
}

/**
 * Build the Recording from the recorder and the world's events / result. May be called at any time (a partial
 * recording of a play in progress is valid); the frames array and the events are shared with the world, so call it
 * once the play is dead if the recording is going to be kept.
 * Recording = { meta, frames, events, result, statics: { players, routes, assignments, motions } }
 */
export function finalize(world) {
  const rec = world.recorder;
  if (!rec) return null;
  const ids = [];
  for (let i = 0; i < world.players.length; i++) ids.push(world.players[i].id);
  return {
    meta: {
      version: RECORDING_VERSION,
      mode: rec.mode,
      seed: world.seed,
      ticks: world.tick,
      snapTick: world.snapTick,
      dt: DT,
      playerIds: ids,
      losX: world.losX,
      ballY: world.ballY,
      firstDownX: world.firstDownX,
      stride: FRAME_STRIDE,
      fields: FRAME_FIELDS.slice(),
      states: rec.states.slice(),
      ballStates: BALL_STATE_TABLE.slice(),
      receiverIdx: rec.receiverIdx.slice(),
      playId: world.play && typeof world.play.id === 'string' ? world.play.id : null,
      playName: world.play && typeof world.play.name === 'string' ? world.play.name : null,
    },
    frames: rec.frames,
    events: world.events,
    result: world.result,
    statics: rec.statics,
  };
}

/** Number of frames. */
export function frameCount(recording) {
  return recording && Array.isArray(recording.frames) ? recording.frames.length : 0;
}

/** Frame index (float) for a time in seconds since the snap. */
export function tickAtTime(recording, seconds) {
  return recording.meta.snapTick + seconds / recording.meta.dt;
}

/**
 * The stored Frame for a tick (rounded and clamped to the recording), or null when there are no frames.
 * The returned object IS the recording's frame: treat it as read-only.
 */
export function frameAt(recording, tick) {
  const n = frameCount(recording);
  if (n === 0) return null;
  let i = Math.round(Number.isFinite(tick) ? tick : 0);
  if (i < 0) i = 0;
  else if (i > n - 1) i = n - 1;
  return recording.frames[i];
}

/** State name for a player state code. */
export function stateName(recording, code) {
  const s = recording.meta.states[code];
  return s === undefined ? 'unknown' : s;
}

/** Ball state name for a ball state code. */
export function ballStateName(recording, code) {
  const s = recording.meta.ballStates[code];
  return s === undefined ? 'dead' : s;
}

/**
 * Decode one player from a Frame (stored or interpolated) into `out`:
 * { idx, id, x, y, vx, vy, heading, state, engagedWith }.
 */
export function playerAt(recording, frame, idx, out) {
  const o = out || {};
  const stride = recording.meta.stride;
  const k = idx * stride;
  const p = frame.p;
  o.idx = idx;
  o.id = recording.meta.playerIds[idx];
  o.x = p[k];
  o.y = p[k + 1];
  o.vx = p[k + 2];
  o.vy = p[k + 3];
  o.heading = p[k + 4];
  o.state = stateName(recording, p[k + 5]);
  o.engagedWith = p[k + 6];
  return o;
}

function lerpAngle(a, b, t) {
  let d = b - a;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return a + d * t;
}

/**
 * Display frame at a fractional tick `tFloat` (frame index; clamped to the recording), for smooth playback at any
 * speed. Positions, velocities, the ball and the QB look point are linearly interpolated between the two
 * neighbouring frames (heading along the shortest arc); discrete values (phase, state codes, engagedWith, ball
 * state, readId, metrics) come from the EARLIER frame. Writes into `out` (reused between calls: out.p and out.ball
 * are overwritten in place) and returns it; never touches the recording.
 * out = { t, tick, index, alpha, phase, p, ball, qb: { readId, lookX, lookY, cone, pressure, pocketTime }, m }
 * (out.m is the earlier frame's metrics object itself: read-only.)
 */
export function interpolateFrame(recording, tFloat, out) {
  const o = out || {};
  const n = frameCount(recording);
  if (n === 0) return null;
  let tf = Number.isFinite(tFloat) ? tFloat : 0;
  if (tf < 0) tf = 0;
  else if (tf > n - 1) tf = n - 1;
  const i0 = Math.floor(tf);
  const i1 = i0 + 1 < n ? i0 + 1 : i0;
  const a = tf - i0;
  const f0 = recording.frames[i0];
  const f1 = recording.frames[i1];
  const stride = recording.meta.stride;
  const len = f0.p.length;
  let p = o.p;
  if (!Array.isArray(p) || Object.isFrozen(p)) p = o.p = new Array(len);
  if (p.length !== len) p.length = len;
  const p0 = f0.p;
  const p1 = f1.p;
  for (let k = 0; k < len; k += stride) {
    p[k] = p0[k] + (p1[k] - p0[k]) * a;
    p[k + 1] = p0[k + 1] + (p1[k + 1] - p0[k + 1]) * a;
    p[k + 2] = p0[k + 2] + (p1[k + 2] - p0[k + 2]) * a;
    p[k + 3] = p0[k + 3] + (p1[k + 3] - p0[k + 3]) * a;
    p[k + 4] = lerpAngle(p0[k + 4], p1[k + 4], a);
    p[k + 5] = p0[k + 5];
    p[k + 6] = p0[k + 6];
  }
  let ball = o.ball;
  if (!Array.isArray(ball) || Object.isFrozen(ball)) ball = o.ball = [0, 0, 0, 0, -1];
  const b0 = f0.ball;
  const b1 = f1.ball;
  ball[0] = b0[0] + (b1[0] - b0[0]) * a;
  ball[1] = b0[1] + (b1[1] - b0[1]) * a;
  ball[2] = b0[2] + (b1[2] - b0[2]) * a;
  ball[3] = b0[3];
  ball[4] = b0[4];
  let qb = o.qb;
  if (!qb || typeof qb !== 'object' || Object.isFrozen(qb)) qb = o.qb = {};
  const q0 = f0.qb;
  const q1 = f1.qb;
  qb.readId = q0.readId;
  qb.lookX = q0.lookX + (q1.lookX - q0.lookX) * a;
  qb.lookY = q0.lookY + (q1.lookY - q0.lookY) * a;
  qb.cone = q0.cone;
  qb.pressure = q0.pressure + (q1.pressure - q0.pressure) * a;
  qb.pocketTime = q0.pocketTime + (q1.pocketTime - q0.pocketTime) * a;
  o.t = f0.t + (f1.t - f0.t) * a;
  o.tick = tf;
  o.index = i0;
  o.alpha = a;
  o.phase = f0.phase;
  o.m = f0.m === undefined ? null : f0.m;
  return o;
}

/**
 * Every defender's assignment as of `tick`: the initial statics.assignments with all Frame.asg changes up to and
 * including that frame applied. Returns a new { [playerId]: Assignment } map (the Assignment objects are the
 * recording's own: read-only).
 */
export function assignmentsAt(recording, tick) {
  const out = {};
  const init = recording.statics && recording.statics.assignments ? recording.statics.assignments : {};
  const keys = Object.keys(init);
  for (let i = 0; i < keys.length; i++) out[keys[i]] = init[keys[i]];
  const n = frameCount(recording);
  let last = Math.floor(Number.isFinite(tick) ? tick : 0);
  if (last > n - 1) last = n - 1;
  for (let i = 0; i <= last; i++) {
    const asg = recording.frames[i].asg;
    if (!asg) continue;
    const ks = Object.keys(asg);
    for (let j = 0; j < ks.length; j++) out[ks[j]] = asg[ks[j]];
  }
  return out;
}

/** Events with tick <= `tick` (new array of the recording's own event objects, in order). */
export function eventsUpTo(recording, tick) {
  const out = [];
  const ev = recording.events || [];
  for (let i = 0; i < ev.length; i++) if (ev[i].tick <= tick) out.push(ev[i]);
  return out;
}

/** Recording -> JSON string. */
export function serialize(recording) {
  return JSON.stringify(recording);
}

/** JSON string (or already-parsed object) -> Recording. Throws on a shape this version cannot play back. */
export function deserialize(json) {
  const rec = typeof json === 'string' ? JSON.parse(json) : json;
  if (!rec || typeof rec !== 'object' || !rec.meta || !Array.isArray(rec.frames)) throw new Error('deserialize: not a recording');
  if (rec.meta.version !== RECORDING_VERSION) throw new Error(`deserialize: unsupported recording version ${rec.meta.version}`);
  if (rec.meta.stride !== FRAME_STRIDE || !Array.isArray(rec.meta.playerIds) || !Array.isArray(rec.meta.states)) {
    throw new Error('deserialize: recording meta is incomplete');
  }
  const want = rec.meta.playerIds.length * rec.meta.stride;
  for (let i = 0; i < rec.frames.length; i++) {
    const f = rec.frames[i];
    if (!f || !Array.isArray(f.p) || f.p.length !== want || !Array.isArray(f.ball)) throw new Error(`deserialize: frame ${i} is malformed`);
  }
  if (!Array.isArray(rec.events)) rec.events = [];
  if (rec.result === undefined) rec.result = null;
  return rec;
}
