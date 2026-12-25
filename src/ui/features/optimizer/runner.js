// GRIDIRON LAB - Optimizer: run a search job (analysis/optimizer.js or analysis/counterplay.js) without freezing the UI.
//
//   const run = startSearchJob(job, { onProgress(done, total, mode) });
//   cancelButton.onclick = () => run.cancel();
//   await run.promise;                       // resolves with the job; read it with optimizerResult / counterplayResult
//
// A search is thousands of small, independent blocks ("these n seeds of this play"). The runner only decides WHERE
// each block is simulated:
//
//   workers   a small pool of the app's ordinary batch workers (src/ui/batch.worker.js, embedded in index.html and
//             started from a Blob URL by batchClient.createBatchWorker - no new worker script). Each worker is kept
//             for the whole search and fed one block at a time through the documented protocol
//             ({ type: 'run', id, play, opts: { n, seedBase } } -> { type: 'done', id, result }).
//   main      when no worker can be started (no Worker / Blob, a browser that blocks them under file://, a load
//             error, no 'ready' within WORKER_START_MS) or every worker has failed, the same blocks are simulated on
//             the main thread, about MAIN_SLICE_MS at a time (at least one play), yielding to the browser between
//             slices so the progress bar paints and Cancel works.
//
// A block is a pure function of (play, seedBase, n), and the search checks every row it is handed against the seed it
// asked for, so the result is the same whichever path produced the rows. After cancel() the promise still resolves:
// the job then describes exactly the plays that finished.

import { createBatchWorker } from '../../batchClient.js';
import { advanceSearch, takeSearchTasks, submitSearchTask, cancelSearch, searchFinished, searchProgress } from '../../../analysis/optimizer.js';

/** A new worker that has not said 'ready' after this long is given up on. */
export const WORKER_START_MS = 4000;
/** Never more workers than this (each one carries its own copy of the engine). */
export const MAX_WORKERS = 3;
/** Main-thread fallback: simulate for about this long, then give the browser a turn. */
export const MAIN_SLICE_MS = 10;
/** After a cancel, workers get this long to hand back what they finished. */
export const CANCEL_GRACE_MS = 1500;
/** Plays per progress message of a worker. */
export const WORKER_CHUNK = 5;

/** How many workers to start on a device with `cores` logical cores (one core is left for the page). */
export function poolSize(cores, limit) {
  const max = Math.max(1, Math.min(MAX_WORKERS, typeof limit === 'number' && limit > 0 ? Math.floor(limit) : MAX_WORKERS));
  const spare = (typeof cores === 'number' && cores > 0 ? Math.floor(cores) : 2) - 1;
  return Math.max(1, Math.min(max, spare));
}

/**
 * Drive `job.search` to the end. opts = { onProgress(done, total, mode), useWorker (default true), maxWorkers }.
 * deps (tests) = { createWorker() -> Worker-like | null, setTimeout, clearTimeout, now() -> ms, cores }.
 * -> { promise (resolves with the job; rejects only if the engine throws), cancel(), mode() -> 'worker' | 'main' }
 */
export function startSearchJob(job, opts, deps) {
  const o = opts || {};
  const d = deps || {};
  const search = job.search;
  const makeWorker = typeof d.createWorker === 'function' ? d.createWorker : createBatchWorker;
  const later = typeof d.setTimeout === 'function' ? d.setTimeout : setTimeout;
  const unlater = typeof d.clearTimeout === 'function' ? d.clearTimeout : clearTimeout;
  const now = typeof d.now === 'function' ? d.now : () => Date.now();
  const cores = typeof d.cores === 'number' ? d.cores : (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 2;
  const progress = typeof o.onProgress === 'function' ? o.onProgress : null;

  const pool = []; // { worker, state: 'starting' | 'idle' | 'busy' | 'dead', taskId, timer, partial }
  let mode = 'main';
  let settled = false;
  let mainScheduled = false;
  let graceTimer = null;
  let resolveFn;
  let rejectFn;
  const promise = new Promise((resolve, reject) => {
    resolveFn = resolve;
    rejectFn = reject;
  });

  const live = () => pool.filter((w) => w.state !== 'dead');
  const busy = () => pool.filter((w) => w.state === 'busy');

  function report() {
    if (!progress) return;
    const p = searchProgress(search);
    let inFlight = 0;
    for (let i = 0; i < pool.length; i++) if (pool[i].state === 'busy') inFlight += pool[i].partial;
    progress(Math.min(p.total, p.done + inFlight), p.total, mode);
  }

  function kill(w) {
    if (w.timer !== null) unlater(w.timer);
    w.timer = null;
    if (w.state === 'dead') return;
    w.state = 'dead';
    try { w.worker.terminate(); } catch { /* already gone */ }
  }

  function finish(err) {
    if (settled) return;
    settled = true;
    if (graceTimer !== null) unlater(graceTimer);
    for (let i = 0; i < pool.length; i++) kill(pool[i]);
    report();
    if (err) rejectFn(err);
    else resolveFn(job);
  }

  // A worker failed or went silent: its block goes back to the search (nothing from it is counted).
  function drop(w) {
    if (w.state === 'busy') submitSearchTask(search, w.taskId, []);
    kill(w);
    if (live().length === 0) mode = 'main';
    pump();
  }

  function mainSlice() {
    mainScheduled = false;
    if (settled) return;
    try {
      const t0 = now();
      do {
        if (advanceSearch(search, 1) === 0) break;
      } while (now() - t0 < MAIN_SLICE_MS);
    } catch (err) {
      finish(err);
      return;
    }
    report();
    pump();
  }

  function scheduleMain() {
    if (mainScheduled || settled) return;
    mainScheduled = true;
    later(mainSlice, 0);
  }

  function pump() {
    if (settled) return;
    if (searchFinished(search)) {
      // After a cancel the workers still owe the prefix of the block they were on; wait for it (briefly).
      if (busy().length === 0) finish();
      return;
    }
    let idle = false;
    for (let i = 0; i < pool.length; i++) {
      const w = pool[i];
      if (w.state !== 'idle') continue;
      const tasks = takeSearchTasks(search, 1);
      if (tasks.length === 0) {
        idle = true;
        break;
      }
      const t = tasks[0];
      w.state = 'busy';
      w.taskId = t.taskId;
      w.partial = 0;
      try {
        w.worker.postMessage({ type: 'run', id: t.taskId, play: t.play, opts: { n: t.n, seedBase: t.seedBase, chunk: WORKER_CHUNK } });
      } catch {
        drop(w);
        return;
      }
    }
    // Nobody can take what is left (no worker alive, or only half-finished blocks remain): the page does it itself.
    const starting = pool.some((w) => w.state === 'starting');
    if (live().length === 0 || (idle && busy().length === 0 && !starting)) scheduleMain();
  }

  function onMessage(w, m) {
    if (settled || !m || w.state === 'dead') return;
    if (m.type === 'ready') {
      if (w.state === 'starting') {
        if (w.timer !== null) unlater(w.timer);
        w.timer = null;
        w.state = 'idle';
        mode = 'worker';
        pump();
      }
      return;
    }
    if (w.state !== 'busy' || m.id !== w.taskId) return;
    if (m.type === 'progress') {
      w.partial = m.done;
      report();
    } else if (m.type === 'done') {
      w.state = 'idle';
      w.partial = 0;
      try {
        submitSearchTask(search, w.taskId, m.result && Array.isArray(m.result.plays) ? m.result.plays : []);
      } catch (err) {
        finish(err);
        return;
      }
      report();
      pump();
    } else if (m.type === 'error') {
      drop(w);
    }
  }

  const want = o.useWorker === false ? 0 : poolSize(cores, o.maxWorkers);
  for (let i = 0; i < want; i++) {
    let worker = null;
    try { worker = makeWorker(); } catch { worker = null; }
    if (!worker) break;
    const w = { worker, state: 'starting', taskId: 0, timer: null, partial: 0 };
    pool.push(w);
    worker.onmessage = (ev) => onMessage(w, ev.data);
    worker.onerror = (ev) => {
      if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
      if (!settled) drop(w);
    };
    w.timer = later(() => {
      w.timer = null;
      if (w.state === 'starting') drop(w);
    }, WORKER_START_MS);
  }
  later(pump, 0); // never simulate inside the caller

  return {
    promise,
    mode: () => mode,
    cancel() {
      if (settled) return;
      cancelSearch(search);
      const out = busy();
      for (let i = 0; i < out.length; i++) {
        try { out[i].worker.postMessage({ type: 'cancel', id: out[i].taskId }); } catch { /* it is gone: its block is simply not counted */ }
      }
      if (out.length === 0) later(() => finish(), 0);
      else graceTimer = later(() => { graceTimer = null; finish(); }, CANCEL_GRACE_MS);
    },
  };
}
