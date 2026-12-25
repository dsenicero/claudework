// Monte Carlo batch runner (SPEC section 13; Simulation Integrity rule 12).
//
// A batch is N complete simulations of one PlayConfig, each with its own seed derived from (seedBase, index).
// Integrity rule 12 - "batch statistics must be calculated from completed simulations" - is structural here:
//
//   1. every play is run to the whistle by the real engine (engine.runPlayLight, no recorder);
//   2. its Result is reduced to one compact ROW (resultRow);
//   3. every statistic is computed by aggregate(rows), a pure function of the rows and nothing else.
//
// There is no other path to a number: no closed-form estimate, no extrapolation from a partial batch, no cached
// totals. A cancelled batch reports the statistics of exactly the rows that finished.
//
//   runBatchSync(play, opts)   -> BatchResult                      (blocking; tests, workers, the optimizer)
//   runBatch(play, opts)       -> Promise<BatchResult>             (chunked; yields to the host between chunks so the
//                                                                   UI can paint a progress bar and deliver a cancel)
//   createBatch / advanceBatch / batchResult                       the incremental core both of them drive
//   aggregate(rows)            -> BatchStats                       (pure)
//   resultRow(result, i, seed, coverageId) -> row                  (pure)
//   playSeed(seedBase, i)      -> uint32 seed of play i
//
// opts = { n (default 100), seedBase (default play.seed), coverageIds?: [coverageId, ...],
//          chunk?: plays per slice (default 25), onProgress?(done, total), shouldCancel?() -> boolean,
//          yieldFn?() -> Promise | void   (runBatch only: how to give the host a turn; default: a 0 ms host timer) }
//
// BatchResult = { n, requested, cancelled, seedBase, plays: [row], stats: BatchStats,
//                 byCoverage?: { [coverageId]: { n, plays, stats } } }
//   n is the number of COMPLETED plays (rows.length), requested the number asked for.
//   With coverageIds the same n seeds are run against every listed coverage (identical seeds: a fair A/B), rows
//   carry their coverageId, `stats` aggregates all rows and byCoverage[id] holds each coverage's own rows + stats
//   (the Coverage Comparison Matrix).
//
// Determinism: the runner adds no randomness and no clock; a batch is a pure function of (play, n, seedBase,
// coverageIds). chunk / onProgress / yieldFn only change WHEN plays run, never which plays or their order.
// The host timer is used solely to hand control back to the event loop between chunks.

import { hashSeed } from '../core/rng.js';
import { clonePlay } from '../offense/playbuilder.js';
import { applyDefense } from '../defense/coverages.js';
import { runPlayLight } from '../sim/engine.js';

/** A completion or scramble of at least this many yards is "explosive" (the common 20+ yd pass-play convention). */
export const EXPLOSIVE_YARDS = 20;
/** Default number of plays per slice of the chunked runner. */
export const DEFAULT_CHUNK = 25;
/** Default batch size. */
export const DEFAULT_N = 100;
/** Result.outcome values, in the order `stats.outcomes` lists them. */
export const OUTCOME_KEYS = Object.freeze(['complete', 'incomplete', 'interception', 'sack', 'scramble', 'throwaway', 'timeout']);

/** Seed of play `i` of a batch: a hash of (seedBase, i), so neighbouring plays are uncorrelated. */
export function playSeed(seedBase, i) {
  return hashSeed(seedBase, i);
}

function numOrNull(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function strOrNull(v) {
  return typeof v === 'string' ? v : null;
}

/**
 * Reduce one completed play's Result to a compact, flat, JSON-safe row. Pure.
 * Row = { i, seed, coverageId, outcome, yards, airYards, yac, targetId, receiverId, interceptedById,
 *         timeToThrow, timeToPressure, pressured, sacked, qbHit, scrambled, touchdown, firstDown, turnover,
 *         endX, endY, catchX, catchY, ticks, duration }
 */
export function resultRow(result, i, seed, coverageId) {
  if (!result || typeof result.outcome !== 'string') throw new Error('resultRow: the play did not finish (no result)');
  return {
    i,
    seed,
    coverageId: coverageId === undefined ? null : coverageId,
    outcome: result.outcome,
    yards: numOrNull(result.yards) === null ? 0 : result.yards,
    airYards: numOrNull(result.airYards) === null ? 0 : result.airYards,
    yac: numOrNull(result.yac) === null ? 0 : result.yac,
    targetId: strOrNull(result.targetId),
    receiverId: strOrNull(result.receiverId),
    interceptedById: strOrNull(result.interceptedById),
    timeToThrow: numOrNull(result.timeToThrow),
    timeToPressure: numOrNull(result.timeToPressure),
    pressured: !!result.pressured,
    sacked: !!result.sacked,
    qbHit: !!result.qbHit,
    scrambled: !!result.scrambled,
    touchdown: !!result.touchdown,
    firstDown: !!result.firstDown,
    turnover: !!result.turnover,
    endX: numOrNull(result.endX),
    endY: numOrNull(result.endY),
    catchX: numOrNull(result.catchX),
    catchY: numOrNull(result.catchY),
    ticks: numOrNull(result.ticks) === null ? 0 : result.ticks,
    duration: numOrNull(result.duration) === null ? 0 : result.duration,
  };
}

function pct(count, denom) {
  return denom > 0 ? (100 * count) / denom : 0;
}

function avg(total, denom) {
  return denom > 0 ? total / denom : 0;
}

function medianOf(values) {
  const n = values.length;
  if (n === 0) return 0;
  const s = values.slice().sort((a, b) => a - b);
  const m = n >> 1;
  return n % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Every batch statistic, computed from the completed play rows and nothing else. Pure; never mutates `rows`.
 * Sums are accumulated in row order. Percentages are 0..100. An empty list gives all-zero statistics.
 *
 * Definitions (denominators matter):
 *   n                 plays (dropbacks) in the list
 *   outcomes          count per Result.outcome
 *   attempts          pass attempts = complete + incomplete + interception + throwaway
 *   completions       outcome 'complete'
 *   completionPct     100 * completions / attempts
 *   yardsPerPlay      sum(yards) / n                 (sacks count with their loss, incompletions as 0)
 *   medianYards       median of yards over all plays
 *   yardsPerAttempt   sum(yards of completions) / attempts
 *   yardsPerCompletion sum(yards of completions) / completions
 *   intPct            100 * interceptions / n        (per dropback, like sackPct, so the matrix columns add up)
 *   sackPct           100 * sacks / n
 *   scramblePct, throwawayPct, timeoutPct            100 * count / n
 *   explosivePct      100 * (completions or scrambles gaining >= EXPLOSIVE_YARDS) / n
 *   firstDownPct, touchdownPct, turnoverPct, pressurePct, qbHitPct     100 * flagged plays / n
 *   avgTimeToThrow    mean timeToThrow over the plays on which the ball was thrown (timeToThrow !== null)
 *   avgTimeToPressure mean timeToPressure over the plays with pressure logged
 *   avgAirYards, avgYac   means over completions
 *   targets           per receiver id: { targets, completions, interceptions, yards }  (plays with a targetId)
 *   targetShare       per receiver id: 100 * targets / (all plays with a targetId); ids in sorted order
 */
export function aggregate(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const n = list.length;
  const outcomes = {};
  for (let k = 0; k < OUTCOME_KEYS.length; k++) outcomes[OUTCOME_KEYS[k]] = 0;
  let totalYards = 0;
  let completionYards = 0;
  let airYards = 0;
  let yac = 0;
  let explosive = 0;
  let firstDowns = 0;
  let touchdowns = 0;
  let turnovers = 0;
  let pressured = 0;
  let qbHits = 0;
  let throws = 0;
  let throwTime = 0;
  let pressures = 0;
  let pressureTime = 0;
  let targeted = 0;
  const yardsList = new Array(n);
  const targets = {};

  for (let k = 0; k < n; k++) {
    const r = list[k];
    outcomes[r.outcome] = (outcomes[r.outcome] || 0) + 1;
    totalYards += r.yards;
    yardsList[k] = r.yards;
    if (r.outcome === 'complete') {
      completionYards += r.yards;
      airYards += r.airYards;
      yac += r.yac;
    }
    if ((r.outcome === 'complete' || r.outcome === 'scramble') && r.yards >= EXPLOSIVE_YARDS) explosive++;
    if (r.firstDown) firstDowns++;
    if (r.touchdown) touchdowns++;
    if (r.turnover) turnovers++;
    if (r.pressured) pressured++;
    if (r.qbHit) qbHits++;
    if (r.timeToThrow !== null && r.timeToThrow !== undefined) {
      throws++;
      throwTime += r.timeToThrow;
    }
    if (r.timeToPressure !== null && r.timeToPressure !== undefined) {
      pressures++;
      pressureTime += r.timeToPressure;
    }
    if (typeof r.targetId === 'string') {
      targeted++;
      let t = targets[r.targetId];
      if (!t) t = targets[r.targetId] = { targets: 0, completions: 0, interceptions: 0, yards: 0 };
      t.targets++;
      if (r.outcome === 'complete') {
        t.completions++;
        t.yards += r.yards;
      } else if (r.outcome === 'interception') t.interceptions++;
    }
  }

  const completions = outcomes.complete;
  const attempts = outcomes.complete + outcomes.incomplete + outcomes.interception + outcomes.throwaway;
  const ids = Object.keys(targets).sort();
  const targetsSorted = {};
  const targetShare = {};
  for (let k = 0; k < ids.length; k++) {
    targetsSorted[ids[k]] = targets[ids[k]];
    targetShare[ids[k]] = pct(targets[ids[k]].targets, targeted);
  }

  return {
    n,
    outcomes,
    attempts,
    completions,
    completionPct: pct(completions, attempts),
    yardsPerPlay: avg(totalYards, n),
    medianYards: medianOf(yardsList),
    yardsPerAttempt: avg(completionYards, attempts),
    yardsPerCompletion: avg(completionYards, completions),
    intPct: pct(outcomes.interception, n),
    sackPct: pct(outcomes.sack, n),
    scramblePct: pct(outcomes.scramble, n),
    throwawayPct: pct(outcomes.throwaway, n),
    timeoutPct: pct(outcomes.timeout, n),
    explosivePct: pct(explosive, n),
    firstDownPct: pct(firstDowns, n),
    touchdownPct: pct(touchdowns, n),
    turnoverPct: pct(turnovers, n),
    pressurePct: pct(pressured, n),
    qbHitPct: pct(qbHits, n),
    avgTimeToThrow: avg(throwTime, throws),
    avgTimeToPressure: avg(pressureTime, pressures),
    avgAirYards: avg(airYards, completions),
    avgYac: avg(yac, completions),
    targets: targetsSorted,
    targetShare,
  };
}

function countOf(v, fallback) {
  const n = Math.floor(typeof v === 'number' && Number.isFinite(v) ? v : fallback);
  return n < 0 ? 0 : n;
}

/**
 * Prepare a batch without running anything. Returns the job state driven by advanceBatch():
 * { variants: [{ coverageId, play }], perVariant, total, done, rows, seedBase, cancelled }.
 * With coverageIds the play is cloned once per coverage and its defense re-derived (applyDefense); the caller's
 * play is never mutated.
 */
export function createBatch(play, opts) {
  const o = opts || {};
  if (!play || typeof play !== 'object') throw new Error('createBatch: a PlayConfig is required');
  const perVariant = countOf(o.n, DEFAULT_N);
  const seedBase = typeof o.seedBase === 'number' && Number.isFinite(o.seedBase) ? o.seedBase
    : typeof play.seed === 'number' && Number.isFinite(play.seed) ? play.seed : 1;
  const variants = [];
  if (Array.isArray(o.coverageIds) && o.coverageIds.length > 0) {
    const seenIds = [];
    for (let k = 0; k < o.coverageIds.length; k++) {
      if (seenIds.indexOf(o.coverageIds[k]) >= 0) continue; // a repeated id would double-count in byCoverage
      seenIds.push(o.coverageIds[k]);
      const copy = clonePlay(play);
      copy.defense.coverageId = o.coverageIds[k];
      applyDefense(copy);
      variants.push({ coverageId: copy.defense.coverageId, play: copy });
    }
  } else {
    variants.push({ coverageId: null, play: clonePlay(play) }); // a private copy: later edits by the caller cannot change the batch
  }
  return {
    variants,
    perVariant,
    total: perVariant * variants.length,
    done: 0,
    rows: [],
    seedBase,
    cancelled: false,
  };
}

/**
 * Run up to `maxPlays` more plays of the job (all remaining plays when omitted). `shouldCancel` is asked before
 * every play; when it answers true the job is marked cancelled and nothing more is run. Returns the number of plays
 * completed by this call. Play k of the job is play (k mod perVariant) of variant floor(k / perVariant).
 */
export function advanceBatch(job, maxPlays, shouldCancel) {
  const limit = maxPlays === undefined || maxPlays === null ? job.total : countOf(maxPlays, 0);
  let ran = 0;
  while (ran < limit && job.done < job.total && !job.cancelled) {
    if (shouldCancel && shouldCancel()) {
      job.cancelled = true;
      break;
    }
    const k = job.done;
    const variant = job.variants[Math.floor(k / job.perVariant)];
    const i = k % job.perVariant;
    const seed = playSeed(job.seedBase, i);
    const run = runPlayLight(variant.play, seed);
    job.rows.push(resultRow(run.result, i, seed, variant.coverageId));
    job.done = k + 1; // counted only once the play has finished and its row exists
    ran++;
  }
  return ran;
}

/** The BatchResult of a job in its current state: statistics of exactly the rows completed so far. */
export function batchResult(job) {
  const out = {
    n: job.rows.length,
    requested: job.total,
    cancelled: job.cancelled,
    seedBase: job.seedBase,
    plays: job.rows,
    stats: aggregate(job.rows),
  };
  if (job.variants.length > 1 || job.variants[0].coverageId !== null) {
    const by = {};
    for (let v = 0; v < job.variants.length; v++) {
      const id = job.variants[v].coverageId;
      const rows = [];
      for (let k = 0; k < job.rows.length; k++) if (job.rows[k].coverageId === id) rows.push(job.rows[k]);
      by[id] = { n: rows.length, plays: rows, stats: aggregate(rows) };
    }
    out.byCoverage = by;
  }
  return out;
}

/** Run the whole batch now. opts = { n, seedBase, coverageIds?, onProgress?, shouldCancel?, chunk? }. */
export function runBatchSync(play, opts) {
  const o = opts || {};
  const job = createBatch(play, o);
  const cancel = typeof o.shouldCancel === 'function' ? o.shouldCancel : null;
  const progress = typeof o.onProgress === 'function' ? o.onProgress : null;
  const chunk = Math.max(1, countOf(o.chunk, DEFAULT_CHUNK));
  while (job.done < job.total && !job.cancelled) {
    advanceBatch(job, chunk, cancel);
    if (progress) progress(job.done, job.total);
  }
  return batchResult(job);
}

// The host's timer, used only to give the event loop a turn between chunks (never for simulation timing).
const hostTimer = typeof setTimeout === 'function' ? setTimeout : null;

/** Resolve after the host has had a turn (pending input, paint and timers run). */
export function yieldToHost() {
  return new Promise((resolve) => {
    if (hostTimer) hostTimer(resolve, 0);
    else resolve();
  });
}

/**
 * Chunked runner for the UI: runs `chunk` plays, reports progress, hands control back to the host, repeats.
 * Never runs a play synchronously inside the caller. Resolves with the BatchResult - after a cancel with the rows
 * (and statistics) of exactly the plays that completed. Same rows, in the same order, as runBatchSync.
 * opts = { n, seedBase, coverageIds?, chunk?, onProgress?(done, total), shouldCancel?(), yieldFn?() }
 */
export function runBatch(play, opts) {
  const o = opts || {};
  let job;
  try {
    job = createBatch(play, o);
  } catch (err) {
    return Promise.reject(err);
  }
  const cancel = typeof o.shouldCancel === 'function' ? o.shouldCancel : null;
  const progress = typeof o.onProgress === 'function' ? o.onProgress : null;
  const pause = typeof o.yieldFn === 'function' ? o.yieldFn : yieldToHost;
  const chunk = Math.max(1, countOf(o.chunk, DEFAULT_CHUNK));
  return new Promise((resolve, reject) => {
    const slice = () => {
      try {
        advanceBatch(job, chunk, cancel);
        if (progress) progress(job.done, job.total);
        if (job.done >= job.total || job.cancelled) resolve(batchResult(job));
        else Promise.resolve(pause()).then(slice, reject);
      } catch (err) {
        reject(err);
      }
    };
    Promise.resolve(pause()).then(slice, reject);
  });
}
