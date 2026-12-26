// GRIDIRON LAB - film study: the DOM-free part of the feature (unit-tested in tests/analysis-film/model.test.js).
//
//   filmModel(sim, play)            the three reports for a simulated run, computed once per recording and cached
//   eventCategory / filterLog       the Event Log's filters
//   tickForTime / currentIndex      replay <-> report plumbing
//   focusReducer / focusOf          the 'film/focus' state slice: which players the field should ring
//
// Everything here only READS the recording / result / events the store already holds.

import { buildTelemetry } from '../../../analysis/telemetry.js';
import { buildReceiverReports } from '../../../analysis/receiverReport.js';
import { buildDiagnostics } from '../../../analysis/diagnostics.js';

let cacheKey = null;
let cachePlay = null;
let cacheValue = null;

const EMPTY = Object.freeze({ ok: false, telemetry: null, receivers: [], receiverById: Object.freeze({}), diagnostics: null, targetId: null });

/**
 * Reports for the run in `sim` (state.sim): { ok, telemetry, receivers, receiverById, diagnostics, targetId }.
 * Memoised on the recording object (a new run always creates a new recording), so every panel shares one analysis.
 */
export function filmModel(sim, play) {
  if (!sim || !sim.recording || !sim.result) return EMPTY;
  if (cacheKey === sim.recording && cachePlay === (sim.play || play || null) && cacheValue) return cacheValue;
  const simPlay = sim.play || play || null;
  const telemetry = buildTelemetry(sim.recording, sim.result, sim.events, { play: simPlay });
  const rr = buildReceiverReports(sim.recording, sim.result, sim.events, { throw: telemetry.throw });
  const diagnostics = buildDiagnostics(sim.recording, sim.result, sim.events, { telemetry, receivers: rr.receivers });
  const receiverById = {};
  for (let i = 0; i < rr.receivers.length; i++) receiverById[rr.receivers[i].id] = rr.receivers[i];
  cacheKey = sim.recording;
  cachePlay = simPlay;
  cacheValue = { ok: true, telemetry, receivers: rr.receivers, receiverById, diagnostics, targetId: rr.targetId };
  return cacheValue;
}

/** Replay tick (integer, clamped) for a time in seconds since the snap. */
export function tickForTime(recording, seconds) {
  if (!recording || !recording.meta) return 0;
  const n = Array.isArray(recording.frames) ? recording.frames.length : 0;
  const t = Math.round(recording.meta.snapTick + seconds / recording.meta.dt);
  return t < 0 ? 0 : n > 0 && t > n - 1 ? n - 1 : t;
}

/** Seconds since the snap for a (fractional) replay tick. */
export function timeForTick(recording, tick) {
  if (!recording || !recording.meta) return 0;
  return (tick - recording.meta.snapTick) * recording.meta.dt;
}

/** Index of the last item whose `tick` is <= the cursor (-1 before the first). Items are in tick order. */
export function currentIndex(items, tick) {
  let lo = 0;
  let hi = items.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (items[mid].tick <= tick) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

/** Event Log categories, in display order. */
export const EVENT_CATEGORIES = Object.freeze([
  Object.freeze({ id: 'all', label: 'All events' }),
  Object.freeze({ id: 'qb', label: 'Quarterback' }),
  Object.freeze({ id: 'coverage', label: 'Coverage' }),
  Object.freeze({ id: 'line', label: 'Pass rush & protection' }),
  Object.freeze({ id: 'route', label: 'Routes' }),
  Object.freeze({ id: 'ball', label: 'Ball & catch' }),
  Object.freeze({ id: 'run', label: 'After the catch' }),
  Object.freeze({ id: 'play', label: 'Snap & whistle' }),
]);

const CATEGORY_OF = {
  snap: 'play', play_end: 'play', touchdown: 'play', out_of_bounds: 'play',
  dropback_set: 'qb', presnap_read: 'qb', postsnap_confirm: 'qb', read_start: 'qb', read_reject: 'qb', read_progress: 'qb',
  lane_blocked: 'qb', window_open: 'qb', window_closed: 'qb', anticipation: 'qb', throw_commit: 'qb', throw_release: 'qb',
  throwaway: 'qb', scramble: 'qb', step_up: 'qb',
  pressure: 'line', rush_win: 'line', block_win: 'line', qb_hit: 'line', sack: 'line',
  route_break: 'route',
  recognition: 'coverage', false_step: 'coverage', handoff_pass_off: 'coverage', blown_assignment: 'coverage', break_on_ball: 'coverage',
  tip: 'ball', pbu: 'ball', interception: 'ball', catch: 'ball', drop: 'ball', incomplete: 'ball',
  tackle: 'run', broken_tackle: 'run', missed_tackle: 'run',
};

/** Category id of an event type (unknown types land in 'play' so they are never hidden by accident). */
export function eventCategory(type) {
  return CATEGORY_OF[type] || 'play';
}

const TONE_OF = {
  throw_release: 'accent', throw_commit: 'accent', catch: 'good', touchdown: 'good', block_win: 'good', anticipation: 'good',
  interception: 'bad', sack: 'bad', qb_hit: 'bad', drop: 'bad',
  pressure: 'warn', lane_blocked: 'warn', read_reject: 'warn', pbu: 'warn', tip: 'warn', blown_assignment: 'warn', false_step: 'warn',
  rush_win: 'warn', missed_tackle: 'warn', broken_tackle: 'warn', window_closed: 'warn',
};

/** Row tone for an event type ('' = plain). Tones are from the offense's point of view, like the Decision Log. */
export function eventTone(type) {
  return TONE_OF[type] || '';
}

/** 'read_reject' -> 'Read reject' */
export function eventTypeLabel(type) {
  const s = String(type || '').replace(/_/g, ' ');
  return s ? s[0].toUpperCase() + s.slice(1) : '';
}

/** True when the event involves the player (as actor, target, or named in its data as receiver / rusher / from). */
export function eventInvolves(e, playerId) {
  if (!playerId) return true;
  if (e.actor === playerId || e.target === playerId) return true;
  const d = e.data;
  return !!d && (d.receiver === playerId || d.rusher === playerId || d.from === playerId || d.laneBlockerId === playerId || d.contestedBy === playerId);
}

/**
 * The Event Log's filter. filter = { category ('all' | id), playerId ('' = everybody), text (case-insensitive
 * substring of the sentence or the type) }. Returns the matching events in their original order (same objects).
 */
export function filterLog(events, filter) {
  const f = filter || {};
  const cat = f.category && f.category !== 'all' ? f.category : null;
  const pid = f.playerId || null;
  const q = typeof f.text === 'string' ? f.text.trim().toLowerCase() : '';
  const out = [];
  const ev = events || [];
  for (let i = 0; i < ev.length; i++) {
    const e = ev[i];
    if (cat && eventCategory(e.type) !== cat) continue;
    if (pid && !eventInvolves(e, pid)) continue;
    if (q && String(e.text || '').toLowerCase().indexOf(q) < 0 && String(e.type).replace(/_/g, ' ').indexOf(q) < 0) continue;
    out.push(e);
  }
  return out;
}

/** Ids of every player named as actor or target in the log, in first-appearance order. */
export function eventPlayers(events) {
  const out = [];
  const ev = events || [];
  for (let i = 0; i < ev.length; i++) {
    if (ev[i].actor && out.indexOf(ev[i].actor) < 0) out.push(ev[i].actor);
    if (ev[i].target && out.indexOf(ev[i].target) < 0) out.push(ev[i].target);
  }
  return out;
}

function fmtValue(v) {
  if (v === null || v === undefined) return '-';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100);
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (Array.isArray(v)) return v.length ? v.map((x) => (x && typeof x === 'object' ? JSON.stringify(x) : String(x))).join(', ') : 'none';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/** The numbers behind an event, as [label, value] text pairs ('compProb' -> 'comp prob'). */
export function eventDataPairs(e) {
  const d = e && e.data ? e.data : null;
  if (!d) return [];
  return Object.keys(d).map((k) => [k.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase(), fmtValue(d[k])]);
}

/** The filtered log as plain text, one line per event (for the export button). */
export function logText(events, header) {
  const lines = header ? [header, ''] : [];
  const ev = events || [];
  for (let i = 0; i < ev.length; i++) {
    const e = ev[i];
    const t = typeof e.t === 'number' ? e.t.toFixed(2) : '0.00';
    lines.push(`${t}s\t${e.type}\t${e.actor || ''}\t${e.target || ''}\t${e.text || ''}`);
  }
  return `${lines.join('\n')}\n`;
}

// ---- 'film/focus': the players a report line is about, ringed on the field by the film-focus overlay ------------

/** Reducer for { type: 'film/focus', ids: [playerId], label?, runId } (ids empty / missing clears it). */
export function focusReducer(state, action) {
  const ids = Array.isArray(action.ids) ? action.ids.filter((id, i, a) => typeof id === 'string' && id && a.indexOf(id) === i) : [];
  const film = { ...(state.film || {}) };
  film.focus = ids.length ? { ids, label: typeof action.label === 'string' ? action.label : '', runId: state.sim ? state.sim.runId : 0 } : null;
  return { ...state, film };
}

/** The focus that applies to the current run (null when none, or when it belongs to an older run). */
export function focusOf(state) {
  const f = state && state.film ? state.film.focus : null;
  if (!f || !state.sim || f.runId !== state.sim.runId) return null;
  return f;
}
