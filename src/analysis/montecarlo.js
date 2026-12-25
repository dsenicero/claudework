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
// Phase 3 additions (Monte Carlo lab; all additive, the default rows are unchanged):
//   opts.start     index of the first play (default 0): plays start .. start + n - 1, so several workers can each run
//                  a slice of one batch; batchFromRows() puts the slices back together in the canonical order
//   opts.spatial   true -> every row also carries row.sp, WHERE things happened (runPlaySpatial), for the heatmaps
//   batchFromRows(rows, meta) -> BatchResult     wilsonInterval / meanInterval / batchIntervals     yardsHistogram
//   pickRow(rows, kind) -> the row to replay ("median outcome", "an interception", ...)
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
import { runPlayLight, createWorld, step } from '../sim/engine.js';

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
    start: countOf(o.start, 0), // index of the first play of this job (a slice of a larger batch)
    spatial: o.spatial === true, // rows also carry row.sp (runPlaySpatial)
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
    const i = (job.start || 0) + (k % job.perVariant); // (start: Phase 3, a slice of a larger batch)
    const seed = playSeed(job.seedBase, i);
    const run = job.spatial ? runPlaySpatial(variant.play, seed) : runPlayLight(variant.play, seed);
    const row = resultRow(run.result, i, seed, variant.coverageId);
    if (job.spatial) row.sp = run.spatial;
    job.rows.push(row);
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

// ---------------------------------------------------------------------------------------------------------------
// Phase 3: where things happened, slices of a batch, confidence intervals, histogram, "show me one of those"
// ---------------------------------------------------------------------------------------------------------------

function r1(v) {
  const r = Math.round(v * 10) / 10;
  return r === 0 || !Number.isFinite(r) ? 0 : r;
}

/**
 * runPlayLight plus a read-only record of WHERE the key moments happened (field frame, yards, rounded to 0.1).
 * The loop is the engine's own (createWorld + step to the whistle); nothing is written to the world, so the Result
 * is identical to runPlayLight(play, seed) - tests/analysis-mc proves it row by row.
 * Returns { world, result, events, recording: null, spatial } with
 *   spatial = { throwX, throwY     where the passer stood when the ball left his hand (null: no throw)
 *               aimX, aimY         where that ball was going to come down to catch height (null: no throw / throwaway)
 *               tgtX, tgtY         where the intended receiver was at the release (null: no throw / throwaway)
 *               pressX, pressY     where the quarterback was when pressure was first logged (null: no pressure)
 *               defs               [x0, y0, x1, y1, ...] every defender at the release, in roster order (null: no throw) }
 */
export function runPlaySpatial(play, seed) {
  const world = createWorld(play, { seed, record: false });
  const spatial = { throwX: null, throwY: null, aimX: null, aimY: null, tgtX: null, tgtY: null, pressX: null, pressY: null, defs: null };
  let sawThrow = false;
  let sawPressure = false;
  while (world.phase !== 'dead' && world.tick < world.maxTick + 2) {
    step(world);
    const st = world.stats;
    if (!sawPressure && st.pressureTick >= 0) {
      sawPressure = true;
      const q = world.players[world.qb.idx];
      if (q) {
        spatial.pressX = r1(q.x);
        spatial.pressY = r1(q.y);
      }
    }
    if (!sawThrow && st.throwTick >= 0) {
      sawThrow = true;
      spatial.throwX = r1(st.throwX);
      spatial.throwY = r1(st.throwY);
      const th = world.ball.throw;
      if (th && !st.throwaway) {
        spatial.aimX = r1(th.aimX);
        spatial.aimY = r1(th.aimY);
        const tg = st.targetIdx >= 0 ? world.players[st.targetIdx] : null;
        if (tg) {
          spatial.tgtX = r1(tg.x);
          spatial.tgtY = r1(tg.y);
        }
      }
      const defs = [];
      for (let k = 0; k < world.players.length; k++) {
        const p = world.players[k];
        if (p.team === 'D') defs.push(r1(p.x), r1(p.y));
      }
      spatial.defs = defs;
    }
  }
  return { world, result: world.result, events: world.events, recording: null, spatial };
}

/**
 * Put rows back into a BatchResult, whatever order they arrived in (several workers each run a slice).
 * meta = { requested, seedBase, coverageIds?: [id, ...], cancelled? }
 * Rows are sorted into the canonical order of a batch - coverage by coverage in the order of coverageIds, play index
 * ascending - BEFORE anything is summed, so the statistics are bit-identical to runBatchSync with the same options.
 * Pure: `rows` is not modified.
 */
export function batchFromRows(rows, meta) {
  const m = meta || {};
  const ids = Array.isArray(m.coverageIds) && m.coverageIds.length > 0 ? m.coverageIds.filter((id, k, a) => a.indexOf(id) === k) : null;
  const rank = {};
  if (ids) for (let k = 0; k < ids.length; k++) rank[ids[k]] = k;
  const sorted = (Array.isArray(rows) ? rows : []).slice().sort((a, b) => {
    const ra = ids && a.coverageId !== null && rank[a.coverageId] !== undefined ? rank[a.coverageId] : 0;
    const rb = ids && b.coverageId !== null && rank[b.coverageId] !== undefined ? rank[b.coverageId] : 0;
    return ra !== rb ? ra - rb : a.i - b.i;
  });
  const out = {
    n: sorted.length,
    requested: countOf(m.requested, sorted.length),
    cancelled: !!m.cancelled,
    seedBase: m.seedBase,
    plays: sorted,
    stats: aggregate(sorted),
  };
  if (ids) {
    const by = {};
    for (let v = 0; v < ids.length; v++) {
      const part = [];
      for (let k = 0; k < sorted.length; k++) if (sorted[k].coverageId === ids[v]) part.push(sorted[k]);
      by[ids[v]] = { n: part.length, plays: part, stats: aggregate(part) };
    }
    out.byCoverage = by;
  }
  return out;
}

/**
 * Separation at the throw: yards from the intended receiver to the nearest defender at the moment of release.
 * Needs the spatial samples (row.sp); null for a play without a throw at a receiver.
 */
export function rowSeparation(row) {
  const sp = row && row.sp;
  if (!sp || typeof sp.tgtX !== 'number' || typeof sp.tgtY !== 'number' || !Array.isArray(sp.defs) || sp.defs.length < 2) return null;
  let best = Infinity;
  for (let k = 0; k + 1 < sp.defs.length; k += 2) {
    const dx = sp.defs[k] - sp.tgtX;
    const dy = sp.defs[k + 1] - sp.tgtY;
    const d2 = dx * dx + dy * dy;
    if (d2 < best) best = d2;
  }
  return Math.sqrt(best);
}

/** z for a two-sided 95 % interval. */
export const Z95 = 1.959964;
/** Below this many plays the panel warns that the estimate is rough. */
export const SMALL_SAMPLE_N = 100;

/**
 * Wilson score interval for a proportion: `count` successes out of `n` trials.
 * -> { pct, lo, hi, n } in percent (0..100). n = 0 gives { pct: 0, lo: 0, hi: 100 }: nothing is known.
 * Unlike the plain +-1.96 * sqrt(p(1-p)/n) it stays inside 0..100 and is honest at 0 % and 100 %.
 */
export function wilsonInterval(count, n, z) {
  const zz = typeof z === 'number' ? z : Z95;
  if (!(n > 0)) return { pct: 0, lo: 0, hi: 100, n: 0 };
  const p = count / n;
  const z2 = zz * zz;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (zz * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  // the exact ends: 0 successes cannot be below 0 %, all successes cannot be above 100 % (no rounding residue)
  return { pct: 100 * p, lo: count <= 0 ? 0 : Math.max(0, 100 * (centre - half)), hi: count >= n ? 100 : Math.min(100, 100 * (centre + half)), n };
}

/**
 * Mean with its standard error: -> { mean, sd, se, lo, hi, n } (lo / hi = mean -+ z * se; sd is the sample standard
 * deviation, n - 1). With fewer than two values there is no spread to estimate: se = 0, lo = hi = mean.
 */
export function meanInterval(values, z) {
  const zz = typeof z === 'number' ? z : Z95;
  const n = values.length;
  if (n === 0) return { mean: 0, sd: 0, se: 0, lo: 0, hi: 0, n: 0 };
  let sum = 0;
  for (let k = 0; k < n; k++) sum += values[k];
  const mean = sum / n;
  if (n < 2) return { mean, sd: 0, se: 0, lo: mean, hi: mean, n };
  let ss = 0;
  for (let k = 0; k < n; k++) ss += (values[k] - mean) * (values[k] - mean);
  const sd = Math.sqrt(ss / (n - 1));
  const se = sd / Math.sqrt(n);
  return { mean, sd, se, lo: mean - zz * se, hi: mean + zz * se, n };
}

/**
 * 95 % intervals for the headline numbers of aggregate(rows), with the same denominators:
 * proportions (Wilson)  completionPct (of attempts), intPct, sackPct, pressurePct, explosivePct, firstDownPct,
 *                       scramblePct, throwawayPct (of plays)
 * means (standard error) yardsPerPlay (all plays), yardsPerAttempt (attempts; a non-completion counts 0),
 *                       timeToThrow (plays with a throw), airYards and yac (completions),
 *                       separation (rowSeparation over throws at a receiver; n = 0 for a batch without row.sp)
 * targets[id] = { targets, share: Wilson of targets / all targeted plays, completion: Wilson of completions / targets,
 *                 completions, interceptions, yards, yardsPerTarget }
 */
export function batchIntervals(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const n = list.length;
  let comp = 0;
  let att = 0;
  let ints = 0;
  let sacks = 0;
  let press = 0;
  let expl = 0;
  let fd = 0;
  let scr = 0;
  let away = 0;
  let targeted = 0;
  const yards = [];
  const attYards = [];
  const ttt = [];
  const air = [];
  const yac = [];
  const sep = [];
  const tg = {};
  for (let k = 0; k < n; k++) {
    const r = list[k];
    const o = r.outcome;
    yards.push(r.yards);
    if (o === 'complete' || o === 'incomplete' || o === 'interception' || o === 'throwaway') {
      att++;
      attYards.push(o === 'complete' ? r.yards : 0);
    }
    if (o === 'complete') {
      comp++;
      air.push(r.airYards);
      yac.push(r.yac);
    } else if (o === 'interception') ints++;
    else if (o === 'sack') sacks++;
    else if (o === 'scramble') scr++;
    else if (o === 'throwaway') away++;
    if ((o === 'complete' || o === 'scramble') && r.yards >= EXPLOSIVE_YARDS) expl++;
    if (r.pressured) press++;
    if (r.firstDown) fd++;
    if (r.timeToThrow !== null && r.timeToThrow !== undefined) ttt.push(r.timeToThrow);
    const s = rowSeparation(r);
    if (s !== null) sep.push(s);
    if (typeof r.targetId === 'string') {
      targeted++;
      let t = tg[r.targetId];
      if (!t) t = tg[r.targetId] = { targets: 0, completions: 0, interceptions: 0, yards: 0 };
      t.targets++;
      if (o === 'complete') {
        t.completions++;
        t.yards += r.yards;
      } else if (o === 'interception') t.interceptions++;
    }
  }
  const targets = {};
  const ids = Object.keys(tg).sort();
  for (let k = 0; k < ids.length; k++) {
    const t = tg[ids[k]];
    targets[ids[k]] = {
      targets: t.targets,
      completions: t.completions,
      interceptions: t.interceptions,
      yards: t.yards,
      yardsPerTarget: t.targets > 0 ? t.yards / t.targets : 0,
      share: wilsonInterval(t.targets, targeted),
      completion: wilsonInterval(t.completions, t.targets),
    };
  }
  return {
    n,
    attempts: att,
    completionPct: wilsonInterval(comp, att),
    intPct: wilsonInterval(ints, n),
    sackPct: wilsonInterval(sacks, n),
    pressurePct: wilsonInterval(press, n),
    explosivePct: wilsonInterval(expl, n),
    firstDownPct: wilsonInterval(fd, n),
    scramblePct: wilsonInterval(scr, n),
    throwawayPct: wilsonInterval(away, n),
    yardsPerPlay: meanInterval(yards),
    yardsPerAttempt: meanInterval(attYards),
    timeToThrow: meanInterval(ttt),
    airYards: meanInterval(air),
    yac: meanInterval(yac),
    separation: meanInterval(sep),
    targets,
  };
}

/**
 * Yards gained per play as a histogram: -> { binWidth, bins: [{ lo, hi, count }], n }.
 * Bin k covers lo <= yards < hi (losses are negative bins); bins run without gaps from the lowest to the highest
 * value. `binWidth` defaults to 5 yd. An empty list gives no bins.
 */
export function yardsHistogram(rows, binWidth) {
  const w = typeof binWidth === 'number' && binWidth > 0 ? binWidth : 5;
  const list = Array.isArray(rows) ? rows : [];
  if (list.length === 0) return { binWidth: w, bins: [], n: 0 };
  let lo = Infinity;
  let hi = -Infinity;
  for (let k = 0; k < list.length; k++) {
    const b = Math.floor(list[k].yards / w);
    if (b < lo) lo = b;
    if (b > hi) hi = b;
  }
  const bins = [];
  for (let b = lo; b <= hi; b++) bins.push({ lo: b * w, hi: (b + 1) * w, count: 0 });
  for (let k = 0; k < list.length; k++) bins[Math.floor(list[k].yards / w) - lo].count++;
  return { binWidth: w, bins, n: list.length };
}

/** What pickRow can be asked for, in menu order. */
export const PICK_KINDS = Object.freeze(['median', 'best', 'worst', 'complete', 'explosive', 'incomplete', 'interception', 'sack', 'scramble', 'pressure']);

function matchesKind(r, kind) {
  if (kind === 'explosive') return (r.outcome === 'complete' || r.outcome === 'scramble') && r.yards >= EXPLOSIVE_YARDS;
  if (kind === 'pressure') return !!r.pressured;
  return r.outcome === kind;
}

/**
 * The play of a batch to put on the field. Pure and deterministic (ties go to the lowest play index).
 *   'median'  "a typical snap": a play whose yards are the median of the batch (the lower middle value); when several
 *             plays gained exactly that, one with the batch's most common outcome among them (so the typical play of
 *             a batch that is mostly incompletions is an incompletion, not the one interception that also gained 0)
 *   'best' / 'worst'   most / fewest yards (an interception counts as worse than any other play)
 *   an outcome ('complete', 'incomplete', 'interception', 'sack', 'scramble'), 'explosive' or 'pressure':
 *             among the plays of that kind, the one with median yards
 * Returns the row, or null when the batch has no such play.
 */
export function pickRow(rows, kind) {
  const list = Array.isArray(rows) ? rows : [];
  const k = kind || 'median';
  const pool = k === 'median' || k === 'best' || k === 'worst' ? list.slice() : list.filter((r) => matchesKind(r, k));
  if (pool.length === 0) return null;
  const value = (r) => r.yards - (r.outcome === 'interception' ? 1000 : 0);
  if (k === 'best') return pool.reduce((a, b) => (value(b) > value(a) ? b : a));
  if (k === 'worst') return pool.reduce((a, b) => (value(b) < value(a) ? b : a));
  pool.sort((a, b) => (a.yards - b.yards) || (a.i - b.i));
  const mid = pool[(pool.length - 1) >> 1];
  if (k !== 'median') return mid;
  const counts = {};
  for (let j = 0; j < pool.length; j++) counts[pool[j].outcome] = (counts[pool[j].outcome] || 0) + 1;
  let pick = null;
  for (let j = 0; j < pool.length; j++) {
    if (pool[j].yards !== mid.yards) continue;
    if (!pick || counts[pool[j].outcome] > counts[pick.outcome]) pick = pool[j]; // pool is in index order within equal yards
  }
  return pick;
}
