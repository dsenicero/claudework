// GRIDIRON LAB - Monte Carlo lab: run one batch on background workers, or on the main thread in small slices.
//
//   const job = startLabBatch(play, { n: 1000, seedBase, coverageIds?, spatial?, onRows(rows, done, total) });
//   cancelButton.onclick = () => job.cancel();
//   const result = await job.promise;     // BatchResult of src/analysis/montecarlo.js + { mode, workers }
//
// A batch is a pure function of (play, n, seedBase, coverageIds): play i always gets seed playSeed(seedBase, i). The
// runner only decides WHERE each play index is simulated:
//
//   workers   the n play indices are cut into contiguous slices, one per worker (up to MAX_WORKERS, never more than
//             the device has spare cores). Each worker (src/ui/montecarlo.worker.js, embedded in index.html, started
//             from a Blob URL so it works under file://) streams its completed rows back.
//   main      if workers cannot be started (no Worker / Blob, a browser that blocks them under file://, a load
//             error, no 'ready' within WORKER_START_MS), or a worker fails mid-batch, the plays it still owes are
//             simulated on the main thread, about MAIN_SLICE_MS at a time, yielding to the browser between slices
//             so the progress bar paints and Cancel works.
//
// The rows are put in canonical order by batchFromRows before any statistic is summed, so the result is identical
// to runBatchSync(play, { n, seedBase, coverageIds }) whichever path (or mix of paths) produced the rows.
// After cancel() the promise still resolves: cancelled true, with exactly the plays that finished.
// No DOM is touched except to read the embedded worker script; the module runs under node:test with injected deps.

import { createBatch, advanceBatch, batchFromRows } from '../../../analysis/montecarlo.js';

export const LAB_WORKER_SCRIPT_ID = 'gl-worker-montecarlo';
/** A new worker that has not said 'ready' after this long is abandoned for the main thread. */
export const WORKER_START_MS = 4000;
/** Never start more workers than this, however many cores the device reports. */
export const MAX_WORKERS = 4;
/** A worker is only worth starting for at least this many plays. */
export const MIN_PLAYS_PER_WORKER = 20;
/** Main-thread fallback: simulate for about this long, then give the browser a turn. */
export const MAIN_SLICE_MS = 12;

let blobUrl = null;

/** Can this page start the embedded lab worker? -> { ok, reason } (reason is plain English when ok is false). */
export function labWorkerSupport() {
  if (typeof Worker === 'undefined') return { ok: false, reason: 'This browser has no background workers.' };
  if (typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return { ok: false, reason: 'This browser cannot start a worker from the page itself.' };
  if (typeof document === 'undefined' || !document.getElementById(LAB_WORKER_SCRIPT_ID)) return { ok: false, reason: 'The worker script is not part of this build.' };
  return { ok: true, reason: '' };
}

/** A new lab worker started from the embedded script, or null when that is not possible here. */
export function createLabWorker() {
  if (!labWorkerSupport().ok) return null;
  try {
    if (!blobUrl) {
      const source = document.getElementById(LAB_WORKER_SCRIPT_ID).textContent;
      blobUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    }
    return new Worker(blobUrl);
  } catch {
    return null; // e.g. a SecurityError under file:// in a browser that blocks blob workers
  }
}

/** How many workers to use for `plays` simulations on a device with `cores` logical cores (one is left for the UI). */
export function workerCountFor(plays, cores, limit) {
  const max = Math.max(1, Math.min(MAX_WORKERS, typeof limit === 'number' && limit > 0 ? Math.floor(limit) : MAX_WORKERS));
  const spare = Math.max(1, (typeof cores === 'number' && cores > 0 ? Math.floor(cores) : 2) - 1);
  const useful = Math.max(1, Math.floor(plays / MIN_PLAYS_PER_WORKER));
  return Math.max(1, Math.min(max, spare, useful));
}

/** Cut play indices 0 .. n - 1 into `parts` contiguous slices -> [{ start, n }] (sizes differ by at most one). */
export function sliceIndices(n, parts) {
  const out = [];
  const k = Math.max(1, Math.min(parts, n));
  let start = 0;
  for (let p = 0; p < k; p++) {
    const size = Math.floor(n / k) + (p < n % k ? 1 : 0);
    if (size > 0) out.push({ start, n: size });
    start += size;
  }
  return out;
}

let nextId = 1;

/**
 * Start a batch. opts = { n, seedBase, coverageIds?, spatial?, onRows?(newRows, done, total, mode),
 *                         useWorker? (default true), maxWorkers? }
 * -> { promise, cancel(), mode() ('worker' | 'main' | 'mixed'), workers() (how many were started) }
 * deps (tests) = { createWorker() -> Worker-like | null, cores, now() -> ms, setTimeout, clearTimeout }
 */
export function startLabBatch(play, opts, deps) {
  const o = opts || {};
  const d = deps || {};
  const makeWorker = typeof d.createWorker === 'function' ? d.createWorker : createLabWorker;
  const later = typeof d.setTimeout === 'function' ? d.setTimeout : setTimeout;
  const unlater = typeof d.clearTimeout === 'function' ? d.clearTimeout : clearTimeout;
  const now = typeof d.now === 'function' ? d.now
    : typeof performance !== 'undefined' && typeof performance.now === 'function' ? () => performance.now() : () => Date.now();
  const cores = typeof d.cores === 'number' ? d.cores
    : typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number' ? navigator.hardwareConcurrency : 2;
  const onRows = typeof o.onRows === 'function' ? o.onRows : null;
  const n = Math.max(0, Math.floor(Number.isFinite(o.n) ? o.n : 100));
  const coverageIds = Array.isArray(o.coverageIds) && o.coverageIds.length > 0 ? o.coverageIds.filter((id, k, a) => a.indexOf(id) === k) : null;
  const variants = coverageIds ? coverageIds.length : 1;
  const total = n * variants;
  const spatial = o.spatial === true;

  let cancelled = false;
  let usedWorker = false;
  let usedMain = false;
  let started = 0;
  const live = []; // slices still running: { worker, id, cancel() }
  const rows = [];

  const promise = new Promise((resolve, reject) => {
    let playCopy;
    let seedBase;
    try {
      playCopy = JSON.parse(JSON.stringify(play));
      // Validates the play and resolves the seed base exactly as the batch itself will (default: play.seed).
      seedBase = createBatch(playCopy, { n: 0, seedBase: o.seedBase, coverageIds }).seedBase;
    } catch (err) {
      reject(new Error(`This play cannot be simulated in a batch (${err && err.message ? err.message : err}).`));
      return;
    }
    let pending = 0;
    let failed = false;
    const finish = () => {
      if (failed) return;
      const result = batchFromRows(rows, { requested: total, seedBase, coverageIds, cancelled: cancelled && rows.length < total });
      resolve({ ...result, mode: usedWorker && usedMain ? 'mixed' : usedWorker ? 'worker' : 'main', workers: started });
    };
    const fail = (err) => {
      if (failed) return;
      failed = true;
      for (let k = 0; k < live.length; k++) live[k].stop();
      live.length = 0;
      reject(err instanceof Error ? err : new Error(String(err)));
    };
    const take = (chunk, mode) => {
      for (let k = 0; k < chunk.length; k++) rows.push(chunk[k]);
      if (onRows) onRows(chunk, rows.length, total, mode);
    };
    const sliceDone = (entry) => {
      const i = live.indexOf(entry);
      if (i >= 0) live.splice(i, 1);
      pending--;
      if (pending === 0) finish();
    };

    // One slice on the main thread, skipping the first `skip` plays (already delivered by a worker that then failed).
    const runOnMain = (spec, skip) => {
      usedMain = true;
      let job;
      try {
        job = createBatch(playCopy, { n: spec.n, start: spec.start, seedBase, coverageIds, spatial });
        job.done = Math.min(job.total, skip || 0);
      } catch (err) {
        fail(err);
        return;
      }
      const entry = { stop() { cancelled = true; }, cancel() {} };
      live.push(entry);
      const isCancelled = () => cancelled;
      const step = () => {
        if (failed) return;
        try {
          const from = job.rows.length;
          const t0 = now();
          do advanceBatch(job, 1, isCancelled); while (job.done < job.total && !job.cancelled && now() - t0 < MAIN_SLICE_MS);
          if (job.rows.length > from) take(job.rows.slice(from), 'main');
        } catch (err) {
          fail(err);
          return;
        }
        if (job.done >= job.total || job.cancelled) sliceDone(entry);
        else later(step, 0);
      };
      later(step, 0);
    };

    const runOnWorker = (spec, worker) => {
      usedWorker = true;
      started++;
      const id = nextId++;
      let got = 0; // rows this worker has delivered: a prefix of its slice
      let ready = false;
      let over = false;
      let timer = null;
      const stop = () => {
        over = true;
        if (timer !== null) unlater(timer);
        timer = null;
        try { worker.terminate(); } catch { /* already gone */ }
      };
      const entry = {
        stop,
        cancel() {
          try { worker.postMessage({ type: 'cancel', id }); } catch { /* the worker is gone: its slice ends below */ }
        },
      };
      live.push(entry);
      const fallback = () => {
        if (over) return;
        stop();
        const i = live.indexOf(entry);
        if (i >= 0) live.splice(i, 1);
        if (cancelled) { pending--; if (pending === 0) finish(); return; }
        pending--; // runOnMain's slice replaces this one
        pending++;
        runOnMain(spec, got);
      };
      timer = later(() => { timer = null; if (!ready) fallback(); }, WORKER_START_MS);
      worker.onmessage = (ev) => {
        const m = ev.data;
        if (over || !m) return;
        ready = true;
        if (m.id !== id) return;
        if (m.type === 'rows') {
          got += m.rows.length;
          take(m.rows, 'worker');
        } else if (m.type === 'done') {
          stop();
          sliceDone(entry);
        } else if (m.type === 'error') {
          stop();
          fail(new Error(m.message));
        }
      };
      worker.onerror = (ev) => {
        if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
        fallback();
      };
      try {
        worker.postMessage({ type: 'run', id, play: playCopy, opts: { n: spec.n, start: spec.start, seedBase, coverageIds, spatial } });
        if (cancelled) entry.cancel();
      } catch {
        fallback();
      }
    };

    if (total === 0) { finish(); return; }
    const want = o.useWorker === false ? 0 : workerCountFor(total, cores, o.maxWorkers);
    const first = want > 0 ? makeWorker() : null;
    if (!first) {
      pending = 1;
      runOnMain({ start: 0, n }, 0);
      return;
    }
    const specs = sliceIndices(n, want);
    pending = specs.length;
    for (let k = 0; k < specs.length; k++) {
      const worker = k === 0 ? first : makeWorker();
      if (worker) runOnWorker(specs[k], worker);
      else runOnMain(specs[k], 0);
    }
  });

  return {
    promise,
    mode: () => (usedWorker && usedMain ? 'mixed' : usedWorker ? 'worker' : 'main'),
    workers: () => started,
    cancel() {
      cancelled = true;
      for (let k = 0; k < live.length; k++) live[k].cancel();
    },
  };
}
