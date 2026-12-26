// GRIDIRON LAB - the display frame every drawing function reads (view.frame). No DOM dependency.
//
//   frame = {
//     source: 'design' | 'replay',
//     t (seconds since the snap), tick (float frame index), index (integer frame), phase,
//     players: [22 x { idx, id, team:'O'|'D', pos, label, num, name, x, y, vx, vy, speed, heading, state, engagedWith }],
//     ball: { x, y, z, state, carrier (player idx or -1), heading (direction of travel, rad) },
//     qb: { readId, lookX, lookY, cone, pressure, pocketTime } | null,
//     m: per-tick metrics of the recording (read-only) | null
//   }
//
// The frame and its player objects are REUSED between draws: read them, never keep or mutate them.
// designFrame() lines everyone up from the PlayConfig; replayFrame() decodes an interpolated recording frame.
// Neither touches the play or the recording.

import { interpolateFrame, frameCount } from '../../sim/recording.js';

function blankPlayer(idx) {
  return { idx, id: '', team: 'O', pos: '', label: '', num: null, name: '', x: 0, y: 0, vx: 0, vy: 0, speed: 0, heading: 0, state: 'stance', engagedWith: -1 };
}

/** Allocate an empty frame (players are filled by designFrame / replayFrame). */
export function createFrame() {
  return {
    source: 'design', t: 0, tick: 0, index: 0, phase: 'presnap', players: [],
    ball: { x: 0, y: 0, z: 0, state: 'dead_presnap', carrier: -1, heading: 0 },
    qb: null, m: null,
    scratch: {}, // interpolateFrame's reusable output
  };
}

function ensurePlayers(frame, n) {
  while (frame.players.length < n) frame.players.push(blankPlayer(frame.players.length));
  if (frame.players.length > n) frame.players.length = n;
}

/** Pre-snap picture of a PlayConfig: offense idx 0..10, defense 11..21 (the engine's player order). */
export function designFrame(play, out) {
  const f = out || createFrame();
  const off = play.offense.players;
  const def = play.defense.players;
  const losX = play.situation.losX;
  const ballY = play.situation.ballY;
  ensurePlayers(f, off.length + def.length);
  for (let i = 0; i < off.length + def.length; i++) {
    const isOff = i < off.length;
    const src = isOff ? off[i] : def[i - off.length];
    const p = f.players[i];
    p.idx = i;
    p.id = src.id;
    p.team = isOff ? 'O' : 'D';
    p.pos = src.pos;
    p.label = src.label === undefined ? src.id : src.label;
    p.num = src.num === undefined ? null : src.num;
    p.name = src.name || '';
    p.x = losX + src.align.dx;
    p.y = ballY + src.align.dy;
    p.vx = 0;
    p.vy = 0;
    p.speed = 0;
    p.heading = isOff ? 0 : Math.PI;
    p.state = 'stance';
    p.engagedWith = -1;
  }
  f.source = 'design';
  f.t = 0;
  f.tick = 0;
  f.index = 0;
  f.phase = 'presnap';
  f.ball.x = losX;
  f.ball.y = ballY;
  f.ball.z = 0;
  f.ball.state = 'dead_presnap';
  f.ball.carrier = -1;
  f.ball.heading = 0;
  f.qb = null;
  f.m = null;
  return f;
}

/** Display frame of a recording at a fractional tick. Returns null when the recording has no frames. */
export function replayFrame(recording, tick, out) {
  const f = out || createFrame();
  const n = frameCount(recording);
  if (n === 0) return null;
  const it = interpolateFrame(recording, tick, f.scratch);
  const meta = recording.meta;
  const cards = recording.statics.players;
  const stride = meta.stride;
  const count = meta.playerIds.length;
  ensurePlayers(f, count);
  const p = it.p;
  for (let i = 0, k = 0; i < count; i++, k += stride) {
    const pl = f.players[i];
    const card = cards[i];
    pl.idx = i;
    pl.id = meta.playerIds[i];
    pl.team = card.team;
    pl.pos = card.pos;
    pl.label = card.label === null || card.label === undefined ? pl.id : card.label;
    pl.num = card.num;
    pl.name = card.name || '';
    pl.x = p[k];
    pl.y = p[k + 1];
    pl.vx = p[k + 2];
    pl.vy = p[k + 3];
    pl.speed = Math.sqrt(pl.vx * pl.vx + pl.vy * pl.vy);
    pl.heading = p[k + 4];
    pl.state = meta.states[p[k + 5]] || 'unknown';
    pl.engagedWith = p[k + 6];
  }
  f.source = 'replay';
  f.t = it.t;
  f.tick = it.tick;
  f.index = it.index;
  f.phase = it.phase;
  const b = f.ball;
  b.x = it.ball[0];
  b.y = it.ball[1];
  b.z = it.ball[2];
  b.state = meta.ballStates[it.ball[3]] || 'dead';
  b.carrier = it.ball[4];
  // Direction of travel from the neighbouring stored frames (keeps the last heading while the ball is still).
  const i0 = it.index;
  const i1 = i0 + 1 < n ? i0 + 1 : i0;
  const b0 = recording.frames[i0 > 0 && i1 === i0 ? i0 - 1 : i0].ball;
  const b1 = recording.frames[i1].ball;
  const ddx = b1[0] - b0[0];
  const ddy = b1[1] - b0[1];
  if (ddx * ddx + ddy * ddy > 1e-6) b.heading = Math.atan2(ddy, ddx);
  f.qb = it.qb;
  f.m = it.m;
  return f;
}

/** Player of a frame by id (linear scan over 22 entries), or null. */
export function framePlayer(frame, id) {
  const list = frame.players;
  for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
  return null;
}

/**
 * Tracks every defender's assignment through a recording without rescanning it each frame:
 * const t = createAssignmentTracker(); t.at(recording, tick) -> { [defId]: Assignment } (read-only, reused).
 */
export function createAssignmentTracker() {
  let rec = null;
  let changeTicks = [];
  let applied = -1; // number of change frames folded into `map`
  let map = {};
  function reset(recording) {
    rec = recording;
    changeTicks = [];
    for (let i = 0; i < recording.frames.length; i++) if (recording.frames[i].asg) changeTicks.push(i);
    applied = -1;
  }
  return {
    at(recording, tick) {
      if (recording !== rec) reset(recording);
      const last = Math.floor(tick);
      let want = 0;
      while (want < changeTicks.length && changeTicks[want] <= last) want++;
      if (want === applied) return map;
      map = {};
      const init = recording.statics && recording.statics.assignments ? recording.statics.assignments : {};
      const keys = Object.keys(init);
      for (let i = 0; i < keys.length; i++) map[keys[i]] = init[keys[i]];
      for (let c = 0; c < want; c++) {
        const asg = recording.frames[changeTicks[c]].asg;
        const ks = Object.keys(asg);
        for (let j = 0; j < ks.length; j++) map[ks[j]] = asg[ks[j]];
      }
      applied = want;
      return map;
    },
  };
}

/** { [defId]: Assignment } of a PlayConfig (design mode). */
export function playAssignments(play) {
  const out = {};
  const def = play.defense.players;
  for (let i = 0; i < def.length; i++) out[def[i].id] = def[i].assignment;
  return out;
}
