// GRIDIRON LAB - run a Monte Carlo batch off the main thread when possible (docs/UI_GUIDE.md section 9.7).
//
//   const job = startBatch(play, { n: 500, coverageIds, onProgress(done, total, mode) { bar.set(done / total); } });
//   cancelButton.onclick = () => job.cancel();
//   const result = await job.promise;        // BatchResult of src/analysis/montecarlo.js; result.mode says where it ran
//
// startBatch(play, opts) -> { promise, cancel(), mode() }
//   opts = { n, seedBase?, coverageIds?, chunk?, onProgress?(done, total, mode), useWorker? (default true) }
//   mode() / result.mode = 'worker' (a Web Worker ran it) | 'main' (chunked on the main thread)
//   cancel() stops after the play in progress; the promise still RESOLVES, with the rows that completed and
//   result.cancelled === true (the statistics describe exactly those rows).
//
// Where it runs
//   1. Worker: the build embeds src/ui/batch.worker.js as <script type="text/plain" id="gl-worker-batch">; the client
//      wraps that text in a Blob and starts `new Worker(blobUrl)`. Blob workers work from file:// in Chromium.
//   2. Fallback: if Worker / Blob / the embedded script is missing, the constructor throws (some browsers block
//      workers under file://), the worker reports a load error, or it does not say 'ready' within WORKER_START_MS,
//      the SAME batch is run by runBatch() on the main thread in small chunks (the UI stays responsive, just slower).
//      A batch is a pure function of (play, n, seedBase, coverageIds), so both paths return identical rows.
//
// The play is copied (JSON) before it is handed over, so later edits in the editor cannot change a running batch.

import { runBatch } from '../analysis/montecarlo.js';

export const WORKER_SCRIPT_ID = 'gl-worker-batch';
/** How long a new worker may take to report 'ready' before the batch falls back to the main thread. */
export const WORKER_START_MS = 4000;
/** Plays per slice on the main thread: small, so the page can paint and take input between slices. */
export const MAIN_THREAD_CHUNK = 4;
/** Plays per progress message in the worker. */
export const WORKER_CHUNK = 20;

let blobUrl = null;

/** Can this page start the embedded batch worker? -> { ok, reason } (reason is plain English when ok is false). */
export function workerSupport() {
  if (typeof Worker === 'undefined') return { ok: false, reason: 'This browser has no Web Workers.' };
  if (typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return { ok: false, reason: 'This browser cannot create Blob URLs.' };
  if (typeof document === 'undefined' || !document.getElementById(WORKER_SCRIPT_ID)) return { ok: false, reason: 'The worker script is not embedded in this build.' };
  return { ok: true, reason: '' };
}

/** A new batch worker started from the embedded script, or null when that is not possible here. */
export function createBatchWorker() {
  if (!workerSupport().ok) return null;
  try {
    if (!blobUrl) {
      const source = document.getElementById(WORKER_SCRIPT_ID).textContent;
      blobUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    }
    return new Worker(blobUrl);
  } catch {
    return null; // e.g. SecurityError under file:// in a browser that blocks blob workers
  }
}

let nextId = 1;

/**
 * Start a batch. See the header for the contract.
 * deps (tests only) = { createWorker() -> Worker-like | null, runBatch, setTimeout, clearTimeout }
 */
export function startBatch(play, opts, deps) {
  const o = opts || {};
  const d = deps || {};
  const makeWorker = typeof d.createWorker === 'function' ? d.createWorker : createBatchWorker;
  const mainRun = typeof d.runBatch === 'function' ? d.runBatch : runBatch;
  const later = typeof d.setTimeout === 'function' ? d.setTimeout : setTimeout;
  const unlater = typeof d.clearTimeout === 'function' ? d.clearTimeout : clearTimeout;
  const id = nextId++;
  const progress = typeof o.onProgress === 'function' ? o.onProgress : null;
  let mode = 'main';
  let cancelled = false;
  let worker = null;
  let playCopy;

  const promise = new Promise((resolve, reject) => {
    try {
      playCopy = JSON.parse(JSON.stringify(play));
    } catch (err) {
      reject(new Error(`The play could not be copied for the batch (${err && err.message ? err.message : err}).`));
      return;
    }
    const batchOpts = { n: o.n, seedBase: o.seedBase, coverageIds: o.coverageIds };

    const runOnMain = () => {
      mode = 'main';
      mainRun(playCopy, {
        ...batchOpts,
        chunk: o.chunk || MAIN_THREAD_CHUNK,
        shouldCancel: () => cancelled,
        onProgress: (done, total) => { if (progress) progress(done, total, 'main'); },
      }).then((result) => resolve({ ...result, mode: 'main' }), reject);
    };

    worker = o.useWorker === false ? null : makeWorker();
    if (!worker) { runOnMain(); return; }

    mode = 'worker';
    let started = false;   // the worker has said 'ready' (or anything else)
    let settled = false;
    let timer = null;
    const stop = () => {
      if (timer !== null) unlater(timer);
      timer = null;
      try { worker.terminate(); } catch { /* already gone */ }
      worker = null;
    };
    const fallback = () => {
      if (settled) return;
      settled = true;
      stop();
      runOnMain();
    };
    timer = later(() => { timer = null; if (!started) fallback(); }, WORKER_START_MS);
    worker.onmessage = (ev) => {
      const m = ev.data;
      if (settled || !m) return;
      started = true;
      if (m.type === 'progress' && m.id === id) {
        if (progress) progress(m.done, m.total, 'worker');
      } else if (m.type === 'done' && m.id === id) {
        settled = true;
        stop();
        resolve({ ...m.result, mode: 'worker' });
      } else if (m.type === 'error' && m.id === id) {
        settled = true;
        stop();
        reject(new Error(m.message));
      }
    };
    // A load / runtime failure of the worker itself (not of the batch): run the batch on the main thread instead.
    worker.onerror = (ev) => {
      if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
      fallback();
    };
    try {
      worker.postMessage({ type: 'run', id, play: playCopy, opts: { ...batchOpts, chunk: o.chunk || WORKER_CHUNK } });
      if (cancelled) worker.postMessage({ type: 'cancel', id });
    } catch {
      fallback();
    }
  });

  return {
    promise,
    mode: () => mode,
    cancel() {
      cancelled = true;
      if (worker) {
        try { worker.postMessage({ type: 'cancel', id }); } catch { /* the main-thread path reads `cancelled` */ }
      }
    },
  };
}
