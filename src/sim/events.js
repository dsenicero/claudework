// Structured event log + the dead-ball request hook (docs/ARCHITECTURE.md section 8).
//
//   emit(world, type, { actor, target, text, data })   append one event to world.events
//   endPlay(world, reason, info)                       ask the engine to blow the play dead at the end of this tick
//
// This module is the bottom of the sim import graph (it imports only core/constants.js), so every subsystem may
// import it without creating a cycle.

import { DT } from '../core/constants.js';

/** Every event type of the contract (section 8), in rough chronological order. */
export const EVENT_TYPES = Object.freeze([
  'snap', 'dropback_set', 'presnap_read', 'postsnap_confirm', 'read_start', 'read_reject', 'read_progress',
  'lane_blocked', 'window_open', 'window_closed', 'anticipation', 'throw_commit', 'throw_release', 'throwaway',
  'scramble', 'step_up', 'pressure', 'rush_win', 'block_win', 'qb_hit', 'sack', 'route_break', 'recognition',
  'false_step', 'handoff_pass_off', 'blown_assignment', 'break_on_ball', 'tip', 'pbu', 'interception', 'catch',
  'drop', 'incomplete', 'tackle', 'broken_tackle', 'missed_tackle', 'out_of_bounds', 'touchdown', 'play_end',
]);

const TYPE_SET = (() => {
  const m = Object.create(null);
  for (let i = 0; i < EVENT_TYPES.length; i++) m[EVENT_TYPES[i]] = true;
  return m;
})();

/** True for a contract event type. emit() accepts unknown types too (so a subsystem is never blocked), but tests flag them. */
export function isEventType(type) {
  return TYPE_SET[type] === true;
}

/**
 * Reasons a subsystem (or the engine) may pass to endPlay(). The engine's finalizeResult maps them to Result.outcome.
 *   tackle         carrier brought down (pursuit.resolveTackles)
 *   sack           QB brought down behind the line with the ball (linePlay.resolveEngagements)
 *   incomplete     pass hit the ground / dropped / broken up / thrown away (ball.js, catch.js)
 *   out_of_bounds  carrier stepped out (engine), or a pass landed out of bounds (ball.js)
 *   touchdown      carrier crossed a goal line (engine)
 *   timeout        MAX_PLAY_SECONDS elapsed (engine)
 */
export const DEAD_REASONS = Object.freeze(['tackle', 'sack', 'incomplete', 'out_of_bounds', 'touchdown', 'timeout']);

/** Seconds since the snap for a tick, rounded to 2 decimals (negative before the snap). */
export function eventTime(world, tick) {
  const k = (tick === undefined ? world.tick : tick) - (world.snapTick || 0);
  const t = Math.round(k * DT * 100) / 100;
  return t === 0 ? 0 : t; // never -0
}

function idOf(world, who) {
  if (who === undefined || who === null) return undefined;
  if (typeof who === 'number') {
    const p = world.players[who];
    return p ? p.id : undefined;
  }
  if (typeof who === 'object') return who.id;
  return who;
}

/**
 * Append an event to world.events and return it.
 *   type    one of EVENT_TYPES
 *   info    { actor?, target?, text?, data? }; actor / target may be a player id, a player index or a Player
 *           (stored as the id). `data` must be plain JSON (numbers, strings, booleans, arrays, plain objects) and
 *           must not be mutated after the call: it is stored by reference and ends up in the recording.
 * Event = { t (s since snap, 2 decimals), tick, type, actor?, target?, text, data? }
 */
export function emit(world, type, info) {
  const o = info || {};
  const e = { t: eventTime(world), tick: world.tick, type };
  const actor = idOf(world, o.actor);
  const target = idOf(world, o.target);
  if (actor !== undefined) e.actor = actor;
  if (target !== undefined) e.target = target;
  e.text = typeof o.text === 'string' ? o.text : type;
  if (o.data !== undefined && o.data !== null) e.data = o.data;
  world.events.push(e);
  return e;
}

/** "1.68s: Underneath LB occupies throwing lane; QB progresses to intermediate dig" */
export function formatEvent(e) {
  if (!e) return '';
  const t = typeof e.t === 'number' && Number.isFinite(e.t) ? e.t : 0;
  return `${t.toFixed(2)}s: ${e.text === undefined || e.text === null ? e.type : e.text}`;
}

/** All events formatted, one line each. */
export function formatEvents(events) {
  const out = [];
  for (let i = 0; i < events.length; i++) out.push(formatEvent(events[i]));
  return out;
}

/** First event of a type (or undefined). */
export function findEvent(events, type) {
  for (let i = 0; i < events.length; i++) if (events[i].type === type) return events[i];
  return undefined;
}

/** Last event of a type (or undefined). */
export function lastEvent(events, type) {
  for (let i = events.length - 1; i >= 0; i--) if (events[i].type === type) return events[i];
  return undefined;
}

/** Events of one type, in order. */
export function eventsOfType(events, type) {
  const out = [];
  for (let i = 0; i < events.length; i++) if (events[i].type === type) out.push(events[i]);
  return out;
}

/**
 * Request a dead ball. The FIRST request in a tick wins; the engine turns it into world.result at step 8 of the same
 * tick (phase 'dead', play_end event). Subsystems call this instead of touching world.phase / world.result.
 *   reason  one of DEAD_REASONS
 *   info    { x?, y? (dead-ball spot, field frame; defaults to the ball's position), byIdx? (tackler / sacker index) }
 * Returns true if this call set the request, false if the play was already dead or already requested.
 */
export function endPlay(world, reason, info) {
  if (world.dead || world.phase === 'dead') return false;
  const o = info || {};
  const b = world.ball;
  world.dead = {
    reason,
    tick: world.tick,
    x: typeof o.x === 'number' ? o.x : b.x,
    y: typeof o.y === 'number' ? o.y : b.y,
    byIdx: typeof o.byIdx === 'number' ? o.byIdx : -1,
  };
  return true;
}
