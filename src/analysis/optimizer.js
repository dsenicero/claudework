// Automated play-variation tester / optimizer (SPEC section 15 "automated play-variation testing").
//
// What it does, in the order it does it:
//
//   1. generateVariations(play)   every legal ONE-CHANGE neighbour of the play: a route 2 yards deeper / shallower, a
//                                 route swapped for a sibling of the same family, a receiver's split widened / tightened,
//                                 another concept on the same alignment, another formation of the same personnel, a
//                                 pre-snap motion added / removed, another protection call, another read order.
//                                 Each one is a real PlayConfig (validatePlay passes, the formation is legal) that
//                                 differs from the baseline; no-ops and duplicates are dropped.
//   2. TRAINING                   every variation is simulated on the same seeds as the baseline (paired seeds) against
//                                 one coverage or a weighted mix of coverages. Successive halving: everybody gets a few
//                                 seeds, the best fraction gets more, and so on, so the budget is spent on the
//                                 promising ones. Then a beam search combines the best single changes (2 or 3 deep).
//   3. HELD-OUT RE-TEST           the top K of training are simulated again on seeds that were never used for
//                                 choosing them. Both numbers are reported with 95 % intervals, so a variation that
//                                 only won the training lottery is visible as such.
//
// Integrity: nothing here touches an outcome. A variation changes PlayConfig fields the editor can change; every
// number is counted from rows of plays the real engine ran to the whistle (montecarlo.resultRow); the optimizer has
// no randomness of its own - the same play, options and seed base give the same variations, the same seeds and the
// same ranking, however the work is sliced (advanceSearch a play at a time, or blocks farmed out to workers).
//
// The search core (createSearch / advanceSearch / takeSearchTasks / submitSearchTask / searchResult) knows nothing
// about offense: it ranks "candidates" (each a list of plays, one per scenario) against a baseline by a per-play
// score. src/analysis/counterplay.js uses the same core to rank defensive calls.

import { hashSeed } from '../core/rng.js';
import { FIELD } from '../core/constants.js';
import { clonePlay, validatePlay } from '../offense/playbuilder.js';
import { resolveRoute, getRouteTemplate, listRoutes, routeMaxDepth } from '../offense/routes.js';
import { buildMotion, MOTION_TYPES, motionEndAlign } from '../offense/motion.js';
import { listFormations, getFormation, MIN_SIDELINE_MARGIN } from '../offense/formations.js';
import { buildOffense, setConcept } from '../offense/offenseBuilder.js';
import { CONCEPTS, getConcept, protectionLabel } from '../offense/concepts.js';
import { checkFormation } from '../offense/legality.js';
import { applyDefense, getCoverage } from '../defense/coverages.js';
import { runPlayLight } from '../sim/engine.js';
import { playSeed, resultRow, aggregate, yieldToHost, EXPLOSIVE_YARDS } from './montecarlo.js';
import { meanInterval } from './whatif.js';

// ---------------------------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------------------------

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function fin(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function r2(v) {
  const r = Math.round(v * 100) / 100;
  return r === 0 ? 0 : r;
}

function titleCase(id) {
  return String(id).split('_').map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join(' ');
}

function yd(v) {
  const a = Math.abs(v);
  return `${Number.isInteger(a) ? a : a.toFixed(1)} yd`;
}

/** "+1.9" / "-0.4" / "0.0" with `digits` decimals. */
export function signedText(v, digits) {
  const d = fin(digits) ? digits : 1;
  if (!fin(v)) return '-';
  const s = Math.abs(v).toFixed(d);
  if (Number(s) === 0) return s;
  return `${v > 0 ? '+' : '-'}${s}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Objectives: a per-play score of a completed play's row. Higher is better for the OFFENSE.
// ---------------------------------------------------------------------------------------------------------------

/** Share of the distance a play must gain to count as a "success" on 1st / 2nd / 3rd / 4th down (40 / 60 / 100 / 100 %). */
export const SUCCESS_SHARE = Object.freeze([0.4, 0.6, 1, 1]);

/**
 * Weights of the expected-points-LIKE composite. It is a rule of thumb, not a fitted expected-points model:
 *   points = perYard * yards + firstDown[down - 1] (when the play moves the chains or scores) - turnover (on a turnover)
 * perYard 0.065 is about 6.5 points per 100 yards of field; the first-down bonus grows with the down because failing
 * on a later down costs more of the drive; a turnover is charged about four points.
 */
export const POINTS_WEIGHTS = Object.freeze({ perYard: 0.065, firstDown: Object.freeze([0.4, 0.7, 1.4, 1.8]), turnover: 4 });

function downOf(situation) {
  const d = situation && fin(situation.down) ? Math.round(situation.down) : 1;
  return clamp(d, 1, 4);
}

function isTurnover(r) {
  return r.outcome === 'interception' || !!r.turnover;
}

/** Did this play "succeed" for its down and distance? (a turnover never does; a first down or a score always does) */
export function isSuccess(row, situation) {
  if (isTurnover(row)) return false;
  if (row.firstDown || row.touchdown) return true;
  const dist = situation && fin(situation.distance) && situation.distance > 0 ? situation.distance : 10;
  return row.yards >= SUCCESS_SHARE[downOf(situation) - 1] * dist - 1e-9;
}

/** The expected-points-like composite of one play (see POINTS_WEIGHTS). */
export function pointsLike(row, situation) {
  let v = POINTS_WEIGHTS.perYard * row.yards;
  if (isTurnover(row)) return v - POINTS_WEIGHTS.turnover;
  if (row.firstDown || row.touchdown) v += POINTS_WEIGHTS.firstDown[downOf(situation) - 1];
  return v;
}

/**
 * The objectives the owner can rank by. score(row, situation) -> number for ONE completed play; a variation's value is
 * the mean over its plays (weighted over the coverage mix). `unit` is the unit of the value, `deltaUnit` of a
 * difference (rates are in percent, their differences in percentage points).
 */
export const OBJECTIVES = Object.freeze([
  Object.freeze({ id: 'yards', label: 'Yards per play', short: 'Yds/play', unit: 'yd', deltaUnit: 'yd/play', digits: 1,
    doc: 'Mean yards over all dropbacks: sacks count with their loss, incompletions and interceptions as 0.',
    score: (r) => r.yards }),
  Object.freeze({ id: 'completion', label: 'Completion %', short: 'Comp %', unit: '%', deltaUnit: 'points', digits: 1,
    doc: 'Share of ALL dropbacks that end in a completion (a sack or a scramble counts as not complete).',
    score: (r) => (r.outcome === 'complete' ? 100 : 0) }),
  Object.freeze({ id: 'explosive', label: 'Explosive %', short: 'Explosive %', unit: '%', deltaUnit: 'points', digits: 1,
    doc: `Share of dropbacks gaining ${EXPLOSIVE_YARDS}+ yards.`,
    score: (r) => ((r.outcome === 'complete' || r.outcome === 'scramble') && r.yards >= EXPLOSIVE_YARDS ? 100 : 0) }),
  Object.freeze({ id: 'safe', label: 'Fewest INT + sacks', short: 'Clean %', unit: '%', deltaUnit: 'points', digits: 1,
    doc: 'Share of dropbacks that end in neither an interception nor a sack (maximising it minimises INT + sack).',
    score: (r) => (r.outcome === 'interception' || r.outcome === 'sack' ? 0 : 100) }),
  Object.freeze({ id: 'success', label: 'Success rate (down & distance)', short: 'Success %', unit: '%', deltaUnit: 'points', digits: 1,
    doc: 'Share of dropbacks that gain 40 % of the distance on 1st down, 60 % on 2nd, all of it on 3rd / 4th (or score); a turnover never counts.',
    score: (r, sit) => (isSuccess(r, sit) ? 100 : 0) }),
  Object.freeze({ id: 'points', label: 'Expected-points-like composite', short: 'EP-like', unit: 'pts', deltaUnit: 'pts/play', digits: 2,
    doc: 'A rule-of-thumb blend, not a fitted expected-points model: 0.065 per yard, a bonus for moving the chains (0.4 / 0.7 / 1.4 / 1.8 by down), minus 4 for a turnover.',
    score: (r, sit) => pointsLike(r, sit) }),
]);

/** Objective by id (default: yards per play). */
export function getObjective(id) {
  for (let i = 0; i < OBJECTIVES.length; i++) if (OBJECTIVES[i].id === id) return OBJECTIVES[i];
  return OBJECTIVES[0];
}

// ---------------------------------------------------------------------------------------------------------------
// Budgets
// ---------------------------------------------------------------------------------------------------------------

/**
 * rungs       cumulative TRAINING seeds per successive-halving rung (everybody gets rungs[0]; survivors more)
 * keep        fraction that survives a rung (never fewer than topK)
 * heldOut     seeds of the held-out re-test (never used to choose)
 * topK        how many of the best are re-tested
 * depth       longest combination of single changes (1 = single changes only)
 * beam        how many of the best plays are extended per combination round
 * partners    how many of the best single changes are tried on each of them
 */
export const BUDGETS = Object.freeze({
  quick: Object.freeze({ id: 'quick', label: 'Quick', rungs: Object.freeze([4, 8, 16]), keep: 1 / 3, heldOut: 40, topK: 3, depth: 2, beam: 2, partners: 3, depthDeltas: Object.freeze([-2, 2]), splitDeltas: Object.freeze([-2, 2]) }),
  standard: Object.freeze({ id: 'standard', label: 'Standard', rungs: Object.freeze([6, 12, 24, 48]), keep: 1 / 3, heldOut: 100, topK: 5, depth: 2, beam: 3, partners: 4, depthDeltas: Object.freeze([-4, -2, 2, 4]), splitDeltas: Object.freeze([-2, 2]) }),
  deep: Object.freeze({ id: 'deep', label: 'Deep', rungs: Object.freeze([10, 20, 40, 80, 160]), keep: 1 / 3, heldOut: 250, topK: 6, depth: 3, beam: 4, partners: 5, depthDeltas: Object.freeze([-4, -2, 2, 4]), splitDeltas: Object.freeze([-3, -1.5, 1.5, 3]) }),
});

export const BUDGET_IDS = Object.freeze(['quick', 'standard', 'deep']);

/** Budget by id or a custom budget object (missing fields come from 'standard'). */
export function getBudget(idOrObj) {
  if (isObj(idOrObj)) return { ...BUDGETS.standard, id: 'custom', label: 'Custom', ...idOrObj };
  return BUDGETS[idOrObj] || BUDGETS.standard;
}

/** Largest number of plays handed out as one task (a block of consecutive seeds of one play). */
export const BLOCK_SIZE = 25;

// ---------------------------------------------------------------------------------------------------------------
// Seeds: training rungs and the held-out set, in blocks, all distinct
// ---------------------------------------------------------------------------------------------------------------

function cleanRungs(rungs) {
  const out = [];
  const src = Array.isArray(rungs) ? rungs : [];
  for (let i = 0; i < src.length; i++) {
    const n = Math.floor(src[i]);
    if (fin(n) && n > 0 && (out.length === 0 || n > out[out.length - 1])) out.push(n);
  }
  return out.length ? out : [8];
}

/**
 * The seeds of a search. Seeds come in BLOCKS (a block = one seed base and n consecutive play indices, the unit the
 * batch workers understand: play i of a block gets montecarlo.playSeed(block.seedBase, i)).
 *   -> { blocks: [{ index, set: 'train' | 'held', rung, seedBase, n }], rungBlocks: [[block index]], heldBlocks: [block index],
 *        train: [seed], heldOut: [seed] }
 * Every seed of the plan is distinct - in particular no held-out seed is a training seed: a block whose seeds would
 * collide with an earlier one is re-based (deterministically) until they do not.
 */
export function seedPlan(seedBase, opts) {
  const o = opts || {};
  const base = fin(seedBase) ? seedBase : 1;
  const rungs = cleanRungs(o.rungs);
  const heldOut = Math.max(0, Math.floor(fin(o.heldOut) ? o.heldOut : 0));
  const size = Math.max(1, Math.floor(fin(o.blockSize) ? o.blockSize : BLOCK_SIZE));
  const seen = new Set();
  const blocks = [];
  const rungBlocks = [];
  const heldBlocks = [];
  const train = [];
  const held = [];
  const add = (set, rung, n) => {
    const index = blocks.length;
    for (let salt = 0; ; salt++) {
      const sb = hashSeed('optimizer', base, set, index, salt);
      const seeds = [];
      let clash = false;
      for (let i = 0; i < n && !clash; i++) {
        const s = playSeed(sb, i);
        if (seen.has(s) || seeds.indexOf(s) >= 0) clash = true;
        else seeds.push(s);
      }
      if (clash) continue;
      for (let i = 0; i < n; i++) {
        seen.add(seeds[i]);
        (set === 'train' ? train : held).push(seeds[i]);
      }
      blocks.push({ index, set, rung, seedBase: sb, n });
      return index;
    }
  };
  let prev = 0;
  for (let k = 0; k < rungs.length; k++) {
    const list = [];
    let left = rungs[k] - prev;
    while (left > 0) {
      const n = Math.min(size, left);
      list.push(add('train', k, n));
      left -= n;
    }
    rungBlocks.push(list);
    prev = rungs[k];
  }
  let left = heldOut;
  while (left > 0) {
    const n = Math.min(size, left);
    heldBlocks.push(add('held', -1, n));
    left -= n;
  }
  return { blocks, rungBlocks, heldBlocks, train, heldOut: held, rungs };
}

// ---------------------------------------------------------------------------------------------------------------
// The search core: baseline vs candidates on paired seeds, successive halving, expansion rounds, held-out re-test
// ---------------------------------------------------------------------------------------------------------------

function defaultRunRow(play, seed, i) {
  return resultRow(runPlayLight(play, seed).result, i, seed, null);
}

function makeEntry(job, c, round) {
  const rows = [];
  for (let s = 0; s < job.scenarios; s++) rows.push([]);
  return { id: c.id, order: job.entries.length, plays: Array.isArray(c.plays) ? c.plays : null, build: typeof c.build === 'function' ? c.build : null, rows, round, reached: -1, eliminated: false, data: c.data === undefined ? null : c.data };
}

// A candidate may hand over its plays ready-made, or a build() that makes them the first time one is simulated
// (so preparing a search with a hundred candidates does not stall the page).
function playOf(job, entry, s) {
  if (!entry.plays) {
    const made = entry.build ? entry.build() : null;
    if (!Array.isArray(made) || made.length !== job.scenarios) throw new Error(`createSearch: candidate ${entry.id} needs one play per scenario`);
    entry.plays = made;
    entry.build = null;
  }
  return entry.plays[s];
}

function survivorsOf(count, keep, minKeep) {
  return Math.min(count, Math.max(minKeep, Math.ceil(count * keep - 1e-9)));
}

/**
 * Prepare a search without running anything.
 *   spec = {
 *     baseline: { plays: [PlayConfig per scenario] },
 *     candidates: [{ id, plays: [PlayConfig per scenario] | build() -> the same list (made on first use), data? }],
 *     weights: [number per scenario] (default equal; normalised to sum 1),
 *     score(row, scenarioIndex) -> number      higher = better for the side that is optimising
 *     seedBase, rungs, keep, heldOut, topK,
 *     rounds (default 0)                       expansion rounds after the first one
 *     expand(finalists, round) -> [candidate]  new candidates built from the ranked finalists so far (deterministic)
 *     expandMax                                upper bound of candidates per expansion round (progress estimate only)
 *     blockSize, runRow(play, seed, i) -> row  (tests inject a fake engine through runRow)
 *   }
 * Every play must already be valid: the core does not look inside a PlayConfig.
 */
export function createSearch(spec) {
  const s = spec || {};
  if (!isObj(s.baseline) || !Array.isArray(s.baseline.plays) || s.baseline.plays.length === 0) throw new Error('createSearch: a baseline with at least one play is required');
  if (typeof s.score !== 'function') throw new Error('createSearch: score(row, scenario) is required');
  const scenarios = s.baseline.plays.length;
  let weights = Array.isArray(s.weights) && s.weights.length === scenarios ? s.weights.map((w) => (fin(w) && w > 0 ? w : 0)) : null;
  let sum = 0;
  if (weights) for (let i = 0; i < scenarios; i++) sum += weights[i];
  if (!weights || !(sum > 0)) {
    weights = [];
    for (let i = 0; i < scenarios; i++) weights.push(1);
    sum = scenarios;
  }
  weights = weights.map((w) => w / sum);
  const plan = seedPlan(s.seedBase, { rungs: s.rungs, heldOut: s.heldOut, blockSize: s.blockSize });
  const topK = Math.max(1, Math.floor(fin(s.topK) ? s.topK : 3));
  const job = {
    scenarios,
    weights,
    score: s.score,
    plan,
    blocks: plan.blocks,
    rungs: plan.rungs,
    keep: fin(s.keep) && s.keep > 0 && s.keep <= 1 ? s.keep : 1 / 3,
    topK,
    minKeep: Math.max(2, topK),
    rounds: Math.max(0, Math.floor(fin(s.rounds) ? s.rounds : 0)),
    expand: typeof s.expand === 'function' ? s.expand : null,
    expandMax: Math.max(0, Math.floor(fin(s.expandMax) ? s.expandMax : 0)),
    runRow: typeof s.runRow === 'function' ? s.runRow : defaultRunRow,
    entries: [],
    byId: {},
    baseline: null,
    round: 0,
    rung: 0,
    phase: 'train',
    active: [],
    finalists: [],
    heldIds: [],
    tasks: [],
    taskSeq: 0,
    done: 0,
    cancelled: false,
    stages: [],
  };
  job.baseline = makeEntry(job, { id: '__baseline__', plays: s.baseline.plays }, 0);
  job.baseline.order = -1;
  addCandidates(job, Array.isArray(s.candidates) ? s.candidates : [], 0);
  job.active = job.entries.map((e) => e.id);
  openStage(job);
  return job;
}

function addCandidates(job, list, round) {
  const added = [];
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (!c || typeof c.id !== 'string' || !c.id || c.id === '__baseline__' || job.byId[c.id]) continue;
    if (Array.isArray(c.plays) ? c.plays.length !== job.scenarios : typeof c.build !== 'function') throw new Error(`createSearch: candidate ${c.id} needs one play per scenario`);
    const e = makeEntry(job, c, round);
    job.entries.push(e);
    job.byId[e.id] = e;
    added.push(e.id);
  }
  return added;
}

function stageBlocks(job) {
  return job.phase === 'held' ? job.plan.heldBlocks : job.plan.rungBlocks[job.rung];
}

function openStage(job) {
  job.tasks = [];
  if (job.phase === 'done') return;
  const blocks = stageBlocks(job);
  const ids = job.phase === 'held' ? job.heldIds : job.active;
  const list = [job.baseline];
  for (let i = 0; i < ids.length; i++) list.push(job.byId[ids[i]]);
  for (let e = 0; e < list.length; e++) {
    for (let s = 0; s < job.scenarios; s++) {
      for (let k = 0; k < blocks.length; k++) {
        const b = job.blocks[blocks[k]];
        const have = list[e].rows[s][b.index];
        if (have && have.length >= b.n) continue;
        if (!have) list[e].rows[s][b.index] = [];
        job.tasks.push({ id: ++job.taskSeq, entry: list[e], s, b, state: 'todo' });
      }
    }
  }
  if (job.tasks.length === 0) closeStage(job);
}

function stageOpen(job) {
  for (let i = 0; i < job.tasks.length; i++) if (job.tasks[i].state !== 'done') return true;
  return false;
}

function closeStage(job) {
  if (job.phase === 'held') {
    job.stages.push({ phase: 'held', round: job.round, rung: -1, entries: job.heldIds.length });
    job.phase = 'done';
    job.tasks = [];
    return;
  }
  const ranked = rankIds(job, job.active, 'train');
  for (let i = 0; i < ranked.length; i++) job.byId[ranked[i]].reached = job.rung;
  job.stages.push({ phase: 'train', round: job.round, rung: job.rung, entries: ranked.length });
  if (job.rung < job.rungs.length - 1) {
    const keepN = survivorsOf(ranked.length, job.keep, job.minKeep);
    for (let i = keepN; i < ranked.length; i++) job.byId[ranked[i]].eliminated = true;
    job.active = ranked.slice(0, keepN);
    job.rung++;
    openStage(job);
    return;
  }
  for (let i = 0; i < ranked.length; i++) job.finalists.push(ranked[i]);
  if (job.round < job.rounds && job.expand) {
    const finalists = rankIds(job, job.finalists, 'train').map((id) => publicEntry(job, job.byId[id]));
    const fresh = job.expand(finalists, job.round + 1);
    const added = addCandidates(job, Array.isArray(fresh) ? fresh : [], job.round + 1);
    if (added.length > 0) {
      job.round++;
      job.rung = 0;
      job.active = added;
      openStage(job);
      return;
    }
  }
  job.heldIds = rankIds(job, job.finalists, 'train').slice(0, job.topK);
  job.phase = job.plan.heldBlocks.length > 0 ? 'held' : 'done';
  job.active = [];
  openStage(job);
}

/**
 * Paired comparison of one entry with the baseline over the seeds BOTH have finished in every scenario.
 * set: 'train' | 'held'. -> { n, diff (mean of entry - baseline), ci (95 % half-interval, Student t), lo, hi, sd,
 * value (entry's mean), base (baseline's mean over the same seeds) }. The per-seed value is the weighted mix over the
 * scenarios, each scored on the SAME seed.
 */
export function compareEntry(job, entry, set) {
  const diffs = [];
  let sumV = 0;
  let sumB = 0;
  const want = set === 'held' ? 'held' : 'train';
  for (let k = 0; k < job.blocks.length; k++) {
    const b = job.blocks[k];
    if (b.set !== want) continue;
    let common = b.n;
    for (let s = 0; s < job.scenarios && common > 0; s++) {
      const x = entry.rows[s][b.index];
      const y = job.baseline.rows[s][b.index];
      common = Math.min(common, x ? x.length : 0, y ? y.length : 0);
    }
    for (let i = 0; i < common; i++) {
      let v = 0;
      let base = 0;
      for (let s = 0; s < job.scenarios; s++) {
        v += job.weights[s] * job.score(entry.rows[s][b.index][i], s);
        base += job.weights[s] * job.score(job.baseline.rows[s][b.index][i], s);
      }
      diffs.push(v - base);
      sumV += v;
      sumB += base;
    }
  }
  const m = meanInterval(diffs);
  const n = diffs.length;
  return { n, diff: m.mean, ci: m.ci, lo: m.lo, hi: m.hi, sd: m.sd, value: n ? sumV / n : 0, base: n ? sumB / n : 0 };
}

function rankIds(job, ids, set) {
  const scored = ids.map((id) => ({ id, e: job.byId[id], c: compareEntry(job, job.byId[id], set) }));
  scored.sort((a, b) => (b.c.diff - a.c.diff) || (a.e.order - b.e.order));
  return scored.map((x) => x.id);
}

function publicEntry(job, e) {
  const train = compareEntry(job, e, 'train');
  const held = compareEntry(job, e, 'held');
  return {
    id: e.id, order: e.order, round: e.round, reached: e.reached, eliminated: e.eliminated, finalist: job.finalists.indexOf(e.id) >= 0,
    data: e.data, plays: e.plays, train, heldOut: held.n > 0 ? held : null,
  };
}

function checkRows(task, rows) {
  if (!Array.isArray(rows) || rows.length > task.b.n) throw new Error('submitSearchTask: rows do not fit the task');
  for (let i = 0; i < rows.length; i++) {
    if (!rows[i] || rows[i].seed !== playSeed(task.b.seedBase, i) || typeof rows[i].outcome !== 'string') {
      throw new Error(`submitSearchTask: row ${i} is not the completed play of seed index ${i} of this block`);
    }
  }
}

/**
 * Run up to `maxPlays` more plays (all that remain when omitted) on the calling thread. `shouldCancel` is asked before
 * every play; when it answers true the search is marked cancelled and nothing more runs. Returns the number of plays
 * completed by this call. Tasks leased with takeSearchTasks are left to whoever took them.
 */
export function advanceSearch(job, maxPlays, shouldCancel) {
  const limit = maxPlays === undefined || maxPlays === null ? Infinity : Math.max(0, Math.floor(maxPlays));
  let ran = 0;
  let cursor = 0;
  while (ran < limit && job.phase !== 'done' && !job.cancelled) {
    while (cursor < job.tasks.length && job.tasks[cursor].state !== 'todo') cursor++;
    if (cursor >= job.tasks.length) {
      if (stageOpen(job)) break; // the rest of this stage is out with workers
      closeStage(job);
      cursor = 0;
      continue;
    }
    if (shouldCancel && shouldCancel()) {
      job.cancelled = true;
      break;
    }
    const t = job.tasks[cursor];
    const rows = t.entry.rows[t.s][t.b.index];
    const i = rows.length;
    const seed = playSeed(t.b.seedBase, i);
    rows.push(job.runRow(playOf(job, t.entry, t.s), seed, i));
    job.done++;
    ran++;
    if (rows.length >= t.b.n) t.state = 'done';
  }
  if (!job.cancelled && job.phase !== 'done' && job.tasks.length > 0 && !stageOpen(job)) closeStage(job);
  return ran;
}

/**
 * Lease up to `max` untouched tasks to an outside runner (a worker pool). Each is one block of one play:
 *   { taskId, play, seedBase, n }   = montecarlo.runBatch(play, { n, seedBase }) -> result.plays
 * Hand the rows back with submitSearchTask. Returns [] when nothing can be leased right now.
 */
export function takeSearchTasks(job, max) {
  const out = [];
  if (job.cancelled || job.phase === 'done') return out;
  const limit = Math.max(0, Math.floor(fin(max) ? max : 1));
  for (let i = 0; i < job.tasks.length && out.length < limit; i++) {
    const t = job.tasks[i];
    if (t.state !== 'todo' || t.entry.rows[t.s][t.b.index].length > 0) continue;
    t.state = 'leased';
    out.push({ taskId: t.id, play: playOf(job, t.entry, t.s), seedBase: t.b.seedBase, n: t.b.n });
  }
  return out;
}

/**
 * Rows of a leased task, from play index 0 (all n of them, or the prefix that finished before a cancel / a failure).
 * A short list puts the rest of the block back for advanceSearch. Every row must be the completed play of its seed.
 * Returns true when the task is now complete.
 */
export function submitSearchTask(job, taskId, rows) {
  let t = null;
  for (let i = 0; i < job.tasks.length; i++) if (job.tasks[i].id === taskId) t = job.tasks[i];
  if (!t || t.state !== 'leased') return false;
  checkRows(t, rows);
  const store = t.entry.rows[t.s][t.b.index];
  job.done += rows.length - store.length;
  store.length = 0;
  for (let i = 0; i < rows.length; i++) store.push(rows[i]);
  t.state = rows.length >= t.b.n ? 'done' : 'todo';
  if (t.state === 'done' && !job.cancelled && !stageOpen(job)) closeStage(job);
  return t.state === 'done';
}

/** Stop the search: nothing more is run or leased; searchResult() describes exactly what finished. */
export function cancelSearch(job) {
  if (job.phase !== 'done') job.cancelled = true;
}

/** True when the search has nothing left to do (finished or cancelled). */
export function searchFinished(job) {
  return job.phase === 'done' || job.cancelled;
}

function trainCost(job, count, fromRung) {
  let plays = 0;
  let alive = count;
  for (let k = fromRung; k < job.rungs.length; k++) {
    const inc = job.rungs[k] - (k > 0 ? job.rungs[k - 1] : 0);
    plays += alive * inc * job.scenarios;
    alive = survivorsOf(alive, job.keep, job.minKeep);
  }
  return plays;
}

/**
 * { done, total, phase, round, rung }: plays completed and an estimate of the plays of the whole search (exact for
 * the stages that are already planned, an upper bound for combination rounds that have not been generated yet).
 */
export function searchProgress(job) {
  let left = 0;
  for (let i = 0; i < job.tasks.length; i++) {
    const t = job.tasks[i];
    if (t.state !== 'done') left += t.b.n - t.entry.rows[t.s][t.b.index].length;
  }
  let future = 0;
  if (!job.cancelled && job.phase === 'train') {
    if (job.rung < job.rungs.length - 1) future += trainCost(job, survivorsOf(job.active.length, job.keep, job.minKeep), job.rung + 1);
    let finalists = job.finalists.length + Math.min(job.active.length, Math.max(job.minKeep, 1));
    if (job.expand) {
      for (let r = job.round; r < job.rounds; r++) {
        future += trainCost(job, job.expandMax, 0);
        finalists += Math.min(job.expandMax, job.minKeep);
      }
    }
    const held = job.plan.heldOut.length;
    future += (1 + Math.min(job.topK, finalists)) * held * job.scenarios;
  }
  const total = job.cancelled ? job.done : job.done + left + future;
  return { done: job.done, total: Math.max(total, job.done), phase: job.cancelled ? 'cancelled' : job.phase, round: job.round, rung: job.rung };
}

/**
 * The search as it stands (also after a cancel: exactly the plays that finished).
 *   -> { status: 'running' | 'done' | 'cancelled', complete, cancelled, plays, phase, round, rung,
 *        seeds: { train: [seed], heldOut: [seed] },
 *        baseline: { train: { n, value }, heldOut: { n, value } | null },
 *        ranked: [entry]    finalists first (by training difference, best first), then the eliminated ones by how far
 *                           they got; entry = { id, rank, order, round, reached, eliminated, finalist, data, plays,
 *                           train: { n, diff, ci, lo, hi, value, base }, heldOut: the same | null (not re-tested) }
 *        stages: [{ phase, round, rung, entries }] }
 */
export function searchResult(job) {
  const list = job.entries.map((e) => publicEntry(job, e));
  list.sort((a, b) => (Number(b.finalist) - Number(a.finalist)) || (b.reached - a.reached) || (b.train.n - a.train.n) || (b.train.diff - a.train.diff) || (a.order - b.order));
  for (let i = 0; i < list.length; i++) list[i].rank = i + 1;
  const count = (set) => {
    let n = 0;
    let sum = 0;
    for (let k = 0; k < job.blocks.length; k++) {
      const b = job.blocks[k];
      if (b.set !== set) continue;
      let common = b.n;
      for (let s = 0; s < job.scenarios; s++) common = Math.min(common, (job.baseline.rows[s][b.index] || []).length);
      for (let i = 0; i < common; i++) {
        let v = 0;
        for (let s = 0; s < job.scenarios; s++) v += job.weights[s] * job.score(job.baseline.rows[s][b.index][i], s);
        sum += v;
        n++;
      }
    }
    return { n, value: n ? sum / n : 0 };
  };
  const held = count('held');
  return {
    status: job.phase === 'done' ? 'done' : job.cancelled ? 'cancelled' : 'running',
    complete: job.phase === 'done',
    cancelled: job.cancelled && job.phase !== 'done',
    plays: job.done,
    phase: job.phase,
    round: job.round,
    rung: job.rung,
    seeds: { train: job.plan.train.slice(), heldOut: job.plan.heldOut.slice() },
    baseline: { train: count('train'), heldOut: held.n > 0 ? held : null },
    ranked: list,
    stages: job.stages.slice(),
  };
}

/** All rows an entry (or the baseline, id '__baseline__') has finished in scenario `s`, in seed-plan order. */
export function entryRows(job, id, s, set) {
  const e = id === '__baseline__' ? job.baseline : job.byId[id];
  const out = [];
  if (!e) return out;
  for (let k = 0; k < job.blocks.length; k++) {
    const b = job.blocks[k];
    if (set && b.set !== set) continue;
    const rows = e.rows[s][b.index];
    if (rows) for (let i = 0; i < rows.length; i++) out.push(rows[i]);
  }
  return out;
}

/**
 * Rows of an entry and of the baseline in scenario `s` over the seeds BOTH have finished (so the two lists line up
 * play for play). -> { entry: [row], baseline: [row] }
 */
export function pairedRows(job, id, s, set) {
  const e = job.byId[id];
  const out = { entry: [], baseline: [] };
  if (!e) return out;
  for (let k = 0; k < job.blocks.length; k++) {
    const b = job.blocks[k];
    if (set && b.set !== set) continue;
    const x = e.rows[s][b.index] || [];
    const y = job.baseline.rows[s][b.index] || [];
    const n = Math.min(x.length, y.length);
    for (let i = 0; i < n; i++) {
      out.entry.push(x[i]);
      out.baseline.push(y[i]);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Verdicts: training number vs held-out number
// ---------------------------------------------------------------------------------------------------------------

/**
 * What the held-out re-test says about a training winner.
 *   code 'real'      held-out difference is positive and its 95 % interval excludes zero
 *        'unclear'   held-out difference is positive but the interval includes zero
 *        'worse'     held-out difference is zero or negative
 *        'no_gain'   not even better on the training seeds
 *        'untested'  not re-tested (not in the top K, or the search was cancelled first)
 */
export function verdictOf(train, heldOut) {
  if (!train || !(train.n > 0)) return 'untested';
  if (!heldOut || !(heldOut.n > 1)) return train.diff > 0 ? 'untested' : 'no_gain';
  if (heldOut.lo > 0) return 'real';
  if (heldOut.diff > 0) return 'unclear';
  return 'worse';
}

/** Plain words for a verdict code. `side`: 'offense' (default) or 'defense'. */
export function verdictWords(code) {
  switch (code) {
    case 'real': return 'holds up on held-out seeds';
    case 'unclear': return 'not a real improvement (within the noise on held-out seeds)';
    case 'worse': return 'did not hold up on held-out seeds';
    case 'no_gain': return 'no better than the current call';
    default: return 'not re-tested on held-out seeds';
  }
}

/**
 * One honest sentence: "+1.9 yd/play on training (24 seeds), +0.4 +/- 0.6 on held-out (100 seeds): not a real
 * improvement (within the noise on held-out seeds)". opts = { unit, digits, sign (-1 shows the numbers from the other
 * side's point of view) }.
 */
export function overfitSentence(train, heldOut, opts) {
  const o = opts || {};
  const d = fin(o.digits) ? o.digits : 1;
  const sg = o.sign === -1 ? -1 : 1;
  const unit = o.unit ? ` ${o.unit}` : '';
  if (!train || !(train.n > 0)) return 'Not simulated yet.';
  const t = `${signedText(sg * train.diff, d)}${unit} on training (${train.n} seed${train.n === 1 ? '' : 's'})`;
  const code = verdictOf(train, heldOut);
  if (!heldOut || !(heldOut.n > 0)) return `${t}: ${verdictWords(code)}.`;
  return `${t}, ${signedText(sg * heldOut.diff, d)} +/- ${heldOut.ci.toFixed(d)} on held-out (${heldOut.n} seed${heldOut.n === 1 ? '' : 's'}): ${verdictWords(code)}.`;
}

// ---------------------------------------------------------------------------------------------------------------
// Variations of an offensive play
// ---------------------------------------------------------------------------------------------------------------

/** The families of single changes, in the order they are generated (and applied inside a combination). */
export const VARIATION_KINDS = Object.freeze([
  Object.freeze({ id: 'formation', label: 'Formation (same personnel)', doc: 'Another formation of the same personnel grouping, with the same concept installed on it.' }),
  Object.freeze({ id: 'concept', label: 'Concept', doc: 'Another concept on the alignment as it stands (routes, reads, drop and protection come from the concept).' }),
  Object.freeze({ id: 'split', label: 'Receiver split', doc: 'One detached receiver lines up wider or tighter.' }),
  Object.freeze({ id: 'motion', label: 'Motion on / off', doc: 'Add one pre-snap motion, or remove the one the play has.' }),
  Object.freeze({ id: 'route', label: 'Route swap', doc: 'One receiver runs a sibling route of the same family (curl for hitch, post for dig, ...).' }),
  Object.freeze({ id: 'depth', label: 'Route depth', doc: 'One route breaks deeper or shallower.' }),
  Object.freeze({ id: 'protection', label: 'Protection', doc: 'Another protection call for the line.' }),
  Object.freeze({ id: 'read', label: 'Progression order', doc: 'The quarterback reads the same receivers in another order.' }),
]);

const KIND_RANK = VARIATION_KINDS.reduce((m, k, i) => { m[k.id] = i; return m; }, {});
const PROTECTIONS = ['man', 'slide_l', 'slide_r', 'half_slide_l', 'half_slide_r', 'max'];
const DEPTH_MIN = 1;
const DEPTH_MAX = 45;

function offPlayer(play, id) {
  const list = play.offense.players;
  for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
  return null;
}

function isSkill(p) {
  return !!p && p.pos !== 'OL' && p.pos !== 'QB';
}

function runsRoute(p) {
  return !!p && isObj(p.route) && Array.isArray(p.route.points) && p.route.points.length > 0 && (p.role === 'route' || p.role === 'check_release');
}

function hasMotion(p) {
  return !!p && isObj(p.motion) && Array.isArray(p.motion.points) && p.motion.points.length > 0;
}

function snapSpot(p) {
  return hasMotion(p) ? motionEndAlign(p) : { dx: p.align.dx, dy: p.align.dy };
}

function isTemplateRoute(route) {
  return isObj(route) && isObj(route.params) && !!getRouteTemplate(route.name);
}

function resolveFor(play, player, templateId, opts) {
  const pseudo = { align: snapSpot(player), onLine: !!player.onLine };
  return resolveRoute(templateId, pseudo, { ballY: play.situation.ballY, losX: play.situation.losX, ...(opts || {}) });
}

function ptsDistance(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return Infinity;
  let d = 0;
  for (let i = 0; i < a.length; i++) d += Math.abs(a[i].dx - b[i].dx) + Math.abs(a[i].dy - b[i].dy);
  return d;
}

// Which side counts as OUTSIDE for his current library route (a back may have been released either way): the route
// is resolved both ways and the closer shape wins - the same rule the route editor uses.
function inferSide(play, player) {
  const r = player.route;
  if (!isTemplateRoute(r)) return undefined;
  let best;
  let bestD = Infinity;
  const sides = ['L', 'R'];
  for (let i = 0; i < sides.length; i++) {
    const d = ptsDistance(resolveFor(play, player, r.name, { ...r.params, side: sides[i] }).points, r.points);
    if (d < bestD - 1e-9) {
      bestD = d;
      best = sides[i];
    }
  }
  return Number.isFinite(bestD) ? best : undefined;
}

function clampRoutePoints(play, player) {
  const s = snapSpot(player);
  const sx = play.situation.losX + s.dx;
  const sy = play.situation.ballY + s.dy;
  const fix = (pts) => {
    for (let i = 0; i < pts.length; i++) {
      pts[i].dx = r2(clamp(sx + pts[i].dx, 0.5, FIELD.LENGTH - 0.5) - sx);
      pts[i].dy = r2(clamp(sy + pts[i].dy, 0.5, FIELD.WIDTH - 0.5) - sy);
    }
  };
  fix(player.route.points);
  if (player.route.option && Array.isArray(player.route.option.alternatives)) player.route.option.alternatives.forEach(fix);
}

// His snap spot moved (split, motion): a library route is rebuilt from the new spot, a hand-shaped one is kept and
// only pulled back inside the field.
function refitRoute(play, player, side) {
  const r = player.route;
  if (!isObj(r) || !Array.isArray(r.points)) return;
  if (!isTemplateRoute(r)) {
    clampRoutePoints(play, player);
    return;
  }
  const out = resolveFor(play, player, r.name, { ...r.params, side, releaseDelay: r.releaseDelay, stem: r.stem, afterEnd: r.afterEnd });
  if (!r.option) out.option = null;
  player.route = out;
}

function qbDepth(play) {
  const list = play.offense.players;
  for (let i = 0; i < list.length; i++) if (list[i].pos === 'QB') return list[i].align.dx;
  return -5;
}

function protectionNotes(play) {
  const o = play.offense;
  const ids = o.players.filter((p) => p.pos !== 'QB' && (p.role === 'block' || p.role === 'check_release')).map((p) => p.id);
  const c = o.conceptId ? getConcept(o.conceptId) : null;
  return `${c ? `${c.name}: ` : ''}${protectionLabel(o.protection.scheme)} protection; blockers ${ids.join(', ')}.`;
}

function routeLabel(route) {
  if (!isObj(route)) return 'no route';
  const t = getRouteTemplate(route.name);
  return t ? t.name.toLowerCase() : titleCase(route.name || 'custom').toLowerCase();
}

function ordinal(n) {
  return n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : `${n}th`;
}

/**
 * Apply ONE change to a play. Returns { play, text } - a new PlayConfig (the input is never mutated; the defense is
 * re-aligned to the new offense) and the change in plain English - or null when the change does not apply to this
 * play (no such player, not a library route, already that value ...). The result still has to pass isLegalVariant.
 *
 * op = { kind: 'depth', playerId, delta }        route breaks `delta` yards deeper (+) / shallower (-)
 *      { kind: 'route', playerId, to }           swap his library route for template `to`
 *      { kind: 'split', playerId, delta }        line up `delta` yards wider (+) / tighter (-)
 *      { kind: 'concept', to }                   install concept `to` on the current alignment
 *      { kind: 'formation', to }                 formation `to` (same personnel), current concept re-installed
 *      { kind: 'motion', playerId, to }          motion type, or 'none' to remove his motion
 *      { kind: 'protection', to }                protection scheme
 *      { kind: 'read', from, to }                move the read at position `from` to position `to` (0-based)
 */
export function applyOp(play, op) {
  if (!isObj(play) || !isObj(play.offense) || !Array.isArray(play.offense.players) || !isObj(op)) return null;
  const copy = clonePlay(play);
  const o = copy.offense;
  const sit = copy.situation;
  let text = null;

  if (op.kind === 'depth') {
    const p = offPlayer(copy, op.playerId);
    if (!runsRoute(p) || !fin(op.delta) || op.delta === 0) return null;
    const r = p.route;
    const word = op.delta > 0 ? 'deeper' : 'shallower';
    if (isTemplateRoute(r)) {
      const t = getRouteTemplate(r.name);
      if (t.adjustable.indexOf('depth') < 0 || !(r.params.depth >= DEPTH_MIN)) return null;
      const next = r2(clamp(r.params.depth + op.delta, DEPTH_MIN, DEPTH_MAX));
      if (next === r.params.depth) return null;
      const out = resolveFor(copy, p, r.name, { ...r.params, depth: next, side: inferSide(copy, p), releaseDelay: r.releaseDelay, stem: r.stem, afterEnd: r.afterEnd });
      if (!r.option) out.option = null;
      p.route = out;
      text = `${p.id}: ${routeLabel(r)} ${yd(next - r.params.depth)} ${word} (${yd(r.params.depth)} to ${yd(next)})`;
    } else {
      // A hand-shaped route keeps its shape: the whole stem gets longer or shorter (what the What-If depth variable does).
      if (routeMaxDepth(r) < 4) return null;
      const s = snapSpot(p);
      const first = r.points[0].dx + op.delta;
      if (first + s.dx < 0.5) return null;
      const shift = (pts) => { for (let i = 0; i < pts.length; i++) pts[i].dx = r2(pts[i].dx + op.delta); };
      shift(r.points);
      if (r.option && Array.isArray(r.option.alternatives)) r.option.alternatives.forEach(shift);
      clampRoutePoints(copy, p);
      text = `${p.id}: ${routeLabel(r)} route ${yd(op.delta)} ${word}`;
    }
  } else if (op.kind === 'route') {
    const p = offPlayer(copy, op.playerId);
    const t = getRouteTemplate(op.to);
    if (!runsRoute(p) || !isTemplateRoute(p.route) || !t || t.id === 'check_release' || t.id === getRouteTemplate(p.route.name).id) return null;
    const r = p.route;
    const ro = { side: inferSide(copy, p) };
    if (p.role === 'check_release') ro.releaseDelay = r.releaseDelay; // he still checks his protection first
    p.route = resolveFor(copy, p, t.id, ro);
    text = `${p.id}: ${t.name.toLowerCase()} instead of ${routeLabel(r)}`;
  } else if (op.kind === 'split') {
    const p = offPlayer(copy, op.playerId);
    if (!isSkill(p) || hasMotion(p) || !fin(op.delta) || op.delta === 0 || Math.abs(p.align.dy) < 4) return null;
    const side = p.align.dy > 0 ? 1 : -1;
    const room = (side > 0 ? FIELD.WIDTH - sit.ballY : sit.ballY) - MIN_SIDELINE_MARGIN;
    const next = r2(clamp(Math.abs(p.align.dy) + op.delta, 4, room));
    if (Math.abs(next - Math.abs(p.align.dy)) < 0.5) return null;
    const was = Math.abs(p.align.dy);
    const routeSide = inferSide(copy, p);
    p.align.dy = side * next;
    refitRoute(copy, p, routeSide);
    text = `${p.id}: split ${yd(next - was)} ${next > was ? 'wider' : 'tighter'} (${yd(was)} to ${yd(next)} from the ball)`;
  } else if (op.kind === 'concept') {
    const c = getConcept(op.to);
    if (!c || c.id === o.conceptId) return null;
    const was = o.conceptId ? getConcept(o.conceptId) : null;
    const next = setConcept(o, c.id, { ballY: sit.ballY, losX: sit.losX });
    next.sandbox = !!o.sandbox;
    copy.offense = next;
    for (let i = 0; i < next.players.length; i++) if (hasMotion(next.players[i]) && isObj(next.players[i].route)) refitRoute(copy, next.players[i], undefined);
    text = `Concept: ${c.name} instead of ${was ? was.name : 'the hand-built routes'} (routes, reads, drop and protection come from the concept)`;
  } else if (op.kind === 'formation') {
    const f = getFormation(op.to);
    const c = o.conceptId ? getConcept(o.conceptId) : null;
    if (!f || !c || f.id === o.formationId) return null;
    let built;
    try {
      built = buildOffense({ formationId: f.id, personnel: o.personnel, conceptId: c.id, ballY: sit.ballY, losX: sit.losX, sandbox: !!o.sandbox, roster: o.players });
    } catch (err) {
      return null;
    }
    if (built.formationId !== f.id) return null; // the grouping does not fit this formation
    const was = getFormation(o.formationId);
    // the quarterback's plan dials are the user's: a formation change keeps them
    for (const k of ['aggressiveness', 'riskTolerance', 'minSeparation', 'anticipation']) if (fin(o.qb[k])) built.qb[k] = o.qb[k];
    copy.offense = built;
    text = `Formation: ${f.name} instead of ${was ? was.name : 'the current alignment'} (${c.name} re-installed on it)`;
  } else if (op.kind === 'motion') {
    const p = offPlayer(copy, op.playerId);
    if (!p) return null;
    if (op.to === 'none' || !op.to) {
      if (!hasMotion(p)) return null;
      const side = inferSide(copy, p);
      const was = p.motion.type;
      p.motion = null;
      refitRoute(copy, p, side);
      text = `${p.id}: no pre-snap motion (was ${titleCase(was || 'custom').toLowerCase()})`;
    } else {
      let def = null;
      for (let i = 0; i < MOTION_TYPES.length; i++) if (MOTION_TYPES[i].id === op.to) def = MOTION_TYPES[i];
      if (!def || !isSkill(p) || p.onLine || hasMotion(p) || Math.abs(p.align.dy) < 4) return null;
      for (let i = 0; i < o.players.length; i++) if (hasMotion(o.players[i])) return null; // one motion at a time
      p.motion = buildMotion(p, def.id, { ballY: sit.ballY, qbDx: qbDepth(copy) });
      refitRoute(copy, p, undefined);
      text = `${p.id}: ${def.label.toLowerCase()} motion before the snap`;
    }
  } else if (op.kind === 'protection') {
    if (PROTECTIONS.indexOf(op.to) < 0 || !isObj(o.protection) || o.protection.scheme === op.to) return null;
    const was = o.protection.scheme;
    o.protection.scheme = op.to;
    text = `Protection: ${protectionLabel(op.to)} instead of ${protectionLabel(was)}`;
  } else if (op.kind === 'read') {
    const prog = isObj(o.qb) && Array.isArray(o.qb.progression) ? o.qb.progression : null;
    if (!prog || !Number.isInteger(op.from) || !Number.isInteger(op.to) || op.from === op.to || op.from < 0 || op.to < 0 || op.from >= prog.length || op.to >= prog.length) return null;
    const e = prog.splice(op.from, 1)[0];
    prog.splice(op.to, 0, e);
    text = `Reads: ${e.targetId} is read ${ordinal(op.to + 1)} instead of ${ordinal(op.from + 1)}`;
  } else {
    return null;
  }

  if (isObj(copy.offense.protection)) copy.offense.protection.notes = protectionNotes(copy);
  applyDefense(copy);
  return { play: copy, text };
}

/** Stable id of an op: 'depth:Z:+2', 'route:X:curl', 'split:H:-2', 'concept:mills', 'motion:H:jet', 'read:2>0' ... */
export function opId(op) {
  const num = (v) => `${v > 0 ? '+' : ''}${v}`;
  switch (op.kind) {
    case 'depth': return `depth:${op.playerId}:${num(op.delta)}`;
    case 'split': return `split:${op.playerId}:${num(op.delta)}`;
    case 'route': return `route:${op.playerId}:${op.to}`;
    case 'motion': return `motion:${op.playerId}:${op.to || 'none'}`;
    case 'read': return `read:${op.from}>${op.to}`;
    default: return `${op.kind}:${op.to}`;
  }
}

// Two changes that cannot sit in one combination: they rewrite the same thing, or one of them rebuilds the routes
// the other refers to.
function opSlot(op) {
  if (op.kind === 'depth' || op.kind === 'route') return `route:${op.playerId}`;
  if (op.kind === 'split') return `align:${op.playerId}`;
  if (op.kind === 'formation' || op.kind === 'concept') return 'structure';
  return op.kind;
}

/** May these two single changes be combined? */
export function opsCompatible(a, b) {
  const sa = opSlot(a);
  const sb = opSlot(b);
  if (sa === sb) return false;
  if (sa === 'structure') return b.kind === 'protection';
  if (sb === 'structure') return a.kind === 'protection';
  if ((a.kind === 'motion' && b.kind === 'split' && a.playerId === b.playerId) || (b.kind === 'motion' && a.kind === 'split' && a.playerId === b.playerId)) return false;
  return true;
}

function canonicalOps(ops) {
  return ops.slice().sort((a, b) => (KIND_RANK[a.kind] - KIND_RANK[b.kind]) || (opId(a) < opId(b) ? -1 : opId(a) > opId(b) ? 1 : 0));
}

/**
 * What the engine can tell apart: the offense without its free-text notes. Two plays with the same signature (and
 * the same defense settings) simulate identically.
 */
export function offenseSignature(play) {
  return JSON.stringify(play.offense, (k, v) => (k === 'notes' ? undefined : v));
}

function formationLegal(play) {
  return checkFormation(play.offense.players, { sandbox: false, ballY: play.situation.ballY }).legal;
}

/**
 * Is `variant` a play the lab may simulate as a variation of `baseline`? validatePlay must pass, and a legal
 * baseline may not become an illegal formation / motion (a sandbox baseline that is already illegal is not held to it).
 */
export function isLegalVariant(variant, baselineLegal) {
  if (validatePlay(variant).length > 0) return false;
  return baselineLegal ? formationLegal(variant) : true;
}

/**
 * Build one variation from a list of single changes (applied in a canonical order, so the same set of changes
 * always gives the same play). -> { id, ops, kind, label, changes: [text], play } or null when a change does not
 * apply or the result is not a legal play.
 */
export function buildVariation(play, ops, baselineLegal) {
  const list = canonicalOps(ops);
  let cur = play;
  const changes = [];
  for (let i = 0; i < list.length; i++) {
    const r = applyOp(cur, list[i]);
    if (!r) return null;
    cur = r.play;
    changes.push(r.text);
  }
  if (cur === play) return null;
  const legal = baselineLegal === undefined ? formationLegal(play) : baselineLegal;
  if (!isLegalVariant(cur, legal)) return null;
  return {
    id: list.map(opId).join(' + '),
    ops: list,
    kind: list.length === 1 ? list[0].kind : 'combo',
    label: changes.join('; '),
    changes,
    play: cur,
  };
}

function singleOps(play, opts) {
  const o = opts || {};
  const kinds = Array.isArray(o.kinds) && o.kinds.length ? o.kinds : VARIATION_KINDS.map((k) => k.id);
  const want = (k) => kinds.indexOf(k) >= 0;
  // smallest change first: when two deltas clamp to the same play, the variation keeps the id of the smaller one
  const byMagnitude = (list) => list.filter((v) => fin(v) && v !== 0).sort((a, b) => (Math.abs(a) - Math.abs(b)) || (a - b));
  const depthDeltas = byMagnitude(Array.isArray(o.depthDeltas) && o.depthDeltas.length ? o.depthDeltas : BUDGETS.standard.depthDeltas);
  const splitDeltas = byMagnitude(Array.isArray(o.splitDeltas) && o.splitDeltas.length ? o.splitDeltas : BUDGETS.standard.splitDeltas);
  const off = play.offense;
  const ops = [];
  if (want('formation') && off.conceptId && getConcept(off.conceptId)) {
    let list = [];
    try {
      list = listFormations(off.personnel);
    } catch (err) {
      list = [];
    }
    for (let i = 0; i < list.length; i++) if (list[i].id !== off.formationId) ops.push({ kind: 'formation', to: list[i].id });
  }
  if (want('concept')) {
    for (let i = 0; i < CONCEPTS.length; i++) if (CONCEPTS[i].id !== off.conceptId) ops.push({ kind: 'concept', to: CONCEPTS[i].id });
  }
  const skill = off.players.filter(isSkill);
  if (want('split')) {
    for (let i = 0; i < skill.length; i++) for (let k = 0; k < splitDeltas.length; k++) ops.push({ kind: 'split', playerId: skill[i].id, delta: splitDeltas[k] });
  }
  if (want('motion')) {
    const moving = skill.filter(hasMotion);
    if (moving.length) for (let i = 0; i < moving.length; i++) ops.push({ kind: 'motion', playerId: moving[i].id, to: 'none' });
    else for (let i = 0; i < skill.length; i++) for (let k = 0; k < MOTION_TYPES.length; k++) ops.push({ kind: 'motion', playerId: skill[i].id, to: MOTION_TYPES[k].id });
  }
  if (want('route')) {
    for (let i = 0; i < skill.length; i++) {
      const p = skill[i];
      if (!runsRoute(p) || !isTemplateRoute(p.route)) continue;
      const t = getRouteTemplate(p.route.name);
      const sib = listRoutes(t.category);
      for (let k = 0; k < sib.length; k++) if (sib[k].id !== t.id) ops.push({ kind: 'route', playerId: p.id, to: sib[k].id });
    }
  }
  if (want('depth')) {
    for (let i = 0; i < skill.length; i++) if (runsRoute(skill[i])) for (let k = 0; k < depthDeltas.length; k++) ops.push({ kind: 'depth', playerId: skill[i].id, delta: depthDeltas[k] });
  }
  if (want('protection')) {
    for (let i = 0; i < PROTECTIONS.length; i++) ops.push({ kind: 'protection', to: PROTECTIONS[i] });
  }
  if (want('read') && isObj(off.qb) && Array.isArray(off.qb.progression)) {
    const prog = off.qb.progression;
    const movable = (r) => isObj(r) && r.kind !== 'checkdown';
    for (let i = 1; i < prog.length; i++) if (movable(prog[i])) ops.push({ kind: 'read', from: i, to: 0 });
    for (let i = 1; i + 1 < prog.length; i++) if (movable(prog[i]) && movable(prog[i + 1])) ops.push({ kind: 'read', from: i, to: i + 1 });
  }
  return ops;
}

/**
 * Every legal single-change neighbour of `play`, in a fixed order (by family, then by player / value).
 * opts = { kinds: [VARIATION_KINDS id] (default all), depthDeltas: [yd], splitDeltas: [yd] }
 * -> [{ id, ops: [op], kind, label, changes: [text], play }]. Each play passes validatePlay, keeps a legal formation
 * legal, and differs from the baseline (and from every other variation) in what the engine reads.
 */
export function generateVariations(play, opts) {
  if (!isObj(play) || validatePlay(play).length > 0) return [];
  const legal = formationLegal(play);
  const seen = {};
  seen[offenseSignature(applyDefense(clonePlay(play)))] = true;
  const out = [];
  const ops = singleOps(play, opts);
  for (let i = 0; i < ops.length; i++) {
    const v = buildVariation(play, [ops[i]], legal);
    if (!v) continue;
    const sig = offenseSignature(v.play);
    if (seen[sig]) continue;
    seen[sig] = true;
    out.push(v);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Scenarios: one coverage, or a weighted mix
// ---------------------------------------------------------------------------------------------------------------

/**
 * Normalise the opponent: -> [{ id (coverage id, or null = the play's own defense exactly as it is), label, weight }]
 * with weights that sum to 1. `coverages` may be null / [] (the play's own call), a list of ids, or a list of
 * { id, weight }. Unknown ids and non-positive weights are dropped; repeated ids add their weights.
 */
export function normalizeCoverages(play, coverages) {
  const own = () => [{ id: null, label: `${getCoverage(play.defense.coverageId).label} (the play's own call)`, weight: 1 }];
  if (!Array.isArray(coverages) || coverages.length === 0) return own();
  const out = [];
  for (let i = 0; i < coverages.length; i++) {
    const c = coverages[i];
    const rawId = isObj(c) ? c.id : c;
    const w = isObj(c) && c.weight !== undefined ? c.weight : 1;
    if (typeof rawId !== 'string' || !(fin(w) && w > 0)) continue;
    const cov = getCoverage(rawId);
    if (cov.id !== rawId) continue;
    const hit = out.find((x) => x.id === cov.id);
    if (hit) hit.weight += w;
    else out.push({ id: cov.id, label: cov.label, weight: w });
  }
  if (out.length === 0) return own();
  let sum = 0;
  for (let i = 0; i < out.length; i++) sum += out[i].weight;
  for (let i = 0; i < out.length; i++) out[i].weight /= sum;
  return out;
}

/** A copy of `play` facing coverage `coverageId` (null = its own call), the defense re-aligned to this offense. */
export function scenarioPlay(play, coverageId) {
  const copy = clonePlay(play);
  if (coverageId !== null && coverageId !== undefined) copy.defense.coverageId = getCoverage(coverageId).id;
  applyDefense(copy);
  return copy;
}

// ---------------------------------------------------------------------------------------------------------------
// The optimizer job
// ---------------------------------------------------------------------------------------------------------------

function comboCandidates(job, finalists) {
  const b = job.budget;
  const improving = finalists.filter((f) => f.train.diff > 0);
  const beam = improving.slice(0, b.beam);
  const singles = improving.filter((f) => f.data.ops.length === 1);
  const out = [];
  for (let i = 0; i < beam.length; i++) {
    const ops = beam[i].data.ops;
    if (ops.length >= b.depth) continue;
    // The best `partners` improving single changes that can be combined with this one (two concepts, or two
    // changes to the same route, cannot): the partner list is chosen per beam entry, so a top of the ranking made
    // of one kind of change does not leave the beam without partners.
    let used = 0;
    for (let k = 0; k < singles.length && used < b.partners; k++) {
      const add = singles[k].data.ops[0];
      let ok = true;
      for (let j = 0; j < ops.length && ok; j++) if (opId(ops[j]) === opId(add) || !opsCompatible(ops[j], add)) ok = false;
      if (!ok) continue;
      used++;
      const v = buildVariation(job.play, ops.concat([add]), job.baselineLegal);
      if (!v || job.variations[v.id]) continue;
      const sig = offenseSignature(v.play);
      if (job.signatures[sig]) continue;
      job.signatures[sig] = true;
      job.variations[v.id] = v;
      out.push({ id: v.id, build: () => job.scenarios.map((s) => scenarioPlay(v.play, s.id)), data: { ops: v.ops } });
    }
  }
  return out;
}

/**
 * Prepare an optimizer run without simulating anything.
 * opts = {
 *   objective   OBJECTIVES id (default 'yards')
 *   coverages   null (the play's own call) | [coverage id] | [{ id, weight }]
 *   budget      'quick' | 'standard' | 'deep' | a budget object (see BUDGETS)
 *   kinds       [VARIATION_KINDS id] (default all)
 *   seedBase    default play.seed
 *   variations  (tests) a ready list from generateVariations / buildVariation instead of the generated one
 *   runRow      (tests) (play, seed, i) -> row instead of the engine
 * }
 * Throws when the play itself cannot be simulated (validatePlay problems).
 */
export function createOptimizer(play, opts) {
  const o = opts || {};
  const problems = validatePlay(play);
  if (problems.length > 0) throw new Error(`The play cannot be simulated: ${problems[0]}`);
  const base = applyDefense(clonePlay(play));
  const budget = getBudget(o.budget);
  const objective = getObjective(o.objective);
  const scenarios = normalizeCoverages(base, o.coverages);
  const legal = formationLegal(base);
  const variations = Array.isArray(o.variations) ? o.variations : generateVariations(base, { kinds: o.kinds, depthDeltas: budget.depthDeltas, splitDeltas: budget.splitDeltas });
  const job = {
    kind: 'optimizer',
    play: base,
    baselineLegal: legal,
    objective,
    budget,
    scenarios,
    kinds: Array.isArray(o.kinds) && o.kinds.length ? o.kinds.slice() : VARIATION_KINDS.map((k) => k.id),
    seedBase: fin(o.seedBase) ? o.seedBase : (fin(play.seed) ? play.seed : 1),
    variations: {},
    signatures: {},
    singles: 0,
    search: null,
  };
  job.signatures[offenseSignature(base)] = true;
  const candidates = [];
  for (let i = 0; i < variations.length; i++) {
    const v = variations[i];
    if (!v || job.variations[v.id]) continue;
    job.variations[v.id] = v;
    job.signatures[offenseSignature(v.play)] = true;
    candidates.push({ id: v.id, build: () => scenarios.map((s) => scenarioPlay(v.play, s.id)), data: { ops: v.ops } });
  }
  job.singles = candidates.length;
  const situation = base.situation;
  job.search = createSearch({
    baseline: { plays: scenarios.map((s) => scenarioPlay(base, s.id)) },
    candidates,
    weights: scenarios.map((s) => s.weight),
    score: (row) => objective.score(row, situation),
    seedBase: job.seedBase,
    rungs: budget.rungs,
    keep: budget.keep,
    heldOut: budget.heldOut,
    topK: budget.topK,
    rounds: Math.max(0, budget.depth - 1),
    expand: (finalists) => comboCandidates(job, finalists),
    expandMax: budget.beam * budget.partners,
    blockSize: o.blockSize,
    runRow: o.runRow,
  });
  return job;
}

/** Run up to `maxPlays` more simulations of an optimizer (or counterplay) job on the calling thread. */
export function advanceOptimizer(job, maxPlays, shouldCancel) {
  return advanceSearch(job.search, maxPlays, shouldCancel);
}

function mixStats(job, id) {
  const keys = ['completionPct', 'yardsPerPlay', 'intPct', 'sackPct', 'explosivePct', 'firstDownPct', 'pressurePct'];
  const a = {};
  const b = {};
  for (let k = 0; k < keys.length; k++) {
    a[keys[k]] = 0;
    b[keys[k]] = 0;
  }
  let n = 0;
  for (let s = 0; s < job.scenarios.length; s++) {
    const pr = pairedRows(job.search, id, s);
    const sa = aggregate(pr.entry);
    const sb = aggregate(pr.baseline);
    n = s === 0 ? pr.entry.length : Math.min(n, pr.entry.length);
    for (let k = 0; k < keys.length; k++) {
      a[keys[k]] += job.scenarios[s].weight * sa[keys[k]];
      b[keys[k]] += job.scenarios[s].weight * sb[keys[k]];
    }
  }
  return { n, variant: a, baseline: b };
}

/**
 * Numbers no real pass play sustains. A variation whose simulated production is beyond them has more likely found a
 * weakness of the SIMULATED defense than a great design; the result says so instead of selling it as a discovery.
 * This is a label on the report only - nothing is filtered, re-ranked or changed.
 */
export const IMPLAUSIBLE = Object.freeze({ minPlays: 20, yardsPerPlay: 15, explosivePct: 40 });

/** The warning for a variation's measured stats ({ n, variant, baseline } of mixStats), or null. */
export function plausibilityWarning(stats) {
  if (!stats || !(stats.n >= IMPLAUSIBLE.minPlays)) return null;
  const v = stats.variant;
  if (!(v.yardsPerPlay >= IMPLAUSIBLE.yardsPerPlay) && !(v.explosivePct >= IMPLAUSIBLE.explosivePct)) return null;
  return `Too good to be true: ${v.yardsPerPlay.toFixed(1)} yards per play with ${Math.round(v.explosivePct)}% explosive plays over ${stats.n} simulated dropbacks is more than a real pass play sustains. `
    + 'Read it as a weakness of the simulated defense against this look (watch a few seeds in the film room), not as a great play.';
}

/** The caveat every optimizer / counterplay result carries. */
export const ESTIMATE_CAVEAT = 'Simulated estimates from this engine on a limited number of seeds - not NFL statistics. "+/-" is a 95% confidence interval of the difference on identical seeds. Training seeds chose the winners; held-out seeds were never used to choose, so the held-out number is the honest one.';

/**
 * The optimizer's report as it stands (complete, running, or cancelled with exactly the plays that finished).
 *   -> { kind: 'optimizer', status, complete, cancelled, plays, progress: { done, total },
 *        objective: { id, label, short, unit, deltaUnit, digits, doc }, budget: { id, label, ... },
 *        coverages: [{ id, label, weight }], kinds, seedBase,
 *        seeds: { train: n, heldOut: n, trainSeeds: [seed], heldOutSeeds: [seed] },
 *        baseline: { train: { n, value }, heldOut: { n, value } | null },
 *        variations (single changes generated), tested (candidates simulated, combinations included),
 *        ranked: [{ id, rank, kind, label, changes: [text], ops, play (the variation as a PlayConfig, the play's own
 *                   defense), round, reached, eliminated, finalist, train: { n, diff, ci, lo, hi, value, base },
 *                   heldOut: same | null, verdict, sentence, stats: { n, variant: {...}, baseline: {...} },
 *                   warning: text | null (see IMPLAUSIBLE) }],
 *        recommended: id | null  (best re-tested variation whose held-out interval is above zero),
 *        headline, caveat }
 */
export function optimizerResult(job) {
  const res = searchResult(job.search);
  const obj = job.objective;
  const ranked = res.ranked.map((e) => {
    const v = job.variations[e.id];
    const verdict = verdictOf(e.train, e.heldOut);
    const stats = mixStats(job, e.id);
    return {
      id: e.id, rank: e.rank, kind: v.kind, label: v.label, changes: v.changes.slice(), ops: v.ops, play: v.play,
      round: e.round, reached: e.reached, eliminated: e.eliminated, finalist: e.finalist,
      train: e.train, heldOut: e.heldOut, verdict,
      sentence: overfitSentence(e.train, e.heldOut, { unit: obj.deltaUnit, digits: obj.digits }),
      stats, warning: plausibilityWarning(stats),
    };
  });
  let recommended = null;
  for (let i = 0; i < ranked.length; i++) {
    const r = ranked[i];
    if (r.verdict !== 'real') continue;
    if (!recommended || r.heldOut.diff > recommended.heldOut.diff) recommended = r;
  }
  const tested = ranked.filter((r) => r.train.n > 0).length;
  const retested = ranked.filter((r) => r.heldOut).length;
  let headline;
  if (res.status === 'running') headline = `Searching: ${tested} of ${ranked.length} variations simulated so far.`;
  else if (ranked.length === 0) headline = 'No legal variation of this play could be generated with the chosen kinds of change.';
  else if (recommended) headline = `Best change that held up: ${recommended.label}. ${recommended.sentence}${recommended.warning ? ` ${recommended.warning}` : ''}`;
  else if (retested > 0) headline = `No variation clearly beat the current play on held-out seeds (${retested} re-tested). The training winners were within the noise - keep the play, or search deeper.`;
  else headline = `Stopped before the held-out re-test: the ranking below is from training seeds only and is not validated.`;
  if (res.cancelled) headline = `Cancelled after ${res.plays} simulations. ${headline}`;
  const p = searchProgress(job.search);
  return {
    kind: 'optimizer',
    status: res.status,
    complete: res.complete,
    cancelled: res.cancelled,
    plays: res.plays,
    progress: { done: p.done, total: p.total },
    phase: res.phase,
    objective: { id: obj.id, label: obj.label, short: obj.short, unit: obj.unit, deltaUnit: obj.deltaUnit, digits: obj.digits, doc: obj.doc },
    budget: job.budget,
    coverages: job.scenarios.map((s) => ({ id: s.id, label: s.label, weight: s.weight })),
    kinds: job.kinds.slice(),
    seedBase: job.seedBase,
    seeds: { train: res.seeds.train.length, heldOut: res.seeds.heldOut.length, trainSeeds: res.seeds.train, heldOutSeeds: res.seeds.heldOut },
    baseline: res.baseline,
    variations: job.singles,
    tested,
    ranked,
    recommended: recommended ? recommended.id : null,
    headline,
    caveat: ESTIMATE_CAVEAT,
  };
}

/** Run the whole optimizer now (blocking: tests and scripts). opts as createOptimizer + { shouldCancel, onProgress(done, total) }. */
export function runOptimizerSync(play, opts) {
  const o = opts || {};
  const job = createOptimizer(play, o);
  const chunk = Math.max(1, Math.floor(fin(o.chunk) ? o.chunk : 25));
  while (!searchFinished(job.search)) {
    advanceSearch(job.search, chunk, o.shouldCancel);
    if (typeof o.onProgress === 'function') {
      const p = searchProgress(job.search);
      o.onProgress(p.done, p.total);
    }
  }
  return optimizerResult(job);
}

/**
 * Drive any search job ({ search } from createOptimizer / createCounterplay) in small slices, handing control back
 * to the host between slices so the page can paint and deliver a cancel. Resolves with `finish(job)`.
 * opts = { chunk (plays per slice, default 1), onProgress(done, total, job), shouldCancel(), yieldFn() }
 */
export function runSearchJob(job, finish, opts) {
  const o = opts || {};
  const chunk = Math.max(1, Math.floor(fin(o.chunk) ? o.chunk : 1));
  const pause = typeof o.yieldFn === 'function' ? o.yieldFn : yieldToHost;
  return new Promise((resolve, reject) => {
    const slice = () => {
      try {
        advanceSearch(job.search, chunk, o.shouldCancel);
        if (typeof o.onProgress === 'function') {
          const p = searchProgress(job.search);
          o.onProgress(p.done, p.total, job);
        }
        if (searchFinished(job.search)) resolve(finish(job));
        else Promise.resolve(pause()).then(slice, reject);
      } catch (err) {
        reject(err);
      }
    };
    Promise.resolve(pause()).then(slice, reject);
  });
}

/** Chunked optimizer for a UI without workers: never runs a play inside the caller. Same result as runOptimizerSync. */
export function runOptimizer(play, opts) {
  let job;
  try {
    job = createOptimizer(play, opts);
  } catch (err) {
    return Promise.reject(err);
  }
  return runSearchJob(job, optimizerResult, opts);
}

/**
 * How big would this run be? Nothing is simulated. -> { variations, scenarios, plays (estimate; the combination rounds
 * are counted at their upper bound), trainSeeds, heldOutSeeds }
 */
export function estimateOptimizer(play, opts) {
  const o = opts || {};
  if (!isObj(play) || validatePlay(play).length > 0) return { variations: 0, scenarios: 0, plays: 0, trainSeeds: 0, heldOutSeeds: 0 };
  const budget = getBudget(o.budget);
  const base = applyDefense(clonePlay(play));
  const scenarios = normalizeCoverages(base, o.coverages).length;
  const variations = generateVariations(base, { kinds: o.kinds, depthDeltas: budget.depthDeltas, splitDeltas: budget.splitDeltas }).length;
  return { variations, scenarios, plays: estimateSearchPlays({ candidates: variations, scenarios, rungs: budget.rungs, keep: budget.keep, heldOut: budget.heldOut, topK: budget.topK, rounds: Math.max(0, budget.depth - 1), expandMax: budget.beam * budget.partners }), trainSeeds: budget.rungs[budget.rungs.length - 1], heldOutSeeds: budget.heldOut };
}

/** Plays of a search with these numbers (upper bound: every expansion round is assumed full). */
export function estimateSearchPlays(spec) {
  const rungs = cleanRungs(spec.rungs);
  const topK = Math.max(1, Math.floor(fin(spec.topK) ? spec.topK : 3));
  const fake = { rungs, keep: fin(spec.keep) ? spec.keep : 1 / 3, minKeep: Math.max(2, topK), scenarios: Math.max(1, spec.scenarios || 1) };
  const last = rungs[rungs.length - 1];
  let plays = last * fake.scenarios; // the baseline's training seeds
  let finalists = 0;
  const round = (count) => {
    if (!(count > 0)) return;
    plays += trainCost(fake, count, 0);
    let alive = count;
    for (let k = 1; k < rungs.length; k++) alive = survivorsOf(alive, fake.keep, fake.minKeep);
    finalists += alive;
  };
  round(Math.max(0, spec.candidates || 0));
  if ((spec.candidates || 0) > 0) for (let r = 0; r < (spec.rounds || 0); r++) round(spec.expandMax || 0);
  const held = Math.max(0, Math.floor(spec.heldOut || 0));
  plays += (1 + Math.min(topK, finalists)) * held * fake.scenarios;
  return plays;
}
