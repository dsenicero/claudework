// GRIDIRON LAB - Monte Carlo lab worker (docs/UI_GUIDE.md section 9.7; src/ui/features/montecarlo/runner.js).
//
// scripts/build.mjs adds this file to the app's module registry and leaves an empty
// <script type="text/plain" id="gl-worker-montecarlo"> placeholder; in the running page its textContent is the worker
// source (entry selector + the main script, see scripts/build.mjs). The runner starts one or more copies from a Blob
// URL and hands each a SLICE of the batch (plays start .. start + n - 1).
//
// Why a second worker entry next to batch.worker.js (it costs a few kB, not a second engine): the lab needs three things the shared batch protocol does not carry -
// the completed ROWS streamed back while the batch runs (live statistics are counted from them, integrity rule 12),
// a slice start (several workers share one batch) and the spatial samples for the heatmaps.
//
// The worker only drives createBatch / advanceBatch from src/analysis/montecarlo.js: the same functions as the
// main-thread fallback and as runBatchSync, so a play gives the same row wherever it runs.
//
// Protocol (structured-clone messages)
//   worker -> page   { type: 'ready' }                                    once, when the script has loaded
//   page -> worker   { type: 'run', id, play, opts: { n, start, seedBase, coverageIds?, spatial?, skip? } }
//   page -> worker   { type: 'cancel', id }
//   worker -> page   { type: 'rows', id, rows: [row, ...] }               the plays completed since the last message
//   worker -> page   { type: 'done', id, cancelled }                      after the last 'rows'
//   worker -> page   { type: 'error', id, message }

import { createBatch, advanceBatch, yieldToHost } from '../analysis/montecarlo.js';

/** Plays simulated between two 'rows' messages when no clock is available. */
export const WORKER_SLICE_PLAYS = 8;
/** With a clock: simulate for about this long, then report and let a cancel message in. */
export const WORKER_SLICE_MS = 120;

/**
 * The message handler, separated from the worker global so it can be unit-tested: returns onMessage(data).
 * `post(message)` sends a message to the page. deps = { now?() -> ms, pause?() -> Promise } (tests).
 */
export function createLabHandler(post, deps) {
  const d = deps || {};
  const now = typeof d.now === 'function' ? d.now : null;
  const pause = typeof d.pause === 'function' ? d.pause : yieldToHost;
  const cancelled = new Set();
  return function onMessage(msg) {
    if (!msg || typeof msg !== 'object') return null;
    if (msg.type === 'cancel') {
      cancelled.add(msg.id);
      return null;
    }
    if (msg.type !== 'run') return null;
    const id = msg.id;
    const o = msg.opts || {};
    const isCancelled = () => cancelled.has(id);
    let job;
    try {
      job = createBatch(msg.play, { n: o.n, start: o.start, seedBase: o.seedBase, coverageIds: o.coverageIds, spatial: o.spatial === true });
      if (typeof o.skip === 'number' && o.skip > 0) job.done = Math.min(job.total, Math.floor(o.skip));
    } catch (err) {
      post({ type: 'error', id, message: String(err && err.message ? err.message : err) });
      return null;
    }
    const slice = () => {
      const from = job.rows.length;
      if (now) {
        const t0 = now();
        do advanceBatch(job, 1, isCancelled); while (job.done < job.total && !job.cancelled && now() - t0 < WORKER_SLICE_MS);
      } else advanceBatch(job, WORKER_SLICE_PLAYS, isCancelled);
      if (job.rows.length > from) post({ type: 'rows', id, rows: job.rows.slice(from) });
      if (job.done >= job.total || job.cancelled) {
        cancelled.delete(id);
        post({ type: 'done', id, cancelled: job.cancelled });
        return null;
      }
      return Promise.resolve(pause()).then(slice);
    };
    return Promise.resolve(pause()).then(slice).catch((err) => {
      cancelled.delete(id);
      post({ type: 'error', id, message: String(err && err.message ? err.message : err) });
    });
  };
}

// Install only inside a real dedicated worker (never when this module is imported by a test or the page).
if (typeof self !== 'undefined' && typeof document === 'undefined' && typeof self.postMessage === 'function' && typeof self.importScripts === 'function') {
  const clock = typeof performance !== 'undefined' && typeof performance.now === 'function' ? () => performance.now() : null;
  const handler = createLabHandler((m) => self.postMessage(m), { now: clock });
  self.onmessage = (ev) => { handler(ev.data); };
  self.postMessage({ type: 'ready' });
}
