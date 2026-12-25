// GRIDIRON LAB - Monte Carlo batch worker (docs/UI_GUIDE.md section 9.7).
//
// scripts/build.mjs adds this file to the app's own module registry (ONE copy of the engine in index.html) and
// leaves an empty <script type="text/plain" id="gl-worker-batch"> placeholder whose textContent, in the running page,
// is "self.__GL_ENTRY='gl-worker-batch';" + the main script. src/ui/batchClient.js starts that text from a Blob URL;
// inside the worker the bundle evaluates only this module and what it imports (no UI module runs).
// The worker only forwards to src/analysis/montecarlo.js runBatch: the same function the main-thread fallback uses,
// so a batch gives identical rows wherever it runs (integrity rule 12: statistics come from completed simulations).
//
// Protocol (structured-clone messages)
//   worker -> page   { type: 'ready' }                                   once, when the script has loaded
//   page -> worker   { type: 'run', id, play, opts: { n, seedBase, coverageIds?, chunk? } }
//   page -> worker   { type: 'cancel', id }
//   worker -> page   { type: 'progress', id, done, total }               after every chunk
//   worker -> page   { type: 'done', id, result }                        BatchResult (partial + cancelled:true after a cancel)
//   worker -> page   { type: 'error', id, message }

import { runBatch } from '../analysis/montecarlo.js';

/**
 * The message handler, separated from the worker global so it can be unit-tested: returns onMessage(data).
 * `post(message)` sends a message back to the page.
 */
export function createBatchHandler(post, run) {
  const runner = typeof run === 'function' ? run : runBatch;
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
    const opts = {
      n: o.n,
      seedBase: o.seedBase,
      coverageIds: o.coverageIds,
      chunk: o.chunk,
      shouldCancel: () => cancelled.has(id),
      onProgress: (done, total) => post({ type: 'progress', id, done, total }),
    };
    return Promise.resolve()
      .then(() => runner(msg.play, opts))
      .then(
        (result) => { cancelled.delete(id); post({ type: 'done', id, result }); },
        (err) => { cancelled.delete(id); post({ type: 'error', id, message: String(err && err.message ? err.message : err) }); },
      );
  };
}

// Install only inside a real dedicated worker (never when this module is imported by a test or the page).
if (typeof self !== 'undefined' && typeof document === 'undefined' && typeof self.postMessage === 'function' && typeof self.importScripts === 'function') {
  const handler = createBatchHandler((m) => self.postMessage(m));
  self.onmessage = (ev) => { handler(ev.data); };
  self.postMessage({ type: 'ready' });
}
