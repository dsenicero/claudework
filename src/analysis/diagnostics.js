// GRIDIRON LAB - plain-English diagnostics of one play (docs/SPEC.txt section 11, "Defensive Diagnostics").
//
//   buildDiagnostics(recording, result, events, opts) -> { ok, headline, offenseSummary, defenseSummary, items, counts }
//
// Every item is tied to a timestamp and to the players involved, so the UI can jump the replay there and ring them:
//   { id, t, tick, side: 'offense' | 'defense', tone: 'good' | 'bad' | 'neutral', category, title, text, players: [ids] }
// `side` is whose behaviour the item describes and `tone` is how it went FOR THAT SIDE: defense + good is a defensive
// win (a pass-off, a lane taken away, a sack), defense + bad a breakdown (blown assignment, late reaction, a defender
// covering grass), offense + good / bad likewise. Defensive successes are explained as thoroughly as offensive ones.
//
// Pure and deterministic. Grounded: each sentence is built from a logged simulation event (its own text and numbers)
// or from positions / assignments / per-tick metrics measured in the recording at a stated tick. Nothing is inferred
// from the play design, and nothing is re-simulated.

import { assignmentsAt } from '../sim/recording.js';
import {
  PRESSURE_DIST_YD, PRESSURE_LEVEL, isNum, round, txtTime, txtYd, txtPct, routeLabel, hasFrames, playerIndex, eligibleIds, tickTime, clampTick,
  distAt, distToPoint, defenderIndices, keyTicks, assignmentText, nearestDefenderAt, firstEvent, lastEvent,
} from './telemetry.js';
import { buildReceiverReports, reasonPhrases } from './receiverReport.js';

/** A defender whose reaction to a route break (perception delay + reaction time) reaches this is called late. */
export const LATE_RECOGNITION_S = 0.4;
/** A defender who needs this long to break on a thrown ball is called late. */
export const LATE_BREAK_S = 0.35;
/** A zone defender with no eligible receiver within this many yards at the release is "covering grass". */
export const GRASS_YD = 10;
/** A deep / off defender this far from the receiver at the catch gave up the completion with his cushion. */
export const CUSHION_YD = 3.5;
/** ... and he must be at least this much deeper than the receiver to be called "over the top". */
export const CUSHION_DEPTH_YD = 3;
/** An open window the quarterback never looked at is reported when it lasted at least this long. */
export const MISSED_WINDOW_S = 0.3;
/** A throw that lands this far from the aim point is called off target. */
export const OFF_TARGET_YD = 1;

export const DIAGNOSTIC_CATEGORIES = Object.freeze([
  Object.freeze({ id: 'result', label: 'Result' }),
  Object.freeze({ id: 'window', label: 'Windows' }),
  Object.freeze({ id: 'coverage', label: 'Coverage' }),
  Object.freeze({ id: 'assignment', label: 'Assignments' }),
  Object.freeze({ id: 'reaction', label: 'Reactions' }),
  Object.freeze({ id: 'pressure', label: 'Pass rush' }),
  Object.freeze({ id: 'qb', label: 'Quarterback' }),
  Object.freeze({ id: 'ball', label: 'At the catch' }),
  Object.freeze({ id: 'tackling', label: 'After the catch' }),
]);

function routeOf(recording, id) {
  const r = recording && recording.statics && recording.statics.routes ? recording.statics.routes[id] : null;
  return r && r.name ? routeLabel(r.name) : null;
}

function named(recording, id) {
  const r = routeOf(recording, id);
  return r ? `${id}'s ${r}` : id;
}

function isRushAssignment(a) {
  return !!a && (a.type === 'rush' || (a.type === 'blitz' && !a.sim));
}

/** Coverage defenders (not rushing at that tick) sorted by distance to a field point: [{ id, idx, dist, assignment }]. */
function coverageNear(recording, tick, x, y) {
  const out = [];
  if (!hasFrames(recording)) return out;
  const asg = assignmentsAt(recording, clampTick(recording, tick));
  const defs = defenderIndices(recording);
  for (let i = 0; i < defs.length; i++) {
    const id = recording.meta.playerIds[defs[i]];
    if (isRushAssignment(asg[id])) continue;
    out.push({ id, idx: defs[i], dist: distToPoint(recording, tick, defs[i], x, y), assignment: assignmentText(recording, id, tick) });
  }
  out.sort((a, b) => a.dist - b.dist || (a.id < b.id ? -1 : 1));
  return out;
}

/** The eligible receiver closest to a defender at a tick, optionally excluding one id: { id, dist } or null. */
function nearestReceiverTo(recording, tick, defIdx, excludeId) {
  const ids = eligibleIds(recording);
  let best = null;
  for (let i = 0; i < ids.length; i++) {
    if (ids[i] === excludeId) continue;
    const d = distAt(recording, tick, defIdx, playerIndex(recording, ids[i]));
    if (d !== null && (best === null || d < best.dist)) best = { id: ids[i], dist: d };
  }
  return best;
}

/**
 * Why the target's window was there when the quarterback decided: who the nearest coverage defenders to the catch
 * point were, how far away, and which other route each of them was closer to. Returns { text, players } or null.
 */
function explainWindow(recording, commit, th) {
  if (!commit || !hasFrames(recording)) return null;
  const d = commit.data || {};
  const targetId = commit.target;
  if (!isNum(d.catchX) || !isNum(d.catchY) || !targetId) return null;
  const near = coverageNear(recording, commit.tick, d.catchX, d.catchY).slice(0, 2);
  if (!near.length) return null;
  const players = [targetId];
  const parts = [];
  for (let i = 0; i < near.length; i++) {
    const n = near[i];
    const other = nearestReceiverTo(recording, commit.tick, n.idx, targetId);
    const toTarget = distAt(recording, commit.tick, n.idx, playerIndex(recording, targetId));
    let s = `${i === 0 ? 'the closest coverage defender to the catch point was' : 'The next closest was'} ${n.id}${n.assignment ? ` (${n.assignment})` : ''}, ${txtYd(n.dist)} away`;
    if (other && other.dist < 5 && other.dist < toTarget) {
      s += `, drawn to ${named(recording, other.id)} ${txtYd(other.dist)} from him`;
      if (players.indexOf(other.id) < 0) players.push(other.id);
    }
    parts.push(s);
    players.push(n.id);
  }
  const depth = round(d.catchX - recording.meta.losX, 1);
  let text = '';
  if (th && th.window) {
    text += `The window for ${named(recording, targetId)} opened at ${txtTime(th.window.t0)}`
      + (th.window.openAtDecision ? ` and was still open ${txtTime(round(commit.t - th.window.t0, 2))} later when he decided. ` : ` and lasted ${txtTime(th.window.dur)}. `);
  }
  text += `When the quarterback decided to throw (${txtTime(commit.t)}), ${parts[0]}. ${parts.length > 1 ? `${parts[1]}. ` : ''}`
    + `That left ${txtYd(d.projSep)} of room at the catch point, ${depth >= 0 ? `${txtYd(depth)} past` : `${txtYd(-depth)} behind`} the line of scrimmage.`;
  return { text, players };
}

function push(items, it) {
  const tick = isNum(it.tick) ? it.tick : 0;
  items.push({
    id: '', t: isNum(it.t) ? it.t : 0, tick, side: it.side, tone: it.tone || 'neutral', category: it.category, title: it.title, text: it.text,
    players: (it.players || []).filter((p, i, a) => typeof p === 'string' && p && a.indexOf(p) === i),
  });
}

function ev2(e) {
  return { t: e.t, tick: e.tick };
}

function addEventItems(items, recording, events, kt) {
  const ev = events || [];
  let passOffs = 0;
  let rejects = 0;
  for (let i = 0; i < ev.length; i++) {
    const e = ev[i];
    const d = e.data || {};
    switch (e.type) {
      case 'presnap_read':
        if (d.misread === true) {
          push(items, { ...ev2(e), side: 'offense', tone: 'bad', category: 'qb', title: 'Pre-snap misread', text: e.text, players: ['QB'] });
        }
        break;
      case 'postsnap_confirm':
        if (d.changed === true) {
          push(items, {
            ...ev2(e), side: 'defense', tone: 'good', category: 'coverage', title: 'Disguise: the coverage rotated after the snap',
            text: `${e.text}${d.late === true ? ' The quarterback confirmed it late.' : ''}`, players: ['QB'],
          });
        } else if (d.late === true) {
          push(items, { ...ev2(e), side: 'offense', tone: 'bad', category: 'qb', title: 'Late post-snap confirmation', text: e.text, players: ['QB'] });
        }
        break;
      case 'read_reject':
      case 'lane_blocked': {
        if (rejects >= 8 || !e.target) break;
        rejects++;
        const asgNow = hasFrames(recording) ? assignmentsAt(recording, clampTick(recording, e.tick)) : {};
        const inCoverage = (id) => !!id && !!asgNow[id] && !isRushAssignment(asgNow[id]);
        const laneId = d.laneBlocked === true || e.type === 'lane_blocked' ? d.laneBlockerId || null : null;
        // otherwise credit a defender only when he is actually in coverage (not a pass rusher who happens to be close)
        let defId = laneId;
        if (!defId && inCoverage(d.laneBlockerId)) defId = d.laneBlockerId;
        if (!defId) {
          const nd = nearestDefenderAt(recording, e.target, e.tick);
          defId = nd && inCoverage(nd.id) ? nd.id : null;
        }
        const why = reasonPhrases((Array.isArray(d.reasons) ? d.reasons : []).filter((c) => c !== 'out_of_cone')).slice(0, 2);
        const pre = Array.isArray(d.reasons) && d.reasons.indexOf('pre_break') >= 0 && !d.laneBlocked && !(d.intRisk > 0.2);
        push(items, {
          ...ev2(e), side: 'defense', tone: pre ? 'neutral' : 'good', category: 'coverage',
          // a route given up on before its break is not "covered": nobody had to cover it yet
          title: laneId ? `${laneId} took away the lane to ${e.target}` : pre ? `${e.target} left before his break` : defId ? `${e.target} covered: ${defId}` : `${e.target} not open`,
          text: `${e.text}${why.length ? ` (${why.join('; ')}.)` : ''}`, players: [defId, e.target],
        });
        break;
      }
      case 'anticipation':
        push(items, { ...ev2(e), side: 'offense', tone: 'good', category: 'qb', title: `Anticipation throw to ${e.target}`, text: e.text, players: ['QB', e.target] });
        break;
      case 'window_closed':
        if (/pulls the ball down/i.test(e.text || '')) {
          push(items, { ...ev2(e), side: 'defense', tone: 'good', category: 'coverage', title: `Throw to ${e.target} taken away late`, text: e.text, players: ['QB', e.target, d.laneBlockerId] });
        }
        break;
      case 'recognition': {
        const total = (isNum(d.delay) ? d.delay : 0) + (isNum(d.reaction) ? d.reaction : 0);
        if (total >= LATE_RECOGNITION_S) {
          push(items, { ...ev2(e), side: 'defense', tone: 'bad', category: 'reaction', title: `Late reaction: ${e.actor}`, text: e.text, players: [e.actor, e.target || d.receiver] });
        }
        break;
      }
      case 'false_step':
        push(items, { ...ev2(e), side: 'defense', tone: 'bad', category: 'reaction', title: `False step: ${e.actor}`, text: e.text, players: [e.actor, e.target || d.receiver] });
        break;
      case 'blown_assignment':
        push(items, { ...ev2(e), side: 'defense', tone: 'bad', category: 'assignment', title: `Blown assignment: ${e.actor}`, text: e.text, players: [e.actor, e.target, d.receiver, d.from] });
        break;
      case 'handoff_pass_off':
        if (d.blown === true) {
          push(items, { ...ev2(e), side: 'defense', tone: 'bad', category: 'assignment', title: `Missed pass-off: ${e.actor} to ${e.target}`, text: e.text, players: [e.actor, e.target, d.receiver] });
        } else if (passOffs < 4) {
          passOffs++;
          push(items, { ...ev2(e), side: 'defense', tone: 'good', category: 'assignment', title: `Clean pass-off: ${e.actor} to ${e.target}`, text: e.text, players: [e.actor, e.target, d.receiver] });
        }
        break;
      case 'break_on_ball':
        if (isNum(d.reaction) && d.reaction >= LATE_BREAK_S) {
          push(items, { ...ev2(e), side: 'defense', tone: 'bad', category: 'reaction', title: `Late break on the ball: ${e.actor}`, text: e.text, players: [e.actor] });
        } else if (isNum(d.dist) && d.dist <= 8) {
          push(items, { ...ev2(e), side: 'defense', tone: 'neutral', category: 'reaction', title: `${e.actor} breaks on the ball`, text: e.text, players: [e.actor] });
        }
        break;
      case 'pressure':
        push(items, {
          ...ev2(e), side: 'defense', tone: 'good', category: 'pressure',
          title: `${firstEvent(ev, 'pressure') === e ? 'Pressure source' : 'More pressure'}: ${e.actor}`, text: e.text, players: [e.actor, 'QB'],
        });
        break;
      case 'rush_win':
        if (kt.qbEndTick === null || e.tick <= kt.qbEndTick) {
          push(items, { ...ev2(e), side: 'defense', tone: 'good', category: 'pressure', title: `${e.actor} beats ${e.target}`, text: e.text, players: [e.actor, e.target] });
        }
        break;
      case 'block_win':
        if (kt.qbEndTick === null || e.tick <= kt.qbEndTick) {
          push(items, { ...ev2(e), side: 'offense', tone: 'good', category: 'pressure', title: `${e.actor} wins his block on ${e.target}`, text: e.text, players: [e.actor, e.target] });
        }
        break;
      case 'qb_hit':
        push(items, { ...ev2(e), side: 'defense', tone: 'good', category: 'pressure', title: `Quarterback hit by ${e.actor}`, text: e.text, players: [e.actor, 'QB'] });
        break;
      case 'step_up':
        push(items, { ...ev2(e), side: 'offense', tone: 'neutral', category: 'qb', title: 'Quarterback moves in the pocket', text: e.text, players: ['QB', e.target] });
        break;
      case 'scramble':
        push(items, { ...ev2(e), side: 'offense', tone: 'neutral', category: 'qb', title: 'Quarterback leaves the pocket', text: e.text, players: ['QB'] });
        break;
      case 'tip':
        push(items, { ...ev2(e), side: 'defense', tone: 'good', category: 'ball', title: `Pass tipped by ${e.actor}`, text: e.text, players: [e.actor, e.target] });
        break;
      case 'drop':
        push(items, { ...ev2(e), side: 'offense', tone: 'bad', category: 'ball', title: `Dropped by ${e.actor}`, text: e.text, players: [e.actor] });
        break;
      case 'missed_tackle':
        push(items, { ...ev2(e), side: 'defense', tone: 'bad', category: 'tackling', title: `Missed tackle: ${e.actor}`, text: e.text, players: [e.actor, e.target] });
        break;
      case 'broken_tackle':
        push(items, { ...ev2(e), side: 'defense', tone: 'bad', category: 'tackling', title: 'Broken tackle', text: e.text, players: [e.actor, e.target] });
        break;
      case 'touchdown':
        push(items, { ...ev2(e), side: d.defense ? 'defense' : 'offense', tone: 'good', category: 'result', title: 'Touchdown', text: e.text, players: [e.actor] });
        break;
      default:
        break;
    }
  }
}

function addOutcomeItems(items, recording, result, events, kt, tel) {
  const ev = events || [];
  const res = result || {};
  const th = tel ? tel.throw : null;
  const commit = kt.commitTick === null ? null : lastEvent(ev, 'throw_commit', (e) => e.tick === kt.commitTick);
  const release = lastEvent(ev, 'throw_release');
  const end = lastEvent(ev, 'play_end');
  const endRef = end ? ev2(end) : { t: tickTime(recording, kt.endTick), tick: kt.endTick };
  const targetId = res.targetId || (commit ? commit.target : null);

  // the window the ball was thrown into
  if (commit && kt.thrown) {
    const w = explainWindow(recording, commit, th);
    if (w) {
      push(items, {
        t: th && th.window ? th.window.t0 : commit.t, tick: th && th.window ? th.window.tick0 : commit.tick, side: 'offense', tone: res.outcome === 'complete' ? 'good' : 'neutral', category: 'window',
        title: `Why ${targetId} was the throw`, text: w.text, players: w.players,
      });
    }
    push(items, { ...ev2(commit), side: 'offense', tone: 'neutral', category: 'qb', title: `Decision: throw to ${targetId}`, text: commit.text, players: ['QB', targetId] });
  }

  // ball placement
  if (release && release.data && isNum(release.data.missYd) && release.data.missYd >= OFF_TARGET_YD) {
    const p = release.data.pressure;
    push(items, {
      ...ev2(release), side: 'offense', tone: 'bad', category: 'qb', title: 'Off-target throw',
      text: `The ball was thrown to land ${txtYd(release.data.missYd)} from the aim point${isNum(p) && p >= 0.3 ? `, with ${txtPct(p)} pressure on the quarterback at release` : ''}. ${release.text}`,
      players: ['QB', targetId],
    });
  }

  const caught = kt.catchTick === null ? null : firstEvent(ev, 'catch', (e) => e.tick === kt.catchTick);
  if (caught) {
    const d = caught.data || {};
    push(items, {
      ...ev2(caught), side: 'offense', tone: 'good', category: 'ball', title: `Catch by ${caught.actor}`, text: caught.text,
      players: [caught.actor, d.contestedBy],
    });
    // cushion: the nearest defender at the catch was over the top and well off
    const nd = nearestDefenderAt(recording, caught.actor, caught.tick);
    if (nd && hasFrames(recording) && nd.dist >= CUSHION_YD) {
      const f = recording.frames[clampTick(recording, caught.tick)];
      const s = recording.meta.stride;
      const defDeeper = f.p[nd.idx * s] > f.p[playerIndex(recording, caught.actor) * s] + CUSHION_DEPTH_YD; // really over the top, not a trailer a step deeper
      const asg = assignmentsAt(recording, clampTick(recording, caught.tick))[nd.id];
      if (defDeeper && asg && !isRushAssignment(asg)) {
        push(items, {
          ...ev2(caught), side: 'defense', tone: 'bad', category: 'coverage', title: `Cushion: ${nd.id} was ${txtYd(nd.dist)} off at the catch`,
          text: `${nd.id} (${assignmentText(recording, nd.id, caught.tick)}) stayed over the top, ${txtYd(nd.dist)} from ${named(recording, caught.actor)} when the ball arrived${isNum(d.depth) ? ` ${txtYd(d.depth)} downfield` : ''}. That cushion let the catch be made without a contest.`,
          players: [nd.id, caught.actor],
        });
      }
    }
  }

  const pbu = firstEvent(ev, 'pbu');
  const plays = ev.filter((e) => e.type === 'pbu' || e.type === 'interception');
  for (let i = 0; i < plays.length; i++) {
    const made = plays[i];
    const brk = firstEvent(ev, 'break_on_ball', (e) => e.actor === made.actor && e.tick <= made.tick);
    const bd = brk && brk.data ? brk.data : null;
    push(items, {
      ...ev2(made), side: 'defense', tone: 'good', category: 'ball', title: made.type === 'interception' ? `Interception by ${made.actor}` : `Pass broken up by ${made.actor}`,
      text: `${made.text}${bd ? ` He broke on the ball from ${txtYd(bd.dist)}, ${txtTime(bd.reaction)} after the release.` : ''}`
        + (th && isNum(th.sepAtRelease) && isNum(th.sepAtArrival) && targetId ? ` ${targetId} had ${txtYd(th.sepAtRelease)} of separation when the ball left and ${txtYd(th.sepAtArrival)} when it arrived.` : ''),
      players: [made.actor, targetId || made.target],
    });
  }

  const inc = firstEvent(ev, 'incomplete');
  if (inc && !pbu && !firstEvent(ev, 'drop') && !kt.throwaway) {
    const d = inc.data || {};
    push(items, {
      ...ev2(inc), side: 'offense', tone: 'bad', category: 'ball', title: 'Incomplete',
      text: `${inc.text}${isNum(d.missBy) ? ` The ball came down ${txtYd(d.missBy)} from ${inc.target || 'the receiver'}.` : ''}`, players: [inc.target, 'QB'],
    });
  }

  const sack = firstEvent(ev, 'sack');
  if (sack) {
    const win = firstEvent(ev, 'rush_win', (e) => e.actor === sack.actor && e.tick <= sack.tick);
    push(items, {
      ...ev2(sack), side: 'defense', tone: 'good', category: 'pressure', title: `Sack by ${sack.actor}`,
      text: `${sack.text}${win ? ` He got there after this: ${win.text}` : ''}`, players: [sack.actor, 'QB', win ? win.target : null],
    });
  }

  const away = firstEvent(ev, 'throwaway');
  if (away) {
    push(items, { ...ev2(away), side: 'defense', tone: 'good', category: 'coverage', title: 'Throwaway: nothing was there', text: away.text, players: ['QB'] });
  }

  // clean pocket
  // (not when a rusher had already beaten his block before the ball came out, or the quarterback's own pressure
  //  reading at the release was at the level telemetry calls pressure: that pocket was not clean)
  const shedEarly = kt.throwTick !== null && !!firstEvent(ev, 'rush_win', (e) => e.tick <= kt.throwTick);
  const feltAtRelease = tel && tel.throw && isNum(tel.throw.pressureAtRelease) && tel.throw.pressureAtRelease >= PRESSURE_LEVEL;
  if (tel && tel.pressure && !firstEvent(ev, 'pressure') && !shedEarly && !feltAtRelease && !sack && kt.throwTick !== null && isNum(tel.pressure.minDist) && tel.pressure.minDist > PRESSURE_DIST_YD) {
    push(items, {
      t: tickTime(recording, kt.throwTick), tick: kt.throwTick, side: 'offense', tone: 'good', category: 'pressure', title: 'Clean pocket',
      text: `No rusher got closer than ${txtYd(tel.pressure.minDist)} (${tel.pressure.minDistId} at ${txtTime(tel.pressure.minDistT)}) before the ball came out at ${txtTime(tickTime(recording, kt.throwTick))}.`,
      players: ['QB', tel.pressure.minDistId],
    });
  }

  // yards after the catch
  if (res.outcome === 'complete' && isNum(res.yac) && caught) {
    const nd = nearestDefenderAt(recording, caught.actor, caught.tick);
    if (res.yac >= 5) {
      push(items, {
        t: endRef.t, tick: endRef.tick, side: 'offense', tone: 'good', category: 'tackling', title: `${txtYd(res.yac)} after the catch`,
        text: `${caught.actor} caught it ${txtYd(res.airYards)} downfield${nd ? ` with the nearest defender (${nd.id}) ${txtYd(nd.dist)} away` : ''} and ran for ${txtYd(res.yac)} more`
          + `${res.tacklerId ? ` before ${res.tacklerId} got him down` : ''}.`, players: [caught.actor, nd ? nd.id : null, res.tacklerId],
      });
    } else if (res.tacklerId) {
      push(items, {
        t: endRef.t, tick: endRef.tick, side: 'defense', tone: 'good', category: 'tackling', title: `Quick tackle by ${res.tacklerId}`,
        text: `${res.tacklerId} got ${caught.actor} down after only ${txtYd(res.yac)} after the catch${nd ? `; the nearest defender at the catch was ${nd.id}, ${txtYd(nd.dist)} away` : ''}.`,
        players: [res.tacklerId, caught.actor],
      });
    }
  }

  // defenders covering grass when the ball left
  if (kt.thrown && hasFrames(recording)) {
    const asg = assignmentsAt(recording, clampTick(recording, kt.throwTick));
    const defs = defenderIndices(recording);
    const grass = [];
    for (let i = 0; i < defs.length; i++) {
      const id = recording.meta.playerIds[defs[i]];
      const a = asg[id];
      if (!a || (a.type !== 'zone' && a.type !== 'match')) continue;
      const nr = nearestReceiverTo(recording, kt.throwTick, defs[i], null);
      if (nr && nr.dist >= GRASS_YD) grass.push({ id, nr });
    }
    grass.sort((a, b) => b.nr.dist - a.nr.dist || (a.id < b.id ? -1 : 1));
    for (let i = 0; i < grass.length && i < 2; i++) {
      const g = grass[i];
      push(items, {
        t: tickTime(recording, kt.throwTick), tick: kt.throwTick, side: 'defense', tone: 'bad', category: 'coverage', title: `${g.id} was covering grass`,
        text: `At the release, ${g.id} (${assignmentText(recording, g.id, kt.throwTick)}) had no receiver within ${txtYd(g.nr.dist)}: the closest was ${named(recording, g.nr.id)}. Nobody on the offense was threatening his area.`,
        players: [g.id, g.nr.id],
      });
    }
  }
}

function addMissedWindows(items, recording, receivers, targetId, completed) {
  if (!receivers || !hasFrames(recording)) return;
  for (let i = 0; i < receivers.length; i++) {
    const r = receivers[i];
    if (r.id === targetId || r.route.role === 'block') continue;
    let best = null;
    for (let k = 0; k < r.window.unseenIntervals.length; k++) if (best === null || r.window.unseenIntervals[k].dur > best.dur) best = r.window.unseenIntervals[k];
    if (!best || best.dur < MISSED_WINDOW_S) continue;
    const q = recording.frames[clampTick(recording, best.tick0)].qb;
    const eyes = q && q.readId && q.readId !== r.id ? q.readId : null;
    const nd = nearestDefenderAt(recording, r.id, best.tick0);
    // a back still behind the line (just out of protection) is an outlet that was available, not a missed read
    const fr = recording.frames[clampTick(recording, best.tick0)];
    const ri = playerIndex(recording, r.id);
    const behind = ri >= 0 && fr && fr.p[ri * recording.meta.stride] < recording.meta.losX;
    push(items, {
      // a missed opportunity only counts against the offense when the play did not end in a completion anyway
      t: best.t0, tick: best.tick0, side: 'offense', tone: completed || behind ? 'neutral' : 'bad', category: 'window', title: behind ? `${r.id} was available as an outlet` : `${r.id} was open and not seen`,
      text: `${named(recording, r.id)} ${behind ? 'was uncovered behind the line' : 'had an open window'} from ${txtTime(best.t0)} to ${txtTime(best.t1)}${nd ? ` (nearest defender ${nd.id}, ${txtYd(nd.dist)} away when it opened)` : ''}`
        + `, but the quarterback's eyes were ${eyes ? `on ${eyes}` : 'elsewhere'}.`,
      players: [r.id, eyes, nd ? nd.id : null],
    });
  }
}

function summarize(items, side) {
  const good = items.filter((x) => x.side === side && x.tone === 'good');
  const bad = items.filter((x) => x.side === side && x.tone === 'bad');
  const name = side === 'offense' ? 'Offense' : 'Defense';
  const list = (arr) => arr.slice(0, 3).map((x) => `${x.title} (${txtTime(x.t)})`).join('; ');
  const bits = [];
  if (good.length) bits.push(`${name} did well: ${list(good)}${good.length > 3 ? `; and ${good.length - 3} more` : ''}.`);
  if (bad.length) bits.push(`${name} went wrong: ${list(bad)}${bad.length > 3 ? `; and ${bad.length - 3} more` : ''}.`);
  if (!bits.length) bits.push(`Nothing notable was logged for the ${side}.`);
  return bits.join(' ');
}

/**
 * Diagnostics for one simulated play.
 *   opts = { telemetry? (a buildTelemetry report, reused when given), receivers? (buildReceiverReports().receivers) }
 * Items are sorted by time. `counts` = { offenseGood, offenseBad, defenseGood, defenseBad, neutral }.
 */
export function buildDiagnostics(recording, result, events, opts) {
  const res = result || (recording ? recording.result : null) || null;
  const ev = events || (recording ? recording.events : null) || [];
  if (!res && ev.length === 0) return { ok: false, reason: 'No simulation to diagnose yet.', headline: '', offenseSummary: '', defenseSummary: '', items: [], counts: null };
  const o = opts || {};
  const kt = keyTicks(recording, ev);
  const tel = o.telemetry || null;
  let receivers = o.receivers || null;
  if (!receivers && recording && recording.meta) receivers = buildReceiverReports(recording, res, ev).receivers;

  const items = [];
  addEventItems(items, recording, ev, kt);
  addOutcomeItems(items, recording, res, ev, kt, tel);
  addMissedWindows(items, recording, receivers, res ? res.targetId : null, !!res && res.outcome === 'complete');

  // stable sort by time, then by the order the rules produced them
  const order = items.map((it, i) => i);
  order.sort((a, b) => items[a].tick - items[b].tick || a - b);
  const sorted = order.map((i, k) => ({ ...items[i], id: `d${k + 1}` }));

  const counts = { offenseGood: 0, offenseBad: 0, defenseGood: 0, defenseBad: 0, neutral: 0 };
  for (let i = 0; i < sorted.length; i++) {
    const it = sorted[i];
    if (it.tone === 'neutral') counts.neutral++;
    else counts[`${it.side}${it.tone === 'good' ? 'Good' : 'Bad'}`]++;
  }
  const end = lastEvent(ev, 'play_end');
  return {
    ok: true,
    headline: end ? end.text : res ? String(res.outcome) : '',
    offenseSummary: summarize(sorted, 'offense'),
    defenseSummary: summarize(sorted, 'defense'),
    items: sorted,
    counts,
  };
}

/** Items of one side / tone / category ('all' = no filter on that field). */
export function filterDiagnostics(items, filter) {
  const f = filter || {};
  return (items || []).filter((it) => (!f.side || f.side === 'all' || it.side === f.side)
    && (!f.tone || f.tone === 'all' || it.tone === f.tone)
    && (!f.category || f.category === 'all' || it.category === f.category));
}

/** 'Offense win' | 'Offense error' | 'Defense win' | 'Defense error' | 'Note' */
export function diagnosticLabel(item) {
  if (!item || item.tone === 'neutral') return 'Note';
  return `${item.side === 'offense' ? 'Offense' : 'Defense'} ${item.tone === 'good' ? 'win' : 'error'}`;
}
