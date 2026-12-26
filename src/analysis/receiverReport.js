// GRIDIRON LAB - individual receiver analytics (docs/SPEC.txt section 11, "Individual Receiver Analytics").
//
//   buildReceiverReports(recording, result, events, opts) -> { ok, receivers: [ReceiverReport], targetId, ticks }
//   buildReceiverReport(recording, result, events, receiverId, opts) -> ReceiverReport | null
//   chartSeries(report, opts) -> { separation: [{ x, y }], window: [{ x, y }] }   (points for src/ui/charts.js)
//
// One report for EVERY eligible receiver, targeted or not. Pure and deterministic: everything is measured from the
// recorded frames (positions, the per-tick separation / window / lane metrics, the quarterback's read id) and from
// the event log (route breaks, the quarterback's logged decisions with their numbers). Nothing is re-simulated.
//
// Two different things are kept apart on purpose (the owner's spec asks for it):
//   * physical separation  - yards to the nearest defender right now (Frame.m.sep);
//   * the passing window   - what the quarterback model judged he could actually throw into: projected separation
//                            when the ball would arrive, with the throwing lane clear (Frame.m.win, Frame.m.lane).
// A receiver can be 5 yards from anybody and still have no window (a defender in the lane, or one closing on the
// catch point), and a tightly covered receiver can have a window (leverage, the defender moving away).

import { frameCount } from '../sim/recording.js';
import {
  WINDOW_OPEN_SCORE, SEPARATED_YD, isNum, round, txtTime, txtYd, txtPct, routeLabel, hasFrames, playerIndex, playerCard,
  eligibleIds, tickTime, clampTick, posAt, keyTicks, receiverSeries, intervalsWhere, assignmentText, eventsOf,
  firstEvent, lastEvent,
} from './telemetry.js';

/** How far a receiver has to move from his snap spot before the report says he is "off the line". */
export const RELEASE_YD = 2;
/** A defender this close at the snap is pressing him. */
export const PRESS_YD = 2.5;

const DECISION_TYPES = ['read_start', 'read_reject', 'read_progress', 'lane_blocked', 'window_open', 'window_closed', 'anticipation', 'throw_commit', 'throw_release'];

const REASON_TEXT = {
  not_released: 'he was not into his route yet',
  out_of_range: 'the throw was out of range',
  lane_blocked: 'a defender was in the throwing lane',
  tight_coverage: 'the coverage was too tight',
  closing_defender: 'a defender was closing on the catch point',
  covered_now: 'he was covered at that moment',
  int_risk: 'the interception risk was too high',
  low_completion: 'the completion chance was too low',
  pre_break: 'he had not made his break yet',
  short_of_sticks: 'the throw was short of the sticks',
  touch_over_lane: 'it needed a touch throw over a defender',
  back_shoulder: 'only a back-shoulder throw was there',
  out_of_cone: 'he was outside the quarterback\'s field of vision',
};

/** Reason codes of a QB evaluation -> plain-English phrases. */
export function reasonPhrases(codes) {
  const out = [];
  const list = Array.isArray(codes) ? codes : [];
  for (let i = 0; i < list.length; i++) out.push(REASON_TEXT[list[i]] || String(list[i]).replace(/_/g, ' '));
  return out;
}

function pathLength(recording, idx, fromTick, toTick) {
  if (!hasFrames(recording) || idx < 0) return null;
  const s = recording.meta.stride;
  const a = clampTick(recording, fromTick);
  const b = clampTick(recording, toTick);
  let len = 0;
  for (let i = a + 1; i <= b; i++) {
    const p0 = recording.frames[i - 1].p;
    const p1 = recording.frames[i].p;
    const dx = p1[idx * s] - p0[idx * s];
    const dy = p1[idx * s + 1] - p0[idx * s + 1];
    len += Math.sqrt(dx * dx + dy * dy);
  }
  return round(len, 1);
}

function buildRelease(recording, idx, series, kt) {
  if (!hasFrames(recording) || idx < 0) return null;
  const start = posAt(recording, kt.snapTick, idx);
  let tick = null;
  const p = {};
  for (let i = clampTick(recording, kt.snapTick); i <= clampTick(recording, kt.endTick); i++) {
    posAt(recording, i, idx, p);
    const dx = p.x - start.x;
    const dy = p.y - start.y;
    if (dx * dx + dy * dy >= RELEASE_YD * RELEASE_YD) {
      tick = i;
      break;
    }
  }
  const sep0 = series.sep.length ? series.sep[0] : null;
  const nd0 = series.nd.length && series.nd[0] >= 0 ? recording.meta.playerIds[series.nd[0]] : null;
  const pressed = isNum(sep0) && sep0 <= PRESS_YD;
  let text;
  if (tick === null) text = 'Never got off his spot.';
  else {
    text = `Off the line in ${txtTime(tickTime(recording, tick))}`;
    if (nd0 && isNum(sep0)) text += pressed ? ` against press by ${nd0} (${txtYd(sep0)} away at the snap).` : `, free release (${nd0} was ${txtYd(sep0)} off at the snap).`;
    else text += '.';
  }
  return { tick, t: tick === null ? null : tickTime(recording, tick), pressed, defenderId: nd0, cushion: isNum(sep0) ? round(sep0, 2) : null, text };
}

function buildBreaks(events, id) {
  return eventsOf(events, 'route_break', (e) => e.actor === id).map((e) => {
    const d = e.data || {};
    return {
      t: e.t, tick: e.tick, angleDeg: isNum(d.angleDeg) ? d.angleDeg : null, depth: isNum(d.depth) ? d.depth : null,
      speedIn: isNum(d.speedIn) ? d.speedIn : null, speedOut: isNum(d.speedOut) ? d.speedOut : null, cut: d.cut || null, text: e.text,
    };
  });
}

function mainBreak(breaks) {
  let best = null;
  for (let i = 0; i < breaks.length; i++) if (best === null || (breaks[i].angleDeg || 0) > (best.angleDeg || 0)) best = breaks[i];
  return best;
}

function valueAtTick(series, tick, key) {
  if (tick === null || !series.ticks.length) return null;
  const i = tick - series.ticks[0];
  if (i < 0 || i >= series.ticks.length || series.ticks[i] !== tick) return null;
  return series[key][i];
}

// Max / average are measured from the moment he is off the line (the pre-snap cushion is not "separation") until the
// quarterback no longer has the ball.
function buildSeparation(recording, series, kt, brk, fromTick) {
  const out = { max: null, maxTick: null, maxT: null, avg: null, atBreak: null, atRelease: null, atArrival: null, atEnd: null };
  const lastPre = kt.qbEndTick;
  let sum = 0;
  let n = 0;
  for (let i = 0; i < series.ticks.length; i++) {
    const v = series.sep[i];
    if (series.ticks[i] > lastPre || series.ticks[i] < fromTick || !isNum(v)) continue;
    sum += v;
    n++;
    if (out.max === null || v > out.max) {
      out.max = v;
      out.maxTick = series.ticks[i];
    }
  }
  if (n) out.avg = round(sum / n, 2);
  if (out.max !== null) {
    out.max = round(out.max, 2);
    out.maxT = tickTime(recording, out.maxTick);
  }
  const at = (tick) => {
    const v = valueAtTick(series, tick, 'sep');
    return isNum(v) ? round(v, 2) : null;
  };
  out.atBreak = brk ? at(brk.tick) : null;
  out.atRelease = at(kt.throwTick);
  out.atArrival = at(kt.arrivalTick);
  out.atEnd = series.ticks.length ? at(series.ticks[series.ticks.length - 1]) : null;
  return out;
}

function buildLooks(recording, id, kt) {
  if (!hasFrames(recording)) return [];
  const ticks = [];
  const a = clampTick(recording, kt.snapTick);
  const b = clampTick(recording, kt.qbEndTick);
  for (let i = a; i <= b; i++) ticks.push(i);
  return intervalsWhere(recording, ticks, (i) => {
    const q = recording.frames[ticks[i]].qb;
    return !!q && q.readId === id;
  });
}

function overlapSeconds(recording, a, b) {
  const dt = recording.meta.dt;
  let ticks = 0;
  for (let i = 0; i < a.length; i++) {
    for (let k = 0; k < b.length; k++) {
      const lo = Math.max(a[i].tick0, b[k].tick0);
      const hi = Math.min(a[i].tick1, b[k].tick1);
      if (hi >= lo) ticks += hi - lo + 1;
    }
  }
  return round(ticks * dt, 2);
}

function projectedCatch(recording, decisions, losX) {
  for (let i = decisions.length - 1; i >= 0; i--) {
    const d = decisions[i].data;
    if (d && isNum(d.catchX) && isNum(d.catchY)) {
      return { x: d.catchX, y: d.catchY, depth: isNum(losX) ? round(d.catchX - losX, 1) : null, tick: decisions[i].tick, t: decisions[i].t, projSep: isNum(d.projSep) ? d.projSep : null };
    }
  }
  return null;
}

function primaryDefender(recording, series, kt) {
  const count = {};
  let total = 0;
  for (let i = 0; i < series.ticks.length; i++) {
    if (series.ticks[i] > kt.qbEndTick || series.nd[i] < 0) continue;
    const id = recording.meta.playerIds[series.nd[i]];
    count[id] = (count[id] || 0) + 1;
    total++;
  }
  let best = null;
  const ids = Object.keys(count).sort();
  for (let i = 0; i < ids.length; i++) if (best === null || count[ids[i]] > count[best]) best = ids[i];
  return best === null ? null : { id: best, share: round(count[best] / total, 2) };
}

function progressionOrder(events) {
  const pre = firstEvent(events, 'presnap_read');
  const order = pre && pre.data && Array.isArray(pre.data.order) ? pre.data.order.slice() : [];
  const alerts = pre && pre.data && Array.isArray(pre.data.alerts) ? pre.data.alerts.map((a) => a.id) : [];
  return { order, alerts };
}

function verdictFor(rep, recording, events, kt, th) {
  const id = rep.id;
  const name = `${id}${rep.route.name ? ` (${routeLabel(rep.route.name)})` : ''}`;
  const commit = kt.commitTick === null ? null : lastEvent(events, 'throw_commit', (e) => e.tick === kt.commitTick);
  if (rep.targeted && commit) {
    const d = commit.data || {};
    return {
      thrown: true, tick: commit.tick, t: commit.t, reasons: [],
      text: `Thrown to at ${txtTime(commit.t)}: the quarterback saw ${txtYd(d.projSep)} of room at the catch point, a ${txtPct(d.compProb)} completion chance and ${txtPct(d.intRisk)} interception risk.`
        + (d.how === 'outlet' ? ' Nothing earlier in the progression was there, so he took the outlet.' : d.anticipation ? ' He threw with anticipation, before the break.' : ''),
    };
  }
  if (rep.targeted) return { thrown: true, tick: kt.throwTick, t: kt.throwTick === null ? null : tickTime(recording, kt.throwTick), reasons: [], text: 'The ball went his way.' };
  if (rep.route.role === 'block') return { thrown: false, tick: null, t: null, reasons: [], text: `${id} stayed in to block, so he was never an option.` };

  const rejects = rep.decisions.filter((e) => e.type === 'read_reject' || e.type === 'lane_blocked');
  const endTxt = kt.thrown ? `the ball came out at ${txtTime(tickTime(recording, kt.throwTick))}` : kt.sackTick !== null ? `the quarterback was sacked at ${txtTime(tickTime(recording, kt.sackTick))}`
    : kt.throwaway ? `the quarterback threw it away at ${txtTime(tickTime(recording, kt.throwTick))}` : 'the play ended';
  const unseen = rep.window.unseenIntervals;
  const missed = unseen.length
    ? ` He did have a window from ${txtTime(unseen[0].t0)} to ${txtTime(unseen[0].t1)} while the quarterback was looking elsewhere.` : '';
  if (rejects.length) {
    const last = rejects[rejects.length - 1];
    const reasons = last.data && Array.isArray(last.data.reasons) ? last.data.reasons : [];
    const why = reasonPhrases(reasons.filter((c) => c !== 'out_of_cone'));
    return {
      thrown: false, tick: last.tick, t: last.t, reasons,
      text: `The quarterback read ${name} and came off him at ${txtTime(last.t)}${why.length ? `: ${why.slice(0, 3).join(', ')}` : ''}. ${last.text}${missed}`,
    };
  }
  const prog = progressionOrder(events);
  const target = th && th.targetId ? ` The throw went to ${th.targetId}.` : '';
  if (prog.alerts.indexOf(id) >= 0 && prog.order.indexOf(id) < 0) {
    return {
      thrown: false, tick: unseen.length ? unseen[0].tick0 : kt.snapTick, t: unseen.length ? unseen[0].t0 : 0, reasons: [],
      text: `${name} was a pre-snap alert only: the quarterback checked the look before the snap, did not like it, and went to his normal progression, so ${id} was never read after the snap.${target}${missed}`,
    };
  }
  if (rep.looks.length) {
    const lk = rep.looks[rep.looks.length - 1];
    const still = lk.tick1 >= kt.qbEndTick - 1;
    return {
      thrown: false, tick: lk.tick0, t: lk.t0, reasons: [],
      text: still ? `The quarterback's eyes were on ${name} from ${txtTime(lk.t0)}, but ${endTxt} before he decided.${missed}`
        : `The quarterback looked at ${name} from ${txtTime(lk.t0)} to ${txtTime(lk.t1)} and moved on without logging a throw decision.${missed}`,
    };
  }
  const pos = prog.order.indexOf(id);
  let why;
  if (pos >= 0) why = `He was read ${pos + 1} of ${prog.order.length} in the progression and ${endTxt} before the quarterback got to him.`;
  else why = `He was not in the quarterback's progression (${endTxt}).`;
  return { thrown: false, tick: unseen.length ? unseen[0].tick0 : null, t: unseen.length ? unseen[0].t0 : null, reasons: [], text: `The quarterback never looked at ${name}. ${why}${target}${missed}` };
}

/** One receiver's report (null for an id that is not an eligible receiver of this recording). */
export function buildReceiverReport(recording, result, events, receiverId, opts) {
  const res = result || (recording ? recording.result : null) || null;
  const ev = events || (recording ? recording.events : null) || [];
  const ids = eligibleIds(recording);
  if (ids.indexOf(receiverId) < 0) return null;
  const o = opts || {};
  const kt = o.ticks || keyTicks(recording, ev);
  const idx = playerIndex(recording, receiverId);
  const card = playerCard(recording, receiverId);
  const routes = recording.statics && recording.statics.routes ? recording.statics.routes : {};
  const r = routes[receiverId] || null;
  const losX = recording.meta.losX;
  const targetId = res && res.targetId ? res.targetId : null;
  const targeted = targetId === receiverId;

  let plannedDepth = null;
  if (r && Array.isArray(r.points)) for (let i = 0; i < r.points.length; i++) plannedDepth = Math.max(plannedDepth === null ? -Infinity : plannedDepth, r.points[i].x - losX);
  const route = { name: r ? r.name : null, role: r ? r.role : 'block', plannedDepth: plannedDepth === null ? null : round(plannedDepth, 1) };

  const series = receiverSeries(recording, receiverId, kt.snapTick, kt.endTick);
  const breaks = buildBreaks(ev, receiverId);
  const brk = mainBreak(breaks);
  const decisions = [];
  for (let i = 0; i < ev.length; i++) if (ev[i].target === receiverId && DECISION_TYPES.indexOf(ev[i].type) >= 0) decisions.push(ev[i]);

  // window: only while the quarterback still had the ball (the engine stops evaluating at the release)
  const pre = { ticks: [], t: [], sep: [], win: [], lane: [], nd: [] };
  for (let i = 0; i < series.ticks.length && series.ticks[i] <= kt.qbEndTick; i++) {
    pre.ticks.push(series.ticks[i]);
    pre.t.push(series.t[i]);
    pre.sep.push(series.sep[i]);
    pre.win.push(series.win[i]);
    pre.lane.push(series.lane[i]);
    pre.nd.push(series.nd[i]);
  }
  // a receiver who is still on his spot (or still pass-blocking before a check release) is not "open" yet
  const release = buildRelease(recording, idx, series, kt);
  const liveTick = release && release.tick !== null ? release.tick : kt.endTick + 1;
  const openIntervals = hasFrames(recording)
    ? intervalsWhere(recording, pre.ticks, (i) => pre.ticks[i] >= liveTick && pre.win[i] >= WINDOW_OPEN_SCORE && !pre.lane[i]) : [];
  const sepIntervals = hasFrames(recording)
    ? intervalsWhere(recording, pre.ticks, (i) => pre.ticks[i] >= liveTick && isNum(pre.sep[i]) && pre.sep[i] >= SEPARATED_YD) : [];
  const looks = buildLooks(recording, receiverId, kt);
  const dt = recording.meta.dt;
  const sumDur = (list) => round(list.reduce((s, x) => s + (x.tick1 - x.tick0 + 1), 0) * dt, 2);
  const timeOpen = sumDur(openIntervals);
  const seenOpen = hasFrames(recording) ? overlapSeconds(recording, openIntervals, looks) : 0;
  // parts of open windows during which the QB's eyes were NOT on him (at least 0.1 s)
  const unseenIntervals = [];
  if (hasFrames(recording)) {
    const lookTick = {};
    for (let i = 0; i < looks.length; i++) for (let t = looks[i].tick0; t <= looks[i].tick1; t++) lookTick[t] = true;
    for (let i = 0; i < openIntervals.length; i++) {
      const ticks = [];
      for (let t = openIntervals[i].tick0; t <= openIntervals[i].tick1; t++) ticks.push(t);
      const parts = intervalsWhere(recording, ticks, (k) => !lookTick[ticks[k]]);
      for (let k = 0; k < parts.length; k++) if (parts[k].dur >= 0.1) unseenIntervals.push(parts[k]);
    }
  }
  let laneTicks = 0;
  for (let i = 0; i < pre.lane.length; i++) if (pre.lane[i]) laneTicks++;

  // route: from the snap until the ball got there (or the play ended)
  const routeEndTick = kt.arrivalTick !== null ? kt.arrivalTick : kt.endTick;
  const refTick = kt.throwTick !== null ? kt.throwTick : kt.qbEndTick;
  const ndIdx = valueAtTick(series, refTick, 'nd');
  const ndId = isNum(ndIdx) && ndIdx >= 0 ? recording.meta.playerIds[ndIdx] : null;
  const ndDist = valueAtTick(series, refTick, 'sep');
  const prim = hasFrames(recording) ? primaryDefender(recording, series, kt) : null;

  const rep = {
    id: receiverId,
    label: card.label || receiverId,
    pos: card.pos,
    name: card.name,
    num: card.num,
    targeted,
    route,
    release,
    breaks,
    mainBreak: brk,
    routeDuration: hasFrames(recording) ? round(tickTime(recording, routeEndTick), 2) : null,
    routeEndTick,
    distance: pathLength(recording, idx, kt.snapTick, routeEndTick),
    separation: buildSeparation(recording, series, kt, brk, liveTick),
    window: {
      timeOpen,
      timeSeparated: sumDur(sepIntervals),
      timeLaneBlocked: round(laneTicks * dt, 2),
      intervals: openIntervals,
      earliest: openIntervals.length ? { tick: openIntervals[0].tick0, t: openIntervals[0].t0 } : null,
      latest: openIntervals.length ? { tick: openIntervals[openIntervals.length - 1].tick1, t: openIntervals[openIntervals.length - 1].t1 } : null,
      seenOpen,
      unseenIntervals,
    },
    projectedCatch: projectedCatch(recording, decisions, losX),
    nearest: ndId ? { id: ndId, dist: isNum(ndDist) ? round(ndDist, 2) : null, tick: refTick, t: tickTime(recording, refTick), assignment: assignmentText(recording, ndId, refTick) } : null,
    primaryDefender: prim ? { id: prim.id, share: prim.share, assignment: assignmentText(recording, prim.id, kt.snapTick) } : null,
    looks,
    lookTime: sumDur(looks),
    decisions: decisions.map((e) => ({ t: e.t, tick: e.tick, type: e.type, text: e.text, data: e.data || null })),
    series: { ticks: series.ticks, t: series.t, sep: series.sep, win: series.win, lane: series.lane, nd: series.nd, windowEndTick: kt.qbEndTick },
    verdict: null,
  };
  rep.verdict = verdictFor(rep, recording, ev, kt, o.throw || (targetId ? { targetId } : null));
  return rep;
}

/** Reports for every eligible receiver, in formation order. */
export function buildReceiverReports(recording, result, events, opts) {
  const res = result || (recording ? recording.result : null) || null;
  const ev = events || (recording ? recording.events : null) || [];
  const ids = eligibleIds(recording);
  if (!recording || !recording.meta || ids.length === 0) return { ok: false, reason: 'No simulation to report on yet.', receivers: [], targetId: null, ticks: null };
  const kt = keyTicks(recording, ev);
  const receivers = [];
  for (let i = 0; i < ids.length; i++) {
    const rep = buildReceiverReport(recording, res, ev, ids[i], { ...(opts || {}), ticks: kt });
    if (rep) receivers.push(rep);
  }
  return { ok: true, receivers, targetId: res && res.targetId ? res.targetId : null, ticks: kt, frames: frameCount(recording) };
}

/**
 * Chart points for one report: separation in yards for the whole play, window openness in percent while the
 * quarterback held the ball (a gap afterwards). opts.every keeps one sample in N (default 2 = 30 per second); the
 * tick of each kept sample is returned in `ticks` so a chart x can be mapped back to a replay tick.
 */
export function chartSeries(report, opts) {
  const every = opts && opts.every > 0 ? Math.round(opts.every) : 2;
  const s = report && report.series ? report.series : null;
  const out = { separation: [], window: [], lane: [], ticks: [] };
  if (!s) return out;
  for (let i = 0; i < s.ticks.length; i++) {
    if (i % every !== 0 && i !== s.ticks.length - 1) continue;
    out.ticks.push(s.ticks[i]);
    out.separation.push({ x: s.t[i], y: isNum(s.sep[i]) ? round(s.sep[i], 2) : null });
    const inPocket = s.ticks[i] <= s.windowEndTick;
    out.window.push({ x: s.t[i], y: inPocket ? Math.round(s.win[i] * 100) : null });
    out.lane.push({ x: s.t[i], y: inPocket ? (s.lane[i] ? 100 : 0) : null });
  }
  return out;
}

/** The share of WINDOW_OPEN_SCORE as a percent (the "open" line on the window chart). */
export const WINDOW_OPEN_PCT = Math.round(WINDOW_OPEN_SCORE * 100);
