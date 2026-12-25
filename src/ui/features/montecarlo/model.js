// GRIDIRON LAB - Monte Carlo lab: the feature's state and everything derived from batch rows (no DOM).
//
// The lab keeps two independent results, each tied to the play it was simulated from:
//   batch    N plays of the current play against its current coverage (with spatial samples for the heatmaps)
//   matrix   N plays against each chosen coverage, with the SAME seeds for every coverage (a fair comparison)
//
// Both live in memory for as long as the page does (the panel can be closed, moved between the desktop bottom panel
// and the phone sheet, or re-mounted without losing them) and are never written to storage: a stored number would
// look like a fresh simulation after the engine or the play has changed. When the play changes they are kept on
// screen but flagged STALE (isStale): the numbers still describe the play as it was when the batch ran.
//
//   createLabModel({ startBatch?, now? }) -> model
//     model.state                       { settings, batch, matrix }  (read only; replaced piecewise, see below)
//     model.subscribe(fn) -> off        fn() after every change
//     model.set(patch)                  merge into state.settings
//     model.runBatch(play) / model.runMatrix(play, coverageIds) / model.cancel(slot)
//     model.isStale(slot, play)         has the play changed since that result was simulated?
//     model.heatLayer(play)             the binned layer the field overlay draws (cached), or null
//
// Pure helpers (unit-tested): playSignature, describeProgress, matrixRows, sortMatrixRows, bestWorst, cellTone,
// hottestCells, MATRIX_COLUMNS, BATCH_SIZES, MATRIX_SIZES, OUTCOME_LABELS, PICK_LABELS.

import { batchFromRows, batchIntervals, yardsHistogram, SMALL_SAMPLE_N } from '../../../analysis/montecarlo.js';
import { buildHeatLayer, getHeatLayer } from '../../../analysis/heatmap.js';
import { startLabBatch } from './runner.js';
import { validatePlay } from '../../../offense/playbuilder.js';

export const BATCH_SIZES = Object.freeze([10, 100, 1000, 10000]);
/** Per coverage. 10,000 x 15 coverages is left out on purpose: about 150,000 plays is more than a phone can hold. */
export const MATRIX_SIZES = Object.freeze([10, 100, 1000]);
/** Live statistics are recounted from the rows at most this often while a batch runs (less often for big batches). */
export const LIVE_STATS_MS = 300;

export const OUTCOME_LABELS = Object.freeze({
  complete: 'Complete', incomplete: 'Incomplete', interception: 'Intercepted', sack: 'Sack', scramble: 'Scramble',
  throwaway: 'Thrown away', timeout: 'No decision (time limit)',
});

export const PICK_LABELS = Object.freeze({
  median: 'A typical play (median yards)', best: 'The best play for the offense', worst: 'The worst play for the offense',
  complete: 'A completion', explosive: 'An explosive play (20+ yards)', incomplete: 'An incompletion',
  interception: 'An interception', sack: 'A sack', scramble: 'A scramble', pressure: 'A play under pressure',
});

/**
 * Coverage-matrix columns. `better`: which direction helps the OFFENSE ('high' | 'low'); `pick`: what tapping a cell
 * of that column replays (pickRow kind); `ci`: 'wilson' (a percentage) or 'mean'.
 */
export const MATRIX_COLUMNS = Object.freeze([
  Object.freeze({ key: 'completionPct', label: 'Comp %', long: 'Completion percentage (completions / pass attempts)', unit: 'pct', better: 'high', pick: 'complete', ci: 'wilson' }),
  Object.freeze({ key: 'yardsPerPlay', label: 'Yds/play', long: 'Average yards per play (sacks count as losses, incompletions as 0)', unit: 'yards', better: 'high', pick: 'median', ci: 'mean' }),
  Object.freeze({ key: 'intPct', label: 'INT %', long: 'Interceptions per dropback', unit: 'pct', better: 'low', pick: 'interception', ci: 'wilson' }),
  Object.freeze({ key: 'sackPct', label: 'Sack %', long: 'Sacks per dropback', unit: 'pct', better: 'low', pick: 'sack', ci: 'wilson' }),
  Object.freeze({ key: 'explosivePct', label: 'Expl %', long: 'Explosive plays (gains of 20+ yards) per dropback', unit: 'pct', better: 'high', pick: 'explosive', ci: 'wilson' }),
  Object.freeze({ key: 'firstDownPct', label: '1st dn %', long: 'Plays that reached the first-down marker for this down and distance', unit: 'pct', better: 'high', pick: 'median', ci: 'wilson' }),
]);

/**
 * A string that is equal for two plays exactly when a batch of one is a batch of the other.
 * Left out: the play's own seed (a batch has its own seed base), and name / id / tags (labels the engine never reads).
 * mode 'matrix' also leaves out what the matrix replaces for every coverage it runs: defense.coverageId and each
 * defender's derived align / assignment (applyDefense recomputes both from the coverage; hand-made overrides live in
 * defense.overrides / alignOverrides and DO count).
 */
export function playSignature(play, mode) {
  if (!play || typeof play !== 'object') return '';
  const matrix = mode === 'matrix';
  const top = {};
  const keys = Object.keys(play);
  for (let k = 0; k < keys.length; k++) {
    const key = keys[k];
    if (key === 'seed' || key === 'name' || key === 'id' || key === 'tags') continue;
    if (key === 'defense' && matrix && play.defense && typeof play.defense === 'object') {
      const def = { ...play.defense };
      delete def.coverageId;
      if (Array.isArray(def.players)) {
        def.players = def.players.map((p) => {
          const c = { ...p };
          delete c.align;
          delete c.assignment;
          return c;
        });
      }
      top.defense = def;
    } else top[key] = play[key];
  }
  return JSON.stringify(top);
}

function plural(n, one, many) {
  return n === 1 ? one : many;
}

function whole(n) {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** "about 12 s" / "about 3 min" for a number of seconds. */
export function describeDuration(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '';
  if (sec < 1.5) return 'about 1 s';
  if (sec < 90) return `about ${Math.round(sec)} s`;
  return `about ${Math.round(sec / 60)} min`;
}

/**
 * Progress numbers and one plain-English line for a run.
 * run = { status, done, total, elapsedMs, mode, workers } -> { fraction, rate (plays / s), etaSec, text }
 */
export function describeProgress(run) {
  const done = run.done || 0;
  const total = run.total || 0;
  const sec = (run.elapsedMs || 0) / 1000;
  const rate = sec > 0.05 && done > 0 ? done / sec : 0;
  const etaSec = rate > 0 && total > done ? (total - done) / rate : 0;
  const where = run.mode === 'main' ? 'on the main thread (no background worker here, so it is slower)'
    : run.mode === 'mixed' ? 'partly in the background, partly on the main thread'
      : run.workers > 0 ? `on ${run.workers} background ${plural(run.workers, 'worker', 'workers')}` : '';
  let text;
  if (run.status === 'running') {
    text = `${whole(done)} of ${whole(total)} plays simulated`;
    if (rate > 0) text += ` · ${rate >= 10 ? Math.round(rate) : rate.toFixed(1)} plays/s`;
    if (etaSec > 0) text += ` · ${describeDuration(etaSec)} left`;
    if (where) text += ` · ${where}`;
  } else if (run.status === 'cancelled') {
    text = `Cancelled after ${whole(done)} of ${whole(total)} plays. The numbers below count only the ${whole(done)} that finished.`;
  } else if (run.status === 'done') {
    text = `${whole(done)} plays simulated in ${sec < 10 ? sec.toFixed(1) : Math.round(sec)} s`;
    if (rate > 0) text += ` (${rate >= 10 ? Math.round(rate) : rate.toFixed(1)} plays/s${where ? `, ${where}` : ''})`;
    text += '.';
  } else if (run.status === 'error') {
    text = run.error || 'The batch could not be run.';
  } else text = '';
  return { fraction: total > 0 ? done / total : 0, rate, etaSec, text };
}

/**
 * One row per coverage for the comparison matrix.
 * byCoverage = BatchResult.byCoverage; labels = { [coverageId]: 'Cover 3' }.
 * -> [{ id, label, n, stats, ci (batchIntervals of that coverage's rows), plays }] in the order of `ids`.
 * Coverages without a completed play are left out (nothing to report).
 */
export function matrixRows(byCoverage, ids, labels) {
  const out = [];
  const by = byCoverage || {};
  for (let k = 0; k < ids.length; k++) {
    const part = by[ids[k]];
    if (!part || part.n === 0) continue;
    out.push({ id: ids[k], label: (labels && labels[ids[k]]) || ids[k], n: part.n, stats: part.stats, ci: batchIntervals(part.plays), plays: part.plays });
  }
  return out;
}

/** Sorted copy. key = 'label' or a MATRIX_COLUMNS key; dir = 'asc' | 'desc'. Ties keep the incoming order. */
export function sortMatrixRows(rows, key, dir) {
  const sign = dir === 'asc' ? 1 : -1;
  return rows.map((r, i) => ({ r, i })).sort((a, b) => {
    const va = key === 'label' ? a.r.label : a.r.stats[key];
    const vb = key === 'label' ? b.r.label : b.r.stats[key];
    if (va < vb) return -sign;
    if (va > vb) return sign;
    return a.i - b.i;
  }).map((x) => x.r);
}

/**
 * Best and worst call FOR THE DEFENSE by yards allowed per play.
 * -> null (fewer than two coverages) or { best, worst (matrix rows), separated }: `separated` is true when the two
 * 95 % intervals do not overlap, i.e. the gap is larger than the sampling noise of this batch.
 */
export function bestWorst(rows) {
  if (!rows || rows.length < 2) return null;
  let best = rows[0];
  let worst = rows[0];
  for (let k = 1; k < rows.length; k++) {
    if (rows[k].stats.yardsPerPlay < best.stats.yardsPerPlay) best = rows[k];
    if (rows[k].stats.yardsPerPlay > worst.stats.yardsPerPlay) worst = rows[k];
  }
  return { best, worst, separated: best.ci.yardsPerPlay.hi < worst.ci.yardsPerPlay.lo };
}

/**
 * Colour position of a matrix cell: 0 = the worst value of its column for the offense, 1 = the best.
 * A column whose values are all equal gives 0.5.
 */
export function cellTone(value, min, max, better) {
  if (!(max > min)) return 0.5;
  const t = (value - min) / (max - min);
  return better === 'low' ? 1 - t : t;
}

/**
 * The busiest cells of a heat layer, for the "hottest areas" list.
 * -> [{ cell, count, share (of the layer's points), hits, rate, x (cell centre), y, depth (yards past the line),
 *        lateral (yards to the offense's left of the ball; negative = right) }], largest count first (ties: nearer
 * the line first), at most `limit`.
 */
export function hottestCells(layer, losX, ballY, limit) {
  if (!layer || layer.n === 0) return [];
  const g = layer.grid;
  const list = [];
  for (let c = 0; c < layer.counts.length; c++) {
    if (layer.counts[c] <= 0) continue;
    if (layer.kind === 'rate' && layer.values[c] === null) continue;
    const col = c % g.cols;
    const row = (c - col) / g.cols;
    const x = g.x0 + (col + 0.5) * g.cell;
    const y = g.y0 + (row + 0.5) * g.cell;
    list.push({
      cell: c, count: layer.counts[c], share: layer.counts[c] / layer.n,
      hits: layer.hits ? layer.hits[c] : null, rate: layer.kind === 'rate' ? layer.values[c] : null,
      x, y, depth: x - losX, lateral: y - ballY,
    });
  }
  list.sort((a, b) => (b.count - a.count) || (a.cell - b.cell));
  return list.slice(0, limit || 5);
}

/** "12 yd downfield, 8 yd left of the ball" for a cell centre (ball frame; +lateral = the offense's left). */
export function describeSpot(depth, lateral) {
  const d = Math.round(depth);
  const l = Math.round(lateral);
  const deep = d === 0 ? 'at the line' : d > 0 ? `${d} yd downfield` : `${-d} yd behind the line`;
  const side = Math.abs(l) < 2 ? 'over the ball' : l > 0 ? `${l} yd left of the ball` : `${-l} yd right of the ball`;
  return `${deep}, ${side}`;
}

function emptyRun() {
  return {
    status: 'idle', // 'idle' | 'running' | 'done' | 'cancelled' | 'error'
    done: 0, total: 0, elapsedMs: 0, mode: '', workers: 0, error: '',
    result: null, // BatchResult counted from the rows completed so far
    ci: null, // batchIntervals(result.plays)   (batch slot)
    hist: null, // yardsHistogram(result.plays) (batch slot)
    sig: '', // playSignature of the play that was simulated
    n: 0, seedBase: 0, coverageIds: null, coverageId: null, small: false,
    losX: 35, ballY: 26.667, // where the simulated play was snapped (the heatmap window and its ball-frame labels)
    version: 0, // bumps whenever result changes (cache key for derived data)
  };
}

/**
 * The lab's state container. deps = { startBatch (default startLabBatch), now() -> ms } (tests inject both).
 */
export function createLabModel(deps) {
  const d = deps || {};
  const start = typeof d.startBatch === 'function' ? d.startBatch : startLabBatch;
  const now = typeof d.now === 'function' ? d.now
    : typeof performance !== 'undefined' && typeof performance.now === 'function' ? () => performance.now() : () => Date.now();
  const listeners = [];
  const jobs = { batch: null, matrix: null };
  const state = {
    settings: {
      n: 100, // plays per batch
      seedBase: null, // null = the play's own seed
      matrixN: 100, // plays per coverage
      matrixIds: null, // null = every coverage
      sortKey: 'yardsPerPlay', sortDir: 'asc',
      pick: 'median',
      heatLayer: 'targets', heatCell: 2, heatFocus: -1, // focus: the cell ringed on the field (-1 none)
    },
    batch: emptyRun(),
    matrix: emptyRun(),
  };
  let heatCache = { key: '', layer: null };
  const sigCache = { play: null, batch: '', matrix: '' };

  const emit = () => {
    for (let k = 0; k < listeners.length; k++) listeners[k]();
  };

  function signature(play, slot) {
    if (sigCache.play !== play) {
      sigCache.play = play;
      sigCache.batch = '';
      sigCache.matrix = '';
    }
    if (!sigCache[slot]) sigCache[slot] = playSignature(play, slot === 'matrix' ? 'matrix' : 'batch');
    return sigCache[slot];
  }

  function run(slot, play, o) {
    if (jobs[slot]) return null;
    const t0 = now();
    const rows = [];
    let lastCount = -LIVE_STATS_MS;
    const meta = { requested: o.n * (o.coverageIds ? o.coverageIds.length : 1), seedBase: o.seedBase, coverageIds: o.coverageIds };
    const base = { ...emptyRun(), status: 'running', total: meta.requested, sig: signature(play, slot), n: o.n, seedBase: o.seedBase,
      coverageIds: o.coverageIds, coverageId: play.defense ? play.defense.coverageId : null,
      losX: play.situation ? play.situation.losX : 35, ballY: play.situation ? play.situation.ballY : 26.667, version: state[slot].version + 1 };
    // The same gate the single-play Run uses: a play the engine cannot set up never reaches a batch (every seed would
    // fail the same way and the lab would report an empty result as if it were a finding).
    const problems = validatePlay(play);
    if (problems.length > 0) {
      state[slot] = { ...base, status: 'error', total: 0, error: `This play cannot be simulated: ${problems[0]}${problems.length > 1 ? ` (+${problems.length - 1} more)` : ''}. Fix it in the designer, then run again.` };
      emit();
      return null;
    }
    state[slot] = base;
    const recount = (final) => {
      const cur = state[slot];
      const result = final || batchFromRows(rows, meta);
      const next = { ...cur, result, version: cur.version + 1 };
      if (slot === 'batch') {
        next.ci = batchIntervals(result.plays);
        next.hist = yardsHistogram(result.plays, 5);
      }
      next.small = result.n > 0 && (slot === 'matrix' ? o.n : result.n) < SMALL_SAMPLE_N;
      state[slot] = next;
    };
    let job;
    try {
      job = start(play, {
        n: o.n, seedBase: o.seedBase, coverageIds: o.coverageIds, spatial: slot === 'batch',
        onRows(chunk, done, total, mode) {
          for (let k = 0; k < chunk.length; k++) rows.push(chunk[k]);
          const t = now();
          state[slot] = { ...state[slot], done, total, elapsedMs: t - t0, mode, workers: job ? job.workers() : 0 };
          // a recount walks every row, so it is spaced out as the batch grows (10,000 rows: about once a second)
          if (t - lastCount >= Math.max(LIVE_STATS_MS, rows.length / 10)) {
            lastCount = t;
            recount(null);
          }
          emit();
        },
      });
    } catch (err) {
      state[slot] = { ...base, status: 'error', error: String(err && err.message ? err.message : err) };
      emit();
      return null;
    }
    jobs[slot] = job;
    emit();
    return job.promise.then((result) => {
      jobs[slot] = null;
      recount(result);
      state[slot] = { ...state[slot], status: result.cancelled ? 'cancelled' : 'done', done: result.n, total: result.requested,
        elapsedMs: now() - t0, mode: result.mode, workers: result.workers, seedBase: result.seedBase };
      emit();
      return result;
    }, (err) => {
      jobs[slot] = null;
      state[slot] = { ...state[slot], status: 'error', error: String(err && err.message ? err.message : err), elapsedMs: now() - t0 };
      emit();
      return null;
    });
  }

  return {
    state,
    subscribe(fn) {
      listeners.push(fn);
      return () => {
        const i = listeners.indexOf(fn);
        if (i >= 0) listeners.splice(i, 1);
      };
    },
    set(patch) {
      state.settings = { ...state.settings, ...patch };
      emit();
    },
    running: (slot) => !!jobs[slot],
    /** The batch runner this model uses (automation / tests: compare the worker and main-thread paths). */
    startBatch: start,
    /** Simulate settings.n plays of `play`; resolves with the BatchResult (null on error / when already running). */
    runBatch(play) {
      const s = state.settings;
      state.settings = { ...s, heatFocus: -1 };
      return run('batch', play, { n: s.n, seedBase: Number.isFinite(s.seedBase) ? s.seedBase : play.seed, coverageIds: null });
    },
    /** Simulate settings.matrixN plays of `play` against each of `coverageIds`, with the same seeds for all. */
    runMatrix(play, coverageIds) {
      const s = state.settings;
      if (!Array.isArray(coverageIds) || coverageIds.length === 0) return null;
      return run('matrix', play, { n: s.matrixN, seedBase: Number.isFinite(s.seedBase) ? s.seedBase : play.seed, coverageIds: coverageIds.slice() });
    },
    cancel(slot) {
      if (jobs[slot]) jobs[slot].cancel();
    },
    /** True when `slot` holds a result and `play` is no longer the play it was simulated from. */
    isStale(slot, play) {
      const r = state[slot];
      if (!r.result || !r.sig) return false;
      return signature(play, slot) !== r.sig;
    },
    /** The heat layer for the current settings and batch rows (rebuilt only when either changes), or null. */
    heatLayer() {
      const r = state.batch;
      const losX = r.losX;
      const s = state.settings;
      if (!r.result || r.result.n === 0 || !getHeatLayer(s.heatLayer)) return null;
      const key = `${r.version}|${s.heatLayer}|${s.heatCell}|${losX}`;
      if (heatCache.key !== key) heatCache = { key, layer: buildHeatLayer(r.result.plays, s.heatLayer, { losX, cell: s.heatCell }) };
      return heatCache.layer;
    },
  };
}
