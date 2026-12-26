// SIMULATION INTEGRITY RULE 11 (SPEC section 16):
//   "Changing player attributes must produce measurable and logical changes in simulation outcomes."
//
// How the rule is proven: a table of controlled experiments. Each row names ONE attribute of one player (or of one
// unit: "the offensive line", "every coverage defender"), a scenario built so that the attribute is what decides the
// measured thing, and a metric taken from the SIMULATION (true positions from traces, ticks of public events, play
// results over a fixed list of seeds). The scenario is run with the attribute at 40 and at 95 - nothing else differs,
// the seeds are the same - and the metric must move in the football-logical direction by at least a stated margin.
// The margins are "a coach would notice" sizes (tenths of a second, yards, ten-plus percentage points), not epsilons.
//
// WHAT IS VERIFIED WHERE
//   Through full simulation, here (42 of the 43 attributes):
//     Physical    spd acc agi cod str sta
//     Mental      rea prc awr dis
//     Receiving   rel srr mrr drr cth cit ctc
//     Quarterback thp sac mac dac ant pro pka tup
//     Coverage    mcv zcv prs rcv bsk rrc
//     Blocking    pbk anc ftw bwr
//     Pass rush   bsh pmv fmv pur
//     Tackling    tak oft hit
//   Through derive() only (tests/core/attributes.test.js "INTEGRITY 11" - every key changes the derived physical
//   quantities the simulator consumes):
//     rbk  Run Blocking - the prototype simulates pass plays only; there is no run play to measure it on.
//   Every row whose attribute turns out NOT to move its metric fails by name: that is the point of the rule.
//
// Several attributes share a scenario (and a metric) on purpose: the experiment is "same play, one rating changed".
// Set RULE11_PROBE=1 to also print every measurement (used to calibrate the scenarios); it never skips an assertion.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ATTR_KEYS, ATTR_DEFS, derive } from '../../src/core/attributes.js';
import {
  DT, OL_IDS, defaultPlay, routeLab, withRoute, withAttr, withRating, withOverride, withOverrides, withBlockers,
  withProgression, withSituation, withParams, withQbPlan, parkedZone, coverageIdsOf, trace, lastHeldTick, runSeeds, seedList, runPlay,
  firstTick, mean, stddev, fmt, ticksOf,
} from './helpers.js';

const PROBE = process.env.RULE11_PROBE === '1';
const LO = 40;
const HI = 95;
const TRACE_SEEDS = seedList(8, 11100);
const BATCH_SEEDS = seedList(40, 11500);
const CATCH_SEEDS = seedList(140, 11700); // catch-point experiments are binary per play: many seeds (60 was inside the noise)

// ---------------------------------------------------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------------------------------------------------

const RUSH_IDS = ['RE', 'LE', 'DT1', 'DT2'];
const DEF_IDS = ['RE', 'LE', 'DT1', 'DT2', 'MIKE', 'WILL', 'CB1', 'CB2', 'NB', 'FS', 'SS'];
const SOLID_CB = { spd: 88, acc: 88, agi: 86, mcv: 82, rcv: 80, rea: 80, prc: 78, rrc: 78, prs: 80, str: 70 };

/** The split end X alone on a go route; nobody is eligible, so the quarterback holds the ball. */
function goLab() {
  return routeLab(withRoute(defaultPlay(), 'X', 'go'), ['X']);
}

/** Z alone on a breaking route of the given depth. */
function breakLab(template, depth) {
  return routeLab(withRoute(defaultPlay(), 'Z', template, { depth }), ['Z']);
}

/** X on a route against CB1 in man coverage with the given technique (route lab: the ball is held). */
function manLab(template, opts, technique, cushion) {
  let p = defaultPlay({ defense: { coverageId: 'cover1' } });
  p = routeLab(withRoute(p, 'X', template, opts || {}), ['X']);
  p = withAttr(p, 'X', { spd: 90, acc: 90, agi: 88, cod: 88, rel: 80, srr: 85, mrr: 85, drr: 85, str: 65 });
  p = withOverride(p, 'CB1', { type: 'man', targetId: 'X', technique, leverage: 'inside', cushion });
  p = withAttr(p, 'CB1', SOLID_CB);
  return p;
}

/**
 * One receiver, one read, every coverage defender parked far away from him: an uncontested throw. `route` is
 * [receiverId, template, opts]. Used for the quarterback's arm / accuracy / timing and the receiver's hands.
 */
function openThrow(recvId, template, opts) {
  let p = defaultPlay();
  p = withRoute(p, recvId, template, opts || {});
  p = withBlockers(p, ['X', 'Z', 'H', 'Y', 'RB'].filter((id) => id !== recvId));
  p = withProgression(p, [recvId]);
  const side = p.offense.players.find((q) => q.id === recvId).align.dy >= 0 ? -1 : 1; // park them on the other side
  p = withOverrides(p, {
    MIKE: parkedZone(5, 9 * side, 3),
    WILL: parkedZone(6, 13 * side, 3),
    SS: parkedZone(14, 16 * side, 4),
    FS: parkedZone(16, 10 * side, 4),
    CB1: parkedZone(8, 19 * side, 3),
    CB2: parkedZone(12, 21 * side, 3),
    NB: parkedZone(10, 6 * side, 3),
  });
  // a clean pocket: this scenario is about the throw, not the rush
  p = withRating(p, OL_IDS, ['pbk', 'str', 'anc', 'awr', 'agi', 'ftw'], 92);
  p = withRating(p, RUSH_IDS, ['pmv', 'fmv', 'str', 'bsh', 'spd', 'acc'], 65);
  return p;
}

/** The rule-4 picture: Y wide open on a curl but a linebacker parked in the throwing lane; X on a hitch is read 2. */
function secondReadPlay() {
  let p = defaultPlay();
  p = withRoute(p, 'Y', 'curl', { depth: 14 });
  p = withRoute(p, 'X', 'hitch');
  p = withBlockers(p, ['Z', 'H', 'RB']);
  p = withProgression(p, ['Y', 'X']);
  p = withOverrides(p, {
    MIKE: parkedZone(4, -2.9, 3),
    CB1: { type: 'man', targetId: 'X', technique: 'off', leverage: 'inside', cushion: 5 },
    WILL: parkedZone(6, 10, 4),
    SS: parkedZone(20, 14, 6),
    FS: parkedZone(27, 2, 6),
    CB2: parkedZone(20, -21, 6),
    NB: parkedZone(8, -22, 4),
  });
  return p;
}

/**
 * A throw into coverage: the slow-ish split end X is the only read, an elite corner plays him in tight man coverage
 * (`technique`, `cushion`) and the quarterback is told (plan + Coaching-Lab risk slider) to pull the trigger anyway,
 * so the ball arrives with a defender on the receiver: the catch-point ratings decide the play.
 */
function contestedThrow(template, opts, technique, cushion) {
  let p = defaultPlay({ defense: { coverageId: 'cover1' } });
  p = withRoute(p, 'X', template, opts || {});
  p = withBlockers(p, ['Z', 'H', 'Y', 'RB']);
  p = withProgression(p, ['X']);
  p = withOverride(p, 'CB1', { type: 'man', targetId: 'X', technique, leverage: 'inside', cushion });
  p = withAttr(p, 'CB1', { spd: 97, acc: 97, agi: 95, cod: 95, mcv: 97, rcv: 97, rea: 97, prc: 95, rrc: 97, prs: 90, bsk: 75, str: 80, hit: 70 });
  p = withAttr(p, 'X', { spd: 74, acc: 74, agi: 70, cod: 70, mrr: 60, srr: 60, drr: 60, rel: 60, cth: 85, cit: 70, ctc: 70, str: 60 });
  p = withQbPlan(p, { aggressiveness: 1, riskTolerance: 1, minSeparation: 0 });
  p = withParams(p, { qbRiskScale: 3 });
  p = withRating(p, OL_IDS, ['pbk', 'str', 'anc', 'awr', 'agi', 'ftw'], 92);
  p = withRating(p, RUSH_IDS, ['pmv', 'fmv', 'str', 'bsh', 'spd', 'acc'], 65);
  return p;
}

/** Five linemen in man protection against a four-man rush, every rating that matters level at `ol` / `dl`. */
function rushPlay(ol, dl, edgeFree) {
  let p = defaultPlay();
  const man = (id, targetId) => {
    const q = p.offense.players.find((x) => x.id === id);
    q.role = 'block';
    q.block = { rule: 'man', targetId };
  };
  man('LT', 'RE');
  man('LG', 'DT1');
  man('C', 'DT1');
  man('RG', 'DT2');
  man('RT', edgeFree ? 'DT2' : 'LE');
  p.offense.protection.scheme = 'man';
  const rb = p.offense.players.find((x) => x.id === 'RB');
  rb.role = 'route';
  rb.block = null;
  rb.route.releaseDelay = 0;
  p = withRating(p, OL_IDS, ['pbk', 'str', 'anc', 'awr', 'agi', 'ftw'], ol);
  p = withRating(p, RUSH_IDS, ['pmv', 'fmv', 'str', 'bsh', 'spd', 'acc'], dl);
  return p;
}

/** The rush with the ball held (nobody eligible): pressure, hits and sacks are not cut short by a quick throw. */
function rushLab(ol, dl, edgeFree) {
  return routeLab(rushPlay(ol, dl, edgeFree), ['X', 'Z', 'H', 'Y', 'RB']);
}

/** Six rushers against five linemen and a back who has to find the right man. */
function blitzPickup() {
  let p = defaultPlay();
  p = withOverrides(p, {
    WILL: { type: 'blitz', lane: 'B_L', delay: 0 },
    MIKE: { type: 'blitz', lane: 'A_R', delay: 0 },
  });
  return routeLab(p, ['X', 'Z', 'H', 'Y']);
}

/** A quick, safe completion to the slot H in space (shallow cross, everybody else blocks): the play is the tackle. */
function catchAndRun(angle) {
  let p = defaultPlay();
  p = withBlockers(p, ['X', 'Z', 'Y', 'RB']);
  p = withProgression(p, ['H']);
  p = withAttr(p, 'H', { spd: 90, acc: 90, agi: 88, cod: 86, str: 70, cth: 95 });
  p = withRating(p, OL_IDS, ['pbk', 'str', 'anc', 'awr', 'agi', 'ftw'], 92);
  p = withRating(p, RUSH_IDS, ['pmv', 'fmv', 'str', 'bsh', 'spd', 'acc'], 65);
  // Integration fix of the SCENARIO (thresholds unchanged): against the stock Cover 3 drops the hook defender is
  // standing on the catch point, YAC is 1-2 yd whoever is chasing and one long run decides the mean. The underneath
  // defenders are parked a few yards deeper / wider so the catch is made in space and the play becomes what the
  // pursuit and tackling ratings are about: angles to a runner in the open field and one-on-one tackles.
  // (Phase-2 audit, scenario only - thresholds unchanged: zone defenders now break / rally on the throw, so with the
  // hook defenders parked in front of the crosser the first tackler simply drove downhill on the catch and no
  // pursuit ANGLE was involved (pur measured ~0 on 160 seeds). The underneath defenders are parked inside and
  // behind the crosser's path, so the tackle has to be made by running him down on an angle - the play the pursuit
  // and open-field tackling ratings are about.)
  if (angle) return withOverrides(p, { WILL: parkedZone(9, -3, 3), MIKE: parkedZone(9, -11, 3), SS: parkedZone(16, 6, 3), NB: parkedZone(9, -18, 3) });
  // The tackling rows keep the head-up version (a one-on-one tackle in space right after the catch); the shallow
  // cross now reaches its depth before the ball and the ball comes out ~0.2 s earlier, so WILL is parked 3 yd
  // deeper than before to keep the same premise.
  p = withOverrides(p, { WILL: parkedZone(13, 3, 3), MIKE: parkedZone(11, -8, 3), SS: parkedZone(11, 13, 3), NB: parkedZone(9, -16, 3) });
  return p;
}

// ---------------------------------------------------------------------------------------------------------------------
// Metrics (all from the simulation: traces of true positions, public events, results)
// ---------------------------------------------------------------------------------------------------------------------

/** Mean time (s) at which `id` is `depth` yd past the line, over the trace seeds; only ticks with the ball held count. */
function timeToDepth(play, id, depth, seeds = TRACE_SEEDS) {
  const out = [];
  for (const seed of seeds) {
    const t = trace(play, seed, [id], 5);
    const s = t.tr[id];
    const k = firstTick(0, lastHeldTick(t), (i) => s.x[i] - t.losX >= depth);
    if (k >= 0) out.push((k - t.snapTick) * DT);
  }
  return out;
}

/** Yards downfield of `id` at `sec` after the snap (ball still held). */
function downfieldAt(play, id, sec, seeds = TRACE_SEEDS) {
  const out = [];
  for (const seed of seeds) {
    const t = trace(play, seed, [id], sec + 0.2);
    const k = t.snapTick + ticksOf(sec);
    if (k <= lastHeldTick(t)) out.push(t.tr[id].x[k] - t.losX);
  }
  return out;
}

function breakTick(t, id) {
  const e = t.events.find((x) => x.type === 'route_break' && x.actor === id && x.data && x.data.angleDeg >= 45);
  return e ? e.tick : -1;
}

/** Slowest speed (yd/s) of the receiver through his big break. */
function minSpeedThroughBreak(play, id, seeds = TRACE_SEEDS) {
  const out = [];
  for (const seed of seeds) {
    const t = trace(play, seed, [id], 5);
    const b = breakTick(t, id);
    if (b < 0 || b + 30 > lastHeldTick(t)) continue;
    let m = Infinity;
    for (let k = b - 12; k <= b + 30; k++) if (t.tr[id].speed[k] < m) m = t.tr[id].speed[k];
    out.push(m);
  }
  return out;
}

/** Ground (yd) the receiver covers in the 0.8 s that follow his break: how fast he is out of it. */
function groundAfterBreak(play, id, seeds = TRACE_SEEDS) {
  const out = [];
  const span = ticksOf(0.8);
  for (const seed of seeds) {
    const t = trace(play, seed, [id], 5);
    const b = breakTick(t, id);
    if (b < 0 || b + span > lastHeldTick(t)) continue;
    out.push(Math.hypot(t.tr[id].x[b + span] - t.tr[id].x[b], t.tr[id].y[b + span] - t.tr[id].y[b]));
  }
  return out;
}

/** receiver.x - defender.x at `sec`: positive = the receiver is behind the defender. */
function leadAt(play, wr, cb, sec, seeds = TRACE_SEEDS) {
  const out = [];
  for (const seed of seeds) {
    const t = trace(play, seed, [wr, cb], sec + 0.2);
    const k = t.snapTick + ticksOf(sec);
    if (k <= lastHeldTick(t)) out.push(t.tr[wr].x[k] - t.tr[cb].x[k]);
  }
  return out;
}

/** Time (s) from the receiver's break until the defender is moving 2.5+ yd/s in the direction of the break. */
function turnLag(play, wr, cb, seeds = TRACE_SEEDS) {
  const out = [];
  for (const seed of seeds) {
    const t = trace(play, seed, [wr, cb], 5);
    const b = breakTick(t, wr);
    const end = lastHeldTick(t);
    if (b < 0 || b + 30 > end) continue;
    const sign = Math.sign(t.tr[wr].y[b + 30] - t.tr[wr].y[b]);
    const k = firstTick(b - 6, end, (i) => sign * t.tr[cb].vy[i] > 2.5);
    if (k >= 0) out.push((k - b) * DT);
  }
  return out;
}

/** Mean distance (yd) the listed defenders have moved from their alignment `sec` after the snap (ball held). */
function dropDistance(play, ids, sec, seeds = TRACE_SEEDS) {
  const out = [];
  for (const seed of seeds) {
    const t = trace(play, seed, ids, sec + 0.1);
    const k = t.snapTick + ticksOf(sec);
    if (k > lastHeldTick(t)) continue;
    let s = 0;
    for (const d of ids) s += Math.hypot(t.tr[d].x[k] - t.tr[d].x[0], t.tr[d].y[k] - t.tr[d].y[0]);
    out.push(s / ids.length);
  }
  return out;
}

const ARRIVAL = ['catch', 'drop', 'incomplete', 'pbu', 'interception'];
/** Whole plays over the batch seeds. */
function batch(play, seeds = BATCH_SEEDS) {
  return runSeeds(play, seeds);
}

const ev = (row, type) => row.events.find((e) => e.type === type);
const pct = (rows, pred) => {
  let c = 0;
  for (const r of rows) if (pred(r)) c++;
  return rows.length ? [100 * c / rows.length] : [];
};
const targeted = (rows, id) => rows.filter((r) => { const e = ev(r, 'throw_release'); return e && e.target === id; });

/** Seconds from the release to the ball's arrival event (catch / drop / incompletion / breakup / interception). */
function flightTimes(rows) {
  const out = [];
  for (const r of rows) {
    const rel = ev(r, 'throw_release');
    if (!rel) continue;
    const arr = r.events.find((e) => e.tick > rel.tick && ARRIVAL.indexOf(e.type) >= 0);
    if (arr) out.push((arr.tick - rel.tick) * DT);
  }
  return out;
}

/** Distance (yd) between where the ball was aimed and where it was actually sent (the public release record). */
function aimErrors(rows) {
  const out = [];
  for (const r of rows) {
    const rel = ev(r, 'throw_release');
    if (rel && rel.data && Number.isFinite(rel.data.errX) && Number.isFinite(rel.data.errY)) out.push(Math.hypot(rel.data.errX, rel.data.errY));
  }
  return out;
}

const commitTimes = (rows) => rows.filter((r) => ev(r, 'throw_commit')).map((r) => ev(r, 'throw_commit').tick * DT);
const pressureTimes = (rows, cap) => rows.map((r) => { const e = ev(r, 'pressure'); return e ? Math.min(cap, e.tick * DT) : cap; });

// ---------------------------------------------------------------------------------------------------------------------
// The experiments. dir: +1 = the metric must be HIGHER with the attribute at 95, -1 = lower. min = required change.
// ---------------------------------------------------------------------------------------------------------------------

const GO = goLab();
const DIG12 = breakLab('dig', 12);
const OUT5 = breakLab('out', 5);
const DIG_STOCK = routeLab(withRoute(defaultPlay(), 'Z', 'dig', {}), ['Z']);
const COMEBACK_STOCK = routeLab(withRoute(defaultPlay(), 'Z', 'comeback', {}), ['Z']);
const PRESS = manLab('go', null, 'press', 1);
const PRESS_BURNER = withAttr(PRESS, 'X', { spd: 97, acc: 95 });
const OFF_DIG = manLab('dig', { depth: 12 }, 'off', 6);
const ZONE_LAB = routeLab(withRoute(defaultPlay(), 'Y', 'curl', { depth: 10 }), ['Y']); // Cover 3, ball held
const OPEN_CURL = openThrow('Y', 'curl', { depth: 14 });
const OPEN_HITCH = openThrow('Y', 'hitch');
// the deep shot must be taken whatever his deep accuracy is: maximum aggression, risk slider at its maximum
const OPEN_GO = withParams(withQbPlan(openThrow('X', 'go'), { aggressiveness: 1, riskTolerance: 1, minSeparation: 0 }), { qbRiskScale: 3 });
const SECOND = secondReadPlay();
const TRAFFIC = contestedThrow('curl', { depth: 6 }, 'trail', 2); // defender closing on his back at the catch
const HANDS_ON = contestedThrow('hitch', null, 'press', 1); // defender's hands on the ball most of the time
const RUSH_LAB = rushLab(78, 78, false);
const FREE_EDGE = rushPlay(90, 75, true);
const FREE_LAB = rushLab(90, 75, true);
const BLITZ = blitzPickup();
const RAC = catchAndRun(false);
const RAC_ANGLE = catchAndRun(true);
const STOCK = defaultPlay();
// Run blocking in a passing simulator: once the ball is out the linemen are blocking for the catch and run, and how
// long each one stays on the rusher he has locked up is his run-block rating against the rusher's block shedding.
const TIRED_GO = withSituation(GO, { fatigue: 0.85 });
const COVER_IDS = coverageIdsOf(STOCK);
const BLOCKER_IDS = [...OL_IDS, 'RB'];

const SEP_AFTER_DIG = 'time for the off-man corner to turn and run with a dig break (s after the break)';
const TTP = 'time to first pressure, ball held (s; none by 4 s counts as 4)';

const CASES = [
  // ---- Physical
  { attr: 'spd', who: 'X', what: 'receiver time to 20 yd on a go route (s)', base: GO, m: (p) => timeToDepth(p, 'X', 20), dir: -1, min: 0.3 },
  { attr: 'acc', who: 'X', what: 'receiver time to the first 10 yd (s)', base: GO, m: (p) => timeToDepth(p, 'X', 10), dir: -1, min: 0.08 },
  { attr: 'agi', who: 'Z', what: 'ground covered in the 0.8 s after a 90-degree dig break (yd)', base: DIG12, m: (p) => groundAfterBreak(p, 'Z'), dir: +1, min: 0.25 },
  { attr: 'cod', who: 'Z', what: 'slowest speed through a 90-degree dig break (yd/s)', base: DIG12, m: (p) => minSpeedThroughBreak(p, 'Z'), dir: +1, min: 0.5 },
  { attr: 'str', who: RUSH_IDS, what: 'pressure rate inside 3 s of a four-man rush, ball held (%)', base: RUSH_LAB, m: (p) => pct(batch(p), (r) => !!ev(r, 'pressure') && ev(r, 'pressure').tick * DT < 3.0), dir: +1, min: 15, minSamples: 1 },
  { attr: 'sta', who: 'X', what: 'a tired receiver\'s time to 20 yd (s, situation.fatigue 0.85)', base: TIRED_GO, m: (p) => timeToDepth(p, 'X', 20), dir: -1, min: 0.07 },
  // ---- Mental
  { attr: 'rea', who: 'CB1', what: SEP_AFTER_DIG, base: OFF_DIG, m: (p) => turnLag(p, 'X', 'CB1'), dir: -1, min: 0.1 },
  { attr: 'prc', who: COVER_IDS, what: 'ground the underneath linebackers have covered into their Cover 3 drops 1.0 s after the snap (yd)', base: ZONE_LAB, m: (p) => dropDistance(p, ['MIKE', 'WILL'], 1.0), dir: +1, min: 0.3 },
  { attr: 'awr', who: 'X', what: 'play-to-play spread of the same receiver\'s time to 20 yd (s, std dev over 30 seeds)', base: GO, m: (p) => [stddev(timeToDepth(p, 'X', 20, seedList(30, 11900)))], dir: -1, min: 0.008, minSamples: 1 },
  { attr: 'dis', who: 'X', what: 'play-to-play spread of the same receiver\'s time to 20 yd (s, std dev over 30 seeds)', base: GO, m: (p) => [stddev(timeToDepth(p, 'X', 20, seedList(30, 11900)))], dir: -1, min: 0.008, minSamples: 1 },
  // ---- Receiving
  { attr: 'rel', who: 'X', what: 'yards downfield 1.6 s after the snap against press (yd)', base: PRESS, m: (p) => downfieldAt(p, 'X', 1.6), dir: +1, min: 0.8 },
  { attr: 'srr', who: 'Z', what: 'slowest speed through a 5 yd out break (yd/s)', base: OUT5, m: (p) => minSpeedThroughBreak(p, 'Z'), dir: +1, min: 0.35 },
  { attr: 'mrr', who: 'Z', what: 'slowest speed through a 12 yd dig break (yd/s)', base: DIG12, m: (p) => minSpeedThroughBreak(p, 'Z'), dir: +1, min: 0.35 },
  // (Phase-2 audit: the SHIPPED dig template at its default 15 yd depth and the shipped comeback, not a hand-built 20 yd route)
  { attr: 'drr', who: 'Z', what: 'slowest speed through the break of the shipped dig template (15 yd) (yd/s)', base: DIG_STOCK, m: (p) => minSpeedThroughBreak(p, 'Z'), dir: +1, min: 0.35 },
  { attr: 'drr', who: 'Z', what: 'slowest speed through the break of the shipped comeback template (16 yd) (yd/s)', base: COMEBACK_STOCK, m: (p) => minSpeedThroughBreak(p, 'Z'), dir: +1, min: 0.2 },
  { attr: 'cth', who: 'Y', what: 'catch rate on uncontested targets (%)', base: OPEN_CURL, m: (p) => catchPct(batch(p, CATCH_SEEDS), 'Y'), dir: +1, min: 10, minSamples: 1 },
  { attr: 'cit', who: 'X', what: 'catch rate with a defender closing on his back (%)', base: TRAFFIC, m: (p) => catchPct(batch(p, CATCH_SEEDS), 'X'), dir: +1, min: 8, minSamples: 1 },
  { attr: 'ctc', who: 'X', what: 'catch rate when the defender also has his hands on the ball (%)', base: HANDS_ON, m: (p) => catchPct(batch(p, CATCH_SEEDS), 'X'), dir: +1, min: 8, minSamples: 1 },
  // ---- Quarterback
  { attr: 'thp', who: 'QB', what: 'ball flight time on a ~22 yd throw to the curl (s)', base: OPEN_CURL, m: (p) => flightTimes(batch(p)), dir: -1, min: 0.15 },
  { attr: 'sac', who: 'QB', what: 'aim error on a short throw (tight end hitch) (yd)', base: OPEN_HITCH, m: (p) => aimErrors(batch(p)), dir: -1, min: 0.3 },
  { attr: 'mac', who: 'QB', what: 'aim error on a ~22 yd throw (curl) (yd)', base: OPEN_CURL, m: (p) => aimErrors(batch(p)), dir: -1, min: 0.5 },
  { attr: 'dac', who: 'QB', what: 'aim error on a deep throw (go) (yd)', base: OPEN_GO, m: (p) => aimErrors(batch(p)), dir: -1, min: 1.0 },
  { attr: 'ant', who: 'QB', what: 'when he commits to the open curl (s after the snap)', base: OPEN_CURL, m: (p) => commitTimes(batch(p)), dir: -1, min: 0.1 },
  { attr: 'pro', who: 'QB', what: 'when his eyes get to the second read after the first is taken away (s after the snap)', base: SECOND, m: (p) => secondReadTimes(batch(p)), dir: -1, min: 0.12 },
  { attr: 'pka', who: 'QB', what: 'sack + hit rate with an unblocked end and nobody to throw to (%)', base: FREE_LAB, m: (p) => pct(batch(p), (r) => r.result.sacked || r.result.qbHit), dir: -1, min: 12, minSamples: 1 },
  { attr: 'tup', who: 'QB', what: 'aim error with an unblocked end in his face (yd)', base: FREE_EDGE, m: (p) => aimErrors(batch(p)), dir: -1, min: 0.15 },
  // ---- Coverage
  { attr: 'mcv', who: 'CB1', what: SEP_AFTER_DIG, base: OFF_DIG, m: (p) => turnLag(p, 'X', 'CB1'), dir: -1, min: 0.04 },
  { attr: 'zcv', who: COVER_IDS, what: 'distance of the nearest Cover 3 defender to the receiver when the ball arrives (yd)', base: STOCK, m: (p) => nearestDefAtArrival(batch(p, CATCH_SEEDS)), dir: -1, min: 0.5 },
  { attr: 'prs', who: 'CB1', what: 'yards downfield the pressed receiver gets in 1.6 s (yd)', base: PRESS, m: (p) => downfieldAt(p, 'X', 1.6), dir: -1, min: 0.8 },
  { attr: 'rcv', who: 'CB1', what: 'how far the corner trails a 97-speed go route he pressed, at 3.0 s (yd)', base: PRESS_BURNER, m: (p) => leadAt(p, 'X', 'CB1', 3.0), dir: -1, min: 0.15 },
  { attr: 'bsk', who: 'CB1', what: 'interceptions + breakups on targets into tight man coverage (%)', base: TRAFFIC, m: (p) => intPbu(batch(p, CATCH_SEEDS), 'X'), dir: +1, min: 10, minSamples: 1 },
  { attr: 'rrc', who: 'CB1', what: SEP_AFTER_DIG, base: OFF_DIG, m: (p) => turnLag(p, 'X', 'CB1'), dir: -1, min: 0.05 },
  // ---- Blocking
  { attr: 'rbk', who: OL_IDS, what: 'time after the release that locked-up rushers stay tied to their blockers (s)', base: STOCK, m: (p) => sustainTimes(p), dir: +1, min: 0.15 },
  { attr: 'pbk', who: OL_IDS, what: TTP, base: RUSH_LAB, m: (p) => pressureTimes(batch(p), 4), dir: +1, min: 0.5 },
  { attr: 'anc', who: OL_IDS, what: 'against power rushers: ' + TTP, base: withAttr(RUSH_LAB, RUSH_IDS, { pmv: 92, str: 92, fmv: 50 }), m: (p) => pressureTimes(batch(p), 4), dir: +1, min: 0.3 },
  { attr: 'ftw', who: OL_IDS, what: 'against speed rushers: ' + TTP, base: withAttr(RUSH_LAB, RUSH_IDS, { fmv: 92, acc: 92, agi: 90, pmv: 50 }), m: (p) => pressureTimes(batch(p), 4), dir: +1, min: 0.3 },
  { attr: 'bwr', who: BLOCKER_IDS, what: 'against a six-man blitz: ' + TTP, base: BLITZ, m: (p) => pressureTimes(batch(p), 4), dir: +1, min: 0.2 },
  // ---- Pass rush
  { attr: 'bsh', who: RUSH_IDS, what: TTP, base: RUSH_LAB, m: (p) => pressureTimes(batch(p), 4), dir: -1, min: 0.3 },
  { attr: 'pmv', who: RUSH_IDS, what: TTP, base: RUSH_LAB, m: (p) => pressureTimes(batch(p), 4), dir: -1, min: 0.3 },
  { attr: 'fmv', who: RUSH_IDS, what: TTP, base: RUSH_LAB, m: (p) => pressureTimes(batch(p), 4), dir: -1, min: 0.3 },
  { attr: 'pur', who: DEF_IDS, what: 'yards after the catch allowed on a shallow cross (yd, each play capped at 25)', base: RAC_ANGLE, m: (p) => yacOf(batch(p)), dir: -1, min: 0.5 },
  // ---- Tackling
  { attr: 'tak', who: DEF_IDS, what: 'missed + broken tackles per completion on a shallow cross', base: RAC, m: (p) => missesPerCatch(batch(p)), dir: -1, min: 0.15 },
  { attr: 'oft', who: DEF_IDS, what: 'missed + broken tackles per completion on a shallow cross', base: RAC, m: (p) => missesPerCatch(batch(p)), dir: -1, min: 0.15 },
  { attr: 'hit', who: DEF_IDS, what: 'yards the runner travels after first contact (yd, each play capped at 15)', base: RAC, m: (p) => yardsAfterContact(batch(p)), dir: -1, min: 0.3 },
];

function intPbu(rows, id) {
  return pct(targeted(rows, id), (r) => !!(ev(r, 'interception') || ev(r, 'pbu')));
}

function catchPct(rows, id) {
  return pct(targeted(rows, id), (r) => !!ev(r, 'catch'));
}

/** Distance of the nearest defender to the receiver at the catch point, from the public catch / drop record. */
function nearestDefAtArrival(rows) {
  const out = [];
  for (const r of rows) {
    const e = r.events.find((x) => x.type === 'catch' || x.type === 'drop');
    if (e && e.data && Number.isFinite(e.data.nearestOpponent)) out.push(e.data.nearestOpponent);
  }
  return out;
}

function secondReadTimes(rows) {
  const out = [];
  for (const r of rows) {
    const e = r.events.find((x) => x.type === 'read_start' && x.target === 'X');
    if (e) out.push(e.tick * DT);
  }
  return out;
}

/** Seconds from the release until the last rusher who was locked up at the release is off his block (public recording). */
function sustainTimes(play, seeds = BATCH_SEEDS) {
  const out = [];
  for (const seed of seeds) {
    const r = runPlay(play, { seed, record: true });
    const rel = r.events.find((e) => e.type === 'throw_release');
    const rec = r.recording;
    if (!rel || !rec) continue;
    const ids = rec.meta.playerIds;
    const stride = rec.frames[0].p.length / ids.length;
    const rush = RUSH_IDS.map((id) => ids.indexOf(id));
    const f0 = rec.frames.findIndex((f) => f.tick >= rel.tick);
    if (f0 < 0 || !rush.some((i) => rec.frames[f0].p[i * stride + 6] >= 0)) continue;
    let f = f0;
    while (f < rec.frames.length && rush.some((i) => rec.frames[f].p[i * stride + 6] >= 0)) f++;
    if (f >= rec.frames.length) continue; // the play ended first: not a measurement
    out.push((rec.frames[f].tick - rel.tick) * DT);
  }
  return out;
}

function yacOf(rows) {
  return rows.filter((r) => r.result.outcome === 'complete' && Number.isFinite(r.result.yac)).map((r) => Math.min(25, r.result.yac));
}

function missesPerCatch(rows) {
  const done = rows.filter((r) => r.result.outcome === 'complete');
  return done.map((r) => r.events.filter((e) => e.type === 'missed_tackle' || e.type === 'broken_tackle').length);
}

/** Yards gained downfield between the first tackle attempt on the runner and the end of the play. */
function yardsAfterContact(rows) {
  const out = [];
  for (const r of rows) {
    if (r.result.outcome !== 'complete') continue;
    const c = r.events.find((e) => (e.type === 'tackle' || e.type === 'missed_tackle' || e.type === 'broken_tackle') && e.data && Number.isFinite(e.data.x));
    // (distance travelled, not the downfield component only: the runner on a shallow cross is moving ACROSS the
    // field at first contact, so projecting on the goal-line axis hid the yards he drags the tackler for)
    if (c && Number.isFinite(r.result.endX) && Number.isFinite(c.data.y)) out.push(Math.min(15, Math.hypot(r.result.endX - c.data.x, r.result.endY - c.data.y)));
  }
  return out;
}

/** Run one experiment: metric mean with the attribute at 40 and at 95 (same play, same seeds). */
function measure(c) {
  const at = (lvl) => (play) => withRating(play, c.who, c.attr, lvl);
  const lo = c.m(at(LO)(c.base), at(LO));
  const hi = c.m(at(HI)(c.base), at(HI));
  return { lo: mean(lo), hi: mean(hi), nLo: lo.length, nHi: hi.length };
}

const SIM_VERIFIED = [...new Set(CASES.map((c) => c.attr))];
const DERIVE_ONLY = [];

test('rule 11: the experiment table covers every attribute (simulation here, or derive() in the core suite)', () => {
  const covered = new Set([...SIM_VERIFIED, ...DERIVE_ONLY]);
  const missing = ATTR_KEYS.filter((k) => !covered.has(k));
  assert.deepEqual(missing, [], `attributes with no experiment: ${missing.join(', ')}`);
  for (const k of covered) assert.ok(ATTR_KEYS.indexOf(k) >= 0, `the table names an unknown attribute ${k}`);
  assert.equal(SIM_VERIFIED.length, ATTR_KEYS.length - DERIVE_ONLY.length, 'every attribute except the documented derive-only ones has a simulation experiment');
  // every attribute group of the model is exercised through the simulation by at least one experiment
  const groupOf = {};
  for (const d of ATTR_DEFS) groupOf[d.key] = d.group;
  for (const g of new Set(Object.values(groupOf))) assert.ok(SIM_VERIFIED.some((k) => groupOf[k] === g), `no simulation experiment for attribute group ${g}`);
  // the derive-only attribute really is consumed by derive() (the core suite checks every key; restated here)
  const base = STOCK.offense.players.find((q) => q.id === 'LT');
  for (const k of DERIVE_ONLY) {
    const lo = derive({ ...base, attrs: { ...base.attrs, [k]: LO } });
    const hi = derive({ ...base, attrs: { ...base.attrs, [k]: HI } });
    assert.ok(Object.keys(lo).some((f) => typeof lo[f] === 'number' && lo[f] !== hi[f]), `${k} changes nothing in derive()`);
  }
});

for (const c of CASES) {
  const whoLabel = Array.isArray(c.who) ? (c.who.length > 4 ? `${c.who.length} players` : c.who.join('+')) : c.who;
  test(`rule 11: ${c.attr} (${whoLabel}) 40 -> 95 moves "${c.what}" ${c.dir > 0 ? 'up' : 'down'} by >= ${c.min}`, (t) => {
    const r = measure(c);
    const delta = (r.hi - r.lo) * c.dir;
    t.diagnostic(`${c.attr}: ${fmt(r.lo, 3)} at 40 -> ${fmt(r.hi, 3)} at 95 (change ${fmt(r.hi - r.lo, 3)}, n = ${r.nLo}/${r.nHi})`);
    // (RULE11_PROBE=1 only PRINTS the measurement as well; every assertion below still runs)
    if (PROBE) console.log(`${c.attr.padEnd(4)} ${String(whoLabel).padEnd(12)} lo ${fmt(r.lo, 3).padStart(8)} hi ${fmt(r.hi, 3).padStart(8)} delta*dir ${fmt(delta, 3).padStart(8)} min ${c.min} n ${r.nLo}/${r.nHi} ${delta >= c.min ? 'ok' : 'FAIL'}  ${c.what}`);
    // the scenario must actually produce samples at both ratings, otherwise the experiment says nothing
    const need = c.minSamples || 4;
    assert.ok(r.nLo >= need && r.nHi >= need, `${c.attr}: too few samples (${r.nLo} at 40, ${r.nHi} at 95) of "${c.what}"`);
    assert.ok(Number.isFinite(r.lo) && Number.isFinite(r.hi), `${c.attr}: metric not measurable (${r.lo} / ${r.hi})`);
    assert.ok(delta >= c.min,
      `${c.attr} 40 -> 95 on ${whoLabel}: "${c.what}" went ${fmt(r.lo, 3)} -> ${fmt(r.hi, 3)}; expected it to ${c.dir > 0 ? 'rise' : 'fall'} by at least ${c.min}`);
  });
}
