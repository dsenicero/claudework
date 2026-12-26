// GRIDIRON LAB - developer diagnostics model (pure, no DOM, deterministic).
//
// Everything here READS a finished recording / event list, or builds a fresh world from a PlayConfig + seed to read
// the numbers the engine derived for it. Nothing steps a world that the app is showing and nothing writes to a
// recording (they are deep-frozen by the store anyway).
//
//   hashString / recordingHash     FNV-1a fingerprints used by the determinism check
//   describeAssignment             'Zone: deep third L' / 'Man on Z (off, outside)' / 'Rush B gap R'
//   playerRows / designPlayerRows  one row per player at a replay tick (state, assignment, speed, engagement)
//   stateTransitions               every change of a player's brain state through the play
//   qbEvaluations                  the quarterback's scored evaluations (one per decision event that carries scores)
//   candidateScoresAt              the per-receiver numbers the QB model published at a tick
//   perceptionDelays               reaction / recognition delays of all 22 players as applied to THIS play and seed

import { createWorld } from '../sim/engine.js';
import { frameAt, frameCount, playerAt, assignmentsAt } from '../sim/recording.js';
import { reactionTicks } from '../sim/perception.js';
import { DT, OFFENSE_COUNT } from '../core/constants.js';
import { clonePlay } from '../offense/playbuilder.js';

// ---------------------------------------------------------------------------------------------------------------
// Fingerprints
// ---------------------------------------------------------------------------------------------------------------

/** 32-bit FNV-1a of a string, as 8 hex digits. */
export function hashString(str) {
  let h = 0x811c9dc5;
  const s = String(str);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Fingerprint of a whole recording (frames, events, result, meta): equal hashes <=> byte-identical telemetry. */
export function recordingHash(recording) {
  return hashString(JSON.stringify(recording));
}

// ---------------------------------------------------------------------------------------------------------------
// Assignments in words
// ---------------------------------------------------------------------------------------------------------------

function words(id) {
  return String(id === null || id === undefined ? '' : id).replace(/_/g, ' ');
}

/** Plain-English one-liner for a defensive Assignment object. */
export function describeAssignment(a) {
  if (!a || typeof a !== 'object') return 'None';
  switch (a.type) {
    case 'rush':
      return `Rush ${words(a.lane)}${a.contain ? ' (contain)' : ''}${a.delay > 0 ? `, delayed ${a.delay}s` : ''}`;
    case 'blitz':
      return `${a.sim ? 'Simulated pressure' : 'Blitz'} ${words(a.lane)}${a.delay > 0 ? `, delayed ${a.delay}s` : ''}`;
    case 'man':
      return `Man on ${a.targetId}${a.technique ? ` (${a.technique}${a.leverage ? `, ${a.leverage}` : ''})` : ''}`;
    case 'zone':
      return `Zone: ${words(a.zone)}`;
    case 'match':
      return `Match: ${words(a.rule)}${a.side ? ` ${a.side}` : ''}`;
    case 'spy':
      return `Spy ${a.targetId || 'QB'}`;
    case 'double':
      return `Double ${a.targetId}${a.role ? ` (${a.role})` : ''}`;
    default:
      return words(a.type) || 'None';
  }
}

/** Plain-English one-liner for an offensive player's job from the PlayConfig. */
export function describeOffenseJob(player) {
  if (!player) return '';
  if (player.role === 'qb' || player.pos === 'QB') return 'Quarterback';
  if (player.role === 'route') return `Route: ${player.route && player.route.name ? words(player.route.name) : 'custom'}`;
  if (player.role === 'check_release') {
    const name = player.route && player.route.name && player.route.name !== 'check_release' ? words(player.route.name) : '';
    return `Check the rush, then release${name ? `: ${name}` : ''}`;
  }
  if (player.role === 'block') return player.block && player.block.rule === 'man' && player.block.targetId ? `Block ${player.block.targetId}` : 'Pass protect';
  return words(player.role);
}

function offenseJobs(play) {
  const out = {};
  const list = play && play.offense && Array.isArray(play.offense.players) ? play.offense.players : [];
  for (let i = 0; i < list.length; i++) out[list[i].id] = describeOffenseJob(list[i]);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Per-player rows
// ---------------------------------------------------------------------------------------------------------------

/**
 * One row per player at replay tick `tick` (rounded to the stored frame):
 * { idx, id, team, pos, state (the brain's state machine state), job (assignment in words; follows mid-play changes
 *   for defenders), speed (yd/s), engagedWith (player id or '') }.
 * `play` is the PlayConfig that was simulated (for the offense's jobs); it may be omitted.
 */
export function playerRows(recording, tick, play) {
  const frame = frameAt(recording, tick);
  if (!frame) return [];
  const statics = recording.statics.players;
  const asg = assignmentsAt(recording, Math.round(tick));
  const jobs = offenseJobs(play);
  const routes = recording.statics.routes || {};
  const out = [];
  const tmp = {};
  for (let i = 0; i < statics.length; i++) {
    const s = statics[i];
    const p = playerAt(recording, frame, i, tmp);
    let job;
    if (s.team === 'D') job = describeAssignment(asg[s.id]);
    else if (jobs[s.id]) job = jobs[s.id];
    else if (routes[s.id]) job = `Route: ${routes[s.id].name ? words(routes[s.id].name) : 'custom'}`;
    else job = s.pos === 'QB' ? 'Quarterback' : 'Pass protect';
    out.push({
      idx: i,
      id: s.id,
      team: s.team,
      pos: s.pos,
      state: p.state,
      job,
      speed: Math.round(Math.hypot(p.vx, p.vy) * 10) / 10,
      engagedWith: p.engagedWith >= 0 && statics[p.engagedWith] ? statics[p.engagedWith].id : '',
    });
  }
  return out;
}

/** The same rows for a play that has not been simulated: everyone in his stance with his pre-snap job. */
export function designPlayerRows(play) {
  const out = [];
  if (!play) return out;
  const off = play.offense.players;
  const def = play.defense.players;
  for (let i = 0; i < off.length; i++) {
    out.push({ idx: i, id: off[i].id, team: 'O', pos: off[i].pos, state: 'stance', job: describeOffenseJob(off[i]), speed: 0, engagedWith: '' });
  }
  for (let i = 0; i < def.length; i++) {
    out.push({ idx: off.length + i, id: def[i].id, team: 'D', pos: def[i].pos, state: 'stance', job: describeAssignment(def[i].assignment), speed: 0, engagedWith: '' });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// State transitions
// ---------------------------------------------------------------------------------------------------------------

/**
 * Every change of a player's state through the recording, in time order:
 * [{ tick, t (s since the snap), idx, id, team, from, to }]. The first frame's states are not transitions.
 */
export function stateTransitions(recording) {
  const out = [];
  const n = frameCount(recording);
  if (n === 0) return out;
  const meta = recording.meta;
  const stride = meta.stride;
  const players = recording.statics.players;
  const count = players.length;
  const prev = new Array(count);
  const first = recording.frames[0].p;
  for (let i = 0; i < count; i++) prev[i] = first[i * stride + 5];
  for (let f = 1; f < n; f++) {
    const frame = recording.frames[f];
    const p = frame.p;
    for (let i = 0; i < count; i++) {
      const code = p[i * stride + 5];
      if (code !== prev[i]) {
        out.push({ tick: f, t: frame.t, idx: i, id: players[i].id, team: players[i].team, from: meta.states[prev[i]], to: meta.states[code] });
        prev[i] = code;
      }
    }
  }
  return out;
}

/** Number of transitions with tick <= `tick` (transitions are in tick order). */
export function transitionsUpTo(transitions, tick) {
  let lo = 0;
  let hi = transitions.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (transitions[mid].tick <= tick) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// ---------------------------------------------------------------------------------------------------------------
// Quarterback decision scores
// ---------------------------------------------------------------------------------------------------------------

const VERDICT = {
  read_reject: 'Rejected',
  read_progress: 'Moved on',
  lane_blocked: 'Lane blocked',
  window_open: 'Window open',
  window_closed: 'Window closed',
  anticipation: 'Anticipating',
  throw_commit: 'THROW',
  throwaway: 'Throw away',
};

function numOrNull(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * The quarterback's scored evaluations, one per decision event that carries the evaluation numbers:
 * [{ tick, t, type, verdict, target, score, windowScore, compProb, intRisk, deflectRisk, sep, projSep, expYards,
 *    toSticks, throwType, laneBlockerId, pressure, reasons: [string], text }].
 * These are the numbers the engine computed at that tick (event.data), not a re-evaluation.
 */
export function qbEvaluations(events) {
  const out = [];
  const list = events || [];
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    const d = e.data;
    if (e.actor !== 'QB' || !d || typeof d.score !== 'number' || !e.target) continue;
    out.push({
      tick: e.tick,
      t: e.t,
      type: e.type,
      verdict: VERDICT[e.type] || words(e.type),
      target: e.target,
      score: d.score,
      windowScore: numOrNull(d.windowScore),
      compProb: numOrNull(d.compProb),
      intRisk: numOrNull(d.intRisk),
      deflectRisk: numOrNull(d.deflectRisk),
      sep: numOrNull(d.sep),
      projSep: numOrNull(d.projSep),
      expYards: numOrNull(d.expYards),
      toSticks: numOrNull(d.toSticks),
      throwType: d.throwType || '',
      laneBlockerId: d.laneBlockerId || '',
      pressure: numOrNull(d.pressure),
      reasons: Array.isArray(d.reasons) ? d.reasons.map(words) : [],
      text: e.text || '',
    });
  }
  return out;
}

/**
 * What the QB model published for every eligible receiver at `tick`:
 * { t, readId, pressure, rows: [{ id, isRead, separation (yd, null = not measured), nearestDefender, laneBlocked,
 *   windowScore (0..1) }] } or null without frames / metrics.
 */
export function candidateScoresAt(recording, tick) {
  const frame = frameAt(recording, tick);
  if (!frame || !frame.m) return null;
  const ids = recording.meta.playerIds;
  const recv = recording.meta.receiverIdx || [];
  const m = frame.m;
  const rows = [];
  // Once the ball is out (or the play is over without a throw) the quarterback is no longer judging anybody: the
  // recorded window values are frozen at their last evaluation, so they are blanked instead of shown as "this tick".
  let released = false;
  const evs = recording.events || [];
  for (let e = 0; e < evs.length; e++) {
    const ty = evs[e].type;
    if ((ty === 'throw_release' || ty === 'sack' || ty === 'play_end') && evs[e].tick <= frame.tick) { released = true; break; }
  }
  for (let k = 0; k < recv.length; k++) {
    const id = ids[recv[k]];
    const sep = m.sep ? m.sep[k] : -1;
    const nd = m.nd ? m.nd[k] : -1;
    rows.push({
      id,
      isRead: !released && frame.qb ? frame.qb.readId === id : false,
      separation: typeof sep === 'number' && sep >= 0 ? sep : null,
      nearestDefender: nd >= 0 && ids[nd] ? ids[nd] : '',
      laneBlocked: !!(m.lane && m.lane[k]),
      windowScore: !released && m.win ? numOrNull(m.win[k]) : null,
    });
  }
  return { t: frame.t, readId: !released && frame.qb ? frame.qb.readId : null, pressure: frame.qb ? frame.qb.pressure : 0, rows, released };
}

// ---------------------------------------------------------------------------------------------------------------
// Perception delays
// ---------------------------------------------------------------------------------------------------------------

function ms(sec) {
  return typeof sec === 'number' && Number.isFinite(sec) ? Math.round(sec * 1000) : null;
}

/**
 * Reaction and recognition delays of all 22 players exactly as the engine set them up for this play and seed
 * (ratings x Coaching Lab scales x fatigue x this seed's per-play variance). Builds a private world; runs nothing.
 * -> [{ idx, id, team, pos, reactionMs, reactionTicks (the perception delay in 60 Hz ticks), recognitionMs,
 *       routeRecogMs (coverage players: time to recognise a route break), readMs (QB: time per read),
 *       varianceMul (this seed's reaction multiplier, 1 = nominal) }]
 */
export function perceptionDelays(play, seed) {
  const world = createWorld(clonePlay(play), { seed, record: false });
  const out = [];
  for (let i = 0; i < world.players.length; i++) {
    const p = world.players[i];
    const d = p.d || {};
    const isQb = p.pos === 'QB';
    out.push({
      idx: i,
      id: p.id,
      team: i < OFFENSE_COUNT ? 'O' : 'D',
      pos: p.pos,
      reactionMs: ms(d.reactionTime),
      reactionTicks: reactionTicks(p),
      recognitionMs: ms(d.recognitionTime),
      routeRecogMs: i >= OFFENSE_COUNT ? ms(d.routeRecogTime) : null,
      readMs: isQb ? ms(d.readTime) : null,
      varianceMul: p.variance && typeof p.variance.reaction === 'number' ? Math.round(p.variance.reaction * 1000) / 1000 : 1,
    });
  }
  return out;
}

/** Seconds per engine tick (for labels). */
export const TICK_SECONDS = DT;
