// Defensive counterplay: "what should the defense call against THIS offensive play?"
//
// The offensive play is held fixed. Every coverage of the library - and, when asked, front changes, key technique
// changes (cushion, press, corner leverage, safety depth) and pre-snap disguises, alone and combined with the best
// coverages - is simulated on the same seeds as the play's current defensive call (paired seeds), with the same
// successive-halving search and the same held-out re-test as the offensive optimizer (src/analysis/optimizer.js).
//
// A call is recommended with its REASON, and the reason is measured, not asserted: which receiver's production the
// call removed (targets, completions and yards to him, play for play on identical seeds), what it did to the pressure,
// sack and interception rates, and what it gave up in exchange. Everything is counted from rows of completed plays.
//
// Integrity: a call only changes play.defense settings the Defense panel can change (coverageId, frontId, cushion,
// cornerLeverage, safetyDepth, pressLevel, disguiseId); the defenders line up and get their assignments from
// applyDefense as always, and they play with their normal perception and reaction rules. The search knows nothing
// the defenders do not: it just tries calls and counts what happened.

import { clonePlay, validatePlay } from '../offense/playbuilder.js';
import { getRouteTemplate } from '../offense/routes.js';
import { applyDefense, getCoverage, COVERAGES } from '../defense/coverages.js';
import { FRONTS, getFront } from '../defense/fronts.js';
import { DISGUISES, getDisguise } from '../defense/alignment.js';
import { aggregate } from './montecarlo.js';
import {
  createSearch, searchResult, searchProgress, pairedRows, getObjective, getBudget, verdictOf, overfitSentence, ESTIMATE_CAVEAT,
  estimateSearchPlays, runSearchJob, advanceSearch, searchFinished,
} from './optimizer.js';

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function fin(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function pct(v) {
  return `${Math.round(v)}%`;
}

function one(v) {
  return (Math.round(v * 10) / 10).toFixed(1);
}

/** The families of defensive change the search can try. 'coverage' is always on. */
export const CALL_KINDS = Object.freeze([
  Object.freeze({ id: 'coverage', label: 'Coverage', doc: 'Every coverage of the library, with the front and technique as they are now.' }),
  Object.freeze({ id: 'front', label: 'Fronts', doc: 'Every other front for the same personnel package.' }),
  Object.freeze({ id: 'technique', label: 'Technique (cushion, press, leverage, safety depth)', doc: 'Corners 3 yards tighter or looser, press on or off, the other corner leverages, safeties 3 yards shallower or deeper.' }),
  Object.freeze({ id: 'disguise', label: 'Disguise', doc: 'Show a different shell before the snap; the assignments are unchanged.' }),
]);

const SLOT_ORDER = ['coverage', 'front', 'press', 'cushion', 'leverage', 'safety', 'disguise'];
const CUSHION_STEP = 3;
const SAFETY_STEP = 3;
const PRESS_ON = 0.6;

function settingsOf(play) {
  const d = play.defense;
  return {
    coverageId: getCoverage(d.coverageId).id,
    frontId: getFront(d.frontId).id,
    cushion: fin(d.cushion) ? d.cushion : 7,
    cornerLeverage: d.cornerLeverage === 'inside' || d.cornerLeverage === 'head' ? d.cornerLeverage : 'outside',
    safetyDepth: fin(d.safetyDepth) ? d.safetyDepth : 12,
    pressLevel: fin(d.pressLevel) ? d.pressLevel : 0,
    disguiseId: getDisguise(d.disguiseId) ? getDisguise(d.disguiseId).id : null,
  };
}

/**
 * The single defensive changes for this play: [{ slot, kind, patch, text }]. `patch` holds play.defense fields.
 * opts = { fronts, techniques, disguises } (booleans; coverages are always listed).
 */
export function listCallOps(play, opts) {
  const o = opts || {};
  const cur = settingsOf(play);
  const ops = [];
  for (let i = 0; i < COVERAGES.length; i++) {
    const c = COVERAGES[i];
    if (c.id !== cur.coverageId) ops.push({ slot: 'coverage', kind: 'coverage', patch: { coverageId: c.id }, text: c.label });
  }
  if (o.fronts) {
    for (let i = 0; i < FRONTS.length; i++) {
      const f = FRONTS[i];
      if (f.id !== cur.frontId) ops.push({ slot: 'front', kind: 'front', patch: { frontId: f.id }, text: `${f.label} front` });
    }
  }
  if (o.techniques) {
    if (cur.pressLevel < 0.5) ops.push({ slot: 'press', kind: 'technique', patch: { pressLevel: PRESS_ON }, text: 'press the corners' });
    else ops.push({ slot: 'press', kind: 'technique', patch: { pressLevel: 0 }, text: 'corners play off (no press)' });
    for (const step of [-CUSHION_STEP, CUSHION_STEP]) {
      const v = clamp(cur.cushion + step, 1, 15);
      if (v !== cur.cushion) ops.push({ slot: 'cushion', kind: 'technique', patch: { cushion: v }, text: `corner cushion ${v} yd (${step < 0 ? 'tighter' : 'looser'} than ${cur.cushion})` });
    }
    for (const lev of ['outside', 'inside', 'head']) {
      if (lev !== cur.cornerLeverage) ops.push({ slot: 'leverage', kind: 'technique', patch: { cornerLeverage: lev }, text: `corners in ${lev === 'head' ? 'head-up' : lev} leverage` });
    }
    for (const step of [-SAFETY_STEP, SAFETY_STEP]) {
      const v = clamp(cur.safetyDepth + step, 6, 25);
      if (v !== cur.safetyDepth) ops.push({ slot: 'safety', kind: 'technique', patch: { safetyDepth: v }, text: `safeties at ${v} yd (${step < 0 ? 'shallower' : 'deeper'} than ${cur.safetyDepth})` });
    }
  }
  if (o.disguises) {
    for (let i = 0; i < DISGUISES.length; i++) {
      const d = DISGUISES[i];
      if (d.id !== cur.disguiseId) ops.push({ slot: 'disguise', kind: 'disguise', patch: { disguiseId: d.id }, text: `disguise: ${d.label.toLowerCase()}` });
    }
    if (cur.disguiseId) ops.push({ slot: 'disguise', kind: 'disguise', patch: { disguiseId: null }, text: 'no disguise' });
  }
  return ops;
}

/**
 * A copy of `play` with the defensive settings in `patch` (coverageId, frontId, cushion, cornerLeverage, safetyDepth,
 * pressLevel, disguiseId) and the defense re-aligned. The offense is untouched. Returns null when the result is not
 * a play the engine accepts.
 */
export function applyCall(play, patch) {
  const copy = clonePlay(play);
  const d = copy.defense;
  const p = patch || {};
  if (p.coverageId !== undefined) d.coverageId = getCoverage(p.coverageId).id;
  if (p.frontId !== undefined) d.frontId = getFront(p.frontId).id;
  if (fin(p.cushion)) d.cushion = clamp(p.cushion, 1, 15);
  if (p.cornerLeverage === 'outside' || p.cornerLeverage === 'inside' || p.cornerLeverage === 'head') d.cornerLeverage = p.cornerLeverage;
  if (fin(p.safetyDepth)) d.safetyDepth = clamp(p.safetyDepth, 6, 25);
  if (fin(p.pressLevel)) d.pressLevel = clamp(p.pressLevel, 0, 1);
  if (p.disguiseId !== undefined) d.disguiseId = p.disguiseId === null ? null : (getDisguise(p.disguiseId) ? getDisguise(p.disguiseId).id : d.disguiseId);
  applyDefense(copy);
  return validatePlay(copy).length === 0 ? copy : null;
}

/** What the engine can tell apart about a defense: where each defender lines up and what he is assigned. */
export function defenseSignature(play) {
  return JSON.stringify(play.defense.players.map((p) => [p.id, p.align, p.assignment]));
}

function sortOps(ops) {
  return ops.slice().sort((a, b) => SLOT_ORDER.indexOf(a.slot) - SLOT_ORDER.indexOf(b.slot));
}

function callId(ops) {
  return sortOps(ops).map((op) => `${op.slot}=${Object.values(op.patch)[0]}`).join(' | ');
}

/**
 * One defensive call built from single changes of different slots.
 * -> { id, ops, kind ('coverage' | 'front' | 'technique' | 'disguise' | 'combo'), label, patch, play } or null when
 * two changes share a slot or the call is not a valid play.
 */
export function buildCall(play, ops) {
  const list = sortOps(ops);
  const patch = {};
  for (let i = 0; i < list.length; i++) {
    for (let k = 0; k < i; k++) if (list[k].slot === list[i].slot) return null;
    Object.assign(patch, list[i].patch);
  }
  if (list.length === 0) return null;
  const made = applyCall(play, patch);
  if (!made) return null;
  const hasCoverage = list[0].slot === 'coverage';
  const head = hasCoverage ? list[0].text : getCoverage(play.defense.coverageId).label;
  const rest = list.slice(hasCoverage ? 1 : 0).map((op) => op.text);
  return {
    id: callId(list),
    ops: list,
    kind: list.length === 1 ? list[0].kind : 'combo',
    label: rest.length ? `${head} + ${rest.join(' + ')}` : head,
    patch,
    play: made,
  };
}

function comboCalls(job, finalists) {
  const b = job.budget;
  const beam = finalists.filter((f) => f.train.diff > 0).slice(0, b.beam);
  const out = [];
  for (let i = 0; i < beam.length; i++) {
    const ops = beam[i].data.ops;
    if (ops.length >= job.depth) continue;
    for (let k = 0; k < job.ops.length; k++) {
      const add = job.ops[k];
      if (add.slot === 'coverage' && job.tweaks === 0) continue;
      if (ops.some((op) => op.slot === add.slot)) continue;
      const call = buildCall(job.play, ops.concat([add]));
      if (!call || job.calls[call.id]) continue;
      const sig = defenseSignature(call.play);
      if (job.signatures[sig]) continue;
      job.signatures[sig] = true;
      job.calls[call.id] = call;
      out.push({ id: call.id, plays: [call.play], data: { ops: call.ops } });
    }
  }
  return out;
}

/**
 * Prepare a counterplay search without simulating anything.
 * opts = {
 *   objective   OBJECTIVES id of src/analysis/optimizer.js - the OFFENSE's number the defense wants low (default 'yards')
 *   budget      'quick' | 'standard' | 'deep' | budget object
 *   fronts, techniques, disguises    also try those changes (default false: coverages only)
 *   seedBase    default play.seed
 *   runRow      (tests) (play, seed, i) -> row instead of the engine
 * }
 * The baseline is the play's defense exactly as it is (custom per-defender overrides included; they also stay in
 * place under every call that is tried - see `overridesKept` in the result).
 */
export function createCounterplay(play, opts) {
  const o = opts || {};
  const problems = validatePlay(play);
  if (problems.length > 0) throw new Error(`The play cannot be simulated: ${problems[0]}`);
  const base = applyDefense(clonePlay(play));
  const budget = getBudget(o.budget);
  const objective = getObjective(o.objective);
  const ops = listCallOps(base, { fronts: !!o.fronts, techniques: !!o.techniques, disguises: !!o.disguises });
  const tweaks = ops.filter((op) => op.slot !== 'coverage').length;
  const job = {
    kind: 'counterplay',
    play: base,
    objective,
    budget,
    ops,
    tweaks,
    depth: tweaks > 0 ? Math.max(2, budget.depth) : 1,
    include: { fronts: !!o.fronts, techniques: !!o.techniques, disguises: !!o.disguises },
    seedBase: fin(o.seedBase) ? o.seedBase : (fin(play.seed) ? play.seed : 1),
    calls: {},
    signatures: {},
    singles: 0,
    search: null,
  };
  job.signatures[defenseSignature(base)] = true;
  const candidates = [];
  for (let i = 0; i < ops.length; i++) {
    const call = buildCall(base, [ops[i]]);
    if (!call) continue;
    const sig = defenseSignature(call.play);
    if (job.signatures[sig]) continue; // this change does nothing to this defense (e.g. cushion while pressing)
    job.signatures[sig] = true;
    job.calls[call.id] = call;
    candidates.push({ id: call.id, plays: [call.play], data: { ops: call.ops } });
  }
  job.singles = candidates.length;
  const situation = base.situation;
  job.search = createSearch({
    baseline: { plays: [base] },
    candidates,
    score: (row) => -objective.score(row, situation), // the defense wants the offense's number low
    seedBase: job.seedBase,
    rungs: budget.rungs,
    keep: budget.keep,
    heldOut: budget.heldOut,
    topK: budget.topK,
    rounds: job.depth - 1,
    expand: (finalists) => comboCalls(job, finalists),
    expandMax: tweaks > 0 ? budget.beam * ops.length : 0,
    blockSize: o.blockSize,
    runRow: o.runRow,
  });
  return job;
}

function routeWords(play, id) {
  const list = play.offense.players;
  for (let i = 0; i < list.length; i++) {
    if (list[i].id !== id) continue;
    const r = list[i].route;
    if (!isObj(r)) return `${id}`;
    const t = getRouteTemplate(r.name);
    return `${id}'s ${t ? t.name.toLowerCase() : String(r.name || 'custom').replace(/_/g, ' ')}`;
  }
  return id;
}

function perHundred(count, n) {
  return n > 0 ? (100 * count) / n : 0;
}

/**
 * WHY a call works, from the rows of the plays themselves. `callRows` and `baseRows` are the two defenses on the
 * SAME seeds (pairedRows). -> { n, reasons: [text], measures: { call, base (aggregate stats), receivers: [{ id,
 * route, base: { targets, completions, yards }, call: {...}, yardsPerPlayChange }], takenAway: id | null,
 * opened: id | null } }. Rates are per dropback.
 */
export function explainCall(play, callRows, baseRows) {
  const n = Math.min(callRows.length, baseRows.length);
  const call = aggregate(callRows);
  const base = aggregate(baseRows);
  const reasons = [];
  if (n === 0) return { n, reasons: ['Not simulated yet.'], measures: { call, base, receivers: [], takenAway: null, opened: null } };
  const ids = {};
  for (const k of Object.keys(base.targets)) ids[k] = true;
  for (const k of Object.keys(call.targets)) ids[k] = true;
  const zero = { targets: 0, completions: 0, interceptions: 0, yards: 0 };
  const receivers = Object.keys(ids).sort().map((id) => {
    const b = base.targets[id] || zero;
    const c = call.targets[id] || zero;
    return { id, route: routeWords(play, id), base: b, call: c, yardsPerPlayChange: c.yards / n - b.yards / n };
  });
  let taken = null;
  let opened = null;
  for (let i = 0; i < receivers.length; i++) {
    const r = receivers[i];
    if (r.base.targets >= 2 && r.yardsPerPlayChange < -0.25 && (!taken || r.yardsPerPlayChange < taken.yardsPerPlayChange)) taken = r;
    if (r.call.targets >= 2 && r.yardsPerPlayChange > 0.25 && (!opened || r.yardsPerPlayChange > opened.yardsPerPlayChange)) opened = r;
  }
  if (taken) {
    reasons.push(`Takes away ${taken.route}: against the current call he caught ${one(perHundred(taken.base.completions, n))} balls per 100 dropbacks for ${one(taken.base.yards / n)} yd per dropback; `
      + `against this one ${one(perHundred(taken.call.completions, n))} for ${one(taken.call.yards / n)} yd (thrown at on ${pct(perHundred(taken.base.targets, n))} of dropbacks before, ${pct(perHundred(taken.call.targets, n))} now).`);
  }
  const dPress = call.pressurePct - base.pressurePct;
  const dSack = call.sackPct - base.sackPct;
  if (Math.abs(dPress) >= 5 || Math.abs(dSack) >= 3) {
    reasons.push(`${dPress >= 0 ? 'More' : 'Less'} pressure: the quarterback is pressured on ${pct(call.pressurePct)} of dropbacks (current call ${pct(base.pressurePct)}) and sacked on ${pct(call.sackPct)} (current call ${pct(base.sackPct)}).`);
  }
  const dInt = call.intPct - base.intPct;
  if (Math.abs(dInt) >= 2) reasons.push(`Interceptions on ${pct(call.intPct)} of dropbacks (current call ${pct(base.intPct)}).`);
  const dComp = call.completionPct - base.completionPct;
  if (Math.abs(dComp) >= 5) reasons.push(`Completion rate ${pct(call.completionPct)} of attempts (current call ${pct(base.completionPct)}).`);
  if (opened) {
    reasons.push(`The cost: ${opened.route} gets more - ${one(opened.call.yards / n)} yd per dropback, up from ${one(opened.base.yards / n)}.`);
  }
  if (reasons.length === 0) reasons.push('No single route and no change in the rush stands out: the two calls played out almost alike on these seeds.');
  reasons.push(`Measured on ${n} simulated dropback${n === 1 ? '' : 's'} of each call on identical seeds.`);
  return { n, reasons, measures: { call, base, receivers, takenAway: taken ? taken.id : null, opened: opened ? opened.id : null } };
}

function flip(c) {
  if (!c) return null;
  return { n: c.n, diff: -c.diff, ci: c.ci, lo: -c.hi, hi: -c.lo, value: -c.value, base: -c.base };
}

/**
 * The counterplay report as it stands.
 *   -> { kind: 'counterplay', status, complete, cancelled, plays, progress: { done, total }, objective, budget, include,
 *        current: { coverageId, label }, seeds: { train, heldOut, trainSeeds, heldOutSeeds },
 *        baseline: { train: { n, value }, heldOut } (the OFFENSE's number against the current call),
 *        tested, ranked: [{ id, rank, kind, label, patch (play.defense fields to set), play, round, reached, eliminated,
 *                   finalist, train / heldOut: { n, diff, ci, lo, hi, value, base } from the OFFENSE's side (negative
 *                   diff = the offense does worse = good for the defense), verdict, sentence, reasons: [text],
 *                   measures }],
 *        answers: [id]   the best re-tested calls whose held-out interval is clearly in the defense's favour,
 *        headline, overridesKept (number of custom defender assignments that stayed in place), caveat }
 */
export function counterplayResult(job) {
  const res = searchResult(job.search);
  const obj = job.objective;
  const ranked = res.ranked.map((e) => {
    const call = job.calls[e.id];
    const verdict = verdictOf(e.train, e.heldOut);
    const pr = pairedRows(job.search, e.id, 0);
    const why = explainCall(job.play, pr.entry, pr.baseline);
    return {
      id: e.id, rank: e.rank, kind: call.kind, label: call.label, patch: call.patch, play: call.play,
      round: e.round, reached: e.reached, eliminated: e.eliminated, finalist: e.finalist,
      train: flip(e.train), heldOut: flip(e.heldOut), verdict,
      sentence: `Offense ${obj.short}: ${overfitSentence(e.train, e.heldOut, { unit: obj.deltaUnit, digits: obj.digits, sign: -1 })}`,
      reasons: why.reasons, measures: why.measures,
    };
  });
  const answers = ranked.filter((r) => r.verdict === 'real').sort((a, b) => a.heldOut.diff - b.heldOut.diff).map((r) => r.id);
  const retested = ranked.filter((r) => r.heldOut).length;
  const tested = ranked.filter((r) => r.train.n > 0).length;
  const curLabel = getCoverage(job.play.defense.coverageId).label;
  let headline;
  if (res.status === 'running') headline = `Searching: ${tested} of ${ranked.length} defensive calls simulated so far.`;
  else if (answers.length > 0) {
    const best = ranked.find((r) => r.id === answers[0]);
    headline = `Best defensive answer: ${best.label}. ${best.sentence}`;
  } else if (retested > 0) headline = `No call clearly beat ${curLabel} on held-out seeds (${retested} re-tested): the current call is already a sound answer to this play, or the differences are within the noise.`;
  else headline = 'Stopped before the held-out re-test: the ranking below is from training seeds only and is not validated.';
  if (res.cancelled) headline = `Cancelled after ${res.plays} simulations. ${headline}`;
  const p = searchProgress(job.search);
  const flipBase = (b) => (b ? { n: b.n, value: -b.value } : null);
  const ov = isObj(job.play.defense.overrides) ? Object.keys(job.play.defense.overrides).length : 0;
  return {
    kind: 'counterplay',
    status: res.status,
    complete: res.complete,
    cancelled: res.cancelled,
    plays: res.plays,
    progress: { done: p.done, total: p.total },
    phase: res.phase,
    objective: { id: obj.id, label: obj.label, short: obj.short, unit: obj.unit, deltaUnit: obj.deltaUnit, digits: obj.digits, doc: obj.doc },
    budget: job.budget,
    include: { ...job.include },
    current: { coverageId: getCoverage(job.play.defense.coverageId).id, label: curLabel },
    seedBase: job.seedBase,
    seeds: { train: res.seeds.train.length, heldOut: res.seeds.heldOut.length, trainSeeds: res.seeds.train, heldOutSeeds: res.seeds.heldOut },
    baseline: { train: flipBase(res.baseline.train), heldOut: flipBase(res.baseline.heldOut) },
    calls: job.singles,
    tested,
    ranked,
    answers,
    headline,
    overridesKept: ov,
    caveat: ESTIMATE_CAVEAT,
  };
}

/** Run the whole counterplay search now (blocking: tests and scripts). opts as createCounterplay + { shouldCancel, onProgress }. */
export function runCounterplaySync(play, opts) {
  const o = opts || {};
  const job = createCounterplay(play, o);
  const chunk = Math.max(1, Math.floor(fin(o.chunk) ? o.chunk : 25));
  while (!searchFinished(job.search)) {
    advanceSearch(job.search, chunk, o.shouldCancel);
    if (typeof o.onProgress === 'function') {
      const p = searchProgress(job.search);
      o.onProgress(p.done, p.total);
    }
  }
  return counterplayResult(job);
}

/** Chunked counterplay search for a UI without workers (never runs a play inside the caller). */
export function runCounterplay(play, opts) {
  let job;
  try {
    job = createCounterplay(play, opts);
  } catch (err) {
    return Promise.reject(err);
  }
  return runSearchJob(job, counterplayResult, opts);
}

/** How big would this search be? Nothing is simulated. -> { calls, plays (upper-bound estimate), trainSeeds, heldOutSeeds } */
export function estimateCounterplay(play, opts) {
  const o = opts || {};
  if (!isObj(play) || validatePlay(play).length > 0) return { calls: 0, plays: 0, trainSeeds: 0, heldOutSeeds: 0 };
  const budget = getBudget(o.budget);
  const base = applyDefense(clonePlay(play));
  const ops = listCallOps(base, { fronts: !!o.fronts, techniques: !!o.techniques, disguises: !!o.disguises });
  const tweaks = ops.filter((op) => op.slot !== 'coverage').length;
  const depth = tweaks > 0 ? Math.max(2, budget.depth) : 1;
  return {
    calls: ops.length,
    plays: estimateSearchPlays({ candidates: ops.length, scenarios: 1, rungs: budget.rungs, keep: budget.keep, heldOut: budget.heldOut, topK: budget.topK, rounds: depth - 1, expandMax: tweaks > 0 ? budget.beam * ops.length : 0 }),
    trainSeeds: budget.rungs[budget.rungs.length - 1],
    heldOutSeeds: budget.heldOut,
  };
}
