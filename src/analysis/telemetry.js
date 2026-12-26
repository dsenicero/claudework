// GRIDIRON LAB - post-play telemetry report (docs/SPEC.txt section 11, "Offensive Telemetry").
//
//   buildTelemetry(recording, result, events, opts) -> TelemetryReport
//
// Pure and deterministic: it only READS the recording (frames, per-tick metrics, statics), the engine's Result and
// the event log. Nothing here re-simulates, estimates or invents a number: every value is either copied from the
// Result / an event's `data`, or measured from recorded positions. A recording without frames ('light' mode) still
// gives the event- and result-based part of the report.
//
// This file also holds the small recording readers shared by receiverReport.js and diagnostics.js.

import { frameCount, assignmentsAt } from '../sim/recording.js';
import { describeAssignment, getCoverage } from '../defense/coverages.js';

/** A receiver's window counts as "open" in the reports when the QB's own openness score reaches this (0..1). */
export const WINDOW_OPEN_SCORE = 0.6;
/** Physical separation (yards to the nearest defender) the reports call "separated". */
export const SEPARATED_YD = 2;
/** A rusher within this many yards of the quarterback is "in his lap". */
export const PRESSURE_DIST_YD = 2.5;
/** Engine pressure (0..1) the reports call meaningful. */
export const PRESSURE_LEVEL = 0.35;

// ---------------------------------------------------------------------------------------------------------------
// small formatters (plain text; the UI shows these strings as they are)
// ---------------------------------------------------------------------------------------------------------------

export function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

export function round(v, digits) {
  if (!isNum(v)) return null;
  const k = Math.pow(10, digits === undefined ? 2 : digits);
  const r = Math.round(v * k) / k;
  return r === 0 ? 0 : r;
}

/** 2.613 -> '2.61s' */
export function txtTime(t) {
  return isNum(t) ? `${t.toFixed(2)}s` : '-';
}

/** 3.14 -> '3.1 yd' */
export function txtYd(v) {
  return isNum(v) ? `${v.toFixed(1)} yd` : '-';
}

/** 0.47 -> '47%' */
export function txtPct(v) {
  return isNum(v) ? `${Math.round(v * 100)}%` : '-';
}

/** 'shallow_cross' -> 'shallow cross' */
export function routeLabel(name) {
  return name === null || name === undefined || name === '' ? 'route' : String(name).replace(/_/g, ' ');
}

// ---------------------------------------------------------------------------------------------------------------
// recording readers
// ---------------------------------------------------------------------------------------------------------------

export function hasFrames(recording) {
  return frameCount(recording) > 0 && !!recording.meta;
}

/** Player index for an id (-1 when unknown). */
export function playerIndex(recording, id) {
  if (!recording || !recording.meta || !Array.isArray(recording.meta.playerIds)) return -1;
  return recording.meta.playerIds.indexOf(id);
}

/** Static card { id, team, pos, label, num, name } for a player id (a stub when unknown). */
export function playerCard(recording, id) {
  const list = recording && recording.statics && Array.isArray(recording.statics.players) ? recording.statics.players : [];
  for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
  return { id, team: null, pos: null, label: id, num: null, name: null };
}

/** Ids of the eligible receivers, in the order of the per-tick metric arrays (Frame.m.sep[j] etc). */
export function eligibleIds(recording) {
  if (!recording || !recording.meta || !Array.isArray(recording.meta.receiverIdx)) return [];
  return recording.meta.receiverIdx.map((idx) => recording.meta.playerIds[idx]);
}

/** Seconds since the snap for a tick (2 decimals, like the event log). */
export function tickTime(recording, tick) {
  const m = recording && recording.meta ? recording.meta : null;
  const dt = m && isNum(m.dt) ? m.dt : 1 / 60;
  const snap = m && isNum(m.snapTick) ? m.snapTick : 0;
  return round((tick - snap) * dt, 2);
}

/** Clamp a tick to the recording's frames (0 without frames). */
export function clampTick(recording, tick) {
  const n = frameCount(recording);
  if (n === 0) return 0;
  const t = Math.round(isNum(tick) ? tick : 0);
  return t < 0 ? 0 : t > n - 1 ? n - 1 : t;
}

/** Recorded position { x, y } of player idx at a tick (null without frames). Writes into `out` when given. */
export function posAt(recording, tick, idx, out) {
  if (!hasFrames(recording) || idx < 0) return null;
  const f = recording.frames[clampTick(recording, tick)];
  const k = idx * recording.meta.stride;
  const o = out || {};
  o.x = f.p[k];
  o.y = f.p[k + 1];
  return o;
}

/** Yards between two players at a tick (null without frames). */
export function distAt(recording, tick, idxA, idxB) {
  if (!hasFrames(recording) || idxA < 0 || idxB < 0) return null;
  const f = recording.frames[clampTick(recording, tick)];
  const s = recording.meta.stride;
  const dx = f.p[idxA * s] - f.p[idxB * s];
  const dy = f.p[idxA * s + 1] - f.p[idxB * s + 1];
  return Math.sqrt(dx * dx + dy * dy);
}

/** Yards from player idx to a field point at a tick. */
export function distToPoint(recording, tick, idx, x, y) {
  if (!hasFrames(recording) || idx < 0) return null;
  const f = recording.frames[clampTick(recording, tick)];
  const s = recording.meta.stride;
  const dx = f.p[idx * s] - x;
  const dy = f.p[idx * s + 1] - y;
  return Math.sqrt(dx * dx + dy * dy);
}

/** Indices of the defenders (team 'D'), in world order. */
export function defenderIndices(recording) {
  const out = [];
  const list = recording && recording.statics && recording.statics.players ? recording.statics.players : [];
  for (let i = 0; i < list.length; i++) if (list[i].team === 'D') out.push(i);
  return out;
}

/** Number of offensive players (index of the first defender). */
export function offenseCount(recording) {
  const d = defenderIndices(recording);
  return d.length ? d[0] : 0;
}

/** First event of a type, optionally also matching `pred`. */
export function firstEvent(events, type, pred) {
  const ev = events || [];
  for (let i = 0; i < ev.length; i++) if (ev[i].type === type && (!pred || pred(ev[i]))) return ev[i];
  return null;
}

/** Last event of a type, optionally also matching `pred`. */
export function lastEvent(events, type, pred) {
  const ev = events || [];
  for (let i = ev.length - 1; i >= 0; i--) if (ev[i].type === type && (!pred || pred(ev[i]))) return ev[i];
  return null;
}

export function eventsOf(events, type, pred) {
  const out = [];
  const ev = events || [];
  for (let i = 0; i < ev.length; i++) if (ev[i].type === type && (!pred || pred(ev[i]))) out.push(ev[i]);
  return out;
}

const ARRIVAL_TYPES = ['catch', 'drop', 'pbu', 'interception', 'incomplete'];

/**
 * The key ticks of the play, from the event log (ticks are null when the thing did not happen):
 * { snapTick, endTick, commitTick, throwTick, arrivalTick, catchTick, sackTick, scrambleTick, qbEndTick, thrown, throwaway }
 * qbEndTick is the last tick on which the quarterback still had the ball in the pocket and was evaluating receivers
 * (release, sack or the end of the play).
 */
export function keyTicks(recording, events) {
  const ev = events || [];
  const meta = recording && recording.meta ? recording.meta : {};
  const snapTick = isNum(meta.snapTick) ? meta.snapTick : 0;
  const n = frameCount(recording);
  const endEv = lastEvent(ev, 'play_end');
  const lastTick = n > 0 ? n - 1 : endEv ? endEv.tick : ev.length ? ev[ev.length - 1].tick : snapTick;
  const release = lastEvent(ev, 'throw_release');
  const away = lastEvent(ev, 'throwaway');
  const rel = release || away;
  // a commit only counts when the ball then left his hand (he can pull it down: see buildReads 'pulled_down')
  const commit = rel ? lastEvent(ev, 'throw_commit', (e) => e.tick <= rel.tick) : null;
  let arrival = null;
  if (rel) {
    for (let i = 0; i < ev.length; i++) {
      if (ev[i].tick >= rel.tick && ARRIVAL_TYPES.indexOf(ev[i].type) >= 0) {
        arrival = ev[i];
        break;
      }
    }
  }
  const caught = rel ? firstEvent(ev, 'catch', (e) => e.tick >= rel.tick) : null;
  const sack = firstEvent(ev, 'sack');
  const scramble = firstEvent(ev, 'scramble');
  let qbEnd = lastTick;
  if (rel) qbEnd = rel.tick;
  else if (sack) qbEnd = sack.tick;
  return {
    snapTick,
    endTick: lastTick,
    commitTick: commit ? commit.tick : null,
    throwTick: rel ? rel.tick : null,
    arrivalTick: arrival ? arrival.tick : null,
    catchTick: caught ? caught.tick : null,
    sackTick: sack ? sack.tick : null,
    scrambleTick: scramble ? scramble.tick : null,
    qbEndTick: qbEnd,
    thrown: !!release,
    throwaway: !release && !!away,
  };
}

/**
 * Per-tick metric series of one eligible receiver between two ticks (inclusive), straight from Frame.m:
 * { ticks, t, sep (yd to nearest defender, null when not measured), win (QB's openness 0..1), lane (1 = lane judged
 *   blocked), nd (nearest defender idx, -1 none) }. Empty arrays without frames / metrics.
 */
export function receiverSeries(recording, receiverId, fromTick, toTick) {
  const out = { ticks: [], t: [], sep: [], win: [], lane: [], nd: [] };
  if (!hasFrames(recording)) return out;
  const idx = playerIndex(recording, receiverId);
  const j = recording.meta.receiverIdx ? recording.meta.receiverIdx.indexOf(idx) : -1;
  if (j < 0) return out;
  const a = clampTick(recording, fromTick === undefined ? 0 : fromTick);
  const b = clampTick(recording, toTick === undefined ? frameCount(recording) - 1 : toTick);
  for (let i = a; i <= b; i++) {
    const m = recording.frames[i].m;
    if (!m) continue;
    out.ticks.push(i);
    out.t.push(tickTime(recording, i));
    out.sep.push(m.sep[j] >= 0 ? m.sep[j] : null);
    out.win.push(m.win[j]);
    out.lane.push(m.lane[j] ? 1 : 0);
    out.nd.push(m.nd[j]);
  }
  return out;
}

/**
 * Runs of consecutive ticks where flag(i) is true -> [{ tick0, tick1, t0, t1, dur }] (dur counts both end ticks).
 * `ticks` is an ascending array of recording ticks; `flag` gets the array position.
 */
export function intervalsWhere(recording, ticks, flag) {
  const out = [];
  const dt = recording && recording.meta && isNum(recording.meta.dt) ? recording.meta.dt : 1 / 60;
  let start = -1;
  let prev = -1;
  const close = () => {
    out.push({ tick0: start, tick1: prev, t0: tickTime(recording, start), t1: tickTime(recording, prev), dur: round((prev - start + 1) * dt, 2) });
  };
  for (let i = 0; i < ticks.length; i++) {
    const on = !!flag(i);
    if (on && start >= 0 && ticks[i] !== prev + 1) {
      close();
      start = ticks[i];
    } else if (on && start < 0) start = ticks[i];
    else if (!on && start >= 0) {
      close();
      start = -1;
    }
    if (on) prev = ticks[i];
  }
  if (start >= 0) close();
  return out;
}

/** The receiver's open-window intervals (QB openness >= WINDOW_OPEN_SCORE and the lane not judged blocked). */
export function openWindows(recording, series) {
  return intervalsWhere(recording, series.ticks, (i) => series.win[i] >= WINDOW_OPEN_SCORE && !series.lane[i]);
}

/** Current assignment of a defender at a tick, described in plain English ('' when unknown). */
export function assignmentText(recording, defenderId, tick) {
  if (!recording || !recording.statics) return '';
  let a = null;
  if (hasFrames(recording)) a = assignmentsAt(recording, clampTick(recording, tick))[defenderId];
  else if (recording.statics.assignments) a = recording.statics.assignments[defenderId];
  return a ? describeAssignment(a) : '';
}

/** The nearest defender to a receiver at a tick, as recorded: { id, idx, dist } or null. */
export function nearestDefenderAt(recording, receiverId, tick) {
  if (!hasFrames(recording)) return null;
  const idx = playerIndex(recording, receiverId);
  const j = recording.meta.receiverIdx ? recording.meta.receiverIdx.indexOf(idx) : -1;
  const m = recording.frames[clampTick(recording, tick)].m;
  if (j < 0 || !m || m.nd[j] < 0) return null;
  return { id: recording.meta.playerIds[m.nd[j]], idx: m.nd[j], dist: round(m.sep[j], 2) };
}

// ---------------------------------------------------------------------------------------------------------------
// the report
// ---------------------------------------------------------------------------------------------------------------

const OUTCOME_TEXT = {
  complete: 'Completion', incomplete: 'Incompletion', interception: 'Interception', sack: 'Sack', scramble: 'Scramble',
  throwaway: 'Throwaway', timeout: 'Play timed out',
};

function outcomeText(result) {
  if (!result) return 'No result';
  const base = OUTCOME_TEXT[result.outcome] || String(result.outcome || 'Unknown');
  if (result.touchdown) return `${base} - touchdown`;
  if (result.defensiveTouchdown) return `${base} - returned for a touchdown`;
  if (result.safety) return `${base} - safety`;
  return base;
}

function shellCounts(assignments) {
  const c = { rush: 0, man: 0, zoneDeep: 0, zoneUnder: 0, match: 0, spy: 0, other: 0 };
  const ids = Object.keys(assignments || {});
  for (let i = 0; i < ids.length; i++) {
    const a = assignments[ids[i]];
    if (!a) continue;
    if (a.type === 'rush' || a.type === 'blitz') c.rush++;
    else if (a.type === 'man' || a.type === 'double') c.man++;
    else if (a.type === 'zone') {
      if (typeof a.zone === 'string' && a.zone.indexOf('deep') === 0) c.zoneDeep++;
      else if (a.zone === 'tampa_middle') c.zoneDeep++;
      else c.zoneUnder++;
    } else if (a.type === 'match') c.match++;
    else if (a.type === 'spy') c.spy++;
    else c.other++;
  }
  return c;
}

function structureText(c) {
  const bits = [`${c.rush} rush`];
  if (c.zoneDeep) bits.push(`${c.zoneDeep} deep zone${c.zoneDeep === 1 ? '' : 's'}`);
  if (c.zoneUnder) bits.push(`${c.zoneUnder} underneath zone${c.zoneUnder === 1 ? '' : 's'}`);
  if (c.match) bits.push(`${c.match} pattern-match`);
  if (c.man) bits.push(`${c.man} in man`);
  if (c.spy) bits.push(`${c.spy} spy`);
  return bits.join(', ');
}

function buildCoverage(recording, events, opts) {
  const pre = firstEvent(events, 'presnap_read');
  const post = lastEvent(events, 'postsnap_confirm');
  const assignments = recording && recording.statics ? recording.statics.assignments : null;
  const counts = shellCounts(assignments);
  const play = opts && opts.play ? opts.play : null;
  let calledId = null;
  let calledName = null;
  if (play && play.defense && typeof play.defense.coverageId === 'string') {
    calledId = play.defense.coverageId;
    const cov = getCoverage(calledId);
    calledName = cov && cov.label ? cov.label : calledId;
  }
  const pd = pre && pre.data ? pre.data : {};
  const qd = post && post.data ? post.data : {};
  return {
    calledId,
    calledName,
    structure: assignments ? structureText(counts) : null,
    counts,
    presnapShell: pd.shell || null,
    presnapGuess: pd.guess || null,
    presnapMisread: pd.misread === true,
    presnapText: pre ? pre.text : null,
    presnapTick: pre ? pre.tick : null,
    postsnapShell: qd.shell || null,
    postsnapGuess: qd.guess || null,
    rotated: qd.changed === true,
    lateConfirm: qd.late === true,
    postsnapText: post ? post.text : null,
    postsnapTick: post ? post.tick : null,
    postsnapT: post ? post.t : null,
  };
}

const READ_END_TYPES = ['read_reject', 'lane_blocked', 'read_progress'];

function buildReads(recording, events, kt) {
  const ev = events || [];
  const reads = [];
  for (let i = 0; i < ev.length; i++) {
    const e = ev[i];
    if (e.type !== 'read_start') continue;
    const read = {
      targetId: e.target || null, startTick: e.tick, startT: e.t, endTick: null, endT: null, dwell: null,
      kind: e.data && e.data.kind ? e.data.kind : null, outcome: 'moved_on', text: e.text, reasonText: null, reasons: [],
    };
    // the read ends at the next read_start, or when the ball leaves / the play ends
    let end = kt.qbEndTick;
    for (let k = i + 1; k < ev.length; k++) {
      if (ev[k].type === 'read_start') {
        end = ev[k].tick;
        break;
      }
    }
    read.endTick = Math.max(e.tick, Math.min(end, kt.qbEndTick));
    read.endT = tickTime(recording, read.endTick);
    read.dwell = round(read.endT - read.startT, 2);
    for (let k = i + 1; k < ev.length && ev[k].tick <= read.endTick; k++) {
      const x = ev[k];
      if (x.target !== read.targetId) continue;
      if (x.type === 'throw_commit') {
        read.outcome = 'throw';
        read.reasonText = x.text;
      } else if (READ_END_TYPES.indexOf(x.type) >= 0) {
        // a rejection AFTER a commit means he started the throw and pulled the ball down
        read.outcome = read.outcome === 'throw' ? 'pulled_down' : x.type === 'lane_blocked' ? 'lane_blocked' : 'rejected';
        read.reasonText = x.text;
        read.reasons = x.data && Array.isArray(x.data.reasons) ? x.data.reasons.slice() : [];
      }
    }
    reads.push(read);
  }
  return reads;
}

function buildPressure(recording, events, kt) {
  const out = {
    t: [], ticks: [], pressure: [], closest: [], closestId: [],
    firstTick: null, firstT: null, peak: null, peakTick: null, peakT: null,
    minDist: null, minDistTick: null, minDistT: null, minDistId: null, events: [],
  };
  const ev = events || [];
  for (let i = 0; i < ev.length; i++) {
    const e = ev[i];
    if (e.type === 'pressure' || e.type === 'qb_hit' || e.type === 'sack' || e.type === 'step_up' || e.type === 'scramble') {
      out.events.push({ t: e.t, tick: e.tick, type: e.type, actor: e.actor || null, text: e.text });
    }
  }
  if (!hasFrames(recording)) return out;
  const first = firstEvent(ev, 'pressure');
  if (first) {
    out.firstTick = first.tick;
    out.firstT = first.t;
  }
  const nOff = offenseCount(recording);
  const end = clampTick(recording, kt.qbEndTick);
  for (let i = clampTick(recording, kt.snapTick); i <= end; i++) {
    const f = recording.frames[i];
    const p = f.m && isNum(f.m.qp) ? f.m.qp : f.qb ? f.qb.pressure : 0;
    let best = null;
    let bestIdx = -1;
    const rush = f.m ? f.m.rush : null;
    if (rush) {
      for (let k = 0; k < rush.length; k++) {
        if (rush[k] >= 0 && (best === null || rush[k] < best)) {
          best = rush[k];
          bestIdx = nOff + k;
        }
      }
    }
    out.ticks.push(i);
    out.t.push(tickTime(recording, i));
    out.pressure.push(p);
    out.closest.push(best);
    out.closestId.push(bestIdx >= 0 ? recording.meta.playerIds[bestIdx] : null);
    if (out.peak === null || p > out.peak) {
      out.peak = p;
      out.peakTick = i;
    }
    if (best !== null && (out.minDist === null || best < out.minDist)) {
      out.minDist = best;
      out.minDistTick = i;
      out.minDistId = recording.meta.playerIds[bestIdx];
    }
  }
  if (out.peakTick !== null) out.peakT = tickTime(recording, out.peakTick);
  if (out.minDistTick !== null) out.minDistT = tickTime(recording, out.minDistTick);
  if (out.peak !== null) out.peak = round(out.peak, 2);
  if (out.minDist !== null) out.minDist = round(out.minDist, 2);
  return out;
}

const RUSH_RESULT_TEXT = {
  sack: 'Sack', hit: 'Hit the quarterback', pressure: 'Pressured the quarterback', won_late: 'Beat his block, no pressure',
  free: 'Came free, did not get home', blocked: 'Blocked',
};

/** Per-rusher protection result, from the engagement flags and rusher distances in the frames plus the line events. */
function buildProtection(recording, events, kt) {
  const out = [];
  if (!hasFrames(recording)) return out;
  const ev = events || [];
  const nOff = offenseCount(recording);
  const ids = recording.meta.playerIds;
  const stride = recording.meta.stride;
  const dt = recording.meta.dt;
  const end = clampTick(recording, kt.qbEndTick);
  const start = clampTick(recording, kt.snapTick);
  for (let d = nOff; d < ids.length; d++) {
    const k = d - nOff;
    let rushed = 0;
    let engaged = 0;
    let minDist = null;
    let minTick = null;
    let distEnd = null;
    const blockers = [];
    for (let i = start; i <= end; i++) {
      const f = recording.frames[i];
      const dist = f.m && f.m.rush ? f.m.rush[k] : -1;
      if (!(dist >= 0)) continue;
      rushed++;
      distEnd = dist;
      if (minDist === null || dist < minDist) {
        minDist = dist;
        minTick = i;
      }
      const w = f.p[d * stride + 6];
      if (w >= 0 && w < nOff) {
        engaged++;
        if (blockers.indexOf(ids[w]) < 0) blockers.push(ids[w]);
      }
    }
    if (rushed === 0) continue;
    const id = ids[d];
    const win = firstEvent(ev, 'rush_win', (e) => e.actor === id && e.tick <= end);
    const stop = firstEvent(ev, 'block_win', (e) => e.target === id && e.tick <= end);
    const press = firstEvent(ev, 'pressure', (e) => e.actor === id);
    const hit = firstEvent(ev, 'qb_hit', (e) => e.actor === id);
    const sack = firstEvent(ev, 'sack', (e) => e.actor === id);
    let result = 'blocked';
    if (sack) result = 'sack';
    else if (hit) result = 'hit';
    else if (press) result = 'pressure';
    else if (win) result = 'won_late';
    else if (engaged === 0 && minDist !== null && minDist <= PRESSURE_DIST_YD * 2) result = 'free';
    const key = sack || hit || press || win || stop;
    const a = recording.statics.assignments ? recording.statics.assignments[id] : null;
    out.push({
      id,
      assignment: a ? describeAssignment(a) : '',
      blockers,
      engagedTime: round(engaged * dt, 2),
      rushTime: round(rushed * dt, 2),
      minDist: round(minDist, 2),
      minDistTick: minTick,
      minDistT: minTick === null ? null : tickTime(recording, minTick),
      distAtEnd: round(distEnd, 2),
      result,
      resultText: RUSH_RESULT_TEXT[result],
      winTick: win ? win.tick : null,
      winT: win ? win.t : null,
      tick: key ? key.tick : minTick,
      t: key ? key.t : minTick === null ? null : tickTime(recording, minTick),
      text: key ? key.text : `${id} was ${blockers.length ? `blocked by ${blockers.join(' and ')}` : 'not engaged'}; closest he got was ${txtYd(minDist)}.`,
    });
  }
  return out;
}

function buildThrow(recording, result, events, kt) {
  if (kt.throwTick === null) return null;
  const release = lastEvent(events, 'throw_release') || lastEvent(events, 'throwaway');
  const commit = kt.commitTick === null ? null : lastEvent(events, 'throw_commit', (e) => e.tick === kt.commitTick);
  const rd = release && release.data ? release.data : {};
  const cd = commit && commit.data ? commit.data : {};
  const targetId = (result && result.targetId) || (release && release.target) || (commit && commit.target) || null;
  const at = (tick) => (tick === null || !targetId ? null : nearestDefenderAt(recording, targetId, tick));
  const atCommit = at(kt.commitTick);
  const atRelease = at(kt.throwTick);
  const atArrival = at(kt.arrivalTick);
  let window = null;
  if (targetId && hasFrames(recording)) {
    const s = receiverSeries(recording, targetId, kt.snapTick, kt.throwTick);
    const wins = openWindows(recording, s);
    const ref = kt.commitTick === null ? kt.throwTick : kt.commitTick;
    for (let i = wins.length - 1; i >= 0; i--) {
      if (wins[i].tick0 <= ref) {
        // the window the QB threw into: the last one that had opened by his decision (it may have just shut)
        window = { ...wins[i], openAtDecision: wins[i].tick1 >= ref };
        break;
      }
    }
  }
  return {
    targetId,
    throwaway: kt.throwaway,
    commitTick: kt.commitTick,
    commitT: commit ? commit.t : null,
    commitText: commit ? commit.text : null,
    releaseTick: kt.throwTick,
    releaseT: release ? release.t : null,
    releaseText: release ? release.text : null,
    arrivalTick: kt.arrivalTick,
    arrivalT: kt.arrivalTick === null ? null : tickTime(recording, kt.arrivalTick),
    type: rd.type || cd.throwType || null,
    speed: isNum(rd.speed) ? rd.speed : null,
    distance: isNum(rd.dist) ? rd.dist : isNum(cd.dist) ? cd.dist : null,
    flightTime: isNum(rd.eta) ? rd.eta : isNum(cd.flightTime) ? cd.flightTime : null,
    missYd: isNum(rd.missYd) ? rd.missYd : null,
    pressureAtRelease: isNum(rd.pressure) ? rd.pressure : null,
    anticipation: cd.anticipation === true,
    how: cd.how || null,
    aimX: isNum(rd.aimX) ? rd.aimX : null,
    aimY: isNum(rd.aimY) ? rd.aimY : null,
    catchX: isNum(cd.catchX) ? cd.catchX : null,
    catchY: isNum(cd.catchY) ? cd.catchY : null,
    sepAtCommit: isNum(cd.sep) ? cd.sep : atCommit ? atCommit.dist : null,
    sepAtRelease: atRelease ? atRelease.dist : null,
    sepAtArrival: atArrival ? atArrival.dist : null,
    closestAtRelease: atRelease,
    closestAtArrival: atArrival,
    windowYards: isNum(cd.projSep) ? cd.projSep : null,
    windowScore: isNum(cd.windowScore) ? cd.windowScore : null,
    laneBlocked: cd.laneBlocked === true,
    estCompletionProb: isNum(cd.compProb) ? cd.compProb : result && isNum(result.estCompletionProb) ? result.estCompletionProb : null,
    estInterceptionProb: isNum(cd.intRisk) ? cd.intRisk : result && isNum(result.estInterceptionProb) ? result.estInterceptionProb : null,
    window,
  };
}

function row(key, label, value, extra) {
  const r = { key, label, value: value === null || value === undefined ? '-' : String(value) };
  if (extra) {
    if (isNum(extra.tick)) r.tick = extra.tick;
    if (extra.players) r.players = extra.players;
    if (extra.hint) r.hint = extra.hint;
  }
  return r;
}

function who(recording, id) {
  if (!id) return '-';
  const c = playerCard(recording, id);
  return c.name ? `${id} (${c.name})` : id;
}

function buildSections(recording, rep) {
  const r = rep.result || {};
  const th = rep.throw;
  const kt = rep.ticks;
  const out = [];

  const res = [
    row('outcome', 'Play result', rep.outcomeText, { tick: kt.endTick }),
    row('yards', 'Total yards', isNum(r.yards) ? txtYd(r.yards) : '-', { hint: 'Net yards gained or lost.' }),
    row('air', 'Air yards', isNum(r.airYards) ? txtYd(r.airYards) : '-', { tick: kt.arrivalTick, hint: 'How far past the line of scrimmage the ball was caught or aimed.' }),
    row('yac', 'Yards after catch', isNum(r.yac) ? txtYd(r.yac) : '-', { tick: kt.catchTick }),
  ];
  if (r.firstDown) res.push(row('first', 'First down', 'Yes'));
  if (r.tacklerId) res.push(row('tackler', 'Tackled by', who(recording, r.tacklerId), { tick: kt.endTick, players: [r.tacklerId] }));
  if (r.interceptedById) res.push(row('int', 'Intercepted by', who(recording, r.interceptedById), { tick: kt.arrivalTick, players: [r.interceptedById] }));
  out.push({ id: 'result', title: 'Result', rows: res });

  const qb = [
    row('ttt', 'Time to throw', isNum(r.timeToThrow) ? txtTime(r.timeToThrow) : 'No throw', { tick: kt.throwTick, hint: 'Snap to ball release.' }),
    row('ttp', 'Time to pressure', isNum(r.timeToPressure) ? txtTime(r.timeToPressure)
      : th && isNum(th.pressureAtRelease) && th.pressureAtRelease >= PRESSURE_LEVEL ? `No free rusher, but he felt the rush (${txtPct(th.pressureAtRelease)} at release)` : 'Never pressured',
    { tick: rep.pressure.firstTick, hint: 'Snap to the first pressure event: a rusher loose and closing on the quarterback. Rushers still being blocked can be felt without one (see Pressure at release).' }),
    row('pocket', 'Pocket duration', isNum(r.pocketDuration) ? txtTime(r.pocketDuration) : '-', { hint: 'How long viable protection existed.' }),
    row('target', 'Targeted receiver', th && th.targetId ? `${who(recording, th.targetId)}${rep.targetRoute ? ` - ${routeLabel(rep.targetRoute)}` : ''}` : 'None', { tick: kt.commitTick, players: th && th.targetId ? [th.targetId] : null }),
    row('reads', 'Read progression', rep.readSequence.length ? rep.readSequence.join(' > ') : '-', { hint: 'The receivers the quarterback actually looked at, in order.' }),
  ];
  if (th && !th.throwaway) {
    qb.push(row('comp', 'Est. completion, at the decision', txtPct(th.estCompletionProb), { tick: kt.commitTick, hint: 'The quarterback model\'s estimate when he decided to throw.' }));
    qb.push(row('int', 'Est. interception, at the decision', txtPct(th.estInterceptionProb), { tick: kt.commitTick }));
    if (r && isNum(r.estCompletionProb)) qb.push(row('comp-rel', 'Est. completion, at release', txtPct(r.estCompletionProb), { tick: kt.throwTick, hint: 'His estimate again as the ball left his hand, after the windup: the picture has usually moved.' }));
    if (r && isNum(r.estInterceptionProb)) qb.push(row('int-rel', 'Est. interception, at release', txtPct(r.estInterceptionProb), { tick: kt.throwTick }));
  }
  out.push({ id: 'qb', title: 'Quarterback', rows: qb });

  if (th) {
    const t = [];
    if (th.commitT !== null) t.push(row('commit', 'Decision to throw', txtTime(th.commitT), { tick: th.commitTick, hint: th.commitText }));
    t.push(row('release', 'Ball released', txtTime(th.releaseT), { tick: th.releaseTick, hint: th.releaseText }));
    if (th.type) t.push(row('type', 'Throw', `${th.type}${isNum(th.speed) ? `, ${th.speed.toFixed(1)} yd/s` : ''}${isNum(th.distance) ? `, ${txtYd(th.distance)}` : ''}${isNum(th.flightTime) ? `, ${txtTime(th.flightTime)} in the air` : ''}`));
    if (!th.throwaway) {
      t.push(row('sep-commit', 'Separation at the decision', txtYd(th.sepAtCommit), { tick: th.commitTick }));
      t.push(row('sep-release', 'Separation at release', txtYd(th.sepAtRelease), { tick: th.releaseTick, players: th.closestAtRelease ? [th.targetId, th.closestAtRelease.id] : null }));
      t.push(row('sep-arrival', 'Separation at ball arrival', txtYd(th.sepAtArrival), { tick: th.arrivalTick, players: th.closestAtArrival ? [th.targetId, th.closestAtArrival.id] : null }));
      t.push(row('window', 'Throwing window', isNum(th.windowYards) ? `${txtYd(th.windowYards)} at arrival${th.window ? `, open ${txtTime(th.window.t0)} to ${txtTime(isNum(th.commitT) && th.window.t1 > th.commitT ? th.commitT : th.window.t1)}${th.window.openAtDecision ? ' (still open at the decision)' : ''}` : ''}` : '-',
        { tick: th.window ? th.window.tick0 : th.commitTick, hint: 'Projected gap to the nearest defender when the ball gets there. The open interval is the evaluator\'s window for this receiver on every tick up to the decision - computed whether or not the quarterback was looking at him.' }));
      if (th.closestAtRelease) {
        t.push(row('closest', 'Closest defender at release', `${th.closestAtRelease.id} at ${txtYd(th.closestAtRelease.dist)} - ${assignmentText(recording, th.closestAtRelease.id, th.releaseTick) || 'no assignment'}`,
          { tick: th.releaseTick, players: [th.closestAtRelease.id] }));
      }
    }
    if (isNum(th.missYd)) t.push(row('miss', 'Ball placement', `${txtYd(th.missYd)} off the aim point`, { tick: th.arrivalTick }));
    if (isNum(th.pressureAtRelease)) t.push(row('heat', 'Pressure at release', txtPct(th.pressureAtRelease), { tick: th.releaseTick }));
    out.push({ id: 'throw', title: 'The throw', rows: t });
  }

  const cov = rep.coverage;
  const c = [];
  if (cov.calledName) c.push(row('called', 'Coverage called', cov.calledName));
  if (cov.structure) c.push(row('structure', 'Assignments at the snap', cov.structure));
  if (cov.presnapGuess || cov.presnapShell) {
    c.push(row('pre', 'QB\'s pre-snap read', `${cov.presnapShell || '?'} shell${cov.presnapGuess ? ` - expects ${cov.presnapGuess}` : ''}${cov.presnapMisread ? ' (misread)' : ''}`, { tick: cov.presnapTick, hint: cov.presnapText }));
  }
  if (cov.postsnapShell) {
    c.push(row('post', 'QB\'s post-snap read', `${cov.postsnapShell} shell${cov.postsnapGuess ? ` (${cov.postsnapGuess})` : ''}${cov.rotated ? ' - the defense rotated' : ''}${cov.lateConfirm ? ', confirmed late' : ''}`,
      { tick: cov.postsnapTick, hint: cov.postsnapText }));
  }
  if (c.length) out.push({ id: 'coverage', title: 'Coverage', rows: c });

  return out;
}

/**
 * The post-play telemetry report.
 *   recording  the engine's Recording (frames optional)
 *   result     the engine's Result (defaults to recording.result)
 *   events     the event log (defaults to recording.events)
 *   opts       { play? } the PlayConfig that was simulated: only used to name the coverage that was called
 * Returns { ok, reason?, outcome, outcomeText, result, ticks, throw, reads, readSequence, pressure, protection,
 *           coverage, targetRoute, sections: [{ id, title, rows: [{ key, label, value, tick?, players?, hint? }] }] }.
 */
export function buildTelemetry(recording, result, events, opts) {
  const res = result || (recording ? recording.result : null) || null;
  const ev = events || (recording ? recording.events : null) || [];
  if (!res && ev.length === 0) return { ok: false, reason: 'No simulation to report on yet.', sections: [] };
  const kt = keyTicks(recording, ev);
  const th = buildThrow(recording, res, ev, kt);
  const reads = buildReads(recording, ev, kt);
  const routes = recording && recording.statics && recording.statics.routes ? recording.statics.routes : {};
  const rep = {
    ok: true,
    outcome: res ? res.outcome : null,
    outcomeText: outcomeText(res),
    result: res,
    ticks: kt,
    throw: th,
    reads,
    readSequence: res && Array.isArray(res.readSequence) && res.readSequence.length ? res.readSequence.slice() : reads.map((r) => r.targetId),
    pressure: buildPressure(recording, ev, kt),
    protection: buildProtection(recording, ev, kt),
    coverage: buildCoverage(recording, ev, opts),
    targetRoute: th && th.targetId && routes[th.targetId] ? routes[th.targetId].name : null,
    sections: [],
  };
  rep.sections = buildSections(recording, rep);
  return rep;
}
